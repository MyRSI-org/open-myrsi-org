import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, HR, CLIENT_SUBJECT, DEPARTED, FOREIGN, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// personnel:clear_profile_field — an officer CLEARS a field of another member's profile
// =============================================================================
// The REAL writer (lib/db/memberProfiles.ts clearProfileField) over the 012-shaped fake. The rules:
//   - clear only: callsign, intro or week_note, set to NULL; never a value, never another column;
//   - the target is a TARGET id (never dispatcher-forced): asserted in this org, live, not on the
//     Client role, BEFORE anything is written; the officer's own profile is refused;
//   - a field already empty, or HIDDEN, changes nothing and tells nobody.
//   - a malformed target id is a bad request (no SecurityDenial, no audit), refused before any read;
//   - a real clear writes ONE history line through recordChange — kind `profile`, the FIELD, no
//     words, the officer as actor, source `profile_clear` — which is what tells the member.
//   - `user_update { userId }` only for the callsign (the roster carries it).

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
    changes: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (_org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); },
}));
vi.mock('../lib/db/personnelChanges', () => ({
    recordChange: async (c: Record<string, unknown>) => { h.changes.push(c); },
    recordChanges: async (cs: Array<Record<string, unknown>>) => { h.changes.push(...cs); },
}));

const { clearProfileField, OWN_PROFILE_MESSAGE } = await import('../lib/db/memberProfiles');
const { SecurityDenial } = await import('../lib/errors');
const { USER_SELECT_QUERY } = await import('../lib/db/users');

const profileOf = (userId: number) => h.db.state.tables.member_profiles.find((r) => r.user_id === userId);
const profileWrites = () => h.db.state.writes.filter((w) => w.table === 'member_profiles');

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.broadcasts = [];
    h.changes = [];
});

describe('an officer clears one field', () => {
    it('the callsign: NULL, stamped with the officer, one history line, one id-only user_update', async () => {
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'callsign', clearedBy: HR });
        expect(profileOf(SUBJECT)).toMatchObject({ callsign: null, intro: expect.any(String), week_note: 'Evenings', updated_by: HR });
        expect(Object.keys(profileWrites()[0].patch as object).sort()).toEqual(['callsign', 'updated_at', 'updated_by']);
        expect(h.changes).toEqual([{
            organizationId: ORG, userId: SUBJECT, kind: 'profile', field: 'callsign',
            fromLabel: null, toLabel: null, actorUserId: HR, source: 'profile_clear',
        }]);
        expect(h.broadcasts).toEqual([{ event: 'user_update', payload: { userId: SUBJECT } }]);
    });

    it('a SHOWN intro: cleared, recorded, and no broadcast (it is not on the roster)', async () => {
        const row = profileOf(SUBJECT);
        if (row) row.intro_shown = true;
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'intro', clearedBy: HR });
        expect(profileOf(SUBJECT)?.intro).toBeNull();
        expect(h.changes.map((c) => c.field)).toEqual(['intro']);
        expect(h.broadcasts).toEqual([]);
    });

    // The clear used to match `intro IS NOT NULL` whatever the switch said, so an officer could destroy
    // words nobody else could see, and the history line it wrote told every record viewer the member HAD
    // a hidden intro.
    it('a HIDDEN intro is the member\'s alone: untouched, no line, no notice — the same answer as an empty one', async () => {
        expect(profileOf(SUBJECT)).toMatchObject({ intro_shown: false, intro: expect.any(String) }); // the seed's hidden intro
        const intro = profileOf(SUBJECT)?.intro;
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'intro', clearedBy: HR });
        expect(profileOf(SUBJECT)?.intro).toBe(intro);
        expect(profileOf(SUBJECT)?.updated_by).toBe(SUBJECT);
        expect(h.changes).toEqual([]);
        expect(h.broadcasts).toEqual([]);
        // The write asked for a shown intro, so it matched nothing (the guard is in the statement, not after it).
        expect(profileWrites()[0].calls).toEqual(expect.arrayContaining([['eq', 'intro_shown', true]]));
    });

    it('a HIDDEN week note is untouched and unrecorded too', async () => {
        const row = profileOf(SUBJECT);
        if (row) row.week_shown = false;
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'week_note', clearedBy: HR });
        expect(profileOf(SUBJECT)?.week_note).toBe('Evenings');
        expect(h.changes).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('the week note: only the note — the marked days stay', async () => {
        const days = profileOf(SUBJECT)?.week_days;
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'week_note', clearedBy: HR });
        expect(profileOf(SUBJECT)).toMatchObject({ week_note: null, week_days: days });
    });

    it('a field that is already empty changes nothing and tells nobody', async () => {
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'callsign', clearedBy: HR });
        h.changes = []; h.broadcasts = [];
        await clearProfileField(ORG, { targetUserId: SUBJECT, field: 'callsign', clearedBy: HR });
        expect(h.changes).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('a member with no profile row: nothing to clear, nobody told', async () => {
        await clearProfileField(ORG, { targetUserId: 30, field: 'intro', clearedBy: HR });
        expect(h.changes).toEqual([]);
    });
});

describe('what it refuses, before anything is written', () => {
    it('the officer\'s own profile', async () => {
        await expect(clearProfileField(ORG, { targetUserId: HR, field: 'callsign', clearedBy: HR })).rejects.toThrow(OWN_PROFILE_MESSAGE);
        expect(profileWrites()).toEqual([]);
    });

    it.each([
        ['a Client (the Client ROLE ID)', CLIENT_SUBJECT],
        ['a departed member', DEPARTED],
        ['a member of another org', FOREIGN],
        ['an id nobody holds', 4040],
    ])('%s: refused as not found, nothing written', async (_label, targetUserId) => {
        await expect(clearProfileField(ORG, { targetUserId, field: 'callsign', clearedBy: HR })).rejects.toThrow(/not found/);
        expect(profileWrites()).toEqual([]);
        expect(h.changes).toEqual([]);
    });

    it.each(['name', 'intro_shown', 'week_days', '__proto__', 'callsign; drop'])('the field %s is not clearable', async (field) => {
        await expect(clearProfileField(ORG, { targetUserId: SUBJECT, field: field as never, clearedBy: HR })).rejects.toThrow(/cannot be cleared/);
        expect(profileWrites()).toEqual([]);
    });

    // A malformed id is a bad request, not a cross-org probe — no SecurityDenial (so no audit
    // record), and nothing is read.
    it.each([[0], [-3], [1.5], [Number.NaN]])('a malformed target id (%s) is refused before any read, and is not a security denial', async (targetUserId) => {
        const err = await clearProfileField(ORG, { targetUserId, field: 'intro', clearedBy: HR }).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('That member was not found.');
        expect(h.db.state.requests).toEqual([]);
    });

    it('a missing org fails closed before any read', async () => {
        await expect(clearProfileField('', { targetUserId: SUBJECT, field: 'intro', clearedBy: HR })).rejects.toThrow(/organizationId is required/);
        expect(h.db.state.requests).toEqual([]);
    });
});

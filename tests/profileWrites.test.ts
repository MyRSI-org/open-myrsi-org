import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, OTHER_ORG, SUBJECT, PEER, CLIENT_SUBJECT, DEPARTED, FOREIGN, SECRET, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// personnel:update_profile — the member's own offered profile (lib/db/memberProfiles.ts)
// =============================================================================
// The rules.
//   - a PATCH: only the keys sent are written; a key not sent is never nulled;
//   - every value re-checked: an over-long text is REFUSED in words, never truncated; a callsign is
//     judged by lib/memberProfile.ts; the week must be a valid 2-bit-a-day value; switches are booleans;
//   - blank text is stored as NULL; a callsign the org already holds (any case) is "That callsign is
//     taken." (the 23505, mapped by the index name);
//   - the row is the member's own, in this org: a Client, a departed member or another org's member
//     writes nothing;
//   - `user_update { userId }` ONLY when the callsign changed.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    changes: [] as unknown[],
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ org, event, payload }); },
}));
vi.mock('../lib/db/personnelChanges', () => ({
    recordChange: async (c: unknown) => { h.changes.push(c); },
    recordChanges: async (cs: unknown[]) => { h.changes.push(...cs); },
}));

const { updateMyProfile, profilePatchRow, CALLSIGN_TAKEN_MESSAGE, INTRO_TOO_LONG_MESSAGE, WEEK_NOTE_TOO_LONG_MESSAGE, PLAIN_ONE_LINE_MESSAGE } = await import('../lib/db/memberProfiles');
const { USER_SELECT_QUERY } = await import('../lib/db/users');
const { encodeWeek, CALLSIGN_SHAPE_PROBLEM, CALLSIGN_RESERVED_PROBLEM } = await import('../lib/memberProfile');

const profileOf = (userId: number) => h.db.state.tables.member_profiles.find((r) => r.user_id === userId);
const profileWrites = () => h.db.state.writes.filter((w) => w.table === 'member_profiles');

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.broadcasts = [];
    h.changes = [];
});

describe('a PATCH writes only the keys sent', () => {
    it('turning a switch on leaves the callsign, the intro and the week exactly as they were', async () => {
        const before = { ...profileOf(SUBJECT) };
        const own = await updateMyProfile(ORG, SUBJECT, { introShown: true });
        expect(profileOf(SUBJECT)).toMatchObject({ ...before, intro_shown: true, updated_by: SUBJECT, updated_at: expect.any(String) });
        const write = profileWrites()[0];
        expect(Object.keys(write.patch as object).sort()).toEqual(['intro_shown', 'updated_at', 'updated_by']);
        // The member's own view: the intro now shows, the switches ride beside it, the zone never does.
        // London's offset on the day the suite runs: UTC in winter, UTC+1 in summer.
        expect(own).toMatchObject({ callsign: 'Kestrel', intro: SECRET.hiddenIntro, introShown: true, weekShown: true, tzShown: true, hasTimezone: true, utcOffset: expect.stringMatching(/^UTC(\+1)?$/) });
        expect(JSON.stringify(own)).not.toContain(SECRET.zone);
    });

    it('the first save creates the row: the keys sent, every other field empty and hidden', async () => {
        const own = await updateMyProfile(ORG, PEER, { callsign: '  Magpie  ' });
        expect(profileOf(PEER)).toMatchObject({
            user_id: PEER, organization_id: ORG, callsign: 'Magpie',
            intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false,
        });
        expect(own).toMatchObject({ callsign: 'Magpie', introShown: false, weekShown: false, tzShown: false });
        expect(own).not.toHaveProperty('intro');
        expect(own).not.toHaveProperty('utcOffset');
    });

    it('unknown keys are never written (the allowlist is the writer\'s own)', () => {
        const row = profilePatchRow({ callsign: 'Magpie', organization_id: 'org-x', user_id: 1, updated_by: 2, is_admin: true } as never);
        expect(row).toEqual({ callsign: 'Magpie' });
    });

    it('an empty PATCH writes nothing and answers the current profile', async () => {
        const own = await updateMyProfile(ORG, SUBJECT, {});
        expect(profileWrites()).toEqual([]);
        expect(own.callsign).toBe('Kestrel');
    });
});

describe('every value is re-checked; over-long is refused, never cut', () => {
    it('an intro of 161 characters is refused in words and nothing is written; 160 is kept whole', async () => {
        await expect(updateMyProfile(ORG, SUBJECT, { intro: 'x'.repeat(161) })).rejects.toThrow(INTRO_TOO_LONG_MESSAGE);
        expect(profileWrites()).toEqual([]);
        await updateMyProfile(ORG, SUBJECT, { intro: 'y'.repeat(160) });
        expect(profileOf(SUBJECT)?.intro).toBe('y'.repeat(160));
    });

    it('length counts characters as Postgres does (160 emoji are 160, not 320)', async () => {
        const emoji = '\u{1F680}'.repeat(160);
        await updateMyProfile(ORG, SUBJECT, { intro: emoji });
        expect(profileOf(SUBJECT)?.intro).toBe(emoji);
        await expect(updateMyProfile(ORG, SUBJECT, { intro: `${emoji}!` })).rejects.toThrow(INTRO_TOO_LONG_MESSAGE);
    });

    it('a week note of 41 is refused; a line break or a bidi override is refused, not stripped', async () => {
        await expect(updateMyProfile(ORG, SUBJECT, { weekNote: 'n'.repeat(41) })).rejects.toThrow(WEEK_NOTE_TOO_LONG_MESSAGE);
        await expect(updateMyProfile(ORG, SUBJECT, { intro: 'one\ntwo' })).rejects.toThrow(PLAIN_ONE_LINE_MESSAGE);
        await expect(updateMyProfile(ORG, SUBJECT, { intro: 'evil‮eman' })).rejects.toThrow(PLAIN_ONE_LINE_MESSAGE);
        expect(profileWrites()).toEqual([]);
    });

    it('callsigns: shape and reserved words in the member\'s words; blank clears it', async () => {
        await expect(updateMyProfile(ORG, SUBJECT, { callsign: 'K' })).rejects.toThrow(CALLSIGN_SHAPE_PROBLEM);
        await expect(updateMyProfile(ORG, SUBJECT, { callsign: 'x'.repeat(25) })).rejects.toThrow(CALLSIGN_SHAPE_PROBLEM);
        await expect(updateMyProfile(ORG, SUBJECT, { callsign: '-Kes' })).rejects.toThrow(CALLSIGN_SHAPE_PROBLEM);
        await expect(updateMyProfile(ORG, SUBJECT, { callsign: 'A.d-min' })).rejects.toThrow(CALLSIGN_RESERVED_PROBLEM);
        expect(profileWrites()).toEqual([]);
        await updateMyProfile(ORG, SUBJECT, { callsign: '   ' });
        expect(profileOf(SUBJECT)?.callsign).toBeNull();
    });

    it('the week: a valid value is kept; day state 3, a fraction or a string is refused; 0 and null clear it', async () => {
        const week = encodeWeek([2, 0, 0, 0, 0, 0, 1]);
        await updateMyProfile(ORG, SUBJECT, { weekDays: week });
        expect(profileOf(SUBJECT)?.week_days).toBe(week);
        for (const bad of [3, 1.5, '5', 16384, -1]) {
            await expect(updateMyProfile(ORG, SUBJECT, { weekDays: bad as never })).rejects.toThrow();
        }
        await updateMyProfile(ORG, SUBJECT, { weekDays: 0 });
        expect(profileOf(SUBJECT)?.week_days).toBeNull();
    });

    it('a switch must be a boolean', async () => {
        await expect(updateMyProfile(ORG, SUBJECT, { tzShown: 'true' as never })).rejects.toThrow();
        await expect(updateMyProfile(ORG, SUBJECT, { introShown: 1 as never })).rejects.toThrow();
    });
});

describe('the callsign is the org\'s, case-insensitive', () => {
    it('another member\'s callsign in any case is taken (the 23505, in words)', async () => {
        await expect(updateMyProfile(ORG, PEER, { callsign: 'KESTREL' })).rejects.toThrow(CALLSIGN_TAKEN_MESSAGE);
        // …both on the first save (insert) and on a later one (update).
        await updateMyProfile(ORG, PEER, { callsign: 'Magpie' });
        await expect(updateMyProfile(ORG, PEER, { callsign: 'kestrel' })).rejects.toThrow(CALLSIGN_TAKEN_MESSAGE);
        expect(profileOf(PEER)?.callsign).toBe('Magpie');
    });

    it('the same callsign in another org is not taken', async () => {
        h.db.state.tables.member_profiles.push({ user_id: FOREIGN, organization_id: OTHER_ORG, callsign: 'Magpie', intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false });
        await updateMyProfile(ORG, PEER, { callsign: 'Magpie' });
        expect(profileOf(PEER)?.callsign).toBe('Magpie');
    });
});

describe('the row is the member\'s own, in this org', () => {
    it.each([
        ['a Client (the Client ROLE ID)', CLIENT_SUBJECT, ORG],
        ['a departed member', DEPARTED, ORG],
        ['a member of another org', FOREIGN, ORG],
        ['a member id that does not exist', 4040, ORG],
    ])('%s writes nothing', async (_label, userId, org) => {
        await expect(updateMyProfile(org, userId, { callsign: 'Ghost' })).rejects.toThrow(/not found/);
        expect(profileWrites()).toEqual([]);
    });

    it('a Client role that cannot be placed fails closed: even a member\'s own profile is refused, nothing written', async () => {
        const { cache } = await import('../lib/cache');
        const roles = h.db.state.tables.roles as Array<{ name: string; is_system: boolean }>;
        // The system Client renamed beside a renamed Member: renamed alone it is still placed (the role left beside Member,
        // Dispatcher and Admin, lib/clientRolePlacement.ts); with two renamed nothing shows which is the Client.
        roles.find((r) => r.name === 'Client' && r.is_system)!.name = 'Customers';
        roles.find((r) => r.name === 'Member' && r.is_system)!.name = 'Crew';
        cache.invalidate(`system_roles:${ORG}`);
        try {
            await expect(updateMyProfile(ORG, SUBJECT, { callsign: 'Ghost' })).rejects.toThrow(/not found/);
            expect(profileWrites()).toEqual([]);
        } finally {
            cache.invalidate(`system_roles:${ORG}`);
        }
    });

    it('a missing org fails closed before any read', async () => {
        await expect(updateMyProfile('', SUBJECT, { callsign: 'Ghost' })).rejects.toThrow(/organizationId is required/);
        expect(h.db.state.requests).toEqual([]);
    });

    it('every write names the member AND the org', async () => {
        await updateMyProfile(ORG, SUBJECT, { weekShown: false });
        const w = profileWrites()[0];
        expect(w.calls).toEqual(expect.arrayContaining([['eq', 'user_id', SUBJECT], ['eq', 'organization_id', ORG]]));
    });
});

describe('realtime: user_update only when the callsign changed', () => {
    it('an intro, a week or a switch broadcasts nothing', async () => {
        await updateMyProfile(ORG, SUBJECT, { intro: 'New words.', introShown: true, weekShown: false, tzShown: false });
        expect(h.broadcasts).toEqual([]);
    });

    it('a new callsign broadcasts one id-only user_update', async () => {
        await updateMyProfile(ORG, SUBJECT, { callsign: 'Osprey' });
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'user_update', payload: { userId: SUBJECT } }]);
    });

    it('the same callsign sent again broadcasts nothing', async () => {
        await updateMyProfile(ORG, SUBJECT, { callsign: 'Kestrel' });
        expect(h.broadcasts).toEqual([]);
    });

    it('no history line for a member\'s own edit', async () => {
        await updateMyProfile(ORG, SUBJECT, { callsign: 'Osprey' });
        expect(h.changes).toEqual([]);
    });
});

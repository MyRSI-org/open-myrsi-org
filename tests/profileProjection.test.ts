import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb, type Row } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, CLIENT_ROLE, SECRET, VIEWERS, viewerOf, seedRecordOrg } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The offered profile on the wire — the member record's `profile` key
// =============================================================================
// Read through the REAL record reader over the 012-shaped fake. For anyone but the member:
//   - a hidden field and an empty one are the SAME BYTES (and a row with everything hidden is the
//     same `null` as no row at all), so a peer cannot tell "hid it" from "never wrote it";
//   - the UTC offset rides only while its switch is on, as a label like `UTC+1`;
//   - the member's IANA zone is on the wire for NOBODY, the member included.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isModuleOn: async () => true,
}));

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY } = await import('../lib/db/users');

const setProfile = (over: Row | null) => {
    h.db.state.tables.member_profiles = over === null ? [] : [{
        user_id: SUBJECT, organization_id: ORG, callsign: null, intro: null, intro_shown: false,
        week_days: null, week_note: null, week_shown: false, tz_shown: false, updated_at: '2026-09-01T00:00:00.000Z', updated_by: SUBJECT,
        ...over,
    }];
};

async function wire(viewerRow: Record<string, unknown>): Promise<{ text: string; rec: PersonnelRecord }> {
    const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
    if (!rec) throw new Error('expected a record');
    const text = JSON.stringify(rec);
    return { text, rec: JSON.parse(text) as PersonnelRecord };
}
const peerProfile = async () => JSON.stringify((await wire(VIEWERS.peer())).rec.profile);

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
});

describe('hidden ≡ empty, to anyone but the member', () => {
    it('an intro written but hidden reads exactly like no intro at all', async () => {
        setProfile({ intro: SECRET.hiddenIntro, intro_shown: false, callsign: 'Kestrel' });
        const hidden = await peerProfile();
        setProfile({ intro: null, intro_shown: false, callsign: 'Kestrel' });
        const empty = await peerProfile();
        expect(hidden).toBe(empty);
        expect(hidden).not.toContain(SECRET.hiddenIntro);
    });

    it('a switch on over an empty field reads like a switch off', async () => {
        setProfile({ intro: null, intro_shown: true, week_days: null, week_note: null, week_shown: true, callsign: 'Kestrel' });
        const onButEmpty = await peerProfile();
        setProfile({ callsign: 'Kestrel' });
        expect(onButEmpty).toBe(await peerProfile());
    });

    it('everything hidden, everything empty and no row at all are the same null', async () => {
        setProfile({ intro: 'x', week_days: 5, week_note: 'Evenings', intro_shown: false, week_shown: false, tz_shown: false });
        const allHidden = (await wire(VIEWERS.peer())).rec.profile;
        setProfile({});
        const allEmpty = (await wire(VIEWERS.peer())).rec.profile;
        setProfile(null);
        const noRow = (await wire(VIEWERS.peer())).rec.profile;
        expect([allHidden, allEmpty, noRow]).toEqual([null, null, null]);
    });

    it('no switch, stored value or `raw` block reaches a peer', async () => {
        setProfile({ intro: 'Shown words.', intro_shown: true, callsign: 'Kestrel', tz_shown: true });
        const { rec } = await wire(VIEWERS.peer());
        expect(Object.keys(rec.profile ?? {}).sort()).toEqual(['callsign', 'intro', 'utcOffset']);
    });

    it('the callsign shows whenever it is set: it has no hide switch', async () => {
        setProfile({ callsign: 'Kestrel' });
        expect((await wire(VIEWERS.peer())).rec.profile).toEqual({ callsign: 'Kestrel' });
    });
});

describe('the timezone offset', () => {
    it('rides as a label only while its switch is on', async () => {
        setProfile({ tz_shown: false, callsign: 'Kestrel' });
        expect((await wire(VIEWERS.peer())).rec.profile).not.toHaveProperty('utcOffset');
        setProfile({ tz_shown: true, callsign: 'Kestrel' });
        const offset = (await wire(VIEWERS.peer())).rec.profile?.utcOffset;
        expect(offset).toMatch(/^UTC([+-]\d{1,2}(:\d{2})?)?$/);
    });

    it('the IANA zone is never on the wire — not for a peer, not for HR, not for the member', async () => {
        setProfile({ tz_shown: true, callsign: 'Kestrel' });
        for (const v of [VIEWERS.peer(), VIEWERS.hr(), VIEWERS.self()]) {
            const { text } = await wire(v);
            expect(text).not.toContain(SECRET.zone);
            expect(text).not.toContain('London');
        }
    });

    it('a member with no readable app timezone shows no offset, whatever the switch says', async () => {
        h.db.state.fullUserRows = h.db.state.fullUserRows.map((r) => (r.id === SUBJECT ? { ...r, timezone: 'Not/AZone' } : r));
        setProfile({ tz_shown: true, callsign: 'Kestrel' });
        expect((await wire(VIEWERS.peer())).rec.profile).toEqual({ callsign: 'Kestrel' });
        const own = (await wire(VIEWERS.self())).rec.profile as unknown as Record<string, unknown>;
        expect(own).toMatchObject({ tzShown: true, hasTimezone: false });
        expect(own).not.toHaveProperty('utcOffset');
    });
});

describe('the member reads their own profile whole', () => {
    it('the switches and the stored values ride beside the view, a hidden intro included', async () => {
        setProfile({ intro: SECRET.hiddenIntro, intro_shown: false, callsign: 'Kestrel', week_days: 5, week_shown: false });
        const own = (await wire(VIEWERS.self())).rec.profile as unknown as Record<string, unknown>;
        expect(own).toMatchObject({
            callsign: 'Kestrel', introShown: false, weekShown: false, tzShown: false, hasTimezone: true,
            raw: { intro: SECRET.hiddenIntro, weekDays: 5, weekNote: null },
        });
        // The view keys are exactly what a peer sees: the hidden intro is in `raw`, not in `intro`.
        expect(own).not.toHaveProperty('intro');
    });

    it('with no row the member still gets their (empty, all-hidden) profile — null is kept for a failed read', async () => {
        setProfile(null);
        const own = (await wire(VIEWERS.self())).rec.profile;
        expect(own).toEqual({ introShown: false, weekShown: false, tzShown: false, languagesShown: false, craftShown: false, hasTimezone: true, raw: { intro: null, weekDays: null, weekNote: null, languages: [], craft: null } });
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, OTHER_ORG, SUBJECT, PEER, CLIENT_ROLE, HR, HR_ROLE, VIEWERS, viewerOf, seedRecordOrg, fullUserRow } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The onboarding track on the member's record
// =============================================================================
// The sponsor's notice says "Open their record to see their onboarding", and the server lets the sponsor tick; the
// Onboarding page is hr:recruiter's. So the REAL reader (lib/db/memberRecord.ts) over the PostgREST-shaped fake carries
// the open track to the member and to the track's own sponsor only (the sponsor filter in SQL for anyone else), with the
// org's checklist and the ticks; the probation end only for a viewer who reads probation; nothing while People Ops is off;
// and "unavailable", never nothing, to the member when it could not be read.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    hrOn: true as boolean | null,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async (_org: string, key: string) => (key === 'hr' ? h.hrOn : true),
}));

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY } = await import('../lib/db/users');

const TRACK = '0b1d0000-0000-4000-8000-000000000001';
const ITEM = (n: number) => `0b1d0000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const ENDS = '2026-10-30T00:00:00.000Z';

const read = async (viewerRow: Record<string, unknown>): Promise<PersonnelRecord> => {
    const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
    if (!rec) throw new Error('expected a record');
    return JSON.parse(JSON.stringify(rec)) as PersonnelRecord;
};

beforeEach(() => {
    h.db = makeRecordDb();
    h.hrOn = true;
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    const t = h.db.state.tables as Record<string, Array<Record<string, unknown>>>;
    t.hr_onboarding_tracks = [
        { id: TRACK, organization_id: ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-09-28T00:00:00.000Z', started_at: '2026-09-30T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: PEER, verdict: null },
        // A closed track of theirs, and another org's open one: never read.
        { id: '0b1d0000-0000-4000-8000-000000000002', organization_id: ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-01-01T00:00:00.000Z', started_at: '2026-01-02T00:00:00.000Z', ends_at: '2026-02-01T00:00:00.000Z', sponsor_user_id: 77, verdict: 'confirmed' },
        { id: '0b1d0000-0000-4000-8000-000000000003', organization_id: OTHER_ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-09-28T00:00:00.000Z', started_at: null, ends_at: null, sponsor_user_id: PEER, verdict: null },
    ];
    t.hr_onboarding_checklist_items = [
        { id: ITEM(1), organization_id: ORG, label: 'RSI handle verified', position: 1, archived_at: null },
        { id: ITEM(2), organization_id: ORG, label: 'Comms check with sponsor', position: 2, archived_at: null },
        { id: ITEM(3), organization_id: ORG, label: 'An old item', position: 3, archived_at: '2026-09-01T00:00:00.000Z' },
    ];
    t.hr_onboarding_ticks = [
        { id: 1, organization_id: ORG, track_id: TRACK, item_id: ITEM(1), ticked_by: PEER, ticked_at: '2026-10-01T00:00:00.000Z' },
        { id: 2, organization_id: ORG, track_id: TRACK, item_id: ITEM(3), ticked_by: PEER, ticked_at: '2026-09-01T00:00:00.000Z' },
    ];
});

describe('who reads the onboarding track on a member\'s record', () => {
    it('the track\'s sponsor: the checklist with its ticks, and the tick; no probation date', async () => {
        const rec = await read(VIEWERS.peer());
        expect(rec.onboarding).toEqual({
            state: 'ok',
            data: {
                trackId: TRACK, started: true, endsAt: null, sponsorUserId: PEER,
                checklist: [{ id: ITEM(1), label: 'RSI handle verified' }, { id: ITEM(2), label: 'Comms check with sponsor' }],
                tickedItemIds: [ITEM(1)], mayTick: true, sponsorWord: null,
            },
        });
    });

    it("the sponsor's word reaches the sponsor only: never the member, never HR on the record", async () => {
        const t = (h.db.state.tables as Record<string, Array<Record<string, unknown>>>).hr_onboarding_tracks[0];
        t.sponsor_word = 'Took the medic seat without being asked.';
        t.sponsor_word_at = '2026-10-13T09:00:00.000Z';
        const peer = await read(VIEWERS.peer());
        expect(peer.onboarding).toMatchObject({ state: 'ok', data: { sponsorWord: { text: 'Took the medic seat without being asked.', at: '2026-10-13T09:00:00.000Z' } } });
        const self = await read(VIEWERS.self());
        expect(self.onboarding).toMatchObject({ state: 'ok', data: { trackId: TRACK } });
        expect((self.onboarding as { data: object }).data).not.toHaveProperty('sponsorWord');
        expect(JSON.stringify(self)).not.toContain('medic seat');
        expect(JSON.stringify(await read(VIEWERS.hr()))).not.toContain('medic seat');
    });

    it('the member: their checklist and their probation end, never the tick', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.onboarding).toMatchObject({ state: 'ok', data: { trackId: TRACK, endsAt: ENDS, mayTick: false, tickedItemIds: [ITEM(1)] } });
    });

    it.each([
        ['HR (not the sponsor)', VIEWERS.hr],
        ['a dispatcher', VIEWERS.dispatcher],
        ['another member', () => fullUserRow(35, { role_id: 2, __perms: ['user:view:roster', 'hr:view'] })],
    ])('%s reads nothing: no key, no label, no track id', async (_label, viewer) => {
        const rec = await read(viewer());
        expect(rec).not.toHaveProperty('onboarding');
        expect(JSON.stringify(rec)).not.toContain(TRACK);
        expect(JSON.stringify(rec)).not.toContain('Comms check with sponsor');
    });

    it('People Ops off: nothing, even for the member and the sponsor', async () => {
        h.hrOn = false;
        expect(await read(VIEWERS.self())).not.toHaveProperty('onboarding');
        expect(await read(VIEWERS.peer())).not.toHaveProperty('onboarding');
    });

    it('a read that failed is "unavailable" to the member (never "no onboarding"); to anyone else nothing', async () => {
        h.db.state.fail.hr_onboarding_tracks = { code: 'XX000', message: 'down' };
        expect((await read(VIEWERS.self())).onboarding).toEqual({ state: 'unavailable' });
        expect(await read(VIEWERS.peer())).not.toHaveProperty('onboarding');
    });

    it('a switch that could not be read is "unavailable" to the member', async () => {
        h.hrOn = null;
        expect((await read(VIEWERS.self())).onboarding).toEqual({ state: 'unavailable' });
        expect(await read(VIEWERS.peer())).not.toHaveProperty('onboarding');
    });
});

// The Manage tab's Start onboarding is offered only while the member holds no open track. The fact rides the record for a
// holder of hr:manager on another member's record while People Ops is on (the same fact People Ops' onboarding list gives
// them), a boolean and nothing of the track; absent for anyone else, on your own record, and when not told.
describe('whether they hold an open track, for the Manage tab', () => {
    const manager = () => fullUserRow(HR, { role_id: HR_ROLE, __perms: ['user:view:roster', 'hr:manager'] });
    const tracks = () => (h.db.state.tables as Record<string, Array<Record<string, unknown>>>).hr_onboarding_tracks;

    it('hr:manager reads true while the open track stands, and false once only a decided one and another org\'s are left', async () => {
        const rec = await read(manager());
        expect(rec.onboardingOpen).toBe(true);
        expect(rec).not.toHaveProperty('onboarding');
        expect(JSON.stringify(rec)).not.toContain(TRACK);
        tracks().splice(0, 1);
        expect((await read(manager())).onboardingOpen).toBe(false);
    });

    it('nobody else reads it: hr:recruiter, a dispatcher, the member on their own record (even holding hr:manager)', async () => {
        expect(await read(VIEWERS.hr())).not.toHaveProperty('onboardingOpen');
        expect(await read(VIEWERS.dispatcher())).not.toHaveProperty('onboardingOpen');
        expect(await read(fullUserRow(SUBJECT, { __perms: ['user:view:roster', 'hr:manager'] }))).not.toHaveProperty('onboardingOpen');
    });

    it('People Ops off, a switch that could not be read, or a read that failed: not said at all (never "no track")', async () => {
        h.hrOn = false;
        expect(await read(manager())).not.toHaveProperty('onboardingOpen');
        h.hrOn = null;
        expect(await read(manager())).not.toHaveProperty('onboardingOpen');
        h.hrOn = true;
        h.db.state.fail.hr_onboarding_tracks = { code: 'XX000', message: 'down' };
        expect(await read(manager())).not.toHaveProperty('onboardingOpen');
    });
});

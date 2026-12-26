import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, OTHER_ORG, SUBJECT, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg, fullUserRow } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// Probation dates on a member's record
// =============================================================================
// "Members see their own probation on their own record, and HR and people who edit members see it on
// anyone's. Other members don't see it." The REAL reader (lib/db/memberRecord.ts) over the
// PostgREST-shaped fake: the record's subject is rebuilt from the STRIPPED users row, so the strip
// (lib/db/userFilters.ts, mayReadProbation) is the one gate for the roster, user_detail and the
// record. A withheld date is `null`, the same bytes as "not on probation". The subject is on probation
// until on their open started onboarding track, the date's one source. The fixtures are Lane B's, used
// read-only.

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

const read = async (viewerRow: Record<string, unknown>): Promise<PersonnelRecord> => {
    const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
    if (!rec) throw new Error('expected a record');
    return JSON.parse(JSON.stringify(rec)) as PersonnelRecord; // what res.json puts on the wire
};

const TRACK = '0c5d0000-0000-4000-8000-000000000001';
const tracks = () => (h.db.state.tables as Record<string, Array<Record<string, unknown>>>);

beforeEach(() => {
    h.db = makeRecordDb();
    h.hrOn = true;
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    tracks().hr_onboarding_tracks = [
        { id: TRACK, organization_id: ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-09-01T00:00:00.000Z', started_at: '2026-09-02T00:00:00.000Z', ends_at: '2026-10-01', sponsor_user_id: null, verdict: null },
        // A closed track of theirs and another org's open one: never the source.
        { id: '0c5d0000-0000-4000-8000-000000000002', organization_id: ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-01-01T00:00:00.000Z', started_at: '2026-01-02T00:00:00.000Z', ends_at: '2026-12-31', sponsor_user_id: null, verdict: 'confirmed' },
        { id: '0c5d0000-0000-4000-8000-000000000003', organization_id: OTHER_ORG, user_id: SUBJECT, case_id: null, accepted_at: '2026-09-01T00:00:00.000Z', started_at: '2026-09-02T00:00:00.000Z', ends_at: '2026-11-30', sponsor_user_id: null, verdict: null },
    ];
});

describe('who reads a member\'s probation end on their record', () => {
    it('the member reads their own', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.subject.isSelf).toBe(true);
        expect(rec.subject.probationEnd).toBe('2026-10-01');
    });

    it('HR (hr:recruiter, admin:user:update) reads it', async () => {
        const rec = await read(VIEWERS.hr());
        expect(rec.subject.probationEnd).toBe('2026-10-01');
    });

    it('a peer (the Member defaults, hr:view among them) reads null: the same bytes as "not on probation"', async () => {
        const rec = await read(VIEWERS.peer());
        expect(rec.subject.isSelf).toBe(false);
        expect(rec.subject).toHaveProperty('probationEnd', null);
        expect(JSON.stringify(rec)).not.toContain('2026-10-01');
    });

    it('a dispatcher (request:dispatch, operations:manage) reads null', async () => {
        const rec = await read(VIEWERS.dispatcher());
        expect(rec.subject).toHaveProperty('probationEnd', null);
        expect(JSON.stringify(rec)).not.toContain('2026-10-01');
    });

    it('a roster-only staff role reads null', async () => {
        const rec = await read(VIEWERS.rosterOnly());
        expect(rec.subject).toHaveProperty('probationEnd', null);
    });

    it.each([
        ['admin:user:update (edits members)', 'admin:user:update'],
        ['hr:manager', 'hr:manager'],
        ['hr:admin', 'hr:admin'],
    ])('a viewer holding only %s beside the roster reads it', async (_label, perm) => {
        const rec = await read(fullUserRow(33, { role_id: 8, __perms: ['user:view:roster', perm] }));
        expect(rec.subject.probationEnd).toBe('2026-10-01');
    });

    it('a subject NOT on probation reads null for HR too (the withheld null is indistinguishable)', async () => {
        tracks().hr_onboarding_tracks = tracks().hr_onboarding_tracks.filter((t) => t.id !== TRACK);
        const rec = await read(VIEWERS.hr());
        expect(rec.subject).toHaveProperty('probationEnd', null);
    });
});

describe('the probation end has one source, the open started onboarding track', () => {
    it('the v15 users.probation_end stamp alone draws nothing: no track, no line, for the member or HR', async () => {
        const rows = h.db.state.fullUserRows as Array<Record<string, unknown>>;
        expect(rows.find((r) => r.id === SUBJECT)?.probation_end).toBe('2026-10-01');
        tracks().hr_onboarding_tracks = [];
        expect((await read(VIEWERS.self())).subject).toHaveProperty('probationEnd', null);
        expect((await read(VIEWERS.hr())).subject).toHaveProperty('probationEnd', null);
    });

    it('the track is the source whatever the users row says; an accepted track not yet started has no end to say', async () => {
        const rows = h.db.state.fullUserRows as Array<Record<string, unknown>>;
        const subject = rows.find((r) => r.id === SUBJECT);
        if (!subject) throw new Error('fixture: no subject row');
        subject.probation_end = null;
        expect((await read(VIEWERS.hr())).subject.probationEnd).toBe('2026-10-01');
        const open = tracks().hr_onboarding_tracks.find((t) => t.id === TRACK) as Record<string, unknown>;
        open.started_at = null;
        open.ends_at = null;
        expect((await read(VIEWERS.self())).subject).toHaveProperty('probationEnd', null);
    });

    it('People Ops off, or a switch or a track read that could not be told, draws no line and still opens the record', async () => {
        h.hrOn = false;
        expect((await read(VIEWERS.self())).subject).toHaveProperty('probationEnd', null);
        h.hrOn = null;
        expect((await read(VIEWERS.hr())).subject).toHaveProperty('probationEnd', null);
        h.hrOn = true;
        h.db.state.fail.hr_onboarding_tracks = { code: 'XX000', message: 'down' };
        const rec = await read(VIEWERS.hr());
        expect(rec.subject).toHaveProperty('probationEnd', null);
        expect(rec.subject.id).toBe(SUBJECT);
    });
});

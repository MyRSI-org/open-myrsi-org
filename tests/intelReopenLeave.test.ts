import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The REAL writers against the row-store fake. intel:reopen_report (intel:verify): an accepted or rejected report
// back to UNVERIFIED in ONE compare-and-set, its
//     accepted_* and rejected_* cleared; an accepted one recomputes its subject; the subject's AI reads go; the verifiers
//     who clear it owe its review again through the filing path, which accept, reject, withdraw and delete still close;
//     its filer is told in generic words. A crossing decision or a second reopen is a 409 with nothing written or told.
//   intel:leave_task (intel:create): only the actor's own taker row comes off, only while the task is open; a leave that
//     crossed the close is put back and refused.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    gate: null as null | (() => Promise<unknown>),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; }),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));
// A delete's first await after its read (dropAiReads) is where a crossing act (h.gate) runs to its end; unset, it passes through.
vi.mock('../lib/db/intelCommon', async (importOriginal) => {
    const orig = await importOriginal<typeof import('../lib/db/intelCommon')>();
    return {
        ...orig,
        dropAiReads: async (org: string, ids: ReadonlyArray<string | null | undefined>) => {
            if (h.gate) { const g = h.gate; h.gate = null; await g(); }
            return orig.dropAiReads(org, ids);
        },
    };
});
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({
        ids: permission === 'intel:manage' ? [14] : permission === 'intel:verify' ? [12, 13, 14] : [11, 12, 13, 14, 15],
        saturated: false,
    })),
    // The filer opens files (intel:view), so what they are told opens the record on the subject's file.
    userHoldsPermission: vi.fn(async () => true),
}));

const records = await import('../lib/db/intelRecords');
const tasks = await import('../lib/db/intelTasks');
const { INTEL_NOTICE_SOURCES } = await import('../lib/db/intelNotices');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-00000000d101';
const R1 = '00000000-0000-4000-8000-00000000d201';
const T1 = '00000000-0000-4000-8000-00000000d301';

async function refused(p: Promise<unknown>): Promise<Error & { clientCode?: string; httpStatus?: number }> {
    try { await p; } catch (e) { return e as Error & { clientCode?: string; httpStatus?: number }; }
    throw new Error('expected a refusal');
}
const rec = () => h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>;
const owedFor = () => h.notices.filter((n) => n.kind === 'action' && n.source === INTEL_NOTICE_SOURCES.report && n.sourceId === R1);
const toldFiler = () => h.notices.filter((n) => n.type === 'intel_reopened');
const aiRead = { id: 'a1a1a1a1-0000-4000-8000-00000000d001', organization_id: ORG, subject_id: S1, generated_by: MANAGE, used_max_level: 0, used_markers: [], summary: 'A read.', model: 'm', generated_at: '2026-10-11T00:00:00.000Z' };
const task = (over: Record<string, unknown> = {}) => ({
    id: T1, organization_id: ORG, question: 'Still there?', detail: null, subject_id: S1, platform_location_id: null, priority: 'standing',
    window_starts_at: '2026-10-01T00:00:00.000Z', window_ends_at: null, classification_level: 0, posted_by: LOW, posted_at: '2026-10-01T00:00:00.000Z',
    closed_at: null, closed_by: null, closed_reason: null, ...over,
});

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    h.gate = null;
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        intel_reports: [record(R1, S1)],
        intel_ai_reads: [aiRead],
        intel_collection_tasks: [task()],
        intel_task_takers: [],
    });
});

describe('intel:reopen_report', () => {
    it('an accepted report: back to unverified, its acceptance cleared, the subject worked out again, its AI reads gone', async () => {
        await records.acceptReport(ORG, actor(LOW), { reportId: R1 });
        expect(rec()).toMatchObject({ review_state: 'accepted', accepted_by: LOW });
        h.db.tables.intel_ai_reads = [aiRead];
        const standingWrites = h.db.writes('intel_standings').length;
        h.notices = [];
        await records.reopenReport(ORG, actor(HIGH), { reportId: R1 });
        expect(rec()).toMatchObject({ review_state: 'unverified', accepted_at: null, accepted_by: null, rejected_at: null, rejected_by: null, rejected_reason: null });
        expect(h.db.writes('intel_standings').length).toBeGreaterThan(standingWrites);
        expect(h.db.rows('intel_ai_reads')).toEqual([]);
    });

    it('the verifiers who clear it owe its review again (never its filer), and an acceptance still closes that row', async () => {
        await records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'Not enough.' });
        h.notices = [];
        h.resolves = [];
        await records.reopenReport(ORG, actor(LOW), { reportId: R1 });
        const [owed] = owedFor();
        expect(owed).toMatchObject({ category: 'work', link: '?view=intel&page=queue', signal: 'audience', signalAudience: { permission: 'intel:verify' } });
        expect((owed.to as { users: number[] }).users).not.toContain(FILER);
        expect(h.resolves.filter((r) => r.sourceId === R1)).toEqual([]);
        await records.acceptReport(ORG, actor(LOW), { reportId: R1 });
        expect(h.resolves.filter((r) => r.source === INTEL_NOTICE_SOURCES.report && r.sourceId === R1)).toHaveLength(1);
    });

    it("a partner's record owes no review when reopened (as its import did not), so a block of its source strands nothing", async () => {
        const PARTNER = '00000000-0000-4000-8000-00000000cccc';
        h.db.tables.intel_reports = [record(R1, S1, {
            origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'accepted', accepted_at: '2026-10-02T00:00:00.000Z', accepted_by: HIGH,
        })];
        await records.reopenReport(ORG, actor(HIGH), { reportId: R1 });
        expect(rec()).toMatchObject({ review_state: 'unverified', accepted_by: null });
        expect(owedFor()).toEqual([]);
        // Its source blocked: the record is the ONE 404 to everyone, and no owed row points at a queue that does not list it.
        h.db.tables.intel_source_tiers = [{ id: '00000000-0000-4000-8000-0000000071e1', organization_id: ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'blocked', set_by: MANAGE, set_at: '2026-12-01T00:00:00.000Z', drift_reason: null, drifted_at: null }];
        const tries = await Promise.allSettled([records.acceptReport(ORG, actor(MANAGE), { reportId: R1 }), records.deleteReport(ORG, actor(MANAGE), R1)]);
        expect(tries.map((t) => t.status)).toEqual(['rejected', 'rejected']);
        expect(h.notices.filter((n) => n.kind === 'action')).toEqual([]);
    });

    it('a rejected report: back to unverified, the reason cleared; it weighed nothing, so nothing is worked out again', async () => {
        await records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'Not enough.' });
        const standingWrites = h.db.writes('intel_standings').length;
        await records.reopenReport(ORG, actor(LOW), { reportId: R1 });
        expect(rec()).toMatchObject({ review_state: 'unverified', rejected_at: null, rejected_by: null, rejected_reason: null });
        expect(h.db.writes('intel_standings').length).toBe(standingWrites);
    });

    it('its filer is told, in generic words with a link to the record; an officer reopening their own report is not', async () => {
        await records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'Not enough.' });
        h.notices = [];
        await records.reopenReport(ORG, actor(LOW), { reportId: R1 });
        const [told] = toldFiler();
        expect(told).toMatchObject({ to: { users: [FILER] }, kind: 'fyi', category: 'about_me', title: 'Your report is back for review', link: `?view=intel&subject=${S1}&tab=record`, push: false });
        expect(JSON.stringify(told)).not.toMatch(/Seen at the pads|Not enough|Target/);
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: LOW, review_state: 'rejected' })];
        h.notices = [];
        await records.reopenReport(ORG, actor(LOW), { reportId: R1 });
        expect(toldFiler()).toEqual([]);
    });

    it('only a decided report or encounter: waiting, withdrawn and decision records are refused in words, nothing written', async () => {
        expect(await refused(records.reopenReport(ORG, actor(LOW), { reportId: R1 }))).toMatchObject({ clientCode: 'REPORT_OPEN', httpStatus: 409 });
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'withdrawn' })];
        expect(await refused(records.reopenReport(ORG, actor(LOW), { reportId: R1 }))).toMatchObject({ clientCode: 'REPORT_WITHDRAWN', httpStatus: 409 });
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', record_kind: 'decision' })];
        expect(await refused(records.reopenReport(ORG, actor(MANAGE, { permissions: [...(actor(MANAGE).permissions ?? []), 'request:dispatch'] }), { reportId: R1 }))).toMatchObject({ clientCode: 'NOT_REVIEWED', httpStatus: 409 });
        expect(h.db.writes('intel_reports')).toEqual([]);
        expect(h.notices).toEqual([]);
    });

    it('a report above the officer is its ONE 404', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', classification_level: 3 })];
        const e = await refused(records.reopenReport(ORG, actor(LOW), { reportId: R1 }));
        expect(e.message).toBe('That record is no longer available.');
        expect(rec().review_state).toBe('accepted');
    });

    it('a crossing reopen lands first: this one is a 409 in words, and nobody is told or owed anything twice', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-11T00:00:00.000Z' })];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { Object.assign(rec(), { review_state: 'unverified', accepted_by: null, accepted_at: null }); } });
        const e = await refused(records.reopenReport(ORG, actor(HIGH), { reportId: R1 }));
        expect(e).toMatchObject({ clientCode: 'REPORT_MOVED', httpStatus: 409 });
        expect(owedFor()).toEqual([]);
        expect(toldFiler()).toEqual([]);
    });

    it('a crossing rejection of an accepted report is refused (the compare-and-set is on the state this request read)', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: LOW })];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { Object.assign(rec(), { review_state: 'rejected', rejected_reason: 'Wrong.' }); } });
        expect(await refused(records.reopenReport(ORG, actor(HIGH), { reportId: R1 }))).toMatchObject({ clientCode: 'REPORT_MOVED' });
        expect(rec()).toMatchObject({ review_state: 'rejected', rejected_reason: 'Wrong.' });
    });

    // A delete judged the owed row on the row it READ; a reopen landing between its read and its write made the decided
    // report wait again and wrote the verifiers' owed row, which nothing then closed.
    const closedFor = () => h.resolves.filter((r) => r.source === INTEL_NOTICE_SOURCES.report && r.sourceId === R1);
    it('a reopen crossing deleteReport: the owed row it wrote is closed once the report is gone', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-11T00:00:00.000Z' })];
        h.gate = () => records.reopenReport(ORG, actor(HIGH), { reportId: R1 });
        await records.deleteReport(ORG, actor(MANAGE), R1);
        expect(h.db.rows('intel_reports').find((r) => r.id === R1)).toBeUndefined();
        expect(owedFor().length).toBeGreaterThan(0);
        expect(closedFor().length).toBeGreaterThan(0);
    });

    it('a reopen crossing bulkDelete: the same', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-11T00:00:00.000Z' })];
        h.gate = () => records.reopenReport(ORG, actor(HIGH), { reportId: R1 });
        await records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1] });
        expect(h.db.rows('intel_reports').find((r) => r.id === R1)).toBeUndefined();
        expect(owedFor().length).toBeGreaterThan(0);
        expect(closedFor().length).toBeGreaterThan(0);
    });

    // The count is what was deleted, not what was read: a record another delete took between the two is not counted.
    it('bulkDelete answers the records it deleted, not the records it read', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted' })];
        h.gate = async () => { h.db.tables.intel_reports = []; };
        expect(await records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1] })).toEqual({ reports: 0, advisories: 0 });
    });

    it('a delete of a decided report nobody reopened closes no owed row', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-11T00:00:00.000Z' })];
        await records.deleteReport(ORG, actor(MANAGE), R1);
        expect(closedFor()).toEqual([]);
    });

    // The owed row went to the audience of the level and caveats read BEFORE the claim; an intel:manage reclassify of the
    // accepted record landing in between left a verifier it put the record above owing it.
    it('a reclassify crossing the reopen: the verifiers who clear the record as it now stands owe it, and nobody it was put above', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_by: HIGH, accepted_at: '2026-10-11T00:00:00.000Z', classification_level: 1 })];
        h.db.tables.intel_report_limiting_markers = [];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => {
            rec().classification_level = 3;
            h.db.tables.intel_report_limiting_markers = [{ report_id: R1, marker_id: 7 }];
        } });
        await records.reopenReport(ORG, actor(MANAGE), { reportId: R1 });
        const [row] = owedFor();
        expect(row).toBeDefined();
        const to = (row.to as { users: number[] }).users;
        expect(to).toContain(HIGH);
        expect(to).not.toContain(LOW);
    });

    it('a task its acceptance closed stays closed', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { task_id: T1 })];
        await records.acceptReport(ORG, actor(LOW), { reportId: R1 });
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ closed_reason: 'answered' });
        await records.reopenReport(ORG, actor(LOW), { reportId: R1 });
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ closed_reason: 'answered' });
        expect(h.db.rows('intel_collection_tasks')[0].closed_at).not.toBeNull();
    });
});

describe('intel:leave_task', () => {
    const taker = (userId: number) => ({ task_id: T1, organization_id: ORG, user_id: userId, taken_at: '2026-10-02T00:00:00.000Z' });

    it("takes off the actor's own row and nobody else's", async () => {
        h.db.tables.intel_task_takers = [taker(FILER), taker(LOW)];
        await tasks.leaveTask(ORG, actor(FILER), { taskId: T1 });
        expect(h.db.rows('intel_task_takers').map((r) => r.user_id)).toEqual([LOW]);
    });

    it("a member not on it is refused in words; a closed task keeps every name", async () => {
        h.db.tables.intel_task_takers = [taker(LOW)];
        expect(await refused(tasks.leaveTask(ORG, actor(FILER), { taskId: T1 }))).toMatchObject({ clientCode: 'NOT_TAKEN', httpStatus: 409 });
        h.db.tables.intel_task_takers = [taker(FILER)];
        h.db.tables.intel_collection_tasks = [task({ closed_at: '2026-10-03T00:00:00.000Z', closed_reason: 'withdrawn' })];
        expect(await refused(tasks.leaveTask(ORG, actor(FILER), { taskId: T1 }))).toMatchObject({ clientCode: 'TASK_CLOSED', httpStatus: 409 });
        expect(h.db.rows('intel_task_takers')).toHaveLength(1);
    });

    it('a task above the member is its ONE 404', async () => {
        h.db.tables.intel_collection_tasks = [task({ classification_level: 3 })];
        h.db.tables.intel_task_takers = [taker(FILER)];
        const e = await refused(tasks.leaveTask(ORG, actor(FILER), { taskId: T1 }));
        expect(e.message).toBe('That task is no longer available.');
        expect(h.db.rows('intel_task_takers')).toHaveLength(1);
    });

    it('a leave that crossed the close is put back as it was, and refused', async () => {
        h.db.tables.intel_task_takers = [taker(FILER)];
        h.db.beforeWrite.push({ table: 'intel_task_takers', verb: 'delete', run: () => { Object.assign(h.db.rows('intel_collection_tasks')[0], { closed_at: '2026-10-03T00:00:00.000Z', closed_reason: 'answered' }); } });
        expect(await refused(tasks.leaveTask(ORG, actor(FILER), { taskId: T1 }))).toMatchObject({ clientCode: 'TASK_CLOSED' });
        expect(h.db.rows('intel_task_takers')).toEqual([expect.objectContaining({ user_id: FILER, taken_at: '2026-10-02T00:00:00.000Z' })]);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// One waiting or accepted report onto the right subject in ONE guarded write, both
//     subjects worked out again, the handle as filed kept, nobody told; a stale screen, a crossing act, another org's
//     subject and a reader who does not clear it are refused with nothing written. An acceptance, a reopen and a delete
//     that crossed a move follow the report instead of putting it back.
//   A filing that names a task and sends no level starts at the task's; a level sent stands.
//   An answer tells the officer who asked, and only while it is of use to them.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    audits: [] as unknown[],
    /** Who holds what, by member id. */
    holds: {} as Record<number, string[]>,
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
vi.mock('../lib/audit', () => ({ securityAudit: (r: unknown) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({
        ids: Object.entries(h.holds).filter(([, p]) => p.includes(permission)).map(([id]) => Number(id)), saturated: false,
    })),
    userHoldsPermission: vi.fn(async (_org: string, id: number, permission: string) => (h.holds[id] ?? []).includes(permission)),
}));

const records = await import('../lib/db/intelRecords');
const { INTEL_NOTICE_SOURCES } = await import('../lib/db/intelNotices');
const { ORG, OTHER, FILER, LOW, HIGH, MANAGE, ADMIN, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { capturedRealtimeSignals } = await import('./helpers/realtimeCapture');

const id = (n: string) => `00000000-0000-4000-8000-0000000${n}`;
const WRONG = id('0e101');
const RIGHT = id('0e102');
const FOREIGN = id('0e103');
const GUILD = id('0e104');
const HIDDEN = id('0e105');
const R1 = id('0e201');
const R2 = id('0e202');
const T1 = id('0e301');

async function refused(p: Promise<unknown>): Promise<Error & { clientCode?: string; httpStatus?: number }> {
    try { await p; } catch (e) { return e as Error & { clientCode?: string; httpStatus?: number }; }
    throw new Error('expected a refusal');
}
const rec = (rid = R1) => h.db.rows('intel_reports').find((r) => r.id === rid) as Record<string, unknown>;
const recomputed = () => new Set(h.db.writes('intel_standings').flatMap((w) => JSON.stringify(w).match(/0e10\d/g) ?? []).map((s) => id(s)));
const move = (by: number, over: Record<string, unknown> = {}) => records.moveReport(ORG, actor(by), { reportId: R1, fromSubjectId: WRONG, subjectId: RIGHT, ...over });
const question = (over: Record<string, unknown> = {}) => ({
    id: 41, organization_id: ORG, report_id: R1, question: 'Which pad?', asked_by: LOW, asked_at: '2026-10-11T00:00:00.000Z', answer: null, answered_at: null, answered_by: null, ...over,
});
const task = (over: Record<string, unknown> = {}) => ({
    id: T1, organization_id: ORG, question: 'Still there?', detail: null, subject_id: RIGHT, platform_location_id: null, priority: 'standing',
    window_starts_at: '2026-10-01T00:00:00.000Z', window_ends_at: null, classification_level: 1, posted_by: LOW, posted_at: '2026-10-01T00:00:00.000Z',
    closed_at: null, closed_by: null, closed_reason: null, ...over,
});
const aiRead = (sid: string, n: number) => ({ id: id(`0e40${n}`), organization_id: ORG, subject_id: sid, generated_by: MANAGE, used_max_level: 0, used_markers: [], summary: 'A read.', model: 'm', generated_at: '2026-10-11T00:00:00.000Z' });

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    h.holds = {
        [FILER]: ['intel:view', 'intel:create'], [LOW]: ['intel:view', 'intel:create', 'intel:verify'], [HIGH]: ['intel:view', 'intel:create', 'intel:verify'],
        [MANAGE]: ['intel:view', 'intel:create', 'intel:verify', 'intel:manage'], [ADMIN]: ['intel:view', 'intel:create'],
    };
    seedWorld(h.db, {
        intel_subjects: [
            subject(WRONG, 'Targit'), subject(RIGHT, 'Target'), subject(FOREIGN, 'Target', { organization_id: OTHER }),
            subject(GUILD, 'VANTAREACH', { kind: 'org' }), subject(HIDDEN, 'Sealed'),
        ],
        // RIGHT is on file for every reader; HIDDEN's only record is above LOW.
        intel_reports: [
            record(R1, WRONG, { target_id: 'Targit', affiliated_org: 'VANTAREACH' }), record(R2, RIGHT, { review_state: 'accepted' }),
            record(id('0e203'), HIDDEN, { target_id: 'Sealed', classification_level: 3 }), record(id('0e204'), GUILD, { target_id: 'VANTAREACH', subject_type: 'Organization' }),
        ],
        intel_ai_reads: [aiRead(WRONG, 1), aiRead(RIGHT, 2)],
        intel_collection_tasks: [task()],
        intel_report_questions: [],
    });
});

describe('intel:move_report', () => {
    it('an accepted report: onto the right subject, the handle as filed kept, both subjects worked out again, the AI read of the one it left gone', async () => {
        h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-11T00:00:00.000Z' };
        expect(await move(LOW)).toEqual({ id: R1, fromSubjectId: WRONG, subjectId: RIGHT });
        expect(rec()).toMatchObject({ subject_id: RIGHT, target_id: 'Targit', review_state: 'accepted', accepted_by: LOW, affiliated_org: 'VANTAREACH', classification_level: 0 });
        expect(recomputed()).toEqual(new Set([WRONG, RIGHT]));
        expect(h.db.rows('intel_ai_reads').map((r) => r.subject_id)).not.toContain(WRONG);
        // Nobody is told: a filer who opens no file never learns the new subject.
        expect(h.notices).toEqual([]);
    });

    it('a waiting report: it still waits, its review stays owed, and an acceptance then lands on the new subject', async () => {
        await move(LOW);
        expect(rec()).toMatchObject({ subject_id: RIGHT, review_state: 'unverified' });
        expect(h.resolves).toEqual([]);
        // Both files are read again by whoever has them open: the signal names neither.
        const signals = capturedRealtimeSignals();
        expect(signals.length).toBeGreaterThan(0);
        for (const x of signals) expect([x.event, x.payload]).toEqual(['intel_update', {}]);
        await records.acceptReport(ORG, actor(HIGH), { reportId: R1 });
        expect(rec()).toMatchObject({ subject_id: RIGHT, review_state: 'accepted' });
    });

    it('a handle typed: found whatever its case, or made as a filing makes one, on the kind it is filed under unless another is chosen', async () => {
        expect((await move(LOW, { subjectId: undefined, handle: 'tArGeT' })).subjectId).toBe(RIGHT);
        const made = await records.moveReport(ORG, actor(LOW), { reportId: R1, fromSubjectId: RIGHT, handle: 'Brand_New' });
        expect(h.db.rows('intel_subjects').find((s) => s.id === made.subjectId)).toMatchObject({ kind: 'person', handle: 'Brand_New', organization_id: ORG });
    });

    it('leaves one audit record naming both subjects by id and no handle', async () => {
        const { intelActions } = await import('../api/actions/intel');
        const act = intelActions['intel:move_report'] as (p: Record<string, unknown>) => Promise<unknown>;
        h.audits = [];
        await act({ organizationId: ORG, userId: LOW, user: actor(LOW), reportId: R1, fromSubjectId: WRONG, handle: 'Target', subjectKind: 'person' });
        expect(h.audits).toEqual([{ event: 'intel.record.moved', outcome: 'allowed', organizationId: ORG, actorUserId: LOW, reportId: R1, fromSubjectId: WRONG, toSubjectId: RIGHT }]);
        await refused(act({ organizationId: ORG, userId: LOW, user: actor(LOW), reportId: R1, fromSubjectId: WRONG, subjectId: RIGHT }));
        expect(h.audits).toHaveLength(1);
    });

    it('onto an org: its type goes with it and a person\'s affiliation does not', async () => {
        await move(LOW, { subjectId: GUILD });
        expect(rec()).toMatchObject({ subject_id: GUILD, subject_type: 'Organization', affiliated_org: null });
    });

    it('refused with nothing written: another org\'s subject and report, one not on this officer\'s file, the same subject, a decided-away record', async () => {
        const before = JSON.stringify(rec());
        const foreign = await refused(move(LOW, { subjectId: FOREIGN }));
        const unread = await refused(move(LOW, { subjectId: HIDDEN }));
        // Alike, so an id tells nothing of whether it exists.
        expect([foreign.httpStatus, foreign.message]).toEqual([404, unread.message]);
        expect(unread.httpStatus).toBe(404);
        expect((await refused(records.moveReport(OTHER, actor(99), { reportId: R1, fromSubjectId: WRONG, subjectId: FOREIGN }))).httpStatus).toBe(404);
        expect((await refused(move(LOW, { subjectId: WRONG }))).clientCode).toBe('SAME_SUBJECT');
        expect((await refused(move(LOW, { subjectId: undefined, handle: '@TARGIT' }))).clientCode).toBe('SAME_SUBJECT');
        expect(h.db.rows('intel_subjects').find((s) => s.id === WRONG)?.handle).toBe('Targit');
        expect(JSON.stringify(rec())).toBe(before);
        // A decision record is read by the request board alone, so its officer here is on it.
        const officer = actor(LOW, { permissions: ['intel:verify', 'request:dispatch'] });
        for (const over of [{ review_state: 'rejected' }, { review_state: 'withdrawn' }, { record_kind: 'decision', review_state: 'accepted' }]) {
            h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], record_kind: 'report', ...over };
            expect((await refused(records.moveReport(ORG, officer, { reportId: R1, fromSubjectId: WRONG, subjectId: RIGHT }))).clientCode).toBe('NOT_MOVABLE');
        }
        expect(rec().subject_id).toBe(WRONG);
    });

    it('an officer who reads it only as its filer may not move it; intel:manage may', async () => {
        h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], classification_level: 3, created_by_id: LOW };
        expect(await refused(move(LOW))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_CLEARED' });
        expect((await refused(move(FILER))).httpStatus).toBe(404);
        expect((await move(MANAGE)).subjectId).toBe(RIGHT);
    });

    it('a stale screen and an act that crossed it are a 409, the crossing act kept', async () => {
        expect(await refused(move(LOW, { fromSubjectId: GUILD }))).toMatchObject({ httpStatus: 409, clientCode: 'REPORT_MOVED' });
        for (const over of [{ subject_id: GUILD }, { review_state: 'accepted' }, { classification_level: 1 }]) {
            h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit' });
            let crossed = false;
            h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { crossed = true; h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], ...over }; } });
            expect(await refused(move(LOW)), JSON.stringify(over)).toMatchObject({ httpStatus: 409, clientCode: 'REPORT_MOVED' });
            expect(crossed).toBe(true);
            expect(rec()).toMatchObject(over);
            expect(rec().subject_id).not.toBe(RIGHT);
        }
    });

    it('its unanswered question is asked again where it now is, of a filer who opens files; one who opens none keeps the row they have', async () => {
        h.db.tables.intel_report_questions = [question(), question({ id: 42, answered_at: '2026-10-12T00:00:00.000Z', answer: 'Pad 3.' })];
        await move(HIGH);
        expect(h.resolves.filter((r) => r.source === INTEL_NOTICE_SOURCES.question).map((r) => r.sourceId)).toEqual(['41']);
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toMatchObject({ kind: 'action', to: { users: [FILER] }, sourceId: '41' });
        expect(String(h.notices[0].link)).toContain(RIGHT);
        h.notices = [];
        h.resolves = [];
        h.holds[FILER] = ['intel:create'];
        await records.moveReport(ORG, actor(HIGH), { reportId: R1, fromSubjectId: RIGHT, handle: 'Targit' });
        expect([h.notices, h.resolves]).toEqual([[], []]);
    });

    it('an acceptance, a reopen and a delete read before a move landed follow the report, and work out the subject it is on', async () => {
        const crossing = async (act: () => Promise<unknown>, state: string, at: { table: string; verb: 'update' | 'delete' }) => {
            h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit', review_state: state });
            let crossed = false;
            h.db.beforeWrite.push({ ...at, run: () => { crossed = true; h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], subject_id: RIGHT }; } });
            const seen = h.db.writes('intel_standings').length;
            const out = await act() as { subjectId: string };
            expect(crossed).toBe(true);
            expect(out.subjectId).toBe(RIGHT);
            expect(JSON.stringify(h.db.writes('intel_standings').slice(seen))).toContain(RIGHT);
        };
        await crossing(() => records.acceptReport(ORG, actor(LOW), { reportId: R1 }), 'unverified', { table: 'intel_reports', verb: 'update' });
        expect(rec()).toMatchObject({ subject_id: RIGHT, review_state: 'accepted' });
        await crossing(() => records.reopenReport(ORG, actor(LOW), { reportId: R1 }), 'accepted', { table: 'intel_ai_reads', verb: 'delete' });
        await crossing(() => records.deleteReport(ORG, actor(MANAGE), R1), 'accepted', { table: 'intel_ai_reads', verb: 'delete' });
    });
});

describe('an act on a report another officer moved', () => {
    const accept = (over: Record<string, unknown> = {}) => records.acceptReport(ORG, actor(HIGH), { reportId: R1, ...over });

    it('an acceptance from a screen that still shows the old subject is a 409 with nothing written; one that says none (an old tab) or the right one lands, and names it', async () => {
        await move(LOW);
        h.notices = [];
        const seen = h.db.writes().length;
        expect(await refused(accept({ fromSubjectId: WRONG }))).toMatchObject({ httpStatus: 409, clientCode: 'REPORT_MOVED' });
        expect(await refused(accept({ fromSubjectId: null }))).toMatchObject({ clientCode: 'REPORT_MOVED' });
        expect(rec()).toMatchObject({ subject_id: RIGHT, review_state: 'unverified' });
        expect([h.db.writes().length, h.notices]).toEqual([seen, []]);
        expect(await accept({ fromSubjectId: RIGHT })).toMatchObject({ subjectId: RIGHT, subject: { id: RIGHT, kind: 'person', handle: 'Target' } });
        h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit' });
        expect(await accept()).toMatchObject({ subjectId: WRONG, subject: { id: WRONG, kind: 'person', handle: 'Targit' } });
    });

    it('one that crossed the move inside its write names the subject it landed on', async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], subject_id: RIGHT }; } });
        expect(await accept({ fromSubjectId: WRONG })).toMatchObject({ subjectId: RIGHT, subject: { id: RIGHT, handle: 'Target' } });
    });

    it('a rejection from a screen that still shows the old subject is the same 409, nothing written and nobody told', async () => {
        await move(LOW);
        h.notices = [];
        const seen = h.db.writes().length;
        const reject = (over: Record<string, unknown>) => records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'No such handle.', ...over });
        expect(await refused(reject({ fromSubjectId: WRONG }))).toMatchObject({ httpStatus: 409, clientCode: 'REPORT_MOVED' });
        expect([rec().review_state, h.db.writes().length, h.notices]).toEqual(['unverified', seen, []]);
        await reject({ fromSubjectId: RIGHT });
        expect(rec().review_state).toBe('rejected');
    });

    it('a rejection that crossed it sends its filer to the file it is on now', async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], subject_id: RIGHT }; } });
        await records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'Not him.' });
        expect(h.notices.map((n) => [n.type, n.link])).toEqual([['intel_rejected', `?view=intel&subject=${RIGHT}&tab=record`]]);
    });

    it('a question that crossed it is asked where it is now, whether the move landed before the question or as the filer was told', async () => {
        const moved = () => { h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], subject_id: RIGHT }; };
        const { notify } = await import('../lib/db/notifications');
        for (const cross of [
            () => { h.db.beforeWrite.push({ table: 'intel_report_questions', verb: 'insert', run: moved }); },
            () => { vi.mocked(notify).mockImplementationOnce(async (input) => { h.notices.push(input as unknown as Record<string, unknown>); moved(); return { recipientIds: [], notificationIds: [] }; }); },
        ]) {
            h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit' });
            h.db.tables.intel_report_questions = [];
            h.notices = [];
            h.resolves = [];
            cross();
            const { id: asked } = await records.askReport(ORG, actor(LOW), { reportId: R1, question: 'Which pad?' });
            // The row that led to the file it left is closed, and the one that stands leads to the file it is on.
            expect(h.resolves).toMatchObject([{ source: INTEL_NOTICE_SOURCES.question, sourceId: String(asked) }]);
            expect(h.notices.at(-1)).toMatchObject({ type: 'intel_question', sourceId: String(asked), link: `?view=intel&subject=${RIGHT}&tab=record` });
        }
        h.notices = [];
        h.resolves = [];
        await records.askReport(ORG, actor(LOW), { reportId: R1, question: 'And when?' });
        expect([h.notices.length, h.resolves]).toEqual([1, []]);
    });
});

describe('what its filer was already told opens where the report is now', () => {
    const at = (sid: string) => `?view=intel&subject=${sid}&tab=record`;
    const told = (nid: number, type: string, over: Record<string, unknown> = {}) => ({ id: nid, organization_id: ORG, user_id: FILER, type, link: at(WRONG), kind: 'fyi', resolved_at: null, ...over });
    const links = () => Object.fromEntries(h.db.rows('notifications').map((n) => [n.id, n.link]));
    beforeEach(() => {
        h.db.tables.notifications = [
            told(1, 'intel_accepted'), told(2, 'intel_reopened'), told(3, 'intel_rejected'),
            // Not theirs, another org's, another file's and another kind of notice: left as they are.
            told(4, 'intel_accepted', { user_id: HIGH }), told(5, 'intel_accepted', { organization_id: OTHER }), told(6, 'intel_accepted', { link: at(GUILD) }), told(7, 'intel_question'),
        ];
    });

    it('waiting or accepted: the filer\'s own decision notices lead to the new file, and nobody is told', async () => {
        for (const state of ['unverified', 'accepted']) {
            h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit', review_state: state });
            for (const n of h.db.tables.notifications) if (n.id !== 6) n.link = at(WRONG);
            await move(LOW);
            expect(links(), state).toEqual({ 1: at(RIGHT), 2: at(RIGHT), 3: at(RIGHT), 4: at(WRONG), 5: at(WRONG), 6: at(GUILD), 7: at(WRONG) });
        }
        expect(h.notices).toEqual([]);
    });

    it('left alone while another report of theirs is on that file, for a filer who opens no file, and by a move that was refused', async () => {
        const before = links();
        h.db.tables.intel_reports.push(record(id('0e205'), WRONG, { target_id: 'Targit', review_state: 'rejected' }));
        await move(LOW);
        expect(links()).toEqual(before);
        h.db.tables.intel_reports.pop();
        h.db.tables.intel_reports[0] = record(R1, WRONG, { target_id: 'Targit' });
        h.holds[FILER] = ['intel:create'];
        await move(LOW);
        expect(links()).toEqual(before);
        h.holds[FILER] = ['intel:view', 'intel:create'];
        await refused(move(LOW));
        expect(links()).toEqual(before);
    });
});

describe('an answer to a task starts at the task\'s level', () => {
    const file = (over: Record<string, unknown> = {}, by = FILER) => records.fileRecord(ORG, actor(by), { handle: 'Target', what: 'Still docked.', sureness: 'first_hand', taskId: T1, ...over }, { kind: 'report' });
    const filed = async (p: Promise<{ id: string }>) => rec((await p).id);

    it('no level sent: the task\'s; a level sent stands, 0 included; no task: 0', async () => {
        expect(await filed(file())).toMatchObject({ classification_level: 1, suggested_level: 1, task_id: T1 });
        for (const none of [null, '', undefined, 'high']) expect((await filed(file({ suggestedLevel: none }))).classification_level).toBe(1);
        expect((await filed(file({ suggestedLevel: 0 }))).classification_level).toBe(0);
        expect((await filed(file({ taskId: undefined }))).classification_level).toBe(0);
        expect((await filed(file({ taskId: undefined, suggestedLevel: 1 }))).classification_level).toBe(1);
    });

    it('a level above the filer is still refused, and a task they do not clear is the ONE 404', async () => {
        await expect(file({ suggestedLevel: 3 })).rejects.toThrow();
        h.db.tables.intel_collection_tasks = [task({ classification_level: 3 })];
        expect((await refused(file())).httpStatus).toBe(404);
    });
});

describe('an answer tells the officer who asked', () => {
    const told = () => h.notices.filter((n) => n.type === 'intel_question_answered');
    const answer = async () => {
        h.notices = [];
        h.db.tables.intel_report_questions = [question()];
        await records.answerQuestion(ORG, actor(FILER), { questionId: 41, answer: 'Pad 3, by the lifts.' });
    };

    it('them alone, on the bell, in generic words to the queue; the signal names every reviewer', async () => {
        await answer();
        expect(told()).toHaveLength(1);
        expect(told()[0]).toMatchObject({
            to: { users: [LOW] }, kind: 'fyi', push: false, link: '?view=intel&page=queue', signal: 'audience', signalAudience: { permission: 'intel:verify' },
        });
        expect(JSON.stringify(told()[0])).not.toMatch(/Pad 3|Targit|Which pad/);
    });

    it('nobody once it is of no use to them: decided, raised above them, under a caveat they do not hold, their review rights gone, or their account', async () => {
        const report = { ...h.db.tables.intel_reports[0] };
        h.db.tables.intel_reports[0] = { ...report, classification_level: 3 };
        await answer();
        expect(told()).toEqual([]);
        h.db.tables.intel_reports[0] = report;
        h.db.tables.intel_report_limiting_markers = [{ report_id: R1, marker_id: 7 }];
        await answer();
        expect(told()).toEqual([]);
        h.db.tables.intel_report_limiting_markers = [];
        h.holds[LOW] = ['intel:view', 'intel:create'];
        await answer();
        expect(told()).toEqual([]);
        h.holds[LOW] = ['intel:view', 'intel:verify'];
        h.notices = [];
        h.db.tables.intel_report_questions = [question({ asked_by: null })];
        await records.answerQuestion(ORG, actor(FILER), { questionId: 41, answer: 'Pad 3.' });
        expect(told()).toEqual([]);
        // Decided between the ask and the answer's notice.
        h.db.beforeWrite.push({ table: 'intel_report_questions', verb: 'update', run: () => { h.db.tables.intel_reports[0] = { ...h.db.tables.intel_reports[0], review_state: 'accepted' }; } });
        await answer();
        expect(told()).toEqual([]);
        h.db.tables.intel_reports[0] = report;
        await answer();
        expect(told()).toHaveLength(1);
    });

    it('a question to a filer who opens no file links to their own reports, never the subject\'s file', async () => {
        h.holds[FILER] = ['intel:create'];
        await records.askReport(ORG, actor(LOW), { reportId: R1, question: 'Which pad?' });
        expect(h.notices.find((n) => n.type === 'intel_question')).toMatchObject({ link: '?view=intel' });
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// The court's clock (lib/db/government/justice/clock.ts)
// =============================================================================
// A slice of government_windows. The lease fails open, so two replicas may run one tick: the lapse is claim-first (029's
// gov_lapse_case moves the state once), and only the winner tells the parties and the bench and logs it. A lapse missed
// while the org was unwatched fires on the first watched tick (it only favours the accused). A turn whose due has passed
// raises "proceed or wait" to the bench ONCE and never moves the turn. The effects retry reads at most 50 rows an org a tick.
// An owed unseat whose seat already ended is settled, once, by the clock and by the seat-end sites.

const h = vi.hoisted(() => ({ undo: [] as string[] }));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));
vi.mock('../lib/db/government/justice/appeal', async (o) => {
    const actual = await o<typeof import('../lib/db/government/justice/appeal')>();
    return { ...actual, undoByLapsedAppeal: async (org: string, judgmentId: string) => { h.undo.push(judgmentId); return actual.undoByLapsedAppeal(org, judgmentId); } };
});

const { J, ORG, NOW, DAY, M, iso, HR_CASE, ACCUSED_SEAT, ORDER, resetJudgmentWorld, seedCase, caseRow, judgmentOf, tracker } = await import('./fixtures/judgmentWorld');
const { installClockModels } = await import('./fixtures/justiceClockModels');
const { tickJustice } = await import('../lib/db/government/justice/clock');
const { settleSeatActionsOf, SUBJECT_MOVED_WORDS, SETTLE_BATCH } = await import('../lib/db/government/justice/settle');
const { RETRY_BATCH } = await import('../lib/db/government/justice/effects');
const { resignOffice } = await import('../lib/db/government/abolish');
const { GOVERNMENT_JOB_STEPS } = await import('../lib/db/sweeps/governmentJobs');
import type { GovTick } from '../lib/sweeps';
import type { SweepLogEntry } from '../lib/sweeps';

type Line = Omit<SweepLogEntry, 'organizationId' | 'job'>;
const HOUR = 3_600_000;

function tick(lines: Line[], over: Partial<GovTick> = {}): GovTick {
    return {
        organizationId: ORG, job: 'government_windows', nowIso: iso(NOW), watchingSince: iso(NOW - DAY), firstWatchedAt: iso(NOW - 40 * DAY),
        deadlineMs: Date.now() + 60_000, log: (e) => lines.push(e), ...over,
    };
}
const lapsedLines = (lines: Line[]) => lines.filter((l) => l.outcome === 'lapsed');

beforeEach(() => {
    resetJudgmentWorld();
    installClockModels(J.db, NOW);
    h.undo = [];
});

describe('the clock is a slice of the 5-minute Government tick', () => {
    it('government_windows runs tickJustice after the order recorder', () => {
        const steps = GOVERNMENT_JOB_STEPS.government_windows;
        expect(steps[steps.length - 1]).toMatchObject({ subject: 'government_case', run: tickJustice });
        // 072: the tick's one question asks the court's two tables with the slice's own checks (tests/govClockDueGate.test.ts).
        expect(steps[steps.length - 1].due?.(iso(NOW)).map((c) => c.table)).toEqual(['government_cases', 'sanction_actions']);
    });
});

describe('a lapse: claim-first, one winner across two replicas', () => {
    it('two runs of one tick lapse the case once; only the winner tells the parties and the bench, and logs it', async () => {
        const caseId = seedCase({ mode: 'tribunal', turn: 2 });
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        const [a, b]: [Line[], Line[]] = [[], []];
        await Promise.all([tickJustice(tick(a)), tickJustice(tick(b))]);

        expect(caseRow(caseId).state).toBe('lapsed');
        expect(J.db.tables.government_judgments.filter((j) => j.case_id === caseId)).toHaveLength(1);
        expect(judgmentOf(caseId)).toMatchObject({ state: 'entered', finding: 'not_proven', lapsed: true });
        expect(lapsedLines(a).length + lapsedLines(b).length).toBe(1);
        // The parties (about them) and the bench (work), each told once, linking the lapsed judgment.
        const told = J.inbox.of('case_lapsed');
        expect(told.map((r) => r.userId).sort((x, y) => x - y)).toEqual([M.accused, M.filer, M.j1, M.j2, M.j3].sort((x, y) => x - y));
        expect(told.find((r) => r.userId === M.accused)).toMatchObject({ category: 'about_me', kind: 'fyi' });
        expect(told.find((r) => r.userId === M.j1)).toMatchObject({ category: 'work', kind: 'fyi' });
        expect(told[0].link).toBe(`?view=government&page=judgments&judgment=${judgmentOf(caseId).id}`);
    });

    it("a challenge's respondent is told of a lapse with the parties", async () => {
        const caseId = seedCase({ mode: 'tribunal', kind: 'order_or_election', basis: 'seat', orderId: ORDER, referredById: M.senator, turn: 2 });
        const respondent = caseRow(caseId).respondent_id as number;
        expect(typeof respondent).toBe('number');
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        await tickJustice(tick([]));
        expect(J.inbox.of('case_lapsed').find((r) => r.userId === respondent)).toMatchObject({ category: 'about_me', kind: 'fyi' });
    });

    it("the case's owed rows close with it", async () => {
        const caseId = seedCase({ mode: 'tribunal', turn: 2 });
        const { noticeAnswerDue } = await import('../lib/db/government/notices');
        await noticeAnswerDue(ORG, caseId, M.accused);
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        await tickJustice(tick([]));
        expect(J.inbox.open('case_answer_due')).toEqual([]);
    });

    it('a lapse missed while the org was unwatched fires on the first watched tick (it only favours the accused)', async () => {
        const caseId = seedCase({ mode: 'court' });
        caseRow(caseId).lapse_due_at = iso(NOW - 10 * DAY);
        const lines: Line[] = [];
        // The watch line restarted this tick: a decider due before it would be flagged; the lapse is not.
        await tickJustice(tick(lines, { watchingSince: iso(NOW) }));
        expect(caseRow(caseId).state).toBe('lapsed');
        expect(lapsedLines(lines)).toHaveLength(1);
    });

    it('a paused hearing, and one not yet due, never lapse', async () => {
        const paused = seedCase({ mode: 'court' });
        Object.assign(caseRow(paused), { lapse_due_at: iso(NOW - HOUR), paused_at: iso(NOW - DAY) });
        const early = seedCase({ mode: 'court' });
        caseRow(early).lapse_due_at = iso(NOW + HOUR);
        await tickJustice(tick([]));
        expect([caseRow(paused).state, caseRow(early).state]).toEqual(['hearing', 'hearing']);
        expect(J.inbox.of('case_lapsed')).toEqual([]);
    });

    it("a People Ops referral's lapse writes its People Ops line (not proven), once", async () => {
        J.db.tables.hr_applications.find((c) => c.id === HR_CASE)!.ladder_stage = 'with_court';
        const caseId = seedCase({ mode: 'court', kind: 'contested_conduct', basis: 'hr', referredById: M.officer, putterId: M.officer, otherPartyId: null, hrCaseId: HR_CASE });
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        await Promise.all([tickJustice(tick([])), tickJustice(tick([]))]);
        expect(J.closes).toEqual([{ hrCaseId: HR_CASE, judgmentId: judgmentOf(caseId).id, finding: 'not_proven' }]);
    });

    it('an appeal whose lapse replaced the first judgment undoes it; one that upheld it does not', async () => {
        const appealOf = (finding: string): string => {
            const first = seedCase({ mode: 'court' });
            const firstJudgment = randomUUID();
            caseRow(first).state = 'decided';
            J.db.tables.government_judgments.push({ id: firstJudgment, organization_id: ORG, case_id: first, state: 'entered', version: 1, finding, lapsed: false, appeal_outcome: null, drafted_by: M.j1, entered_at: iso(NOW - 20 * DAY), appeal_due_at: iso(NOW - 6 * DAY), replaced_by_judgment_id: null, body: 'Found.' });
            const appeal = seedCase({ mode: 'court', bench: [M.j2] });
            Object.assign(caseRow(appeal), { basis: 'appeal', appeal_of_judgment_id: firstJudgment, subject_key: `appeal:${firstJudgment}`, lapse_due_at: iso(NOW - HOUR) });
            return appeal;
        };
        const replaced = appealOf('proven');
        const upheld = appealOf('not_proven');
        await tickJustice(tick([]));
        expect(judgmentOf(replaced)).toMatchObject({ lapsed: true, appeal_outcome: 'replaced' });
        expect(judgmentOf(upheld)).toMatchObject({ lapsed: true, appeal_outcome: 'upheld' });
        expect(h.undo).toEqual([judgmentOf(replaced).id]);
    });
});

describe('proceed or wait: raised once, never proceeding', () => {
    it("a turn whose due has passed is flagged and the bench told, once across two ticks; the turn never moves", async () => {
        const caseId = seedCase({ mode: 'tribunal', turn: 2 });
        caseRow(caseId).turn_due_at = iso(NOW - HOUR);
        const [a, b]: [Line[], Line[]] = [[], []];
        await Promise.all([tickJustice(tick(a)), tickJustice(tick(b))]);
        await tickJustice(tick([], { nowIso: iso(NOW + 5 * 60_000) }));

        expect(J.inbox.open('case_proceed_due').map((r) => r.userId).sort()).toEqual([M.j1, M.j2, M.j3].sort());
        expect([...a, ...b].filter((l) => l.outcome === 'flagged')).toHaveLength(1);
        expect(caseRow(caseId)).toMatchObject({ turn: 2, state: 'hearing', turn_flagged_at: iso(NOW) });
        expect(J.db.tables.government_case_statements).toEqual([]);
    });

    it("a turn not yet due raises nothing; the bench's own turn is flagged but tells nobody (it is the bench's to take)", async () => {
        const open = seedCase({ mode: 'tribunal', turn: 2 });
        caseRow(open).turn_due_at = iso(NOW + HOUR);
        const benchTurn = seedCase({ mode: 'court' });
        caseRow(benchTurn).turn_due_at = iso(NOW - HOUR);
        await tickJustice(tick([]));
        expect(caseRow(open).turn_flagged_at).toBeNull();
        expect(caseRow(benchTurn).turn).toBe(4);
        expect(J.inbox.of('case_proceed_due')).toEqual([]);
    });
});

// 16.0.6: one probe per table before its steps (tests/govClockDueProbe.test.ts holds them to one definition).
describe('the court slice asks first: one read per table when nothing is due', () => {
    const reads = (table: string) => J.db.calls.filter((c) => c.table === table && c.verb === 'select');

    it('an org with a hearing not yet due and only answered rows costs two reads (was four)', async () => {
        const caseId = seedCase({ mode: 'court' });
        Object.assign(caseRow(caseId), { lapse_due_at: iso(NOW + DAY), turn_due_at: iso(NOW + HOUR), turn_flagged_at: null });
        for (const r of J.db.tables.sanction_actions) r.state = 'done';
        J.db.calls.length = 0;
        expect(await tickJustice(tick([]))).toEqual({ changed: false });
        expect(reads('government_cases')).toHaveLength(1);
        expect(reads('sanction_actions')).toHaveLength(1);
        expect(reads('government_cases')[0]).toMatchObject({ columns: 'id', limit: 1 });
        expect(caseRow(caseId).state).toBe('hearing');
    });

    it('no case due but a judgment row due: the case scans are skipped, the retry still runs', async () => {
        J.db.tables.sanction_actions.push({
            id: randomUUID(), organization_id: ORG, target_user_id: M.accused, source: 'judgment', hr_case_id: null, judgment_id: randomUUID(),
            item_key: 'v1-conduct-x', kind: 'conduct', mode: 'does', state: 'due', holder_id: null, params: {}, notified_at: null, created_by: M.j1,
            updated_at: iso(NOW - HOUR),
        });
        J.db.calls.length = 0;
        await tickJustice(tick([]));
        expect(reads('government_cases')).toHaveLength(1);
        expect(reads('sanction_actions').some((c) => c.columns === 'judgment_id')).toBe(true);
    });

    it('a case probe that cannot be read scans as before: a due lapse still lapses', async () => {
        const caseId = seedCase({ mode: 'court' });
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        const prev = J.db.fail;
        J.db.fail = (call) => (call.table === 'government_cases' && call.verb === 'select' && call.columns === 'id' && call.limit === 1 ? { code: 'PGRST000', message: 'down' } : prev(call));
        await tickJustice(tick([]));
        J.db.fail = prev;
        expect(caseRow(caseId).state).toBe('lapsed');
    });
});

// 072: the runner's verdict (gov_clock_due, read once at the tick's start) stands in for the two probes; after a lapse the
// sanction question is always asked afresh, so a row the lapse wrote is retried in this same tick.
describe("the tick's verdict stands in for the court's probes", () => {
    const reads = (table: string) => J.db.calls.filter((c) => c.table === table && c.verb === 'select');
    const verdict = (cases: boolean, sanctions: boolean) => new Map([['government_cases', cases], ['sanction_actions', sanctions]]);

    it('both tables idle in the verdict: not one read of either, even with a lapse due (written after the question)', async () => {
        const caseId = seedCase({ mode: 'court' });
        caseRow(caseId).lapse_due_at = iso(NOW - HOUR);
        J.db.calls.length = 0;
        expect(await tickJustice(tick([], { due: verdict(false, false) }))).toEqual({ changed: false });
        expect(reads('government_cases')).toHaveLength(0);
        expect(reads('sanction_actions')).toHaveLength(0);
        // It waits for the next tick's question (at most 5 minutes), which finds it.
        expect(caseRow(caseId).state).toBe('hearing');
        await tickJustice(tick([]));
        expect(caseRow(caseId).state).toBe('lapsed');
    });

    it('cases due, sanctions idle and nothing lapsed: the case scans run, no sanction read', async () => {
        const caseId = seedCase({ mode: 'court' });
        Object.assign(caseRow(caseId), { lapse_due_at: iso(NOW + DAY), turn_due_at: iso(NOW + HOUR) });
        J.db.calls.length = 0;
        await tickJustice(tick([], { due: verdict(true, false) }));
        expect(reads('government_cases').filter((c) => c.limit === 1 && c.columns === 'id')).toHaveLength(0);
        expect(reads('government_cases').length).toBeGreaterThan(0);
        expect(reads('sanction_actions')).toHaveLength(0);
    });

    it('a lapse in this tick: the sanction question is a fresh probe, never the verdict read before it', async () => {
        const first = seedCase({ mode: 'court' });
        const firstJudgment = randomUUID();
        caseRow(first).state = 'decided';
        J.db.tables.government_judgments.push({ id: firstJudgment, organization_id: ORG, case_id: first, state: 'entered', version: 1, finding: 'proven', lapsed: false, appeal_outcome: null, drafted_by: M.j1, entered_at: iso(NOW - 20 * DAY), appeal_due_at: iso(NOW - 6 * DAY), replaced_by_judgment_id: null, body: 'Found.' });
        const appeal = seedCase({ mode: 'court', bench: [M.j2] });
        Object.assign(caseRow(appeal), { basis: 'appeal', appeal_of_judgment_id: firstJudgment, subject_key: `appeal:${firstJudgment}`, lapse_due_at: iso(NOW - HOUR) });
        J.db.calls.length = 0;
        await tickJustice(tick([], { due: verdict(true, false) }));
        expect(caseRow(appeal).state).toBe('lapsed');
        expect(h.undo).toEqual([judgmentOf(appeal).id]);
        expect(reads('sanction_actions').some((c) => c.columns === 'id' && c.limit === 1)).toBe(true);
    });
});

describe('the effects retry: at most 50 rows an org a tick', () => {
    it('reads no more than RETRY_BATCH due rows, and logs nothing when none of them moved', async () => {
        expect(RETRY_BATCH).toBe(50);
        for (let i = 0; i < 60; i++) {
            J.db.tables.sanction_actions.push({
                id: randomUUID(), organization_id: ORG, target_user_id: M.accused, source: 'judgment', hr_case_id: null, judgment_id: randomUUID(),
                item_key: `v1-conduct-${i}`, kind: 'conduct', mode: 'does', state: 'due', holder_id: null, params: {}, notified_at: null, created_by: M.j1,
                updated_at: iso(NOW - (60 - i) * 60_000),
            });
        }
        const lines: Line[] = [];
        // Their judgments are not entered, so nothing is carried out.
        expect(await tickJustice(tick(lines))).toEqual({ changed: false });
        expect(lines.filter((l) => l.subject === 'government_judgment')).toEqual([]);
        const read = J.db.calls.find((c) => c.table === 'sanction_actions' && c.verb === 'select' && c.columns === 'judgment_id');
        expect(read?.limit).toBe(RETRY_BATCH);
    });

    // A judgment whose effect stays due was logged `advanced` (and the org signalled) every 5 minutes. Mutant: answer how
    // many judgments were taken up (the old count) and the second tick logs `advanced` again.
    it('logs advanced and answers changed only on the tick a row moved, across two ticks', async () => {
        const caseId = seedCase({ mode: 'court' });
        caseRow(caseId).state = 'decided';
        const judgmentId = randomUUID();
        J.db.tables.government_judgments.push({ id: judgmentId, organization_id: ORG, case_id: caseId, state: 'entered', version: 1, finding: 'proven', lapsed: false, drafted_by: M.j1, entered_at: iso(NOW - DAY), appeal_due_at: iso(NOW + 13 * DAY), replaced_by_judgment_id: null });
        J.db.tables.sanction_actions.push({
            id: randomUUID(), organization_id: ORG, target_user_id: M.accused, source: 'judgment', hr_case_id: null, judgment_id: judgmentId,
            item_key: 'v1-suspension', kind: 'suspension', mode: 'does', state: 'due', holder_id: null, params: { privilege: 'marketplace_listing', days: 14 },
            notified_at: null, created_by: M.j1, updated_at: iso(NOW - DAY),
        });
        // The suspension cannot be written this tick or the next: the row stays due.
        const prev = J.db.fail;
        J.db.fail = (call) => (call.table === 'member_suspensions' && call.verb === 'insert' ? { code: '08006', message: 'connection lost' } : prev(call));
        const first: Line[] = [];
        expect(await tickJustice(tick(first))).toEqual({ changed: false });
        const second: Line[] = [];
        expect(await tickJustice(tick(second, { nowIso: iso(NOW + 5 * 60_000) }))).toEqual({ changed: false });
        expect([...first, ...second].filter((l) => l.subject === 'government_judgment')).toEqual([]);
        expect(tracker({ kind: 'suspension' })[0]).toMatchObject({ state: 'due' });
        // Once it can be written, the tick that carries it out logs it and answers changed.
        J.db.fail = prev;
        const third: Line[] = [];
        expect(await tickJustice(tick(third, { nowIso: iso(NOW + 10 * 60_000) }))).toEqual({ changed: true });
        expect(third.filter((l) => l.subject === 'government_judgment')).toEqual([{ subject: 'government_judgment', recordId: null, outcome: 'advanced', count: 1 }]);
        expect(tracker({ kind: 'suspension' })[0]).toMatchObject({ state: 'done' });
    });
});

describe('an owed unseat whose seat already ended is settled', () => {
    const owedUnseat = (): { rowId: string; caseId: string; judgmentId: string } => {
        const caseId = seedCase({ mode: 'court' });
        caseRow(caseId).state = 'decided';
        const judgmentId = randomUUID();
        J.db.tables.government_judgments.push({ id: judgmentId, organization_id: ORG, case_id: caseId, state: 'entered', version: 1, finding: 'proven', lapsed: false, drafted_by: M.j1, entered_at: iso(NOW - DAY), appeal_due_at: iso(NOW + 13 * DAY), replaced_by_judgment_id: null });
        const rowId = randomUUID();
        J.db.tables.sanction_actions.push({
            id: rowId, organization_id: ORG, target_user_id: M.accused, source: 'judgment', hr_case_id: null, judgment_id: judgmentId,
            item_key: 'v1-seat_removal', kind: 'seat_removal', mode: 'owes', state: 'owed', holder_id: ACCUSED_SEAT.power, params: {},
            notified_at: iso(NOW - DAY), created_by: M.j1, updated_at: iso(NOW - DAY),
        });
        return { rowId, caseId, judgmentId };
    };

    it('by the clock: done in the words of what happened, its desk notice closed, the case concluded; once across two runs', async () => {
        const { rowId, caseId } = owedUnseat();
        J.db.tables.government_position_holders.find((s) => s.id === ACCUSED_SEAT.power)!.ended_at = iso(NOW - HOUR);
        const [a, b]: [Line[], Line[]] = [[], []];
        await Promise.all([tickJustice(tick(a)), tickJustice(tick(b))]);
        expect(tracker({ id: rowId })[0]).toMatchObject({ state: 'done', answered_reason: SUBJECT_MOVED_WORDS.seat_removal });
        expect(J.resolves.filter((r) => r.source === 'sanction_action' && r.sourceId === rowId)).toHaveLength(1);
        expect(caseRow(caseId).state).toBe('concluded');
        expect([...a, ...b].filter((l) => l.subject === 'sanction_action').map((l) => l.count)).toEqual([1]);
        expect(SETTLE_BATCH).toBe(50);
    });

    it('a seat still live is left owed', async () => {
        const { rowId } = owedUnseat();
        await tickJustice(tick([]));
        expect(tracker({ id: rowId })[0].state).toBe('owed');
    });

    it("by a seat-end site: resigning the seat settles it at once; another member's row is not touched", async () => {
        const { rowId } = owedUnseat();
        const other = owedUnseat();
        tracker({ id: other.rowId })[0].target_user_id = M.senator;
        await resignOffice(ORG, { id: M.accused, permissions: ['gov:view'] } as never, J.db.tables.government_position_holders.find((s) => s.id === ACCUSED_SEAT.power)!.position_id as number);
        expect(tracker({ id: rowId })[0].state).toBe('done');
        expect(tracker({ id: other.rowId })[0].state).toBe('owed');
        expect(await settleSeatActionsOf(ORG, [M.accused])).toBe(0);
    });

    // A People Ops case's owed unseat whose seat ended another way closes itself the same way.
    const owedCaseUnseat = (): string => {
        const rowId = randomUUID();
        J.db.tables.sanction_actions.push({
            id: rowId, organization_id: ORG, target_user_id: M.accused, source: 'hr_case', hr_case_id: HR_CASE, judgment_id: null,
            item_key: 'seat_removal', kind: 'seat_removal', mode: 'owes', state: 'owed', holder_id: ACCUSED_SEAT.power, params: {},
            notified_at: iso(NOW - DAY), created_by: M.officer, updated_at: iso(NOW - DAY),
        });
        return rowId;
    };
    const endSeat = () => { J.db.tables.government_position_holders.find((s) => s.id === ACCUSED_SEAT.power)!.ended_at = iso(NOW - HOUR); };

    it("a People Ops case's owed unseat: by the clock, in the same words, its desk notice closed; a live seat's left owed", async () => {
        const rowId = owedCaseUnseat();
        await tickJustice(tick([]));
        expect(tracker({ id: rowId })[0].state).toBe('owed');
        endSeat();
        await tickJustice(tick([]));
        expect(tracker({ id: rowId })[0]).toMatchObject({ state: 'done', answered_reason: 'The seat had already ended.' });
        expect(J.resolves.filter((r) => r.source === 'sanction_action' && r.sourceId === rowId)).toHaveLength(1);
    });

    it("a People Ops case's owed unseat: by a seat-end site, at once", async () => {
        const rowId = owedCaseUnseat();
        await resignOffice(ORG, { id: M.accused, permissions: ['gov:view'] } as never, J.db.tables.government_position_holders.find((s) => s.id === ACCUSED_SEAT.power)!.position_id as number);
        expect(tracker({ id: rowId })[0]).toMatchObject({ state: 'done', answered_reason: SUBJECT_MOVED_WORDS.seat_removal });
    });

    it('gov:remove_holder with the owed row of a seat already ended closes it in the same words and unseats nothing', async () => {
        const rowId = owedCaseUnseat();
        endSeat();
        const { governmentActions } = await import('../api/actions/government');
        const removeHolder = (governmentActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)['gov:remove_holder'];
        await expect(removeHolder({ holderId: ACCUSED_SEAT.power, organizationId: ORG, user: { id: M.officer, permissions: ['gov:admin'] }, sanctionId: rowId }))
            .resolves.toEqual({ seatAlreadyEnded: true });
        expect(tracker({ id: rowId })[0]).toMatchObject({ state: 'done', answered_reason: SUBJECT_MOVED_WORDS.seat_removal });
        expect(J.unseats).toEqual([]);
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// The Government switch and the court (lib/db/government/justice/switch.ts, pause.ts)
// =============================================================================
// OFF pauses every hearing and every open appeal window (029's gov_justice_pause) and closes the court's Government-side
// owed work as system:closed: the case rows and the Government desk rows a judgment left; People Ops and ban-desk rows stay
// open. A pause or close that fails fails the save in words. ON resumes (every due moved on by the paused time) and tells
// whoever holds the work NOW, once however often it runs. THE RACE: a case opened just after the pause is stamped by its
// opener, so its clock moves on with the rest.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, ACCUSED_SEAT, resetJudgmentWorld, seedCase, caseRow, tracker } = await import('./fixtures/judgmentWorld');
const { installClockModels } = await import('./fixtures/justiceClockModels');
const { justiceSwitchedOff, justiceSwitchedOn, reopenJusticeWork, JUSTICE_SWITCH_WORDS } = await import('../lib/db/government/justice/switch');
const { noticeAnswerDue, noticeProceedDue, noticeCaseOpened, noticeAdvocateAsked } = await import('../lib/db/government/notices');
const { oweSanction } = await import('../lib/db/sanctionNotices');
const { referCase } = await import('../lib/db/government/justice/refer');

const HOUR = 3_600_000;
let clock: ReturnType<typeof installClockModels>;

function governmentSwitch(on: boolean) {
    J.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: on } }];
}

function owedRow(kind: string, over: Record<string, unknown> = {}): string {
    const id = randomUUID();
    J.db.tables.sanction_actions.push({
        id, organization_id: ORG, target_user_id: M.accused, source: 'judgment', hr_case_id: null, judgment_id: randomUUID(),
        item_key: `v1-${kind}`, kind, mode: 'owes', state: 'owed', holder_id: kind === 'seat_removal' ? ACCUSED_SEAT.power : null, params: {},
        notified_at: null, created_by: M.j1, updated_at: iso(NOW - DAY), ...over,
    });
    return id;
}

/** A hearing at the accused's answer (owed, and late: flagged), a decided case inside its appeal window, one past it. */
async function world() {
    const hearing = seedCase({ mode: 'tribunal', turn: 2 });
    Object.assign(caseRow(hearing), { turn_due_at: iso(NOW - HOUR), answer_due_at: iso(NOW - HOUR), turn_flagged_at: iso(NOW - HOUR), lapse_due_at: iso(NOW + 20 * DAY) });
    await noticeCaseOpened(ORG, hearing, [M.accused], M.filer);
    await noticeAnswerDue(ORG, hearing, M.accused);
    await noticeProceedDue(ORG, hearing, [M.j1, M.j2, M.j3]);
    const windowOpen = seedCase({ mode: 'court' });
    caseRow(windowOpen).state = 'decided';
    const openJudgment = randomUUID();
    J.db.tables.government_judgments.push({ id: openJudgment, organization_id: ORG, case_id: windowOpen, state: 'entered', version: 1, finding: 'proven', entered_at: iso(NOW - DAY), appeal_due_at: iso(NOW + 13 * DAY) });
    const windowShut = seedCase({ mode: 'court' });
    caseRow(windowShut).state = 'concluded';
    J.db.tables.government_judgments.push({ id: randomUUID(), organization_id: ORG, case_id: windowShut, state: 'entered', version: 1, finding: 'proven', entered_at: iso(NOW - 20 * DAY), appeal_due_at: iso(NOW - 6 * DAY) });
    const desk = owedRow('seat_removal');
    await oweSanction(ORG, { id: desk, kind: 'seat_removal', target_user_id: M.accused, params: {} });
    const banDesk = owedRow('org_removal');
    await oweSanction(ORG, { id: banDesk, kind: 'org_removal', target_user_id: M.accused, params: {} });
    return { hearing, windowOpen, openJudgment, windowShut, desk, banDesk };
}

const deskResolves = (rowId: string) => J.resolves.filter((r) => r.source === 'sanction_action' && r.sourceId === rowId);
/** The next call this matches fails (a connection lost); every other call is answered as before. */
function failOnce(match: (call: Parameters<typeof J.db.fail>[0]) => boolean): void {
    const prev = J.db.fail;
    J.db.fail = (call) => {
        if (!match(call)) return prev(call);
        J.db.fail = prev;
        return { code: '08006', message: 'connection lost' };
    };
}
const deskTells = (rowId: string) => J.notices.filter((n) => n.source === 'sanction_action' && n.sourceId === rowId);

beforeEach(() => {
    resetJudgmentWorld();
    clock = installClockModels(J.db, NOW);
    governmentSwitch(true);
});

describe('switched off: the court pauses and its Government-side work closes', () => {
    it('every hearing and open appeal window is stamped; owed case rows and Government desk rows close; the rest stay open', async () => {
        const w = await world();
        governmentSwitch(false);
        await justiceSwitchedOff(ORG, new Date(NOW));

        expect(caseRow(w.hearing).paused_at).toBe(iso(NOW));
        expect(caseRow(w.windowOpen).paused_at).toBe(iso(NOW));
        expect(caseRow(w.windowShut).paused_at).toBeNull();
        expect(J.inbox.open('case_answer_due')).toEqual([]);
        expect(J.inbox.open('case_proceed_due')).toEqual([]);
        expect(J.inbox.of('case_answer_due')[0].resolvedBy).toBe('system:closed');
        // "Proceed or wait" is forgotten, so the clock raises it again once Government is back on.
        expect(caseRow(w.hearing).turn_flagged_at).toBeNull();
        expect(deskResolves(w.desk).map((r) => r.resolvedBy)).toEqual([{ by: 'system', reason: 'closed' }]);
        // People Ops, rank, unit-lead and ban-desk rows stay open.
        expect(deskResolves(w.banDesk)).toEqual([]);
        expect(tracker({ id: w.desk })[0].state).toBe('owed');
    });

    it('a pause that fails fails the save in words and closes nothing (saving again finishes it)', async () => {
        const w = await world();
        clock.failNext.add('gov_justice_pause');
        await expect(justiceSwitchedOff(ORG, new Date(NOW))).rejects.toThrow(JUSTICE_SWITCH_WORDS.off);
        expect(J.inbox.open('case_answer_due')).toHaveLength(1);
        expect(deskResolves(w.desk)).toEqual([]);
        await justiceSwitchedOff(ORG, new Date(NOW));
        expect(J.inbox.open('case_answer_due')).toEqual([]);
    });

    it.each([
        ['the turn flags cannot be reset', () => failOnce((c) => c.table === 'government_cases' && c.verb === 'update')],
        ['the owed case rows cannot be closed', () => {
            const resolve = J.inbox.resolve;
            J.inbox.resolve = async () => { J.inbox.resolve = resolve; throw new Error('connection lost'); };
        }],
        ['the Government desk rows cannot be read', () => failOnce((c) => c.table === 'sanction_actions' && c.verb === 'select')],
    ])('a close that fails (%s) fails the save in words; saving again finishes it', async (_why, breakIt) => {
        const w = await world();
        governmentSwitch(false);
        breakIt();
        await expect(justiceSwitchedOff(ORG, new Date(NOW))).rejects.toThrow(JUSTICE_SWITCH_WORDS.off);
        expect(caseRow(w.hearing).paused_at).toBe(iso(NOW));
        expect(deskResolves(w.desk)).toEqual([]);
        await justiceSwitchedOff(ORG, new Date(NOW));
        expect(J.inbox.open('case_answer_due')).toEqual([]);
        expect(deskResolves(w.desk).map((r) => r.resolvedBy)).toEqual([{ by: 'system', reason: 'closed' }]);
    });
});

describe('switched on: every due moves on by the paused time, and whoever holds the work now is told', () => {
    it('the lapse, the turn, the answer and the appeal window move on by two days; the answer, the ask and the desk are owed again, once', async () => {
        const w = await world();
        Object.assign(caseRow(w.hearing), { advocate_id: M.complainant, advocate_state: 'asked' });
        await noticeAdvocateAsked(ORG, w.hearing, M.complainant);
        governmentSwitch(false);
        await justiceSwitchedOff(ORG, new Date(NOW));
        expect(J.inbox.open('case_advocate_asked')).toEqual([]);

        clock.now = NOW + 2 * DAY;
        governmentSwitch(true);
        await justiceSwitchedOn(ORG, true, new Date(NOW + 2 * DAY));
        expect(caseRow(w.hearing)).toMatchObject({
            paused_at: null, lapse_due_at: iso(NOW + 22 * DAY), turn_due_at: iso(NOW + 2 * DAY - HOUR), answer_due_at: iso(NOW + 2 * DAY - HOUR),
        });
        expect(J.db.tables.government_judgments.find((j) => j.id === w.openJudgment)?.appeal_due_at).toBe(iso(NOW + 15 * DAY));

        expect(J.inbox.open('case_answer_due').map((r) => r.userId)).toEqual([M.accused]);
        expect(J.inbox.open('case_advocate_asked').map((r) => r.userId)).toEqual([M.complainant]);
        expect(deskTells(w.desk)).toHaveLength(2);
        expect(tracker({ id: w.desk })[0].notified_at).not.toBeNull();

        // Run again (a second save, a moved switch read twice): nothing is owed twice.
        await reopenJusticeWork(ORG);
        expect(J.inbox.open('case_answer_due')).toHaveLength(1);
        expect(J.inbox.open('case_advocate_asked')).toHaveLength(1);
    });

    it('a resume that fails fails the save in words', async () => {
        await world();
        await justiceSwitchedOff(ORG, new Date(NOW));
        clock.failNext.add('gov_justice_resume');
        await expect(justiceSwitchedOn(ORG, true, new Date(NOW + DAY))).rejects.toThrow(JUSTICE_SWITCH_WORDS.on);
        expect(J.db.tables.government_cases.some((c) => c.paused_at != null)).toBe(true);
    });

    it('a save that leaves Government on with nothing paused and the switch unmoved tells nobody again', async () => {
        const w = await world();
        const before = J.inbox.rows.length;
        await justiceSwitchedOn(ORG, false, new Date(NOW));
        expect(J.inbox.rows.length).toBe(before);
        expect(deskTells(w.desk)).toHaveLength(1);
    });
});

describe('the race: a case opened just after the pause is stamped by its opener', () => {
    const refer = () => referCase(ORG, { id: M.filer, permissions: ['gov:view'] } as never, { inGame: true, allegation: 'Took the cargo and ran.', basis: 'party', targetUserId: M.accused }, { rng: () => 0, now: new Date(NOW) });

    it('Government read off after the open: the new hearing is paused, and the resume moves its dues on like the rest', async () => {
        governmentSwitch(false);
        const { caseId } = await refer();
        expect(caseRow(caseId).paused_at).toBe(iso(NOW));
        const lapse = caseRow(caseId).lapse_due_at as string;

        clock.now = NOW + 3 * DAY;
        governmentSwitch(true);
        await justiceSwitchedOn(ORG, true, new Date(NOW + 3 * DAY));
        expect(caseRow(caseId).paused_at).toBeNull();
        expect(caseRow(caseId).lapse_due_at).toBe(iso(Date.parse(lapse) + 3 * DAY));
    });

    it('Government still on: the case opens unstamped', async () => {
        const { caseId } = await refer();
        expect(caseRow(caseId).paused_at).toBeNull();
    });

    it('an On save landing between the open and the stamp leaves the whole court running: the switch is read under the lock', async () => {
        governmentSwitch(false);
        const paused = seedCase({ mode: 'court' });
        caseRow(paused).paused_at = iso(NOW - DAY);
        let opened = false;
        let saved = false;
        // The On save as system.ts makes it: the value first, then the resume (029's, under the org's case lock).
        const saveOn = () => {
            if (!opened || saved) return;
            saved = true;
            governmentSwitch(true);
            void J.db.rpc('gov_justice_resume', { p_org: ORG });
        };
        // It lands at the opener's first step after the open: a read of the switch, or the stamp's own call.
        J.db.after = (call) => { if (call.table === 'settings') saveOn(); };
        const rpc = J.db.rpc;
        J.db.rpc = async (fn: string, args: Record<string, unknown>) => {
            if (fn.startsWith('gov_justice_pause')) saveOn();
            const answer = await rpc(fn, args);
            if (fn === 'gov_open_case') opened = true;
            return answer;
        };
        const { caseId } = await refer();
        expect(saved).toBe(true);
        expect(caseRow(caseId).paused_at).toBeNull();
        expect(caseRow(paused).paused_at).toBeNull();
    });
});

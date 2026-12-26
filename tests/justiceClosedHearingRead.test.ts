import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A closed hearing is absent for the uninvolved (no withheld row, no withheld count)
// =============================================================================
// Who is in a case: the accused, the other party, whoever brought it, the one putting it, the advocate, the member called,
// a challenge's respondent and the live bench. To anyone else a closed hearing is not there: not on the Cases page or its counts (030's
// gov_case_list_page decides, asked as the authenticated viewer; migrations proof 030-proof walks the SQL), not in the
// Overview's open-cases figure, not as a record or a judgment (ONE 404), not named by a conduct entry's link or an owed
// desk row. The reader also refuses a closed row the SQL hands to someone not in it (the tripwire).

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, BODY, CONDUCT, HR_FINDING, ORDER, resetJudgmentWorld, seedCase, caseRow, judge } = await import('./fixtures/judgmentWorld');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { readJudgmentRecord } = await import('../lib/db/government/reads/justice/judgmentRecord');
const { readCasesPage } = await import('../lib/db/government/reads/justice/lists');
const { readConductLinks } = await import('../lib/db/government/reads/justice/conductLinks');
const { readJusticeDeskRows } = await import('../lib/db/government/reads/justice/viewer');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { readOwedRemovals } = await import('../lib/db/peopleOpsReads/owedRemovals');

type Row = Record<string, unknown>;
const at = { now: new Date(NOW), rng: () => 0 };
const viewer = (id: number, permissions: string[] = []) => ({ id, permissions });
const OUTSIDER = viewer(M.senator, ['gov:view', 'gov:admin']);

/** A Court case (j1 on the bench) brought by the filer against the accused, closed by the accused. */
function closedCase(): string {
    const id = seedCase({ mode: 'court', bench: [M.j1] });
    caseRow(id).hearing_closed = true;
    return id;
}

/** The answer 030's gov_case_list_page gives, and every call it was asked. */
function listRpc(answer: Row): Row[] {
    const asked: Row[] = [];
    const before = J.db.rpc;
    J.db.rpc = async (fn: string, args: Row) => {
        if (fn !== 'gov_case_list_page') return before(fn, args);
        asked.push(args);
        return { data: answer, error: null };
    };
    return asked;
}
const COUNTS = { hearing: 1, decided: 0, concluded: 0, lapsed: 0, ended: 0 };
const listRow = (o: Row = {}): Row => ({
    id: 'cccccccc-0000-4000-8000-000000000001', refYear: 2026, refSeq: 4, kind: 'member_dispute', mode: 'court', stage: 'hearing', state: 'hearing',
    accusedId: M.accused, otherPartyId: M.filer, closed: false, involved: false, openedAt: '2026-10-12T12:00:00.123456+00:00',
    stageSince: '2026-10-12T12:00:00.123456+00:00', paused: false, bench: [M.j1], ...o,
});

beforeEach(() => resetJudgmentWorld());

describe('the record (gov_case?id=)', () => {
    it('is ONE 404 to a gov:view (and gov:admin) holder outside a closed hearing, and to anyone outside without gov:view', async () => {
        const id = closedCase();
        expect(await readCaseRecord(ORG, OUTSIDER, id)).toBeNull();
        caseRow(id).hearing_closed = false;
        expect(await readCaseRecord(ORG, OUTSIDER, id)).not.toBeNull();
        expect(await readCaseRecord(ORG, viewer(M.senator), id)).toBeNull();
    });

    it('opens to everyone in the case, gov:view or not: the accused, the other party, whoever brought it, the advocate, the member called and the live bench', async () => {
        const id = closedCase();
        Object.assign(caseRow(id), { advocate_id: M.author, advocate_state: 'asked', called_id: M.titled });
        for (const who of [M.accused, M.filer, M.author, M.titled, M.j1]) {
            const r = await readCaseRecord(ORG, viewer(who), id);
            expect(r?.case.id, String(who)).toBe(id);
            expect(r?.involved, String(who)).toBe(true);
        }
    });

    it("a closed challenge opens to the order's author, gov:view or not, and to nobody else in their office (tests/justiceRespondent.test.ts)", async () => {
        const id = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', orderId: ORDER, accusedId: null, otherPartyId: null, referredById: M.senator, turn: 2, bench: [M.j1] });
        caseRow(id).hearing_closed = true;
        for (const permissions of [[], ['gov:view']]) {
            const mine = await readCaseRecord(ORG, viewer(M.author, permissions), id);
            expect(mine?.case.id).toBe(id);
            expect(mine?.involved).toBe(true);
        }
        expect(await readCaseRecord(ORG, viewer(M.officer, ['gov:view']), id)).toBeNull();
    });

    it('closes to a judge who has left the bench', async () => {
        const id = closedCase();
        const seat = J.db.tables.government_case_bench.find((b) => b.case_id === id && b.member_id === M.j1) as Row;
        Object.assign(seat, { left_at: iso(NOW - DAY), left_reason: 'seat_ended' });
        expect(await readCaseRecord(ORG, viewer(M.j1, ['gov:view']), id)).toBeNull();
    });

    it("another org's case is the same 404", async () => {
        const id = closedCase();
        caseRow(id).hearing_closed = false;
        expect(await readCaseRecord('org-2', OUTSIDER, id)).toBeNull();
    });
});

describe('the judgment (gov_judgment?id=)', () => {
    it("a closed hearing's judgment is ONE 404 to the uninvolved, and reads for the parties", async () => {
        const id = closedCase();
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);
        expect(await readJudgmentRecord(ORG, OUTSIDER, j.judgmentId)).toBeNull();
        expect((await readJudgmentRecord(ORG, viewer(M.accused), j.judgmentId))?.judgment.id).toBe(j.judgmentId);
        caseRow(id).hearing_closed = false;
        expect((await readJudgmentRecord(ORG, OUTSIDER, j.judgmentId))?.judgment.body).toBe(BODY);
    });

    it("an open appeal over a closed first hearing never hands the uninvolved the sealed judgment's id", async () => {
        const first = closedCase();
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: first, finding: 'proven', body: BODY, sanctions: [] }, at);
        const appeal = seedCase({ mode: 'court', bench: [M.j2] });
        caseRow(appeal).appeal_of_judgment_id = j.judgmentId;
        const stranger = await readCaseRecord(ORG, OUTSIDER, appeal, at.now);
        expect(stranger?.case.id).toBe(appeal);
        expect(stranger?.case.appealOfJudgmentId).toBeNull();
        expect((await readCaseRecord(ORG, viewer(M.accused), appeal, at.now))?.case.appealOfJudgmentId).toBe(j.judgmentId);
        caseRow(first).hearing_closed = false;
        expect((await readCaseRecord(ORG, OUTSIDER, appeal, at.now))?.case.appealOfJudgmentId).toBe(j.judgmentId);
    });
});

describe('the Cases page and its counts', () => {
    it('asks 030 as the authenticated viewer, with nothing that widens it, and lands its exact counts', async () => {
        const asked = listRpc({ rows: [listRow()], next: null, counts: COUNTS });
        const page = await readCasesPage(ORG, viewer(M.senator, ['gov:view']), { limit: 25, after: null, q: null, stage: null, kind: null });
        expect(asked).toEqual([{ p_org: ORG, p_viewer: M.senator, p_limit: 25 }]);
        expect(page.govCasesCounts).toEqual(COUNTS);
        expect(page.govCases.map((r) => r.id)).toEqual(['cccccccc-0000-4000-8000-000000000001']);
    });

    it('a closed row handed to someone not in it is never shown: the read fails', async () => {
        listRpc({ rows: [listRow({ closed: true, involved: false })], next: null, counts: COUNTS });
        await expect(readCasesPage(ORG, viewer(M.senator, ['gov:view']), { limit: 25, after: null, q: null, stage: null, kind: null })).rejects.toThrow(/closed hearing/);
    });

    it('a closed row reaches someone in it', async () => {
        listRpc({ rows: [listRow({ closed: true, involved: true })], next: null, counts: COUNTS });
        const page = await readCasesPage(ORG, viewer(M.accused), { limit: 25, after: null, q: null, stage: null, kind: null });
        expect(page.govCases[0].closed).toBe(true);
    });
});

describe("the Overview's open-cases figure", () => {
    it("is 030's count of hearings this viewer may read, never a count of the table (which holds a closed one)", async () => {
        closedCase();
        const open = seedCase({ mode: 'court', bench: [M.j2] });
        expect(J.db.tables.government_cases.filter((c) => c.state === 'hearing')).toHaveLength(2);
        const asked = listRpc({ rows: [], next: null, counts: { ...COUNTS, hearing: 1 } });
        const o = await readGovOverview(ORG, OUTSIDER);
        expect(o.floor.cases).toEqual({ state: 'ok', data: 1 });
        expect(asked).toEqual([{ p_org: ORG, p_viewer: M.senator, p_limit: 1, p_stage: 'hearing' }]);
        expect(open).toBeTruthy();
    });

    it('is null while Justice is off', async () => {
        J.db.tables.government_configs[0].justice_mode = 'off';
        const asked = listRpc({ rows: [], next: null, counts: COUNTS });
        expect((await readGovOverview(ORG, OUTSIDER)).floor.cases).toBeNull();
        expect(asked).toEqual([]);
    });
});

describe('the links that name a case elsewhere', () => {
    it("a conduct entry's judgment link is left out for the uninvolved and given to the member", async () => {
        const id = closedCase();
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);
        J.db.tables.conduct_records.push({ id: 71, organization_id: ORG, user_id: M.accused, case_id: null, judgment_id: j.judgmentId, withdrawn_at: null, reason: 'x' });
        const outside = await readConductLinks(ORG, M.accused, [71], OUTSIDER);
        const mine = await readConductLinks(ORG, M.accused, [71], viewer(M.accused));
        expect(outside.judgment.has(71)).toBe(false);
        expect(mine.judgment.get(71)).toEqual({ id: j.judgmentId, ref: expect.stringMatching(/^2026-\d{2,}$/) });
    });

    it("a conduct entry's Disputed link is the newest dispute the viewer may read: a closed later one changes nothing for the uninvolved", async () => {
        const dispute = () => seedCase({ kind: 'contested_conduct', basis: 'subject', conductRecordId: CONDUCT, accusedId: M.accused, otherPartyId: null, referredById: M.accused });
        const older = dispute();
        Object.assign(caseRow(older), { state: 'withdrawn', ended_at: iso(NOW - 3 * DAY), end_reason: 'withdrawn', opened_at: iso(NOW - 6 * DAY) });
        const before = await readConductLinks(ORG, M.accused, [CONDUCT], OUTSIDER);
        expect(before.disputed.get(CONDUCT)?.caseId).toBe(older);
        const newer = dispute();
        Object.assign(caseRow(newer), { hearing_closed: true, opened_at: iso(NOW - DAY) });
        expect(await readConductLinks(ORG, M.accused, [CONDUCT], OUTSIDER)).toEqual(before);
        // The member is in both: their link is the newest.
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused))).disputed.get(CONDUCT)?.caseId).toBe(newer);
    });

    it("an owed desk row from a closed hearing's judgment is still the desk's, naming no judgment to the uninvolved", async () => {
        const id = closedCase();
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);
        J.db.tables.sanction_actions.push({
            id: 'eeeeeeee-0000-4000-8000-000000000001', organization_id: ORG, source: 'judgment', judgment_id: j.judgmentId, kind: 'seat_removal',
            mode: 'owes', state: 'owed', election_id: null, created_at: iso(NOW),
        });
        const rows = await readJusticeDeskRows(ORG, OUTSIDER);
        expect(rows).toEqual([{ sanctionId: 'eeeeeeee-0000-4000-8000-000000000001', kind: 'seat_removal', since: iso(NOW), judgment: null }]);
        caseRow(id).hearing_closed = false;
        expect((await readJusticeDeskRows(ORG, OUTSIDER))[0].judgment?.id).toBe(j.judgmentId);
    });
});

// The Bans page names a judgment's owed removal ("Removal recommended by judgment 2026-04") only for a reader of its
// case; the uninvolved get the row unnamed, never a reference. A conduct entry's dispute carries its case's state, so the
// record says "Disputed" only while it is heard.
describe('The judgment named outside Government', () => {
    const removal = (judgmentId: string) => J.db.tables.sanction_actions.push({
        id: 'eeeeeeee-0000-4000-8000-000000000009', organization_id: ORG, source: 'judgment', judgment_id: judgmentId, hr_case_id: null,
        kind: 'org_removal', mode: 'owes', state: 'owed', target_user_id: M.accused, election_id: null, created_at: iso(NOW),
    });
    it("an owed removal from a closed hearing's judgment names it to its bench only; an open hearing's to gov:view", async () => {
        const id = closedCase();
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);
        removal(j.judgmentId);
        const outside = await readOwedRemovals(ORG, OUTSIDER);
        expect(outside.rows).toHaveLength(1);
        expect(outside.rows[0].judgmentRef).toBeUndefined();
        expect((await readOwedRemovals(ORG, viewer(M.j1))).rows[0].judgmentRef).toMatch(/^2026-\d{2,}$/);
        caseRow(id).hearing_closed = false;
        expect((await readOwedRemovals(ORG, OUTSIDER)).rows[0].judgmentRef).toMatch(/^2026-\d{2,}$/);
        // Neither in it nor gov:view: unnamed.
        expect((await readOwedRemovals(ORG, viewer(M.senator, ['admin:user:ban']))).rows[0].judgmentRef).toBeUndefined();
        // Never the judgment's id.
        expect(JSON.stringify(outside)).not.toContain(j.judgmentId);
    });

    it("a dispute's state rides on the conduct entry's link", async () => {
        const id = seedCase({ kind: 'contested_conduct', basis: 'subject', conductRecordId: CONDUCT, accusedId: M.accused, otherPartyId: null, referredById: M.accused });
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused))).disputed.get(CONDUCT)).toMatchObject({ caseId: id, state: 'hearing' });
        Object.assign(caseRow(id), { state: 'withdrawn', ended_at: iso(NOW), end_reason: 'withdrawn' });
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused))).disputed.get(CONDUCT)).toMatchObject({ caseId: id, state: 'withdrawn' });
    });

    it("A Dispute that kept the entry names its judgment as upheld, to a reader of its case only", async () => {
        const id = seedCase({ kind: 'contested_conduct', basis: 'subject', conductRecordId: CONDUCT, accusedId: M.accused, otherPartyId: null, referredById: M.accused, hrCaseId: HR_FINDING });
        caseRow(id).hearing_closed = true;
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven_no_sanction', body: BODY }, at);
        const mine = await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), NOW);
        expect(mine.disputed.get(CONDUCT)?.state).not.toBe('hearing');
        expect(mine.upheld.get(CONDUCT)).toEqual({ id: j.judgmentId, ref: mine.disputed.get(CONDUCT)!.ref });
        // The uninvolved are not told of a closed hearing's judgment.
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], OUTSIDER, NOW)).upheld.has(CONDUCT)).toBe(false);
        // Not proven, or a judgment an appeal replaced, upholds nothing.
        const row = J.db.tables.government_judgments.find((x) => x.id === j.judgmentId)!;
        row.finding = 'not_proven';
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), NOW)).upheld.has(CONDUCT)).toBe(false);
        Object.assign(row, { finding: 'proven', replaced_by_judgment_id: 'ffffffff-0000-4000-8000-000000000001' });
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), NOW)).upheld.has(CONDUCT)).toBe(false);
    });

    it("The member's own record marks only an entry they may still Dispute (the referral's subject test)", async () => {
        const COMMEND = 72;
        J.db.tables.conduct_records.push({ id: COMMEND, organization_id: ORG, user_id: M.accused, case_id: null, judgment_id: null, withdrawn_at: null, reason: 'Held the line.' });
        const closes = iso(NOW - 2 * DAY + 14 * DAY);   // HR_FINDING was upheld 2 days ago
        expect([...(await readConductLinks(ORG, M.accused, [CONDUCT, COMMEND], viewer(M.accused), NOW)).disputeClosesAt]).toEqual([[CONDUCT, closes]]);
        // Never on anyone else's view of the record.
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], OUTSIDER, NOW)).disputeClosesAt.size).toBe(0);
        // Up to the close, never after it.
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), Date.parse(closes))).disputeClosesAt.has(CONDUCT)).toBe(true);
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), Date.parse(closes) + 1)).disputeClosesAt.size).toBe(0);
        // A finding that no longer stands upheld, or an entry withdrawn, is not disputable.
        const finding = J.db.tables.hr_applications.find((a) => a.id === HR_FINDING)!;
        finding.outcome = 'not_upheld';
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), NOW)).disputeClosesAt.size).toBe(0);
        finding.outcome = 'upheld';
        J.db.tables.conduct_records.find((c) => c.id === CONDUCT)!.withdrawn_at = iso(NOW);
        expect((await readConductLinks(ORG, M.accused, [CONDUCT], viewer(M.accused), NOW)).disputeClosesAt.size).toBe(0);
    });
});

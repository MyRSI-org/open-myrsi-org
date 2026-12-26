import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The appeal
// =============================================================================
// One appeal, by the accused or respondent or whoever brought the case, within the window. Its bench has none of the first
// judges (every judge who ever sat), on top of recusal; too few is NO_BENCH, "The judgment stands.", nothing written. Upheld
// changes nothing; Replaced never deletes the first judgment and puts each of its rows right per the table; an appeal's lapse
// does the same.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const {
    J, ORG, NOW, DAY, M, iso, BODY, ORDER, ACCOUNT, ACCUSED_SEAT, RANK, UNIT, resetJudgmentWorld, seedCase, judge, tracker, caseRow,
    rowsOf, liveBench, refusal,
} = await import('./fixtures/judgmentWorld');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { appealJudgment, undoByLapsedAppeal } = await import('../lib/db/government/justice/appeal');
const { addStatement } = await import('../lib/db/government/justice/hearing');
const { retryJudgmentEffects } = await import('../lib/db/government/justice/effects');
const { APPEAL_UNDO_REASON, JUDGMENT_LINE_WORDS, JUSTICE_WORDS } = await import('../lib/justice');

const at = { now: new Date(NOW), rng: () => 0 };
const GROUNDS = 'The bench read the wrong log.';
const member = (id: number, permissions: string[] = []) => ({ id, permissions });

/** A first judgment, entered by a Court of one (j1), proven with these sanctions. */
async function first(sanctions: unknown[] = [], seed: Parameters<typeof seedCase>[0] = {}): Promise<{ caseId: string; judgmentId: string }> {
    const caseId = seedCase({ mode: 'court', bench: [M.j1], ...seed });
    const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions }, at);
    return { caseId, judgmentId: r.judgmentId };
}
const appeal = (judgmentId: string, by: number = M.accused, over: Record<string, unknown> = {}, now: number = NOW) =>
    appealJudgment(ORG, member(by), { judgmentId, grounds: GROUNDS, ...over }, { now: new Date(now), rng: () => 0 });
/** The appeal's hearing heard: its bench's turn (a Court's fourth: case, answer, reply, questions). */
const heard = (caseId: string) => { caseRow(caseId).turn = 4; };
const decide = (caseId: string, outcome: 'upheld' | 'replaced', over: Record<string, unknown> = {}) =>
    enterJudgment(ORG, judge(liveBench(caseId)[0] as number), { caseId, body: 'On appeal.', appealOutcome: outcome, ...(outcome === 'replaced' ? { finding: 'not_proven' } : {}), ...over }, at);
const row = (id: unknown) => tracker({ id })[0];
const firstRow = (judgmentId: string, kind: string) => tracker({ judgment_id: judgmentId, kind })[0];
const endSeat = (holderId: number) => { J.db.tables.government_position_holders.find((h) => h.id === holderId)!.ended_at = iso(NOW - DAY); };

beforeEach(() => resetJudgmentWorld());

describe('the appeal bench', () => {
    it('has none of the first judges, a judge who left the first bench included', async () => {
        const f = await first();
        // j2 sat on the first case and was redrawn off it before the judgment.
        J.db.tables.government_case_bench.push({ id: 'b-left', organization_id: ORG, case_id: f.caseId, member_id: M.j2, position_id: 1, holder_id: 102, draw_id: 'd', left_at: iso(NOW - DAY), left_reason: 'conflicted' });
        const a = await appeal(f.judgmentId);
        expect(liveBench(a.caseId)).toEqual([M.j3]);
        const draw = rowsOf('government_case_draws', { case_id: a.caseId })[0];
        expect(draw.eligible).not.toContain(M.j1);
        expect(draw.eligible).not.toContain(M.j2);
    });

    it('too few without the first judges: NO_BENCH "The judgment stands.", and nothing is written', async () => {
        const f = await first();
        for (const h of [102, 103, 104, 105]) endSeat(h);
        const cases = J.db.tables.government_cases.length;
        const draws = J.db.tables.government_case_draws.length;
        const notices = J.notices.length;
        const r = await refusal(appeal(f.judgmentId));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'NO_BENCH' });
        expect(r.message).toBe(`${JUSTICE_WORDS.NO_BENCH.words} The judgment stands.`);
        expect(J.db.tables.government_cases).toHaveLength(cases);
        expect(J.db.tables.government_case_draws).toHaveLength(draws);
        expect(J.notices).toHaveLength(notices);
    });
});

describe('who may appeal, once, within the window', () => {
    it('the accused and whoever brought it; anyone else is refused in words, or told nothing', async () => {
        const f = await first();
        expect(await refusal(appealJudgment(ORG, member(M.senator, ['gov:view']), { judgmentId: f.judgmentId, grounds: GROUNDS }, at))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_APPELLANT' });
        expect(await refusal(appealJudgment(ORG, member(M.senator), { judgmentId: f.judgmentId, grounds: GROUNDS }, at))).toMatchObject({ httpStatus: 404, clientCode: 'JUDGMENT_GONE' });
        expect(await refusal(appeal(f.judgmentId, M.accused, { grounds: '   ' }))).toMatchObject({ httpStatus: 400, clientCode: 'BAD_GROUNDS' });
        expect(await refusal(appeal(f.judgmentId, M.accused, {}, NOW + 15 * DAY))).toMatchObject({ httpStatus: 409, clientCode: 'APPEAL_CLOSED' });
        expect(J.db.tables.government_cases).toHaveLength(1);
        await appeal(f.judgmentId, M.filer);
        expect(await refusal(appeal(f.judgmentId, M.accused))).toMatchObject({ httpStatus: 409, clientCode: 'ALREADY_APPEALED' });
    });

    it("a closed hearing's judgment is the one 404 to a gov:view holder it is closed to, and NOT_APPELLANT to its own bench", async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        caseRow(caseId).hearing_closed = true;
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [] }, at);
        expect(await refusal(appealJudgment(ORG, member(M.senator, ['gov:view']), { judgmentId: r.judgmentId, grounds: GROUNDS }, at))).toMatchObject({ httpStatus: 404, clientCode: 'JUDGMENT_GONE' });
        expect(await refusal(appealJudgment(ORG, member(M.j1, ['gov:view']), { judgmentId: r.judgmentId, grounds: GROUNDS }, at))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_APPELLANT' });
    });

    it("an appeal's own judgment cannot be appealed", async () => {
        const f = await first();
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const second = await decide(a.caseId, 'upheld');
        expect(await refusal(appeal(second.judgmentId))).toMatchObject({ httpStatus: 409, clientCode: 'APPEAL_CLOSED' });
    });
});

describe("the hearing is 's turns with isAppeal", () => {
    it('the appellant puts it, the other side answers; the first bench and the other side are told, never the appellant', async () => {
        const f = await first();
        const a = await appeal(f.judgmentId);
        expect(caseRow(a.caseId)).toMatchObject({ basis: 'appeal', mode: 'court', kind: 'member_dispute', appeal_of_judgment_id: f.judgmentId, putter_id: M.accused, referred_by_id: M.accused, turn: 1 });
        const appealed = J.notices.filter((n) => n.type === 'case_appealed');
        expect(appealed).toHaveLength(1);
        expect(appealed[0]).toMatchObject({ kind: 'fyi', category: 'work', push: false, to: { users: [M.j1, M.filer] } });
        await addStatement(ORG, member(M.accused), { caseId: a.caseId, body: 'Read the log again.' }, at);
        expect(await refusal(addStatement(ORG, member(M.accused), { caseId: a.caseId, body: 'And again.' }, at))).toMatchObject({ clientCode: 'NOT_YOUR_TURN' });
        await addStatement(ORG, member(M.filer), { caseId: a.caseId, body: 'The log is right.' }, at);
        expect(caseRow(a.caseId).turn).toBe(3);
    });
});

describe('Upheld', () => {
    it('changes nothing: the first finding, its rows and its line on the treasury stand', async () => {
        const f = await first([{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }, { kind: 'conduct', type: 'Warning' }]);
        const before = JSON.stringify(tracker({ judgment_id: f.judgmentId }));
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const r = await decide(a.caseId, 'upheld');
        expect(rowsOf('government_judgments', { id: r.judgmentId })[0]).toMatchObject({ state: 'entered', appeal_outcome: 'upheld', finding: 'proven' });
        expect(rowsOf('government_judgments', { id: f.judgmentId })[0].replaced_by_judgment_id ?? null).toBeNull();
        expect(JSON.stringify(tracker({ judgment_id: f.judgmentId }))).toBe(before);
        expect(tracker({ judgment_id: r.judgmentId })).toEqual([]);
        expect(J.db.tables.treasury_ledger_entries.map((e) => e.status)).toEqual(['receivable']);
        expect(caseRow(a.caseId).state).toBe('concluded');
    });

    it('carries no sanction of its own', async () => {
        const f = await first();
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        expect(await refusal(decide(a.caseId, 'upheld', { sanctions: [{ kind: 'org_removal' }] }))).toMatchObject({ httpStatus: 400, clientCode: 'BAD_SANCTION' });
    });
});

describe('Replaced: never deletes the first judgment, and puts each of its rows right', () => {
    it('the first judgment stays, named as replaced, its rows kept', async () => {
        const f = await first([{ kind: 'conduct', type: 'Warning' }]);
        const firstBody = rowsOf('government_judgments', { id: f.judgmentId })[0].body;
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const r = await decide(a.caseId, 'replaced');
        expect(rowsOf('government_judgments', { id: f.judgmentId })[0]).toMatchObject({ state: 'entered', body: firstBody, replaced_by_judgment_id: r.judgmentId });
        expect(tracker({ judgment_id: f.judgmentId })).toHaveLength(1);
    });

    it("what was carried out: the entry withdrawn, the fine withdrawn as a receivable, the suspension lifted, the title seat owed back", async () => {
        const f = await first([
            { kind: 'conduct', type: 'Warning' }, { kind: 'fine', amount: 5000, accountId: ACCOUNT.live },
            { kind: 'suspension', privilege: 'kit', days: 7 }, { kind: 'seat_removal', holderId: ACCUSED_SEAT.title },
        ]);
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const r = await decide(a.caseId, 'replaced');
        expect(J.db.tables.conduct_records.find((c) => c.judgment_id === f.judgmentId)!.withdrawn_at).not.toBeNull();
        expect(firstRow(f.judgmentId, 'conduct').state).toBe('undone');
        const receivable = J.db.tables.treasury_ledger_entries[0];
        expect(receivable.status).toBe('rejected');
        expect(String(receivable.notes)).toContain(APPEAL_UNDO_REASON);
        expect(firstRow(f.judgmentId, 'fine').state).toBe('undone');
        expect(J.db.tables.member_suspensions.find((s) => s.source_id === f.judgmentId)).toMatchObject({ lifted_reason: APPEAL_UNDO_REASON });
        expect(J.db.tables.member_suspensions[0].lifted_at).not.toBeNull();
        expect(firstRow(f.judgmentId, 'suspension').state).toBe('undone');
        const reseat = tracker({ kind: 'reseat' })[0];
        expect(reseat).toMatchObject({ judgment_id: r.judgmentId, state: 'owed', undoes_action_id: firstRow(f.judgmentId, 'seat_removal').id });
        expect((reseat.params as Record<string, unknown>).desk).toBe('gov:manage');
        // The reseat waits on its desk: the appeal stays decided.
        expect(caseRow(a.caseId).state).toBe('decided');
    });

    it('what is still owed is withdrawn: a seat with a power, the removal, the demotion, and an open transfer cancelled', async () => {
        const f = await first([
            { kind: 'seat_removal', holderId: ACCUSED_SEAT.power }, { kind: 'org_removal' }, { kind: 'rank_demotion', toRankId: RANK.private },
            { kind: 'unit_transfer', toUnitId: UNIT.other },
        ]);
        const transfer = firstRow(f.judgmentId, 'unit_transfer');
        J.db.tables.hr_applications.push({ id: transfer.transfer_case_id, organization_id: ORG, kind: 'transfer', outcome: null, ladder_stage: null, origin: 'judgment', origin_id: f.judgmentId, subject_user_id: M.accused, sensitivity: 'routine' });
        (J.db.tables.hr_transfer_requests ||= []).push({ id: 'req-1', organization_id: ORG, case_id: transfer.transfer_case_id, user_id: M.accused, current_unit_id: UNIT.accused, target_unit_id: UNIT.other, losing_answer: null, gaining_answer: null, status: 'Pending' });
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        await decide(a.caseId, 'replaced');
        for (const kind of ['seat_removal', 'org_removal', 'rank_demotion', 'unit_transfer']) expect(firstRow(f.judgmentId, kind).state).toBe('withdrawn');
        expect(rowsOf('hr_applications', { id: transfer.transfer_case_id })[0].outcome).toBe('withdrawn');
        expect(rowsOf('hr_transfer_requests', { id: 'req-1' })[0].status).toBe('Cancelled');
        expect(tracker({ kind: 'reseat' })).toEqual([]);
        expect(tracker({ kind: 'ban_review' })).toEqual([]);
    });

    it('what a desk carried out is owed back: a reseat for the power seat, a ban review, the rank restored; a posted transfer stays and is said', async () => {
        const f = await first([
            { kind: 'seat_removal', holderId: ACCUSED_SEAT.power }, { kind: 'org_removal' }, { kind: 'rank_demotion', toRankId: RANK.private },
            { kind: 'unit_transfer', toUnitId: UNIT.other },
        ]);
        for (const kind of ['seat_removal', 'org_removal', 'rank_demotion', 'unit_transfer']) firstRow(f.judgmentId, kind).state = 'done';
        firstRow(f.judgmentId, 'rank_demotion').params = { to_rank_id: RANK.private, from_rank_id: 9 };
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const r = await decide(a.caseId, 'replaced');
        expect(tracker({ kind: 'reseat' })[0]).toMatchObject({ state: 'owed', judgment_id: r.judgmentId });
        expect((tracker({ kind: 'reseat' })[0].params as Record<string, unknown>).desk).toBe('gov:admin');
        expect(tracker({ kind: 'ban_review' })[0]).toMatchObject({ state: 'owed', target_user_id: M.accused, undoes_action_id: firstRow(f.judgmentId, 'org_removal').id });
        expect(tracker({ kind: 'rank_restore' })[0]).toMatchObject({ state: 'owed', params: expect.objectContaining({ to_rank_id: 9 }) });
        for (const kind of ['seat_removal', 'org_removal', 'rank_demotion']) expect(firstRow(f.judgmentId, kind).state).toBe('undone');
        expect(firstRow(f.judgmentId, 'unit_transfer').state).toBe('done');
        const undoTransfer = tracker({ judgment_id: r.judgmentId, undoes_action_id: firstRow(f.judgmentId, 'unit_transfer').id })[0];
        expect(undoTransfer).toMatchObject({ state: 'done', answered_reason: JUDGMENT_LINE_WORDS.stays });
    });

    it('a revoked order stays revoked and the new judgment says so; one still owed is withdrawn', async () => {
        const seed = { kind: 'order_or_election' as const, basis: 'seat' as const, orderId: ORDER, referredById: M.senator, putterId: M.senator };
        const f = await first([{ kind: 'order_revoke' }], seed);
        firstRow(f.judgmentId, 'order_revoke').state = 'done';
        // The order's author, the respondent, appeals.
        const a = await appeal(f.judgmentId, M.author);
        expect(caseRow(a.caseId).other_party_id).toBe(M.senator);
        heard(a.caseId);
        const r = await decide(a.caseId, 'replaced');
        expect(firstRow(f.judgmentId, 'order_revoke').state).toBe('done');
        expect(tracker({ judgment_id: r.judgmentId })).toEqual([expect.objectContaining({ state: 'done', answered_reason: JUDGMENT_LINE_WORDS.stays })]);

        resetJudgmentWorld();
        const g = await first([{ kind: 'order_revoke' }], seed);
        const b = await appeal(g.judgmentId, M.senator);
        heard(b.caseId);
        await decide(b.caseId, 'replaced');
        expect(firstRow(g.judgmentId, 'order_revoke').state).toBe('withdrawn');
    });

    it('a fine with a payment claim waiting is retried, and withdrawn once the claim is gone', async () => {
        const f = await first([{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }]);
        const receivable = J.db.tables.treasury_ledger_entries[0];
        J.db.tables.treasury_ledger_entries.push({ id: '00000000-0000-4000-8000-0000000c1a10', organization_id: ORG, account_id: ACCOUNT.live, entry_type: 'deposit', status: 'pending', amount: 5000, related_entry_id: receivable.id, source: 'payment', source_id: 'claim-1' });
        const a = await appeal(f.judgmentId);
        heard(a.caseId);
        const r = await decide(a.caseId, 'replaced');
        expect(receivable.status).toBe('receivable');
        expect(tracker({ judgment_id: r.judgmentId })[0].state).toBe('due');
        J.db.tables.treasury_ledger_entries = J.db.tables.treasury_ledger_entries.filter((e) => e.source_id !== 'claim-1');
        await retryJudgmentEffects(ORG);
        expect(receivable.status).toBe('rejected');
        expect(tracker({ judgment_id: r.judgmentId })[0].state).toBe('done');
        expect(firstRow(f.judgmentId, 'fine').state).toBe('undone');
    });
});

describe('an appeal that lapses', () => {
    /** gov_lapse_case, as 029 writes it: the appeal lapsed, a lapsed judgment, the first named as replaced. */
    function lapse(caseId: string, firstId: string, outcome: 'replaced' | 'upheld'): string {
        const id = '00000000-0000-4000-8000-00000000aaa1';
        caseRow(caseId).state = 'lapsed';
        J.db.tables.government_judgments.push({ id, organization_id: ORG, case_id: caseId, state: 'entered', version: 1, finding: 'not_proven', lapsed: true, appeal_outcome: outcome, body: null, drafted_by: null, entered_at: iso(NOW), appeal_due_at: null, replaced_by_judgment_id: null });
        if (outcome === 'replaced') rowsOf('government_judgments', { id: firstId })[0].replaced_by_judgment_id = id;
        return id;
    }

    it('a first judgment against the accused is undone as a replacing appeal would, once', async () => {
        const f = await first([{ kind: 'conduct', type: 'Warning' }, { kind: 'fine', amount: 5000, accountId: ACCOUNT.live }]);
        const a = await appeal(f.judgmentId);
        const lapsed = lapse(a.caseId, f.judgmentId, 'replaced');
        await undoByLapsedAppeal(ORG, lapsed);
        expect(firstRow(f.judgmentId, 'conduct').state).toBe('undone');
        expect(firstRow(f.judgmentId, 'fine').state).toBe('undone');
        expect(J.db.tables.treasury_ledger_entries[0].status).toBe('rejected');
        const written = tracker({ judgment_id: lapsed });
        expect(written.map((x) => x.state)).toEqual(['done', 'done']);
        await undoByLapsedAppeal(ORG, lapsed);
        expect(tracker({ judgment_id: lapsed })).toHaveLength(2);
    });

    it('an upheld lapse writes nothing', async () => {
        const f = await first([{ kind: 'conduct', type: 'Warning' }]);
        const a = await appeal(f.judgmentId);
        const lapsed = lapse(a.caseId, f.judgmentId, 'upheld');
        expect(await undoByLapsedAppeal(ORG, lapsed)).toBeNull();
        expect(tracker({ judgment_id: lapsed })).toEqual([]);
        expect(firstRow(f.judgmentId, 'conduct').state).toBe('done');
    });
});

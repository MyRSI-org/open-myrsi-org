import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The court's fine
// =============================================================================
// A fine is written ONLY through postLedgerEntry: a receivable deposit (never confirmed), category fine, source government,
// source id judgment:<judgment>, the accused the counterparty, notes "Fine · case 2026-04" that never carry the judgment's
// text. Idempotent on its source line. Hidden from the bench's choices and refused in words while Finances is off; a
// switch-off between the entry and the carry-out ends the row failed with its words, never a line written.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, M, BODY, ACCOUNT, resetJudgmentWorld, seedCase, judge, tracker, caseRow, refusal, rowsOf, judgmentOf } = await import('./fixtures/judgmentWorld');
const { enterJudgment, previewJudgment, signJudgment } = await import('../lib/db/government/justice/judgment');
const { carryOutJudgment, retryJudgmentEffects } = await import('../lib/db/government/justice/effects');
const { JUDGMENT_EFFECT_WORDS, JUDGMENT_LINE_WORDS, JUSTICE_WORDS, judgmentFineNotesOf, judgmentFineSourceIdOf, judgmentRefundNotesOf, judgmentRefundSourceIdOf } = await import('../lib/justice');
const { appealJudgment } = await import('../lib/db/government/justice/appeal');

const at = { now: new Date(NOW), rng: () => 0 };
const fine = (accountId: number = ACCOUNT.live) => ({ kind: 'fine', amount: 25000, accountId });
const ledger = () => J.db.tables.treasury_ledger_entries;
const financesOff = () => { J.db.tables.organizations[0].features = { finances: { enabled: false }, quartermaster: { enabled: true }, marketplace: { enabled: true } }; };
const refOf = (caseId: string) => `2026-${String(caseRow(caseId).ref_seq).padStart(2, '0')}`;

beforeEach(() => resetJudgmentWorld());

describe('a receivable on the treasury spine', () => {
    it('one line: a deposit, receivable (never confirmed), category fine, source government, the judgment its source id', async () => {
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        expect(ledger()).toHaveLength(1);
        expect(ledger()[0]).toMatchObject({
            organization_id: ORG, account_id: ACCOUNT.live, entry_type: 'deposit', status: 'receivable', amount: 25000, category: 'fine',
            source: 'government', source_id: judgmentFineSourceIdOf(r.judgmentId), counterparty_user_id: M.accused, created_by_user_id: M.j1,
        });
        expect(ledger()[0].status).not.toBe('confirmed');
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'done', ledger_entry_id: ledger()[0].id })]);
    });

    it("the notes name the case by its reference and never carry the judgment's text", async () => {
        const caseId = seedCase({ mode: 'court' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        expect(ledger()[0].notes).toBe(judgmentFineNotesOf(refOf(caseId)));
        expect(String(ledger()[0].notes)).toBe(`Fine · case ${refOf(caseId)}`);
        expect(String(ledger()[0].notes)).not.toContain('cargo');
        expect(String(ledger()[0].memo ?? '')).not.toContain('cargo');
    });

    it('idempotent: carrying it out again, or the retry, writes no second line', async () => {
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        // The row is put back to due (a claim given back), as a retry would find it after a lost answer.
        Object.assign(tracker({ kind: 'fine' })[0], { state: 'due', ledger_entry_id: null });
        await carryOutJudgment(ORG, r.judgmentId);
        await retryJudgmentEffects(ORG);
        expect(ledger()).toHaveLength(1);
        expect(tracker({ kind: 'fine' })[0]).toMatchObject({ state: 'done', ledger_entry_id: ledger()[0].id });
    });

    it('a closed account is refused before anything is written', async () => {
        const caseId = seedCase({ mode: 'court' });
        expect(await refusal(enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine(ACCOUNT.archived)] }, at))).toMatchObject({ httpStatus: 400, clientCode: 'BAD_SANCTION' });
        expect(ledger()).toEqual([]);
        expect(J.db.tables.government_judgments).toEqual([]);
    });
});

describe('a replacing appeal', () => {
    it('a collected fine is paid back as a pending payout the Finances desk approves; the receivable itself is never touched', async () => {
        const caseId = seedCase({ mode: 'court' });
        const first = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        const receivable = ledger()[0];
        receivable.status = 'collected';
        const a = await appealJudgment(ORG, { id: M.accused, permissions: [] }, { judgmentId: first.judgmentId, grounds: 'Not me.' }, at);
        caseRow(a.caseId).turn = 4;
        const r = await enterJudgment(ORG, judge(M.j2), { caseId: a.caseId, finding: 'not_proven', body: 'On appeal.', appealOutcome: 'replaced' }, at);
        expect(receivable.status).toBe('collected');
        const refund = ledger().find((e) => e.source_id === judgmentRefundSourceIdOf(r.judgmentId));
        expect(refund).toMatchObject({ status: 'pending', category: 'payout', source: 'government', amount: -25000, counterparty_user_id: M.accused, account_id: ACCOUNT.live });
        expect(String(refund?.notes)).toBe(judgmentRefundNotesOf(refOf(a.caseId)));
        // Posted is not paid: the refund waits on the desk, linked to its payout.
        expect(tracker({ kind: 'fine_refund' })).toEqual([expect.objectContaining({ judgment_id: r.judgmentId, state: 'due', ledger_entry_id: refund?.id })]);
        expect(tracker({ judgment_id: first.judgmentId, kind: 'fine' })[0].state).toBe('undone');
        // Carried out again, the refund is not written twice.
        await retryJudgmentEffects(ORG);
        expect(ledger().filter((e) => e.source_id === judgmentRefundSourceIdOf(r.judgmentId))).toHaveLength(1);
    });
});

describe('a fine refund follows its payout\'s settled fate (2026-11-03), never the posting', () => {
    /** A collected fine overturned on appeal: the refund row and its first pending payout. */
    async function refundOwed() {
        const caseId = seedCase({ mode: 'court' });
        const first = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        ledger()[0].status = 'collected';
        const a = await appealJudgment(ORG, { id: M.accused, permissions: [] }, { judgmentId: first.judgmentId, grounds: 'Not me.' }, at);
        caseRow(a.caseId).turn = 4;
        const r = await enterJudgment(ORG, judge(M.j2), { caseId: a.caseId, finding: 'not_proven', body: 'On appeal.', appealOutcome: 'replaced' }, at);
        const lines = () => ledger().filter((e) => e.source_id === judgmentRefundSourceIdOf(r.judgmentId));
        const row = () => tracker({ kind: 'fine_refund' })[0];
        return { caseId: a.caseId, lines, row };
    }

    it('the desk pays it: the refund is done, and the case concludes', async () => {
        const { caseId, lines, row } = await refundOwed();
        expect(caseRow(caseId).state).toBe('decided');
        lines()[0].status = 'confirmed';
        await retryJudgmentEffects(ORG);
        expect(row()).toMatchObject({ state: 'done', ledger_entry_id: lines()[0].id });
        expect(lines()).toHaveLength(1);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it('the desk rejects it: the refund is owed again, posted afresh as one new pending payout, and done only once that is paid', async () => {
        const { caseId, lines, row } = await refundOwed();
        lines()[0].status = 'rejected';
        await retryJudgmentEffects(ORG);
        expect(lines().map((e) => e.status)).toEqual(['rejected', 'pending']);
        expect(lines()[1]).toMatchObject({ category: 'payout', amount: -25000, counterparty_user_id: M.accused, account_id: ACCOUNT.live });
        expect(row()).toMatchObject({ state: 'due', ledger_entry_id: lines()[1].id });
        expect(caseRow(caseId).state).toBe('decided');
        lines()[1].status = 'confirmed';
        await retryJudgmentEffects(ORG);
        expect(row()).toMatchObject({ state: 'done', ledger_entry_id: lines()[1].id });
    });

    it('a replay posts once: the retry run again while the payout waits, or after a rejection, writes one line each time it is owed', async () => {
        const { lines, row } = await refundOwed();
        await retryJudgmentEffects(ORG);
        await retryJudgmentEffects(ORG);
        expect(lines()).toHaveLength(1);
        expect(row().state).toBe('due');
        lines()[0].status = 'rejected';
        await retryJudgmentEffects(ORG);
        await retryJudgmentEffects(ORG);
        expect(lines()).toHaveLength(2);
        expect(row().ledger_entry_id).toBe(lines()[1].id);
    });

    it('the desk reverses the paid payout: one answer whatever the timing, done in words and nothing posted again', async () => {
        const outcome = async (clockSawItPaid: boolean) => {
            resetJudgmentWorld();
            const { caseId, lines, row } = await refundOwed();
            lines()[0].status = 'confirmed';
            if (clockSawItPaid) await retryJudgmentEffects(ORG);
            lines()[0].status = 'reversed';
            await retryJudgmentEffects(ORG);
            await retryJudgmentEffects(ORG);
            const r = row();
            return { lines: lines().map((e) => e.status), state: r.state, reason: r.answered_reason, linked: r.ledger_entry_id === lines()[0].id, caseState: caseRow(caseId).state };
        };
        const before = await outcome(false);
        expect(before).toEqual({ lines: ['reversed'], state: 'done', reason: JUDGMENT_EFFECT_WORDS.refundReversed, linked: true, caseState: 'concluded' });
        expect(await outcome(true)).toMatchObject({ lines: before.lines, state: 'done', linked: true, caseState: 'concluded' });
    });
});

describe('while Finances is off', () => {
    it("the bench isn't offered a fine, and one is refused in words with nothing written", async () => {
        financesOff();
        const caseId = seedCase({ mode: 'court' });
        const preview = await previewJudgment(ORG, judge(M.j1), { caseId, finding: 'proven' }, at);
        expect(preview.offers.map((o) => o.kind)).not.toContain('fine');
        expect(preview.accounts).toEqual([]);
        expect(await refusal(enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at)))
            .toMatchObject({ httpStatus: 409, clientCode: 'FINE_OFF', message: JUSTICE_WORDS.FINE_OFF.words });
        expect(ledger()).toEqual([]);
        expect(tracker()).toEqual([]);
        // Without the fine the judgment enters.
        expect((await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY }, at)).entered).toBe(true);
    });

    it('switched off between the entry and the carry-out: the row ends failed with its words, no line written', async () => {
        J.financesOffAtEntry = true;
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine()] }, at);
        expect(ledger()).toEqual([]);
        expect(tracker({ kind: 'fine' })[0]).toMatchObject({ state: 'failed', answered_reason: JUDGMENT_EFFECT_WORDS.financesOff });
        expect(r.effects?.failed).toEqual([expect.objectContaining({ kind: 'fine', words: JUDGMENT_EFFECT_WORDS.financesOff })]);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    // A Tribunal's draft keeps the lines it was drafted with; a switch turned off since refuses them at the sign (the
    // consequence said before the click is never one that can only fail).
    it("a Tribunal's draft fine, Finances off since: the preview flags it FINE_OFF, a sign is refused with nothing written, a new version enters", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [fine(), { kind: 'org_removal' }] }, at);
        financesOff();
        const p = await previewJudgment(ORG, judge(M.j2), { caseId }, at);
        expect(p.draft?.lines).toEqual([
            { kind: 'fine', words: JUDGMENT_LINE_WORDS.fine, desk: null, refused: 'FINE_OFF' },
            { kind: 'org_removal', words: JUDGMENT_LINE_WORDS.orgRemoval, desk: 'admin:user:ban' },
        ]);
        expect(p.draft?.lines[1]).not.toHaveProperty('refused');
        const signatures = rowsOf('government_judgment_signatures').length;
        expect(await refusal(signJudgment(ORG, judge(M.j2), { caseId, version: 1 }, at)))
            .toMatchObject({ httpStatus: 409, clientCode: 'FINE_OFF', message: JUSTICE_WORDS.FINE_OFF.words });
        expect(rowsOf('government_judgment_signatures')).toHaveLength(signatures);
        expect(judgmentOf(caseId).state).toBe('draft');
        expect(tracker({ kind: 'fine' }).map((r) => r.state)).toEqual(['planned']);
        expect(ledger()).toEqual([]);
        // The bench writes a new version without the fine, and it is signed and enters.
        await enterJudgment(ORG, judge(M.j2), { caseId, version: 1, finding: 'proven', body: `${BODY} No fine.`, sanctions: [{ kind: 'org_removal' }] }, at);
        expect((await signJudgment(ORG, judge(M.j3), { caseId, version: 2 }, at)).entered).toBe(true);
        expect(ledger()).toEqual([]);
    });

    it("a Tribunal's draft suspension, its module off since: flagged MODULE_OFF and a sign is refused with nothing written", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'suspension', privilege: 'kit', days: 7 }] }, at);
        J.db.tables.organizations[0].features = { finances: { enabled: true }, quartermaster: { enabled: false }, marketplace: { enabled: true } };
        expect((await previewJudgment(ORG, judge(M.j2), { caseId }, at)).draft?.lines).toEqual([
            { kind: 'suspension', words: JUDGMENT_LINE_WORDS.suspension, desk: null, refused: 'MODULE_OFF' },
        ]);
        const signatures = rowsOf('government_judgment_signatures').length;
        expect(await refusal(signJudgment(ORG, judge(M.j2), { caseId, version: 1 }, at)))
            .toMatchObject({ httpStatus: 409, clientCode: 'MODULE_OFF', message: JUSTICE_WORDS.MODULE_OFF.words });
        expect(rowsOf('government_judgment_signatures')).toHaveLength(signatures);
        expect(judgmentOf(caseId).state).toBe('draft');
    });
});

// A finding's fine is written ONLY through postLedgerEntry: a receivable deposit (it moves no balance), category fine,
// source hr_case, source id hr_case:<case>:fine, the subject the counterparty, and notes "Fine · case <ref>" that never
// carry the finding's reason. While Finances is off the fine is refused in words before anything is written (the form
// hides it); a switch-off between that check and the write leaves the row due, not lost.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

const { W, ORG, U, CASE, ACCOUNT, resetSanctionsWorld, tracker, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { recordFinding, FINDING_WORDS_H4A } = await import('../lib/db/hrCases');
const { fineNotesOf, fineSourceIdOf, caseRefOf } = await import('../lib/sanctions');

const REASON = 'Sold org kit to an outside buyer.';
const fine = (accountId: number = ACCOUNT.live) => ({ kind: 'fine', params: { amount: 12000, accountId } });
const financesOff = () => { (W.db.tables.organizations.find((o) => o.id === ORG) as Record<string, unknown>).features = { finances: { enabled: false } }; };
const rpcCalls = () => W.db.calls.filter((c) => c.table === 'rpc:hr_record_finding').length;

beforeEach(() => { resetSanctionsWorld(); });

describe('the fine is a receivable on the treasury spine', () => {
    it('one ledger line: deposit, receivable, category fine, the case as its source, the subject as counterparty', async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([fine()], { reason: REASON }));
        const lines = W.db.tables.treasury_ledger_entries;
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
            organization_id: ORG, account_id: ACCOUNT.live, entry_type: 'deposit', status: 'receivable', amount: 12000, category: 'fine',
            source: 'hr_case', source_id: fineSourceIdOf(CASE.routine), counterparty_user_id: U.subject, created_by_user_id: U.owner,
            notes: fineNotesOf(CASE.routine),
        });
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'done', ledger_entry_id: lines[0].id })]);
    });

    it("the notes name the case by its reference and never carry the finding's reason", async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([fine()], { reason: REASON }));
        const notes = String(W.db.tables.treasury_ledger_entries[0].notes);
        expect(notes).toBe(`Fine · case ${caseRefOf(CASE.routine)}`);
        expect(notes).not.toContain(REASON);
        expect(String(W.db.tables.treasury_ledger_entries[0].memo ?? '')).not.toContain(REASON);
    });

    it('an archived account, or another org\'s, is refused before anything is written', async () => {
        for (const accountId of [ACCOUNT.archived, ACCOUNT.foreign]) {
            expect(await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([fine(accountId)])))).toMatchObject({ httpStatus: 400, message: FINDING_WORDS_H4A.fineAccount });
        }
        expect(rpcCalls()).toBe(0);
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);
    });
});

describe('while Finances is off', () => {
    it('a fine is refused in words and nothing is written; a finding without one still records', async () => {
        financesOff();
        expect(await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([fine()])))).toMatchObject({ httpStatus: 409, message: FINDING_WORDS_H4A.financesOff });
        expect(rpcCalls()).toBe(0);
        expect(W.db.tables.sanction_actions).toHaveLength(0);
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'conduct', params: { type: 'Warning' } }]));
        expect(W.db.tables.hr_applications.find((r) => r.id === CASE.routine)?.outcome).toBe('upheld');
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);
    });

    it('switched off between the check and the write (a race): the fine row stays due and no line is written', async () => {
        let reads = 0;
        const after = W.db.after;
        W.db.after = (call) => {
            after(call);
            if (call.table === 'organizations' && call.verb === 'select' && ++reads === 1) financesOff();
        };
        await recordFinding(ORG, CASE.routine, manager(), upheld([fine()]));
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'due', ledger_entry_id: null })]);
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);
    });
});

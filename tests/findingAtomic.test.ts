// A finding is ONE compare-and-set (hr_record_finding, on the stage the decider saw): a stale stage, a decided case or a
// refusal in words writes nothing at all. What follows the transaction (the fine, a seat, a rank change) is carried out
// by its own idempotent writer; a side effect that fails leaves its tracker row OPEN (`due`), never done and never lost,
// and the next apply carries it out exactly once. Behavioural: the real writers against the row store.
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
const { recordFinding, CASE_WORDS } = await import('../lib/db/hrCases');
const { applySanctions } = await import('../lib/db/sanctions');

const theCase = () => W.db.tables.hr_applications.find((r) => r.id === CASE.routine) as Record<string, unknown>;
const fine = { kind: 'fine', params: { amount: 2500, accountId: ACCOUNT.live } };
const nothingWritten = () => {
    expect(theCase().outcome).toBeNull();
    expect(W.db.tables.conduct_records).toHaveLength(0);
    expect(W.db.tables.sanction_actions).toHaveLength(0);
    expect(W.db.tables.member_suspensions).toHaveLength(0);
    expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);
};

beforeEach(() => { resetSanctionsWorld(); });

describe('the compare-and-set', () => {
    it('a stage that moved since the decider saw it is refused in words, and nothing is written', async () => {
        const r = await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([fine, { kind: 'suspension', params: { privilege: 'kit', days: 7 } }], { baseStage: 'statement_taken' })));
        expect(r).toMatchObject({ httpStatus: 409, message: CASE_WORDS.changed });
        nothingWritten();
    });

    it('a second finding on the decided case is refused; the first stands alone', async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([fine]));
        const r = await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([fine])));
        expect(r).toMatchObject({ httpStatus: 409, message: CASE_WORDS.decided });
        expect(W.db.tables.conduct_records).toHaveLength(1);
        expect(tracker({ kind: 'fine' })).toHaveLength(1);
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(1);
    });

    it('sanctions on a finding that is not upheld are refused before the write', async () => {
        const r = await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([fine], { outcome: 'upheld_no_sanction' })));
        expect(r.httpStatus).toBe(400);
        nothingWritten();
    });

    it('sanctions need the manager rung; the caseworker alone records a finding without them', async () => {
        const caseworker = { userId: U.owner, permissions: ['hr:recruiter'] };
        expect(await refusal(recordFinding(ORG, CASE.routine, caseworker, upheld([fine])))).toMatchObject({ httpStatus: 403 });
        nothingWritten();
        await recordFinding(ORG, CASE.routine, caseworker, upheld([]));
        expect(theCase().outcome).toBe('upheld');
    });
});

describe('a failed side effect stays owed, never lost', () => {
    it('the ledger write fails: the finding stands, the fine row stays due; the next apply writes it exactly once', async () => {
        W.db.fail = (call) => (call.table === 'treasury_ledger_entries' && call.verb === 'insert' ? { code: 'XX000', message: 'the ledger is down' } : null);
        await recordFinding(ORG, CASE.routine, manager(), upheld([fine]));
        expect(theCase().outcome).toBe('upheld');
        const [row] = tracker({ kind: 'fine' });
        expect(row).toMatchObject({ state: 'due', ledger_entry_id: null });
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);

        W.db.fail = () => null;
        const item = { key: 'fine', kind: 'fine' as const, mode: 'does' as const, targetUserId: U.subject, params: { amount: 2500, account_id: ACCOUNT.live } };
        const again = await applySanctions(ORG, { kind: 'hr', id: U.owner }, { kind: 'hr_case', id: CASE.routine }, [item]);
        expect(again).toEqual([{ key: 'fine', sanctionId: row.id, state: 'done' }]);
        await applySanctions(ORG, { kind: 'hr', id: U.owner }, { kind: 'hr_case', id: CASE.routine }, [item]);
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(1);
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'done', ledger_entry_id: W.db.tables.treasury_ledger_entries[0].id })]);
    });

    it('the rank write fails: the demotion row stays due and is carried out by the next apply', async () => {
        const { HELD } = await import('./fixtures/sanctionsWorld');
        const held = HELD[U.owner];
        HELD[U.owner] = ['hr:manager', 'admin:user:update'];
        const users = await import('../lib/db/users');
        const spy = vi.spyOn(users, 'updateUser').mockRejectedValueOnce(new Error('the rank write failed'));
        try {
            await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'rank_demotion', params: { toRankId: 601 } }]));
            expect(tracker({ kind: 'rank_demotion' })).toEqual([expect.objectContaining({ state: 'due', mode: 'does' })]);
            const item = { key: 'rank_demotion', kind: 'rank_demotion' as const, mode: 'does' as const, targetUserId: U.subject, params: { to_rank_id: 601 } };
            await applySanctions(ORG, { kind: 'hr', id: U.owner }, { kind: 'hr_case', id: CASE.routine }, [item]);
            expect(tracker({ kind: 'rank_demotion' })).toEqual([expect.objectContaining({ state: 'done' })]);
        } finally {
            spy.mockRestore();
            HELD[U.owner] = held;
        }
    });
});

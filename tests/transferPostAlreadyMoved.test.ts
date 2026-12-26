// A sanction's transfer whose member an officer already moved straight into the target unit. The post's move (a
// compare-and-set on the unit the request was filed from) misses; the member's unit is read, and when it is already the
// target the post finishes as posted with no move, the claim kept and the sanction's row answered done. Moved anywhere
// else: TRANSFER_UNIT_CHANGED as before. The unit read failing: the claim given back, refused as before. And the post
// is claim-first: it moves the member once, a failed move gives back its own claim and no other. Over the sanctions
// world's row store (the real query chain), as tests/transferLeadStages.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/sanctionsWorld')).mockCommon(await o()) as Record<string, unknown> & {
        supabase: { from: (t: string) => Record<string, unknown>; rpc: unknown };
    };
    const from = base.supabase.from;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const q = from(t) as { insert: (r: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({ ...(await o() as Record<string, unknown>), recordChanges: async () => undefined }));

const { W, ORG, OTHER_ORG, U, CASE, resetSanctionsWorld, tracker, upheld, manager } = await import('./fixtures/sanctionsWorld');
const { rows, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');

const UNIT = { wing: 100, squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [...t.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
        { id: 199, organization_id: OTHER_ORG, parent_unit_id: null, leader_id: null, name: 'Elsewhere' }];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
});

/** A sanction's transfer of the subject to Gamma, both leads answered: waiting on its post. */
async function readyToPost(): Promise<string> {
    await C.recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'unit_transfer', params: { toUnitId: UNIT.gamma } }]));
    const caseId = tracker({ kind: 'unit_transfer' })[0].transfer_case_id as string;
    await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
    await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' });
    return caseId;
}

describe('a transfer whose member was already moved', () => {
    it('moved straight into the target: posted with no move, and the sanction\'s row answered done', async () => {
        const caseId = await readyToPost();
        userOf(U.subject).unit_id = UNIT.gamma;
        await T.postTransfer(ORG, hr, caseId);
        expect(caseOf(caseId)).toMatchObject({ outcome: 'posted', decided_by: U.owner });
        expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
        expect(tracker({ kind: 'unit_transfer' })[0]).toMatchObject({ state: 'done', answered_by: U.owner });
    });

    it('moved anywhere else: TRANSFER_UNIT_CHANGED as before, the claim given back', async () => {
        const caseId = await readyToPost();
        userOf(U.subject).unit_id = UNIT.wing;
        expect((await refusal(T.postTransfer(ORG, hr, caseId))).clientCode).toBe('TRANSFER_UNIT_CHANGED');
        expect(caseOf(caseId).outcome).toBeNull();
        expect(userOf(U.subject).unit_id).toBe(UNIT.wing);
        expect(tracker({ kind: 'unit_transfer' })[0].state).toBe('due');
    });

    it('the member\'s unit read failing: the claim given back, refused as before', async () => {
        const caseId = await readyToPost();
        userOf(U.subject).unit_id = UNIT.gamma;
        W.db.fail = (c) => (c.table === 'users' && c.verb === 'select' && c.columns === 'unit_id' ? { code: '57014', message: 'canceled' } : null);
        expect((await refusal(T.postTransfer(ORG, hr, caseId))).clientCode).toBe('TRANSFER_UNIT_CHANGED');
        expect(caseOf(caseId).outcome).toBeNull();
        expect(tracker({ kind: 'unit_transfer' })[0].state).toBe('due');
    });
});

describe('the post is claim-first', () => {
    /** Runs `then` as the post's own write to `table` is made: after its reads, before (or instead of) the write landing. */
    const onUpdate = (table: string, then: () => { code: string; message: string } | null) => {
        W.db.fail = (c) => (c.table === table && c.verb === 'update' ? then() : null);
    };

    it('a second post is refused in words and moves nobody, not even after a later move', async () => {
        const caseId = await readyToPost();
        await T.postTransfer(ORG, hr, caseId);
        expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
        userOf(U.subject).unit_id = UNIT.wing;
        expect(await refusal(T.postTransfer(ORG, hr, caseId))).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_DECIDED' });
        expect(userOf(U.subject).unit_id).toBe(UNIT.wing);
    });

    it('a race: another decision lands between the read and the claim, so the claim matches nothing and nobody moves', async () => {
        const caseId = await readyToPost();
        onUpdate('hr_applications', () => { caseOf(caseId).outcome = 'withdrawn'; return null; });
        expect(await refusal(T.postTransfer(ORG, hr, caseId))).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(caseOf(caseId).outcome).toBe('withdrawn');
        expect(userOf(U.subject).unit_id).toBe(UNIT.squad);
    });

    it('the unit write fails: the claim is given back and nobody moved, and the retry posts it once', async () => {
        const caseId = await readyToPost();
        onUpdate('users', () => ({ code: '57P01', message: 'terminating connection' }));
        await expect(T.postTransfer(ORG, hr, caseId)).rejects.toThrow('57P01');
        expect(caseOf(caseId)).toMatchObject({ outcome: null, decided_by: null });
        expect(userOf(U.subject).unit_id).toBe(UNIT.squad);
        W.db.fail = () => null;
        await T.postTransfer(ORG, hr, caseId);
        expect(caseOf(caseId).outcome).toBe('posted');
        expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
    });

    it('a failed move never gives back a claim that is not its own: a later stamp on the case stays', async () => {
        const caseId = await readyToPost();
        onUpdate('users', () => {
            caseOf(caseId).decided_at = '2030-01-01T00:00:00.000Z';
            return { code: '57P01', message: 'terminating connection' };
        });
        await expect(T.postTransfer(ORG, hr, caseId)).rejects.toThrow();
        expect(caseOf(caseId)).toMatchObject({ outcome: 'posted', decided_at: '2030-01-01T00:00:00.000Z' });
    });

    it('another org never posts it: the one 404, nothing written', async () => {
        const caseId = await readyToPost();
        expect((await refusal(T.postTransfer(OTHER_ORG, hr, caseId))).httpStatus).toBe(404);
        expect(caseOf(caseId).outcome).toBeNull();
        expect(userOf(U.subject).unit_id).toBe(UNIT.squad);
    });
});

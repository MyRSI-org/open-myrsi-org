// A case's tier is raised with a reason and never lowered, through hr_raise_sensitivity; the raiser is always kept on
// a Sealed case; a lower or equal tier is refused before the function is called; a break-glass reader raises nothing;
// every kept member is asserted in the org first.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SecurityDenial } from '../lib/errors';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, rows } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const rpcCalls = () => W.db.calls.filter((c) => c.table === 'rpc:hr_raise_sensitivity');

beforeEach(() => { resetWorld(); });

describe('raise only', () => {
    it('raises through the function, keeping the raiser, with the reason; the realtime signal carries no id', async () => {
        const r = await C.raiseCaseSensitivity(ORG, CASE.routine, owner, { tier: 'sealed', reason: '  A witness is at risk  ', keepUserIds: [U.worker] });
        expect(r).toEqual({ caseId: CASE.routine, tier: 'sealed' });
        expect(rpcCalls()).toHaveLength(1);
        expect(rpcCalls()[0].patch).toMatchObject({ p_org: ORG, p_case: CASE.routine, p_tier: 'sealed', p_actor: U.owner, p_reason: 'A witness is at risk' });
        expect((rpcCalls()[0].patch as { p_named: number[] }).p_named.sort()).toEqual([U.owner, U.worker]);
        expect(rows('hr_applications', { id: CASE.routine })[0].sensitivity).toBe('sealed');
        expect(W.broadcasts).toEqual([{ org: ORG, event: 'hr_update', payload: { kind: 'case' } }]);
    });

    it('a lower or equal tier is refused in words before the function runs', async () => {
        for (const tier of ['restricted', 'sealed', 'routine']) {
            const r = await refusal(C.raiseCaseSensitivity(ORG, CASE.sealed, owner, { tier, reason: 'Down' }));
            expect(r, tier).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notARaise });
        }
        expect(rpcCalls()).toHaveLength(0);
        expect(rows('hr_applications', { id: CASE.sealed })[0].sensitivity).toBe('sealed');
    });

    it("the function's own refusal (a race) reads the same words", async () => {
        W.db.rpc = async () => ({ data: null, error: { code: 'P0001', message: 'not_a_raise' } });
        const r = await refusal(C.raiseCaseSensitivity(ORG, CASE.routine, owner, { tier: 'restricted', reason: 'Up' }));
        expect(r).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notARaise });
    });

    it('a reason is required', async () => {
        const r = await refusal(C.raiseCaseSensitivity(ORG, CASE.routine, owner, { tier: 'restricted', reason: '   ' }));
        expect(r).toMatchObject({ httpStatus: 400, message: C.CASE_WORDS.reasonRequired });
        expect(rpcCalls()).toHaveLength(0);
    });

    it('a kept member from another org is refused before the function runs', async () => {
        await expect(C.raiseCaseSensitivity(ORG, CASE.routine, owner, { tier: 'sealed', reason: 'Up', keepUserIds: [U.foreign] }))
            .rejects.toBeInstanceOf(SecurityDenial);
        expect(rpcCalls()).toHaveLength(0);
    });

    it('a break-glass reader raises nothing, after a REAL break glass (its read-only list row included)', async () => {
        const glass = { userId: U.glass, permissions: ['hr:recruiter', 'hr:case:break_glass'] };
        await C.breakGlass(ORG, CASE.restricted, glass, 'A reason of well over twenty characters');
        expect(rows('hr_case_access', { case_id: CASE.restricted, user_id: U.glass })[0]).toMatchObject({ can_write: false });
        const r = await refusal(C.raiseCaseSensitivity(ORG, CASE.restricted, glass, { tier: 'sealed', reason: 'I seal it', keepUserIds: [] }));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.glassReadOnly });
        expect(rpcCalls()).toHaveLength(0);
        expect(rows('hr_applications', { id: CASE.restricted })[0].sensitivity).toBe('restricted');
    });
});

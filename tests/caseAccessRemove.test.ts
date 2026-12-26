/**
 * Someone added to a case's access list can be taken off it (hr:remove_from_access). Through the REAL dispatcher
 * and writer on the case world (tests/fixtures/peopleOpsCaseWorld.ts).
 *   - gated as adding is: casework at the map, full access and write on the case in the writer; a reader who may not write,
 *     and a member without casework, are refused and nothing is written;
 *   - another org's member or case is the ONE 404, nothing written;
 *   - the row is closed (removed_at, by whom), never deleted; an internal line, ONE audit record, the id-less signal; the
 *     removed member reads the Restricted case no more;
 *   - someone not on the list is 409 in words; a member who broke glass stays (the glass is for good);
 *   - the last writer on an unowned case past Routine stays (nobody could act on it after); with an owner or another writer
 *     they come off, and a Routine case is never held this way.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any }));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async () => false,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));

const { W, ORG, U, CASE, resetWorld, writesSoFar, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter, fullPermissionMap } = await import('../api/services');
const { CASE_WORDS } = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const CASEWORK = ['hr:recruiter'];
const as = (id: number, permissions: string[] = CASEWORK) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
};
const onList = (caseId: string, userId: number, canWrite: boolean) => W.db.tables.hr_case_access.push({
    id: `acc-${caseId.slice(-2)}-${userId}`, organization_id: ORG, case_id: caseId, user_id: userId, can_write: canWrite,
    added_by: U.owner, added_at: '2026-11-01T00:00:00.000Z', added_reason: 'Needed', removed_by: null, removed_at: null, removed_reason: null,
});
const row = (caseId: string, userId: number) => rows('hr_case_access', { case_id: caseId, user_id: userId })[0];

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
    // The Restricted case: the worker reads it, the other member reads and writes.
    onList(CASE.restricted, U.worker, false);
    onList(CASE.restricted, U.other, true);
});

describe('the last writer on an unowned case past Routine', () => {
    const theCase = (id: string) => rows('hr_applications', { id })[0];

    it('is refused 409 in words, nothing written; an owner, or another writer, lets them come off', async () => {
        as(U.other);
        const before = writesSoFar();
        const last = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.other });
        expect(last.statusCode).toBe(409);
        expect(last.body.message).toBe(CASE_WORDS.lastWriter);
        expect(writesSoFar()).toBe(before);
        expect(row(CASE.restricted, U.other).removed_at).toBeNull();
        // A reader still comes off (the writers are unchanged).
        expect((await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.worker })).statusCode).toBe(200);
        // Another writer who can act on the case: the first comes off.
        onList(CASE.restricted, U.glass, true);
        expect((await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.other })).statusCode).toBe(200);
    });

    // Round 3: a writer who cannot act does not count: one who left, one on the Client role (by its id), one recused from
    // the case (the subject's squad lead), the subject themselves.
    it.each([['who left', U.departed], ['on the Client role', U.client], ['recused', U.lead], ['the subject', U.subject]])('a writer %s does not count: the last one who can act stays', async (_why, other) => {
        as(U.other);
        onList(CASE.restricted, other, true);
        const before = writesSoFar();
        const res = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.other });
        expect(res.statusCode).toBe(409);
        expect(res.body.message).toBe(CASE_WORDS.lastWriter);
        expect(writesSoFar()).toBe(before);
    });

    it('an owned case, or a Routine one, does not hold its last writer', async () => {
        as(U.other);
        theCase(CASE.restricted).assigned_recruiter_id = U.owner;
        expect((await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.other })).statusCode).toBe(200);
        theCase(CASE.routine).assigned_recruiter_id = null;
        onList(CASE.routine, U.other, true);
        expect((await dispatch('hr:remove_from_access', { caseId: CASE.routine, memberId: U.other })).statusCode).toBe(200);
    });
});

describe('hr:remove_from_access', () => {
    it('is casework at the map, as adding is', () => {
        expect(fullPermissionMap['hr:remove_from_access']).toBe(fullPermissionMap['hr:add_to_access']);
    });

    it('a list member who may write takes someone off: closed by them (never deleted), a line, one audit, the id-less signal', async () => {
        as(U.other);
        const res = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.worker, reason: 'Added by mistake' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: { caseId: CASE.restricted } });
        expect(row(CASE.restricted, U.worker)).toMatchObject({ removed_by: U.other, removed_reason: 'Added by mistake', removed_at: expect.any(String) });
        expect(lines(CASE.restricted).filter((l) => l.action_type === 'access_removed')).toEqual([
            expect.objectContaining({ user_id: U.other, internal: true, entry_kind: 'system', message: 'Member 11 removed from the case by Member 60.' }),
        ]);
        expect(W.audits.filter((a) => a.event === 'hr.case.access_removed')).toEqual([
            expect.objectContaining({ organizationId: ORG, actorUserId: U.other, caseId: CASE.restricted, targetUserId: U.worker }),
        ]);
        expect(W.broadcasts).toEqual([{ org: ORG, event: 'hr_update', payload: { kind: 'case' } }]);
        // The Restricted case is no longer theirs to read.
        const after = await readCaseAccess(ORG, CASE.restricted, { userId: U.worker, permissions: CASEWORK });
        expect(after?.access.level).not.toBe('full');
    });

    it('a reader who may not write, and a member without casework, are refused; nothing written', async () => {
        const before = writesSoFar();
        as(U.worker);
        const readOnly = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.other });
        expect(readOnly.statusCode).toBe(403);
        as(U.other, []);
        const noCasework = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.worker });
        expect(noCasework.statusCode).toBe(403);
        expect(writesSoFar()).toBe(before);
        expect(row(CASE.restricted, U.worker).removed_at).toBeNull();
        expect(row(CASE.restricted, U.other).removed_at).toBeNull();
    });

    it("another org's member or case is the ONE 404; nothing written", async () => {
        as(U.other);
        const before = writesSoFar();
        const foreignMember = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.foreign });
        expect(foreignMember.statusCode).toBe(404);
        const foreignCase = await dispatch('hr:remove_from_access', { caseId: CASE.foreign, memberId: U.worker });
        expect(foreignCase.statusCode).toBe(404);
        expect(foreignCase.body.message).toBe(CASE_WORDS.notFound);
        expect(writesSoFar()).toBe(before);
    });

    it('someone not on the list is 409 in words; a member who broke glass stays on it', async () => {
        as(U.other);
        const notOn = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.lead });
        expect(notOn.statusCode).toBe(409);
        expect(notOn.body.message).toBe(CASE_WORDS.notOnList);
        onList(CASE.restricted, U.glass, false);
        W.db.tables.hr_case_glass.push({ id: 'glass-1', organization_id: ORG, case_id: CASE.restricted, actor_id: U.glass, reason: 'A reason of well over twenty characters' });
        const before = writesSoFar();
        const glass = await dispatch('hr:remove_from_access', { caseId: CASE.restricted, memberId: U.glass });
        expect(glass.statusCode).toBe(409);
        expect(glass.body.message).toBe(CASE_WORDS.glassStays);
        expect(writesSoFar()).toBe(before);
        expect(row(CASE.restricted, U.glass).removed_at).toBeNull();
        // The case file's list marks them, so it offers no Remove on their row.
        const read = await readPeopleCase(ORG, { userId: U.other, permissions: CASEWORK }, CASE.restricted) as { accessList?: Array<{ userId: number; brokeGlass: boolean }> };
        expect(read.accessList?.map((a) => [a.userId, a.brokeGlass])).toEqual([[U.worker, false], [U.other, false], [U.glass, true]]);
    });
});

/**
 * A manager who reads a Restricted case at row level only (kind, age, owner) and gives it (hr:reassign_case) is never told
 * that the member they picked is recused; that would say the member is its subject, or named or writing in a case whose
 * content they may not read. Every miss of the owner rule is one answer for them; a manager who reads the case in full keeps
 * the words that say why. Through the REAL dispatcher and writer on the case world.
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

const { ORG, U, CASE, resetWorld, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { CASE_WORDS } = await import('../lib/db/hrCases');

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
const MANAGER = ['hr:manager'];
const as = (id: number, permissions: string[] = MANAGER) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
};

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
});

describe('giving a Restricted case read at row level', () => {
    it('the subject, a complainant and a non-caseworker all get one answer; nothing is written', async () => {
        as(U.other);
        const before = writesSoFar();
        const answers = [];
        for (const to of [U.subject, U.complainant, U.lead, U.glass]) {
            const res = await dispatch('hr:reassign_case', { caseId: CASE.restricted, toUserId: to });
            answers.push([res.statusCode, res.body.message]);
        }
        expect(answers).toEqual(Array(4).fill([409, CASE_WORDS.targetRefused]));
        expect(JSON.stringify(answers)).not.toContain(CASE_WORDS.targetRecused);
        expect(writesSoFar()).toBe(before);
        // A free caseworker is given it.
        expect((await dispatch('hr:reassign_case', { caseId: CASE.restricted, toUserId: U.worker })).statusCode).toBe(200);
    });

    it('a manager who reads the case in full keeps the words that say why', async () => {
        as(U.other);
        const res = await dispatch('hr:reassign_case', { caseId: CASE.routine, toUserId: U.subject });
        expect(res.statusCode).toBe(409);
        expect(res.body.message).toBe(CASE_WORDS.targetRecused);
    });
});

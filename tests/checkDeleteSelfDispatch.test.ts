import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// user:check_delete_self through the REAL dispatcher (api/services.ts)
// =============================================================================
// The delete dialog asks, before the member confirms, whether they are the last person who can
// manage roles. The answer is about the CALLER only: `userId` and `organizationId` are forced by the
// dispatcher to the authed member and the resolved tenant, so a crafted payload can never ask about
// someone else (which would tell a non-holder who holds admin:config:roles). It is a `user:` action:
// authed, not permission-gated (no fullPermissionMap entry, not PROTECTED), lock-exempt by prefix
// like user:delete_self (a member of a locked org can still leave, warned), never a session-cookie
// writer, never public. lib/db is mocked at its module boundary; the reader's own behaviour is pinned
// in tests/deleteSelf.test.ts.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    locked: false,
    calls: [] as Array<[string, unknown[]]>,
    answer: { rolesAdmin: 'last' } as unknown,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => (h.user ? { userId: h.user.id } : null), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({
        suspended: false, suspendedAt: null, locked: h.locked, lockedSince: h.locked ? '2026-09-01T00:00:00.000Z' : null,
        memberCount: 1, memberLimit: null, graceUntil: null,
    }),
    hasFeature: async () => true,
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    checkDeleteSelf: async (...args: unknown[]) => { h.calls.push(['checkDeleteSelf', args]); return h.answer; },
    deleteSelf: async (...args: unknown[]) => { h.calls.push(['deleteSelf', args]); },
}));

const services = await import('../api/services');
const handler = services.default;
const { actions, fullPermissionMap, PROTECTED_PREFIXES, PUBLIC_ACTIONS, SESSION_COOKIE_ACTIONS, CLIENT_DENIED_NAMESPACES, isLockExemptAction, perUserActionLimiter } = services;
const { CHECK_DELETE_SELF_ACTION } = await import('../lib/deleteSelfCheck');

const ORG = 'org-1';
const EVIL_ORG = 'org-evil';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const CALLER = { id: 42, auth_user_id: 'caller-auth', organizationId: ORG, role: 'Member', permissions: ['user:view:roster'], tokensValidFrom: null };
const OTHER_MEMBER = 7;

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    res.cookie = () => res;
    res.clearCookie = () => res;
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}, auth = true) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload }, headers: auth ? { cookie: 'myrsi_session=tok' } : {} } as any, res);
    return res;
}
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...CALLER };
    h.locked = false;
    h.calls = [];
    h.answer = { rolesAdmin: 'last' };
    perUserActionLimiter._reset();
});

describe('registration', () => {
    it('the session sends exactly the registered name (one constant for both sides)', () => {
        expect(CHECK_DELETE_SELF_ACTION).toBe('user:check_delete_self');
        expect(Object.hasOwn(actions, CHECK_DELETE_SELF_ACTION)).toBe(true);
    });

    it('is a user: action — authed, not permission-gated, not public, not a cookie writer, lock-exempt, not Client-denied', () => {
        expect(Object.hasOwn(actions, 'user:check_delete_self')).toBe(true);
        expect(Object.hasOwn(fullPermissionMap, 'user:check_delete_self')).toBe(false);
        expect(PROTECTED_PREFIXES.some((p) => 'user:check_delete_self'.startsWith(p))).toBe(false);
        expect(PUBLIC_ACTIONS).not.toContain('user:check_delete_self');
        expect(Object.hasOwn(SESSION_COOKIE_ACTIONS, 'user:check_delete_self')).toBe(false);
        expect(isLockExemptAction('user:check_delete_self')).toBe(true);
        expect(CLIENT_DENIED_NAMESPACES.some((p) => 'user:check_delete_self'.startsWith(p))).toBe(false);
    });
});

describe('the answer is about the caller, whatever the payload says', () => {
    it('a crafted userId / organizationId reach checkDeleteSelf as the CALLER\'s id and the resolved tenant', async () => {
        const res = await dispatch('user:check_delete_self', { userId: OTHER_MEMBER, organizationId: EVIL_ORG, targetUserId: OTHER_MEMBER });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: { rolesAdmin: 'last' } });
        expect(called('checkDeleteSelf')).toEqual([[ORG, CALLER.id]]);
        // It only asks: nothing is deleted on the way.
        expect(called('deleteSelf')).toEqual([]);
    });

    it('with no payload at all it still asks about the caller', async () => {
        const res = await dispatch('user:check_delete_self');
        expect(res.statusCode).toBe(200);
        expect(called('checkDeleteSelf')).toEqual([[ORG, CALLER.id]]);
    });

    it('answers under an org lock (a member of a locked org may still leave, warned first)', async () => {
        h.locked = true;
        const res = await dispatch('user:check_delete_self', {});
        expect(res.statusCode).toBe(200);
        expect(called('checkDeleteSelf')).toEqual([[ORG, CALLER.id]]);
        // The lock itself is live in this harness: a PROTECTED write is refused.
        const refused = await dispatch('personnel:update_profile', { patch: {} });
        expect(refused.statusCode).toBe(403);
        expect(refused.body?.code).toBe('ORG_LOCKED');
    });

    it('an unauthenticated caller is refused and nothing is asked', async () => {
        h.user = null;
        const res = await dispatch('user:check_delete_self', { userId: OTHER_MEMBER }, false);
        expect(res.statusCode).toBe(401);
        expect(called('checkDeleteSelf')).toEqual([]);
    });

    it('user:delete_self is forced the same way (the pair the dialog drives)', async () => {
        const res = await dispatch('user:delete_self', { userId: OTHER_MEMBER, organizationId: EVIL_ORG });
        expect(res.statusCode).toBe(200);
        expect(called('deleteSelf')).toEqual([[ORG, CALLER.id]]);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The lift of a client's request lock through the REAL dispatcher (api/services.ts)
// =============================================================================
// One permission, admin:user:update (settled). A Client never reaches it, by the system Client ROLE ID, even holding
// it (CLIENT_DENIED_ACTIONS); a member without it is refused; a member with it reaches the writer with the actor forced
// to themselves and the target as sent.

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, lifts: [] as any[] }));
const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: () => anyBuilder(() => ({ data: [], error: null })) },
    isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
    isModuleOn: async () => true,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/clientRequestLock', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    liftClientRequestLock: async (args: unknown) => { h.lifts.push(args); return { lifted: true, reputation: 11 }; },
}));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
    supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
}));

const services = await import('../api/services');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u', clearanceLevel: { level: 0 }, limitingMarkers: [] };
const ACTION = 'admin:lift_request_lock';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(payload: Record<string, unknown>) {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action: ACTION, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.lifts = [];
    cache.clear();
    services.perUserActionLimiter._reset();
});

describe('admin:lift_request_lock through the dispatcher', () => {
    it('sits on admin:user:update', () => {
        expect(services.fullPermissionMap[ACTION]).toBe('admin:user:update');
    });

    it('a Client holding admin:user:update is refused by the role id; the writer never runs', async () => {
        h.user = { ...base, id: 5, roleId: CLIENT_ROLE, role: 'Client', permissions: ['admin:user:update', 'admin:access'] };
        const res = await dispatch({ targetUserId: 21, reason: 'x' });
        expect(res.statusCode).toBe(403);
        expect(h.lifts).toEqual([]);
    });

    it('a member without admin:user:update is refused; the writer never runs', async () => {
        h.user = { ...base, id: 8, roleId: 2, role: 'Member', permissions: ['admin:access', 'admin:user:view_history'] };
        const res = await dispatch({ targetUserId: 21, reason: 'x' });
        expect(res.statusCode).toBe(403);
        expect(h.lifts).toEqual([]);
    });

    it('a member with it reaches the writer, the actor forced to themselves and the target as sent', async () => {
        h.user = { ...base, id: 8, roleId: 2, role: 'Member', permissions: ['admin:user:update'] };
        const res = await dispatch({ targetUserId: 21, reason: 'Settled.', userId: 999, actorId: 999 });
        expect(res.statusCode).toBe(200);
        expect(h.lifts).toEqual([{ organizationId: ORG, actorId: 8, targetUserId: 21, reason: 'Settled.' }]);
    });
});

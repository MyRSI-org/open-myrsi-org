import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Clearing another member's shift and the org's Discord set-up are never a Client's, whatever the Client role holds. Through
// the REAL api/services.ts dispatcher: each action below is refused (403, one `authz.client_namespace.denied` line) to a
// caller on the system Client ROLE ID holding every permission they sit on, above the permission gate, so no handler runs; a
// member on another role holding the same permissions reaches each one.
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, ran: [] as string[], audits: [] as any[] }));
const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}
const spy = (name: string) => async () => { h.ran.push(name); return { ok: true }; };

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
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
// Every handler under test a spy: the belt is proven only if none of them runs for a Client.
vi.mock('../api/actions/admin', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/admin')>();
    return { adminActions: Object.fromEntries(Object.keys(actual.adminActions).map((name) => [name, spy(name)])) };
});
vi.mock('../api/actions/operations', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/operations')>();
    return { operationActions: Object.fromEntries(Object.keys(actual.operationActions).map((name) => [name, spy(name)])) };
});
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
/** The shift clear and every Discord set-up act outside a denied namespace. */
const NAMED = [
    'admin:clear_duty',
    'admin:update_discord_config', 'admin:sync_discord_roles', 'admin:sync_all_member_roles', 'admin:member_sync_status',
    'admin:stop_member_sync', 'admin:sync_user_roles', 'admin:update_rank_mapping', 'discord:list_channels_admin',
];
const PERMS = [...new Set([...NAMED.map((a) => services.fullPermissionMap[a]), 'admin:access'])];
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u', clearanceLevel: { level: 5 }, limitingMarkers: [] };
// A Client role that DRIFTED into every permission the actions sit on.
const CLIENT = { ...base, id: 5, roleId: CLIENT_ROLE, role: 'Client', permissions: PERMS };
const MEMBER = { ...base, id: 8, roleId: 2, role: 'Member', permissions: PERMS };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const PAYLOAD = { targetUserId: 9, discordRoleId: '123456789012345678', rankId: 1 };

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.ran = [];
    h.audits = [];
    cache.clear();
    services.perUserActionLimiter._reset();
});

describe('The shift clear and the Discord set-up are refused to a Client by name', () => {
    it('each is a mapped action, on request:dispatch or admin:config:discord, outside every denied namespace', () => {
        expect(services.fullPermissionMap['admin:clear_duty']).toBe('request:dispatch');
        for (const action of NAMED.slice(1)) expect(services.fullPermissionMap[action], action).toBe('admin:config:discord');
        for (const action of NAMED) expect(services.CLIENT_DENIED_NAMESPACES.some((p) => action.startsWith(p)), action).toBe(false);
    });

    it.each(NAMED)('%s: a Client holding its permission is refused 403 with one audit line, and no handler runs', async (action) => {
        h.user = { ...CLIENT };
        const res = await dispatch(action, PAYLOAD);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'This area is not available to clients.' });
        expect(h.ran).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toEqual([
            expect.objectContaining({ action, actorUserId: CLIENT.id, organizationId: ORG }),
        ]);
    });

    it.each(NAMED)('%s: a member on another role holding the same permission reaches it', async (action) => {
        h.user = { ...MEMBER };
        const res = await dispatch(action, PAYLOAD);
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual([action]);
    });
});

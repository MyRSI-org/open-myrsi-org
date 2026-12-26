import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// VIP is back beside the reputation band as a hand-set flag. `admin:user:update`, the caller's org forced over
// anything the payload names. The writers' own guards (in-org target, Client-only target) are
// tests/clientVipWriters.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const spy = (name: string) => async (...args: unknown[]) => { h.calls.push([name, args]); return { ok: true }; };
    return {
        isClientCaller: async () => false,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getFullOperationDetails: async () => null,
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        toggleUserVipStatus: spy('toggleUserVipStatus'),
        bulkSetUsersVip: spy('bulkSetUsersVip'),
    };
});

const services = (await import('../api/services')).default;
const { fullPermissionMap, perUserActionLimiter } = await import('../api/services');

const ORG = 'org-1';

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
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const asCaller = (permissions: string[]) => {
    h.user = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
};

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('VIP: the two actions and their gate', () => {
    it('both sit on admin:user:update, the affiliate flag’s gate', () => {
        expect(fullPermissionMap['admin:toggle_vip']).toBe('admin:user:update');
        expect(fullPermissionMap['admin:bulk_set_vip']).toBe('admin:user:update');
    });

    it.each([
        ['admin:toggle_vip', { targetUserId: 9 }],
        ['admin:bulk_set_vip', { targetUserIds: [9], value: true }],
    ] as const)('%s: a caller without admin:user:update is refused and no writer runs', async (action, payload) => {
        // admin:access is a seeded Dispatcher default and the console's door: it is not the flag's gate.
        asCaller(['admin:access', 'admin:view:clients', 'user:manage:self']);
        const res = await dispatch(action, { ...payload });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('a holder reaches the writers, scoped to the caller’s org whatever the payload says', async () => {
        asCaller(['admin:user:update']);
        const one = await dispatch('admin:toggle_vip', { targetUserId: 9, organizationId: 'org-evil' });
        expect(one.statusCode).toBe(200);
        const bulk = await dispatch('admin:bulk_set_vip', { targetUserIds: [9, 10], value: true, organizationId: 'org-evil' });
        expect(bulk.statusCode).toBe(200);
        expect(h.calls).toEqual([
            ['toggleUserVipStatus', [9, ORG]],
            ['bulkSetUsersVip', [[9, 10], true, ORG]],
        ]);
    });

    it('the bulk action refuses an id list that is not a list before any writer', async () => {
        asCaller(['admin:user:update']);
        const res = await dispatch('admin:bulk_set_vip', { targetUserIds: 'all', value: true });
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(h.calls).toEqual([]);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// =============================================================================
// Admin › Modules opens for gov:admin with Government's switch only. The server half is the write gates: Government's
// switch is `gov:update_feature_config` (gov:admin, exempt from Government's own feature gate so it can be turned back
// on), every other module's is `admin:update_features` (admin:config:features); a gov:admin holder without the Modules
// permission is refused the second, and a member on the system Client ROLE ID is refused the first whatever their role
// holds (the `gov:` namespace denial, by role id, never a role name). Test it on someone now names the offices that give a
// member each permission, the fact member_office_grants withholds from a Client, so `admin:test_role_change` is refused to
// a Client by role id too.

const CLIENT_ROLE = 3;

const h = vi.hoisted(() => ({
    user: null as any,
    governmentOn: true,
    calls: { govSwitch: 0, features: 0, testRole: 0 },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-G', ownerId: 'owner-auth', slug: 'g' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/audit', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/audit')>();
    return { ...actual, securityAudit: vi.fn() };
});
vi.mock('../lib/db', () => ({
    // The Client discriminator is the system Client ROLE ID, never a role name or what the role holds.
    isClientCaller: async (_org: string, user: { role_id?: number }) => user?.role_id === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, user: { role_id?: number }) => user?.role_id === CLIENT_ROLE,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => h.governmentOn,
    getOrgFeatures: async () => ({}),
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));
vi.mock('../api/actions/government', () => ({
    governmentActions: {
        'gov:update_feature_config': async () => { h.calls.govSwitch++; return { ok: true }; },
    },
}));
vi.mock('../api/actions/admin', () => ({
    adminActions: {
        'admin:update_features': async () => { h.calls.features++; return { ok: true }; },
        'admin:test_role_change': async () => { h.calls.testRole++; return { ok: true }; },
    },
}));

const { default: handler } = await import('../api/services');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string | string[]) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const call = async (action: string, payload: Record<string, unknown> = {}) => {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
};
const member = (id: number, roleId: number, permissions: string[]) =>
    ({ id, organizationId: 'org-G', role_id: roleId, role: 'Member', permissions, auth_user_id: `m${id}-auth` });

beforeEach(() => {
    h.user = null;
    h.governmentOn = true;
    h.calls = { govSwitch: 0, features: 0, testRole: 0 };
});

describe('Modules opens for gov:admin with Government\'s switch only', () => {
    it('a gov:admin holder without the Modules permission moves Government\'s switch, on or off', async () => {
        h.user = member(10, 5, ['gov:admin', 'gov:view']);
        expect((await call('gov:update_feature_config', { config: { enabled: false } })).statusCode).toBe(200);
        // Government is off now and its switch is still theirs to turn back on (exempt from Government's own gate).
        h.governmentOn = false;
        expect((await call('gov:update_feature_config', { config: { enabled: true } })).statusCode).toBe(200);
        expect(h.calls.govSwitch).toBe(2);
    });

    it('the same holder is refused every other module\'s switch (admin:update_features), nothing written', async () => {
        h.user = member(10, 5, ['gov:admin', 'gov:view']);
        const res = await call('admin:update_features', { patch: { fleet: { enabled: false } } });
        expect(res.statusCode).toBe(403);
        expect(h.calls.features).toBe(0);
    });

    it('the Modules permission alone does not move Government\'s switch', async () => {
        h.user = member(11, 5, ['admin:config:features', 'gov:view']);
        expect((await call('admin:update_features', { patch: { fleet: { enabled: false } } })).statusCode).toBe(200);
        expect((await call('gov:update_feature_config', { config: { enabled: false } })).statusCode).toBe(403);
        expect(h.calls.govSwitch).toBe(0);
    });

    it('a member on the system Client ROLE ID is refused Government\'s switch whatever their role holds', async () => {
        h.user = member(12, CLIENT_ROLE, ['gov:admin', 'gov:view', 'admin:config:features']);
        const res = await call('gov:update_feature_config', { config: { enabled: false } });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.calls.govSwitch).toBe(0);
    });
});

describe('Test it on someone is refused to a Client by role id', () => {
    it('admin:config:roles on a member role tests; the same grant on the Client role is refused', async () => {
        h.user = member(20, 5, ['admin:config:roles']);
        expect((await call('admin:test_role_change', { roleId: 5, targetUserId: 21, permissionNames: [] })).statusCode).toBe(200);
        h.user = member(22, CLIENT_ROLE, ['admin:config:roles']);
        const res = await call('admin:test_role_change', { roleId: 5, targetUserId: 21, permissionNames: [] });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.calls.testRole).toBe(1);
    });
});

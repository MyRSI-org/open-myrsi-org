import { describe, it, expect, vi, beforeEach } from 'vitest';

// What a Client's screens never read leaves their boot and their `main`, by the system Client ROLE ID: the org's plan facts on
// orgMeta (pricingTier, subscriptionStatus, memberLimit, gracePeriodEndsAt; isLocked stays, so the services-unavailable screen
// still draws), each service type's Discord channel, and every Discord id but the sign-in client id. A member's answer is as
// before; a Client role that cannot be placed strips nothing (none of it is secret, and a staff editor handed a stripped blob
// could save it back blank). The real handler over a db stand-in.

const CLIENT_ROLE = 1;
const h = vi.hoisted(() => ({ ctx: null as any, decoded: null as any, user: null as any, clientRoleId: 1 as number | null }));

function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}
const STATE = () => ({
    users: [{ id: 6, name: 'Member Six' }],
    requests: [],
    brandingConfig: { name: 'Lyra Org' },
    orgMeta: { memberCount: 51, pricingTier: 'standard', subscriptionStatus: 'active', memberLimit: 50, gracePeriodEndsAt: '2099-01-01T00:00:00Z', features: { academy: true }, suspended: false, isLocked: true, lockedSince: '2026-11-01T00:00:00Z', clientRoleId: 1 },
    serviceTypes: [{ id: 3, name: 'Rescue', discordChannelId: '123456789012345678', isActive: true }],
    discordConfig: { clientId: 'discord-client', newRequestChannelId: '223456789012345678', eamChannelId: '323456789012345678', defaultOperationAnnounceChannelId: '423456789012345678' },
});

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/maintenanceAdmin', () => ({ MAINTENANCE_READ_BOUND_MS: 2000, passesMaintenance: async () => false }));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async (_org: unknown, u: any) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailOpen: async (_org: unknown, u: any) => u?.roleId === CLIENT_ROLE,
    placedClientRoleId: async () => h.clientRoleId,
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getAllSettings: async () => ({ brandingConfig: { name: 'Lyra Org' }, discordConfig: STATE().discordConfig, themeConfig: { enabled: false } }),
    getSystemRoles: async () => ({ admin: { id: 4 }, client: { id: CLIENT_ROLE } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getActiveTenantNotices: async () => [],
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 1, shifts: [] }),
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getState: async () => STATE(),
}));

import handler from '../api/query';

const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
const as = (roleId: number) => {
    h.decoded = { userId: 6 };
    h.user = { id: 6, organizationId: 'org-1', role: roleId === CLIENT_ROLE ? 'Client' : 'Member', roleId, permissions: roleId === CLIENT_ROLE ? ['request:create'] : ['request:view'], auth_user_id: null };
};

async function boot() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    await handler({ method: 'GET', query: { target: 'initial-state' }, headers: { host: 'lyra.myrsi.org', cookie: 'myrsi_session=tok' } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.currentUser?.id, JSON.stringify(res.body).slice(0, 300)).toBe(6);
    return res.body;
}

beforeEach(() => {
    h.ctx = TENANT;
    h.clientRoleId = CLIENT_ROLE;
});

describe("a Client's boot carries none of what a Client's screens never read", () => {
    it('no plan facts on orgMeta (the lock stays), no Discord channel on a service type, only the sign-in client id', async () => {
        as(CLIENT_ROLE);
        const body = await boot();
        expect(body.orgMeta).toEqual({ memberCount: 51, features: { academy: true }, suspended: false, isLocked: true, lockedSince: '2026-11-01T00:00:00Z', clientRoleId: 1 });
        expect(body.serviceTypes).toEqual([{ id: 3, name: 'Rescue', isActive: true }]);
        expect(body.discordConfig).toEqual({ clientId: 'discord-client' });
        expect(JSON.stringify(body)).not.toMatch(/[1-4]23456789012345678/);
    });

    it("a member's boot as before", async () => {
        as(2);
        const body = await boot();
        expect(body.orgMeta).toMatchObject({ pricingTier: 'standard', subscriptionStatus: 'active', memberLimit: 50, gracePeriodEndsAt: '2099-01-01T00:00:00Z', isLocked: true });
        expect(body.serviceTypes[0].discordChannelId).toBe('123456789012345678');
        expect(body.discordConfig).toMatchObject({ clientId: 'discord-client', newRequestChannelId: '223456789012345678', eamChannelId: '323456789012345678' });
    });

    it('a Client role that cannot be placed strips nothing (none of it is secret; an editor must never read a blank blob)', async () => {
        as(2);
        h.clientRoleId = null;
        const body = await boot();
        expect(body.discordConfig).toMatchObject({ newRequestChannelId: '223456789012345678' });
        expect(body.orgMeta.memberLimit).toBe(50);
    });
});

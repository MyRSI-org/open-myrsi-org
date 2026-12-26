import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The `duty_cover` read's gate is user:toggle_duty OR the keeper's request:dispatch, checked in the handler
// (SUBSET_REQUIRED_PERMISSION holds one string per subset, so the subset is not in it), and below the Client belt
// (tests/dutyCoverClientDenied.test.ts).
//   - a keeper without user:toggle_duty reads it; a member on duty's baseline reads it;
//   - a member with neither is refused, and the reader never runs;
//   - the read hands the reader the org's Client role id, the week and the zone asked for.
// The REAL api/query.ts, lib/db mocked at the barrel (tests/dutyClientBelt.test.ts's harness).
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, covers: [] as Array<{ viewer: any; opts: any }> }));

const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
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
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db', async () => {
    const { mayReadCover } = await import('../lib/db/dutyCover');
    return {
        isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
        supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        getAllSettings: async () => ({ brandingConfig: { name: 'Org', dutyMode: 'watches' } }),
        getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        mayReadCover,
        getDutyCover: async (_org: string, viewer: any, opts: any) => {
            h.covers.push({ viewer, opts });
            return { mode: 'watches', timeZone: 'UTC', week: 0, startsAt: 'a', endsAt: 'b', slots: [], meta: { cap: 400, returned: 0, saturated: false, oldestIncludedAt: null }, gaps: 0 };
        },
    };
});

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u' };
const KEEPER = { ...base, id: 10, roleId: 3, role: 'Dispatcher', permissions: ['request:dispatch'] };
const MEMBER = { ...base, id: 8, roleId: 2, role: 'Member', permissions: ['user:toggle_duty'] };
const NEITHER = { ...base, id: 11, roleId: 6, role: 'Member', permissions: ['fleet:view', 'user:view:roster'] };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.covers = [];
    cache.clear();
});

describe('duty_cover: user:toggle_duty OR the keeper', () => {
    it('is not in SUBSET_REQUIRED_PERMISSION (the either-or is the handler\'s)', () => {
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('duty_cover');
    });

    it('a keeper without user:toggle_duty reads it', async () => {
        h.user = { ...KEEPER };
        const res = await read({ target: 'state', subset: 'duty_cover' });
        expect(res.statusCode).toBe(200);
        expect(h.covers).toHaveLength(1);
    });

    it("a member on duty's baseline reads it, with the Client role id, the week and the zone", async () => {
        h.user = { ...MEMBER };
        const res = await read({ target: 'state', subset: 'duty_cover', week: '-1', tz: 'Europe/London' });
        expect(res.statusCode).toBe(200);
        expect(h.covers[0].opts).toMatchObject({ clientRoleId: CLIENT_ROLE, week: '-1', timeZone: 'Europe/London' });
        expect(h.covers[0].viewer.id).toBe(MEMBER.id);
    });

    it('a member with neither is refused, and the reader never runs', async () => {
        h.user = { ...NEITHER };
        const res = await read({ target: 'state', subset: 'duty_cover' });
        expect(res.statusCode).toBe(403);
        expect(h.covers).toHaveLength(0);
    });
});

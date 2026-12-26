import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The `alliance_partners` read's gates on the REAL api/query.ts
// =============================================================================
//   - a Client is refused by the system Client ROLE ID, whatever its role holds, before anything else;
//   - the Alliances switch off refuses the read (SUBSET_REQUIRED_FEATURE);
//   - the permission is the reader's, per `for`: joint_ops needs operations:create or operations:manage, bulletins
//     intel:create (one string per subset cannot say that, so the subset is not in SUBSET_REQUIRED_PERMISSION);
//   - any other `for` is a 400; the reader runs for the caller's own org only.
// lib/db mocked at the barrel (tests/dutyCoverGate.test.ts's harness); the reader itself is tests/alliancePartnersRead.

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, alliancesOn: true, reads: [] as Array<{ for: string }> }));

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
    isModuleOn: async () => h.alliancesOn,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/link/reads', () => ({
    partnersFor: async (forWhat: string) => { h.reads.push({ for: forWhat }); return { for: forWhat, partners: [] }; },
}));
vi.mock('../lib/db', async () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
    supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getAllSettings: async () => ({ brandingConfig: { name: 'Org' } }),
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isModuleOn: async (_org: string, key: string) => (key === 'alliances' ? h.alliancesOn : true),
    isGovernmentEnabled: async () => true,
}));

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { cache } = await import('../lib/cache');

const ORG = '0a0a0000-0000-4000-8000-00000000000a';
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u' };
const member = (id: number, permissions: string[], roleId = 2) => ({ ...base, id, roleId, role: 'Member', permissions });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(user: any, q: Record<string, string>) {
    h.user = user;
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset: 'alliance_partners', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.alliancesOn = true;
    h.reads = [];
    cache.clear();
});

describe('alliance_partners: the reader decides, per for', () => {
    it('is not in SUBSET_REQUIRED_PERMISSION (the per-`for` choice is the handler\'s)', () => {
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('alliance_partners');
    });

    it.each([
        ['joint_ops', ['operations:create']],
        ['joint_ops', ['operations:manage']],
        ['bulletins', ['intel:create']],
    ])('for=%s is read with %j, for the caller\'s own org', async (forWhat, perms) => {
        const res = await read(member(10, perms), { for: forWhat });
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ alliancePartners: { for: forWhat, partners: [] } });
        expect(h.reads).toEqual([{ for: forWhat }]);
    });

    it.each([
        ['joint_ops', ['intel:create', 'operations:view', 'alliance:manage']],
        ['bulletins', ['operations:create', 'operations:manage', 'intel:view', 'alliance:sign']],
    ])('for=%s is refused with %j, and the reader never runs', async (forWhat, perms) => {
        const res = await read(member(11, perms), { for: forWhat });
        expect(res.statusCode).toBe(403);
        expect(h.reads).toEqual([]);
    });

    it('any other for is a 400', async () => {
        const asks: Array<Record<string, string>> = [{}, { for: 'everyone' }];
        for (const q of asks) {
            const res = await read(member(12, ['operations:create', 'intel:create']), q);
            expect(res.statusCode).toBe(400);
        }
        expect(h.reads).toEqual([]);
    });
});

describe('alliance_partners: the Client role by id, and the Alliances switch', () => {
    it('a Client holding every permission is refused, and the reader never runs', async () => {
        const res = await read(member(13, ['operations:create', 'operations:manage', 'intel:create'], CLIENT_ROLE), { for: 'bulletins' });
        expect(res.statusCode).toBe(403);
        expect(String(res.body?.message)).toMatch(/not available to clients/i);
        expect(h.reads).toEqual([]);
    });

    it('Alliances switched off refuses the read', async () => {
        h.alliancesOn = false;
        const res = await read(member(14, ['intel:create']), { for: 'bulletins' });
        expect(res.statusCode).toBe(403);
        expect(h.reads).toEqual([]);
    });
});

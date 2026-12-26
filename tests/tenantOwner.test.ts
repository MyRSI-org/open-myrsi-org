import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org-owner bypass is gone from every door. It compared organizations.owner_id with users.auth_user_id, a column no code path
// writes, so it granted nobody anything; were it ever written, one member would have passed the permissions, the bans, the upload and
// the import silently. Driven here at every door: the dispatcher, the org upload, the subset reads, the boot and the public preview.
// The REAL handlers; lib/db mocked.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as Record<string, unknown> | null,
    user: null as Record<string, unknown> | null,
    ban: null as Record<string, unknown> | null,
    bansAsked: [] as string[],
    uploads: 0,
    ran: [] as string[],
}));

type Chain = Record<string, unknown>;
function chain(): Chain {
    const b: Chain = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 1 }).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 8 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/storage')>()),
    uploadOrgMedia: async () => { h.uploads += 1; return { url: 'https://m.test/x.webp', key: 'k', visibility: 'public' as const }; },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: () => chain() },
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db', () => ({
    supabase: chain(),
    isClientCaller: async () => false,
    isClientCallerFailClosed: async () => false,
    isClientCallerFailOpen: async () => false,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getLandingStats: async () => ({}),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: unknown) => u,
    findActiveBan: async () => { h.bansAsked.push('read'); return h.ban; },
    getBanNotice: async () => { h.bansAsked.push('notice'); return h.ban; },
    getAllSettings: async () => ({ brandingConfig: { name: 'Org', iconUrl: '/icon.svg' } }),
    getSystemRoles: async () => ({ client: { id: 1 }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getActiveTenantNotices: async () => [],
    getReleaseBriefing: async () => null,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    getState: async () => ({ users: [] }),
    getMainState: async () => ({ users: [] }),
    addTag: async () => { h.ran.push('addTag'); return {}; },
}));

const query = (await import('../api/query')).default;
const services = await import('../api/services');
const orgUpload = (await import('../api/orgUpload')).default;
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
type Res = { statusCode: number; body: Record<string, unknown> | undefined };
function mockRes() {
    const res = { statusCode: 0, body: undefined as Record<string, unknown> | undefined } as Res & Record<string, unknown>;
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
const headers = { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' };
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers } as never, res as never);
    return res as Res;
}
async function dispatch(action: string) {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload: {} }, headers } as never, res as never);
    return res as Res;
}
async function upload() {
    const res = mockRes();
    await orgUpload({ method: 'POST', query: { for: 'branding' }, headers, body: Buffer.from([0x89, 0x50]) } as never, res as never);
    return res as Res;
}

/** The two ways "nobody" was one comparison from being the owner: both undefined, and both null. */
const NOBODY: [string, unknown, unknown][] = [['undefined and undefined', undefined, undefined], ['null and null', null, null], ['empty and empty', '', '']];
const as = (ownerId: unknown, authUserId: unknown, permissions: string[] = []) => {
    h.ctx = { type: 'TENANT', organizationId: ORG, slug: 'org', suspended: false, ownerId };
    h.user = { id: 8, organizationId: ORG, roleId: 2, role: 'Member', permissions, tokensValidFrom: null, auth_user_id: authUserId, discordId: null };
};

beforeEach(() => {
    h.ban = null;
    h.bansAsked = [];
    h.uploads = 0;
    h.ran = [];
    cache.clear();
});

describe.each(NOBODY)('an org with no owner and a member with no auth id (%s)', (_n, ownerId, authUserId) => {
    it('the dispatcher refuses an action the member holds nothing for', async () => {
        as(ownerId, authUserId);
        expect((await dispatch('admin:update_branding_config')).statusCode).toBe(403);
    });
    it('the upload refuses a member without its permission', async () => {
        as(ownerId, authUserId);
        expect((await upload()).statusCode).toBe(403);
        expect(h.uploads).toBe(0);
    });
    it('a gated subset refuses, and a banned member reads nothing', async () => {
        as(ownerId, authUserId);
        expect((await read({ target: 'state', subset: 'finances' })).statusCode).toBe(403);
        h.ban = { id: 'ban-1', reason: 'r', expiresAt: null };
        const banned = await read({ target: 'state', subset: 'main' });
        expect(banned.statusCode).toBe(403);
        expect(banned.body?.code).toBe('ORG_BANNED');
    });
    it("the boot answers a banned member with the notice, and the public preview refuses them", async () => {
        as(ownerId, authUserId, ['admin:config:branding']);
        h.ban = { id: 'ban-1', reason: 'r', expiresAt: null };
        const boot = await read({ target: 'initial-state' });
        expect(h.bansAsked).toContain('notice');
        expect(boot.body?.banNotice).toBeTruthy();
        const preview = await read({ target: 'public-preview' });
        expect(preview.statusCode).toBe(403);
        expect(preview.body?.code).toBe('ORG_BANNED');
    });
});

describe("A member whose auth id equals the org's owner id gains nothing", () => {
    it('the dispatcher, the upload and a gated subset refuse what they hold nothing for', async () => {
        as('owner', 'owner');
        expect((await dispatch('admin:update_branding_config')).statusCode).toBe(403);
        expect((await upload()).statusCode).toBe(403);
        expect(h.uploads).toBe(0);
        expect((await read({ target: 'state', subset: 'finances' })).statusCode).toBe(403);
    });
    it('a ban holds them on a read, the boot and the public preview', async () => {
        as('owner', 'owner', ['admin:config:branding']);
        h.ban = { id: 'ban-1', reason: 'r', expiresAt: null };
        const banned = await read({ target: 'state', subset: 'main' });
        expect([banned.statusCode, banned.body?.code]).toEqual([403, 'ORG_BANNED']);
        expect(h.bansAsked).toContain('read');
        const boot = await read({ target: 'initial-state' });
        expect(h.bansAsked).toContain('notice');
        expect(boot.body?.banNotice).toBeTruthy();
        const preview = await read({ target: 'public-preview' });
        expect([preview.statusCode, preview.body?.code]).toEqual([403, 'ORG_BANNED']);
        // The live admission (the dispatcher's and the streams' one ban gate).
        h.bansAsked = [];
        const acted = await dispatch('admin:update_branding_config');
        expect(acted.statusCode).toBe(403);
        expect(h.bansAsked).toContain('read');
    });
});

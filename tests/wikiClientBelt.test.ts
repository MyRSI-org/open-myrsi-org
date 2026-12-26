import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Client belt over the Wiki, by the system Client ROLE ID, whatever the role holds: through the REAL
// api/services.ts and api/query.ts.
//   - the dispatcher refuses every `wiki:` action to a Client (CLIENT_DENIED_NAMESPACES) above the permission gate, so no
//     handler runs even for a Client role that drifted into every wiki permission;
//   - it refuses `admin:update_wiki_home_config` (CLIENT_DENIED_ACTIONS: the namespace does not cover an `admin:` action);
//   - the read path refuses every wiki subset (SUBSET_DENIED_TO_CLIENTS), and no reader runs;
//   - a member on another role, holding the same permissions, reaches each of them.
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, ran: [] as string[], audits: [] as any[], homeWriter: undefined as any }));
const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}
const spy = (name: string, answer: unknown = { ok: true }) => async () => { h.ran.push(name); return answer; };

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
// Every wiki reader and writer a spy: the belt is proven only if none of them runs for a Client.
vi.mock('../lib/db/wiki', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getWikiPageDetail: spy('getWikiPageDetail', { id: '5a000000-0000-4000-8000-000000000001', content: { type: 'doc', content: [] } }),
    signWikiPageMedia: async (_o: string, p: unknown) => p,
}));
vi.mock('../lib/db/wikiLinks', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readWikiLinkTargets: spy('readWikiLinkTargets', {}),
    readWikiDeletePreview: spy('readWikiDeletePreview', { linkedFrom: [], linkedFromMore: 0, withheld: 0, hasChildren: false, cut: false }),
}));
vi.mock('../lib/db/wikiClassify', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readWikiClassifyPreview: spy('readWikiClassifyPreview', { count: 0 }),
}));
// Wanted and Linked from.
vi.mock('../lib/db/wikiHome', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readWikiWanted: spy('readWikiWanted', { entries: [], next: null }),
    readWikiBacklinks: spy('readWikiBacklinks', { items: [], withheld: 0, next: null }),
    readWikiHome: spy('readWikiHome', {}),
}));
vi.mock('../lib/db/wikiSearch', () => ({ searchWikiPages: spy('searchWikiPages', { pages: [], truncated: false, cap: 25, queryUsed: 'a' }) }));
// The member's own drafts.
vi.mock('../lib/db/wikiDrafts', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readWikiDrafts: spy('readWikiDrafts', { drafts: [] }),
}));
// The required-reading warning.
vi.mock('../lib/db/wikiReading', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readWikiReadingCheck: spy('readWikiReadingCheck', { kind: 'ok', check: { enrolled: 0, cannotRead: 0 } }),
}));
vi.mock('../api/actions/wiki', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/wiki')>();
    return { wikiActions: Object.fromEntries(Object.keys(actual.wikiActions).map((name) => [name, spy(name)])) };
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
    getFullOperationDetails: async () => null,
    getWikiPages: async () => { h.ran.push('getWikiPages'); return { pages: [], meta: { total: 0, cap: 10000, saturated: false } }; },
    updateWikiHomeConfig: async (_c: unknown, _o: unknown, writer: unknown) => { h.ran.push('updateWikiHomeConfig'); h.homeWriter = writer; },
}));

const services = await import('../api/services');
const query = (await import('../api/query')).default;
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const PAGE = '5a000000-0000-4000-8000-000000000001';
const WIKI_ACTIONS = Object.keys(services.fullPermissionMap).filter((a) => a.startsWith('wiki:'));
const EVERY_WIKI_PERM = [...new Set([...WIKI_ACTIONS.map((a) => services.fullPermissionMap[a]), 'wiki:view', 'wiki:edit_page', 'admin:access'])];
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u', clearanceLevel: { level: 5 }, limitingMarkers: [] };
// A Client role that DRIFTED into every permission the Wiki sits on.
const CLIENT = { ...base, id: 5, roleId: CLIENT_ROLE, role: 'Client', permissions: EVERY_WIKI_PERM };
const MEMBER = { ...base, id: 8, roleId: 2, role: 'Member', permissions: EVERY_WIKI_PERM };

/** Every wiki subset, with the parameters its handler needs. */
const SUBSETS: Array<[string, Record<string, string>]> = [
    ['wiki', {}],
    ['wiki_page', { id: PAGE }],
    ['wiki_link_targets', { q: 'a' }],
    ['wiki_delete_preview', { id: PAGE }],
    ['wiki_classify_preview', { level: '0' }],
    ['wiki_wanted', {}],
    ['wiki_backlinks', { id: PAGE }],
    ['wiki_home', {}],
    ['wiki_search', { q: 'a' }],
    ['wiki_drafts', {}],
    // The required-reading warning.
    ['wiki_reading_check', { course: 'c0000000-0000-4000-8000-000000000001', page: PAGE }],
];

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
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.ran = [];
    h.audits = [];
    h.homeWriter = undefined;
    cache.clear();
    services.perUserActionLimiter._reset();
});

describe('the dispatcher', () => {
    it('has the wiki actions to test, and names the belt', () => {
        expect(WIKI_ACTIONS.length).toBeGreaterThanOrEqual(6);
        expect(services.CLIENT_DENIED_NAMESPACES).toContain('wiki:');
        expect(services.CLIENT_DENIED_ACTIONS.has('admin:update_wiki_home_config')).toBe(true);
    });

    it('refuses every wiki: action and the home config to a Client holding every wiki permission; none runs', async () => {
        h.user = { ...CLIENT };
        for (const action of [...WIKI_ACTIONS, 'admin:update_wiki_home_config']) {
            const res = await dispatch(action, { id: PAGE, data: { title: 'x' } });
            expect(res.statusCode, action).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    it('a member on another role with the same permissions reaches each of them', async () => {
        h.user = { ...MEMBER };
        for (const action of [...WIKI_ACTIONS, 'admin:update_wiki_home_config']) {
            const res = await dispatch(action, { id: PAGE, data: { title: 'x' } });
            expect(res.statusCode, action).toBe(200);
        }
        expect(h.ran).toEqual([...WIKI_ACTIONS, 'updateWikiHomeConfig']);
        // The home save is measured against what THIS writer was shown (lib/db/system.ts updateWikiHomeConfig): the server's user.
        expect(h.homeWriter).toMatchObject({ id: MEMBER.id, clearanceLevel: MEMBER.clearanceLevel });
    });
});

describe('the read path', () => {
    it('every wiki subset is in SUBSET_DENIED_TO_CLIENTS and gated on a wiki permission', () => {
        for (const [subset] of SUBSETS) {
            expect(SUBSET_DENIED_TO_CLIENTS, subset).toContain(subset);
            expect(SUBSET_REQUIRED_PERMISSION[subset], subset).toMatch(/^wiki:/);
        }
    });

    it('refuses every wiki subset to a Client holding every wiki permission; no reader runs', async () => {
        h.user = { ...CLIENT };
        for (const [subset, params] of SUBSETS) {
            const res = await read({ target: 'state', subset, ...params });
            expect(res.statusCode, subset).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    it('a member reads each of them', async () => {
        h.user = { ...MEMBER };
        for (const [subset, params] of SUBSETS) {
            const res = await read({ target: 'state', subset, ...params });
            expect(res.statusCode, subset).toBe(200);
        }
        expect(h.ran).toEqual(['getWikiPages', 'getWikiPageDetail', 'readWikiLinkTargets', 'readWikiDeletePreview', 'readWikiClassifyPreview', 'readWikiWanted', 'readWikiBacklinks', 'readWikiHome', 'searchWikiPages', 'readWikiDrafts', 'readWikiReadingCheck']);
    });
});

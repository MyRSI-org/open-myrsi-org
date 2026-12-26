// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The admin console's five subsets, through the REAL read router (api/query.ts):
// console_home · console_page_meta · structure (+ ?reads=) · admin_analytics · admin_data.
//   - a Client is refused every one BY THE SYSTEM CLIENT ROLE ID, whatever its role holds (SUBSET_DENIED_TO_CLIENTS);
//   - each is gated on the page registry (lib/adminConsole/pages.ts: any of a page's own permissions, the module
//     where the page has one) — the same gates the console's actions sit on; analytics on admin:access;
//   - every query-string value is shape-checked before any read: 400, never a silent empty; a foreign object is one 404;
//   - none is feature-gated (no module owns the console), and the read-perm parity holds.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as unknown as { id: number; permissions: string[]; role: string; roleId?: number; organizationId: string; auth_user_id: string } | null,
    calls: [] as Array<[string, unknown[]]>,
    government: false,
    peopleOps: true,
    modules: { modules: [] } as unknown,
    pageMeta: null as unknown,
    reads: null as unknown,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const structure = await import('../lib/db/structure');
    const analytics = await import('../lib/db/consoleAnalytics');
    const spy = (name: string, result: () => unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result(); };
    return {
        // The harness's stand-in for the system Client ROLE ID check.
        isClientCaller: async (_o: string, u: { role?: string } | null) => u?.role === 'Client',
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => h.government,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        // the console's module answers, as the real reader gives them (Government from its own switch)
        consoleModuleOn: async () => (k: string) => (k === 'government' ? h.government : k === 'hr' ? h.peopleOps : true),
        parseReadsParam: structure.parseReadsParam,
        READS_PERMISSION: structure.READS_PERMISSION,
        isAnalyticsRange: analytics.isAnalyticsRange,
        getConsoleHome: spy('getConsoleHome', () => ({ pages: ['home'], needsHuman: { items: [], unavailable: [] }, areas: {} })),
        getConsolePageMeta: spy('getConsolePageMeta', () => h.pageMeta),
        getStructure: spy('getStructure', () => ({ units: { state: 'unavailable' } })),
        getStructureReads: spy('getStructureReads', () => h.reads),
        viewerRowScope: spy('viewerRowScope', () => ({ kind: 'all' })),
        getAdminAnalytics: spy('getAdminAnalytics', () => ({ range: '30d' })),
        getAdminData: spy('getAdminData', () => ({ lastExportedAt: { state: 'ok', data: null } })),
        getConsoleModules: spy('getConsoleModules', () => h.modules),
    };
});

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE } = await import('../api/query');

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const CONSOLE_SUBSETS = ['console_home', 'console_page_meta', 'structure', 'admin_analytics', 'admin_data', 'console_modules'] as const;
const EVERYTHING = ['admin:access', 'admin:config:roles', 'admin:config:units', 'admin:config:ranks', 'hr:manage:positions', 'admin:data:purge',
    'admin:config:features', 'admin:config:notices', 'admin:config:discord', 'gov:admin'];

const person = (role: string, permissions: string[]) => ({ id: 6, roleId: 2, auth_user_id: 'member-auth', organizationId: ORG, role, permissions, tokensValidFrom: null });

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(subset: string, extra: Record<string, unknown> = {}) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset, ...extra }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: Record<string, unknown> & { message?: string } };
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = person('Member', []);
    h.calls = [];
    h.government = false;
    h.peopleOps = true;
    h.modules = { modules: [] };
    h.pageMeta = { page: 'people.sets', permission: 'admin:config:roles', label: 'Manage Roles', others: { state: 'ok', data: 2 } };
    h.reads = { kind: 'unit', id: 3, readers: [] };
});

describe('the gate map', () => {
    it('all five are Client-refused, none is feature-gated, and analytics sits on admin:access', () => {
        for (const s of CONSOLE_SUBSETS) {
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBeUndefined();
        }
        expect(SUBSET_REQUIRED_PERMISSION.admin_analytics).toBe('admin:access');
        // the other four are handler-gated on the page registry, which one string cannot say
        for (const s of ['console_home', 'console_page_meta', 'structure', 'admin_data', 'console_modules']) expect(SUBSET_REQUIRED_PERMISSION[s], s).toBeUndefined();
    });
});

// The Modules page's figures, on the Modules page's own gate.
describe('console_modules — the Modules page opens it', () => {
    it('403 without admin:config:features (admin:access is not enough); nothing is read', async () => {
        h.user = person('Member', ['admin:access', 'admin:config:roles']);
        expect((await read('console_modules')).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('admin:config:features reads it, for this org', async () => {
        h.user = person('Member', ['admin:config:features']);
        const res = await read('console_modules');
        expect(res.statusCode).toBe(200);
        // The viewer goes with it: the Wiki's figure is the pages they may read.
        expect(h.calls).toEqual([['getConsoleModules', [ORG, expect.any(Number), expect.objectContaining({ id: 6, permissions: ['admin:config:features'] })]]]);
    });

    // Modules also opens for gov:admin, and to a viewer without admin:config:features it answers Government's row
    // alone: no other module's figures, no duty block.
    it("gov:admin without admin:config:features reads Government's row and nothing else", async () => {
        const row = (key: string) => ({ key, on: true, viewPermission: null, holders: { state: 'ok', data: 3 } });
        h.modules = { modules: [row('operations'), row('government'), row('finances')], duty: { permission: 'user:toggle_duty', holders: { state: 'ok', data: 4 } } };
        h.user = person('Member', ['gov:admin']);
        const res = await read('console_modules');
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ modules: [row('government')] });
        // Sweep: and only Government's row is read (lib/db/console.ts getConsoleModules `only`), never the rest to be dropped.
        expect(h.calls.at(-1)).toEqual(['getConsoleModules', [ORG, expect.any(Number), expect.objectContaining({ permissions: ['gov:admin'] }), { only: 'government' }]]);
        h.user = person('Member', ['gov:admin', 'admin:config:features']);
        expect((await read('console_modules')).body).toEqual(h.modules);
    });
});

describe('a Client is refused every console subset, whatever its role holds', () => {
    it.each(CONSOLE_SUBSETS)('%s: 403 before any read', async (subset) => {
        h.user = person('Client', EVERYTHING);
        h.government = true;
        const res = await read(subset, subset === 'console_page_meta' ? { page: 'people.sets' } : {});
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

describe('console_home — any console page opens it', () => {
    it('403 for a viewer who can open no page; nothing is read', async () => {
        h.user = person('Member', ['user:manage:self', 'request:create']);
        expect((await read('console_home')).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('200 for a member holding one page permission; the home is read for that viewer', async () => {
        h.user = person('Member', ['admin:config:metadata']);
        const res = await read('console_home');
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['getConsoleHome', [ORG, { id: 6, roleId: 2, permissions: ['admin:config:metadata'] }]]]);
    });

    it('403 for a notices holder with no console page; nothing is read', async () => {
        h.user = person('Member', ['admin:config:notices']);
        expect((await read('console_home')).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('a module page opens the console only while its module is on', async () => {
        h.user = person('Member', ['hr:admin']);
        h.peopleOps = false;
        expect((await read('console_home')).statusCode).toBe(403);
        h.peopleOps = true;
        expect((await read('console_home')).statusCode).toBe(200);
    });

    // Modules also opens for gov:admin, with Government off too (so it can be turned back on).
    it('gov:admin opens the console by Modules while Government is off', async () => {
        h.user = person('Member', ['gov:admin']);
        expect((await read('console_home')).statusCode).toBe(200);
    });
});

describe('console_page_meta', () => {
    it('400 for a page that is not one; nothing is read', async () => {
        h.user = person('Member', EVERYTHING);
        // A retired page is not a page here either (its address redirects in the app; the footnote has nothing to say).
        for (const page of [undefined, '', 'people', 'People.Sets', '__proto__', 'constructor', 'public.identity', 'broadcast.links', 'broadcast.announcements']) {
            const res = await read('console_page_meta', page === undefined ? {} : { page });
            expect(res.statusCode, String(page)).toBe(400);
        }
        expect(h.calls).toEqual([]);
    });

    it('403 when the reader says the viewer cannot open it; 200 with the footnote otherwise', async () => {
        h.user = person('Member', ['admin:config:tools']);
        h.pageMeta = null;
        expect((await read('console_page_meta', { page: 'people.sets' })).statusCode).toBe(403);
        h.pageMeta = { page: 'connections.links', permission: 'admin:config:tools', label: 'Manage resource links', others: { state: 'ok', data: 0 } };
        const res = await read('console_page_meta', { page: 'connections.links' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual(h.pageMeta);
    });
});

describe('structure', () => {
    it('the org chart opens for anyone who can open a Structure page, and no one else', async () => {
        h.user = person('Member', ['admin:config:ai']);
        expect((await read('structure')).statusCode).toBe(403);
        h.user = person('Member', ['admin:config:ranks']);
        expect((await read('structure')).statusCode).toBe(200);
        expect(h.calls).toEqual([['getStructure', [ORG, { permissions: ['admin:config:ranks'] }]]]);
    });

    it('?reads= is shape-checked first (400), then gated on the page that object is edited on (403), and a foreign id is one 404', async () => {
        h.user = person('Member', ['admin:config:ranks']);
        for (const reads of ['', 'unit:0', 'units:3', 'unit:3;drop', 'unit:-3', 'rank:1e3']) {
            expect((await read('structure', { reads })).statusCode, reads).toBe(400);
        }
        expect((await read('structure', { reads: 'unit:3' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = person('Member', ['admin:config:units']);
        h.reads = null;
        expect((await read('structure', { reads: 'unit:3' })).statusCode).toBe(404);
        h.reads = { kind: 'unit', id: 3, readers: [] };
        const res = await read('structure', { reads: 'unit:3' });
        expect(res.statusCode).toBe(200);
        expect(h.calls.map(([n, a]) => [n, a])).toEqual([['getStructureReads', [ORG, 'unit', 3]], ['getStructureReads', [ORG, 'unit', 3]]]);
    });
});

describe('admin_analytics — admin:access, a range from three', () => {
    it('403 without admin:access', async () => {
        h.user = person('Member', ['admin:config:roles']);
        expect((await read('admin_analytics')).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('400 for a range that is not one; 30 days when none is sent; the request board\'s own scope for this viewer', async () => {
        h.user = person('Member', ['admin:access']);
        for (const range of ['1y', '30', '', '7D']) expect((await read('admin_analytics', { range })).statusCode, range).toBe(400);
        expect(h.calls).toEqual([]);
        expect((await read('admin_analytics')).statusCode).toBe(200);
        expect((await read('admin_analytics', { range: '6m' })).statusCode).toBe(200);
        const analytics = h.calls.filter(([n]) => n === 'getAdminAnalytics').map(([, a]) => [a[0], a[2], a[3]]);
        expect(analytics).toEqual([[ORG, '30d', { kind: 'all' }], [ORG, '6m', { kind: 'all' }]]);
    });
});

describe('admin_data — Data & maintenance', () => {
    it('opens for the purge permission, the database check\'s or admin:access; not for another console permission', async () => {
        h.user = person('Member', ['admin:config:notices']);
        expect((await read('admin_data')).statusCode).toBe(403);
        for (const p of ['admin:data:purge', 'admin:config:roles', 'admin:access']) {
            h.user = person('Member', [p]);
            expect((await read('admin_data')).statusCode, p).toBe(200);
        }
        expect(h.calls.map(([n]) => n)).toEqual(['getAdminData', 'getAdminData', 'getAdminData']);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 *   - dispatcher (api/services.ts): an OFF module 403s its whole namespace before any handler
 *     runs; an ON (or merely ABSENT — default-ON) module lets the action through;
 *   - query (api/query.ts): an OFF module 403s its named subsets, and its slices are dropped
 *     from the boot bundle / `main` (FEATURE_BUNDLE_SLICES) even for a member who holds the
 *     *:view permission;
 *   - `request:*`, `dispatch` and the request subsets never consult the switch — a
 *     Client's only entitled flow does not go dark with Operations.
 *
 * `isModuleOn` itself is unit-tested against a real row in tests/modules.test.ts; here it is
 * a controllable stub so the assertions are about the GATES, not the read.
 */

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    /** key → on?  Absent = the registry default (true here, the six are default-ON). */
    modules: {} as Record<string, boolean>,
    asked: [] as string[],
    ran: [] as string[],
    calls: { getState: 0, getOperationsState: 0, getHRState: 0, getIntelState: 0, getRequestsState: 0 },
    /** The bundle's operations list did not arrive (a failed read): its window must not ride alone. */
    opsListFailed: false,
    /** The settings blob carries hrConfig and no other module's key. */
    settingsHrOnly: false,
    /** The bundle carries the staff keys a Client never holds (the books switch, the vocabulary, the Discord map, the taxonomy). */
    staffKeys: false,
    /** The settings blob carries financesConfig and nothing else a Client is denied. */
    settingsFinanceOnly: false,
    /** The bundle carries the Wiki's page tree. */
    wikiTree: false,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
// Chainable, awaitable Supabase stub so handleInitialState's admin-count probe resolves
// (count > 0 → the org is set up, so the real authed bundle path runs).
function sbBuilder() {
    const b: any = { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } };
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) {
        b[m] = () => b;
    }
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    isClientCallerFailClosed: async (_o: any, u: any) => u?.role === 'Client',
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    getSystemRoles: async () => ({ admin: { id: 4 } }),
    getActiveTenantNotices: async () => [],
    getBanNotice: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    // hasFeature is deliberately ABSENT from this mock: the gates must not fall back to it
    // (it reads `{}` as OFF, which is the outage this registry exists to avoid).
    isGovernmentEnabled: async () => false,
    isModuleOn: async (_oid: string, key: string) => { h.asked.push(key); return h.modules[key] !== false; },
    getOrgFeatures: async () => ({}),
    // Read-path fetchers the subsets under test reach.
    getOperationsState: async () => { h.calls.getOperationsState++; return { operations: [{ id: 'op1' }], operationTemplates: [] }; },
    getHRState: async () => { h.calls.getHRState++; return { hr: { applications: [] } }; },
    getRequestsState: async () => { h.calls.getRequestsState++; return { requests: [], counts: {}, _meta: {} }; },
    getAllSettings: async () => (h.settingsFinanceOnly ? { brandingConfig: { name: 'Org' }, financesConfig: { books: true } } : h.settingsHrOnly ? { brandingConfig: { name: 'Org' }, hrConfig: { probationDays: 30 } }
        : { brandingConfig: { name: 'Org' }, hrConfig: { probationDays: 30 }, wikiHomeConfig: { welcomeContent: null }, operationsConfig: { debriefLockDays: 7 } }),
    getMainState: async () => ({ users: [{ id: 6, name: 'Member Six' }], onDutyCount: 0, dutyMode: 'availability' }),
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
    getState: async () => {
        h.calls.getState++;
        const bundle: Record<string, unknown> = {
            users: [{ id: 6, name: 'Member Six' }],
            brandingConfig: { name: 'Org' },
            requests: [], requestCounts: {}, requestsMeta: {},
            operations: [{ id: 'op1' }], operationsUnread: true, operationsWindow: { openBefore: 'all', closedFrom: 'all' }, operationTemplates: [], operationTemplatesMeta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null }, operationsConfig: { debriefLockDays: 7 },
            hr: { applications: [] }, hrConfig: { probationDays: 30 },
            wikiHomeConfig: { welcomeContent: null },
        };
        if (h.opsListFailed) delete bundle.operations;
        if (h.wikiTree) Object.assign(bundle, { wikiPages: [{ id: 'w1' }], wikiPagesMeta: { returned: 1 } });
        if (h.staffKeys) {
            Object.assign(bundle, {
                financesConfig: { books: true }, roles: [{ id: 4 }], rankMappings: {}, roleMappings: {}, syncedDiscordRoles: [],
                ranks: [], units: [], locations: [], specializationTags: [], certifications: [], commendations: [], radioChannels: [],
                securityClearances: [], limitingMarkers: [],
            });
        }
        return bundle;
    },
}));
// Spies over the real action maps, keyed exactly, so the dispatcher's registry resolves and
// the gate is proven by the handler NOT running — not merely by a 403.
const spyMap = (mod: Record<string, unknown>, exportName: string) => {
    const spied: Record<string, unknown> = {};
    for (const name of Object.keys(mod[exportName] as Record<string, unknown>)) {
        spied[name] = async () => { h.ran.push(name); return { ok: true }; };
    }
    return { [exportName]: spied };
};
vi.mock('../api/actions/operations', async (importOriginal) => spyMap(await importOriginal(), 'operationActions'));
vi.mock('../api/actions/hr', async (importOriginal) => spyMap(await importOriginal(), 'hrActions'));
vi.mock('../api/actions/wiki', async (importOriginal) => spyMap(await importOriginal(), 'wikiActions'));
vi.mock('../api/actions/alliances', async (importOriginal) => spyMap(await importOriginal(), 'allianceActions'));
vi.mock('../api/actions/fleet', async (importOriginal) => spyMap(await importOriginal(), 'fleetActions'));
vi.mock('../api/actions/intel', async (importOriginal) => spyMap(await importOriginal(), 'intelActions'));
vi.mock('../api/actions/requests', async (importOriginal) => spyMap(await importOriginal(), 'requestActions'));

const services = (await import('../api/services')).default;
const { fullPermissionMap, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const query = (await import('../api/query')).default;
const { FEATURE_BUNDLE_SLICES, SUBSET_REQUIRED_PERMISSION, OPERATION_BUNDLE_KEYS, HR_BUNDLE_KEYS, CLIENT_DENIED_BUNDLE_KEYS } = await import('../api/query');
const { NEW_FEATURE_KEYS } = await import('../lib/modules');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
// Every permission any action or subset asks for — so a 403 below is the MODULE gate, never
// the permission gate (the tests assert the module message, not just the status).
const ALL_PERMS = Array.from(new Set([...Object.values(fullPermissionMap), ...Object.values(SUBSET_REQUIRED_PERMISSION)]));
const MEMBER = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ALL_PERMS, tokensValidFrom: null };
const CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: ['request:create', 'request:cancel'], tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload: {} }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

const NAMESPACE_OF: Record<string, string> = { operations: 'operation:', hr: 'hr:', wiki: 'wiki:', alliances: 'alliance:', fleet: 'fleet:', intel: 'intel:' };
const actionsOf = (prefix: string) => Object.keys(fullPermissionMap).filter(a => a.startsWith(prefix));

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...MEMBER };
    h.modules = {};
    h.asked = [];
    h.ran = [];
    h.calls = { getState: 0, getOperationsState: 0, getHRState: 0, getIntelState: 0, getRequestsState: 0 };
    h.opsListFailed = false;
    h.settingsHrOnly = false;
    h.staffKeys = false;
    h.settingsFinanceOnly = false;
    h.wikiTree = false;
    // The OFF sweeps dispatch every action of a namespace (70 for operation:) as ONE user —
    // more than the per-user 150/min cap across the suite, so the limiter is reset per case.
    perUserActionLimiter._reset();
});

describe('dispatcher — the six namespaces are module-gated through isModuleOn', () => {
    it.each([...NEW_FEATURE_KEYS])('%s OFF → every action in its namespace 403s with the module\'s name, and none run', async (key) => {
        h.modules[key] = false;
        const actions = actionsOf(NAMESPACE_OF[key]);
        expect(actions.length, `${key} has actions to gate`).toBeGreaterThan(3);
        for (const action of actions) {
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe(`${OPTIONAL_FEATURE_NAMESPACES[NAMESPACE_OF[key]].label} is not enabled for this organization.`);
        }
        expect(h.ran).toEqual([]);
        expect(new Set(h.asked)).toEqual(new Set([key]));
    });

    it.each([...NEW_FEATURE_KEYS])('%s ABSENT (the registry default) → a permitted member\'s action runs', async (key) => {
        const action = actionsOf(NAMESPACE_OF[key])[0];
        const res = await dispatch(action);
        expect(res.statusCode, action).toBe(200);
        expect(h.ran).toEqual([action]);
        expect(h.asked).toContain(key);
    });

    it('the gate asks about exactly ONE module per action (prefixes are mutually exclusive)', async () => {
        await dispatch(actionsOf('hr:')[0]);
        expect(h.asked).toEqual(['hr']);
    });

    it('request:* never consults a module switch — Operations OFF leaves the client request loop alive', async () => {
        h.modules.operations = false;
        h.user = { ...CLIENT };
        const res = await dispatch('request:create');
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual(['request:create']);
        expect(h.asked).toEqual([]);
    });
});

describe('query — named subsets 403 when the module is OFF, read when it is ON or absent', () => {
    const SUBSETS: Record<string, string[]> = {
        operations: ['operations', 'operation_detail'],
        hr: ['hr', 'hr_job_detail', 'hr_transfer_detail'],
        wiki: ['wiki'],
        // The v15 `alliances` and `alliance_detail` are retired (answered in words first); the board and the inbox.
        alliances: ['link_partners', 'link_partner_shares'],
        fleet: ['fleet', 'user_ship_detail'],
        // The Intelligence reads (the v15 `intel` / `bulletin_detail` are retired, answered in words first).
        intel: ['intel_index', 'intel_subject', 'intel_advisories', 'intel_bulletins', 'intel_queue', 'intel_sources'],
    };

    it.each([...NEW_FEATURE_KEYS])('%s OFF → its subsets 403 as "module is not enabled" for a member WITH the view perm', async (key) => {
        h.modules[key] = false;
        for (const subset of SUBSETS[key]) {
            const res = await read({ target: 'state', subset });
            expect(res.statusCode, subset).toBe(403);
            expect(res.body.message, subset).toBe('This module is not enabled for this organization.');
        }
        expect(h.calls.getOperationsState + h.calls.getHRState).toBe(0);
    });

    it('operations ABSENT → the operations subset is served (default-ON)', async () => {
        const res = await read({ target: 'state', subset: 'operations' });
        expect(res.statusCode).toBe(200);
        expect(res.body.operations).toEqual([{ id: 'op1' }]);
        expect(h.asked).toContain('operations');
    });

    it('The requests subset never consults a module switch', async () => {
        h.modules.operations = false;
        const res = await read({ target: 'state', subset: 'requests' });
        expect(res.statusCode).toBe(200);
        expect(h.calls.getRequestsState).toBe(1);
        expect(h.asked).toEqual([]);
    });
});

describe('query — the boot bundle and `main` drop the slices of an OFF module (FEATURE_BUNDLE_SLICES)', () => {
    it('initial-state for a fully-permitted member carries every module slice when nothing is off', async () => {
        const res = await read({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        for (const k of FEATURE_BUNDLE_SLICES.flatMap(s => s.keys)) expect(res.body, k).toHaveProperty(k);
    });

    it.each(FEATURE_BUNDLE_SLICES.map(s => [s.feature, s.keys] as const))('%s OFF → %j gone from initial-state; every other slice stays', async (feature, keys) => {
        h.modules[feature] = false;
        const res = await read({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        for (const k of keys) expect(res.body, k).not.toHaveProperty(k);
        for (const other of FEATURE_BUNDLE_SLICES.filter(s => s.feature !== feature).flatMap(s => s.keys)) {
            expect(res.body, other).toHaveProperty(other);
        }
        // The always-on core is untouched.
        expect(res.body.requests).toEqual([]);
        expect(res.body.brandingConfig).toEqual({ name: 'Org' });
    });

    it('hr OFF → `main` loses hrConfig (a settings key that rides the main bundle) but keeps the roster and branding', async () => {
        h.modules.hr = false;
        const res = await read({ target: 'state', subset: 'main' });
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('hrConfig');
        expect(res.body.brandingConfig).toEqual({ name: 'Org' });
        expect(Array.isArray(res.body.users)).toBe(true);
    });

    it('the strip only asks about modules whose keys are present — a warrants read asks nothing', async () => {
        h.modules.operations = false;
        h.modules.hr = false;
        const res = await read({ target: 'state', subset: 'requests' });
        expect(res.statusCode).toBe(200);
        expect(h.asked).toEqual([]);
    });
});

// The operations list's window (how far it reaches, the calendar's Your month) leaves with the list, from a Client whatever their
// role holds, and from anyone whose list did not arrive.
describe('query: the operations window never rides without its list', () => {
    const OPERATIONS_KEYS = ['operations', 'operationsUnread', 'operationsWindow', 'operationTemplates', 'operationTemplatesMeta', 'operationsConfig'];

    it('a Client whose role drifted to operations:view gets none of the operations keys, the window included', async () => {
        h.user = { ...CLIENT, permissions: ['request:create', 'operations:view'] };
        const res = await read({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        for (const k of OPERATIONS_KEYS) expect(res.body, k).not.toHaveProperty(k);
        expect(res.body.requests).toEqual([]);
        expect([...OPERATION_BUNDLE_KEYS].sort()).toEqual([...OPERATIONS_KEYS].sort());
    });

    it('a member holding operations:view keeps the list and its window', async () => {
        const res = await read({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        expect(res.body.operations).toEqual([{ id: 'op1' }]);
        expect(res.body.operationsWindow).toEqual({ openBefore: 'all', closedFrom: 'all' });
        // The templates' window's meta rides with the templates.
        expect(res.body.operationTemplatesMeta).toEqual({ cap: 100, returned: 0, saturated: false, oldestIncludedAt: null });
    });

    it('a member whose operations list did not arrive loses the window with it; the other operations keys stay', async () => {
        h.opsListFailed = true;
        const res = await read({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('operations');
        expect(res.body).not.toHaveProperty('operationsWindow');
        expect(res.body.operationTemplates).toEqual([]);
        expect(res.body.operationsConfig).toMatchObject({ debriefLockDays: 7 });
    });
});

// The hr reads are denied to a Client by the ROLE ID on their subset, and the bundle is the second door to the same rows. Every
// route into it (the boot, the state with no subset, main, settings), for a Client whose role drifted into what it gates on.
describe('query: the bundle gives a Client nothing a denied module owns, whatever its role holds', () => {
    const ROUTES: Array<[string, Record<string, string>, readonly string[]]> = [
        ['initial-state', { target: 'initial-state' }, ['hr', 'hrConfig']],
        ['state with no subset', { target: 'state' }, ['hr', 'hrConfig']],
        ['main', { target: 'state', subset: 'main' }, ['hrConfig']],
        ['settings', { target: 'state', subset: 'settings' }, ['hrConfig']],
    ];

    it.each(ROUTES)('%s: a Client holding hr:view gets neither hr nor hrConfig; a member holding it keeps them', async (_name, q, kept) => {
        h.user = { ...CLIENT, permissions: ['request:create', 'hr:view', 'admin:access'] };
        const client = await read(q);
        expect(client.statusCode).toBe(200);
        for (const k of ['hr', 'hrConfig']) expect(client.body, k).not.toHaveProperty(k);
        expect(client.body.brandingConfig).toEqual({ name: 'Org' });

        h.user = { ...MEMBER, permissions: ['hr:view', 'admin:access'] };
        const member = await read(q);
        expect(member.statusCode).toBe(200);
        for (const k of kept) expect(member.body, k).toHaveProperty(k);
    });

    it('hrConfig alone on an answer is enough to ask who the caller is', async () => {
        h.settingsHrOnly = true;
        h.user = { ...CLIENT, permissions: ['hr:view', 'admin:access'] };
        const client = await read({ target: 'state', subset: 'settings' });
        expect(client.statusCode).toBe(200);
        expect(client.body).not.toHaveProperty('hrConfig');
        h.user = { ...MEMBER, permissions: ['hr:view', 'admin:access'] };
        expect((await read({ target: 'state', subset: 'settings' })).body).toHaveProperty('hrConfig');
    });

    it('every module slice there is (FEATURE_BUNDLE_SLICES), for a Client holding every permission: none on any route', async () => {
        expect(HR_BUNDLE_KEYS).toEqual(FEATURE_BUNDLE_SLICES.find(s => s.feature === 'hr')?.keys);
        h.user = { ...CLIENT, permissions: ALL_PERMS };
        for (const [name, q] of ROUTES) {
            const res = await read(q);
            expect(res.statusCode, name).toBe(200);
            for (const k of FEATURE_BUNDLE_SLICES.flatMap(s => s.keys)) expect(res.body, `${name}: ${k}`).not.toHaveProperty(k);
        }
    });
});

// The staff keys of the bundle leave a Client by the ROLE ID, as the roster does: a Client role that drifted onto the
// permission a key is gated on (the seeder, repair, direct SQL) still never reads it at boot.
describe('query: a Client never reads the staff keys of the bundle, whatever their role holds', () => {
    const STAFF = ['financesConfig', 'roles', 'rankMappings', 'roleMappings', 'syncedDiscordRoles',
        'ranks', 'units', 'locations', 'specializationTags', 'certifications', 'commendations', 'radioChannels', 'securityClearances', 'limitingMarkers'];
    const DRIFTED = ['request:create', 'finance:manage', 'admin:config:discord', 'admin:broadcast:eam', 'admin:access', 'user:view:roster'];

    it('a Client holding finance:manage, admin:config:discord and admin:broadcast:eam gets none of them; a member holding the same keeps them', async () => {
        for (const k of STAFF) expect(CLIENT_DENIED_BUNDLE_KEYS, k).toContain(k);
        h.staffKeys = true;
        h.user = { ...CLIENT, permissions: DRIFTED };
        const client = await read({ target: 'initial-state' });
        expect(client.statusCode).toBe(200);
        for (const k of STAFF) expect(client.body, k).not.toHaveProperty(k);
        expect(client.body.brandingConfig).toEqual({ name: 'Org' });

        h.user = { ...MEMBER, permissions: DRIFTED };
        const member = await read({ target: 'initial-state' });
        expect(member.statusCode).toBe(200);
        for (const k of STAFF) expect(member.body, k).toHaveProperty(k);
    });

    it('the Wiki page tree leaves a Client holding wiki:view; a member holding it keeps the tree', async () => {
        h.wikiTree = true;
        h.user = { ...CLIENT, permissions: ['request:create', 'wiki:view'] };
        const client = await read({ target: 'initial-state' });
        expect(client.statusCode).toBe(200);
        expect(client.body).not.toHaveProperty('wikiPages');
        expect(client.body).not.toHaveProperty('wikiPagesMeta');

        h.user = { ...MEMBER, permissions: ['request:create', 'wiki:view'] };
        const member = await read({ target: 'initial-state' });
        expect(member.statusCode).toBe(200);
        expect(member.body.wikiPages).toEqual([{ id: 'w1' }]);
        expect(member.body.wikiPagesMeta).toEqual({ returned: 1 });
    });

    it('financesConfig alone on an answer is enough to ask who the caller is', async () => {
        h.settingsFinanceOnly = true;
        h.user = { ...CLIENT, permissions: DRIFTED };
        expect((await read({ target: 'state', subset: 'settings' })).body).not.toHaveProperty('financesConfig');
        h.user = { ...MEMBER, permissions: DRIFTED };
        expect((await read({ target: 'state', subset: 'settings' })).body).toHaveProperty('financesConfig');
    });
});

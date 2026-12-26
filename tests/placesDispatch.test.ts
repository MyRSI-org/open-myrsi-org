import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The places gates, end to end through the real dispatcher and read router.
// =============================================================================
//   - org:places:{create,update,archive,restore} → org:places:manage, which the qm:manage /
//     warehouse:manage ladder satisfies (every role that managed places still does) and
//     qm:view does not;
//   - NOT behind a module switch: both stores OFF, the places actions still run;
//   - a Client is refused the whole `org:places:` namespace and the `places` subset, however
//     their role is granted (keyed on the system Client role, above the permission gate);
//   - the archiving actor is the dispatcher-forced user, never a payload value;
//   - the legacy qm:* / warehouse:* location actions are thin aliases: their delete ARCHIVES,
//     and they stay behind their own module switch;
//   - the `places` subset is gated on org:places:view (ladder-aware), ungated by any module,
//     and `?archived=1` (archived places) and `?usage=1` (what sits at each place) are honoured
//     only for a caller who could archive or restore one.
// The data layer behind the handlers is tests/placesServer + tests/placesArchive.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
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
    isModuleOn: async (_oid: string, key: string) => h.modules[key] !== false,
    getOrgFeatures: async () => ({}),
    // The places data layer, as spies: these tests are about the GATES and the wiring.
    createPlace: spy('createPlace', { id: 1 }),
    updatePlace: spy('updatePlace', { id: 1 }),
    archivePlace: spy('archivePlace', { id: 1, archivedAt: 'now' }),
    restorePlace: spy('restorePlace', { id: 1 }),
    listQmLocations: spy('listQmLocations', []),
    listPlaces: spy('listPlaces', [{ id: 1 }]),
    countArchivedPlaces: spy('countArchivedPlaces', 2),
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { STAFF_EVENTS, isStaffEvent } = await import('../lib/db/common');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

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
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args);

const PLACE_ACTIONS = ['org:places:create', 'org:places:update', 'org:places:archive', 'org:places:restore'];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.audits = [];
    h.calls = [];
    perUserActionLimiter._reset();
});

// ---------------------------------------------------------------------------
describe('the map', () => {
    it('every places write sits on org:places:manage, and none is named after a permission', () => {
        for (const a of PLACE_ACTIONS) expect(fullPermissionMap[a], a).toBe('org:places:manage');
        expect(fullPermissionMap['org:places:view']).toBeUndefined();
        expect(fullPermissionMap['org:places:manage']).toBeUndefined();
    });

    it('org: is not an optional-module namespace (places outlive both store switches)', () => {
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES).some(p => 'org:places:create'.startsWith(p))).toBe(false);
    });

    it('the three hull-booking actions sit on fleet:manage_own (the handler narrows)', () => {
        for (const a of ['fleet:book', 'fleet:cancel_booking', 'fleet:release_booking']) expect(fullPermissionMap[a], a).toBe('fleet:manage_own');
    });

    it('places_update is a STAFF event', () => {
        expect(STAFF_EVENTS.has('places_update')).toBe(true);
        expect(isStaffEvent('places_update')).toBe(true);
    });
});

// ---------------------------------------------------------------------------
describe('dispatcher — the ladder decides, the module switches do not', () => {
    it.each(['qm:manage', 'warehouse:manage', 'org:places:manage'])('%s alone reaches every places write', async (perm) => {
        h.user = member([perm]);
        for (const a of PLACE_ACTIONS) {
            const res = await dispatch(a, { placeId: 3, name: 'X' });
            expect(res.statusCode, `${a} with ${perm}`).toBe(200);
        }
        expect(h.calls.map(([n]) => n)).toEqual(['createPlace', 'updatePlace', 'archivePlace', 'restorePlace']);
    });

    it.each([['qm:view'], ['warehouse:view'], ['org:places:view'], ['qm:admin', 'warehouse:admin'], []])('%j is refused every places write, and nothing runs', async (...perms) => {
        h.user = member(perms as string[]);
        for (const a of PLACE_ACTIONS) {
            const res = await dispatch(a, { placeId: 3 });
            expect(res.statusCode, a).toBe(403);
            expect(res.body.message).toBe('Insufficient permissions');
        }
        expect(h.calls).toEqual([]);
    });

    it('with the Quartermaster AND the Warehouse switched off, the places actions still run', async () => {
        h.modules = { quartermaster: false, warehouse: false };
        h.user = member(['qm:manage']);
        const res = await dispatch('org:places:archive', { placeId: 3 });
        expect(res.statusCode).toBe(200);
        expect(called('archivePlace')).toHaveLength(1);
    });

    it('the archiving actor is the authenticated user, whatever the payload says', async () => {
        h.user = member(['warehouse:manage']);
        await dispatch('org:places:archive', { placeId: 3, userId: 999 });
        expect(called('archivePlace')[0]).toEqual([ORG, 3, 6]);
    });

    it('the org is the resolved tenant, never a payload value', async () => {
        h.user = member(['qm:manage']);
        await dispatch('org:places:create', { name: 'Hangar', organizationId: 'someone-else' });
        expect(called('createPlace')[0][0]).toBe(ORG);
    });
});

describe('dispatcher — a Client is refused the namespace, however granted', () => {
    it('org:places: is a client-denied namespace', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('org:places:');
    });

    it('a Client holding every place permission is refused every places write, with an audit, and nothing runs', async () => {
        h.user = client(['org:places:manage', 'org:places:view', 'qm:manage', 'warehouse:manage']);
        for (const a of PLACE_ACTIONS) {
            const res = await dispatch(a, { placeId: 3 });
            expect(res.statusCode, a).toBe(403);
            expect(res.body.message).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toHaveLength(4);
    });

    it('the Client denial does not spill onto the rest of org: (org:claim is a Client flow)', async () => {
        expect(CLIENT_DENIED_NAMESPACES.some(p => 'org:claim'.startsWith(p))).toBe(false);
    });
});

// ---------------------------------------------------------------------------
describe('the legacy location actions are aliases — and their delete archives', () => {
    it.each(['qm:delete_location'])('%s archives the place (never a delete), as the calling user', async (action) => {
        h.user = member(['qm:manage', 'warehouse:manage']);
        const res = await dispatch(action, { locationId: 7 });
        expect(res.statusCode).toBe(200);
        expect(called('archivePlace')).toEqual([[ORG, 7, 6]]);
        expect(h.calls.map(([n]) => n)).toEqual(['archivePlace']);
    });

    // The four warehouse:*_location aliases are DELETED — an unknown action now.
    it.each(['warehouse:list_locations', 'warehouse:create_location', 'warehouse:update_location', 'warehouse:delete_location'])(
        '%s is gone: not in the map, no handler, nothing written', async (action) => {
            h.user = member(['warehouse:manage', 'warehouse:view']);
            expect(fullPermissionMap[action]).toBeUndefined();
            const res = await dispatch(action, { locationId: 7, name: 'Bay' });
            expect(res.statusCode).not.toBe(200);
            expect(h.calls).toEqual([]);
        });

    it.each([
        ['qm:create_location', 'createPlace'],
        ['qm:update_location', 'updatePlace'],
    ])('%s routes to %s with the same validation', async (action, fn) => {
        h.user = member(['qm:manage', 'warehouse:manage']);
        await dispatch(action, { locationId: 7, name: 'Bay', sortOrder: 3 });
        expect(h.calls.map(([n]) => n)).toEqual([fn]);
        const input = called(fn)[0][1] as Record<string, unknown>;
        expect(input).toMatchObject({ name: 'Bay', sortOrder: 3 });
        if (fn === 'updatePlace') expect(input.placeId).toBe(7);
    });

    it('the aliases stay behind their own module switch', async () => {
        h.user = member(['qm:manage', 'warehouse:manage']);
        h.modules = { quartermaster: false, warehouse: false };
        expect((await dispatch('qm:delete_location', { locationId: 7 })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('the `places` read', () => {
    it('is gated on org:places:view, with no module gate, and denied to Clients', () => {
        expect(SUBSET_REQUIRED_PERMISSION.places).toBe('org:places:view');
        expect(SUBSET_REQUIRED_FEATURE.places).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('places');
    });

    it.each(['qm:view', 'warehouse:view', 'org:places:view'])('%s reads active places and the archived count', async (perm) => {
        h.user = member([perm]);
        const res = await read({ target: 'state', subset: 'places' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ places: [{ id: 1 }], archivedCount: 2 });
        expect(called('listPlaces')).toEqual([[ORG, { includeArchived: false, includeUsage: false }]]);
    });

    it('a member with no store or place permission is refused, and nothing is read', async () => {
        h.user = member(['fleet:view', 'request:create']);
        const res = await read({ target: 'state', subset: 'places' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('both stores switched off: still readable', async () => {
        h.modules = { quartermaster: false, warehouse: false };
        h.user = member(['warehouse:view']);
        expect((await read({ target: 'state', subset: 'places' })).statusCode).toBe(200);
    });

    it('a Client is refused even holding the permission', async () => {
        h.user = client(['org:places:view', 'qm:view']);
        const res = await read({ target: 'state', subset: 'places' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('?archived=1 adds archived places only for a caller who could restore one', async () => {
        h.user = member(['qm:view']);
        await read({ target: 'state', subset: 'places', archived: '1' });
        h.user = member(['qm:manage']);
        await read({ target: 'state', subset: 'places', archived: '1' });
        h.user = member(['org:places:manage']);
        await read({ target: 'state', subset: 'places', archived: 'yes' });
        expect(called('listPlaces').map(args => args[1])).toEqual([
            { includeArchived: false, includeUsage: false },
            { includeArchived: true, includeUsage: false },
            { includeArchived: false, includeUsage: false },
        ]);
    });

    it('?usage=1 asks for usage only for a caller who could archive (the org-wide scan is a manager\'s)', async () => {
        h.user = member(['qm:view']);
        await read({ target: 'state', subset: 'places', usage: '1' });
        h.user = member(['warehouse:view', 'org:places:view']);
        await read({ target: 'state', subset: 'places', usage: '1', archived: '1' });
        h.user = member(['warehouse:manage']);
        await read({ target: 'state', subset: 'places', usage: '1' });
        h.user = member(['org:places:manage']);
        await read({ target: 'state', subset: 'places', usage: '1', archived: '1' });
        h.user = member(['org:places:manage']);
        await read({ target: 'state', subset: 'places', usage: 'yes' });
        expect(called('listPlaces').map(args => args[1])).toEqual([
            { includeArchived: false, includeUsage: false },
            { includeArchived: false, includeUsage: false },
            { includeArchived: false, includeUsage: true },
            { includeArchived: true, includeUsage: true },
            { includeArchived: false, includeUsage: false },
        ]);
    });
});

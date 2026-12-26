import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The fleet gates, end to end through the REAL dispatcher and read router
// =============================================================================
//   - every new action is mapped, on the permission the plan names (member-own on fleet:manage_own, staff on
//     fleet:manage); a caller without it is refused and nothing runs;
//   - `fleet:` is a Client-denied NAMESPACE: a Client holding every fleet permission is refused every fleet action
//     and every fleet read, with an audit (the dispatcher's own isClientCaller — the Client ROLE ID — is stubbed
//     here on the tier word; tests/clientRoleIdGate covers the id rule itself).
//   - the Fleet switch is a real boundary on both paths;
//   - the actor is the authenticated user, never a payload field; the org is the resolved tenant;
//   - the bulk add is retired: unmapped, 403, nothing runs;
//   - fleet_hull: the owner's permission or a fleet viewer's; one 404; the id and cursor shape-checked first.
// The data layer behind the handlers is tests/fleetServer.test.ts.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    hullRecord: { hull: { id: 1 } } as unknown,
    /** The unit filter's reader answer. */
    unitRegister: { kind: 'ok', view: { hulls: { status: 'ok', rows: [] }, unit: { id: 12, name: 'Rescue Wing' } } } as unknown,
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
    CALENDAR_DAYS: 7,
    calendarWindow: (from: unknown) => (from === 'bad' ? null : { startMs: 0, endMs: 7 * 86_400_000 }),
    // The fleet data layer, as spies: these tests are about the GATES and the wiring.
    registerHull: spy('registerHull', { userShipId: 1, warnings: [] }),
    setClaimLevel: spy('setClaimLevel', { claimLevel: 'visible' }),
    updateHull: spy('updateHull', undefined),
    setCondition: spy('setCondition', { condition: 'flyable' }),
    moveBerth: spy('moveBerth', { berthId: null, warnings: [] }),
    setCover: spy('setCover', {}),
    setMarkers: spy('setMarkers', {}),
    retireHull: spy('retireHull', { archived: true, bookingsEnded: 0 }),
    askClaim: spy('askClaim', { reach: 0, sent: 0 }),
    requestBooking: spy('requestBooking', { id: 'b' }),
    answerBooking: spy('answerBooking', { id: 'b' }),
    createBerth: spy('createBerth', { berthId: 1 }),
    updateBerth: spy('updateBerth', { berthId: 1 }),
    deleteBerth: spy('deleteBerth', { berthId: 1, hullsUnplaced: 0 }),
    updateUserShip: spy('updateUserShip', undefined),
    removeUserShip: spy('removeUserShip', undefined),
    retireHulls: spy('retireHulls', { results: [], retired: 0 }),
    assignShipToGroup: spy('assignShipToGroup', undefined),
    createFleetBooking: spy('createFleetBooking', { id: 'b' }),
    cancelFleetBooking: spy('cancelFleetBooking', { id: 'b' }),
    readHangar: spy('readHangar', { hulls: { status: 'ok', rows: [] } }),
    readRegister: spy('readRegister', { hulls: { status: 'ok', rows: [] } }),
    readUnitRegister: async (...args: unknown[]) => { h.calls.push(['readUnitRegister', args]); return h.unitRegister; },
    readHullRecord: async (...args: unknown[]) => { h.calls.push(['readHullRecord', args]); return h.hullRecord; },
    readGroups: spy('readGroups', { groups: { status: 'ok', rows: [] } }),
    readBerths: spy('readBerths', { berths: { status: 'ok', rows: [] } }),
    readCatalog: spy('readCatalog', { status: 'ok', rows: [] }),
    readReadiness: spy('readReadiness', { rows: { status: 'ok', rows: [] } }),
    readCalendar: spy('readCalendar', { hulls: { status: 'ok', rows: [] } }),
    readMaintenance: spy('readMaintenance', { conditions: { status: 'ok' } }),
    getFleetState: spy('getFleetState', { shipCatalog: [], userShips: [], fleetGroups: [] }),
}));
// The diagram readers, as spies (they never ask fleet:view themselves: the read router's gates are the only ones).
vi.mock('../lib/db/fleetDiagramReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/fleetDiagramReads')>()),
    readDiagramLibrary: spy('readDiagramLibrary', { diagrams: { status: 'ok', rows: [] } }),
    readDiagram: spy('readDiagram', { id: 'd' }),
    readDiagramReading: spy('readDiagramReading', { as: 'command' }),
    readCommandDiagram: spy('readCommandDiagram', { groups: { status: 'ok', rows: [] } }),
    readBerthDiagram: spy('readBerthDiagram', { site: { id: 1 } }),
    readOperationOrbat: spy('readOperationOrbat', { diagram: { id: 'd' } }),
}));

// The loans and repairs readers sit outside the barrel; spied here for the gates alone.
vi.mock('../lib/db/fleetReads', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/fleetReads')>()), readLoans: spy('readLoans', { open: [], returned: [] }) }));
vi.mock('../lib/db/fleetRepairReads', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/fleetRepairReads')>()), readRepairs: spy('readRepairs', { repairs: [] }) }));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { fleetActions, RETIRED_FLEET_ACTIONS } = await import('../api/actions/fleet');
const { permissionSatisfied } = await import('../lib/permissionImplications');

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

/** The plan's table: every new action and the permission it sits on. */
const MEMBER_OWN = ['fleet:register_hull', 'fleet:set_claim_level', 'fleet:update_hull', 'fleet:set_condition', 'fleet:move_berth',
    'fleet:set_cover', 'fleet:set_markers', 'fleet:retire_hull', 'fleet:retire_hulls', 'fleet:answer_booking'];
const STAFF = ['fleet:ask_claim', 'fleet:request_booking', 'fleet:create_berth', 'fleet:update_berth', 'fleet:delete_berth'];
const NEW_SUBSETS: Record<string, string | null> = {
    fleet_hangar: 'fleet:manage_own', fleet_catalog: 'fleet:manage_own',
    fleet_register: 'fleet:view', fleet_groups: 'fleet:view',
    fleet_readiness: 'fleet:manage', fleet_calendar: 'fleet:manage', fleet_maintenance: 'fleet:manage',
    fleet_hull: null,
    fleet_berths: null,
    fleet_loans: 'fleet:manage', fleet_repairs: 'fleet:manage',
};

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.audits = [];
    h.calls = [];
    h.hullRecord = { hull: { id: 1 } };
    h.unitRegister = { kind: 'ok', view: { hulls: { status: 'ok', rows: [] }, unit: { id: 12, name: 'Rescue Wing' } } };
    perUserActionLimiter._reset();
});

describe('the map', () => {
    it('every new member action sits on fleet:manage_own and every staff action on fleet:manage', () => {
        for (const a of MEMBER_OWN) expect(fullPermissionMap[a], a).toBe('fleet:manage_own');
        for (const a of STAFF) expect(fullPermissionMap[a], a).toBe('fleet:manage');
        for (const a of [...MEMBER_OWN, ...STAFF]) expect(typeof (fleetActions as Record<string, unknown>)[a], a).toBe('function');
    });

    it('the bulk loader is retired: no map entry, no handler', () => {
        expect(RETIRED_FLEET_ACTIONS).toEqual(['fleet:add_ships']);
        expect(fullPermissionMap['fleet:add_ships']).toBeUndefined();
        expect((fleetActions as Record<string, unknown>)['fleet:add_ships']).toBeUndefined();
    });

    it('fleet: is Client-denied and behind the Fleet switch; fleet:manage satisfies fleet:view', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('fleet:');
        expect(OPTIONAL_FEATURE_NAMESPACES['fleet:']?.feature).toBe('fleet');
        expect(permissionSatisfied(['fleet:manage'], 'fleet:view')).toBe(true);
        expect(permissionSatisfied(['fleet:view'], 'fleet:manage')).toBe(false);
        expect(permissionSatisfied(['fleet:manage'], 'fleet:manage_own')).toBe(false);
    });

    it('every fleet read: its permission, the Fleet switch, and denied to Clients', () => {
        for (const [subset, perm] of Object.entries(NEW_SUBSETS)) {
            expect(SUBSET_REQUIRED_PERMISSION[subset], subset).toBe(perm ?? undefined);
            expect(SUBSET_REQUIRED_FEATURE[subset], subset).toBe('fleet');
            expect(SUBSET_DENIED_TO_CLIENTS, subset).toContain(subset);
        }
        for (const legacy of ['fleet', 'user_ship_detail', 'fleet_group_detail']) expect(SUBSET_DENIED_TO_CLIENTS).toContain(legacy);
    });
});

describe('dispatcher — the permission gates', () => {
    it('fleet:manage_own reaches every member action; without it each is refused and nothing runs', async () => {
        h.user = member(['fleet:manage_own']);
        for (const a of MEMBER_OWN) expect((await dispatch(a, { userShipId: 1 })).statusCode, a).toBe(200);
        h.calls = [];
        h.user = member(['fleet:view', 'fleet:manage']);
        for (const a of MEMBER_OWN) {
            const res = await dispatch(a, { userShipId: 1 });
            expect(res.statusCode, a).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });

    it('the staff actions need fleet:manage — fleet:view and fleet:manage_own are refused', async () => {
        h.user = member(['fleet:view', 'fleet:manage_own']);
        for (const a of STAFF) expect((await dispatch(a, { userShipId: 1 })).statusCode, a).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = member(['fleet:manage']);
        for (const a of STAFF) expect((await dispatch(a, { userShipId: 1 })).statusCode, a).toBe(200);
    });

    it('the retired bulk add is refused and nothing runs', async () => {
        h.user = member(['fleet:manage_own', 'fleet:manage']);
        const res = await dispatch('fleet:add_ships', { shipIds: [1, 2] });
        expect([400, 403]).toContain(res.statusCode);
        expect(h.calls).toEqual([]);
    });

    it('the actor is the authenticated user and the org the resolved tenant, whatever the payload says', async () => {
        h.user = member(['fleet:manage_own', 'fleet:manage']);
        await dispatch('fleet:set_claim_level', { userShipId: 1, level: 'pledged', userId: 999, organizationId: 'someone-else', user: { id: 999, permissions: ['admin:access'] } });
        const [input] = called('setClaimLevel')[0] as [Record<string, any>];
        expect(input.organizationId).toBe(ORG);
        expect(input.actor.id).toBe(6);
        expect(input.actor.permissions).toEqual(['fleet:manage_own', 'fleet:manage']);
        await dispatch('fleet:answer_booking', { bookingId: 'x', approve: true, userId: 999 });
        expect((called('answerBooking')[0][0] as Record<string, any>).actor.id).toBe(6);
        await dispatch('fleet:create_berth', { name: 'Pad', userId: 999 });
        expect((called('createBerth')[0][0] as Record<string, any>).actorId).toBe(6);
    });

    it('the Fleet switch off: every fleet action is refused', async () => {
        h.modules = { fleet: false };
        h.user = member(['fleet:manage_own', 'fleet:manage']);
        for (const a of [...MEMBER_OWN, ...STAFF]) expect((await dispatch(a, { userShipId: 1 })).statusCode, a).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

describe('dispatcher — a Client is refused the namespace, however granted', () => {
    it('every fleet action, with an audit, and nothing runs', async () => {
        h.user = client(['fleet:view', 'fleet:manage_own', 'fleet:manage']);
        const all = Object.keys(fleetActions);
        for (const a of all) {
            const res = await dispatch(a, { userShipId: 1 });
            expect(res.statusCode, a).toBe(403);
            expect(res.body.message, a).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        expect(h.audits.filter((x) => x.event === 'authz.client_namespace.denied')).toHaveLength(all.length);
    });

    it('every fleet read', async () => {
        h.user = client(['fleet:view', 'fleet:manage_own', 'fleet:manage']);
        for (const subset of [...Object.keys(NEW_SUBSETS), 'fleet', 'user_ship_detail', 'fleet_group_detail']) {
            const res = await read({ target: 'state', subset, id: '1' });
            expect(res.statusCode, subset).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });
});

describe('the reads', () => {
    it('each new subset on its own permission; the Fleet switch off refuses each', async () => {
        for (const [subset, perm] of Object.entries(NEW_SUBSETS)) {
            if (!perm) continue;
            h.user = member([perm]);
            expect((await read({ target: 'state', subset })).statusCode, subset).toBe(200);
            h.user = member([]);
            expect((await read({ target: 'state', subset })).statusCode, `${subset} unpermitted`).toBe(403);
        }
        h.modules = { fleet: false };
        h.user = member(['fleet:view', 'fleet:manage_own', 'fleet:manage']);
        for (const subset of Object.keys(NEW_SUBSETS)) expect((await read({ target: 'state', subset, id: '1' })).statusCode, subset).toBe(403);
    });

    it('fleet_loans and fleet_repairs (follow-ups 2026-10-31): fleet:manage; a fleet:view or fleet:manage_own reader is refused and nothing is read', async () => {
        for (const perms of [['fleet:view'], ['fleet:manage_own'], ['fleet:view', 'fleet:manage_own']]) {
            h.user = member(perms);
            for (const subset of ['fleet_loans', 'fleet_repairs']) expect((await read({ target: 'state', subset })).statusCode, `${subset} ${perms.join('+')}`).toBe(403);
        }
        expect(called('readLoans')).toEqual([]);
        expect(called('readRepairs')).toEqual([]);
        h.user = member(['fleet:manage']);
        expect((await read({ target: 'state', subset: 'fleet_repairs' })).statusCode).toBe(200);
        expect(called('readRepairs')).toHaveLength(1);
    });

    it('the diagram reads: fleet:view, the Fleet switch and the Client gate each refuse before the reader runs', async () => {
        const UUID = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
        const DIAGRAM_READS: Record<string, Record<string, string>> = {
            fleet_diagrams: {}, fleet_diagram: { id: UUID }, fleet_diagram_reading: { id: UUID, as: 'command' },
            fleet_command_diagram: {}, fleet_berth_diagram: { site: '1' }, fleet_op_orbat: { op: UUID },
        };
        for (const [subset, params] of Object.entries(DIAGRAM_READS)) {
            expect(SUBSET_REQUIRED_PERMISSION[subset], subset).toBe('fleet:view');
            expect(SUBSET_REQUIRED_FEATURE[subset], subset).toBe('fleet');
            expect(SUBSET_DENIED_TO_CLIENTS, subset).toContain(subset);
            const q = { target: 'state', subset, ...params };
            h.calls = [];
            h.user = member(['fleet:view']);
            expect((await read(q)).statusCode, `${subset}: a fleet viewer`).toBe(200);
            expect(h.calls.length, `${subset}: its reader ran`).toBe(1);
            h.calls = [];
            // The operation's own readers (fleet_op_orbat's other half) are not fleet:view.
            h.user = member(['operations:view', 'operations:manage']);
            expect((await read(q)).statusCode, `${subset}: no fleet:view`).toBe(403);
            h.user = client(['fleet:view', 'fleet:manage', 'operations:view']);
            expect((await read(q)).statusCode, `${subset}: a Client holding fleet:view`).toBe(403);
            h.modules = { fleet: false };
            h.user = member(['fleet:view']);
            expect((await read(q)).statusCode, `${subset}: the Fleet switch off`).toBe(403);
            h.modules = {};
            expect(h.calls, `${subset}: no reader ran on a refusal`).toEqual([]);
        }
    });

    it('fleet_berths: a member placing their own hull, or a fleet viewer — so the staff who edit the berths read them', async () => {
        for (const perms of [['fleet:manage_own'], ['fleet:view'], ['fleet:manage'], ['fleet:view', 'fleet:manage']]) {
            h.user = member(perms);
            expect((await read({ target: 'state', subset: 'fleet_berths' })).statusCode, perms.join('+')).toBe(200);
        }
        h.calls = [];
        h.user = member(['operations:view']);
        expect((await read({ target: 'state', subset: 'fleet_berths' })).statusCode).toBe(403);
        expect(called('readBerths')).toEqual([]);
    });

    it('The register\'s gate, then the roster\'s; the id checked before any read', async () => {
        const q = (unit: string) => ({ target: 'state', subset: 'fleet_register', unit });
        // The register's own gate first (fleet:view), as without the filter.
        h.user = member(['user:view:roster']);
        expect((await read(q('12'))).statusCode).toBe(403);
        // Who is in a unit is the roster's to tell: fleet:view alone reads no unit's list.
        h.user = member(['fleet:view']);
        expect((await read(q('12'))).statusCode).toBe(403);
        h.user = member(['fleet:view', 'user:view:roster']);
        for (const bad of ['0', '-1', '1e3', 'x', '99999999999', '']) expect((await read(q(bad))).statusCode, bad).toBe(400);
        expect(h.calls, 'no reader ran on a refusal').toEqual([]);
        const ok = await read(q('12'));
        expect(ok.statusCode).toBe(200);
        expect(ok.body.unit).toEqual({ id: 12, name: 'Rescue Wing' });
        // The unit is the caller's to name; the org and the viewer are the server's.
        expect(called('readUnitRegister')).toEqual([[ORG, h.user, 12]]);
        expect(called('readRegister')).toEqual([]);
        h.unitRegister = { kind: 'gone' };
        const gone = await read(q('99'));
        expect([gone.statusCode, gone.body.message]).toEqual([404, 'Unit not found']);
        h.unitRegister = { kind: 'restricted' };
        const shut = await read(q('13'));
        expect([shut.statusCode, shut.body.message]).toEqual([403, 'This unit is restricted to its members.']);
        // Without the filter, the whole register as before.
        h.calls = [];
        expect((await read({ target: 'state', subset: 'fleet_register' })).statusCode).toBe(200);
        expect(called('readRegister')).toHaveLength(1);
        expect(called('readUnitRegister')).toEqual([]);
    });

    it('fleet_hull: the owner\'s permission or a viewer\'s; ONE 404; the id and the cursor checked before any read', async () => {
        h.user = member([]);
        expect((await read({ target: 'state', subset: 'fleet_hull', id: '1' })).statusCode).toBe(403);
        h.user = member(['fleet:manage_own']);
        expect((await read({ target: 'state', subset: 'fleet_hull', id: '1' })).statusCode).toBe(200);
        h.user = member(['fleet:view']);
        expect((await read({ target: 'state', subset: 'fleet_hull', id: '1' })).statusCode).toBe(200);
        h.hullRecord = null;
        const gone = await read({ target: 'state', subset: 'fleet_hull', id: '2' });
        expect(gone.statusCode).toBe(404);
        expect(gone.body.message).toBe('Ship not found');
        h.calls = [];
        for (const bad of ['0', '-1', '1e3', 'x', '99999999999']) expect((await read({ target: 'state', subset: 'fleet_hull', id: bad })).statusCode, bad).toBe(400);
        expect((await read({ target: 'state', subset: 'fleet_hull', id: '1', before: 'yesterday', beforeId: '3' })).statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });

    it('the readiness and calendar windows are checked before any read', async () => {
        h.user = member(['fleet:manage']);
        expect((await read({ target: 'state', subset: 'fleet_readiness', hours: '25' })).statusCode).toBe(400);
        expect((await read({ target: 'state', subset: 'fleet_readiness', from: 'soon' })).statusCode).toBe(400);
        expect((await read({ target: 'state', subset: 'fleet_calendar', from: 'bad' })).statusCode).toBe(400);
        expect((await read({ target: 'state', subset: 'fleet_calendar', days: '30' })).statusCode).toBe(400);
        // The operation a window is tied to is a uuid or refused, before any read.
        expect((await read({ target: 'state', subset: 'fleet_readiness', op: 'not-an-op' })).statusCode).toBe(400);
        expect(h.calls).toEqual([]);
        expect((await read({ target: 'state', subset: 'fleet_readiness', hours: '6' })).statusCode).toBe(200);
        const op = '33333333-3333-4333-8333-333333333333';
        expect((await read({ target: 'state', subset: 'fleet_readiness', hours: '6', op })).statusCode).toBe(200);
        const handed = h.calls.filter((c) => c[0] === 'readReadiness').map((c) => (c[1] as unknown[])[4]);
        expect(handed).toEqual([null, op]);
    });

    it('the legacy `fleet` read is projected for its viewer (the viewer is handed to the reader)', async () => {
        h.user = member(['fleet:view']);
        await read({ target: 'state', subset: 'fleet' });
        expect((called('getFleetState')[0][1] as { id: number }).id).toBe(6);
    });
});

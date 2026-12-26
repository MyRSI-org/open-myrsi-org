import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, ORG, OTHER_ORG, CLIENT_ROLE, dataOf, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import { haulClassOf, haulRuns, haulScu, type HaulHull } from '../lib/logistics/haul';

// =============================================================================
// NEEDS HAULING and ORG CAN CREW on a withdrawal
// =============================================================================
// The pure rule, then the read through the REAL dispatcher over the row store: Fleet off, no fleet:view, a failed read, and what never
// leaves (a private hull, a hull's name, an owner). Each `it` fails if its rule is undone.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter, CLIENT_DENIED_ACTIONS, fullPermissionMap } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as } = driver(services as never, query as never);

const hull = (over: Partial<HaulHull> = {}): HaulHull => ({ shipId: 1, className: 'Hull C', cargoCapacity: 4608, isPrivate: false, flyable: true, ...over });

describe('the rule', () => {
    it('a line in SCU hauls its own quantity; runs round up, and an exact load is not one run more', () => {
        expect(haulScu(2000, 'SCU')).toBe(2000);
        expect(haulScu(2000, ' scu ')).toBe(2000);
        expect(haulRuns(2000, 696)).toBe(3);
        expect(haulRuns(1392, 696)).toBe(2);
        expect(haulRuns(1, 696)).toBe(1);
    });
    it('a fractional load never rounds into a false run', () => {
        expect(haulRuns(haulScu(0.3, 'SCU'), 0.3)).toBe(1);
        // 2.1 / 0.7 is 3.0000000000000004 in floats: never a fourth run.
        expect(haulRuns(2.1, 0.7)).toBe(3);
        // A load under a millionth of the hull is still one run, never 0.
        expect(haulRuns(0.0001, 696)).toBe(1);
        expect(haulRuns(0, 696)).toBe(0);
    });
    it('any other unit is null, never 0, and so are its runs; so is a quantity that is no load', () => {
        for (const unit of ['units', 'boxes', 'cSCU', 'SCUs', '', null, undefined]) expect(haulScu(100, unit)).toBeNull();
        for (const quantity of [0, -1, NaN, '2', null]) expect(haulScu(quantity, 'SCU')).toBeNull();
        expect(haulRuns(null, 696)).toBeNull();
        expect(haulRuns(100, null)).toBeNull();
        expect(haulRuns(100, 0)).toBeNull();
    });
    it('the class is the largest non-private capacity; a private hull neither sets it nor counts', () => {
        const got = haulClassOf([
            hull({ shipId: 9, className: 'Secret Hauler', cargoCapacity: 99_999, isPrivate: true }),
            hull({ shipId: 1, className: 'Hull C' }),
            hull({ shipId: 1, className: 'Hull C', isPrivate: true }),
            hull({ shipId: 1, className: 'Hull C', flyable: false }),
            hull({ shipId: 2, className: 'Freelancer', cargoCapacity: 66 }),
        ]);
        expect(got).toEqual({ name: 'Hull C', capacity: 4608, flyable: 1 });
    });
    it("flyable counts only that class's: a smaller model's flyable hulls are never added", () => {
        expect(haulClassOf([hull({ flyable: false }), hull({ shipId: 2, className: 'Freelancer', cargoCapacity: 66 })])).toEqual({ name: 'Hull C', capacity: 4608, flyable: 0 });
    });
    it('no cargo on the register is null, never a class of nothing', () => {
        expect(haulClassOf([])).toBeNull();
        expect(haulClassOf([hull({ cargoCapacity: 0 }), hull({ cargoCapacity: null }), hull({ isPrivate: true }), hull({ shipId: null })])).toBeNull();
    });
    it('two models of one capacity: the same one every read, whatever the order', () => {
        const a = hull({ shipId: 5, className: 'A', cargoCapacity: 100 });
        const b = hull({ shipId: 3, className: 'B', cargoCapacity: 100 });
        const b2 = hull({ shipId: 3, className: 'B', cargoCapacity: 100, flyable: false });
        expect(haulClassOf([a, b])?.name).toBe('B');
        expect(haulClassOf([b, a])?.name).toBe('B');
        const a2 = hull({ shipId: 5, className: 'A', cargoCapacity: 100 });
        expect(haulClassOf([a, a2, b, b2])?.name).toBe('A');
    });
});

const REQ = {
    big: 'bbbb0000-0000-4000-8000-000000000001', light: 'bbbb0000-0000-4000-8000-000000000002', unknown: 'bbbb0000-0000-4000-8000-000000000003',
    custom: 'bbbb0000-0000-4000-8000-000000000004', theirs: 'bbbb0000-0000-4000-8000-000000000009', part: 'bbbb0000-0000-4000-8000-000000000005',
    agricium: 'bbbb0000-0000-4000-8000-000000000006', titanium: 'bbbb0000-0000-4000-8000-000000000007', savrilium: 'bbbb0000-0000-4000-8000-000000000008',
};
/** The stock embed. The catalogue's UEX figure sits on the row so a load that read it would show: it must never move one. */
const inUnit = (unit: string | null, weightScu = 1) => ({ catalog: unit === null ? null : { unit, catalogue: { weight_scu: weightScu } } });
const ship = (id: number, name: string, cargo: number | null) => ({ id, name, cargo_capacity: cargo, manufacturer: 'Secret Maker', role: 'cargo', career: null, size: 'large', crew_min: 1, crew_max: 4, image_url: null });
const owner = (id: number, over: Record<string, unknown> = {}) => ({ id, name: 'Secret Owner', avatar_url: null, role_id: 5, deleted_at: null, ...over });
const hullRow = (id: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: ID.m1, ship_id: 1, custom_name: `Secret Name ${id}`, loadout_notes: 'Secret notes', status: 'Active', claim_level: 'visible', condition: 'flyable', org_owned: false,
    archived_at: null, ship: ship(1, 'Hull C', 4608), owner: owner(ID.m1), ...over,
});

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    t.warehouse_requests = [
        { id: REQ.big, organization_id: ORG, requested_quantity: 10_000, approved_quantity: null, stock: inUnit('SCU') },
        { id: REQ.light, organization_id: ORG, requested_quantity: 10, approved_quantity: null, stock: inUnit('SCU') },
        { id: REQ.unknown, organization_id: ORG, requested_quantity: 10, approved_quantity: null, stock: inUnit('units', 1.2) },
        { id: REQ.custom, organization_id: ORG, requested_quantity: 10, approved_quantity: null, stock: inUnit(null) },
        // Agricium 1.2, Titanium 0, Savrilium (Ore) 5000.
        { id: REQ.agricium, organization_id: ORG, requested_quantity: 2000, approved_quantity: null, stock: inUnit('SCU', 1.2) },
        { id: REQ.titanium, organization_id: ORG, requested_quantity: 2000, approved_quantity: null, stock: inUnit('SCU', 0) },
        { id: REQ.savrilium, organization_id: ORG, requested_quantity: 10, approved_quantity: null, stock: inUnit('SCU', 5000) },
        { id: REQ.part, organization_id: ORG, requested_quantity: 10_000, approved_quantity: 100, stock: inUnit('SCU') },
        { id: REQ.theirs, organization_id: OTHER_ORG, requested_quantity: 99, approved_quantity: null, stock: inUnit('SCU') },
    ];
    t.user_ships = [
        hullRow(1),
        hullRow(2, { condition: 'in_repair' }),
        hullRow(3, { user_id: ID.m2, owner: owner(ID.m2) }),
        // A smaller model never sets the class.
        hullRow(4, { ship_id: 2, ship: ship(2, 'Freelancer', 66) }),
    ];
});

const get = async (who: number, requestIds: unknown) => as(who, 'warehouse:get_haul', { requestIds });
type Haul = { rows: Array<{ requestId: string; scu: number | null; runs: number | null }>; haulClass?: unknown; crew?: unknown };
const haulOf = async (who: number, ids: unknown = [REQ.big]) => {
    const res = await get(who, ids);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    return dataOf<Haul>(res);
};

describe('warehouse:get_haul', () => {
    it('reads the load, the runs and the flyable count of the largest class', async () => {
        expect(await haulOf(ID.fleetWhManager)).toEqual({
            rows: [{ requestId: REQ.big, scu: 10_000, runs: 3 }],
            haulClass: { state: 'ok', data: { name: 'Hull C', capacity: 4608 } },
            crew: { state: 'ok', data: { flyable: 2 } },
        });
    });
    it("an approval's figure is what moves: a part approval hauls what it approved", async () => {
        expect((await haulOf(ID.fleetWhManager, [REQ.part])).rows).toEqual([{ requestId: REQ.part, scu: 100, runs: 1 }]);
    });
    it('sits on warehouse:manage: a member and a viewer are stopped at the map', async () => {
        expect((await get(ID.whMember, [REQ.big])).statusCode).toBe(403);
        expect((await get(ID.whView, [REQ.big])).statusCode).toBe(403);
        expect(fullPermissionMap['warehouse:get_haul']).toBe('warehouse:manage');
    });
    it('a Client is refused by the role id, holding everything (the namespace is not denied, so it is by name)', async () => {
        expect(CLIENT_DENIED_ACTIONS.has('warehouse:get_haul')).toBe(true);
        expect(world.users[ID.whClient].roleId).toBe(CLIENT_ROLE);
        expect((await get(ID.whClient, [REQ.big])).statusCode).toBe(403);
    });
    it('Warehouse off: the module gate refuses', async () => {
        world.off = ['warehouse'];
        expect((await get(ID.fleetWhManager, [REQ.big])).statusCode).toBe(403);
    });
    it('at most 25, refused in words past that; a malformed id is refused', async () => {
        const res = await get(ID.fleetWhManager, Array.from({ length: 26 }, (_, i) => `bbbb0000-0000-4000-8000-${String(i).padStart(12, '0')}`));
        expect(res.statusCode).toBe(400);
        expect((await get(ID.fleetWhManager, ['not-a-uuid'])).statusCode).toBe(400);
        expect((await get(ID.fleetWhManager, 'all')).statusCode).toBe(400);
    });
    it("another org's withdrawal gets no row: nothing of it is read back", async () => {
        const haul = await haulOf(ID.fleetWhManager, [REQ.big, REQ.theirs]);
        expect(haul.rows.map((r) => r.requestId)).toEqual([REQ.big]);
        const call = world.fake.calls.find((c) => c.table === 'warehouse_requests');
        expect(call?.filters).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
    });
    it('rows come back in the order asked', async () => {
        expect((await haulOf(ID.fleetWhManager, [REQ.light, REQ.big])).rows.map((r) => r.requestId)).toEqual([REQ.light, REQ.big]);
    });
    it("the catalogue's weight never moves a load: an ask in SCU reads its own figure, whatever UEX says", async () => {
        const { rows } = await haulOf(ID.fleetWhManager, [REQ.agricium, REQ.titanium, REQ.savrilium]);
        expect(rows).toEqual([
            { requestId: REQ.agricium, scu: 2000, runs: 1 },
            { requestId: REQ.titanium, scu: 2000, runs: 1 },
            { requestId: REQ.savrilium, scu: 10, runs: 1 },
        ]);
        const call = world.fake.calls.find((c) => c.table === 'warehouse_requests');
        expect(call?.columns).toContain('warehouse_catalog(unit)');
        expect(call?.columns).not.toContain('weight_scu');
    });
    it('any unit but SCU says so on that row alone, whatever the catalogue holds; so does a line with no catalogue row', async () => {
        const { rows } = await haulOf(ID.fleetWhManager, [REQ.unknown, REQ.custom, REQ.light]);
        expect(rows).toEqual([
            { requestId: REQ.unknown, scu: null, runs: null },
            { requestId: REQ.custom, scu: null, runs: null },
            { requestId: REQ.light, scu: 10, runs: 1 },
        ]);
    });
    it('a private hull is uncounted for everyone, even when the largest and even for a fleet officer who holds fleet:manage', async () => {
        world.fake.tables.user_ships.push(hullRow(5, { claim_level: 'private', ship_id: 7, ship: ship(7, 'Secret Hauler', 99_999) }));
        world.fake.tables.user_ships.push(hullRow(6, { claim_level: 'private' }));
        world.users[ID.fleetWhManager].permissions = [...(world.users[ID.fleetWhManager].permissions as string[]), 'fleet:manage'];
        const haul = await haulOf(ID.fleetWhManager);
        expect(haul.haulClass).toEqual({ state: 'ok', data: { name: 'Hull C', capacity: 4608 } });
        expect(haul.crew).toEqual({ state: 'ok', data: { flyable: 2 } });
        expect(JSON.stringify(haul)).not.toContain('Secret Hauler');
    });
    it("an org-owned hull counts whatever its stale claim says; a departed member's and a Client's never do", async () => {
        world.fake.tables.user_ships.push(hullRow(7, { claim_level: 'private', org_owned: true }));
        world.fake.tables.user_ships.push(hullRow(8, { owner: owner(ID.departed, { deleted_at: '2026-11-01T00:00:00.000Z' }) }));
        world.fake.tables.user_ships.push(hullRow(9, { owner: owner(ID.clientInUnit, { role_id: CLIENT_ROLE }) }));
        expect((await haulOf(ID.fleetWhManager)).crew).toEqual({ state: 'ok', data: { flyable: 3 } });
    });
    it('a retired hull is off the register; another org\'s never read', async () => {
        world.fake.tables.user_ships.push(hullRow(10, { archived_at: '2026-11-01T00:00:00.000Z' }));
        world.fake.tables.user_ships.push(hullRow(11, { status: 'Sold' }));
        // Lowest id, so an unscoped page would read it inside the count's own window.
        world.fake.tables.user_ships.unshift(hullRow(0, { organization_id: OTHER_ORG }));
        expect((await haulOf(ID.fleetWhManager)).crew).toEqual({ state: 'ok', data: { flyable: 2 } });
    });
    it('counts only: no hull name, owner, notes or maker leaves', async () => {
        const body = JSON.stringify(await haulOf(ID.fleetWhManager));
        for (const secret of ['Secret Name', 'Secret Owner', 'Secret notes', 'Secret Maker', 'custom_name', 'user_id']) expect(body).not.toContain(secret);
    });
    it('reads no more of a hull than the count needs', async () => {
        await haulOf(ID.fleetWhManager);
        const read = world.fake.calls.find((c) => c.table === 'user_ships' && c.columns?.includes('ship:'));
        for (const col of ['custom_name', 'loadout_notes', 'name, avatar_url']) expect(read?.columns).not.toContain(col);
    });
    it('Fleet off: the crew half and the class are absent, and the register is never read: nothing names a module that is off', async () => {
        world.off = ['fleet'];
        const haul = await haulOf(ID.fleetWhManager);
        expect(haul).toEqual({ rows: [{ requestId: REQ.big, scu: 10_000, runs: null }] });
        expect('crew' in haul).toBe(false);
        expect('haulClass' in haul).toBe(false);
        expect(world.fake.calls.some((c) => c.table === 'user_ships')).toBe(false);
    });
    it('no fleet:view: the crew half is absent; the runs stand, a class and a number', async () => {
        const haul = await haulOf(ID.whManager);
        expect('crew' in haul).toBe(false);
        expect(haul.rows).toEqual([{ requestId: REQ.big, scu: 10_000, runs: 3 }]);
        expect(haul.haulClass).toEqual({ state: 'ok', data: { name: 'Hull C', capacity: 4608 } });
    });
    it('a failed register read is Unavailable, never 0, and the load still stands', async () => {
        world.fake.faults['user_ships:select'] = { code: 'XX000', message: 'boom' };
        expect(await haulOf(ID.fleetWhManager)).toEqual({
            rows: [{ requestId: REQ.big, scu: 10_000, runs: null }],
            haulClass: { state: 'unavailable' },
            crew: { state: 'unavailable' },
        });
    });
    it('a register read that fails without fleet:view is still Unavailable for the class, and names no crew', async () => {
        world.fake.faults['user_ships:select'] = { code: 'XX000', message: 'boom' };
        const haul = await haulOf(ID.whManager);
        expect(haul.haulClass).toEqual({ state: 'unavailable' });
        expect('crew' in haul).toBe(false);
    });
    it('a Fleet switch that could not be read is Unavailable, never "off"', async () => {
        world.unreadable = ['fleet'];
        const haul = await haulOf(ID.fleetWhManager);
        expect(haul.haulClass).toEqual({ state: 'unavailable' });
        expect(haul.crew).toEqual({ state: 'unavailable' });
        expect(world.fake.calls.some((c) => c.table === 'user_ships')).toBe(false);
    });
    it('the withdrawals read failing fails the read: no row at all, never a load of 0', async () => {
        world.fake.faults['warehouse_requests:select'] = { code: 'XX000', message: 'boom' };
        const res = await get(ID.fleetWhManager, [REQ.big]);
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('scu');
    });
    it('no cargo hull on the register says so: a null class, no runs, a flyable count of none', async () => {
        world.fake.tables.user_ships = [hullRow(20, { ship: ship(3, 'Fighter', 0), ship_id: 3 })];
        expect(await haulOf(ID.fleetWhManager)).toEqual({
            rows: [{ requestId: REQ.big, scu: 10_000, runs: null }],
            haulClass: { state: 'ok', data: null },
            crew: { state: 'ok', data: { flyable: 0 } },
        });
    });
});

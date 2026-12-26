import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, OPS, ORG, OTHER_ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { OpLocalStock } from '../types';

// =============================================================================
// `op_local_stock`: what a store holds at the org's places pinned to the operation's catalogue place
// =============================================================================
// Through the REAL read router over the row store. Each store's gate alone (kit qm:view, commodity warehouse:view, each with its module), a
// Client refused, the operation through its projection, at most 20 lines. Free text says so: never "none here". No write, no notice.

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
const { perUserActionLimiter } = await import('../api/services');
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { cache } = await import('../lib/cache');
const { read } = driver(services as never, query as never);

const LORVILLE = 'Stanton > Hurston > Lorville';
const LOC = { lorville: 41, grim: 42, pathless: 43, hidden: 44 };
const PLACE = { dock: 301, bay: 302, archived: 303, elsewhere: 304, theirs: 351 };
const CAT = { medkit: 601, comms: 602 };
const WH = { agricium: 701, titanium: 702, retired: 703 };
const place = (id: number, loc: number | null, over: Record<string, unknown> = {}) => ({ id, organization_id: ORG, name: `Place ${id}`, type: 'hangar', platform_location_id: loc, user_ship_id: null, archived_at: null, ...over });
const kitLine = (id: number, loc: number, cat: number | null, onHand: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, location_id: loc, catalog_id: cat, custom_name: cat === null ? `Line ${id}` : null, quantity_on_hand: onHand, quantity_held: 0, quantity_on_issue: 0, is_archived: false, ...over,
});
const stockLine = (id: number, loc: number, cat: number, onHand: number, over: Record<string, unknown> = {}) => ({ id, organization_id: ORG, location_id: loc, catalog_id: cat, quantity_on_hand: onHand, quantity_reserved: 0, ...over });
/** A reader who may open the operation and holds exactly these stores' permissions. */
const reader = (...perms: string[]) => { world.users[ID.qm].permissions = ['operations:view', ...perms]; return ID.qm; };
const local = async (who: number, kind: string, op = OPS.open) => {
    const res = await read(who, { subset: 'op_local_stock', op, kind });
    return { status: res.statusCode, body: res.body as unknown as OpLocalStock & { message?: string } };
};
const setLocation = (text: string | null) => { world.fake.tables.operations.find((o) => o.id === OPS.open)!.location_text = text; };

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    setLocation(LORVILLE);
    t.platform_locations = [
        { id: LOC.lorville, name: 'Lorville', path: LORVILLE, is_internal: false, is_hidden: false },
        { id: LOC.grim, name: 'Grim HEX', path: 'Stanton > Crusader > Yela > Grim HEX', is_internal: false, is_hidden: false },
        { id: LOC.pathless, name: 'Pyro', path: null, is_internal: false, is_hidden: false },
        { id: LOC.hidden, name: 'Old Yard', path: 'Old > Yard', is_internal: false, is_hidden: true },
    ];
    t.quartermaster_locations = [
        place(PLACE.dock, LOC.lorville), place(PLACE.bay, LOC.lorville), place(PLACE.archived, LOC.lorville, { archived_at: '2026-11-01T00:00:00.000Z' }),
        place(PLACE.elsewhere, LOC.grim), place(PLACE.theirs, LOC.lorville, { organization_id: OTHER_ORG }),
    ];
    t.v_qm_inventory_with_qty = [
        kitLine(1, PLACE.dock, CAT.medkit, 30), kitLine(2, PLACE.bay, CAT.medkit, 10), kitLine(3, PLACE.bay, CAT.comms, 5), kitLine(4, PLACE.bay, CAT.comms, 0),
        kitLine(5, PLACE.dock, CAT.medkit, 900, { is_archived: true }), kitLine(6, PLACE.archived, CAT.medkit, 800), kitLine(7, PLACE.elsewhere, CAT.medkit, 700),
        kitLine(8, PLACE.theirs, CAT.medkit, 600, { organization_id: OTHER_ORG }),
    ];
    t.quartermaster_catalog = [{ id: CAT.medkit, organization_id: ORG, name: 'Medkit' }, { id: CAT.comms, organization_id: null, name: 'Comms unit' }];
    t.v_warehouse_stock_with_qty = [
        stockLine(1, PLACE.dock, WH.agricium, 150), stockLine(2, PLACE.bay, WH.agricium, 50), stockLine(3, PLACE.dock, WH.titanium, 0), stockLine(4, PLACE.dock, WH.retired, 400),
        stockLine(5, PLACE.elsewhere, WH.agricium, 300), stockLine(6, PLACE.theirs, WH.agricium, 200, { organization_id: OTHER_ORG }),
    ];
    t.warehouse_catalog = [
        { id: WH.agricium, organization_id: ORG, name: 'Agricium', unit: 'SCU', archived_at: null },
        { id: WH.titanium, organization_id: ORG, name: 'Titanium', unit: 'SCU', archived_at: null },
        { id: WH.retired, organization_id: ORG, name: 'Retired ore', unit: 'SCU', archived_at: '2026-11-01T00:00:00.000Z' },
    ];
    t.operation_participants = [];
});

describe('each store\'s gate alone', () => {
    it('is the handler\'s, as logistics_short is, under the Logistics parent, and a Client is refused by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.op_local_stock).toBeUndefined();
        expect(SUBSET_REQUIRED_FEATURE.op_local_stock).toBe('logistics');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('op_local_stock');
    });
    it('qm:view reads kit and is refused commodities', async () => {
        const who = reader('qm:view');
        expect((await local(who, 'kit')).status).toBe(200);
        const res = await local(who, 'commodity');
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain('Agricium');
    });
    it('warehouse:view reads commodities and is refused kit', async () => {
        const who = reader('warehouse:view');
        expect((await local(who, 'commodity')).status).toBe(200);
        const res = await local(who, 'kit');
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain('Medkit');
    });
    it('neither: refused both, nothing read', async () => {
        const who = reader();
        expect((await local(who, 'kit')).status).toBe(403);
        expect((await local(who, 'commodity')).status).toBe(403);
        expect(world.fake.calls.filter((c) => c.table === 'operations' || c.table === 'platform_locations')).toHaveLength(0);
    });
    it('each module its own: Warehouse off refuses commodities and leaves kit', async () => {
        world.off = ['warehouse'];
        const who = reader('qm:view', 'warehouse:view');
        expect((await local(who, 'commodity')).status).toBe(403);
        expect((await local(who, 'kit')).status).toBe(200);
    });
    it('Quartermaster off refuses kit and leaves commodities', async () => {
        world.off = ['quartermaster'];
        const who = reader('qm:view', 'warehouse:view');
        expect((await local(who, 'kit')).status).toBe(403);
        expect((await local(who, 'commodity')).status).toBe(200);
    });
    it('a Client holding both is refused both', async () => {
        world.users[ID.whClient].permissions = ['qm:view', 'warehouse:view', 'operations:view', 'operations:manage'];
        expect((await local(ID.whClient, 'kit')).status).toBe(403);
        expect((await local(ID.whClient, 'commodity')).status).toBe(403);
    });
    it('a kind that is neither is a 400', async () => {
        expect((await local(reader('qm:view'), 'gold')).status).toBe(400);
    });
});

describe('the operation through its projection', () => {
    it('over the reader\'s clearance: the ONE 404, the place unread', async () => {
        const who = reader('qm:view');
        const res = await local(who, 'kit', OPS.classified);
        expect(res.status).toBe(404);
        expect(world.fake.calls.filter((c) => c.table === 'platform_locations')).toHaveLength(0);
    });
    it('a reader who cannot open operations: the ONE 404', async () => {
        world.users[ID.qm].permissions = ['qm:view'];
        expect((await local(ID.qm, 'kit')).status).toBe(404);
    });
    it('another org\'s reads as one that does not exist', async () => {
        const who = reader('qm:view');
        const theirs = await local(who, 'kit', OPS.theirs);
        const none = await local(who, 'kit', '10000000-0000-4000-8000-0000000000ff');
        expect(theirs.status).toBe(404);
        expect(theirs.body).toEqual(none.body);
    });
});

describe('free text says so', () => {
    it.each([
        ['free text', 'The belt off Yela'],
        ['nothing', null],
        ['blank', '   '],
        ['a hidden catalogue row', 'Old > Yard'],
        ['a row\'s name, where it has a path: the picker writes the path', 'Lorville'],
    ])('%s: located false, and neither store is read', async (_what, text) => {
        setLocation(text);
        const res = await local(reader('qm:view'), 'kit');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ kind: 'kit', located: false });
        expect(world.fake.calls.filter((c) => c.table === 'quartermaster_locations' || c.table === 'v_qm_inventory_with_qty')).toHaveLength(0);
    });
    it('a row with no path is named by its name, as the picker writes it', async () => {
        setLocation('Pyro');
        world.fake.tables.quartermaster_locations.push(place(305, LOC.pathless));
        world.fake.tables.v_qm_inventory_with_qty.push(kitLine(20, 305, CAT.medkit, 4));
        expect((await local(reader('qm:view'), 'kit')).body).toMatchObject({ located: true, places: 1, lines: [{ name: 'Medkit', quantity: 4 }] });
    });
    it('a catalogue place with no place of ours pinned there is NOT free text: located, 0 places', async () => {
        setLocation('Stanton > Crusader > Yela > Grim HEX');
        world.fake.tables.quartermaster_locations = world.fake.tables.quartermaster_locations.filter((p) => p.id !== PLACE.elsewhere);
        expect((await local(reader('qm:view'), 'kit')).body).toEqual({ kind: 'kit', located: true, places: 0, lines: [], more: 0 });
    });
});

describe('what it says', () => {
    it('kit: summed across the pinned places, biggest first, an empty or archived line out', async () => {
        expect((await local(reader('qm:view'), 'kit')).body).toEqual({
            kind: 'kit', located: true, places: 2, more: 0,
            lines: [{ name: 'Medkit', quantity: 40, unit: null }, { name: 'Comms unit', quantity: 5, unit: null }],
        });
    });
    it('commodity: with its unit, an empty line and an archived commodity out', async () => {
        expect((await local(reader('warehouse:view'), 'commodity')).body).toEqual({
            kind: 'commodity', located: true, places: 2, more: 0, lines: [{ name: 'Agricium', quantity: 200, unit: 'SCU' }],
        });
    });
    it('a line whose commodity row is another org\'s is never named by that org\'s words', async () => {
        const t = world.fake.tables;
        t.warehouse_catalog.push({ id: 799, organization_id: OTHER_ORG, name: 'Their Secret Ore', unit: 'SCU', archived_at: null });
        t.v_warehouse_stock_with_qty.push(stockLine(40, PLACE.dock, 799, 9));
        const res = await local(reader('warehouse:view'), 'commodity');
        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).not.toContain('Their Secret Ore');
    });
    it('at most 20 lines, the rest counted', async () => {
        for (let i = 0; i < 30; i++) world.fake.tables.v_qm_inventory_with_qty.push(kitLine(100 + i, PLACE.dock, null, 1_000 - i));
        const body = (await local(reader('qm:view'), 'kit')).body as Extract<OpLocalStock, { located: true }>;
        expect(body.lines).toHaveLength(20);
        expect(body.lines[0].quantity).toBe(1_000);
        expect(body.more).toBe(12);
    });
    it('a reader of one store never sees the other in the answer', async () => {
        const kit = (await local(reader('qm:view'), 'kit')).body;
        expect(JSON.stringify(kit)).not.toMatch(/Agricium|SCU/);
    });
    it('an item and a count: no line id, place, member or issuance; no write; no notice', async () => {
        const body = (await local(reader('qm:view'), 'kit')).body as Extract<OpLocalStock, { located: true }>;
        expect(Object.keys(body.lines[0]).sort()).toEqual(['name', 'quantity', 'unit']);
        expect(world.fake.calls.filter((c) => c.table === 'quartermaster_issuances')).toHaveLength(0);
        expect(world.fake.calls.filter((c) => c.verb !== 'select')).toHaveLength(0);
        expect(world.notifies).toHaveLength(0);
        expect(world.broadcasts).toHaveLength(0);
    });
    it('the org scope holds on the places and on the lines', async () => {
        const body = (await local(reader('qm:view'), 'kit')).body as Extract<OpLocalStock, { located: true }>;
        expect(body.lines[0].quantity).toBe(40);
        const placeReads = world.fake.calls.filter((c) => c.table === 'quartermaster_locations');
        expect(placeReads.every((c) => c.filters.some((f) => f.op === 'eq' && f.col === 'organization_id' && f.val === ORG))).toBe(true);
    });
});

describe('A read that fails fails the call, never "nothing here"', () => {
    it.each([
        ['the operation', 'operations:select', 'kit', 'qm:view'],
        ['the catalogue', 'platform_locations:select', 'kit', 'qm:view'],
        ['the places', 'quartermaster_locations:select', 'kit', 'qm:view'],
        ['the shelf', 'v_qm_inventory_with_qty:select', 'kit', 'qm:view'],
        ['the item names', 'quartermaster_catalog:select', 'kit', 'qm:view'],
        ['the stock', 'v_warehouse_stock_with_qty:select', 'commodity', 'warehouse:view'],
        ['the commodity names', 'warehouse_catalog:select', 'commodity', 'warehouse:view'],
    ])('%s', async (_what, fault, kind, perm) => {
        world.fake.faults[fault] = { code: '500', message: 'read failed' };
        const res = await local(reader(perm), kind);
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/located|read failed/);
    });
    it('more pinned places than one sum may hold fails, never a part', async () => {
        for (let i = 0; i < 100; i++) world.fake.tables.quartermaster_locations.push(place(2_000 + i, LOC.lorville));
        expect((await local(reader('qm:view'), 'kit')).status).toBe(500);
    });
    it('a shelf past what one sum may hold fails, never a part', async () => {
        for (let i = 0; i < 2_001; i++) world.fake.tables.v_qm_inventory_with_qty.push(kitLine(1_000 + i, PLACE.dock, CAT.medkit, 1));
        expect((await local(reader('qm:view'), 'kit')).status).toBe(500);
    });
});

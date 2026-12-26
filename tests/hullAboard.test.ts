import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, ORG, OTHER_ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { FleetHullRecordView } from '../types';

// =============================================================================
// `aboard` on a hull's record, the lend sheet's source: items and counts, no member, no issuance
// =============================================================================
// Through the REAL read router over the row store: absent without qm:view or with Quartermaster off; a failed read, or a switch that could
// not be read, is Unavailable; behind the record's own gate, so a Private hull another reads is still the ONE 404.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { read } = driver(services as never, query as never);

const HULL = { magpie: 101, secret: 102, plain: 103, theirs: 151 };
const PLACE = { aboard: 301, second: 302, archived: 303, elsewhere: 304, theirs: 351 };
const CAT = { medkit: 601, comms: 602, theirs: 651 };
const ship = { id: 1, name: 'Cutlass Black', manufacturer: 'Drake', role: null, career: null, size: 'medium', crew_min: 1, crew_max: 2, cargo_capacity: 46, image_url: null };
const hullRow = (id: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: ID.m1, ship_id: 1, custom_name: `Hull ${id}`, loadout_notes: null, status: 'Active', is_primary: false, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', claim_level: 'visible',
    condition: 'flyable', berth_id: null, cover_until: null, cover_lti: false, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archive_reason: null,
    ship, owner: { id: ID.m1, name: 'Pilot One', avatar_url: null, role_id: 5, deleted_at: null }, ...over,
});
const place = (id: number, hull: number | null, over: Record<string, unknown> = {}) => ({ id, organization_id: ORG, name: `Place ${id}`, type: 'ship', user_ship_id: hull, archived_at: null, ...over });
const line = (id: number, loc: number, cat: number | null, onHand: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, location_id: loc, catalog_id: cat, custom_name: cat === null ? `Line ${id}` : null, quantity_on_hand: onHand, quantity_held: 0, quantity_on_issue: 3, is_archived: false, ...over,
});
/** A reader of the fleet, with whatever else this test says. */
const reader = (...perms: string[]) => { world.users[ID.other].permissions = ['fleet:view', ...perms]; return ID.other; };
const hull = async (who: number, id = HULL.magpie) => {
    const res = await read(who, { subset: 'fleet_hull', id: String(id) });
    return { status: res.statusCode, body: res.body as unknown as FleetHullRecordView & { message?: string } };
};

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    t.user_ships = [hullRow(HULL.magpie), hullRow(HULL.secret, { claim_level: 'private' }), hullRow(HULL.plain), hullRow(HULL.theirs, { organization_id: OTHER_ORG })];
    t.quartermaster_locations = [
        place(PLACE.aboard, HULL.magpie), place(PLACE.second, HULL.magpie), place(PLACE.archived, HULL.magpie, { archived_at: '2026-11-01T00:00:00.000Z' }),
        place(PLACE.elsewhere, null, { type: 'hangar' }), place(PLACE.theirs, HULL.theirs, { organization_id: OTHER_ORG }),
    ];
    t.v_qm_inventory_with_qty = [
        line(1, PLACE.aboard, CAT.medkit, 7), line(2, PLACE.second, CAT.medkit, 5), line(3, PLACE.aboard, CAT.comms, 2), line(4, PLACE.aboard, null, 1),
        line(5, PLACE.aboard, CAT.medkit, 100, { is_archived: true }), line(6, PLACE.aboard, CAT.comms, 0), line(7, PLACE.archived, CAT.medkit, 50), line(8, PLACE.elsewhere, CAT.medkit, 60),
        line(9, PLACE.theirs, CAT.theirs, 70, { organization_id: OTHER_ORG }),
    ];
    t.quartermaster_catalog = [{ id: CAT.medkit, organization_id: ORG, name: 'Medkit' }, { id: CAT.comms, organization_id: null, name: 'Comms unit' }];
    t.fleet_loans = [];
    t.fleet_bookings = [];
    t.fleet_hull_events = [];
    t.fleet_repairs = [];
    t.fleet_berths = [];
});

describe('who gets the key', () => {
    it('no qm:view, no key, and the stores are never read', async () => {
        const { status, body } = await hull(reader());
        expect(status).toBe(200);
        expect(body).not.toHaveProperty('aboard');
        expect(world.fake.calls.filter((c) => c.table === 'v_qm_inventory_with_qty' || c.table === 'quartermaster_locations')).toHaveLength(0);
    });
    it('qm:request alone is not qm:view', async () => {
        expect((await hull(reader('qm:request'))).body).not.toHaveProperty('aboard');
    });
    it('Quartermaster off: absent, whoever holds what, and the stores are never read', async () => {
        world.off = ['quartermaster'];
        const { status, body } = await hull(reader('qm:view', 'qm:manage'));
        expect(status).toBe(200);
        expect(body).not.toHaveProperty('aboard');
        expect(world.fake.calls.filter((c) => c.table === 'v_qm_inventory_with_qty')).toHaveLength(0);
    });
    it('qm:manage alone is not qm:view: the ladder gives no read of the shelf', async () => {
        expect((await hull(reader('qm:manage'))).body).not.toHaveProperty('aboard');
    });
    it('the record\'s own gate stands first: a Private hull another reads is the ONE 404, with no key to read', async () => {
        const { status, body } = await hull(reader('qm:view'), HULL.secret);
        expect(status).toBe(404);
        expect(JSON.stringify(body)).not.toContain('aboard');
    });
    it('another org\'s hull is the ONE 404', async () => {
        expect((await hull(reader('qm:view'), HULL.theirs)).status).toBe(404);
    });
});

describe('what it says', () => {
    it('items and counts, summed across the places naming it, biggest first', async () => {
        const { body } = await hull(reader('qm:view'));
        expect(body.aboard).toEqual({
            status: 'ok', places: 2, more: 0,
            lines: [{ name: 'Medkit', quantity: 12, unit: null }, { name: 'Comms unit', quantity: 2, unit: null }, { name: 'Line 4', quantity: 1, unit: null }],
        });
    });
    it('an archived line, an empty line, an archived place and a place naming no hull add nothing', async () => {
        const { body } = await hull(reader('qm:view'));
        const total = body.aboard?.status === 'ok' ? body.aboard.lines.reduce((n, l) => n + l.quantity, 0) : -1;
        expect(total).toBe(15);
    });
    it('no member, no issuance: the key holds no id, and no issuance is read for it', async () => {
        const { body } = await hull(reader('qm:view'));
        const issuanceRead = world.fake.calls.filter((c) => c.table === 'quartermaster_issuances');
        expect(issuanceRead).toHaveLength(0);
        expect(JSON.stringify(body.aboard)).not.toMatch(/"id"|member|issu|user|location/i);
        expect(Object.keys((body.aboard as { lines: object[] }).lines[0]).sort()).toEqual(['name', 'quantity', 'unit']);
    });
    it('no place names it: `places` 0 and no lines, which the screen draws as nothing, never "nothing aboard"', async () => {
        expect((await hull(reader('qm:view'), HULL.plain)).body.aboard).toEqual({ status: 'ok', places: 0, lines: [], more: 0 });
    });
    it('a named place holding nothing is an answer: `places` 1, no lines', async () => {
        world.fake.tables.quartermaster_locations.push(place(305, HULL.plain));
        expect((await hull(reader('qm:view'), HULL.plain)).body.aboard).toEqual({ status: 'ok', places: 1, lines: [], more: 0 });
    });
    it('more than 20 items: 20 named and the rest counted', async () => {
        const t = world.fake.tables;
        for (let i = 0; i < 25; i++) t.v_qm_inventory_with_qty.push(line(100 + i, PLACE.aboard, null, 200 - i));
        const a = (await hull(reader('qm:view'))).body.aboard as { lines: Array<{ quantity: number }>; more: number };
        expect(a.lines).toHaveLength(20);
        expect(a.lines[0].quantity).toBe(200);
        expect(a.more).toBe(8);
    });
    it('an item whose catalogue row did not come back is named by its line, never another org\'s row', async () => {
        const t = world.fake.tables;
        t.quartermaster_catalog.push({ id: CAT.theirs, organization_id: OTHER_ORG, name: 'Their Secret Item' });
        t.v_qm_inventory_with_qty.push(line(50, PLACE.aboard, CAT.theirs, 9, { custom_name: 'Own label' }));
        const a = (await hull(reader('qm:view'))).body.aboard as { lines: Array<{ name: string }> };
        expect(a.lines.map((l) => l.name)).toContain('Own label');
        expect(JSON.stringify(a)).not.toContain('Their Secret Item');
    });
});

describe('A read that fails is Unavailable, never nothing', () => {
    it.each([
        ['the places', 'quartermaster_locations:select'],
        ['the shelf', 'v_qm_inventory_with_qty:select'],
        ['the catalogue', 'quartermaster_catalog:select'],
    ])('%s failing: the record stands and the key says so', async (_what, fault) => {
        world.fake.faults[fault] = { code: '500', message: 'read failed' };
        const { status, body } = await hull(reader('qm:view'));
        expect(status).toBe(200);
        expect(body.hull.id).toBe(HULL.magpie);
        expect(body.aboard).toEqual({ status: 'unavailable' });
    });
    it('a Quartermaster switch that could not be read is Unavailable, never off', async () => {
        world.unreadable = ['quartermaster'];
        expect((await hull(reader('qm:view'))).body.aboard).toEqual({ status: 'unavailable' });
    });
    it('a shelf past what one sum may hold is Unavailable, never a part', async () => {
        const t = world.fake.tables;
        for (let i = 0; i < 2_001; i++) t.v_qm_inventory_with_qty.push(line(1_000 + i, PLACE.aboard, CAT.medkit, 1));
        expect((await hull(reader('qm:view'))).body.aboard).toEqual({ status: 'unavailable' });
    });
    it('more places naming a hull than one sum may hold is Unavailable, never a part', async () => {
        for (let i = 0; i < 100; i++) world.fake.tables.quartermaster_locations.push(place(2_000 + i, HULL.magpie));
        expect((await hull(reader('qm:view'))).body.aboard).toEqual({ status: 'unavailable' });
    });
    it('without qm:view a failing store is still no key at all', async () => {
        world.fake.faults['v_qm_inventory_with_qty:select'] = { code: '500', message: 'read failed' };
        expect((await hull(reader())).body).not.toHaveProperty('aboard');
    });
});

describe('the org scope', () => {
    it('another org\'s place naming the same hull id adds nothing', async () => {
        world.fake.tables.quartermaster_locations.push(place(399, HULL.magpie, { organization_id: OTHER_ORG }));
        world.fake.tables.v_qm_inventory_with_qty.push(line(99, 399, CAT.medkit, 999, { organization_id: OTHER_ORG }));
        const a = (await hull(reader('qm:view'))).body.aboard as { places: number; lines: Array<{ quantity: number }> };
        expect(a.places).toBe(2);
        expect(a.lines[0].quantity).toBe(12);
    });
});

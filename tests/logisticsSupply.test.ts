import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, ORG, OTHER_ORG, dataOf, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import { permissionCatalogue } from './fixtures/permissionCatalogue';
import type { LogisticsSupplyList } from '../types';

// =============================================================================
// Members' supply: the ask, the offer, Received once, the owed row and every path that resolves it
// =============================================================================
// Through the REAL dispatcher and read router over the row store (tests/fixtures/qmUnitAskWorld.ts). A partial unique answers 23505 as
// Postgres does. The races are driven by acting at the very moment the writer issues its statement (`justBefore`), never by luck.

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
const { perUserActionLimiter, CLIENT_DENIED_ACTIONS, fullPermissionMap, actions } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { logisticsMemberGone } = await import('../lib/db/logisticsGone');
const { SUPPLY_STORES, SUPPLY_NOTICE_SOURCE } = await import('../lib/db/logisticsSupply');
const { deletePlatformItem, mergePlatformItems } = await import('../lib/db/quartermaster');
const { isNotificationSource } = await import('../lib/notificationSpine');
const { as, read } = driver(services as never, query as never);

const CAT = { medkit: 601, platform: 602, other: 603, theirs: 651 };
const PLACE = { bay: 701, closed: 702, theirs: 751 };
const STOCK = { ore: 801, atClosed: 802, spare: 803, theirs: 851, theirsNoPlace: 852 };
const LINE = { titanium: 901 };
const ASK = { kit: 'c0000000-0000-4000-8000-000000000001', ore: 'c0000000-0000-4000-8000-000000000002', theirs: 'c0000000-0000-4000-8000-000000000009', gone: 'c0000000-0000-4000-8000-00000000000a' };
const OFFER = { kit: 'd0000000-0000-4000-8000-000000000001', ore: 'd0000000-0000-4000-8000-000000000002', mate: 'd0000000-0000-4000-8000-000000000003', theirs: 'd0000000-0000-4000-8000-000000000009' };
const STAMP = '2026-11-05T10:00:00.000Z';

const kitAsk = (over: Record<string, unknown> = {}) => ({
    id: ASK.kit, organization_id: ORG, store: 'kit', qm_catalog_id: CAT.medkit, location_id: PLACE.bay, warehouse_stock_id: null, quantity_wanted: 20, era_id: null, status: 'open',
    created_by: ID.qm, closed_by: null, closed_at: null, created_at: STAMP, updated_at: STAMP,
    catalog: { id: CAT.medkit, name: 'Medkit' }, location: { id: PLACE.bay, name: 'Bay 3' }, stock: null, ...over,
});
const oreAsk = (over: Record<string, unknown> = {}) => ({
    id: ASK.ore, organization_id: ORG, store: 'commodity', qm_catalog_id: null, location_id: null, warehouse_stock_id: STOCK.ore, quantity_wanted: 500, era_id: null, status: 'open',
    created_by: ID.whManager, closed_by: null, closed_at: null, created_at: STAMP, updated_at: STAMP,
    catalog: null, location: null, stock: { id: STOCK.ore, catalog: { id: LINE.titanium, name: 'Titanium', unit: 'SCU' }, location: { id: PLACE.bay, name: 'Bay 3' } }, ...over,
});
const offerRow = (over: Record<string, unknown> = {}) => ({
    id: OFFER.kit, organization_id: ORG, ask_id: ASK.kit, member_id: ID.m1, quantity: 5, status: 'offered', decline_reason: null, received_by: null, created_at: STAMP, updated_at: STAMP,
    member: { id: ID.m1, name: 'Pilot One', avatar_url: null, rsi_handle: 'one' }, ...over,
});

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    t.quartermaster_catalog = [
        { id: CAT.medkit, organization_id: ORG, name: 'Medkit', source: 'custom' },
        { id: CAT.other, organization_id: ORG, name: 'Comms', source: 'custom' },
        { id: CAT.platform, organization_id: null, name: 'Platform Rifle', source: 'platform' },
        { id: CAT.theirs, organization_id: OTHER_ORG, name: 'Their Item', source: 'custom' },
    ];
    t.quartermaster_levels = [];
    t.quartermaster_locations = [
        { id: PLACE.bay, organization_id: ORG, name: 'Bay 3', archived_at: null },
        { id: PLACE.closed, organization_id: ORG, name: 'Old Bay', archived_at: '2026-10-01T00:00:00.000Z' },
        { id: PLACE.theirs, organization_id: OTHER_ORG, name: 'Their Bay', archived_at: null },
    ];
    t.warehouse_catalog = [{ id: LINE.titanium, organization_id: ORG, name: 'Titanium', unit: 'SCU' }];
    t.warehouse_stock = [
        { id: STOCK.ore, organization_id: ORG, catalog_id: LINE.titanium, location_id: PLACE.bay },
        { id: STOCK.atClosed, organization_id: ORG, catalog_id: LINE.titanium, location_id: PLACE.closed },
        { id: STOCK.spare, organization_id: ORG, catalog_id: LINE.titanium, location_id: PLACE.bay },
        { id: STOCK.theirs, organization_id: OTHER_ORG, catalog_id: 951, location_id: PLACE.theirs },
        { id: STOCK.theirsNoPlace, organization_id: OTHER_ORG, catalog_id: 951, location_id: null },
    ];
    t.v_warehouse_stock_with_qty = t.warehouse_stock.map((s) => ({ id: s.id, organization_id: s.organization_id, quantity_reserved: 0 }));
    t.warehouse_movements = [];
    t.warehouse_requests = [];
    t.quartermaster_inventory_movements = [];
    t.logistics_supply_asks = [
        kitAsk(), oreAsk(),
        kitAsk({ id: ASK.theirs, organization_id: OTHER_ORG, qm_catalog_id: CAT.theirs, location_id: PLACE.theirs }),
    ];
    t.logistics_supply_offers = [offerRow({ id: OFFER.theirs, organization_id: OTHER_ORG, ask_id: ASK.theirs, member_id: ID.ownMember })];
    t.org_eras = [];
});

const asksTable = () => world.fake.tables.logistics_supply_asks;
const offersTable = () => world.fake.tables.logistics_supply_offers;
const askRow = (id: string) => asksTable().find((a) => a.id === id)!;
const offerOf = (id: string) => offersTable().find((o) => o.id === id)!;
const seedOffer = (over: Record<string, unknown> = {}) => { const row = offerRow(over); offersTable().push(row); return row; };
const resolvesOf = (id: string) => world.resolves.filter((r) => r.source === SUPPLY_NOTICE_SOURCE && r.sourceId === id);
const owed = () => world.notifies.filter((n) => n.kind === 'action');
const told = () => world.notifies.filter((n) => n.type === 'logistics_supply_offer_told');
const kitMoves = () => world.fake.tables.quartermaster_inventory_movements;
const oreMoves = () => world.fake.tables.warehouse_movements;
const FIGURES = { era: 2, kit_lines: 0, kit_units: 0, stock_lines: 0, stock_units: 0, scu: 0, issuances: 0, withdrawals: 0, listings: 0 };
const startEra = () => as(ID.keeper, 'logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: FIGURES });
const guarded = (res: { statusCode: number }, event: string) => {
    expect(res.statusCode).toBe(500);
    expect(world.audits.filter((a) => a.event === event)).toHaveLength(1);
    world.audits = [];
};
/** A manager of both stores, for the test that a twin stays on its own store. */
const managesBoth = (id: number) => { world.users[id].permissions = ['qm:view', 'qm:request', 'qm:manage', 'warehouse:view', 'warehouse:request', 'warehouse:manage']; };
/** Runs `fn` once, at the moment the writer issues `verb` on `table`: another press landing between its read and its write. */
function justBefore(table: string, verb: 'insert' | 'update' | 'delete', fn: () => void): void {
    const from = world.fake.client.from;
    let done = false;
    world.fake.client.from = (t: string) => {
        const q = from(t) as Record<string, (...a: unknown[]) => unknown>;
        if (t === table) {
            const orig = q[verb].bind(q);
            q[verb] = (...a: unknown[]) => { if (!done) { done = true; fn(); } return orig(...a); };
        }
        return q;
    };
}
const supplyRead = async (who: number, kind: 'kit' | 'commodity') => {
    const res = await read(who, { subset: 'logistics_supply', kind });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    return res.body as unknown as LogisticsSupplyList;
};

describe('the maps', () => {
    it('one factory, twelve actions: ask, close, receive, decline on manage; offer, withdraw on request; each store its own', () => {
        for (const [ns, manage, request] of [['qm', 'qm:manage', 'qm:request'], ['warehouse', 'warehouse:manage', 'warehouse:request']]) {
            for (const verb of ['ask_supply', 'close_supply', 'receive_supply', 'decline_supply_offer']) {
                expect(fullPermissionMap[`${ns}:${verb}`]).toBe(manage);
                expect(`${ns}:${verb}` in actions).toBe(true);
            }
            for (const verb of ['offer_supply', 'withdraw_supply_offer']) {
                expect(fullPermissionMap[`${ns}:${verb}`]).toBe(request);
                expect(`${ns}:${verb}` in actions).toBe(true);
            }
        }
    });
    it('every warehouse twin is Client-denied by name; the audiences are real permissions and the source a legal one', () => {
        for (const verb of ['ask_supply', 'close_supply', 'receive_supply', 'decline_supply_offer', 'offer_supply', 'withdraw_supply_offer']) {
            expect(CLIENT_DENIED_ACTIONS.has(`warehouse:${verb}`), verb).toBe(true);
        }
        const catalogue = permissionCatalogue();
        for (const s of Object.values(SUPPLY_STORES)) {
            expect(catalogue.has(s.manage), s.manage).toBe(true);
            expect(catalogue.has(s.request), s.request).toBe(true);
        }
        expect(isNotificationSource(SUPPLY_NOTICE_SOURCE)).toBe(true);
    });
});

describe('asking', () => {
    const KIT_INPUT = { catalogId: CAT.other, placeId: PLACE.bay, quantity: 12 };
    it('a quartermaster asks for a kit line: the row from its allowlist, the actor from the session, the era now', async () => {
        world.fake.tables.org_eras.push({ id: 41, organization_id: ORG, number: 2, reversed_at: null }, { id: 40, organization_id: ORG, number: 3, reversed_at: '2026-10-01T00:00:00.000Z' });
        const res = await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, status: 'closed', store: 'commodity', created_by: ID.m1, quantity_wanted: 1, era_id: 99 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const row = askRow(dataOf<{ askId: string }>(res).askId);
        expect(row).toMatchObject({ organization_id: ORG, store: 'kit', qm_catalog_id: CAT.other, location_id: PLACE.bay, warehouse_stock_id: null, quantity_wanted: 12, created_by: ID.qm, era_id: 41 });
        expect(row.status).toBe('open');
    });
    it('a platform catalogue item may be asked for', async () => {
        expect((await as(ID.qm, 'qm:ask_supply', { catalogId: CAT.platform, placeId: PLACE.bay, quantity: 1 })).statusCode).toBe(200);
    });
    it('a warehouse manager asks for a stock line; another store\'s fields are never written', async () => {
        const res = await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9, catalogId: CAT.other, placeId: PLACE.bay });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(askRow(dataOf<{ askId: string }>(res).askId)).toMatchObject({ store: 'commodity', warehouse_stock_id: STOCK.spare, qm_catalog_id: null, location_id: null, quantity_wanted: 9 });
    });
    it('one fyi per act to the store\'s request holders, less the asker, generic and bell only', async () => {
        await as(ID.qm, 'qm:ask_supply', KIT_INPUT);
        const notes = world.notifies.filter((n) => n.type === 'logistics_supply_ask');
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatchObject({ to: { permission: 'qm:request' }, kind: 'fyi', category: 'org_business', link: 'logistics', excludeUserIds: [ID.qm], push: false });
        expect(`${String(notes[0].title)} ${String(notes[0].body)}`).not.toMatch(/Comms|Medkit|12/);
        world.notifies = [];
        await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9 });
        expect(world.notifies[0]).toMatchObject({ to: { permission: 'warehouse:request' } });
    });
    it('a member and a viewer are stopped at the map; a Client holding everything by the role id', async () => {
        for (const who of [ID.m1, ID.viewOnly, ID.client]) expect((await as(who, 'qm:ask_supply', KIT_INPUT)).statusCode).toBe(403);
        for (const who of [ID.whMember, ID.whView, ID.whClient]) expect((await as(who, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9 })).statusCode).toBe(403);
        expect(asksTable()).toHaveLength(3);
    });
    it('a store switched off refuses its own twin alone', async () => {
        world.off = ['warehouse'];
        expect((await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9 })).statusCode).toBe(403);
        expect((await as(ID.qm, 'qm:ask_supply', KIT_INPUT)).statusCode).toBe(200);
    });
    it("another org's catalogue row, place or stock line is the denial, before anything is written", async () => {
        guarded(await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, catalogId: CAT.theirs }), 'authz.cross_org.denied');
        guarded(await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, placeId: PLACE.theirs }), 'authz.cross_org.denied');
        guarded(await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.theirs, quantity: 9 }), 'authz.cross_org.denied');
        guarded(await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.theirsNoPlace, quantity: 9 }), 'authz.cross_org.denied');
        expect(asksTable()).toHaveLength(3);
    });
    it('an archived place is refused in its own words: stock never lands there', async () => {
        const res = await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, placeId: PLACE.closed });
        expect(JSON.stringify(res.body)).toContain('Old Bay is archived');
        const ore = await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.atClosed, quantity: 9 });
        expect(JSON.stringify(ore.body)).toContain('Old Bay is archived');
        expect(asksTable()).toHaveLength(3);
    });
    it('a commodity archived is refused in words: a page still open cannot ask for it again', async () => {
        world.fake.tables.warehouse_catalog[0].archived_at = STAMP;
        const res = await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9 });
        expect(res.statusCode).toBe(400);
        expect(JSON.stringify(res.body)).toContain('That commodity is archived');
        expect(asksTable()).toHaveLength(3);
    });
    it('a quantity is a whole number in range; ids are positive whole numbers', async () => {
        for (const quantity of [0, -1, 1.5, 100_000_001, '5', null]) {
            expect((await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, quantity })).statusCode, String(quantity)).toBe(400);
        }
        for (const bad of [{ catalogId: '601' }, { catalogId: 0 }, { placeId: null }]) {
            expect((await as(ID.qm, 'qm:ask_supply', { ...KIT_INPUT, ...bad })).statusCode).toBe(400);
        }
        expect((await as(ID.whManager, 'warehouse:ask_supply', { quantity: 5 })).statusCode).toBe(400);
    });
    it('a line already asked for answers in words, nothing written; once closed it can be asked again', async () => {
        const res = await as(ID.qm, 'qm:ask_supply', { catalogId: CAT.medkit, placeId: PLACE.bay, quantity: 3 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SUPPLY_ALREADY_ASKED' });
        expect(asksTable()).toHaveLength(3);
        expect(world.notifies).toEqual([]);
        await as(ID.qm, 'qm:close_supply', { askId: ASK.kit });
        expect((await as(ID.qm, 'qm:ask_supply', { catalogId: CAT.medkit, placeId: PLACE.bay, quantity: 3 })).statusCode).toBe(200);
    });
    it('no money: nothing here touches a treasury row', async () => {
        await as(ID.qm, 'qm:ask_supply', KIT_INPUT);
        const offered = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        await as(ID.qm, 'qm:receive_supply', { offerId: dataOf<{ offerId: string }>(offered).offerId });
        expect(world.fake.calls.filter((c) => /ledger|finance|treasury|account/i.test(c.table))).toEqual([]);
        expect(world.fake.rpcs.filter((r) => /ledger|finance/i.test(r.fn))).toEqual([]);
    });
});

describe('offering', () => {
    it("a member offers: the session's member whatever the payload says, one owed row to the store's managers less them, generic", async () => {
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5, memberId: ID.m2, member_id: ID.m2, status: 'received', received_by: ID.qm });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const row = offerOf(dataOf<{ offerId: string }>(res).offerId);
        expect(row).toMatchObject({ organization_id: ORG, ask_id: ASK.kit, member_id: ID.m1, quantity: 5 });
        expect(row.status).toBe('offered');
        expect(row.received_by ?? null).toBeNull();
        expect(owed()).toHaveLength(1);
        expect(owed()[0]).toMatchObject({ to: { permission: 'qm:manage' }, kind: 'action', category: 'work', source: SUPPLY_NOTICE_SOURCE, sourceId: row.id, type: 'logistics_supply_offer', link: 'logistics-short', excludeUserIds: [ID.m1] });
        expect(`${String(owed()[0].title)} ${String(owed()[0].body)}`).not.toMatch(/Medkit|Pilot|5/);
    });
    it("a commodity offer owes the warehouse's managers, never the quartermasters", async () => {
        const res = await as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 50 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(owed()[0]).toMatchObject({ to: { permission: 'warehouse:manage' } });
    });
    it('a member without the store\'s request permission is stopped at the map; a Client holding everything by the role id', async () => {
        expect((await as(ID.viewOnly, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 })).statusCode).toBe(403);
        expect((await as(ID.whView, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 })).statusCode).toBe(403);
        expect((await as(ID.client, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 })).statusCode).toBe(403);
        expect((await as(ID.whClient, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 })).statusCode).toBe(403);
    });
    it('a live kit suspension refuses the offer with its end date, on both stores, nothing written and nobody owed', async () => {
        const until = new Date(Date.now() + 86_400_000).toISOString();
        for (const who of [ID.m1, ID.whMember]) world.fake.tables.member_suspensions.push({ id: `s-${who}`, organization_id: ORG, user_id: who, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: until, lifted_at: null });
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({ code: 'SUSPENDED' });
        expect((await as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 })).statusCode).toBe(403);
        expect(offersTable()).toHaveLength(1);
        expect(owed()).toEqual([]);
    });
    it("another org's ask is the denial; a twin on the other store's ask is the denial", async () => {
        guarded(await as(ID.m1, 'qm:offer_supply', { askId: ASK.theirs, quantity: 5 }), 'authz.cross_org.denied');
        managesBoth(ID.m1);
        guarded(await as(ID.m1, 'warehouse:offer_supply', { askId: ASK.kit, quantity: 5 }), 'authz.denied');
        expect(offersTable()).toHaveLength(1);
    });
    it('a closed ask is refused in words', async () => {
        askRow(ASK.kit).status = 'closed';
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SUPPLY_ASK_CLOSED' });
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && c.verb === 'insert')).toEqual([]);
    });
    it("an archived place refuses the offer on both stores, in a member's words: nothing written, nobody owed", async () => {
        world.fake.tables.quartermaster_locations.find((p) => p.id === PLACE.bay)!.archived_at = '2026-11-01T00:00:00.000Z';
        const kit = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(kit.statusCode).toBe(409);
        expect(kit.body).toMatchObject({ code: 'SUPPLY_PLACE_ARCHIVED' });
        expect(JSON.stringify(kit.body)).not.toContain('Restore');
        const ore = await as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 });
        expect(ore.statusCode).toBe(409);
        expect(ore.body).toMatchObject({ code: 'SUPPLY_PLACE_ARCHIVED' });
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && c.verb === 'insert')).toEqual([]);
        expect(owed()).toEqual([]);
    });
    it('a place that could not be read takes no offer: a failed read is never a live place', async () => {
        world.fake.faults['quartermaster_locations:select'] = { code: 'XX000', message: 'boom' };
        expect((await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 })).statusCode).toBe(500);
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && c.verb === 'insert')).toEqual([]);
        expect(owed()).toEqual([]);
    });
    it('one live offer per member per ask, in words; withdrawn, they can offer again', async () => {
        const first = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        const again = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 7 });
        expect(again.statusCode).toBe(409);
        expect(again.body).toMatchObject({ code: 'SUPPLY_ALREADY_OFFERED' });
        expect(owed()).toHaveLength(1);
        await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: dataOf<{ offerId: string }>(first).offerId });
        expect((await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 7 })).statusCode).toBe(200);
    });
    it('an ask that closes between the look and the insert: the offer takes itself back, nobody owed, in words', async () => {
        justBefore('logistics_supply_offers', 'insert', () => { askRow(ASK.kit).status = 'closed'; });
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SUPPLY_ASK_CLOSED' });
        const row = offersTable().find((o) => o.ask_id === ASK.kit)!;
        expect(row.status).toBe('withdrawn');
        expect(owed()).toEqual([]);
    });
    it('a look again that fails also takes the offer back: an unsure offer never stands unowed', async () => {
        const from = world.fake.client.from;
        let reads = 0;
        world.fake.client.from = (t: string) => {
            if (t === 'logistics_supply_asks' && ++reads === 2) world.fake.faults['logistics_supply_asks:select'] = { code: 'XX000', message: 'boom' };
            return from(t);
        };
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(res.statusCode).toBe(500);
        expect(offersTable().find((o) => o.ask_id === ASK.kit)!.status).toBe('withdrawn');
        expect(owed()).toEqual([]);
    });
    it('a close landing between the look again and the owed row: the row is resolved at once, so no badge outlives the offer', async () => {
        world.beforeNotify = (input) => {
            if (input.kind !== 'action') return;
            for (const o of world.fake.tables.logistics_supply_offers) if (o.status === 'offered') o.status = 'declined';
        };
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        const offerId = dataOf<{ offerId: string }>(res).offerId;
        expect(owed()).toHaveLength(1);
        expect(resolvesOf(offerId)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'decided' } })]);
        world.beforeNotify = null;
        const live = await as(ID.m2, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        expect(live.statusCode, JSON.stringify(live.body)).toBe(200);
        expect(resolvesOf(dataOf<{ offerId: string }>(live).offerId)).toEqual([]);
    });

    it('an owed row that cannot be written leaves the offer standing (logged): a manager still reads it', async () => {
        const notifications = await import('../lib/db/notifications');
        const spy = vi.spyOn(notifications, 'notify').mockRejectedValueOnce(new Error('boom'));
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        spy.mockRestore();
        expect(res.statusCode).toBe(200);
        expect(offersTable().find((o) => o.ask_id === ASK.kit)!.member_id).toBe(ID.m1);
    });
});

describe('withdrawing', () => {
    it('their own: moved, the row resolved by them; a second press moves nothing and resolves nothing', async () => {
        seedOffer();
        const res = await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: OFFER.kit });
        expect(dataOf(res)).toEqual({ applied: true });
        expect(offerOf(OFFER.kit).status).toBe('withdrawn');
        expect(resolvesOf(OFFER.kit)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: ID.m1 }, scope: 'group' })]);
        expect(dataOf(await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: OFFER.kit }))).toEqual({ applied: false });
        expect(resolvesOf(OFFER.kit)).toHaveLength(1);
    });
    it("another member's offer is the denial, a quartermaster's too: nothing moves", async () => {
        seedOffer();
        guarded(await as(ID.m2, 'qm:withdraw_supply_offer', { offerId: OFFER.kit }), 'authz.denied');
        guarded(await as(ID.qm, 'qm:withdraw_supply_offer', { offerId: OFFER.kit }), 'authz.denied');
        expect(offerOf(OFFER.kit).status).toBe('offered');
        expect(resolvesOf(OFFER.kit)).toEqual([]);
    });
    it("another org's offer is the denial", async () => {
        guarded(await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: OFFER.theirs }), 'authz.cross_org.denied');
        expect(offerOf(OFFER.theirs).status).toBe('offered');
    });
    it('a malformed id is a bad request, never an audit line', async () => {
        expect((await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: 'nope' })).statusCode).toBe(400);
        expect(world.audits).toEqual([]);
    });
});

describe('receiving', () => {
    const INV = 540;
    const shelfLine = () => world.fake.tables.quartermaster_inventory.push({ id: INV, organization_id: ORG, catalog_id: CAT.medkit, custom_name: null, location_id: PLACE.bay, condition: 'pristine', is_archived: false });

    it('a commodity: the stock rises by the offer through a movement that says supply, the actor the manager; the row resolved, the member told', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        const res = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toEqual({ applied: true });
        expect(oreMoves()).toEqual([expect.objectContaining({ organization_id: ORG, stock_id: STOCK.ore, delta: 50, reason: 'supply', actor_user_id: ID.whManager })]);
        expect(offerOf(OFFER.ore)).toMatchObject({ status: 'received', received_by: ID.whManager });
        expect(resolvesOf(OFFER.ore)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: ID.whManager }, scope: 'group' })]);
        expect(told()).toHaveLength(1);
        expect(told()[0]).toMatchObject({ to: { users: [ID.whMember] }, kind: 'fyi', push: false, link: 'logistics' });
        expect(`${String(told()[0].title)} ${String(told()[0].body)}`).not.toMatch(/\d|Titanium/);
    });
    it('a kit line on the shelf: the same line rises, the movement says supply (never adjust)', async () => {
        shelfLine();
        seedOffer();
        const res = await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(kitMoves()).toEqual([expect.objectContaining({ inventory_id: INV, delta: 5, reason: 'supply', actor_user_id: ID.qm, organization_id: ORG })]);
        expect(world.fake.tables.quartermaster_inventory.filter((i) => i.catalog_id === CAT.medkit)).toHaveLength(1);
    });
    it('no line at that place yet: a new one, and its first movement says supply (never initial)', async () => {
        seedOffer();
        const res = await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const line = world.fake.tables.quartermaster_inventory.find((i) => i.catalog_id === CAT.medkit)!;
        expect(line).toMatchObject({ organization_id: ORG, location_id: PLACE.bay });
        expect(kitMoves()).toEqual([expect.objectContaining({ inventory_id: line.id, delta: 5, reason: 'supply' })]);
    });
    it('two presses together add once: the second answers applied false and resolves nothing more', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        const [a, b] = await Promise.all([
            as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore }),
            as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore }),
        ]);
        expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
        expect([dataOf<{ applied: boolean }>(a).applied, dataOf<{ applied: boolean }>(b).applied].sort()).toEqual([false, true]);
        expect(oreMoves()).toHaveLength(1);
        expect(resolvesOf(OFFER.ore)).toHaveLength(1);
    });
    it('the claim decides: another press landing between the read and the claim leaves this one nothing to add', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        justBefore('logistics_supply_offers', 'update', () => { offerOf(OFFER.ore).status = 'received'; });
        const res = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(dataOf(res)).toEqual({ applied: false });
        expect(oreMoves()).toEqual([]);
        expect(resolvesOf(OFFER.ore)).toEqual([]);
        expect(told()).toEqual([]);
    });
    it('a line that is full (075): the claim goes back and the manager reads why, not a passing failure', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        world.fake.faults['warehouse_movements:insert'] = { code: 'P0001', message: 'stock_line_full' };
        const res = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'STOCK_LINE_FULL' });
        expect(offerOf(OFFER.ore)).toMatchObject({ status: 'offered', received_by: null });
        expect(resolvesOf(OFFER.ore)).toEqual([]);
        expect(told()).toEqual([]);
    });
    it('a commodity add that fails: the claim goes back, the answer says so, the row stays owed; the next press lands once', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        world.fake.faults['warehouse_movements:insert'] = { code: 'XX000', message: 'boom' };
        const res = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SUPPLY_NOT_ADDED' });
        expect(JSON.stringify(res.body)).toContain('still waiting');
        expect(offerOf(OFFER.ore)).toMatchObject({ status: 'offered', received_by: null });
        expect(resolvesOf(OFFER.ore)).toEqual([]);
        expect(told()).toEqual([]);
        delete world.fake.faults['warehouse_movements:insert'];
        expect(dataOf(await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore }))).toEqual({ applied: true });
        expect(oreMoves()).toHaveLength(1);
    });
    it('a kit add that fails: the claim goes back too', async () => {
        shelfLine();
        seedOffer();
        world.fake.faults['quartermaster_inventory_movements:insert'] = { code: 'XX000', message: 'boom' };
        const res = await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit });
        expect(res.statusCode).toBe(409);
        expect(offerOf(OFFER.kit)).toMatchObject({ status: 'offered', received_by: null });
    });
    it('a read failing after the kit movement cannot add twice: the stock rose, so the press stands and the next adds nothing', async () => {
        shelfLine();
        seedOffer();
        justBefore('quartermaster_inventory_movements', 'insert', () => { world.fake.faults['quartermaster_inventory:select'] = { code: 'XX000', message: 'boom' }; });
        const first = await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit });
        expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
        expect(dataOf(first)).toEqual({ applied: true });
        delete world.fake.faults['quartermaster_inventory:select'];
        expect(dataOf(await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit }))).toEqual({ applied: false });
        expect(kitMoves().map((m) => m.delta)).toEqual([5]);
        expect(offerOf(OFFER.kit).status).toBe('received');
        expect(resolvesOf(OFFER.kit)).toHaveLength(1);
    });
    it('a new line whose movement fails: the claim goes back, and the next press adds once, on that line', async () => {
        seedOffer();
        world.fake.faults['quartermaster_inventory_movements:insert'] = { code: 'XX000', message: 'boom' };
        expect((await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit })).statusCode).toBe(409);
        expect(offerOf(OFFER.kit).status).toBe('offered');
        // The column's default, which the row store does not apply: the empty line is live, so the next press finds it.
        for (const i of world.fake.tables.quartermaster_inventory) i.is_archived ??= false;
        delete world.fake.faults['quartermaster_inventory_movements:insert'];
        expect(dataOf(await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit }))).toEqual({ applied: true });
        expect(kitMoves().map((m) => m.delta)).toEqual([5]);
        expect(world.fake.tables.quartermaster_inventory.filter((i) => i.catalog_id === CAT.medkit)).toHaveLength(1);
    });
    it('a place archived since: refused in its own words before anything is claimed', async () => {
        world.fake.tables.quartermaster_locations.find((p) => p.id === PLACE.bay)!.archived_at = '2026-11-01T00:00:00.000Z';
        seedOffer();
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        const kit = await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit });
        expect(JSON.stringify(kit.body)).toContain('Bay 3 is archived');
        const ore = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(JSON.stringify(ore.body)).toContain('Bay 3 is archived');
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && c.verb === 'update')).toEqual([]);
        expect(offerOf(OFFER.kit).status).toBe('offered');
    });
    it('a commodity archived since its ask: the offer and the receive are refused in words, and an archive during the claim lands nothing', async () => {
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50 });
        world.fake.tables.warehouse_catalog[0].archived_at = STAMP;
        const offer = await as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 });
        expect(offer.statusCode).toBe(409);
        expect(offer.body).toMatchObject({ code: 'SUPPLY_LINE_ARCHIVED' });
        const receive = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(receive.body).toMatchObject({ code: 'SUPPLY_LINE_ARCHIVED' });
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && c.verb !== 'select')).toEqual([]);
        world.fake.tables.warehouse_catalog[0].archived_at = null;
        justBefore('logistics_supply_offers', 'update', () => { world.fake.tables.warehouse_catalog[0].archived_at = STAMP; });
        const raced = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(raced.body).toMatchObject({ code: 'SUPPLY_NOT_ADDED' });
        expect(oreMoves()).toEqual([]);
        expect(offerOf(OFFER.ore)).toMatchObject({ status: 'offered', received_by: null });
    });
    it('an offer already decided moves nothing; an offer on a closed ask is refused in words', async () => {
        seedOffer({ status: 'declined', decline_reason: 'No' });
        expect(dataOf(await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.kit }))).toEqual({ applied: false });
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        askRow(ASK.ore).status = 'closed';
        const res = await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SUPPLY_ASK_CLOSED' });
        expect(oreMoves()).toEqual([]);
    });
    it("a member is stopped at the map; another org's offer and the other store's are denied", async () => {
        seedOffer();
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        expect((await as(ID.m2, 'qm:receive_supply', { offerId: OFFER.kit })).statusCode).toBe(403);
        guarded(await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.theirs }), 'authz.cross_org.denied');
        managesBoth(ID.qm);
        guarded(await as(ID.qm, 'qm:receive_supply', { offerId: OFFER.ore }), 'authz.denied');
        guarded(await as(ID.qm, 'warehouse:receive_supply', { offerId: OFFER.kit }), 'authz.denied');
        expect(offerOf(OFFER.ore).status).toBe('offered');
        expect(offerOf(OFFER.kit).status).toBe('offered');
    });
    it('the movement reason stays the server\'s: no client path can write supply', async () => {
        const adjust = await as(ID.whManager, 'warehouse:adjust_stock', { stockId: STOCK.ore, delta: 5, reason: 'supply' });
        expect(JSON.stringify(adjust.body)).toContain('Invalid adjustment reason');
        const made = await as(ID.qm, 'qm:create_inventory', { catalogId: CAT.medkit, locationId: PLACE.bay, initialQuantity: 3, movementReason: 'supply', opts: { movementReason: 'supply' } });
        expect(made.statusCode, JSON.stringify(made.body)).toBe(200);
        expect(kitMoves()).toEqual([expect.objectContaining({ reason: 'initial' })]);
    });
});

describe('declining', () => {
    it('a reason is required; the member told generically, the reason only behind the link', async () => {
        seedOffer();
        expect((await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit })).statusCode).toBe(400);
        expect((await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: '   ' })).statusCode).toBe(400);
        expect((await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: 'x'.repeat(301) })).statusCode).toBe(400);
        const res = await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: 'Too battered to use' });
        expect(dataOf(res)).toEqual({ applied: true });
        expect(offerOf(OFFER.kit)).toMatchObject({ status: 'declined', decline_reason: 'Too battered to use' });
        expect(resolvesOf(OFFER.kit)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: ID.qm } })]);
        expect(told()).toHaveLength(1);
        expect(told()[0]).toMatchObject({ to: { users: [ID.m1] }, push: false, link: 'logistics' });
        expect(JSON.stringify(told()[0])).not.toContain('battered');
    });
    it('a second press moves nothing and tells nobody again', async () => {
        seedOffer();
        await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: 'No' });
        expect(dataOf(await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: 'No again' }))).toEqual({ applied: false });
        expect(offerOf(OFFER.kit).decline_reason).toBe('No');
        expect(told()).toHaveLength(1);
    });
    it('a member is stopped at the map; the other store is denied', async () => {
        seedOffer();
        expect((await as(ID.m2, 'qm:decline_supply_offer', { offerId: OFFER.kit, reason: 'No' })).statusCode).toBe(403);
        managesBoth(ID.qm);
        guarded(await as(ID.qm, 'warehouse:decline_supply_offer', { offerId: OFFER.kit, reason: 'No' }), 'authz.denied');
        expect(offerOf(OFFER.kit).status).toBe('offered');
    });
});

describe('closing an ask', () => {
    it('its live offers close with it, each row resolved by the manager, each member told; a received offer and another ask stand', async () => {
        seedOffer();
        seedOffer({ id: OFFER.mate, member_id: ID.m2 });
        const done = seedOffer({ id: 'd0000000-0000-4000-8000-000000000004', member_id: ID.m3, status: 'received', received_by: ID.qm });
        const elsewhere = seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        const res = await as(ID.qm, 'qm:close_supply', { askId: ASK.kit });
        expect(dataOf(res)).toEqual({ applied: true, offersClosed: 2 });
        expect(askRow(ASK.kit)).toMatchObject({ status: 'closed', closed_by: ID.qm });
        expect(askRow(ASK.kit).closed_at).toBeTruthy();
        for (const id of [OFFER.kit, OFFER.mate]) {
            expect(offerOf(id).status).toBe('declined');
            expect(offerOf(id).decline_reason).toBeTruthy();
            expect(resolvesOf(id)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: ID.qm } })]);
        }
        expect(done.status).toBe('received');
        expect(elsewhere.status).toBe('offered');
        expect(resolvesOf(OFFER.ore)).toEqual([]);
        expect((told()[0].to as { users: number[] }).users.sort()).toEqual([ID.m1, ID.m2].sort());
    });
    it('a second press moves nothing', async () => {
        await as(ID.qm, 'qm:close_supply', { askId: ASK.kit });
        expect(dataOf(await as(ID.qm, 'qm:close_supply', { askId: ASK.kit }))).toEqual({ applied: false, offersClosed: 0 });
    });
    it('No live offer on a closed ask', async () => {
        const late = 'd0000000-0000-4000-8000-000000000005';
        justBefore('logistics_supply_asks', 'update', () => { seedOffer({ id: late, member_id: ID.m2 }); });
        expect(dataOf(await as(ID.qm, 'qm:close_supply', { askId: ASK.kit }))).toMatchObject({ applied: true, offersClosed: 1 });
        expect(offerOf(late).status).toBe('declined');
        expect(resolvesOf(late)).toHaveLength(1);
    });
    it('a fails leaves the ask open, so the next press finds it', async () => {
        seedOffer();
        world.fake.faults['logistics_supply_offers:update'] = { code: 'XX000', message: 'boom' };
        expect((await as(ID.qm, 'qm:close_supply', { askId: ASK.kit })).statusCode).toBe(500);
        expect(askRow(ASK.kit).status).toBe('open');
        delete world.fake.faults['logistics_supply_offers:update'];
        expect(dataOf(await as(ID.qm, 'qm:close_supply', { askId: ASK.kit }))).toMatchObject({ applied: true });
    });
    it("a member is stopped at the map; another org's and the other store's are denied", async () => {
        expect((await as(ID.m1, 'qm:close_supply', { askId: ASK.kit })).statusCode).toBe(403);
        guarded(await as(ID.qm, 'qm:close_supply', { askId: ASK.theirs }), 'authz.cross_org.denied');
        managesBoth(ID.qm);
        guarded(await as(ID.qm, 'qm:close_supply', { askId: ASK.ore }), 'authz.denied');
        expect(askRow(ASK.theirs).status).toBe('open');
        expect(askRow(ASK.ore).status).toBe('open');
    });
});

describe('an era starts', () => {
    it('every open ask of this org closes in both stores, each live offer with it, resolved system:era, the offerers told; another org untouched', async () => {
        seedOffer();
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        const res = await startEra();
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ supplyAsksClosed: 2, supplyOfferers: expect.arrayContaining([ID.m1, ID.whMember]) });
        expect(askRow(ASK.kit)).toMatchObject({ status: 'closed', closed_by: ID.keeper });
        expect(askRow(ASK.ore)).toMatchObject({ status: 'closed', closed_by: ID.keeper });
        for (const id of [OFFER.kit, OFFER.ore]) {
            expect(offerOf(id).status).toBe('declined');
            expect(offerOf(id).decline_reason).toBe('A new era began.');
            expect(resolvesOf(id)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'era' } })]);
        }
        expect(askRow(ASK.theirs).status).toBe('open');
        expect(offerOf(OFFER.theirs).status).toBe('offered');
        expect(told()).toHaveLength(1);
        expect((told()[0].to as { users: number[] }).users.sort()).toEqual([ID.m1, ID.whMember].sort());
        expect(told()[0]).toMatchObject({ link: 'logistics', push: false });
    });
    it('an era whose close failed still started; the ask stands with its offers live, for a manager to close', async () => {
        seedOffer();
        world.fake.faults['logistics_supply_offers:update'] = { code: 'XX000', message: 'boom' };
        const res = await startEra();
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ supplyAsksClosed: 0, supplyOfferers: [], number: 2 });
        expect(askRow(ASK.kit).status).toBe('open');
        expect(offerOf(OFFER.kit).status).toBe('offered');
    });
});

describe('a member gone', () => {
    it('their live offers close, resolved system:member_gone; another member\'s, a decided one and the ask itself stand', async () => {
        seedOffer();
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.m1 });
        const mate = seedOffer({ id: OFFER.mate, member_id: ID.m2 });
        const done = seedOffer({ id: 'd0000000-0000-4000-8000-000000000006', member_id: ID.m1, status: 'received', received_by: ID.qm });
        expect(await logisticsMemberGone(ORG, ID.m1)).toEqual({ unitAsksClosed: 0, supplyOffersClosed: 2 });
        expect(offerOf(OFFER.kit)).toMatchObject({ status: 'withdrawn', decline_reason: null });
        expect(offerOf(OFFER.ore).status).toBe('withdrawn');
        for (const id of [OFFER.kit, OFFER.ore]) expect(resolvesOf(id)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'member_gone' } })]);
        expect(mate.status).toBe('offered');
        expect(done.status).toBe('received');
        expect(askRow(ASK.kit).status).toBe('open');
        expect(resolvesOf(OFFER.mate)).toEqual([]);
    });
    it('an ask the leaver filed stands: it is the org\'s, not theirs', async () => {
        await logisticsMemberGone(ORG, ID.qm);
        expect(askRow(ASK.kit).status).toBe('open');
    });
    it('one close failing never stops the other, and the failure is still the site\'s to log', async () => {
        seedOffer();
        world.fake.faults['qm_unit_asks:select'] = { code: 'XX000', message: 'boom' };
        await expect(logisticsMemberGone(ORG, ID.m1)).rejects.toThrow();
        expect(offerOf(OFFER.kit).status).toBe('withdrawn');
        expect(resolvesOf(OFFER.kit)).toHaveLength(1);
    });
});

describe('the line deleted: the key CASCADEs, so the rows resolve before it goes', () => {
    const cascadeAt = (table: string) => { justBefore(table, 'delete', () => { world.order.push(`delete:${table}`); }); };
    it('a stock line: the offer closes and resolves system:line_deleted before the row goes, its member told', async () => {
        const ask = oreAsk({ id: ASK.gone, warehouse_stock_id: STOCK.spare });
        asksTable().push(ask);
        seedOffer({ id: OFFER.ore, ask_id: ASK.gone, member_id: ID.whMember });
        cascadeAt('warehouse_stock');
        const res = await as(ID.whManager, 'warehouse:delete_stock', { stockId: STOCK.spare });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(world.order).toEqual([`resolve:${OFFER.ore}`, 'delete:warehouse_stock']);
        expect(resolvesOf(OFFER.ore)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'line_deleted' } })]);
        expect(ask.status).toBe('closed');
        expect(told()[0]).toMatchObject({ to: { users: [ID.whMember] } });
    });
    it('a failed resolve stops the delete with the offer live and the ask open, so its next press finds it', async () => {
        const ask = oreAsk({ id: ASK.gone, warehouse_stock_id: STOCK.spare });
        asksTable().push(ask);
        const offer = seedOffer({ id: OFFER.ore, ask_id: ASK.gone, member_id: ID.whMember });
        world.resolveFails = true;
        expect((await as(ID.whManager, 'warehouse:delete_stock', { stockId: STOCK.spare })).statusCode).toBe(500);
        expect(world.fake.tables.warehouse_stock.some((s) => s.id === STOCK.spare)).toBe(true);
        expect(offer.status).toBe('offered');
        expect(ask.status).toBe('open');
        world.resolveFails = false;
        expect((await as(ID.whManager, 'warehouse:delete_stock', { stockId: STOCK.spare })).statusCode).toBe(200);
        expect(offer.status).toBe('declined');
    });
    it('a stock line a delete refuses keeps its ask: the close comes after every refusal', async () => {
        const ask = oreAsk({ id: ASK.gone, warehouse_stock_id: STOCK.spare });
        asksTable().push(ask);
        world.fake.tables.warehouse_movements.push({ id: 'm-1', organization_id: ORG, stock_id: STOCK.spare, delta: 1, reason: 'initial' });
        expect((await as(ID.whManager, 'warehouse:delete_stock', { stockId: STOCK.spare })).statusCode).not.toBe(200);
        expect(ask.status).toBe('open');
    });
    it('a commodity with its empty lines: each line\'s ask closes before the lines go', async () => {
        const line = 902;
        world.fake.tables.warehouse_catalog.push({ id: line, organization_id: ORG, name: 'Copper', unit: 'SCU' });
        world.fake.tables.warehouse_stock.push({ id: 804, organization_id: ORG, catalog_id: line, location_id: PLACE.bay });
        const ask = oreAsk({ id: ASK.gone, warehouse_stock_id: 804 });
        asksTable().push(ask);
        seedOffer({ id: OFFER.ore, ask_id: ASK.gone, member_id: ID.whMember });
        cascadeAt('warehouse_stock');
        managesBoth(ID.whManager);
        world.users[ID.whManager].permissions = [...(world.users[ID.whManager].permissions as string[]), 'warehouse:admin'];
        const res = await as(ID.whManager, 'warehouse:delete_catalog_item', { catalogId: line });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(world.order).toEqual([`resolve:${OFFER.ore}`, 'delete:warehouse_stock']);
        expect(ask.status).toBe('closed');
    });
    it('a catalogue item: the same, before the row goes', async () => {
        seedOffer();
        cascadeAt('quartermaster_catalog');
        const res = await as(ID.qmAdmin, 'qm:delete_catalog_item', { catalogId: CAT.medkit });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(world.order).toEqual([`resolve:${OFFER.kit}`, 'delete:quartermaster_catalog']);
        expect(askRow(ASK.kit).status).toBe('closed');
    });
    it('a delete press on a row it would not delete (a platform row) closes nothing', async () => {
        const ask = kitAsk({ id: ASK.gone, qm_catalog_id: CAT.platform });
        asksTable().push(ask);
        await as(ID.qmAdmin, 'qm:delete_catalog_item', { catalogId: CAT.platform });
        expect(ask.status).toBe('open');
    });
    it('a platform item deleted or merged: every org\'s open asks on it close first, each in its own org', async () => {
        const mine = kitAsk({ id: ASK.gone, qm_catalog_id: CAT.platform });
        const theirAskId = 'c0000000-0000-4000-8000-00000000000b';
        const theirs = kitAsk({ id: theirAskId, organization_id: OTHER_ORG, qm_catalog_id: CAT.platform, location_id: PLACE.theirs });
        asksTable().push(mine, theirs);
        seedOffer({ id: OFFER.mate, ask_id: ASK.gone });
        const theirOffer = 'd0000000-0000-4000-8000-000000000007';
        seedOffer({ id: theirOffer, organization_id: OTHER_ORG, ask_id: theirAskId, member_id: ID.ownMember });
        await deletePlatformItem(CAT.platform);
        expect(mine.status).toBe('closed');
        expect(theirs.status).toBe('closed');
        expect(resolvesOf(OFFER.mate)).toEqual([expect.objectContaining({ organizationId: ORG })]);
        expect(resolvesOf(theirOffer)).toEqual([expect.objectContaining({ organizationId: OTHER_ORG })]);
        expect(askRow(ASK.kit).status).toBe('open');
    });
    it('a merge closes the going item\'s asks before anything moves; a failed resolve stops it with nothing moved', async () => {
        world.fake.tables.quartermaster_catalog.push({ id: 604, organization_id: null, name: 'Platform Rifle Mk2', source: 'platform' });
        const ask = kitAsk({ id: ASK.gone, qm_catalog_id: CAT.platform });
        asksTable().push(ask);
        seedOffer({ id: OFFER.mate, ask_id: ASK.gone });
        world.resolveFails = true;
        await expect(mergePlatformItems(604, CAT.platform)).rejects.toThrow();
        expect(world.fake.tables.quartermaster_catalog.some((c) => c.id === CAT.platform)).toBe(true);
        expect(ask.status).toBe('open');
        world.resolveFails = false;
        await mergePlatformItems(604, CAT.platform);
        expect(ask.status).toBe('closed');
        expect(world.fake.tables.quartermaster_catalog.some((c) => c.id === CAT.platform)).toBe(false);
    });
});

describe('the commodity archived: it leaves the rebuild list, so nobody is still asked for it', () => {
    const mayArchive = () => { world.users[ID.whManager].permissions = [...(world.users[ID.whManager].permissions as string[]), 'warehouse:admin']; };
    const archive = (flag = true) => as(ID.whManager, 'warehouse:archive_catalog_item', { catalogId: LINE.titanium, archive: flag });
    const line = () => world.fake.tables.warehouse_catalog.find((l) => l.id === LINE.titanium)!;
    const offerOre = () => seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });

    it('its ask closes first, the live offer declined with the words why, resolved system:line_archived, the member told; the kit ask stands', async () => {
        mayArchive();
        const offer = offerOre();
        const res = await archive();
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(line().archived_at).toEqual(expect.any(String));
        expect(askRow(ASK.ore)).toMatchObject({ status: 'closed', closed_by: null });
        expect(offer.status).toBe('declined');
        expect(offer.decline_reason).toBe('What the org asked for left the stores.');
        expect(resolvesOf(OFFER.ore)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'line_archived' } })]);
        expect(told()[0]).toMatchObject({ to: { users: [ID.whMember] } });
        expect(askRow(ASK.kit).status).toBe('open');
    });
    it('after it, no offer and no stock: the next offer is refused, and the old offer has nothing to add', async () => {
        mayArchive();
        offerOre();
        await archive();
        expect((await as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 })).body).toMatchObject({ code: 'SUPPLY_ASK_CLOSED' });
        expect(dataOf(await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore }))).toEqual({ applied: false });
        expect(oreMoves()).toEqual([]);
    });
    it('a failed resolve stops the archive with the line live, the offer live and the ask open, so its next press finds it', async () => {
        mayArchive();
        const offer = offerOre();
        world.resolveFails = true;
        expect((await archive()).statusCode).toBe(500);
        expect(line().archived_at ?? null).toBeNull();
        expect(offer.status).toBe('offered');
        expect(askRow(ASK.ore).status).toBe('open');
        world.resolveFails = false;
        expect((await archive()).statusCode).toBe(200);
        expect(line().archived_at).toEqual(expect.any(String));
        expect(offer.status).toBe('declined');
    });
    it('a restore closes nothing and reopens nothing: a manager asks again', async () => {
        mayArchive();
        expect((await archive(false)).statusCode).toBe(200);
        expect(askRow(ASK.ore).status).toBe('open');
        await archive();
        expect(askRow(ASK.ore).status).toBe('closed');
        expect((await archive(false)).statusCode).toBe(200);
        expect(line().archived_at).toBeNull();
        expect(askRow(ASK.ore).status).toBe('closed');
    });
    it("another org's line closes nothing here", async () => {
        mayArchive();
        const res = await as(ID.whManager, 'warehouse:archive_catalog_item', { catalogId: 951, archive: true });
        // Another org's line is the one 404 now.
        expect(res.statusCode, JSON.stringify(res.body)).toBe(404);
        expect(askRow(ASK.ore).status).toBe('open');
        expect(askRow(ASK.theirs).status).toBe('open');
    });

    describe('through the catalogue import', () => {
        const row = (archived: boolean) => ({ name: 'Titanium', category: 'ore', unit: 'SCU', archived });
        const importing = (archived: boolean) => as(ID.whManager, 'warehouse:import_catalog', { items: [row(archived)], offset: 0, limit: 10 });

        it('an import that archives a line closes its asks too', async () => {
            mayArchive();
            const offer = offerOre();
            const res = await importing(true);
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(line().archived_at).toEqual(expect.any(String));
            expect(askRow(ASK.ore).status).toBe('closed');
            expect(offer.status).toBe('declined');
        });
        it('a failed close lands in that row\'s errors, the line unarchived and the ask open', async () => {
            mayArchive();
            offerOre();
            world.resolveFails = true;
            const res = await importing(true);
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(dataOf<{ errors: unknown[] }>(res).errors).toHaveLength(1);
            expect(line().archived_at ?? null).toBeNull();
            expect(askRow(ASK.ore).status).toBe('open');
        });
        it('a row left live closes nothing; nor does one already archived', async () => {
            mayArchive();
            await importing(false);
            expect(askRow(ASK.ore).status).toBe('open');
            line().archived_at = STAMP;
            await importing(true);
            expect(askRow(ASK.ore).status).toBe('open');
        });
    });
});

describe('every path out of offered resolves the owed row (the pair test)', () => {
    type Path = [string, (offerId: string) => Promise<unknown>, string, (() => ReturnType<typeof as>)?];
    const PATHS: Path[] = [
        ['received', (offerId) => as(ID.qm, 'qm:receive_supply', { offerId }), 'received'],
        ['declined', (offerId) => as(ID.qm, 'qm:decline_supply_offer', { offerId, reason: 'No' }), 'declined'],
        ['withdrawn by its member', (offerId) => as(ID.m1, 'qm:withdraw_supply_offer', { offerId }), 'withdrawn'],
        ['the ask closed', () => as(ID.qm, 'qm:close_supply', { askId: ASK.kit }), 'declined'],
        ['the era', () => startEra(), 'declined'],
        ['the member gone', () => logisticsMemberGone(ORG, ID.m1), 'withdrawn'],
        ['the catalogue row deleted', () => as(ID.qmAdmin, 'qm:delete_catalog_item', { catalogId: CAT.medkit }), 'declined'],
        ['the commodity archived', () => {
            world.users[ID.whManager].permissions = [...(world.users[ID.whManager].permissions as string[]), 'warehouse:admin'];
            return as(ID.whManager, 'warehouse:archive_catalog_item', { catalogId: LINE.titanium, archive: true });
        }, 'declined', () => as(ID.whMember, 'warehouse:offer_supply', { askId: ASK.ore, quantity: 5 })],
    ];
    it.each(PATHS)('%s', async (_name, press, ends, start) => {
        const res = await (start ? start() : as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 }));
        const offerId = dataOf<{ offerId: string }>(res).offerId;
        expect(owed().filter((n) => n.sourceId === offerId)).toHaveLength(1);
        await press(offerId);
        expect(offerOf(offerId).status).toBe(ends);
        expect(resolvesOf(offerId)).toHaveLength(1);
        expect(resolvesOf(offerId)[0]).toMatchObject({ organizationId: ORG, scope: 'group' });
    });
});

describe('Every statement on these rows names the org', () => {
    it('a whole life of an ask, across both stores, a foreign press, an era and a member gone: no statement without the org', async () => {
        const res = await as(ID.m1, 'qm:offer_supply', { askId: ASK.kit, quantity: 5 });
        const offerId = dataOf<{ offerId: string }>(res).offerId;
        seedOffer({ id: OFFER.mate, member_id: ID.m2 });
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember });
        await as(ID.m1, 'qm:withdraw_supply_offer', { offerId: OFFER.theirs });
        await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.spare, quantity: 9 });
        await as(ID.whManager, 'warehouse:ask_supply', { stockId: STOCK.theirs, quantity: 9 });
        await supplyRead(ID.qm, 'kit');
        await supplyRead(ID.whManager, 'commodity');
        await as(ID.qm, 'qm:decline_supply_offer', { offerId: OFFER.mate, reason: 'No' });
        await as(ID.whManager, 'warehouse:receive_supply', { offerId: OFFER.ore });
        await as(ID.qm, 'qm:close_supply', { askId: ASK.kit });
        await startEra();
        await logisticsMemberGone(ORG, ID.m1);
        expect(offerOf(offerId).status).not.toBe('offered');
        const tables = ['logistics_supply_asks', 'logistics_supply_offers', 'warehouse_stock', 'warehouse_movements'];
        const unscoped = world.fake.calls.filter((c) => tables.includes(c.table)).filter((c) => {
            if (c.verb === 'insert') return (c.rows ?? []).some((r) => r.organization_id !== ORG);
            return !c.filters.some((f) => f.op === 'eq' && f.col === 'organization_id' && f.val === ORG);
        });
        expect(unscoped.map((c) => `${c.verb} ${c.table}`)).toEqual([]);
    });
    it('a member gone never reaches a row of the same id in another org', async () => {
        const row = seedOffer({ id: 'd0000000-0000-4000-8000-000000000008', organization_id: OTHER_ORG, ask_id: ASK.theirs, member_id: ID.m1 });
        await logisticsMemberGone(ORG, ID.m1);
        expect(row.status).toBe('offered');
        expect(resolvesOf(row.id as string)).toEqual([]);
    });
});

describe('the read', () => {
    const withOffers = () => {
        seedOffer();
        seedOffer({ id: OFFER.mate, member_id: ID.m2, quantity: 7, member: { id: ID.m2, name: 'Pilot Two', avatar_url: null, rsi_handle: 'two' } });
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, member_id: ID.whMember, quantity: 50, member: { id: ID.whMember, name: 'Ware Member', avatar_url: null, rsi_handle: 'ware' } });
    };
    it('a manager reads the store\'s open asks with their live offers', async () => {
        withOffers();
        const list = await supplyRead(ID.qm, 'kit');
        expect(list.kind).toBe('kit');
        expect(list.asks).toHaveLength(1);
        expect(list.asks[0]).toMatchObject({ id: ASK.kit, store: 'kit', itemName: 'Medkit', placeName: 'Bay 3', placeId: PLACE.bay, catalogId: CAT.medkit, stockId: null, unit: null, quantityWanted: 20, myOffer: null });
        expect(list.asks[0].offers?.map((o) => [o.id, o.memberId, o.quantity])).toEqual([[OFFER.kit, ID.m1, 5], [OFFER.mate, ID.m2, 7]]);
        expect(list.asks[0].offers?.[0].member?.name).toBe('Pilot One');
        expect(list.meta).toMatchObject({ returned: 1, saturated: false });
        expect(list.offersMeta).toMatchObject({ returned: 2, saturated: false });
    });
    it('a commodity ask reads through its stock line: name, unit, place', async () => {
        withOffers();
        const list = await supplyRead(ID.whManager, 'commodity');
        expect(list.asks).toHaveLength(1);
        expect(list.asks[0]).toMatchObject({ id: ASK.ore, store: 'commodity', itemName: 'Titanium', unit: 'SCU', placeName: 'Bay 3', placeId: PLACE.bay, stockId: STOCK.ore, catalogId: null, quantityWanted: 500 });
    });
    it("a member reads what is asked and only their own: no offers key, no other member's offer, name or quantity anywhere", async () => {
        withOffers();
        const list = await supplyRead(ID.m1, 'kit');
        expect('offers' in list.asks[0]).toBe(false);
        expect('offersMeta' in list).toBe(false);
        expect(list.asks[0].myOffer).toEqual({ id: OFFER.kit, quantity: 5 });
        const body = JSON.stringify(list);
        expect(body).not.toContain('Pilot Two');
        expect(body).not.toContain(OFFER.mate);
        // Nothing even selected the other members' rows for this viewer.
        expect(world.fake.calls.filter((c) => c.table === 'logistics_supply_offers' && !c.filters.some((f) => f.col === 'member_id' && f.val === ID.m1))).toEqual([]);
    });
    it('the kit manager manages kit alone: reading commodity as a viewer carries no offers', async () => {
        withOffers();
        world.users[ID.qm].permissions = [...(world.users[ID.qm].permissions as string[]), 'warehouse:view'];
        const list = await supplyRead(ID.qm, 'commodity');
        expect('offers' in list.asks[0]).toBe(false);
    });
    it('each kind on its own permission: kit qm:view, commodity warehouse:view', async () => {
        expect((await read(ID.whMember, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(403);
        expect((await read(ID.m1, { subset: 'logistics_supply', kind: 'commodity' })).statusCode).toBe(403);
        expect((await read(ID.keeper, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(403);
    });
    it('each kind with its own module; the Logistics parent off refuses both', async () => {
        world.off = ['warehouse'];
        expect((await read(ID.whManager, { subset: 'logistics_supply', kind: 'commodity' })).statusCode).toBe(403);
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(200);
        world.off = ['quartermaster'];
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(403);
        world.off = ['logistics'];
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(403);
    });
    it('a Client holding everything is refused by the role id', async () => {
        expect((await read(ID.whClient, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(403);
        expect((await read(ID.whClient, { subset: 'logistics_supply', kind: 'commodity' })).statusCode).toBe(403);
    });
    it('a kind that is neither is a bad request', async () => {
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'both' })).statusCode).toBe(400);
        expect((await read(ID.qm, { subset: 'logistics_supply' })).statusCode).toBe(400);
    });
    it("another org's asks and offers never appear; a closed ask leaves the list", async () => {
        withOffers();
        askRow(ASK.kit).status = 'closed';
        const list = await supplyRead(ID.qm, 'kit');
        expect(list.asks).toEqual([]);
        expect(JSON.stringify(list)).not.toContain(ASK.theirs);
    });
    it('a decline\'s words live in the member\'s own list, this store\'s only, never a withdrawal', async () => {
        seedOffer({ status: 'declined', decline_reason: 'Too battered', updated_at: '2026-11-05T12:00:00.000Z' });
        seedOffer({ id: OFFER.mate, status: 'withdrawn' });
        seedOffer({ id: OFFER.ore, ask_id: ASK.ore, status: 'received', received_by: ID.whManager });
        const list = await supplyRead(ID.m1, 'kit');
        expect(list.mine).toEqual([expect.objectContaining({ id: OFFER.kit, askId: ASK.kit, itemName: 'Medkit', placeName: 'Bay 3', quantity: 5, status: 'declined', declineReason: 'Too battered' })]);
    });
    it('a failed read fails: never "the org is asking for nothing"', async () => {
        world.fake.faults['logistics_supply_asks:select'] = { code: 'XX000', message: 'boom' };
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(500);
    });
    it('a failed offers read fails the same way: never a manager told nobody offered', async () => {
        seedOffer();
        world.fake.faults['logistics_supply_offers:select'] = { code: 'XX000', message: 'boom' };
        expect((await read(ID.qm, { subset: 'logistics_supply', kind: 'kit' })).statusCode).toBe(500);
    });
    it('windows that fill say so', async () => {
        const { SUPPLY_ASK_CAP } = await import('../lib/logistics/rules');
        for (let i = 0; i < SUPPLY_ASK_CAP; i++) asksTable().push(kitAsk({ id: `c1000000-0000-4000-8000-${String(i).padStart(12, '0')}`, qm_catalog_id: 7000 + i }));
        const list = await supplyRead(ID.qm, 'kit');
        expect(list.asks).toHaveLength(SUPPLY_ASK_CAP);
        expect(list.meta).toMatchObject({ cap: SUPPLY_ASK_CAP, saturated: true });
    });
});

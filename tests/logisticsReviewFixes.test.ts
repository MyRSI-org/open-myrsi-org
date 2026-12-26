import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// The review's findings, each against the REAL lib/db code over the row-store fake
// (tests/fixtures/placesFakeDb.ts). Each block names its finding; the deletes refuse in words BEFORE any
// write; a malformed `expected` is a 400 05 "below level" is one rule; the item's held total at the place,
// every condition (logistics_short's) 02 putting a stock-linked listing back on sale runs the level and
// Warehouse checks 03 the nav reads the Logistics parent the way the server does 09 the ledger names the
// member kit went to (an issue or a return) 10 an operation that could not be read is "unknown", never
// "restricted" 11 a part approval's reason is never shown as a denial
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/structureMeets.js', () => ({ clientRoleIdOf: async () => 1 }));

const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');
const eras = await import('../lib/db/eras');
const record = await import('../lib/db/qRecord');
const kitOps = await import('../lib/db/kitOps');
const ledger = await import('../lib/db/logisticsLedger');
const market = await import('../lib/db/marketplace');
const common = await import('../lib/db/common');
const { visibleNav } = await import('../lib/navManifest');
const { canOpenView } = await import('../lib/viewGates');
const { RenderableDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OP = '33333333-3333-4333-8333-333333333333';
const ACTOR = 42;
const MEMBER = 7;
const PAST = '2026-09-01T00:00:00.000Z';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const caught = async (p: Promise<unknown>): Promise<Error> => { try { await p; } catch (e) { return e as Error; } throw new Error('expected a refusal'); };
function issuance(id: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, quantity: 1, status: 'requested',
        requested_at: PAST, issued_at: null, due_back_at: null, returned_at: null, decline_reason: null, declined_at: null,
        chase_count: 0, last_chased_at: null, created_at: PAST, updated_at: PAST, operation_uuid: null, ...over,
    };
}

beforeEach(() => {
    h.db.reset();
    common.invalidateFeatureCache(ORG);
    seed('users', [
        { id: ACTOR, organization_id: ORG, name: 'Quartermaster', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 3 },
        { id: MEMBER, organization_id: ORG, name: 'M. Sovik', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 },
    ]);
    seed('quartermaster_locations', [{ id: 1, organization_id: ORG, name: 'Hangar', archived_at: null }]);
    seed('quartermaster_inventory', [
        { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'pristine' },
    ]);
    seed('quartermaster_catalog', [
        { id: 500, organization_id: ORG, name: 'P4-AR', category: 'weapon', source: 'custom' },
        { id: 600, organization_id: null, name: 'Keep', category: 'weapon', source: 'platform' },
        { id: 601, organization_id: null, name: 'Merge me', category: 'weapon', source: 'platform' },
    ]);
    seed('operations', [{ id: OP, organization_id: ORG, name: 'Restricted Op', owner_id: 1, clearance_level: 5, scheduled_start: null }]);
    seed('operation_limiting_markers', []);
});

// ---------------------------------------------------------------------------
describe('An undo onto a place or kit line archived since the era is refused in words', () => {
    it('era_lines_archived is a 409 ERA_LINES_ARCHIVED, not the "only the newest era" refusal', async () => {
        seed('org_eras', [{ id: 11, organization_id: ORG, number: 2 }]);
        h.db.rpcAnswer = (name) => (name === 'logistics_undo_era' ? { data: null, error: { code: 'P0001', message: 'era_lines_archived' } } : undefined);
        const e = await caught(eras.undoEra(ORG, ACTOR, { eraId: 11, phrase: 'UNDO ERA 2' }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'ERA_LINES_ARCHIVED', httpStatus: 409 });
        expect(e.message).toBe('A place or kit line this era emptied has been archived since. Restore it, then undo the era.');
    });
});

// ---------------------------------------------------------------------------
describe('A stock level names a catalogue item', () => {
    it('the org delete refuses in words BEFORE any write when a level names the item; without one it deletes', async () => {
        seed('quartermaster_levels', [{ id: 1, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, min_level: 10 }]);
        const e = await caught(qm.deleteCatalogItem(ORG, 500));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'ITEM_HAS_LEVELS', httpStatus: 409, clientData: { levels: 1 } });
        expect(e.message).toBe('A stock level is kept of this item at 1 place. Clear its levels first, then delete it.');
        expect(h.db.writes()).toEqual([]);
        expect(h.db.tables.quartermaster_inventory[0].catalog_id).toBe(500);
        h.db.tables.quartermaster_levels = [];
        await qm.deleteCatalogItem(ORG, 500);
        expect(h.db.tables.quartermaster_catalog.map((c) => c.id)).toEqual([600, 601]);
    });

    it('another org\'s level never blocks an org\'s own delete', async () => {
        seed('quartermaster_levels', [{ id: 1, organization_id: OTHER, location_id: 9, catalog_id: 500, custom_name: null, min_level: 10 }]);
        await qm.deleteCatalogItem(ORG, 500);
        expect(h.db.tables.quartermaster_catalog.map((c) => c.id)).toEqual([600, 601]);
    });

    it('the platform delete refuses in words when any org keeps a level of the item, before deleting', async () => {
        seed('quartermaster_inventory', []);
        seed('quartermaster_levels', [{ id: 1, organization_id: OTHER, location_id: 9, catalog_id: 601, custom_name: null, min_level: 3 }]);
        await expect(qm.deletePlatformItem(601)).rejects.toThrow('Cannot delete: 1 stock level(s) name this item. Use merge to move them first.');
        expect(h.db.writes()).toEqual([]);
    });

    it('a merge moves the levels to the item kept first; where an org kept both at one place, the kept item\'s stands', async () => {
        seed('quartermaster_inventory', [{ id: 81, organization_id: OTHER, location_id: 9, catalog_id: 601, custom_name: null, is_archived: false, condition: 'pristine' }]);
        seed('quartermaster_levels', [
            { id: 1, organization_id: ORG, location_id: 1, catalog_id: 601, custom_name: null, min_level: 4 },
            { id: 2, organization_id: OTHER, location_id: 9, catalog_id: 601, custom_name: null, min_level: 5 },
            { id: 3, organization_id: OTHER, location_id: 9, catalog_id: 600, custom_name: null, min_level: 8 },
        ]);
        await expect(qm.mergePlatformItems(600, 601)).resolves.toEqual({ merged: true });
        expect(h.db.tables.quartermaster_levels.map((l) => [l.id, l.catalog_id, l.min_level])).toEqual([[1, 600, 4], [3, 600, 8]]);
        expect(h.db.tables.quartermaster_inventory[0].catalog_id).toBe(600);
        expect(h.db.tables.quartermaster_catalog.map((c) => c.id)).toEqual([500, 600]);
        // The levels moved before the inventory did (a failed level move re-points nothing).
        const order = h.db.writes().map((w) => w.table);
        expect(order.indexOf('quartermaster_levels')).toBeLessThan(order.indexOf('quartermaster_inventory'));
    });
});

// ---------------------------------------------------------------------------
describe('The operation named on kit, per viewer', () => {
    const QM = { id: ACTOR, permissions: ['qm:manage'] };
    const CLEARED = { id: ACTOR, permissions: ['qm:manage', 'operations:view'], clearanceLevel: { level: 9 } };

    it('a viewer the op gate refuses gets the kit with the op withheld; a cleared viewer keeps it', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP }), issuance(32)]);
        const rows = await qm.listIssuances(ORG, { limit: 10 });
        const hidden = await kitOps.withholdKitOps(ORG, QM, rows);
        expect(hidden.find((i) => i.id === 31)).toMatchObject({ operationId: null, operationWithheld: true });
        expect(hidden.find((i) => i.id === 32)).toMatchObject({ operationId: null });
        expect(hidden.find((i) => i.id === 32)).not.toHaveProperty('operationWithheld');
        expect(JSON.stringify(hidden)).not.toContain(OP);
        const lowClearance = await kitOps.withholdKitOps(ORG, { ...CLEARED, clearanceLevel: { level: 1 } }, rows);
        expect(JSON.stringify(lowClearance)).not.toContain(OP);
        const shown = await kitOps.withholdKitOps(ORG, CLEARED, rows);
        expect(shown.find((i) => i.id === 31)).toMatchObject({ operationId: OP });
    });

    it('every boundary helper withholds: the record, the overdue list, the overview, one issuance, an own-kit read', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP, status: 'active' })]);
        const [i] = await qm.listIssuances(ORG, { limit: 10 });
        const rec = await kitOps.withholdQRecord(ORG, QM, {
            subject: { id: MEMBER, name: 'M', avatarUrl: null, joinedAt: null }, counts: { state: 'unavailable' },
            holding: { state: 'ok', data: [i] }, history: { state: 'ok', data: { rows: [i], next: null } }, eras: { state: 'unavailable' },
        });
        const over = await kitOps.withholdOverdue(ORG, QM, { rows: [i], total: 1 });
        const view = await kitOps.withholdOverview(ORG, QM, { totalItems: 0, distinctSkus: 0, itemsOnIssue: 0, overdueCount: 0, pendingRequests: 0, recentIssuances: [i] });
        const one = await kitOps.withholdKitOp(ORG, QM, i);
        const mine = await kitOps.withholdKitRead(ORG, QM, { state: 'ok', data: [i] });
        expect(JSON.stringify([rec, over, view, one, mine])).not.toContain(OP);
    });

    it('the queue: restricted is { visible: false } with the uuid gone from the row too', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP })]);
        seed('v_qm_inventory_with_qty', [{ id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, quantity_on_hand: 4, is_archived: false }]);
        h.db.rpcAnswer = () => ({ data: [], error: null });
        const q = await record.readQmQueue(ORG, QM);
        expect(q.rows[0].operation).toEqual({ visible: false });
        expect(q.rows[0].issuance).toMatchObject({ operationId: null, operationWithheld: true });
        expect(JSON.stringify(q)).not.toContain(OP);
        const seen = await record.readQmQueue(ORG, CLEARED);
        // Above the floor, so it carries its marking (the ask draws its name out of a report's picture).
        expect(seen.rows[0].operation).toEqual({ visible: true, id: OP, name: 'Restricted Op', scheduledStart: null, classified: true });
        expect(seen.rows[0].issuance.operationId).toBe(OP);
    });

    it('10: a names read that fails is "unknown", and a gate read that fails is "unknown" with the uuid withheld', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP })]);
        h.db.rpcAnswer = () => ({ data: [], error: null });
        // The gate reads the op (operations select #1); the names read (#2) fails.
        let reads = 0;
        const client = h.db.client as { from: (table: string) => unknown };
        const realFrom = client.from;
        client.from = ((table: string) => {
            if (table === 'operations' && ++reads === 2) h.db.failNext.push({ table: 'operations', verb: 'select', error: { code: '57014', message: 'timeout' } });
            return realFrom(table);
        }) as typeof realFrom;
        try {
            const q = await record.readQmQueue(ORG, CLEARED);
            expect(q.rows[0].operation).toEqual({ visible: 'unknown' });
            reads = 0;
            h.db.failNext.push({ table: 'operations', verb: 'select', error: { code: '57014', message: 'timeout' } });
            const g = await record.readQmQueue(ORG, CLEARED);
            expect(g.rows[0].operation).toEqual({ visible: 'unknown' });
            expect(g.rows[0].issuance).toMatchObject({ operationId: null, operationWithheld: true });
        } finally {
            client.from = realFrom;
        }
    });
});

// ---------------------------------------------------------------------------
describe('04 — the era read gives the figures as the start takes them back', () => {
    const FIGURES = { era: 3, kit_lines: 3, kit_units: 40, stock_lines: 2, stock_units: 900, scu: 900, issuances: 5, withdrawals: 1, listings: 1 };

    it('figures and phrase side by side; sending the figures back as they came starts the era', async () => {
        h.db.rpcAnswer = (name) => (name === 'logistics_era_counts' ? { data: FIGURES, error: null }
            : name === 'logistics_start_era' ? { data: { era_id: 12, number: 3 }, error: null } : undefined);
        const state = await eras.readEraState(ORG, { permissions: ['admin:data:era'] });
        expect(state.figures).toEqual({ state: 'ok', data: { figures: FIGURES, phrase: 'START ERA 3' } });
        if (state.figures?.state !== 'ok') throw new Error('no figures');
        const { figures, phrase } = state.figures.data;
        await expect(eras.startEra(ORG, ACTOR, { name: 'Wipe 4.3', phrase, expected: figures })).resolves.toMatchObject({ eraId: 12, number: 3 });
        expect(h.db.rpcs.at(-1)).toEqual({ name: 'logistics_start_era', args: { p_org: ORG, p_actor: ACTOR, p_name: 'Wipe 4.3', p_expected: FIGURES } });
    });

    it('figures that are not the nine keys are a 400 in words, never "the stores changed"', async () => {
        h.db.rpcAnswer = (name) => (name === 'logistics_era_counts' ? { data: FIGURES, error: null } : undefined);
        const e = await caught(eras.startEra(ORG, ACTOR, { name: 'Wipe', phrase: 'START ERA 3', expected: { ...FIGURES, phrase: 'START ERA 3' } }));
        expect(e).not.toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe('Send back the figures you were shown, as they are.');
        expect(h.db.rpcs).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('05 — "below level" is the item\'s held total at the place, every condition', () => {
    beforeEach(() => {
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'pristine' },
            { id: 81, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'used' },
        ]);
        seed('v_qm_inventory_with_qty', [
            { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, condition: 'pristine', quantity_on_hand: 7, quantity_on_issue: 0, last_counted_at: null, is_archived: false },
            { id: 81, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, condition: 'used', quantity_on_hand: 5, quantity_on_issue: 0, last_counted_at: null, is_archived: false },
            { id: 82, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, condition: 'damaged', quantity_on_hand: 50, quantity_on_issue: 0, last_counted_at: null, is_archived: true },
        ]);
        seed('quartermaster_levels', [{ id: 1, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, min_level: 10 }]);
    });

    it('the queue: 7 on the request\'s own line, 12 held of the item there (archived lines aside), level 10: not short', async () => {
        seed('quartermaster_issuances', [issuance(31)]);
        h.db.rpcAnswer = () => ({ data: [], error: null });
        const q = await record.readQmQueue(ORG, { id: ACTOR, permissions: ['qm:manage'] });
        expect(q.rows[0]).toMatchObject({ onShelf: 7, heldAtPlace: 12, level: 10 });
    });

    it('the shelf: each condition line carries the item\'s held total beside its own on hand', async () => {
        const shelf = await record.readQmShelf(ORG, 1);
        expect(shelf?.lines.map((l) => [l.inventoryId, l.onHand, l.heldAtPlace, l.level])).toEqual([[80, 7, 12, 10], [81, 5, 12, 10]]);
    });
});

// ---------------------------------------------------------------------------
describe('02 — a paused stock-linked listing goes back on sale only within what the shelf can spare', () => {
    beforeEach(() => {
        seed('organizations', [{ id: ORG, features: { warehouse: { enabled: true } } }]);
        seed('v_warehouse_stock_with_qty', [{ id: 60, organization_id: ORG, location_id: 1, quantity_on_hand: 0, quantity_reserved: 0, min_level: null }]);
        seed('marketplace_listings', [{ id: 'l-1', organization_id: ORG, seller_id: MEMBER, by_org: false, status: 'paused', listing_type: 'sell', quantity: 40, warehouse_stock_id: 60, moderation_closed_at: null }]);
    });

    it('a bare { status: active } on a listing an era paused is refused while the stock line holds 0', async () => {
        const e = await caught(market.updateMarketplaceListing('l-1', { status: 'active' }, ORG, MEMBER, false));
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 0, place: 'Hangar' } });
        expect(h.db.tables.marketplace_listings[0].status).toBe('paused');
        h.db.tables.v_warehouse_stock_with_qty[0].quantity_on_hand = 40;
        await market.updateMarketplaceListing('l-1', { status: 'active' }, ORG, MEMBER, false);
        expect(h.db.tables.marketplace_listings[0].status).toBe('active');
    });

    it('Warehouse off: a stock-linked listing does not go back on sale', async () => {
        h.db.tables.organizations = [{ id: ORG, features: { warehouse: { enabled: true }, logistics: { enabled: false } } }];
        common.invalidateFeatureCache(ORG);
        h.db.tables.marketplace_listings[0].listing_type = 'buy';
        expect(await caught(market.updateMarketplaceListing('l-1', { status: 'active' }, ORG, MEMBER, false))).toMatchObject({ clientCode: 'WAREHOUSE_OFF' });
        expect(h.db.tables.marketplace_listings[0].status).toBe('paused');
    });
});

// ---------------------------------------------------------------------------
describe('03 — the nav reads the Logistics parent as the server does', () => {
    it('Logistics stored off: Logistics (and Quartermaster and Warehouse under it) and Blueprints leave the nav though their own switches are on', () => {
        const ctx = (features: Record<string, { enabled?: boolean }>) => ({
            hasPermission: () => true, isClient: false, governmentsEnabled: false, features,
        });
        const views = (f: Record<string, { enabled?: boolean }>) => visibleNav(ctx(f)).groups.flatMap((g) => g.items.map((i) => i.view));
        const stores = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true }, finances: { enabled: true } };
        // Quartermaster and Warehouse sit under the Logistics row (lib/navManifest.ts LOGISTICS_PAGES); Blueprints too
        // (its row is a Client's), so it opens on its own gate and leaves with its parent.
        expect(views(stores)).toEqual(expect.arrayContaining(['logistics', 'finances']));
        expect(canOpenView('blueprints', ctx(stores))).toBe(true);
        const off = views({ ...stores, logistics: { enabled: false } });
        expect(off).not.toContain('logistics');
        expect(off).not.toContain('blueprints');
        expect(canOpenView('blueprints', ctx({ ...stores, logistics: { enabled: false } }))).toBe(false);
        expect(canOpenView('quartermaster', ctx({ ...stores, logistics: { enabled: false } }))).toBe(false);
        expect(canOpenView('warehouse', ctx({ ...stores, logistics: { enabled: false } }))).toBe(false);
        expect(off).toContain('finances');
    });
});

// ---------------------------------------------------------------------------
describe('09 — the ledger names the member the kit went to', () => {
    it('an issue movement carries its issuance\'s member as the party', async () => {
        seed('quartermaster_issuances', [issuance(31, { status: 'active' })]);
        const at = new Date(Date.now() - 3_600_000).toISOString();
        seed('quartermaster_inventory_movements', [
            { id: '00000000-0000-4000-8000-000000000001', organization_id: ORG, inventory_id: 80, created_at: at, reason: 'issue', delta: -1, era_id: null, actor_user_id: ACTOR, related_issuance_id: 31 },
            { id: '00000000-0000-4000-8000-000000000002', organization_id: ORG, inventory_id: 80, created_at: at, reason: 'adjust', delta: 2, era_id: null, actor_user_id: ACTOR, related_issuance_id: null },
        ]);
        const page = await ledger.readMovements(ORG, ['kit'], null);
        const byReason = Object.fromEntries(page.rows.map((r) => [r.reason, r.party]));
        expect(byReason).toEqual({ issue: { id: MEMBER, name: 'M. Sovik' }, adjust: null });
    });
});

// ---------------------------------------------------------------------------
describe('A kit row carries its line\'s condition, so a regrade in place reads as one', () => {
    it('3 of line 80 (pristine) moved to line 82 (damaged) at the same place', async () => {
        const { pairTransfers, movementWhat, ledgerWhere } = await import('../components/views/logistics/logisticsModel');
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'pristine' },
            { id: 82, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'damaged' },
        ]);
        const at = new Date(Date.now() - 3_600_000).toISOString();
        seed('quartermaster_inventory_movements', [
            { id: '00000000-0000-4000-8000-000000000011', organization_id: ORG, inventory_id: 80, created_at: at, reason: 'transfer', delta: -3, era_id: null, actor_user_id: ACTOR, related_issuance_id: null },
            { id: '00000000-0000-4000-8000-000000000012', organization_id: ORG, inventory_id: 82, created_at: at, reason: 'transfer', delta: 3, era_id: null, actor_user_id: ACTOR, related_issuance_id: null },
        ]);
        const page = await ledger.readMovements(ORG, ['kit'], null);
        expect(page.rows.map((r) => [r.delta, r.condition, r.place?.name])).toEqual([[3, 'damaged', 'Hangar'], [-3, 'pristine', 'Hangar']]);
        const lines = pairTransfers(page.rows);
        expect(lines).toHaveLength(1);
        expect(movementWhat(lines[0])).toBe('Set 3× P4-AR to damaged');
        expect(ledgerWhere(lines[0])).toEqual({ pair: false, place: 'Hangar' });
    });
});

// ---------------------------------------------------------------------------
describe('11 — a part approval\'s reason is never a denial', () => {
    it('approved (and fulfilled) carry it as the approval\'s reason; only a denied request has a denial reason', async () => {
        seed('warehouse_requests', [
            { id: 'wr-1', organization_id: ORG, stock_id: 60, requested_by_user_id: MEMBER, requested_quantity: 50, approved_quantity: 30, status: 'approved', denial_reason: 'Rest held for the op', reason_category: 'other', created_at: PAST, updated_at: PAST },
            { id: 'wr-2', organization_id: ORG, stock_id: 60, requested_by_user_id: MEMBER, requested_quantity: 5, approved_quantity: null, status: 'denied', denial_reason: 'Reserved', reason_category: 'other', created_at: PAST, updated_at: PAST },
        ]);
        const rows = await wh.listWithdrawalRequests(ORG, {}, null);
        const by = Object.fromEntries(rows.map((r) => [r.id, [r.denialReason, r.approvalReason]]));
        expect(by).toEqual({ 'wr-1': [null, 'Rest held for the op'], 'wr-2': ['Reserved', null] });
    });
});

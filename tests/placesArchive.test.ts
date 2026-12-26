import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Deleting a place becomes ARCHIVING.
// =============================================================================
// The old delete (deleteQmLocation) hard-deleted the Warehouse's withdrawal requests, movement
// ledger and stock at the place. A place is now archived.
//   - refused while anything sits there, with a 409 RenderableDenial (PLACE_IN_USE) whose MESSAGE
//     names what is there (the RPC client forwards only the message);
//   - otherwise archived_at / archived_by_id set by places_archive (066: the check and the archive one transaction,
//     the place row FOR UPDATE) — no row of any other table is written, and nothing is deleted anywhere;
//   - reversible (restore);
//   - and every writer that PUTS STOCK at a place refuses an archived one in words (a plain Error),
//     while taking stock OUT of one stays open — that is how an archived place is emptied.

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// The org listing cases below are about the place; the side rule is tests/marketplaceOrgParty's.
vi.mock('../lib/db/marketplace/sides.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    mayActForOrg: async () => true,
    orgSellingOn: async () => true,
}));

const places = await import('../lib/db/places');
const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');
const mkt = await import('../lib/db/marketplace');
const orgListings = await import('../lib/db/marketplace/orgListings');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const T = '2026-09-01T00:00:00Z';
const ACTOR = 42;

function place(id: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, name: `Place ${id}`, type: 'hangar', parent_id: null, description: null,
        sort_order: 0, created_at: T, updated_at: T, platform_location_id: null, archived_at: null, archived_by_id: null,
        ...over,
    };
}
function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const noDeletes = () => expect(h.db.calls.filter(c => c.verb === 'delete')).toEqual([]);

beforeEach(() => {
    h.db.reset();
    seed('quartermaster_locations', [
        place(1, { name: 'Hangar 3' }),
        place(2, { name: 'Old Bay', archived_at: T, archived_by_id: 7 }),
        place(3, { name: 'Pad 9' }),
        place(9, { organization_id: OTHER, name: 'Theirs' }),
    ]);
});

// ---------------------------------------------------------------------------
describe('archivePlace', () => {
    // The check and the archive are ONE transaction in the database, places_archive (the place row FOR UPDATE, the usage
    // counted in SQL, the archive at zero), so stock landing at the same moment can never end up on an archived place.
    // What it counts, kind by kind, and the race itself are proved on PGlite and a real Postgres 17. Here: the server
    // calls it once and answers each of its results.
    const answer = (a: Row | null, archive?: number) => {
        h.db.rpcAnswer = (name, args) => {
            if (name !== 'places_archive') return undefined;
            if (archive !== undefined) {
                const row = h.db.tables.quartermaster_locations.find(p => p.id === archive);
                if (row) Object.assign(row, { archived_at: '2026-11-28T10:00:00Z', archived_by_id: args.p_actor ?? null });
            }
            return { data: a, error: null };
        };
    };
    const usage = (o: Partial<Record<string, number>> = {}) => ({ stockRows: 0, qmItems: 0, openIssuances: 0, openRequests: 0, openKitAsks: 0, openStockAsks: 0, ...o });

    it('archives through places_archive, once, with the org, the place and the actor; the server writes nothing itself', async () => {
        answer({ result: 'archived' }, 3);
        const archived = await places.archivePlace(ORG, 3, ACTOR);
        expect(archived).toMatchObject({ id: 3, archivedAt: '2026-11-28T10:00:00Z' });
        expect(h.db.rpcs).toEqual([{ name: 'places_archive', args: { p_org: ORG, p_place: 3, p_actor: ACTOR } }]);
        expect(h.db.writes()).toEqual([]);
        noDeletes();
        expect(h.db.emits.map(e => [e.channel, e.event, e.payload])).toEqual([
            [`db-staff-${ORG}`, 'places_update', { placeId: 3 }],
            [`db-staff-${ORG}`, 'qm:location_update', { locationId: 3 }],
        ]);
    });

    it('an actor that is no member id is not sent (the archive is unsigned, as before)', async () => {
        answer({ result: 'archived' }, 3);
        await places.archivePlace(ORG, 3, null);
        expect(h.db.rpcs).toEqual([{ name: 'places_archive', args: { p_org: ORG, p_place: 3 } }]);
    });

    it('refuses with PLACE_IN_USE (409) and names what is there: "It still holds …"', async () => {
        answer({ result: 'in_use', usage: usage({ stockRows: 3, openRequests: 1 }) });
        const err = await places.archivePlace(ORG, 1, ACTOR).catch(e => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('PLACE_IN_USE');
        expect(err.httpStatus).toBe(409);
        // The toast title already says "Can't archive Hangar 3": the message states what is there
        // and gives no advice (an open request can't be moved).
        expect(err.message).toBe('It still holds 3 stock lines and 1 open request.');
        expect(err.clientData).toEqual({ usage: usage({ stockRows: 3, openRequests: 1 }) });
        expect(h.db.writes()).toEqual([]);
        expect(h.db.emits).toEqual([]);
    });

    it.each<[Partial<Record<string, number>>, string]>([
        [{ qmItems: 1 }, 'It still holds 1 armoury item.'],
        [{ stockRows: 1, qmItems: 1, openIssuances: 1 }, 'It still holds 1 stock line, 1 armoury item and 1 open issuance.'],
        [{ openKitAsks: 1, openStockAsks: 1 }, 'It still holds 2 supply asks.'],
        [{ openIssuances: 1, openRequests: 1 }, 'It still holds 1 open issuance and 1 open request.'],
    ])('names what the database counted, in words: %j', async (u, words) => {
        answer({ result: 'in_use', usage: usage(u) });
        await expect(places.archivePlace(ORG, 1, ACTOR)).rejects.toThrow(new RegExp(`^${words.replace(/\./g, '\\.')}$`));
        expect(h.db.tables.quartermaster_locations.find(p => p.id === 1)?.archived_at).toBeNull();
    });

    it('archived by another request between the read and the call: the place as it is, nothing told', async () => {
        answer({ result: 'already' }, 3);
        await expect(places.archivePlace(ORG, 3, ACTOR)).resolves.toMatchObject({ id: 3, archivedAt: expect.any(String) });
        expect(h.db.emits).toEqual([]);
    });

    it('gone between the read and the call: the same refusal as another org\'s place', async () => {
        answer({ result: 'missing' });
        const err = await places.archivePlace(ORG, 3, ACTOR).catch(e => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('Place not found in this organization.');
        expect(h.db.emits).toEqual([]);
    });

    it.each<[string, () => void]>([
        ['a database without 066 (no such function)', () => { h.db.rpcAnswer = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }); }],
        ['an answer of another shape', () => answer({ result: 'done' })],
        ['in use with a count that is not a count', () => answer({ result: 'in_use', usage: { ...usage(), stockRows: '3' } })],
        ['no answer', () => answer(null)],
    ])('%s is refused in words, never read as archived, and nothing is scanned or written in its place', async (_l, arrange) => {
        arrange();
        await expect(places.archivePlace(ORG, 3, ACTOR)).rejects.toThrow('Failed to archive place');
        expect(h.db.writes()).toEqual([]);
        expect(h.db.calls.filter(c => c.table !== 'quartermaster_locations')).toEqual([]);
        expect(h.db.emits).toEqual([]);
    });

    it('an already archived place is returned as it is: no call, no write', async () => {
        const again = await places.archivePlace(ORG, 2, ACTOR);
        expect(again.archivedAt).toBe(T);
        expect(h.db.rpcs).toEqual([]);
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses another org\'s place with a SecurityDenial, before any call', async () => {
        const err = await places.archivePlace(ORG, 9, ACTOR).catch(e => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect(h.db.rpcs).toEqual([]);
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses a target that is not a place id', async () => {
        await expect(places.archivePlace(ORG, 'x; drop', ACTOR)).rejects.toThrow('Pick a place.');
        expect(h.db.calls).toEqual([]);
    });
});

describe('restorePlace', () => {
    it('clears archived_at and archived_by_id, scoped by id and org', async () => {
        const restored = await places.restorePlace(ORG, 2);
        expect(restored.archivedAt).toBeNull();
        const [upd] = h.db.writes();
        expect(upd.patch).toMatchObject({ archived_at: null, archived_by_id: null });
        expect(upd.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: 2 }, { op: 'eq', col: 'organization_id', val: ORG },
        ]));
        expect(h.db.emits.map(e => e.event)).toEqual(['places_update', 'qm:location_update']);
    });

    it('a live place is returned as it is', async () => {
        await places.restorePlace(ORG, 1);
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses another org\'s place', async () => {
        await expect(places.restorePlace(ORG, 9)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

// ---------------------------------------------------------------------------
describe('the legacy delete is gone from the data layer', () => {
    it('lib/db/quartermaster no longer exports deleteQmLocation / createQmLocation / updateQmLocation', () => {
        expect('deleteQmLocation' in qm).toBe(false);
        expect('createQmLocation' in qm).toBe(false);
        expect('updateQmLocation' in qm).toBe(false);
    });
});

// ---------------------------------------------------------------------------
describe('writers never put stock at an archived place', () => {
    const ARCHIVED = /^Old Bay is archived\. Restore it to put stock there\.$/;

    beforeEach(() => {
        seed('warehouse_catalog', [{ id: 50, organization_id: ORG, name: 'Quantanium', quality_label: null, archived_at: null, platform_commodity_id: null }]);
        seed('warehouse_platform_commodities', [{ id: 700, name: 'Laranite', is_refined: false, is_raw: true }]);
        seed('warehouse_stock', [
            { id: 60, organization_id: ORG, catalog_id: 50, location_id: 2 },  // at the archived place
            { id: 61, organization_id: ORG, catalog_id: 50, location_id: 1 },  // at a live place
        ]);
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, catalog_id: null, custom_name: 'Medpen', location_id: 2, condition: 'pristine', is_archived: false },
            { id: 81, organization_id: ORG, catalog_id: null, custom_name: 'Medpen', location_id: 1, condition: 'pristine', is_archived: false },
        ]);
    });

    it('warehouse: a new stock line at an archived place is refused — in words, and before a catalog line is made', async () => {
        const err = await wh.createWarehouseStock(ORG, { catalogId: 700, locationId: 2, source: 'platform' }).catch(e => e);
        // A refusal in words with its status (409), never a fault's 500 and never the cross-org denial.
        expect(err).toBeInstanceOf(RenderableDenial);
        expect([err.httpStatus, err.clientCode, err.auditEvent]).toEqual([409, 'PLACE_ARCHIVED', 'places.archived_refused']);
        expect(err.message).toMatch(ARCHIVED);
        expect(h.db.writes()).toEqual([]);
    });

    it('warehouse: a restock that loses the race to the place\'s archive (066\'s trigger) is a 409 in words, never a 500', async () => {
        h.db.rpcAnswer = (name) => (name === 'warehouse_adjust_stock' ? { data: null, error: { code: 'P0001', message: 'place_archived' } } : undefined);
        const err = await wh.adjustWarehouseStock(ORG, 61, 5, 'restock', ACTOR).catch((e: unknown) => e) as InstanceType<typeof RenderableDenial>;
        expect(err).toBeInstanceOf(RenderableDenial);
        expect([err.httpStatus, err.clientCode, err.message]).toEqual([409, 'PLACE_ARCHIVED', 'That place was archived a moment ago. Nothing was added.']);
    });

    it('kit: a line moved to an archived place by Edit line is refused 409 in its words, nothing written', async () => {
        const err = await qm.updateInventoryItem(ORG, { id: 81, locationId: 2 }).catch((e: unknown) => e) as InstanceType<typeof RenderableDenial>;
        expect(err).toBeInstanceOf(RenderableDenial);
        expect([err.httpStatus, err.clientCode, err.message]).toEqual([409, 'PLACE_ARCHIVED', 'Old Bay is archived. Restore it to put stock there.']);
        expect(h.db.writes()).toEqual([]);
    });

    it('warehouse: a stock line at a place in another org is still a SecurityDenial', async () => {
        await expect(wh.createWarehouseStock(ORG, { catalogId: 50, locationId: 9 })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.writes()).toEqual([]);
    });

    it('warehouse: a live place takes a new line', async () => {
        await wh.createWarehouseStock(ORG, { catalogId: 50, locationId: 3 });
        expect(h.db.writes('warehouse_stock')).toHaveLength(1);
    });

    it('warehouse: a commodity already kept at the place answers that line as it stands, its note untouched (16.0.7)', async () => {
        const line = { id: 61, organization_id: ORG, catalog_id: 50, location_id: 1, notes: 'Top shelf', quantity_on_hand: 40, quantity_reserved: 5, min_level: null, last_counted_at: null, created_at: T, updated_at: T };
        seed('v_warehouse_stock_with_qty', [{ ...line, id: 99, organization_id: OTHER }, { ...line, id: 60, location_id: 2 }, line]);
        h.db.failNext.push({ table: 'warehouse_stock', verb: 'insert', error: { code: '23505', message: 'duplicate key value' } });
        const held = await wh.createWarehouseStock(ORG, { catalogId: 50, locationId: 1, notes: 'Bottom shelf' });
        expect(held).toMatchObject({ id: 61, consolidated: true, quantityOnHand: 40, quantityReserved: 5, notes: 'Top shelf' });
        expect(h.db.writes().map((w) => w.verb)).toEqual(['insert']);
        // Any other fault stays one, and a new line is never said to be an old one.
        h.db.failNext.push({ table: 'warehouse_stock', verb: 'insert', error: { code: '23503', message: 'no such row' } });
        await expect(wh.createWarehouseStock(ORG, { catalogId: 50, locationId: 1 })).rejects.toThrow('Failed to create warehouse stock');
        expect(await wh.createWarehouseStock(ORG, { catalogId: 50, locationId: 3 })).not.toHaveProperty('consolidated');
    });

    it('warehouse: a transfer INTO an archived place is refused; a transfer OUT of one runs', async () => {
        await expect(wh.transferWarehouseStock(ORG, 61, 60, 2, ACTOR)).rejects.toThrow(ARCHIVED);
        expect(h.db.rpcs).toEqual([]);
        await wh.transferWarehouseStock(ORG, 60, 61, 2, ACTOR);
        expect(h.db.rpcs.map(r => r.name)).toEqual(['warehouse_transfer_stock']);
    });

    it('warehouse: adding units at an archived place is refused; writing units off runs', async () => {
        await expect(wh.adjustWarehouseStock(ORG, 60, 5, 'restock', ACTOR)).rejects.toThrow(ARCHIVED);
        expect(h.db.rpcs).toEqual([]);
        await wh.adjustWarehouseStock(ORG, 60, -5, 'loss', ACTOR);
        expect(h.db.rpcs.map(r => r.name)).toEqual(['warehouse_adjust_stock']);
    });

    it('armory: a new line at an archived place is refused, the merge-into-existing path included', async () => {
        // A matching live line exists AT the archived place — the consolidation path would add to it.
        await expect(qm.createInventoryItem(ORG, ACTOR, { customName: 'Medpen', locationId: 2, initialQuantity: 3 }))
            .rejects.toThrow(ARCHIVED);
        expect(h.db.writes()).toEqual([]);
    });

    it('armory: moving a line to an archived place is refused; re-sending the place it already has is not a move', async () => {
        await expect(qm.updateInventoryItem(ORG, { id: 81, locationId: 2 })).rejects.toThrow(ARCHIVED);
        expect(h.db.writes()).toEqual([]);
        await qm.updateInventoryItem(ORG, { id: 80, locationId: 2, notes: 'checked' });
        expect(h.db.writes('quartermaster_inventory')).toHaveLength(1);
    });

    it('armory: an edit never archives a line (only removeInventoryItem does, past its held and issuance guards)', async () => {
        await qm.updateInventoryItem(ORG, { id: 80, notes: 'checked', isArchived: true } as Parameters<typeof qm.updateInventoryItem>[1]);
        const line = (h.db.tables.quartermaster_inventory as Row[]).find((r) => r.id === 80);
        expect(line?.notes).toBe('checked');
        expect(line?.is_archived).not.toBe(true);
    });

    it('armory: adding units at an archived place is refused; taking them away runs', async () => {
        await expect(qm.adjustInventoryStock(ORG, ACTOR, { inventoryId: 80, delta: 1, reason: 'adjust' })).rejects.toThrow(ARCHIVED);
        expect(h.db.rpcs).toEqual([]);
        await qm.adjustInventoryStock(ORG, ACTOR, { inventoryId: 80, delta: -1, reason: 'loss' });
        expect(h.db.rpcs.map(r => r.name)).toEqual(['qm_adjust_inventory']);
    });

    // Stock is linked by the org (lib/db/marketplace/orgListings.ts), so the place rule is pinned there. Who may sell for
    // the org is tests/marketplaceOrgParty's; here the actor may, and the org sells as itself.
    const L_BUY = 'b0000000-0000-4000-8000-000000000001';
    const L_SELL = 'b0000000-0000-4000-8000-000000000002';
    const seller = { organizationId: ORG, userId: ACTOR, permissions: ['marketplace:sell_as_org', 'warehouse:manage'] };

    it('marketplace: an org BUY listing cannot be linked to stock at an archived place (delivery would land there)', async () => {
        seed('marketplace_listings', [
            { id: L_BUY, organization_id: ORG, seller_id: null, by_org: true, kind: 'item', listing_type: 'buy', status: 'active', warehouse_stock_id: null },
            { id: L_SELL, organization_id: ORG, seller_id: null, by_org: true, kind: 'item', listing_type: 'sell', status: 'active', warehouse_stock_id: null },
        ]);
        // Stock is linked only while Warehouse is on.
        seed('organizations', [{ id: ORG, features: { warehouse: { enabled: true } } }]);
        await expect(orgListings.updateOrgListing(L_BUY, { warehouseStockId: 60 }, seller)).rejects.toThrow(ARCHIVED);
        expect(h.db.writes('marketplace_listings')).toEqual([]);
        // A SELL listing takes units OUT — linking it to the archived place's stock is fine.
        await orgListings.updateOrgListing(L_SELL, { warehouseStockId: 60 }, seller);
        expect(h.db.writes('marketplace_listings')).toHaveLength(1);
    });

    it('marketplace: a new org BUY listing linked to archived-place stock is refused before anything is written', async () => {
        seed('organizations', [{ id: ORG, features: {} }]);
        seed('treasury_accounts', [{ id: 5, organization_id: ORG, is_active: true }]);
        await expect(orgListings.createOrgListing(
            { kind: 'item', listingType: 'buy', categoryId: null, title: 'Buying ore', quantity: 10, visibility: 'internal', warehouseStockId: 60, accountId: 5 },
            seller,
        )).rejects.toThrow(ARCHIVED);
        expect(h.db.writes()).toEqual([]);
    });

    it('marketplace: a member listing is refused the link before the place is even read (LINK_NEEDS_ORG)', async () => {
        await expect(mkt.createMarketplaceListing(
            { kind: 'item', listingType: 'buy', categoryId: null, title: 'Buying ore', quantity: 10, visibility: 'internal', warehouseStockId: 60 },
            ACTOR, ORG,
        )).rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(h.db.writes()).toEqual([]);
    });
});

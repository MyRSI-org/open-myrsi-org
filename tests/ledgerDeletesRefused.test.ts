import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Ledgers are never deleted.
// =============================================================================
// Three deletes used to take the Warehouse's append-only history with them:
//   - deleteWarehouseStock hard-deleted the row's withdrawal requests and its movement ledger;
//   - deleteWarehouseCatalogItem did the same for every stock row of the commodity line;
//   - resetQuartermasterData deleted every place in the org — places the Warehouse's stock
//     sits at too, now that places belong to the org.
// Now the two deletes refuse while any movement or request exists (a commodity line can be
// archived instead), and delete only rows that never carried history. The QM reset leaves
// places alone.

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const wh = await import('../lib/db/warehouse');
const sys = await import('../lib/db/system');
const { SecurityDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const deletesOn = (table: string) => h.db.calls.filter(c => c.verb === 'delete' && c.table === table);

beforeEach(() => {
    h.db.reset();
    seed('warehouse_catalog', [
        { id: 50, organization_id: ORG, name: 'Quantanium' },
        { id: 51, organization_id: ORG, name: 'Agricium' },
        { id: 59, organization_id: OTHER, name: 'Theirs' },
    ]);
    seed('warehouse_stock', [
        { id: 60, organization_id: ORG, catalog_id: 50, location_id: 1 },
        { id: 61, organization_id: ORG, catalog_id: 50, location_id: 2 },
        { id: 62, organization_id: ORG, catalog_id: 51, location_id: 1 },
        { id: 69, organization_id: OTHER, catalog_id: 59, location_id: 9 },
    ]);
    seed('v_warehouse_stock_with_qty', [
        { id: 60, organization_id: ORG, quantity_on_hand: 0, quantity_reserved: 0 },
        { id: 61, organization_id: ORG, quantity_on_hand: 0, quantity_reserved: 0 },
        { id: 62, organization_id: ORG, quantity_on_hand: 0, quantity_reserved: 0 },
    ]);
});

// ---------------------------------------------------------------------------
describe('deleteWarehouseStock', () => {
    it('refuses a row with a movement, and deletes nothing', async () => {
        seed('warehouse_movements', [{ id: 'm1', organization_id: ORG, stock_id: 60, delta: 5 }]);
        // The whole message: no advice to adjust to zero (a zeroed line has history too, so
        // following it led back to this refusal).
        await expect(wh.deleteWarehouseStock(ORG, 60)).rejects.toThrow(/^This stock line has history, so it can't be deleted\.$/);
        expect(h.db.writes()).toEqual([]);
        expect(h.db.tables.warehouse_movements).toHaveLength(1);
    });

    it('refuses a row with a withdrawal request in ANY state (a denied one is history too)', async () => {
        seed('warehouse_requests', [{ id: 'r1', organization_id: ORG, stock_id: 60, status: 'denied' }]);
        await expect(wh.deleteWarehouseStock(ORG, 60)).rejects.toThrow(/has history/);
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses while units are reserved', async () => {
        h.db.tables.v_warehouse_stock_with_qty[0].quantity_reserved = 2;
        await expect(wh.deleteWarehouseStock(ORG, 60)).rejects.toThrow(/2 unit\(s\) are reserved/);
        expect(h.db.writes()).toEqual([]);
    });

    it('deletes a history-free row — the stock row only, never a movement or a request', async () => {
        seed('warehouse_movements', [{ id: 'm1', organization_id: ORG, stock_id: 61, delta: 5 }]);
        await wh.deleteWarehouseStock(ORG, 60);
        expect(h.db.writes().map(w => `${w.verb}:${w.table}`)).toEqual(['delete:warehouse_stock']);
        expect(deletesOn('warehouse_stock')[0].preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: 60 }, { op: 'eq', col: 'organization_id', val: ORG },
        ]));
        expect(h.db.tables.warehouse_movements).toHaveLength(1);
    });

    it('refuses another org\'s row with a SecurityDenial', async () => {
        await expect(wh.deleteWarehouseStock(ORG, 69)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.writes()).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('deleteWarehouseCatalogItem', () => {
    it('refuses a line whose stock carries a movement on ANY of its rows, and deletes nothing', async () => {
        seed('warehouse_movements', [{ id: 'm1', organization_id: ORG, stock_id: 61, delta: 1 }]);
        await expect(wh.deleteWarehouseCatalogItem(ORG, 50)).rejects.toThrow("This commodity has stock history, so it can't be deleted. Archive it instead.");
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses a line with a withdrawal request on one of its rows', async () => {
        seed('warehouse_requests', [{ id: 'r1', organization_id: ORG, stock_id: 60, status: 'fulfilled' }]);
        await expect(wh.deleteWarehouseCatalogItem(ORG, 50)).rejects.toThrow(/stock history/);
        expect(h.db.writes()).toEqual([]);
    });

    it('deletes a history-free line with its empty stock rows — and never touches a ledger table', async () => {
        seed('warehouse_movements', [{ id: 'm9', organization_id: ORG, stock_id: 62, delta: 1 }]);  // another line's
        await wh.deleteWarehouseCatalogItem(ORG, 50);
        expect(h.db.writes().map(w => `${w.verb}:${w.table}`)).toEqual(['delete:warehouse_stock', 'delete:warehouse_catalog']);
        expect(h.db.tables.warehouse_stock.map(r => r.id)).toEqual([62, 69]);
        expect(deletesOn('warehouse_movements')).toEqual([]);
        expect(deletesOn('warehouse_requests')).toEqual([]);
    });

    it('refuses another org\'s line with a SecurityDenial', async () => {
        await expect(wh.deleteWarehouseCatalogItem(ORG, 59)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.writes()).toEqual([]);
    });

    it('fails closed on a missing org', async () => {
        await expect(wh.deleteWarehouseCatalogItem(undefined as unknown as string, 50)).rejects.toThrow('organizationId is required');
        await expect(wh.deleteWarehouseStock(undefined as unknown as string, 60)).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('the stores reset is retired', () => {
    // It deleted the issuance and movement ledgers an era keeps; an era start zeroes the stores with signed
    // entries instead (lib/db/eras.ts). Nothing may call it, so it does not exist.
    it('lib/db/system.ts no longer exports resetQuartermasterData', () => {
        expect(sys).not.toHaveProperty('resetQuartermasterData');
    });
});

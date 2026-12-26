import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Catalogue keys. "A catalogue row an org uses cannot be deleted", and things are catalogued
// by KEY, never by a typed name.
// =============================================================================
// quartermaster_locations.platform_location_id and warehouse_catalog.platform_commodity_id are
// FK ON DELETE RESTRICT — the backstop. In front of it, the platform delete paths refuse IN
// WORDS while any org uses the row, so the portal shows a sentence rather than a constraint
// error.
//   - deletePlatformLocation: a place pinned to the row, or (for a star system, whose
//     star_system_id descendants CASCADE) to any row inside it;
//   - deletePlatformCommodity: a catalog line carrying the key; merge re-keys lines first.
// And ensureCatalogFromPlatformCommodity looks a line up by (org, key, quality) before it falls
// back to the name, stamps the key on a line it creates, and never stamps one on a line the org
// typed itself (matching is report-only — Logistics 21n).

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const locations = await import('../lib/db/locations');
const wh = await import('../lib/db/warehouse');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const deletesOn = (table: string) => h.db.calls.filter(c => c.verb === 'delete' && c.table === table);

beforeEach(() => { h.db.reset(); });

// ---------------------------------------------------------------------------
describe('deletePlatformLocation', () => {
    beforeEach(() => {
        seed('platform_locations', [
            { id: 1, kind: 'star_system', name: 'Stanton', parent_id: null, star_system_id: null },
            { id: 20, kind: 'moon', name: 'Yela', parent_id: null, star_system_id: 1 },   // parent row already gone
            { id: 30, kind: 'city', name: 'Area18', parent_id: null, star_system_id: 1 },
            { id: 40, kind: 'poi', name: 'Old outpost', parent_id: null, star_system_id: 1 },
        ]);
    });

    it('refuses a row an org place is pinned to — in words, and deletes nothing', async () => {
        seed('quartermaster_locations', [{ id: 5, organization_id: ORG, name: 'My pad', platform_location_id: 30 }]);
        await expect(locations.deletePlatformLocation(30)).rejects.toThrow('Cannot delete: 1 org place is pinned to this location.');
        expect(deletesOn('platform_locations')).toEqual([]);
    });

    it('counts pins across every org', async () => {
        seed('quartermaster_locations', [
            { id: 5, organization_id: ORG, platform_location_id: 30 },
            { id: 6, organization_id: OTHER, platform_location_id: 30 },
        ]);
        await expect(locations.deletePlatformLocation(30)).rejects.toThrow('Cannot delete: 2 org places are pinned to this location.');
    });

    it('refuses a star system when a place is pinned to a row inside it (its delete would cascade)', async () => {
        seed('quartermaster_locations', [{ id: 5, organization_id: ORG, platform_location_id: 20 }]);
        await expect(locations.deletePlatformLocation(1)).rejects.toThrow('Cannot delete: 1 org place is pinned to a location inside this system.');
        expect(deletesOn('platform_locations')).toEqual([]);
    });

    it('deletes a row nobody is pinned to', async () => {
        seed('quartermaster_locations', [{ id: 5, organization_id: ORG, platform_location_id: 30 }]);
        await locations.deletePlatformLocation(40);
        expect(deletesOn('platform_locations')).toHaveLength(1);
        expect(h.db.tables.platform_locations.map(r => r.id)).toEqual([1, 20, 30]);
    });
});

// ---------------------------------------------------------------------------
describe('deletePlatformCommodity / mergePlatformCommodities', () => {
    beforeEach(() => {
        seed('warehouse_platform_commodities', [
            { id: 700, name: 'Laranite' }, { id: 701, name: 'Laranite (dup)' }, { id: 702, name: 'Unused' },
        ]);
        seed('warehouse_catalog', [
            { id: 50, organization_id: ORG, name: 'Laranite', platform_commodity_id: 701 },
            { id: 58, organization_id: OTHER, name: 'Lara', platform_commodity_id: 701 },
            { id: 51, organization_id: ORG, name: 'Typed', platform_commodity_id: null },
        ]);
    });

    it('refuses a commodity an org catalog line uses — in words, and deletes nothing', async () => {
        await expect(wh.deletePlatformCommodity(701)).rejects.toThrow('Cannot delete: 2 org catalog lines use this commodity. Merge it into another instead.');
        expect(deletesOn('warehouse_platform_commodities')).toEqual([]);
    });

    it('deletes a commodity nobody uses', async () => {
        await wh.deletePlatformCommodity(702);
        expect(h.db.tables.warehouse_platform_commodities.map(r => r.id)).toEqual([700, 701]);
    });

    it('merge re-keys every org\'s lines to the keeper, then deletes the loser', async () => {
        await wh.mergePlatformCommodities(700, 701);
        expect(h.db.tables.warehouse_catalog.filter(r => r.platform_commodity_id === 700).map(r => r.id).sort()).toEqual([50, 58]);
        expect(h.db.tables.warehouse_platform_commodities.map(r => r.id)).toEqual([700, 702]);
        const writes = h.db.writes().map(w => `${w.verb}:${w.table}`);
        expect([writes[0], writes.at(-1)]).toEqual(['update:warehouse_catalog', 'delete:warehouse_platform_commodities']);
    });

    it('merge refuses a missing commodity before it re-keys anything', async () => {
        await expect(wh.mergePlatformCommodities(700, 999)).rejects.toThrow('Both commodities must exist.');
        expect(h.db.writes()).toEqual([]);
    });

    it('the portal usage count is the number of org lines carrying the key', async () => {
        const rows = await wh.getPlatformCommodityCatalogWithUsage();
        expect(Object.fromEntries(rows.map(r => [r.id, r.usageCount]))).toEqual({ 700: 0, 701: 2, 702: 0 });
    });
});

// ---------------------------------------------------------------------------
describe('ensureCatalogFromPlatformCommodity (via createWarehouseStock, source "platform")', () => {
    beforeEach(() => {
        seed('quartermaster_locations', [{ id: 1, organization_id: ORG, name: 'Hangar', type: 'hangar', archived_at: null }]);
        seed('warehouse_platform_commodities', [{ id: 700, name: 'Laranite', is_raw: true }]);
    });
    const addStock = (qualityLabel: string | null = null) =>
        wh.createWarehouseStock(ORG, { catalogId: 700, locationId: 1, source: 'platform', qualityLabel });
    const stockInsert = () => h.db.writes('warehouse_stock')[0]?.inserted?.[0];

    it('reuses the line carrying the KEY, even when the org renamed it', async () => {
        seed('warehouse_catalog', [{ id: 50, organization_id: ORG, name: 'Our Laranite', quality_label: null, archived_at: null, platform_commodity_id: 700 }]);
        await addStock();
        expect(h.db.writes('warehouse_catalog')).toEqual([]);
        expect(stockInsert()).toMatchObject({ catalog_id: 50 });
    });

    it('prefers a live keyed line over an archived one', async () => {
        seed('warehouse_catalog', [
            { id: 49, organization_id: ORG, name: 'Old', quality_label: null, archived_at: '2026-01-01T00:00:00Z', platform_commodity_id: 700 },
            { id: 52, organization_id: ORG, name: 'New', quality_label: null, archived_at: null, platform_commodity_id: 700 },
        ]);
        await addStock();
        expect(stockInsert()).toMatchObject({ catalog_id: 52 });
    });

    it('a keyed line of another quality is not reused', async () => {
        seed('warehouse_catalog', [{ id: 50, organization_id: ORG, name: 'Laranite', quality_label: 'Q500', archived_at: null, platform_commodity_id: 700 }]);
        await addStock('Q900');
        const [created] = h.db.writes('warehouse_catalog');
        expect(created.inserted?.[0]).toMatchObject({ platform_commodity_id: 700, quality_label: 'Q900' });
    });

    it('falls back to a name match, and does NOT stamp the key on the org\'s own line (report-only)', async () => {
        seed('warehouse_catalog', [{ id: 51, organization_id: ORG, name: 'Laranite', quality_label: null, archived_at: null, platform_commodity_id: null }]);
        await addStock();
        expect(h.db.writes('warehouse_catalog')).toEqual([]);
        expect(h.db.tables.warehouse_catalog[0].platform_commodity_id).toBeNull();
        expect(stockInsert()).toMatchObject({ catalog_id: 51 });
    });

    it('never borrows another org\'s keyed line', async () => {
        seed('warehouse_catalog', [{ id: 58, organization_id: OTHER, name: 'Laranite', quality_label: null, archived_at: null, platform_commodity_id: 700 }]);
        await addStock();
        const [created] = h.db.writes('warehouse_catalog');
        expect(created.inserted?.[0]).toMatchObject({ organization_id: ORG, platform_commodity_id: 700, name: 'Laranite' });
        expect(stockInsert()?.catalog_id).not.toBe(58);
    });

    it('a new line carries the key', async () => {
        await addStock();
        const [created] = h.db.writes('warehouse_catalog');
        expect(created.verb).toBe('insert');
        expect(created.inserted?.[0]).toMatchObject({ organization_id: ORG, name: 'Laranite', platform_commodity_id: 700, category: 'ore' });
    });
});

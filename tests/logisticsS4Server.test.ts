import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// The server pins the lane shipped without. The REAL lib/db code against the row-store fake
// (tests/fixtures/placesFakeDb.ts).
//   - blueprint_update carries one id and nothing else, from every emit site;
//   - the ledger's commodity rows are narrowed field by field (line, quality, note, source), never the raw row;
//   - a keyed line's catalogue facts are five named fields;
//   - the warehouse overview counts the catalogue on the caller's org alone.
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

const wh = await import('../lib/db/warehouse');
const ledger = await import('../lib/db/logisticsLedger');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const seed = (table: string, rows: Row[]) => { h.db.tables[table] = rows; };

beforeEach(() => {
    for (const t of Object.keys(h.db.tables)) delete h.db.tables[t];
    h.db.rpcAnswer = null;
});

describe('blueprint_update: one id, never content, from every emit site', () => {
    const src = readFileSync('lib/db/blueprints.ts', 'utf8').replace(/\r\n/g, '\n');

    it('the one emitter hands its payload straight to the broadcast, on the blueprint_update event', () => {
        const body = src.slice(src.indexOf('function emitBlueprint('), src.indexOf('}\n', src.indexOf('function emitBlueprint(')));
        expect(body).toContain("payload: { requestId: number } | { blueprintId: number }");
        expect(body).toContain("broadcastToOrg(organizationId, 'blueprint_update', payload)");
        // Nothing else in the file broadcasts the event around the emitter.
        expect(src.match(/'blueprint_update'/g)).toHaveLength(1);
    });

    // Whole or refused) and the materials claim. A contract's builds raised, those an accept takes back
    // cancelled, and a stage given its build again.
    it('each of the ten sites sends a lone id', () => {
        const calls = [...src.matchAll(/emitBlueprint\(organizationId, (\{[^}]*\})\);/g)].map((m) => m[1]);
        expect(calls).toHaveLength(10);
        for (const payload of calls) expect(payload).toMatch(/^\{ (requestId|blueprintId): (\w+\.)?id \}$/);
        expect(src.match(/emitBlueprint\(/g)).toHaveLength(11);
    });
});

describe('the ledger commodity row is narrowed field by field', () => {
    it('line, quality, note and source ride; nothing else of the movement, the stock or the actor does', async () => {
        const at = new Date(Date.now() - 3_600_000).toISOString();
        seed('warehouse_movements', [{
            id: 77, organization_id: ORG, created_at: at, reason: 'withdraw_sale', delta: -40, era_id: null, stock_id: 5,
            notes: 'For the Hurston run.', related_request_id: null, related_contract_id: 9, actor_user_id: 42, secret_col: 'nope',
        }, {
            id: 78, organization_id: OTHER, created_at: at, reason: 'restock', delta: 10, era_id: null, stock_id: 6,
            notes: 'Another org.', related_request_id: null, related_contract_id: null, actor_user_id: 42,
        }]);
        seed('warehouse_stock', [{ id: 5, organization_id: ORG, catalog_id: 3, location_id: 4, internal_note: 'x' }, { id: 6, organization_id: OTHER, catalog_id: 3, location_id: 4 }]);
        seed('warehouse_catalog', [{ id: 3, organization_id: ORG, name: 'Agricium', unit: 'SCU', quality_label: 'Grade A', price_per_unit_uec: 5 }]);
        seed('quartermaster_locations', [{ id: 4, organization_id: ORG, name: 'Bay 3', platform_location_id: null }]);
        seed('users', [{ id: 42, name: 'D. Okonkwo', email: 'd@example.com', discord_id: '123' }]);
        const page = await ledger.readMovements(ORG, ['commodity'], null);
        expect(page.rows).toHaveLength(1);
        const [row] = page.rows;
        expect(Object.keys(row).sort()).toEqual(['actor', 'at', 'delta', 'eraId', 'id', 'itemName', 'kind', 'lineId', 'note', 'party', 'place', 'quality', 'reason', 'source', 'unit'].sort());
        expect(row).toMatchObject({ lineId: 5, quality: 'Grade A', note: 'For the Hurston run.', source: 'contract', place: { id: 4, name: 'Bay 3' } });
        expect(row.actor).toEqual({ id: 42, name: 'D. Okonkwo' });
        expect(JSON.stringify(page)).not.toMatch(/nope|internal_note|d@example\.com|discord|Another org/);
    });
});

describe('a keyed line carries five catalogue facts', () => {
    it('named field by field, never the platform row', () => {
        const facts = wh.toCatalogueFacts({ name: 'Agricium', price_sell: 27200, is_refinable: true, is_illegal: false, is_volatile_qt: null, is_volatile_time: true, uex_id: 9, source_url: 'x' } as never);
        expect(facts).toEqual({ name: 'Agricium', sellPerUnitUec: 27200, refinable: true, illegal: false, volatile: true });
        expect(wh.toCatalogueFacts(null)).toBeNull();
    });
});

describe('the overview counts the catalogue on the caller org alone', () => {
    it('catalogueCount beside the aggregate, so a failed bundle is never read as an empty catalogue', async () => {
        seed('warehouse_catalog', [{ id: 1, organization_id: ORG, name: 'A' }, { id: 2, organization_id: ORG, name: 'B' }, { id: 3, organization_id: OTHER, name: 'C' }]);
        h.db.rpcAnswer = (name) => (name === 'warehouse_overview_stats' ? { data: [{ total_stocks: 0, total_on_hand: 0, total_reserved: 0, low_stock_count: 0, open_request_count: 0 }], error: null } : undefined);
        const ov = await wh.getWarehouseOverview(ORG);
        expect(ov).toEqual({ totalStocks: 0, totalOnHand: 0, totalReserved: 0, lowStockCount: 0, openRequestCount: 0, catalogueCount: 2 });
    });
});

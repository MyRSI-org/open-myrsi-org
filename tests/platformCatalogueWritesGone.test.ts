import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The operator's commodity, item and category edits and deletes answer success only when they matched a row. An id that
// matched none is the portal's one refusal (platformRecordGone: PlatformRefusal, 404, RECORD_GONE); a row that is there is
// written as before. The REAL writers over the PostgREST-shaped fake.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { updatePlatformCommodity, deletePlatformCommodity, updatePlatformCommodityCategory, deletePlatformCommodityCategory } from '../lib/db/warehouse';
import { updatePlatformItem, deletePlatformItem, updatePlatformItemCategory, deletePlatformItemCategory } from '../lib/db/quartermaster';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { PlatformRefusal } from '../lib/errors';

const MISSING = 987654;

const seed = (): Record<string, Row[]> => ({
    warehouse_platform_categories: [{ id: 41, display_name: 'Metals', updated_at: null }],
    warehouse_platform_commodities: [{ id: 42, name: 'Agricium', platform_category_id: null, updated_at: null }],
    warehouse_catalog: [],
    quartermaster_platform_categories: [{ id: 51, name: 'Armour', updated_at: null }],
    quartermaster_catalog: [
        { id: 52, name: 'Medpen', source: 'platform', platform_category_id: null, updated_at: null },
        { id: 53, name: 'Our own', source: 'org', platform_category_id: null, updated_at: null },
    ],
    quartermaster_inventory: [],
    quartermaster_levels: [],
    logistics_supply_asks: [],
});

beforeEach(() => { h.world = makeWorld(seed()); });

type Answer = 'ok' | { status: number; code: string | undefined; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof PlatformRefusal ? e.httpStatus : 500,
    code: (e as { clientCode?: string }).clientCode,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, code: 'RECORD_GONE', words: RECORD_GONE_WORDS };
const row = (table: string, id: number) => (h.world.tables[table] ?? []).find((r) => r.id === id);

describe('the operator: a catalogue edit or delete on an id that matched no row is the one 404, never a success', () => {
    const cases: Array<{ name: string; table: string; own: number; run: (id: number) => Promise<unknown>; check: (id: number) => void }> = [
        { name: 'platform:update_commodity', table: 'warehouse_platform_commodities', own: 42, run: (id) => updatePlatformCommodity(id, { name: 'Renamed' }), check: (id) => expect(row('warehouse_platform_commodities', id)?.name).toBe('Renamed') },
        { name: 'platform:delete_commodity', table: 'warehouse_platform_commodities', own: 42, run: (id) => deletePlatformCommodity(id), check: (id) => expect(row('warehouse_platform_commodities', id)).toBeUndefined() },
        { name: 'platform:update_commodity_category', table: 'warehouse_platform_categories', own: 41, run: (id) => updatePlatformCommodityCategory(id, { display_name: 'Ores' }), check: (id) => expect(row('warehouse_platform_categories', id)?.display_name).toBe('Ores') },
        { name: 'platform:delete_commodity_category', table: 'warehouse_platform_categories', own: 41, run: (id) => deletePlatformCommodityCategory(id), check: (id) => expect(row('warehouse_platform_categories', id)).toBeUndefined() },
        { name: 'platform:update_item', table: 'quartermaster_catalog', own: 52, run: (id) => updatePlatformItem(id, { name: 'Medpen II' }), check: (id) => expect(row('quartermaster_catalog', id)?.name).toBe('Medpen II') },
        { name: 'platform:delete_item', table: 'quartermaster_catalog', own: 52, run: (id) => deletePlatformItem(id), check: (id) => expect(row('quartermaster_catalog', id)).toBeUndefined() },
        { name: 'platform:update_item_category', table: 'quartermaster_platform_categories', own: 51, run: (id) => updatePlatformItemCategory(id, { name: 'Armor' }), check: (id) => expect(row('quartermaster_platform_categories', id)?.name).toBe('Armor') },
        { name: 'platform:delete_item_category', table: 'quartermaster_platform_categories', own: 51, run: (id) => deletePlatformItemCategory(id), check: (id) => expect(row('quartermaster_platform_categories', id)).toBeUndefined() },
    ];
    for (const c of cases) {
        it(`${c.name}: a missing id is the one 404 and nothing changes; a row that is there is written`, async () => {
            const before = JSON.stringify(h.world.tables[c.table]);
            expect(await answer(c.run(MISSING))).toEqual(GONE);
            expect(JSON.stringify(h.world.tables[c.table])).toBe(before);
            expect(await answer(c.run(c.own))).toBe('ok');
            c.check(c.own);
        });
    }

    it("platform:update_item and platform:delete_item on an org's own catalogue line (not a platform row): the one 404, the line untouched", async () => {
        expect(await answer(updatePlatformItem(53, { name: 'Taken' }))).toEqual(GONE);
        expect(await answer(deletePlatformItem(53))).toEqual(GONE);
        expect(row('quartermaster_catalog', 53)).toMatchObject({ name: 'Our own', source: 'org' });
    });
});

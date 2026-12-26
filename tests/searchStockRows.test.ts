import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// One row an item, its depots and the one below its floor, read through two mirrors, the Warehouse's Stock
// (warehouse_stock) and the armoury (quartermaster).
//   - "medigel": one row, three depots, one below its floor (the acceptance);
//   - every condition line of an item at a place counts once in its depot; the floor is 019's rule (a live place, a level,
//     what is held there under it); a line with no place is its own depot; a commodity counts in its unit;
//   - a viewer reads the stores they hold, and the other is never read; a store switched off is left out with no word;
//   - a store that fails leaves the other's rows standing, the group failed; past the read's cap a store fails, never a
//     short count;
//   - the re-check finds each item by its id through the same rule, and an archived line's typed name names nothing.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown }; state: { fail: Record<string, unknown>; requests: Array<{ table: string }> } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { runRecheck } from '../lib/db/search/recheck';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { searchDepotOf, type SearchAnswer, type SearchGroupAnswer } from '../lib/search/kinds';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, whCatalogRow, whStockRow, kitCatalogRow, kitLineRow, kitLevelRow, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

/** The base world with only the stores' rows these tests name. */
const stores = (over: Partial<Pick<World, 'whStock' | 'kit' | 'kitLevels'>>): World => ({ ...baseWorld(), whStock: [], kit: [], kitLevels: [], ...over });

async function search(term: string, world: World, viewer: ViewerName = 'officer', features: Record<string, unknown> = {}): Promise<SearchAnswer> {
    h.fake = fakeOf(world, features) as never;
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    return runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds: ['stock'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
}
const stockGroup = (a: SearchAnswer): SearchGroupAnswer | undefined => a.groups.find((g) => g.kind === 'stock');

const medigelWorld = (): World => {
    const medigel = kitCatalogRow(81, 'Medigel');
    return stores({
        kit: [kitLineRow(801, medigel, 61, 160), kitLineRow(802, medigel, 61, 20, { condition: 'used' }), kitLineRow(803, medigel, 62, 28), kitLineRow(804, medigel, 63, 6)],
        kitLevels: [kitLevelRow(901, 63, 81, 20), kitLevelRow(902, 61, 81, 100)],
    });
};

describe('one row an item, its depots, the floor', () => {
    it('"medigel": one row, three depots, one below its floor', async () => {
        const g = stockGroup(await search('medigel', medigelWorld()));
        expect(g?.state).toBe('server');
        expect(g?.hits).toHaveLength(1);
        const hit = g?.hits[0];
        expect(hit).toMatchObject({
            id: 'kit-81', kind: 'stock', title: 'Medigel, 214 units across 3 depots', sub: 'Area18 180 · Everus 28 · Port Tressler 6, below its floor',
            link: '?view=quartermaster&item=81', status: 'quartermaster', marks: ['below'],
        });
        expect(hit?.places?.map(searchDepotOf)).toEqual([
            { place: 'Area18', figure: '180', below: false }, { place: 'Everus', figure: '28', below: false }, { place: 'Port Tressler', figure: '6', below: true },
        ]);
    });

    it("a level at an archived place is never short; a line with no place is its own depot; an archived line is not counted; nothing at or over its level is below", async () => {
        const medigel = kitCatalogRow(81, 'Medigel');
        const world = stores({
            kit: [kitLineRow(801, medigel, 64, 2), kitLineRow(802, medigel, null, 5), kitLineRow(803, medigel, 61, 40), kitLineRow(804, medigel, 61, 900, { is_archived: true })],
            kitLevels: [kitLevelRow(901, 64, 81, 50), kitLevelRow(902, 61, 81, 40)],
        });
        const hit = stockGroup(await search('medigel', world))?.hits[0];
        expect(hit?.title).toBe('Medigel, 47 units across 3 depots');
        expect(hit?.sub).toBe('Area18 40 · No place 5 · Old Depot 2');
        expect(hit?.marks).toBeUndefined();
    });

    it('a commodity counts in its unit, a typed armoury name is one item, and each opens its store on the item', async () => {
        const fuel = whCatalogRow(51, 'Quantum Fuel');
        const world = stores({
            whStock: [whStockRow(501, fuel, 61, 1200), whStockRow(502, fuel, 62, 34, 50)],
            kit: [kitLineRow(604, null, 62, 40, { custom_name: 'Quantum ration' }), kitLineRow(608, null, 61, 2, { custom_name: 'Quantum ration' })],
        });
        const g = stockGroup(await search('quantum', world));
        const byId = Object.fromEntries((g?.hits ?? []).map((x) => [x.id, x]));
        expect(Object.keys(byId).sort()).toEqual(['kit-line-604', 'wh-51']);
        expect(byId['wh-51']).toMatchObject({ title: 'Quantum Fuel, 1,234 SCU across 2 depots', link: '?view=warehouse&item=51', status: 'warehouse', marks: ['below'] });
        expect(byId['kit-line-604']).toMatchObject({ title: 'Quantum ration, 42 units across 2 depots', link: '?view=quartermaster&item=line-604' });
    });

    it('a word only in a line\'s notes matches nothing; an archived commodity and another org\'s lines are never read into a row', async () => {
        const g = stockGroup(await search('kestrel', baseWorld()));
        expect(g?.hits.map((x) => x.id).sort()).toEqual(['kit-71', 'kit-line-604', 'wh-51']);
        expect(g?.hits.find((x) => x.id === 'kit-71')?.title).toBe('Kestrel Medigel, 123 units across 2 depots');
    });
});

describe('two stores, each on its own gate', () => {
    it('a member with the Warehouse alone reads its rows, and the armoury is never read', async () => {
        const g = stockGroup(await search('kestrel', baseWorld(), 'member'));
        expect(g?.hits.map((x) => x.id)).toEqual(['wh-51']);
        expect(h.fake?.state.requests.some((r) => r.table === 'quartermaster_inventory')).toBe(false);
    });

    it('a viewer holding neither store has no stock group, and nothing is read', async () => {
        const a = await search('kestrel', baseWorld(), 'narrow');
        expect(stockGroup(a)).toBeUndefined();
        expect(h.fake?.state.requests.some((r) => ['v_warehouse_stock_with_qty', 'quartermaster_inventory'].includes(r.table))).toBe(false);
    });

    it('one store switched off is left out with no word; both off is off', async () => {
        const one = stockGroup(await search('kestrel', baseWorld(), 'officer', { quartermaster: { enabled: false } }));
        expect(one?.state).toBe('server');
        expect(one?.hits.map((x) => x.id)).toEqual(['wh-51']);
        cache.clear();
        const both = stockGroup(await search('kestrel', baseWorld(), 'officer', { quartermaster: { enabled: false }, warehouse: { enabled: false } }));
        expect(both).toEqual({ kind: 'stock', state: 'off', hits: [], truncated: false, cap: 50 });
    });

    it("one store failing leaves the other's rows standing and the group failed; both failing is failed and empty", async () => {
        h.fake = null;
        const world = baseWorld();
        const failing = async (tables: string[]) => {
            h.fake = fakeOf(world) as never;
            for (const t of tables) (h.fake as unknown as { state: { fail: Record<string, unknown> } }).state.fail[t] = { code: '57014', message: 'canceling statement' };
            const p = parseSearchQuery('kestrel');
            if (!p.ok) throw new Error(p.problem);
            return stockGroup(await runSearch({ organizationId: ORG, viewer: VIEWERS.officer, query: p.query, kinds: ['stock'], ended: false, maps: await liveGateMaps(), nowMs: NOW }));
        };
        const kitDown = await failing(['quartermaster_levels']);
        expect(kitDown?.state).toBe('failed');
        expect(kitDown?.hits.map((x) => x.id)).toEqual(['wh-51']);
        cache.clear();
        const whDown = await failing(['v_warehouse_stock_with_qty']);
        expect(whDown?.state).toBe('failed');
        expect(whDown?.hits.map((x) => x.id).sort()).toEqual(['kit-71', 'kit-line-604']);
        cache.clear();
        expect(await failing(['v_warehouse_stock_with_qty', 'quartermaster_inventory'])).toEqual({ kind: 'stock', state: 'failed', hits: [], truncated: false, cap: 50 });
    });

    it('past the read\'s cap a store fails, never a short count', async () => {
        const fuel = whCatalogRow(51, 'Kestrel Fuel');
        const many = Array.from({ length: 1000 }, (_, i) => whStockRow(10_000 + i, fuel, 61, 1));
        const g = stockGroup(await search('kestrel', stores({ whStock: many }), 'member'));
        expect(g).toEqual({ kind: 'stock', state: 'failed', hits: [], truncated: false, cap: 50 });
    });
});

describe('the re-check', () => {
    async function recheck(ids: string[], viewer: ViewerName = 'officer', world: World = baseWorld()) {
        h.fake = fakeOf(world) as never;
        return runRecheck({ organizationId: ORG, viewer: VIEWERS[viewer], items: ids.map((id) => ({ kind: 'stock' as const, id })), maps: await liveGateMaps(), nowMs: NOW });
    }

    it('each item by its id through the same rule, with its search hit\'s address; withheld and unknown ids are absent', async () => {
        const a = await recheck(['wh-51', 'kit-71', 'kit-line-604', 'wh-52', 'wh-53', 'kit-line-605', 'kit-999']);
        expect(a.failed).toEqual([]);
        expect(a.records.map((r) => [r.id, r.link])).toEqual([
            ['wh-51', '?view=warehouse&item=51'], ['kit-71', '?view=quartermaster&item=71'], ['kit-line-604', '?view=quartermaster&item=line-604'],
        ]);
    });

    it('a member with the Warehouse alone opens its items only', async () => {
        expect((await recheck(['wh-51', 'kit-71'], 'member')).records.map((r) => r.id)).toEqual(['wh-51']);
    });
});

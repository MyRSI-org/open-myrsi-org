// The lists put right by hand: what may be changed, what a value must be, and which list may do what.
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { STARTING_CATEGORIES } from '../lib/marketCategories';

const w = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, asked: [] as unknown[][], did: [] as unknown[][], refuse: null as Error | null, used: [] as string[], put: [] as Array<Record<string, unknown>> }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { from: (table: string) => {
        const eq: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
            select: (cols: string) => { w.asked.push([table, cols]); return q; }, order: () => q, is: () => q, in: () => q,
            limit: async () => ({ data: w.rows, error: null }),
            upsert: async (rows: Array<Record<string, unknown>>) => { w.put.push(...rows); w.rows = [...w.rows, ...rows.map((r, i) => ({ ...r, id: 1000 + w.rows.length + i }))]; return { error: null }; },
            eq: (c: string, v: unknown) => { eq[c] = v; return q; }, ilike: (c: string, v: string) => { w.asked.push([c, v]); return q; },
            range: async (a: number, b: number) => ({ data: w.rows.filter((r) => eq.id === undefined || r.id === eq.id).slice(0, b - a + 1), error: null }),
        };
        return q;
    } },
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/listJoins', () => ({ pagesUsing: async () => w.used, moveNames: async () => undefined }));
const act = (name: string) => async (...a: unknown[]) => { if (w.refuse) throw w.refuse; w.did.push([name, ...a]); return { shipsMerged: 2, errors: 0 }; };
vi.mock('../lib/db/fleet', () => ({ deletePlatformShip: act('delete ship'), mergePlatformShips: act('join ships'), repairShipCatalogDuplicates: act('repair'), updatePlatformShip: act('ship') }));
vi.mock('../lib/db/locations', () => ({ deletePlatformLocation: act('delete place'), updatePlatformLocation: act('place') }));
vi.mock('../lib/db/marketplace', () => ({ deleteMarketplaceCategory: act('delete category'), upsertMarketplaceCategory: act('category') }));
vi.mock('../lib/db/quartermaster', () => ({ deletePlatformItem: act('delete item'), deletePlatformItemCategory: act('delete group'), mergePlatformItems: act('join items'), updatePlatformItem: act('item'), updatePlatformItemCategory: act('group') }));
vi.mock('../lib/db/warehouse', () => ({ deletePlatformCommodity: act('delete commodity'), deletePlatformCommodityCategory: act('delete group'), mergePlatformCommodities: act('join commodities'), updatePlatformCommodity: act('commodity'), updatePlatformCommodityCategory: act('group') }));

const { deleteEntry, ENTRY_LISTS, listEntries, mergeEntries, repairShips, restoreMarketCategories, saveEntry } = await import('../lib/listEntries');
beforeEach(() => { Object.assign(w, { rows: [{ id: 7, name: 'Cutlass Black', manufacturer: 'Drake' }], asked: [], did: [], refuse: null, used: [], put: [] }); });

it('reads named columns only, a page at a time, and a search is a word and never a pattern', async () => {
    for (const list of ENTRY_LISTS) await listEntries(list, '', 0);
    for (const [, cols] of w.asked) expect(String(cols)).not.toContain('*');
    w.asked = [];
    w.rows = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Ship ${i}` }));
    const page = await listEntries('ships', '100%_', 0);
    expect(page.rows).toHaveLength(25);
    expect(page.more).toBe(true);
    expect(w.asked[1]).toEqual(['name', '%100\\%\\_%']);
    await expect(listEntries('users', '', 0)).rejects.toThrow('Choose a list.');
    await expect(listEntries('__proto__', '', 0)).rejects.toThrow('Choose a list.');
});
it('saves only what the list offers, as its writer names it, and says which value is wrong', async () => {
    await saveEntry(1, 'ships', 7, { name: ' Cutlass Blue ', crew_min: 1, wiki_url: null });
    expect(w.did).toEqual([['ship', 7, { name: 'Cutlass Blue', crewMin: 1, wikiUrl: null }]]);
    w.did = [];
    await expect(saveEntry(1, 'ships', 7, { organization_id: 'x' })).rejects.toThrow('cannot be changed here');
    await expect(saveEntry(1, 'ships', 7, { name: '' })).rejects.toThrow('Name is needed.');
    await expect(saveEntry(1, 'ships', 7, { crew_min: 'two' })).rejects.toThrow('Crew, least is not right');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x']) await expect(saveEntry(1, 'ships', 7, { wiki_url: bad }), bad).rejects.toThrow('Wiki page is not right');
    await expect(saveEntry(1, 'ships', 8, { name: 'X' })).rejects.toMatchObject({ httpStatus: 404 });
    expect(w.did).toEqual([]);
});
it("only the marketplace's categories can be new, and one never sits under itself", async () => {
    await expect(saveEntry(1, 'ships', null, { name: 'X' })).rejects.toThrow('Nothing can be added');
    w.rows = [{ id: 7, name: 'Ore', slug: 'ore', listing_kind: 'item', parent_id: null, active: true }];
    await saveEntry(1, 'market', null, { name: 'Gems', slug: 'gems', listing_kind: 'item', parent_id: '7' });
    expect(w.did).toEqual([['category', expect.objectContaining({ name: 'Gems', slug: 'gems', listingKind: 'item', parentId: 7, active: true })]]);
    await expect(saveEntry(1, 'market', 7, { parent_id: '7' })).rejects.toThrow('under itself');
    await expect(saveEntry(1, 'market', null, { name: 'Gems', slug: 'gems', listing_kind: 'anything' })).rejects.toThrow('For is not right');
});
it('joins two of a list that can be joined, and keeps the words of a refusal', async () => {
    await mergeEntries(1, 'items', 3, 4);
    expect(w.did).toEqual([['join items', 3, 4]]);
    await expect(mergeEntries(1, 'places', 3, 4)).rejects.toThrow('cannot be joined');
    await expect(mergeEntries(1, 'items', 3, 3)).rejects.toThrow('Choose another');
    w.refuse = new Error('Cannot delete: 3 listings use it.');
    await expect(deleteEntry(1, 'market', 3)).rejects.toMatchObject({ message: 'It is in use. 3 listings use it.', httpStatus: 409 });
    w.refuse = null;
    expect(await repairShips(1)).toEqual({ merged: 2, failed: 0 });
});
it('one that is in use is not deleted, and the refusal says where', async () => {
    w.used = ['Fleet', 'Operations'];
    await expect(deleteEntry(1, 'ships', 7)).rejects.toMatchObject({ message: 'It is in use in Fleet and Operations. Join it to another entry instead.', httpStatus: 409 });
    expect(w.did).toEqual([]);
    w.used = [];
    await deleteEntry(1, 'ships', 7);
    expect(w.did).toEqual([['delete ship', 7]]);
});
it('the starting categories: only the missing ones are written, each under the one it belongs to', async () => {
    const top = STARTING_CATEGORIES.find((c) => c.under === null)!, child = STARTING_CATEGORIES.find((c) => c.under === top.slug)!;
    w.rows = STARTING_CATEGORIES.filter((c) => c !== top && c !== child).map((c, i) => ({ id: i + 1, slug: c.slug }));
    expect(await restoreMarketCategories(1)).toEqual({ added: 2 });
    expect(w.put.map((r) => r.slug)).toEqual([top.slug, child.slug]);
    expect(w.put[0].parent_id).toBeNull();
    expect(w.put[1].parent_id).toBe(w.rows.find((r) => r.slug === top.slug)?.id);
    w.put = [];
    expect(await restoreMarketCategories(1)).toEqual({ added: 0 });
    expect(w.put).toEqual([]);
});
it('the set that is put back is the one an install starts with', () => {
    const sql = readFileSync('schema.sql', 'utf8').replaceAll('\r\n', '\n');
    const from = sql.indexOf('WITH v(slug, name, parent, kind, icon, pos) AS (VALUES\n');
    const lines = sql.slice(sql.indexOf('\n', from) + 1, sql.indexOf('\n), tops AS (', from)).split('\n');
    const q = (v: string | null) => (v === null ? 'NULL' : `'${v.replaceAll("'", "''")}'`);
    expect(from).toBeGreaterThan(0);
    expect(STARTING_CATEGORIES.map((c) => `(${[q(c.slug), q(c.name), q(c.under), q(c.kind), q(c.icon), c.order].join(',')})`)).toEqual(lines.map((l) => l.trim().replace(/,$/, '')));
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

// The item catalogue sync against UEX's own duplicates (23505 on every sync, up to 500 items a chunk left unwritten). The
// fake table keeps the real one's unique keys: external_uuid, external_id, slug.

type Row = Record<string, unknown> & { id: number };
const h = vi.hoisted(() => ({ table: [] as Array<Record<string, unknown> & { id: number }>, items: [] as Array<Record<string, unknown>>, upserts: [] as number[] }));

vi.mock('../lib/db/uex.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    fetchUexCategories: async () => [{ id: 1, name: 'Armor', type: 'item' }],
    fetchUexItemsForCategory: async () => h.items,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const KEYS = ['external_uuid', 'external_id', 'slug'];
    const clash = (row: Record<string, unknown>, self: number | null) =>
        h.table.some((r) => r.id !== self && KEYS.some((k) => row[k] != null && r[k] === row[k]));
    const refused = (code: string) => ({ data: null, error: { code, message: 'refused' } });
    const upsert = (input: Record<string, unknown> | Record<string, unknown>[]) => {
        const rows = Array.isArray(input) ? input : [input];
        h.upserts.push(rows.length);
        const uuids = rows.map((r) => r.external_uuid);
        if (new Set(uuids).size !== uuids.length) return refused('21000');
        const before = h.table.map((r) => ({ ...r }));
        for (const row of rows) {
            const held = h.table.find((r) => r.external_uuid === row.external_uuid);
            if (clash(row, held?.id ?? null)) { h.table = before; return refused('23505'); }
            if (held) Object.assign(held, row);
            else h.table.push({ ...row, id: 1000 + h.table.length } as Row);
        }
        return { data: null, error: null };
    };
    const from = (table: string) => {
        let act: () => unknown = () => ({ data: table === 'quartermaster_platform_categories' ? [{ id: 11, uex_category_id: 1 }] : h.table.filter((r) => preds.every((p) => p(r))), error: null });
        const preds: Array<(r: Row) => boolean> = [];
        const b: Record<string, unknown> = {
            select: () => b, limit: () => b,
            eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; },
            in: (c: string, v: unknown[]) => { preds.push((r) => v.includes(r[c])); return b; },
            upsert: (rows: Record<string, unknown>[]) => { act = () => upsert(rows); return b; },
            update: (patch: Record<string, unknown>) => {
                act = () => {
                    for (const r of h.table.filter((x) => preds.every((p) => p(x)))) {
                        if (clash({ ...r, ...patch }, r.id)) return refused('23505');
                        Object.assign(r, patch);
                    }
                    return { data: null, error: null };
                };
                return b;
            },
            then: (res: (v: unknown) => unknown) => Promise.resolve(act()).then(res),
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

import { syncPlatformItemCatalog } from '../lib/db/quartermaster';
import { withDistinctSlugs, type UexCommodity } from '../lib/db/uex';

const item = (id: number, uuid: string, name = `Item ${id}`) => ({ id, uuid, name, slug: `item-${id}`, id_category: 1, category: 'Armor', section: 'Armor' });
const sync = () => syncPlatformItemCatalog({ cursorCategoryId: 0, chunkSize: 5 });

beforeEach(() => { h.table = []; h.items = []; h.upserts = []; });

describe('the item sync and UEX\'s duplicates', () => {
    it('an item whose uuid changed keeps its own row, in one batch', async () => {
        h.table = [{ id: 7, source: 'platform', external_id: 1, external_uuid: 'old', slug: 'item-1', name: 'Horizon Helmet' }];
        h.items = [item(1, 'new', 'Horizon Helmet'), item(2, 'b')];
        const out = await sync();
        expect(out).toMatchObject({ itemsSynced: 2, itemErrors: 0, itemsUnattempted: 0, fallbackAborted: false });
        expect(h.table.filter((r) => r.external_id === 1)).toEqual([expect.objectContaining({ id: 7, external_uuid: 'new' })]);
        expect(h.upserts).toEqual([2]);
    });

    it('a uuid UEX lists twice is written once, the last listed, and never fails the batch', async () => {
        h.items = [item(1, 'a'), item(2, 'same'), item(3, 'same')];
        const out = await sync();
        expect(out).toMatchObject({ itemsSynced: 2, itemsSkipped: 1, itemErrors: 0 });
        expect(h.table.map((r) => r.external_id)).toEqual([1, 3]);
        expect(h.upserts).toEqual([2]);
    });

    it('a new uuid another row already holds is not taken: the item is counted as failed, the rest are written', async () => {
        h.table = [
            { id: 7, source: 'platform', external_id: 1, external_uuid: 'old', slug: 'item-1' },
            { id: 8, source: 'platform', external_id: 9, external_uuid: 'new', slug: 'item-9' },
        ];
        h.items = [item(1, 'new'), item(2, 'b')];
        const out = await sync();
        expect(out).toMatchObject({ itemsSynced: 1, itemErrors: 1 });
        expect(h.table.find((r) => r.id === 7)).toMatchObject({ external_uuid: 'old' });
    });
});

describe('withDistinctSlugs', () => {
    const c = (id: number, name: string, slug: string | null) => ({ id, name, slug }) as unknown as UexCommodity;
    it('two commodities on one slug take their names\' slugs; the rest keep UEX\'s', () => {
        expect(withDistinctSlugs([c(165, 'Cobalt (Raw)', 'cobalt'), c(110, 'Cobalt', 'cobalt'), c(3, 'Gold', 'au'), c(4, 'Tin', null)]).map((x) => x.slug))
            .toEqual(['cobalt-raw', 'cobalt', 'au', 'tin']);
    });
    it('two of the same name add their ids', () => {
        expect(withDistinctSlugs([c(1, 'Ore', 'ore'), c(2, 'Ore', 'ore')]).map((x) => x.slug)).toEqual(['ore-1', 'ore-2']);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

// The import's ring check walked every bundle page's parent chain with a Set of its own, so a file of n pages in one chain
// cost n squared steps on the one event loop, before the first read, with nothing capping n (12,000 pages held the process
// 7.7 s; a 4 MB file, minutes). Now the page count is capped at what one export holds (WIKI_IMPORT_PAGES_MAX, refused in
// words before any walk), each ring check walks every page once, the write order is built without recursion and the parent
// groups are pushed to, never copied. The REAL importer runs against the wiki world fake.

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, U } from './fixtures/wikiWorldSeed';
import { importWikiPages, WIKI_IMPORT_LOOP_WORDS, WIKI_IMPORT_PAGES_MAX, WIKI_IMPORT_TOO_MANY_WORDS, WIKI_TREE_MAX } from '../lib/db/wiki';
import { RenderableDenial } from '../lib/errors';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const empty = { type: 'doc', content: [] };
const filePage = (id: string, parentPageId: string | null, n: number) =>
    ({ id, parentPageId, title: `Chain ${n}`, slug: `chain-${n}-scale`, content: empty, classificationLevel: 0, sortOrder: 0, caveats: [] });
const fileOf = (pages: ReturnType<typeof filePage>[]) => ({ version: 2 as const, exportedAt: '2026-12-13T00:00:00Z', pages }) as never;
/** n pages in one chain, each under the one before; `ring`: the first under the last as well. */
function chain(n: number, ring = false) {
    const pages = Array.from({ length: n }, (_, i) => filePage(`c${i}`, i === 0 ? null : `c${i - 1}`, i));
    if (ring) pages[0].parentPageId = `c${n - 1}`;
    return pages;
}
const pageCount = () => h.world.tables.wiki_pages.length;

describe('the page count is capped before any walk of the file', () => {
    it('holds what one export holds, so an exporter\'s own file always imports', () => {
        expect(WIKI_IMPORT_PAGES_MAX).toBe(WIKI_TREE_MAX);
    });

    it(`a file of more than ${WIKI_IMPORT_PAGES_MAX} pages is refused in words (413), and nothing is read or written`, async () => {
        const before = pageCount();
        const err = await importWikiPages(fileOf(chain(WIKI_IMPORT_PAGES_MAX + 1)), 'new', false, U.high, org, HIGH()).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as RenderableDenial).message).toBe(WIKI_IMPORT_TOO_MANY_WORDS);
        expect((err as RenderableDenial).httpStatus).toBe(413);
        expect((err as RenderableDenial).auditEvent).toBe('wiki.import.too_many_pages');
        expect(pageCount()).toBe(before);
    });
});

describe('the ring checks are linear in the page count', () => {
    // On c9b0934 every page of the chain walked to its top before the ring at the end was met: n squared / 2 steps (50
    // million here), seconds of a frozen process, far past the budget.
    it(`a chain of ${WIKI_IMPORT_PAGES_MAX - 2} pages and a ring of two after it is refused in words, at once`, async () => {
        const before = pageCount();
        const pages = [...chain(WIKI_IMPORT_PAGES_MAX - 2), filePage('r1', 'r2', -1), filePage('r2', 'r1', -2)];
        const t = Date.now();
        await expect(importWikiPages(fileOf(pages), 'new', false, U.high, org, HIGH())).rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
        expect(Date.now() - t).toBeLessThan(timeBudget(2000));
        expect(pageCount()).toBe(before);
    }, timeBudget(10_000));

    it('a ring of every page of the file is refused in words', async () => {
        await expect(importWikiPages(fileOf(chain(WIKI_IMPORT_PAGES_MAX, true)), 'new', false, U.high, org, HIGH())).rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
    }, timeBudget(10_000));

    it('a page leading into a ring it is not on still refuses the file', async () => {
        const pages = [filePage('a', 'b', 0), filePage('b', 'c', 1), filePage('c', 'b', 2), filePage('d', null, 3)];
        await expect(importWikiPages(fileOf(pages), 'new', false, U.high, org, HIGH())).rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
    });

    it('a long chain with no ring imports whole, each page under the one before it (written parent first, no recursion)', async () => {
        const n = 2000;
        const before = pageCount();
        const out = await importWikiPages(fileOf(chain(n).reverse()), 'new', false, U.high, org, HIGH());
        expect(out).toMatchObject({ inserted: n });
        expect(pageCount()).toBe(before + n);
        const byTitle = new Map(h.world.tables.wiki_pages.map((p) => [p.title as string, p]));
        for (let i = 1; i < n; i++) expect(byTitle.get(`Chain ${i}`)!.parent_page_id).toBe(byTitle.get(`Chain ${i - 1}`)!.id);
        expect(byTitle.get('Chain 0')!.parent_page_id ?? null).toBeNull();
    }, timeBudget(60_000));
});

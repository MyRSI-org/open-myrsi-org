import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The wiki tree's gated read in one statement (lib/db/wiki.ts readGatedPages)
// =============================================================================
// The tree, the export and the import's slug map read wiki_pages keyset-paged to an EMPTY page, so a wiki of any size sent
// a second statement that held nothing. The first page now asks its exact count beside its rows and is the whole read when
// it holds them all (firstPageWhole). A first page short of its count reads on to an empty page as before; the cap and its
// cut are unchanged. Pinned over the wiki world (the anti-join evaluated, the count counting only rows the gate keeps):
// the tree 1 wiki_pages statement, was 2; the answer equal.

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, viewer, MARK } from './fixtures/wikiWorldSeed';
import { getWikiPages, WIKI_TREE_MAX } from '../lib/db/wiki';

let org: string;
const id = (n: number) => `5d000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, extra: Row = {}): Row => ({
    id: id(n), organization_id: org, parent_page_id: null, title: `Page ${n}`, template: 'plain', doctrine_status: null, summary: null, excerpt: '',
    classification_level: 0, sort_order: n, menu_structure_locked: false, updated_at: '2026-01-01T00:00:00Z', stale_count: 0, ...extra,
});

const seed = (pages: Row[], markers: Row[] = []) => {
    h.world = makeWorld({
        organizations: [{ id: org, features: {} }],
        security_limiting_markers: [{ id: MARK.alpha, organization_id: org, name: 'Alpha', code: 'ALPHA', description: null, sync_restricted: false }],
        wiki_pages: pages,
        wiki_page_limiting_markers: markers,
        wiki_page_links: [],
        roles: [],
    });
};

beforeEach(() => { org = newOrg(); });

describe('the wiki tree', () => {
    it('a wiki on one page is one gated statement (1, was 2), its pages and meta as before', async () => {
        // Five pages, one under another, one caveated the reader does not hold (the count is the gate's, not the table's).
        seed([page(1), page(2, { parent_page_id: id(1) }), page(3), page(4), page(5)], [{ page_id: id(5), marker_id: MARK.alpha }]);
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages.map((p) => p.id).sort()).toEqual([id(1), id(2), id(3), id(4)]);
        expect(tree.meta).toEqual({ cap: WIKI_TREE_MAX, returned: 4, saturated: false, oldestIncludedAt: null });
        const reads = h.world.reads('wiki_pages');
        expect(reads).toHaveLength(1);
        expect(h.world.reads()).toHaveLength(1); // nothing else: every parent is in the window
    });

    it('an empty wiki: one statement, as before', async () => {
        seed([]);
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages).toEqual([]);
        expect(h.world.reads('wiki_pages')).toHaveLength(1);
    });

    it('past one page (the server cuts at 1,000) it reads on to an empty page: every page, the same meta', async () => {
        seed(Array.from({ length: 1200 }, (_v, n) => page(n + 1)));
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages).toHaveLength(1200);
        expect(tree.meta).toEqual({ cap: WIKI_TREE_MAX, returned: 1200, saturated: false, oldestIncludedAt: null });
        expect(h.world.reads('wiki_pages')).toHaveLength(3); // 1,000 (count 1,200), 200, then the empty page
    });
});

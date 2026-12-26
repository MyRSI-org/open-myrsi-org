import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Wiki's caveat rule runs IN the query (lib/db/markerGate.ts, lib/db/wikiGate.ts): every wiki read that lists, pages
// or counts carries the anti-join, so the tree's window, its meta and the delete preview's counts never rest on a page
// the reader may not read. Pinned over a fake that evaluates the anti-join and cuts every response at PostgREST's 1,000
// rows.
// =============================================================================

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
const page = (n: number, level = 0): Row => ({
    id: id(n), organization_id: org, parent_page_id: null, title: `Page ${n}`, template: 'plain', doctrine_status: null, summary: null, excerpt: '',
    classification_level: level, sort_order: n, menu_structure_locked: false, updated_at: '2026-01-01T00:00:00Z', stale_count: 0,
});

beforeEach(() => {
    org = newOrg();
    // 1,200 caveated pages first by id (Alpha), then 300 plain ones, then 50 above level 1.
    const pages = [
        ...Array.from({ length: 1200 }, (_v, n) => page(n)),
        ...Array.from({ length: 300 }, (_v, n) => page(2000 + n)),
        ...Array.from({ length: 50 }, (_v, n) => page(3000 + n, 3)),
    ];
    h.world = makeWorld({
        organizations: [{ id: org, features: {} }],
        security_limiting_markers: [{ id: MARK.alpha, organization_id: org, name: 'Alpha', code: 'ALPHA', description: null, sync_restricted: false }],
        wiki_pages: pages,
        wiki_page_limiting_markers: Array.from({ length: 1200 }, (_v, n) => ({ page_id: id(n), marker_id: MARK.alpha })),
        wiki_page_links: [],
        roles: [],
    });
});

describe('the tree gates caveats in SQL, before any window', () => {
    it('a reader without the caveat gets every page they may read, and a meta that counts only those', async () => {
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages).toHaveLength(300);
        expect(tree.pages.every((p) => p.title.startsWith('Page 2'))).toBe(true);
        expect(tree.meta).toEqual({ cap: WIKI_TREE_MAX, returned: 300, saturated: false, oldestIncludedAt: null });
    });

    it('the query itself carries the anti-join and the level (the database drops the rows, not the server)', async () => {
        await getWikiPages(org, viewer(org));
        const reads = h.world.reads('wiki_pages');
        expect(reads.length).toBeGreaterThan(0);
        for (const r of reads) {
            expect(r.select).toMatch(/unheld:wiki_page_limiting_markers\(marker_id\)/);
            expect(r.calls).toContainEqual(['is', 'unheld', null]);
            expect(r.calls).toContainEqual(['or', 'classification_level.is.null,classification_level.lte.1']);
        }
        // Nothing the reader may not read was ever served.
        expect(reads.reduce((n, r) => n + r.returned, 0)).toBe(300);
    });

    it('a reader holding the caveat pages past PostgREST\'s 1,000 rows to an empty page and reads all 1,500', async () => {
        const tree = await getWikiPages(org, viewer(org, { limitingMarkers: [{ id: MARK.alpha }] }));
        expect(tree.pages).toHaveLength(1500);
        expect(new Set(tree.pages.map((p) => p.id)).size).toBe(1500);
        for (const r of h.world.reads('wiki_pages')) expect(r.calls).toContainEqual(['not', 'unheld.marker_id', 'in', `(${MARK.alpha})`]);
        expect(tree.meta.saturated).toBe(false);
    });

    it('a level-3 reader holding the caveat reads every page', async () => {
        const tree = await getWikiPages(org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] }));
        expect(tree.pages).toHaveLength(1550);
    });

    it('a failed read is an error, never an empty wiki', async () => {
        h.world.failOn = (t) => (t === 'wiki_pages' ? { code: '57014', message: 'timeout' } : null);
        await expect(getWikiPages(org, viewer(org))).rejects.toThrow();
    });
});

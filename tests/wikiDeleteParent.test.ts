import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Deleting a page: the SERVER refuses while any page sits under it, in words and with no count (a child may be one the
// deleter cannot read), and deletes nothing. Otherwise the page goes in ONE direct delete, so 034's trigger turns the
// links into it red (a level 0 page with no caveat, under its last title) or removed (no label, no id).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, MARK } from './fixtures/wikiWorldSeed';
import { deleteWikiPage, WIKI_DELETE_HAS_CHILDREN_WORDS } from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const exists = (id: string) => h.world.tables.wiki_pages.some((p) => p.id === id);
const deletes = () => h.world.requests.filter((r) => r.calls.some((c) => c[0] === 'delete'));

describe('a page with pages under it', () => {
    it('is refused in words, and nothing is deleted', async () => {
        await expect(deleteWikiPage(P.l3, org, viewer(org, { clearanceLevel: { level: 3 } }))).rejects.toThrow(WIKI_DELETE_HAS_CHILDREN_WORDS);
        expect(exists(P.l3)).toBe(true);
        expect(deletes()).toEqual([]);
    });

    it('a child the deleter cannot read refuses it the same way, and the words name nothing', async () => {
        h.world.tables.wiki_pages.push({ ...h.world.tables.wiki_pages.find((p) => p.id === P.child)!, id: '5a000000-0000-4000-8000-0000000000c3', parent_page_id: P.open, title: 'Hidden child title', classification_level: 3 });
        const refused = deleteWikiPage(P.open, org, viewer(org));
        await expect(refused).rejects.toThrow(WIKI_DELETE_HAS_CHILDREN_WORDS);
        await refused.catch((e: Error) => expect(e.message).toBe('Move the pages under this one first.'));
        expect(exists(P.open)).toBe(true);
    });
});

describe('a page with none', () => {
    it('goes in one direct delete, scoped to the org, and a link into an open page turns red under its last title', async () => {
        await deleteWikiPage(P.bound, org, viewer(org));
        expect(exists(P.bound)).toBe(false);
        expect(deletes()).toHaveLength(1);
        expect(deletes()[0]).toMatchObject({ table: 'wiki_pages' });
        expect(deletes()[0].calls).toEqual(expect.arrayContaining([['eq', 'id', P.bound], ['eq', 'organization_id', org]]));
        expect(h.world.tables.wiki_page_links.find((l) => l.nid === 'nidBound001')).toMatchObject({ to_id: null, label: 'Bound since', removed: false });
    });

    it('a link into a classified page turns removed: no label, no id', async () => {
        h.world.tables.wiki_page_links.push({ id: 9, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidAlpha001', to_kind: 'page', to_id: P.alpha, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
        await deleteWikiPage(P.alpha, org, viewer(org, { limitingMarkers: [{ id: MARK.alpha }] }));
        expect(h.world.tables.wiki_page_links.find((l) => l.nid === 'nidAlpha001')).toMatchObject({ to_id: null, label: null, removed: true });
    });
});

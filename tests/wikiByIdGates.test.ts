import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Wiki's by-id reads gate the id FIRST: the page (`wiki_page`), the delete preview (`wiki_delete_preview`) and the
// classify preview (`wiki_classify_preview`) answer ONE way for a page that is missing, another org's or unreadable, and
// compute nothing behind it: no link rows, no contributors, no marks, no roster, no count. Pinned on the readers over a
// fake that evaluates the gate; the handler's one 404 shape is pinned in tests/queryAuthGate.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OTHER } from './fixtures/wikiWorldSeed';
import { getWikiPageDetail } from '../lib/db/wiki';
import { readWikiDeletePreview, wikiPageReadable } from '../lib/db/wikiLinks';
import { readWikiClassifyPreview } from '../lib/db/wikiClassify';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const UNREADABLE = [
    ['above the reader\'s level', P.l3],
    ['under a caveat the reader lacks', P.alpha],
    ['another org\'s', P.foreign],
    ['missing', P.missing],
] as const;
// A failed open also resolves the viewer's OWN open out-of-date notice on the page (`system:no_longer_reader`), a write
// scoped to their own row, never a read of anything behind the gate.
const ownResolve = (r: { table: string; calls: Array<[string, ...unknown[]]> }) => r.table === 'notifications'
    && r.calls.some((c) => c[0] === 'update') && r.calls.some((c) => c[0] === 'eq' && c[1] === 'user_id' && c[2] === U.reader);
const readsBeyondTheGate = () => h.world.requests.filter((r) => r.table !== 'wiki_pages' && r.table !== 'organizations' && r.table !== 'roles' && !ownResolve(r));

describe('the page (wiki_page)', () => {
    it.each(UNREADABLE)('a page %s is null, and nothing behind the gate is read', async (_why, id) => {
        expect(await getWikiPageDetail(org, viewer(org), id)).toBeNull();
        expect(readsBeyondTheGate()).toEqual([]);
        expect(h.world.reads('wiki_pages')).toHaveLength(1);
        // The database answered nothing: the gate is in the query (the JS twin after it is only a tripwire).
        expect(h.world.reads('wiki_pages')[0].returned).toBe(0);
    });

    it('a readable page answers itself: projected body, people as ids, counts and the viewer\'s own marks', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        expect(page).toMatchObject({
            id: P.source, title: 'Source page', classificationLevel: 1, startedById: U.high, lastEditorId: U.high,
            contributorIds: [U.high, U.reader], contributorCount: 2, myMarks: { helped: true, stale: false },
        });
    });

    it('a malformed id reads nothing', async () => {
        expect(await getWikiPageDetail(org, viewer(org), 'not-a-page')).toBeNull();
        expect(h.world.requests).toEqual([]);
    });

    it('the org is the caller\'s: the same id under another org\'s reader is null', async () => {
        expect(await getWikiPageDetail(OTHER, viewer(OTHER), P.source)).toBeNull();
    });
});

describe('the delete preview (wiki_delete_preview)', () => {
    it.each(UNREADABLE)('a page %s is null, and no inbound link is read or counted', async (_why, id) => {
        expect(await readWikiDeletePreview(org, viewer(org), id)).toBeNull();
        expect(h.world.reads('wiki_page_links')).toEqual([]);
    });

    it('a readable page: readable linking pages named, the rest counted in place, whether pages sit under it', async () => {
        const at = '2026-01-01T00:00:00Z';
        h.world.tables.wiki_page_links.push(
            { id: 10, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidToOpen01', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: at },
            { id: 11, organization_id: org, from_kind: 'page', from_page_id: P.l3, from_id: P.l3, nid: 'nidToOpen02', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: at },
            { id: 12, organization_id: org, from_kind: 'page', from_page_id: P.alpha, from_id: P.alpha, nid: 'nidToOpen03', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: at },
            { id: 13, organization_id: org, from_kind: 'page', from_page_id: P.alpha, from_id: P.alpha, nid: 'nidToOpen04', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: at },
        );
        const preview = await readWikiDeletePreview(org, viewer(org), P.open);
        expect(preview).toEqual({ linkedFrom: [{ id: P.source, title: 'Source page' }], linkedFromMore: 0, withheld: 2, hasChildren: false, cut: false, staffNotes: { state: 'ok', items: [], more: 0, cut: false } });
        expect(JSON.stringify(preview)).not.toContain(P.l3);
    });

    it('says when pages sit under it (no count: a child may be unreadable)', async () => {
        const preview = await readWikiDeletePreview(org, viewer(org, { clearanceLevel: { level: 3 } }), P.l3);
        expect(preview?.hasChildren).toBe(true);
    });
});

describe('the classify preview (wiki_classify_preview)', () => {
    it.each(UNREADABLE)('a source page %s answers gone, and no member is read or counted', async (_why, id) => {
        const answer = await readWikiClassifyPreview(org, viewer(org), { level: 0, caveatIds: [], sourcePageId: id, targetPageId: P.open });
        expect(answer).toEqual({ kind: 'gone' });
        expect(h.world.reads('users')).toEqual([]);
        expect(h.world.reads('user_limiting_markers')).toEqual([]);
    });

    it('so does a target page the reader may not read', async () => {
        expect(await readWikiClassifyPreview(org, viewer(org), { level: 0, caveatIds: [], sourcePageId: P.open, targetPageId: P.l3 })).toEqual({ kind: 'gone' });
        expect(h.world.reads('users')).toEqual([]);
    });
});

describe('wikiPageReadable (the page\'s own gate, shared)', () => {
    it('answers the same no for missing, foreign and unreadable, and yes for a readable page', async () => {
        for (const [, id] of UNREADABLE) expect(await wikiPageReadable(org, viewer(org), id)).toBe(false);
        expect(await wikiPageReadable(org, viewer(org), P.open)).toBe(true);
        expect(await wikiPageReadable(org, null, P.open)).toBe(false);
    });
});

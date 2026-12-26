import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The slug never leaves the server: the tree, a page, the picker's targets and the two previews address pages by id. The
// tree carries no body and no people either. Pinned on what each read ANSWERS (and that the slug is not even asked for),
// over a fake holding a distinctive slug on every page. The export bundle keeps its v1 `slug` (the importer's
// update-or-create key).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, PLANTED, U } from './fixtures/wikiWorldSeed';
import { getWikiPages, getWikiPageDetail, createWikiPage, updateWikiPage } from '../lib/db/wiki';
import { readWikiDeletePreview, readWikiLinkTargets } from '../lib/db/wikiLinks';
import { readWikiClassifyPreview } from '../lib/db/wikiClassify';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const SLUG = /slug-x7/;

describe('no read answers a slug', () => {
    it('the tree: no slug, no body, no people', async () => {
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages.length).toBeGreaterThan(0);
        expect(JSON.stringify(tree)).not.toMatch(SLUG);
        for (const p of tree.pages) {
            expect(Object.keys(p)).not.toContain('slug');
            expect(Object.keys(p)).not.toContain('content');
            expect(Object.keys(p)).not.toContain('createdBy');
            expect(Object.keys(p)).not.toContain('updatedBy');
        }
        for (const r of h.world.reads('wiki_pages')) expect(r.select).not.toMatch(/\bslug\b|\bcontent\b/);
    });

    it('the page: no slug', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        expect(page).not.toBeNull();
        expect(JSON.stringify(page)).not.toMatch(SLUG);
        expect(Object.keys(page ?? {})).not.toContain('slug');
        for (const r of h.world.reads('wiki_pages')) expect(r.select).not.toMatch(/\bslug\b/);
    });

    it('the delete preview, the classify preview and the picker: no slug', async () => {
        h.world.tables.wiki_page_links.push({ id: 20, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidToOpen09', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
        const answers = [
            await readWikiDeletePreview(org, viewer(org), P.open),
            await readWikiClassifyPreview(org, viewer(org), { level: 0, caveatIds: [], sourcePageId: P.open, targetPageId: P.source }),
            await readWikiLinkTargets(org, viewer(org), 'o'),
        ];
        expect(JSON.stringify(answers)).not.toMatch(SLUG);
        for (const r of h.world.reads('wiki_pages')) expect(r.select).not.toMatch(/\bslug\b/);
    });
});

// The slug a save gives a page never depends on another page: a suffix added only when the plain slug was taken told a
// writer (through the export, which hands them their own page's slug) that a page they may not read exists under a title
// they guessed.
describe('the slug a save gives is the same shape whatever else the org holds', () => {
    const WRITER = () => viewer(org, { permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });
    const slugOf = (id: string) => String(h.world.tables.wiki_pages.find((p) => p.id === id)!.slug);
    const SHAPE = (words: string) => new RegExp(`^${words}-[0-9a-f]{10}$`);

    it('a writer creating the title of a level-3 page they may not read gets the shape a title nobody holds gets', async () => {
        h.world.tables.wiki_pages.find((p) => p.id === P.l3)!.slug = 'operation-nightglass-doctrine';
        const hit = await createWikiPage({ title: PLANTED.l3Title, content: { type: 'doc', content: [] } }, U.reader, org, WRITER());
        const miss = await createWikiPage({ title: 'Some unused words', content: { type: 'doc', content: [] } }, U.reader, org, WRITER());
        expect(slugOf(hit.id)).toMatch(SHAPE('operation-nightglass-doctrine'));
        expect(slugOf(miss.id)).toMatch(SHAPE('some-unused-words'));
        // No query asked whether any other page holds a slug.
        for (const r of h.world.reads('wiki_pages')) expect(r.select).not.toMatch(/\bslug\b/);
    });

    it('a rename gets a new slug of that shape; a save that keeps the title keeps the slug', async () => {
        h.world.tables.wiki_pages.find((p) => p.id === P.l3)!.slug = 'operation-nightglass-doctrine';
        const before = slugOf(P.open);
        await updateWikiPage(P.open, { overwrite: true, title: 'Open page', content: { type: 'doc', content: [] } }, U.reader, org, WRITER());
        expect(slugOf(P.open)).toBe(before);
        await updateWikiPage(P.open, { overwrite: true, title: PLANTED.l3Title }, U.reader, org, WRITER());
        expect(slugOf(P.open)).toMatch(SHAPE('operation-nightglass-doctrine'));
    });
});

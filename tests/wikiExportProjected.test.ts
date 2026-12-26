import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The export's bodies are projected for the exporter. The export reads its own pages (no longer the tree), the read
// predicate in SQL, and every body passes projectDocForReader in reader mode before it leaves: an exporter cleared for
// the source page never carries a title above their clearance, nor the id of a target they may not read (a page, a
// Client member). An export past the ceiling refuses in words rather than leaving pages out.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, PLANTED, U } from './fixtures/wikiWorldSeed';
import { exportWikiPages, readWikiExportPages } from '../lib/db/wiki';
import { wikiHomeForReader } from '../lib/db/wikiLinks';
import { updateWikiHomeConfig } from '../lib/db/system';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

describe('the export is the exporter\'s pages, bodies projected', () => {
    it('a level-1 exporter: no page above them, no planted title, no unreadable target\'s id, anywhere in the bundle', async () => {
        const bundle = await exportWikiPages(org, viewer(org));
        const wire = JSON.stringify(bundle);
        expect(bundle.pages.map((p) => p.id).sort()).toEqual([P.bound, P.child, P.open, P.source].sort());
        for (const words of [PLANTED.l3Title, PLANTED.alphaTitle, PLANTED.foreignTitle, PLANTED.clientName, PLANTED.l3OpName, PLANTED.l3RecordSummary, PLANTED.hiddenSubjectHandle]) {
            expect(wire, `"${words}" is in the export`).not.toContain(words);
        }
        for (const id of [P.l3, P.alpha, P.foreign, String(U.client)]) expect(wire, id).not.toContain(id);
    });

    it('a withheld link leaves as { kind, nid } so an import can drop it; a readable one carries its id', async () => {
        const [source] = (await readWikiExportPages(org, viewer(org))).filter((p) => p.id === P.source);
        const nodes = (source.content as { content: Array<{ content: Array<{ type: string; attrs: Record<string, unknown> }> }> }).content[0].content;
        const at = (nid: string) => nodes.find((n) => n.attrs.nid === nid)?.attrs;
        expect(at('nidL3page01')).toEqual({ kind: 'page', nid: 'nidL3page01' });
        expect(at('nidClient01')).toEqual({ kind: 'member', nid: 'nidClient01' });
        expect(at('nidOpen001')).toMatchObject({ kind: 'page', id: P.open });
    });

    it('a level-3 exporter holding Alpha carries those pages and their links', async () => {
        const bundle = await exportWikiPages(org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] }));
        expect(bundle.pages.map((p) => p.id)).toEqual(expect.arrayContaining([P.l3, P.alpha]));
        expect(JSON.stringify(bundle)).toContain(PLANTED.l3Title);
        expect(bundle.pages.find((p) => p.id === P.alpha)?.caveats).toEqual([{ code: 'ALPHA', name: 'Alpha' }]);
    });

    it('the projection is batched: the link rows and each kind are read once for the whole export, not once a page', async () => {
        await exportWikiPages(org, viewer(org));
        expect(h.world.reads('wiki_page_links')).toHaveLength(1); // the page says how many rows there are, and holds them all
        expect(h.world.reads('users')).toHaveLength(1);
    });

    it('a failed read is an error, never a smaller export', async () => {
        h.world.failOn = (t) => (t === 'wiki_page_links' ? { code: '57014', message: 'timeout' } : null);
        await expect(exportWikiPages(org, viewer(org))).rejects.toThrow();
    });

    it('past the ceiling it refuses in words, never a partial file', async () => {
        const many = Array.from({ length: 10_000 }, (_v, n) => ({
            ...h.world.tables.wiki_pages[1], id: `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`, title: `P${n}`,
        }));
        h.world.tables.wiki_pages.push(...many);
        await expect(readWikiExportPages(org, viewer(org))).rejects.toThrow(/more than one export holds/);
    });
});

// The wiki home config leaves projected for its reader too (the export, `main` and initial-state: wikiHomeForReader), and
// the home editor's save keeps a featured page its writer was never shown.
describe('the wiki home config, as its reader may read it', () => {
    const FEATURED = [P.open, P.l3, P.alpha];
    const seedHome = (ids: string[] = FEATURED) => {
        h.world = makeWorld(seedWiki(org, { settings: [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [...ids] } }] }));
    };
    const stored = () => (h.world.tables.settings.find((s) => s.key === 'wikiHomeConfig')!.value as { featuredPageIds: string[] }).featuredPageIds;

    it('a level-1 exporter without ALPHA carries no id of a featured page they may not read; a cleared one carries all three', async () => {
        seedHome();
        const low = await exportWikiPages(org, viewer(org));
        expect(low.wikiHomeConfig?.featuredPageIds).toEqual([P.open]);
        const wire = JSON.stringify(low);
        expect(wire).not.toContain(P.l3);
        expect(wire).not.toContain(P.alpha);
        const high = await exportWikiPages(org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] }));
        expect(high.wikiHomeConfig?.featuredPageIds).toEqual(FEATURED);
    });

    it('the reader\'s view keeps their order, drops another org\'s and a missing page, and a junk id', async () => {
        seedHome();
        const out = await wikiHomeForReader(org, viewer(org), { featuredPageIds: [P.bound, P.foreign, P.missing, 'nope', P.open, P.bound] });
        expect(out.featuredPageIds).toEqual([P.bound, P.open]);
    });

    it('A Start here page the reader may not read leaves the key out; one they may read stays (the export too)', async () => {
        for (const [start, low, high] of [[P.l3, undefined, P.l3], [P.alpha, undefined, P.alpha], [P.foreign, undefined, undefined], ['nope', undefined, undefined], [P.open, P.open, P.open]] as const) {
            h.world = makeWorld(seedWiki(org, { settings: [{ organization_id: org, key: 'wikiHomeConfig', value: { startHerePageId: start } }] }));
            const cleared = viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] });
            expect((await wikiHomeForReader(org, viewer(org), { startHerePageId: start })).startHerePageId, start).toBe(low);
            expect((await wikiHomeForReader(org, cleared, { startHerePageId: start })).startHerePageId, start).toBe(high);
            const exported = await exportWikiPages(org, viewer(org));
            expect(exported.wikiHomeConfig === null || !('startHerePageId' in exported.wikiHomeConfig) || low !== undefined, start).toBe(true);
        }
    });

    it('a writer\'s untouched round-trip of what they were shown keeps the stored list exactly, its order included', async () => {
        seedHome([P.l3, P.open, P.alpha]);
        await updateWikiHomeConfig({ featuredPageIds: [P.open], hideRecentlyUpdated: true }, org, viewer(org));
        expect(stored()).toEqual([P.l3, P.open, P.alpha]);
    });

    it('a writer\'s edit keeps every featured page they were never shown, after their own list', async () => {
        seedHome();
        await updateWikiHomeConfig({ featuredPageIds: [P.bound, P.open] }, org, viewer(org));
        expect(stored()).toEqual([P.bound, P.open, P.l3, P.alpha]);
        // A writer cleared for everything edits the whole list, as before.
        await updateWikiHomeConfig({ featuredPageIds: [P.alpha] }, org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] }));
        expect(stored()).toEqual([P.alpha]);
    });
});

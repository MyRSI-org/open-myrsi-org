import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Quick jump's server half: Words in pages is the `wiki_search` subset (lib/db/wikiSearch.ts searchWikiPages over 034's
// wiki_search, modelled in tests/fixtures/wikiSearchModel.ts), gated as its siblings are (wiki:view in
// SUBSET_REQUIRED_PERMISSION, the Wiki module in SUBSET_REQUIRED_FEATURE, a Client refused by role id in
// SUBSET_DENIED_TO_CLIENTS). What a reader types into quick jump is matched against page titles as well as their words,
// so a title is exactly what could leak: a page above the reader's level, one behind a caveat they do not hold and one in
// another org are never named, counted, ranked or let make the answer `truncated`, while a reader cleared for them finds
// them.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, PLANTED, U, MARK } from './fixtures/wikiWorldSeed';
import { searchWikiPages } from '../lib/db/wikiSearch';
import { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } from '../api/query';

let org: string;
beforeEach(() => {
    org = newOrg();
    const rows = seedWiki(org);
    rows.wiki_page_sections = [];
    h.world = makeWorld(rows);
});

const READER = () => viewer(org, { clearanceLevel: { level: 0 }, limitingMarkers: [] });
const CLEARED = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });

describe('quick jump\'s Words in pages is gated as its siblings are', () => {
    it('wiki:view, the Wiki module, and never a Client', () => {
        expect(SUBSET_REQUIRED_PERMISSION.wiki_search).toBe('wiki:view');
        expect(SUBSET_REQUIRED_FEATURE.wiki_search).toBe('wiki');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('wiki_search');
    });
});

describe('a withheld title is never in the answer', () => {
    it('typing a withheld page\'s title finds nothing of it: not the title, not the id, not a count, not `truncated`', async () => {
        for (const typed of ['Nightglass', 'Alpha compartment', 'Another org']) {
            const got = await searchWikiPages(org, READER(), typed, { limit: 1 });
            const wire = JSON.stringify(got);
            for (const words of [PLANTED.l3Title, PLANTED.alphaTitle, PLANTED.foreignTitle, P.l3, P.alpha, P.foreign]) expect(wire).not.toContain(words);
            expect(got.pages).toEqual([]);
            expect(got.truncated).toBe(false);
            expect(Object.keys(got).sort()).toEqual(['cap', 'pages', 'queryUsed', 'truncated']);
        }
    });

    it('beside a readable match, the withheld pages take no place and move no rank', async () => {
        const seen = await searchWikiPages(org, READER(), 'page', { limit: 10 });
        const ids = seen.pages.map((p) => p.id);
        expect(ids).toContain(P.open);
        expect(ids).not.toContain(P.l3);
        expect(ids).not.toContain(P.alpha);
        expect(ids).not.toContain(P.foreign);
    });

    it('a reader cleared for them finds them (they are there to find)', async () => {
        const high = await searchWikiPages(org, CLEARED(), 'Nightglass');
        expect(high.pages.map((p) => p.title)).toEqual([PLANTED.l3Title]);
        const alpha = await searchWikiPages(org, CLEARED(), 'Alpha compartment');
        expect(alpha.pages.map((p) => p.id)).toEqual([P.alpha]);
        // Another org's page is never anyone's here.
        expect((await searchWikiPages(org, CLEARED(), 'Another org')).pages).toEqual([]);
    });
});

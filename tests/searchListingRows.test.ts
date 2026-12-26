import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// One word and a cut page whose every row holds the word proves a further row (SEARCHED ON THE SERVER, more match). 045's
// `q` also matches a tag and a linked stock's commodity name, which the row does not hold: a cut page that read such a
// row, or more than one word and a cut page, never claims one, because the rows past the cut were never held on the words
// (RECENT RECORDS ONLY). An ally's or the platform's listing is never found, whatever it holds.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { baseWorld, fakeOf, listingRow, VIEWERS, ORG, OTHER, NOW, uuid, type World } from './fixtures/searchWorld';

const listingsOnly = (): World => ({ ...baseWorld(), listings: [] });

async function listingGroup(world: World, term: string) {
    cache.clear();
    h.fake = fakeOf(world);
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer: VIEWERS.member, query: p.query, kinds: ['listing'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    const g = a.groups.find((x) => x.kind === 'listing');
    if (!g) throw new Error('no listing group');
    return { state: g.state, count: g.hits.length, truncated: g.truncated, ids: g.hits.map((x) => x.id) };
}

beforeEach(() => { cache.clear(); });

describe('the listing kind: what a cut page may claim', () => {
    it('one word, a cut page: a further row proved, searched on the server', async () => {
        const w = listingsOnly();
        for (let i = 0; i < 60; i++) w.listings.push(listingRow(uuid(1000 + i), `Kestrel lot ${i}`));
        const g = await listingGroup(w, 'kestrel');
        expect(g).toMatchObject({ state: 'server', count: 49, truncated: true });
    });

    it('two words, a cut page: recent records only, and no further row claimed', async () => {
        const w = listingsOnly();
        for (let i = 0; i < 60; i++) w.listings.push(listingRow(uuid(1100 + i), `Kestrel lot ${i}`));
        w.listings.push(listingRow(uuid(1000), 'Kestrel spare parts'));
        const g = await listingGroup(w, 'kestrel parts');
        expect(g).toEqual({ state: 'recent', count: 0, truncated: false, ids: [] });
    });

    it('two words, an uncut page: the rows holding both, searched on the server', async () => {
        const w = listingsOnly();
        w.listings.push(listingRow(uuid(1000), 'Kestrel spare parts'), listingRow(uuid(1001), 'Kestrel lot'));
        expect(await listingGroup(w, 'kestrel parts')).toEqual({ state: 'server', count: 1, truncated: false, ids: [uuid(1000)] });
    });

    it('one word, a cut page of rows 045 matched on a tag: recent records only, and no further row claimed', async () => {
        const w = listingsOnly();
        for (let i = 0; i < 60; i++) w.listings.push(listingRow(uuid(1100 + i), `Supply crate ${i}`, { tags: ['medical'] }));
        for (let i = 0; i < 3; i++) w.listings.push(listingRow(uuid(1000 + i), `Medical kit ${i}`));
        expect(await listingGroup(w, 'medical')).toEqual({ state: 'recent', count: 0, truncated: false, ids: [] });
    });

    it('one word, a full page of matches cut by a newer row 045 matched on its commodity: no further row claimed', async () => {
        const w: World = { ...listingsOnly(), shelfStock: [{ id: uuid(5000), org: ORG, commodity: 'Medical supplies' }] };
        w.listings.push(listingRow(uuid(1100), 'Supply crate', { warehouse_stock_id: uuid(5000) }));
        for (let i = 0; i < 49; i++) w.listings.push(listingRow(uuid(1000 + i), `Medical kit ${i}`));
        expect(await listingGroup(w, 'medical')).toMatchObject({ state: 'recent', count: 49, truncated: false });
    });

    it('one word, an uncut page: a row 045 matched only on a tag or its commodity is not drawn', async () => {
        const w: World = { ...listingsOnly(), shelfStock: [{ id: uuid(5000), org: ORG, commodity: 'Medical supplies' }] };
        w.listings.push(listingRow(uuid(1100), 'Supply crate', { tags: ['medical'] }), listingRow(uuid(1101), 'Cargo lot', { warehouse_stock_id: uuid(5000) }),
            listingRow(uuid(1000), 'Medical kit'));
        expect(await listingGroup(w, 'medical')).toEqual({ state: 'server', count: 1, truncated: false, ids: [uuid(1000)] });
    });

    it("an ally's and the platform's listings are never found", async () => {
        const w = listingsOnly();
        w.listings.push(listingRow(uuid(1000), 'Kestrel allied', { organization_id: OTHER, visibility: 'allied' }),
            listingRow(uuid(1001), 'Kestrel platform', { organization_id: OTHER, visibility: 'platform' }));
        expect(await listingGroup(w, 'kestrel')).toEqual({ state: 'server', count: 0, truncated: false, ids: [] });
    });
});

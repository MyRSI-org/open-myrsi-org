import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A red link turns live only by being written: a create from Wanted (`fromWanted`) binds, in its own write, the red rows
// with those words (case-blind) on source pages the writer may read AND whose readers can all read the new page (level at
// least the new page's, every caveat of it held); every other row stays red. Wanted then empties for that label for every
// reader whose rows were bound. Nothing ever binds by title at read time. Pinned over 034's function as
// tests/fixtures/wikiWritePage.ts models it (the SQL is 034-proof's).
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { createWikiPage, getWikiPageDetail } from '../lib/db/wiki';
import { readWikiWanted, readWikiBacklinks } from '../lib/db/wikiHome';

const ID = (n: number) => `5d000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LEVEL0 = ID(1); const LEVEL3 = ID(2); const ALPHA = ID(3); const NOFORN1 = ID(4);
let org: string;
let nextLink = 200;
const pageRow = (id: string, title: string, level: number): Row => ({
    id, organization_id: org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-04-01T00:00:00.000Z',
    menu_structure_locked: false, template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null,
    checked_by_id: null, reading_minutes: null, excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const red = (from: string, label: string): Row => ({ id: nextLink++, organization_id: org, from_kind: 'page', from_page_id: from, from_id: from, nid: `nidR${nextLink}x`, to_kind: 'page', to_id: null, label, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
const empty = { type: 'doc', content: [] };
const READER = () => viewer(org);
const KEEPER = () => viewer(org, { id: U.owner, clearanceLevel: { level: 1 }, limitingMarkers: [{ id: MARK.noforn }] });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] });
const rowsFrom = (from: string) => h.world.tables.wiki_page_links.filter((l) => l.from_page_id === from && (l.label !== null || l.to_id !== null) && !String(l.nid).startsWith('nid0') && l.nid !== 'nidBound001');
const state = (from: string) => rowsFrom(from).filter((l) => String(l.nid).startsWith('nidR') || l.nid === 'nidRed00001').map((l) => (l.to_id ? `live:${l.to_id}` : `red:${l.label}`));

beforeEach(() => {
    org = newOrg();
    nextLink = 200;
    const rows = seedWiki(org);
    rows.wiki_pages.push(pageRow(LEVEL0, 'Level zero', 0), pageRow(LEVEL3, 'Level three', 3), pageRow(ALPHA, 'Alpha page', 1), pageRow(NOFORN1, 'Noforn page', 1));
    rows.wiki_page_limiting_markers.push({ page_id: ALPHA, marker_id: MARK.alpha }, { page_id: NOFORN1, marker_id: MARK.noforn });
    // P.source (level 1) holds the red 'Wanted words' (nidRed00001).
    rows.wiki_page_links.push(red(P.open, 'WANTED words'), red(LEVEL0, 'Wanted words'), red(LEVEL3, 'Wanted words'), red(ALPHA, 'wanted words'),
        red(NOFORN1, 'Wanted words'), red(LEVEL0, 'Open idea'));
    h.world = makeWorld(rows);
    h.spine = wikiNoticeSpine(() => h.world);
});

describe('a create from Wanted binds the rows its writer reads whose readers all read the new page', () => {
    it('at level 0: every red row of those words on a page the writer reads binds; a page they cannot read stays red', async () => {
        const made = await createWikiPage({ title: 'Wanted words', content: empty, fromWanted: 'wanted WORDS' }, U.reader, org, READER());
        for (const from of [P.source, P.open, LEVEL0]) expect(state(from).filter((s) => !s.startsWith('red:Open'))).toEqual([`live:${made.id}`]);
        expect(state(LEVEL3)).toEqual(['red:Wanted words']);
        expect(state(ALPHA)).toEqual(['red:wanted words']);
        expect(state(NOFORN1)).toEqual(['red:Wanted words']);
        // Wanted empties for that label for the writer; a reader cleared for the rest still wants it, from those pages only.
        expect((await readWikiWanted(org, READER())).entries.map((e) => e.label)).toEqual(['Open idea']);
        const high = (await readWikiWanted(org, HIGH())).entries.find((e) => e.label.toLowerCase() === 'wanted words');
        expect(high?.pageCount).toBe(3);
        // The bound pages read it live in Linked from.
        expect((await readWikiBacklinks(org, READER(), made.id))?.items.map((i) => i.id).sort()).toEqual([P.open, P.source, LEVEL0].sort());
    });

    it('at level 1: a source page below the new page\'s level stays red (its readers could not all read it)', async () => {
        const made = await createWikiPage({ title: 'Wanted words', classificationLevel: 1, content: empty, fromWanted: 'Wanted words' }, U.reader, org, READER());
        expect(state(P.source)).toEqual([`live:${made.id}`]);
        expect(state(P.open)).toEqual(['red:WANTED words']);
        expect(state(LEVEL0).filter((s) => !s.startsWith('red:Open'))).toEqual(['red:Wanted words']);
    });

    it('with a caveat: only a source page carrying that caveat binds', async () => {
        const made = await createWikiPage({ title: 'Wanted words', classificationLevel: 1, markerIds: [MARK.noforn], content: empty, fromWanted: 'Wanted words' }, U.owner, org, KEEPER());
        expect(state(NOFORN1)).toEqual([`live:${made.id}`]);
        expect(state(P.source)).toEqual(['red:Wanted words']);
    });

    it('fromWanted must be words: anything else is refused before any write', async () => {
        await expect(createWikiPage({ title: 'x', content: empty, fromWanted: 7 as unknown as string }, U.reader, org, READER())).rejects.toThrow('Invalid fromWanted');
        expect(h.world.rpcs).toEqual([]);
    });
});

describe('nothing binds by title at read time', () => {
    it('a page written WITHOUT fromWanted under the red words leaves every red row red, and the source still reads red', async () => {
        await createWikiPage({ title: 'Open idea', content: empty }, U.reader, org, READER());
        expect(state(LEVEL0)).toContain('red:Open idea');
        expect((await readWikiWanted(org, READER())).entries.map((e) => e.label)).toContain('Open idea');
        const source = await getWikiPageDetail(org, READER(), P.source);
        const nodes = JSON.stringify(source?.content);
        expect(nodes).toContain('"label":"Wanted words"');
        expect(h.world.rpcs.filter((r) => r.fn === 'wiki_write_page').map((r) => r.args.p_from_wanted)).toEqual([null]);
    });
});

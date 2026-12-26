import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Wanted reads red words only from pages its reader may read (lib/db/wikiHome.ts readWikiWanted over 034's wiki_wanted,
// modelled in tests/fixtures/wikiWorld.ts): a page above them or under a caveat they lack gives no words, no count and no
// named source; the words of one label across case count once per page; a deleted CLASSIFIED page is never wanted (its
// links are removed, no words), a deleted open page is (its title); the cursor pages the same list; a failure is a throw
// (the client's Unavailable), never an empty list.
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
import { readWikiWanted, decodeWantedCursor } from '../lib/db/wikiHome';
import { deleteWikiPage } from '../lib/db/wiki';

const ID = (n: number) => `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LEVEL0 = ID(1); const LEVEL3 = ID(2); const ALPHA = ID(3); const SECRET_T = ID(4); const OPEN_T = ID(5);
let org: string;
let nextLink = 100;
const pageRow = (id: string, title: string, level: number, updatedAt: string): Row => ({
    id, organization_id: org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: updatedAt, menu_structure_locked: false,
    template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null, checked_by_id: null, reading_minutes: null,
    excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const red = (from: string, label: string): Row => ({ id: nextLink++, organization_id: org, from_kind: 'page', from_page_id: from, from_id: from, nid: `nidW${nextLink}x`, to_kind: 'page', to_id: null, label, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
const live = (from: string, to: string): Row => ({ ...red(from, 'x'), to_id: to, label: null });
const READER = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const labels = (v: { entries: Array<{ label: string; pageCount: number }> }) => v.entries.map((e) => [e.label, e.pageCount]);

beforeEach(() => {
    org = newOrg();
    nextLink = 100;
    const rows = seedWiki(org);
    rows.wiki_pages.push(
        pageRow(LEVEL0, 'Level zero notes', 0, '2026-05-01T00:00:00.000Z'), pageRow(LEVEL3, 'Hidden level three', 3, '2026-05-02T00:00:00.000Z'),
        pageRow(ALPHA, 'Hidden alpha', 0, '2026-05-03T00:00:00.000Z'), pageRow(SECRET_T, 'Classified target', 2, '2026-05-04T00:00:00.000Z'),
        pageRow(OPEN_T, 'Open target', 0, '2026-05-05T00:00:00.000Z'),
    );
    rows.wiki_page_limiting_markers.push({ page_id: ALPHA, marker_id: MARK.alpha });
    // P.source (level 1) already holds the red 'Wanted words'.
    rows.wiki_page_links.push(
        red(LEVEL0, 'wanted WORDS'), red(LEVEL0, 'Open idea'),
        red(LEVEL3, 'Wanted words'), red(LEVEL3, 'Secret plan'),
        red(ALPHA, 'Alpha thing'), red(ALPHA, 'Open idea'),
        live(LEVEL0, SECRET_T), live(LEVEL0, OPEN_T),
    );
    h.world = makeWorld(rows);
    h.spine = wikiNoticeSpine(() => h.world);
});

describe('labels only from pages the reader may read', () => {
    it('a level-1 reader: the words of the pages they read, counted by those pages, named from them', async () => {
        const w = await readWikiWanted(org, READER());
        expect(labels(w)).toEqual([['Wanted words', 2], ['Open idea', 1]]);
        expect(w.entries[0].sources.map((s) => s.id)).toEqual([LEVEL0, P.source]);
        expect(w.entries[1].sources.map((s) => s.id)).toEqual([LEVEL0]);
        expect(JSON.stringify(w)).not.toMatch(/Secret plan|Alpha thing|Hidden/);
        expect(w.next).toBeNull();
    });

    it('a reader cleared for all of it reads every label, each counted by every page', async () => {
        expect(labels(await readWikiWanted(org, HIGH()))).toEqual([['Open idea', 2], ['Wanted words', 3], ['Alpha thing', 1], ['Secret plan', 1]]
            .sort((a, b) => Number(b[1]) - Number(a[1]) || String(a[0]).toLowerCase().localeCompare(String(b[0]).toLowerCase())));
    });

    it('the gate is the function\'s: the reader\'s level as it reads and the caveats they hold go in, nothing else', async () => {
        await readWikiWanted(org, viewer(org, { clearanceLevel: { level: 2 }, limitingMarkers: [{ id: MARK.noforn }] }));
        expect(h.world.rpcs.at(-1)).toEqual({ fn: 'wiki_wanted', args: { p_org: org, p_level: 2, p_held: [MARK.noforn], p_after_count: null, p_after_label: null, p_limit: 20 } });
    });
});

describe('a deleted page and Wanted', () => {
    it('a deleted classified page is never wanted; a deleted open page is, under its title, from the pages that read it', async () => {
        await deleteWikiPage(SECRET_T, org, HIGH());
        await deleteWikiPage(OPEN_T, org, HIGH());
        for (const who of [READER(), HIGH()]) {
            const w = await readWikiWanted(org, who);
            expect(w.entries.map((e) => e.label)).not.toContain('Classified target');
            expect(w.entries.map((e) => e.label)).toContain('Open target');
        }
        expect(h.world.tables.wiki_page_links.find((l) => l.from_page_id === LEVEL0 && l.removed === true)).toMatchObject({ to_id: null, label: null });
    });
});

describe('the cursor pages the same list', () => {
    it('one entry a page walks the whole list in order, and a cursor not ours is refused', async () => {
        const all = labels(await readWikiWanted(org, HIGH()));
        const walked: Array<Array<string | number>> = [];
        let after: ReturnType<typeof decodeWantedCursor> = null;
        for (let i = 0; i < 10; i += 1) {
            const page = await readWikiWanted(org, HIGH(), after as null, 1);
            walked.push(...labels(page));
            if (!page.next) break;
            after = decodeWantedCursor(page.next);
        }
        expect(walked).toEqual(all);
        expect(decodeWantedCursor('not a cursor!')).toBe('bad');
        expect(decodeWantedCursor(Buffer.from(JSON.stringify([0, 'x'])).toString('base64url'))).toBe('bad');
    });
});

describe('a failure is Unavailable, never an empty list', () => {
    it('the function failing throws', async () => {
        h.world.failOn = (t) => (t === 'rpc:wiki_wanted' ? { code: 'XX000', message: 'boom' } : null);
        await expect(readWikiWanted(org, READER())).rejects.toThrow();
    });
    it('the named pages failing to read throws', async () => {
        h.world.failOn = (t, verb) => (t === 'wiki_pages' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        await expect(readWikiWanted(org, READER())).rejects.toThrow();
    });
});

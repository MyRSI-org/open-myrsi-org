import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Linked from (lib/db/wikiHome.ts readWikiBacklinks; `wiki_backlinks`, and its first page on `wiki_page`): the page's own
// read gate FIRST (ONE answer for missing, another org's and unreadable, and nothing behind it read); then the pages the
// reader may read that hold a live link here, the gate in the query, the most recently updated first; and the withheld row:
// how many pages they may not read link here, a count in place, the same on every page of the list. A page linking itself,
// a red or removed row, and a second link from the same page add nothing.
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
import { newOrg, seedWiki, viewer, P, U, MARK, OTHER } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { readWikiBacklinks } from '../lib/db/wikiHome';
import { getWikiPageDetail } from '../lib/db/wiki';
import { decodeKeyset } from '../lib/intelReads';

const ID = (n: number) => `5e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = ID(1); const B = ID(2); const C3 = ID(3); const CAV = ID(4); const RED = ID(5); const FOREIGN_SRC = ID(6);
let org: string;
let nextLink = 300;
const pageRow = (id: string, title: string, level: number, updatedAt: string, orgId?: string): Row => ({
    id, organization_id: orgId ?? org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: updatedAt, menu_structure_locked: false,
    template: 'reference', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null, checked_by_id: null, reading_minutes: null,
    excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const link = (from: string, to: string | null, extra: Row = {}, orgId?: string): Row => ({
    id: nextLink++, organization_id: orgId ?? org, from_kind: 'page', from_page_id: from, from_id: from, nid: `nidB${nextLink}x`, to_kind: 'page', to_id: to, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z', ...extra,
});
const READER = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });

beforeEach(() => {
    org = newOrg();
    nextLink = 300;
    const rows = seedWiki(org);
    rows.wiki_pages.push(
        pageRow(A, 'Alpha source', 0, '2026-06-01T00:00:00.000Z'), pageRow(B, 'Bravo source', 1, '2026-06-03T00:00:00.000Z'),
        pageRow(C3, 'Charlie hidden', 3, '2026-06-05T00:00:00.000Z'), pageRow(CAV, 'Delta compartment', 0, '2026-06-04T00:00:00.000Z'),
        pageRow(RED, 'Echo red only', 0, '2026-06-02T00:00:00.000Z'), pageRow(FOREIGN_SRC, 'Their page', 0, '2026-06-06T00:00:00.000Z', OTHER),
    );
    rows.wiki_page_limiting_markers.push({ page_id: CAV, marker_id: MARK.alpha });
    rows.wiki_page_links.push(
        link(A, P.open), link(A, P.open), link(B, P.open), link(C3, P.open), link(CAV, P.open),
        link(P.open, P.open), link(RED, null, { label: 'Open page' }), link(RED, null, { removed: true }),
        link(FOREIGN_SRC, P.open, {}, OTHER),
    );
    h.world = makeWorld(rows);
    h.spine = wikiNoticeSpine(() => h.world);
});

describe('the page\'s gate first: one answer, nothing behind it read', () => {
    it.each([['above the reader', P.l3], ['under a caveat they lack', P.alpha], ['another org\'s', P.foreign], ['missing', P.missing], ['not an id', 'x']])('a page %s is null', async (_why, id) => {
        expect(await readWikiBacklinks(org, READER(), id)).toBeNull();
        expect(h.world.requests.filter((r) => r.table !== 'wiki_pages')).toEqual([]);
        expect(h.world.requests.filter((r) => r.select.includes('inbound'))).toEqual([]);
    });
});

describe('the readable sources named, the rest a count in place', () => {
    it('a level-1 reader: the two they read, newest first; two withheld; self, red, removed and another org\'s add nothing', async () => {
        const v = await readWikiBacklinks(org, READER(), P.open);
        expect(v).toEqual({
            items: [
                { kind: 'page', id: B, title: 'Bravo source', template: 'reference', updatedAt: '2026-06-03T00:00:00.000Z' },
                { kind: 'page', id: A, title: 'Alpha source', template: 'reference', updatedAt: '2026-06-01T00:00:00.000Z' },
            ],
            withheld: 2,
            next: null,
        });
        expect(JSON.stringify(v)).not.toMatch(/Charlie|Delta|Echo|Their page/);
    });

    it('a reader cleared for all of it: four named, none withheld', async () => {
        const v = await readWikiBacklinks(org, HIGH(), P.open);
        expect(v?.items.map((i) => i.id)).toEqual([C3, CAV, B, A]);
        expect(v?.withheld).toBe(0);
    });

    it('the page\'s own read carries the first page of it', async () => {
        const detail = await getWikiPageDetail(org, READER(), P.open);
        expect(detail?.linkedFrom).toEqual(await readWikiBacklinks(org, READER(), P.open));
    });
});

describe('paging keeps the same count and walks the readable list', () => {
    it('one a page: every readable source once, in order, the withheld count on every page', async () => {
        const seen: string[] = [];
        const counts: number[] = [];
        let after: ReturnType<typeof decodeKeyset> = null;
        for (let i = 0; i < 10; i += 1) {
            const v = await readWikiBacklinks(org, HIGH(), P.open, after === 'bad' ? null : after, 1);
            seen.push(...(v?.items ?? []).map((x) => x.id));
            counts.push(v?.withheld ?? -1);
            if (!v?.next) break;
            after = decodeKeyset(v.next);
        }
        expect(seen).toEqual([C3, CAV, B, A]);
        expect(new Set(counts)).toEqual(new Set([0]));
        const low: string[] = [];
        let afterLow: ReturnType<typeof decodeKeyset> = null;
        for (let i = 0; i < 10; i += 1) {
            const v = await readWikiBacklinks(org, READER(), P.open, afterLow === 'bad' ? null : afterLow, 1);
            low.push(...(v?.items ?? []).map((x) => x.id));
            expect(v?.withheld).toBe(2);
            if (!v?.next) break;
            afterLow = decodeKeyset(v.next);
        }
        expect(low).toEqual([B, A]);
    });
});

describe('a failure is a throw, never an empty list', () => {
    it('the links failing to read throws', async () => {
        let n = 0;
        h.world.failOn = (t, verb) => (t === 'wiki_pages' && verb === 'select' && (n += 1) > 1 ? { code: 'XX000', message: 'boom' } : null);
        await expect(readWikiBacklinks(org, READER(), P.open)).rejects.toThrow();
    });
});

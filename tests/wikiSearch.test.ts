import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Search by section (lib/db/wikiSearch.ts searchWikiPages over 034's wiki_search, modelled in
// tests/fixtures/wikiSearchModel.ts): a word in a section answers its page, the section's heading id and heading and the
// page's classification words; the gate is in the SQL (the reader's level as it reads and the caveats they hold go to the
// function, and a page they may not read takes no place, so `truncated` is the same with or without it); no count of what
// they may not read; the query is trimmed and cut to 200 characters, an empty one asks nothing; a failure is a throw (the
// client's Unavailable), never an empty result; a link's words are never searched (a red link's label, a live link).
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
import { newOrg, seedWiki, viewer, U, MARK } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { searchWikiPages, wikiSearchQuery, WIKI_SEARCH_Q_MAX } from '../lib/db/wikiSearch';
import { createWikiPage } from '../lib/db/wiki';

const ID = (n: number) => `5e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let org: string;
const pageRow = (id: string, title: string, level: number, updatedAt = '2026-04-01T00:00:00.000Z'): Row => ({
    id, organization_id: org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: updatedAt,
    menu_structure_locked: false, template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null,
    checked_by_id: null, reading_minutes: null, excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const section = (page: string, ord: number, headingId: string | null, heading: string | null, body: string): Row => ({
    organization_id: org, page_id: page, ord, heading_id: headingId, heading, body_text: body, search_tsv: null,
});
const READER = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] });
const p = (lines: string[]) => ({ type: 'doc', content: lines.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });

beforeEach(() => {
    org = newOrg();
    const rows = seedWiki(org);
    rows.wiki_page_sections = [];
    h.world = makeWorld(rows);
    h.spine = wikiNoticeSpine(() => h.world);
});

const searched = () => h.world.rpcs.filter((r) => r.fn === 'wiki_search');

describe('a hit names its section and the page\'s classification words', () => {
    it('a word in a section saved through the save path answers the page, the heading id and heading, the level and caveat codes', async () => {
        const body = {
            type: 'doc', content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Before any heading.' }] },
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Refuelling' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Quantum fuel is bought at the station.' }] },
            ],
        };
        const made = await createWikiPage({ title: 'Logistics', classificationLevel: 2, markerIds: [MARK.noforn], content: body }, U.high, org, HIGH());
        const stored = h.world.tables.wiki_page_sections.find((s) => s.page_id === made.id && s.ord === 1)!;
        expect(stored.heading).toBe('Refuelling');
        const got = await searchWikiPages(org, HIGH(), 'quantum');
        expect(got.pages).toEqual([{
            id: made.id, title: 'Logistics', template: 'plain', level: 2, caveatCodes: ['NOFORN'],
            headingId: stored.heading_id, heading: 'Refuelling', snippet: expect.stringContaining('Quantum'),
        }]);
        expect(typeof stored.heading_id === 'string' && /^[A-Za-z]/.test(stored.heading_id as string)).toBe(true);
        // The words before the first heading: no heading id.
        expect((await searchWikiPages(org, HIGH(), 'before heading')).pages).toEqual([expect.objectContaining({ id: made.id, headingId: null, heading: null })]);
    });

    it('a link\'s words are never searched: a red link\'s label and a live link find nothing; the page\'s own words do', async () => {
        const target = (await createWikiPage({ title: 'Unicornia', content: p(['Target words.']) }, U.high, org, HIGH())).id;
        const body = { type: 'doc', content: [{ type: 'paragraph', content: [
            { type: 'text', text: 'Ordinary sentence. ' },
            { type: 'wikilink', attrs: { kind: 'page', label: 'Zebracorn' } },
            { type: 'wikilink', attrs: { kind: 'page', id: target, label: 'Unicornia' } },
        ] }] };
        const made = await createWikiPage({ title: 'Linker', content: body }, U.high, org, HIGH());
        expect((await searchWikiPages(org, HIGH(), 'zebracorn')).pages).toEqual([]);
        expect((await searchWikiPages(org, HIGH(), 'unicornia')).pages.map((x) => x.id)).toEqual([target]);
        expect((await searchWikiPages(org, HIGH(), 'ordinary')).pages.map((x) => x.id)).toEqual([made.id]);
    });
});

describe('the gate is in the SQL', () => {
    const seed = (hidden: number, readable: number) => {
        for (let i = 0; i < hidden; i += 1) {
            const id = ID(100 + i);
            h.world.tables.wiki_pages.push(pageRow(id, `Hidden ${i}`, i % 2 === 0 ? 3 : 0, `2026-09-0${(i % 9) + 1}T00:00:00.000Z`));
            if (i % 2 === 1) h.world.tables.wiki_page_limiting_markers.push({ page_id: id, marker_id: MARK.alpha });
            // Ranked above every readable page: the word three times.
            h.world.tables.wiki_page_sections.push(section(id, 0, null, null, 'beacon beacon beacon in the dark'));
        }
        for (let i = 0; i < readable; i += 1) {
            const id = ID(200 + i);
            h.world.tables.wiki_pages.push(pageRow(id, `Open ${i}`, i % 2, `2026-05-0${i + 1}T00:00:00.000Z`));
            h.world.tables.wiki_page_sections.push(section(id, 1, `h${i + 1}`, 'Signals', 'a beacon here'));
        }
    };
    const answer = async (limit: number) => {
        const got = await searchWikiPages(org, READER(), 'beacon', { limit });
        return { ids: got.pages.map((x) => x.id), truncated: got.truncated, keys: Object.keys(got).sort() };
    };

    it('the reader\'s level as it reads and the caveats they hold go to the function, whatever else the viewer carries', async () => {
        await searchWikiPages(org, viewer(org, { clearanceLevel: { level: 2 }, limitingMarkers: [{ id: MARK.noforn }, { id: MARK.noforn }] }), 'beacon');
        expect(searched().map((r) => [r.args.p_org, r.args.p_level, r.args.p_held])).toEqual([[org, 2, [MARK.noforn]]]);
        await searchWikiPages(org, viewer(org, { clearanceLevel: null }), 'beacon');
        expect(searched()[1].args.p_level).toBe(0);
    });

    it('pages the reader may not read take no place: the same pages and the same `truncated` with none, five or nine of them', async () => {
        const outs = [];
        for (const hidden of [0, 5, 9]) {
            org = newOrg();
            const rows = seedWiki(org);
            rows.wiki_page_sections = [];
            h.world = makeWorld(rows);
            seed(hidden, 3);
            outs.push({ two: await answer(2), three: await answer(3) });
        }
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[2]).toEqual(outs[0]);
        // Three readable pages match: two shown and cut; three shown and not.
        expect(outs[0].two.ids).toHaveLength(2);
        expect(outs[0].two.truncated).toBe(true);
        expect(outs[0].three.truncated).toBe(false);
        // No count of what the reader may not read rides beside them.
        expect(outs[0].two.keys).toEqual(['cap', 'pages', 'queryUsed', 'truncated']);
    });

    it('a reader cleared for them finds them first (they are there to find)', async () => {
        seed(4, 1);
        const got = await searchWikiPages(org, HIGH(), 'beacon', { limit: 10 });
        expect(got.pages.slice(0, 4).every((x) => x.title.startsWith('Hidden'))).toBe(true);
        expect(got.pages).toHaveLength(5);
    });
});

describe('the query and the cut', () => {
    it('is trimmed and cut to 200 characters (as Postgres counts them) before anything is asked', async () => {
        const long = `  ${'\u{1F680}'.repeat(3)}${'a'.repeat(300)}  `;
        await searchWikiPages(org, READER(), long);
        const sent = String(searched()[0].args.p_q);
        expect(Array.from(sent)).toHaveLength(WIKI_SEARCH_Q_MAX);
        expect(sent.startsWith('\u{1F680}')).toBe(true);
        expect(wikiSearchQuery('  two words  ')).toBe('two words');
    });

    it('an empty query asks nothing and says so (no words used)', async () => {
        for (const q of ['', '   ', undefined, 42, ['beacon']]) {
            expect(await searchWikiPages(org, READER(), q)).toEqual({ pages: [], truncated: false, cap: 25, queryUsed: '' });
        }
        expect(searched()).toEqual([]);
    });

    it('25 by default, clamped 1 to 50', async () => {
        for (const limit of [undefined, 0, -3, 7, 50, 51, 1e9, 'x']) await searchWikiPages(org, READER(), 'word', { limit });
        expect(searched().map((r) => r.args.p_limit)).toEqual([25, 25, 1, 7, 50, 50, 50, 25]);
    });
});

describe('a failure is Unavailable, never an empty result', () => {
    it('a failed function throws', async () => {
        h.world.failOn = (t) => (t === 'rpc:wiki_search' ? { code: 'XX000', message: 'boom' } : null);
        await expect(searchWikiPages(org, READER(), 'beacon')).rejects.toThrow();
    });
    it('the organisation and the reader are required', async () => {
        await expect(searchWikiPages('', READER(), 'beacon')).rejects.toThrow(/organizationId is required/);
        await expect(searchWikiPages(org, null, 'beacon')).rejects.toThrow(/reader is required/);
    });
});

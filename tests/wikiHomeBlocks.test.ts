import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The Wiki home's blocks (lib/db/wikiHome.ts readWikiHome). Every block is over the pages its reader may read, the gate in
// the SQL of every list, so no list, order, count or `more` rests on a page they may not read: Start here and Featured from
// the stored home config (a page they may not read leaves nothing, in the config's order), What people use (the most helped,
// at most 5), Needs a person (flagged pages, the top of Wanted, reference pages unchecked for 90 days, each at most 5 with
// `more`), the writers (each member with the count of readable pages they wrote, the most recent writer first, as the reader
// can see it). Each block fails alone, in words, never as an empty one.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The welcome's private media are signed by this read (each key to a fresh url; the storage call is the platform's).
vi.mock('../lib/storage.js', async (orig) => ({
    ...(await orig<typeof import('../lib/storage')>()),
    signOrgMediaUrls: async (_org: string, keys: string[]) => new Map(keys.map((k) => [k, `https://signed.example/${k}?t=1`])),
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { readWikiHome, WIKI_HOME_NEEDS } from '../lib/db/wikiHome';
import type { WikiHomeView } from '../types';

const ID = (n: number) => `5f000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-10-20T12:00:00.000Z';
let org: string;
const pageRow = (id: string, title: string, level: number, extra: Row = {}): Row => ({
    id, organization_id: org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-04-01T00:00:00.000Z',
    menu_structure_locked: false, template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null,
    checked_by_id: null, reading_minutes: null, excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null, ...extra,
});
const READER = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] });
const pages = () => h.world.tables.wiki_pages;
const at = (id: string) => pages().find((p) => p.id === id)!;
const ok = <K extends keyof WikiHomeView>(home: WikiHomeView, k: K) => {
    const b = home[k];
    if (b.state !== 'ok') throw new Error(`${k} unavailable`);
    return b.data as Extract<WikiHomeView[K], { state: 'ok' }>['data'];
};
const config = (value: Record<string, unknown>) => { h.world.tables.settings = [{ organization_id: org, key: 'wikiHomeConfig', value }]; };
/** A hidden page (level 3, or the Alpha caveat) with the given fields. */
const hidden = (n: number, extra: Row = {}) => {
    const id = ID(900 + n);
    pages().push(pageRow(id, `Hidden ${n}`, n % 2 === 0 ? 3 : 0, extra));
    if (n % 2 === 1) h.world.tables.wiki_page_limiting_markers.push({ page_id: id, marker_id: MARK.alpha });
    return id;
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    org = newOrg();
    h.world = makeWorld({ ...seedWiki(org), settings: [] });
    h.spine = wikiNoticeSpine(() => h.world);
});
afterEach(() => { vi.useRealTimers(); });

describe('Start here and Featured: from the stored config, a page the reader may not read leaves nothing', () => {
    it('in the config\'s order, each once, junk and pages they may not read left out; summary before excerpt', async () => {
        Object.assign(at(P.open), { summary: 'The open summary', excerpt: 'Open excerpt' });
        Object.assign(at(P.source), { excerpt: 'Source excerpt' });
        config({ startHerePageId: P.l3, featuredPageIds: [P.l3, P.open, P.alpha, 'not-an-id', P.open.toUpperCase(), P.foreign, P.source] });
        const low = await readWikiHome(org, READER());
        expect(ok(low, 'startHere')).toBeNull();
        // A page with a level (Source page, level 1) or a caveat is named `classified`, so the home draws its title and blurb
        // out of a report's picture; an open page carries no such key.
        expect(ok(low, 'featured')).toEqual([
            { id: P.open, title: 'Open page', template: 'doctrine', blurb: 'The open summary' },
            { id: P.source, title: 'Source page', template: 'plain', blurb: 'Source excerpt', classified: true },
        ]);
        expect('classified' in ok(low, 'featured')[0]).toBe(false);
        const high = await readWikiHome(org, HIGH());
        expect(ok(high, 'startHere')).toEqual(expect.objectContaining({ id: P.l3, classified: true }));
        expect(ok(high, 'featured').map((f) => f.id)).toEqual([P.l3, P.open, P.alpha, P.source]);
        // A caveat alone (Alpha, level 0) is classified too.
        expect(ok(high, 'featured').map((f) => f.classified === true)).toEqual([true, false, true, true]);
    });

    it('Every stored id is gated, then the READABLE list is cut at 50; pages they may not read ahead push none out', async () => {
        const ahead = Array.from({ length: 130 }, (_v, n) => hidden(n));
        const readable = Array.from({ length: 55 }, (_v, n) => {
            const id = ID(2000 + n);
            pages().push(pageRow(id, `Featured ${n}`, n % 2));
            return id;
        });
        // The hidden ones ahead (more than one read chunk), then between the readable ones.
        config({ featuredPageIds: [...ahead.slice(0, 120), readable[0], ...ahead.slice(120), ...readable.slice(1)] });
        expect(ok(await readWikiHome(org, READER()), 'featured').map((f) => f.id)).toEqual(readable.slice(0, 50));
        // A reader who may read them all is cut at 50 in the config's order too.
        expect(ok(await readWikiHome(org, HIGH()), 'featured').map((f) => f.id)).toEqual(ahead.slice(0, 50));
    });

    it('a start-here page they may read; none set; no config at all', async () => {
        config({ startHerePageId: P.open });
        expect(ok(await readWikiHome(org, READER()), 'startHere')).toEqual(expect.objectContaining({ id: P.open, title: 'Open page' }));
        config({});
        expect(ok(await readWikiHome(org, READER()), 'startHere')).toBeNull();
        h.world.tables.settings = [];
        const none = await readWikiHome(org, READER());
        expect(ok(none, 'startHere')).toBeNull();
        expect(ok(none, 'featured')).toEqual([]);
    });
});

describe('What people use: the most helped pages the reader may read, at most 5', () => {
    it('hidden pages helped more take no place; a page nobody marked helped is not listed', async () => {
        for (let n = 0; n < 4; n += 1) hidden(n, { helped_count: 50 + n });
        const counts: Array<[string, number, string]> = [];
        for (let n = 0; n < 7; n += 1) {
            const id = ID(100 + n);
            pages().push(pageRow(id, `Used ${n}`, n % 2, { helped_count: n, updated_at: `2026-0${(n % 3) + 4}-01T00:00:00.000Z` }));
            counts.push([id, n, `Used ${n}`]);
        }
        const used = ok(await readWikiHome(org, READER()), 'used');
        expect(used.map((u) => [u.title, u.helpedCount])).toEqual([['Used 6', 6], ['Used 5', 5], ['Used 4', 4], ['Used 3', 3], ['Used 2', 2]]);
        // A page at 0 is never listed, however few are helped.
        for (const p of pages()) if (String(p.title).startsWith('Used') && p.title !== 'Used 1') p.helped_count = 0;
        expect(ok(await readWikiHome(org, READER()), 'used').map((u) => u.title)).toEqual(['Used 1']);
    });
});

describe('Needs a person: over the pages the reader may read', () => {
    it('flagged pages, most flagged first; `more` from readable pages only', async () => {
        for (let n = 0; n < 6; n += 1) hidden(n, { stale_count: 9 });
        for (let n = 0; n < WIKI_HOME_NEEDS; n += 1) pages().push(pageRow(ID(300 + n), `Flagged ${n}`, 0, { stale_count: n + 1 }));
        const needs = ok(await readWikiHome(org, READER()), 'needs');
        expect(needs.flagged.map((f) => [f.title, f.staleCount])).toEqual([['Flagged 4', 5], ['Flagged 3', 4], ['Flagged 2', 3], ['Flagged 1', 2], ['Flagged 0', 1]]);
        expect(needs.flaggedMore).toBe(false);
        pages().push(pageRow(ID(310), 'One more', 1, { stale_count: 1 }));
        const more = ok(await readWikiHome(org, READER()), 'needs');
        expect(more.flagged).toHaveLength(WIKI_HOME_NEEDS);
        expect(more.flaggedMore).toBe(true);
    });

    it('the top of Wanted, from pages the reader may read', async () => {
        const needs = ok(await readWikiHome(org, READER()), 'needs');
        expect(needs.wanted).toEqual([{ label: 'Wanted words', pageCount: 1, sources: [{ id: P.source, title: 'Source page' }] }]);
        expect(needs.wantedMore).toBe(false);
        const none = ok(await readWikiHome(org, viewer(org, { clearanceLevel: { level: 0 } })), 'needs');
        expect(none.wanted).toEqual([]);
    });

    it('reference pages unchecked for 90 days: never checked and made before, then checked before; not a hidden one', async () => {
        const day = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
        pages().push(
            pageRow(ID(401), 'Old never', 0, { template: 'reference', created_at: day(200) }),
            pageRow(ID(402), 'New never', 0, { template: 'reference', created_at: day(30) }),
            pageRow(ID(403), 'Checked long ago', 1, { template: 'reference', created_at: day(400), checked_at: day(120) }),
            pageRow(ID(404), 'Checked lately', 0, { template: 'reference', created_at: day(400), checked_at: day(10) }),
            pageRow(ID(405), 'Plain and old', 0, { created_at: day(400) }),
        );
        hidden(0, { template: 'reference', created_at: day(300) });
        hidden(1, { template: 'reference', created_at: day(300), checked_at: day(200) });
        const needs = ok(await readWikiHome(org, READER()), 'needs');
        expect(needs.unchecked.map((u) => [u.title, u.checkedAt])).toEqual([['Old never', null], ['Checked long ago', day(120)]]);
        expect(needs.uncheckedMore).toBe(false);
    });
});

describe('The writers: the count of readable pages each wrote, the most recent writer first, as the reader sees it', () => {
    it('a page the reader may not read adds to no count and moves no order', async () => {
        h.world.tables.wiki_page_contributors = [];
        const wrote = (page: string, user: number, last: string) => h.world.tables.wiki_page_contributors.push({ organization_id: org, page_id: page, user_id: user, first_at: last, last_at: last, seeded: false });
        wrote(P.open, U.high, '2026-03-01T00:00:00Z');
        wrote(P.source, U.high, '2026-02-01T00:00:00Z');
        wrote(P.source, U.reader, '2026-05-01T00:00:00Z');
        wrote(P.l3, U.high, '2026-09-01T00:00:00Z');
        wrote(P.alpha, U.owner, '2026-10-01T00:00:00Z');
        const low = ok(await readWikiHome(org, READER()), 'writers');
        expect(low).toEqual({ writers: [{ userId: U.reader, pageCount: 1, lastAt: '2026-05-01T00:00:00Z' }, { userId: U.high, pageCount: 2, lastAt: '2026-03-01T00:00:00Z' }], more: false });
        const high = ok(await readWikiHome(org, HIGH()), 'writers');
        expect(high.writers.map((w) => [w.userId, w.pageCount])).toEqual([[U.owner, 1], [U.high, 3], [U.reader, 1]]);
        // The reader's level and caveats go to the function.
        expect(h.world.rpcs.filter((r) => r.fn === 'wiki_writers').map((r) => [r.args.p_level, r.args.p_held])).toEqual([[1, []], [3, [MARK.alpha, MARK.noforn]]]);
    });

    it('`more` past eight writers', async () => {
        h.world.tables.wiki_page_contributors = Array.from({ length: 9 }, (_v, i) => ({ organization_id: org, page_id: P.open, user_id: 500 + i, first_at: '2026-01-01T00:00:00Z', last_at: `2026-0${(i % 9) + 1}-01T00:00:00Z`, seeded: false }));
        const w = ok(await readWikiHome(org, READER()), 'writers');
        expect(w.writers).toHaveLength(8);
        expect(w.more).toBe(true);
    });
});

describe('each block fails alone, in words, never as an empty one', () => {
    it.each([
        ['the config', (t: string, verb?: string) => t === 'settings' && verb === 'select', ['startHere', 'featured', 'welcome']],
        ['the writers', (t: string) => t === 'rpc:wiki_writers', ['writers']],
        ['Wanted', (t: string) => t === 'rpc:wiki_wanted', ['needs']],
    ] as const)('%s failing: only its blocks are unavailable', async (_what, fails, down) => {
        config({ featuredPageIds: [P.open] });
        h.world.failOn = (t, verb) => (fails(t, verb) ? { code: 'XX000', message: 'boom' } : null);
        const home = await readWikiHome(org, READER());
        for (const k of Object.keys(home) as Array<keyof WikiHomeView>) {
            expect(home[k].state, k).toBe((down as readonly string[]).includes(k) ? 'unavailable' : 'ok');
        }
    });

    it('every page read failing leaves every page block unavailable; the writers still answer', async () => {
        h.world.failOn = (t, verb) => (t === 'wiki_pages' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        config({ startHerePageId: P.open, featuredPageIds: [P.open] });
        const home = await readWikiHome(org, READER());
        expect([home.startHere.state, home.featured.state, home.used.state, home.needs.state, home.writers.state])
            .toEqual(['unavailable', 'unavailable', 'unavailable', 'unavailable', 'ok']);
    });

    it('the organisation and the reader are required', async () => {
        await expect(readWikiHome('', READER())).rejects.toThrow(/organizationId is required/);
        await expect(readWikiHome(org, null)).rejects.toThrow(/reader is required/);
    });
});

// The welcome words ride this read, their private media signed for it (never on `main`).
describe('the welcome block', () => {
    const image = (src: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Welcome aboard' }] }, { type: 'image', attrs: { src } }] });

    it('the stored words, an own-org private image signed for this read, an external one as stored', async () => {
        const own = `org/${org}/wiki/w.webp`;
        const external = 'https://cdn.example.com/a.png';
        config({ welcomeContent: { type: 'doc', content: [...image(own).content, { type: 'image', attrs: { src: external } }] } });
        const doc = ok(await readWikiHome(org, READER()), 'welcome') as { content: Array<{ type: string; attrs?: { src?: string } }> };
        const srcs = doc.content.filter((n) => n.type === 'image').map((n) => n.attrs?.src);
        expect(srcs).toEqual([`https://signed.example/${own}?t=1`, external]);
        expect(JSON.stringify(doc)).toContain('Welcome aboard');
    });

    it('none written is null, never a failure; the config unreadable is Unavailable, never an empty welcome', async () => {
        config({ featuredPageIds: [] });
        expect(ok(await readWikiHome(org, READER()), 'welcome')).toBeNull();
        h.world.tables.settings = [];
        expect(ok(await readWikiHome(org, READER()), 'welcome')).toBeNull();
        h.world.failOn = (t, verb) => (t === 'settings' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        expect((await readWikiHome(org, READER())).welcome).toEqual({ state: 'unavailable' });
    });
});

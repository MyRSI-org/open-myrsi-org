import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The two taps (lib/db/wikiMarks.ts). A mark runs the page's read gate first (missing, another org's and unreadable
// answer ONE way, and nothing is written); it is one per member, page and kind; it answers the page's two counts and the
// viewer's own marks, never who; it sends nothing over realtime. A reason and a note belong to an out-of-date mark only,
// in the shapes the wiki keeps. Mark as checked clears the readers' flags and stamps the page. The editors' reasons ride
// the page's own read, never who gave them.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
    broadcasts: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (_org: unknown, event: string, payload: unknown) => { h.broadcasts.push([event, payload]); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, _id: number, perm: string) => perm === 'wiki:edit_page',
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, seedClearances, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { markWikiPage, unmarkWikiPage, markWikiPageChecked, WIKI_MARK_BAD_WORDS, WIKI_STALE_NOTE_MAX } from '../lib/db/wikiMarks';
import { getWikiPageDetail, WIKI_WRITE_GONE_WORDS } from '../lib/db/wiki';
import { WIKI_GONE_WORDS } from '../lib/db/wikiGate';
import { SecurityDenial } from '../lib/errors';

let org: string;
const page = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const marksOn = (id: string) => (h.world.tables.wiki_page_marks ?? []).filter((m) => m.page_id === id);
const marksWritten = () => h.world.requests.filter((r) => r.table === 'wiki_page_marks' && r.calls.some((c) => c[0] === 'upsert' || c[0] === 'insert' || c[0] === 'delete' || c[0] === 'update'));
const OWNER = () => viewer(org, { id: U.owner, clearanceLevel: { level: 2 } });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedClearances(seedWiki(org), org, { [U.reader]: 1, [U.owner]: 2, [U.high]: 3 }, { [U.high]: [MARK.alpha] }));
    h.spine = wikiNoticeSpine(() => h.world);
    h.broadcasts = [];
});

describe('the page\'s read gate comes first: one answer, nothing written', () => {
    it.each([
        ['above the reader\'s level', P.l3], ['under a caveat they lack', P.alpha], ['another org\'s', P.foreign], ['missing', P.missing], ['not an id', 'not-a-page'],
    ])('a page %s: the same words for a mark, a withdrawal and a check', async (_why, id) => {
        for (const kind of ['helped', 'stale']) {
            await expect(markWikiPage(org, viewer(org), U.reader, { pageId: id, kind })).rejects.toThrow(WIKI_GONE_WORDS);
            await expect(unmarkWikiPage(org, viewer(org), U.reader, { pageId: id, kind })).rejects.toThrow(WIKI_GONE_WORDS);
        }
        await expect(markWikiPage(org, viewer(org), U.reader, { pageId: id, kind: 'helped' })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(markWikiPageChecked(org, viewer(org), U.reader, { pageId: id })).rejects.toThrow(WIKI_WRITE_GONE_WORDS);
        expect(marksWritten()).toEqual([]);
        expect(h.world.requests.filter((r) => r.table === 'wiki_pages' && r.calls.some((c) => c[0] === 'update'))).toEqual([]);
        expect(h.spine.calls).toEqual([]);
    });
});

describe('one mark per member, page and kind; counts only', () => {
    it('a second tap keeps one; another member adds one; the kinds are apart; a withdrawal takes one', async () => {
        expect(await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' })).toEqual({ helpedCount: 1, staleCount: 0, myMarks: { helped: true, stale: false } });
        expect(await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' })).toEqual({ helpedCount: 1, staleCount: 0, myMarks: { helped: true, stale: false } });
        expect(marksOn(P.open)).toHaveLength(1);
        expect(await markWikiPage(org, OWNER(), U.owner, { pageId: P.open, kind: 'helped' })).toEqual({ helpedCount: 2, staleCount: 0, myMarks: { helped: true, stale: false } });
        expect(await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale' })).toEqual({ helpedCount: 2, staleCount: 1, myMarks: { helped: true, stale: true } });
        expect(await unmarkWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' })).toEqual({ helpedCount: 1, staleCount: 1, myMarks: { helped: false, stale: true } });
        // Withdrawing a mark never made changes nothing.
        expect(await unmarkWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' })).toEqual({ helpedCount: 1, staleCount: 1, myMarks: { helped: false, stale: true } });
        expect(marksOn(P.open).map((m) => [m.user_id, m.kind]).sort()).toEqual([[U.owner, 'helped'], [U.reader, 'stale']].sort());
    });

    it('a mark is the acting member\'s own: the row carries the member the dispatcher forced, nobody else', async () => {
        await markWikiPage(org, OWNER(), U.owner, { pageId: P.open, kind: 'helped' });
        expect(marksOn(P.open)).toEqual([expect.objectContaining({ organization_id: org, page_id: P.open, user_id: U.owner, kind: 'helped' })]);
        await expect(markWikiPage(org, OWNER(), undefined, { pageId: P.open, kind: 'helped' })).rejects.toThrow(/needs its member/);
    });

    it('a mark sends nothing over realtime; Mark as checked sends `home`, id-less (the home, and the flagged dot of the tree)', async () => {
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' });
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale' });
        await unmarkWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' });
        expect(h.broadcasts).toEqual([]);
        await markWikiPageChecked(org, HIGH(), U.high, { pageId: P.open });
        expect(h.broadcasts).toEqual([['wiki_update', { part: 'home' }]]);
    });
});

describe('a reason and a note belong to an out-of-date mark, in the wiki\'s shapes', () => {
    it('an unknown kind or reason is refused in words before anything is read', async () => {
        await expect(markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'loved' })).rejects.toThrow(WIKI_MARK_BAD_WORDS);
        await expect(markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', reason: 'boring' })).rejects.toThrow(WIKI_MARK_BAD_WORDS);
        await expect(markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', note: { x: 1 } })).rejects.toThrow(WIKI_MARK_BAD_WORDS);
        expect(h.world.requests).toEqual([]);
    });

    it('the note is plain words cut to its cap; a helped mark keeps no reason or note', async () => {
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', reason: 'game_changed', note: `<b>Patch</b> ${'x'.repeat(400)}` });
        const stale = marksOn(P.open).find((m) => m.kind === 'stale')!;
        expect(stale.reason).toBe('game_changed');
        expect(String(stale.note)).toMatch(/^Patch x+$/);
        expect(String(stale.note)).toHaveLength(WIKI_STALE_NOTE_MAX);
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped', reason: 'specific', note: 'ignored' });
        expect(marksOn(P.open).find((m) => m.kind === 'helped')).toMatchObject({ reason: null, note: null });
    });
});

describe('Mark as checked and the editors\' reasons', () => {
    it('every reader\'s out-of-date flag clears, the helped marks stay, the page is stamped and its claim cleared', async () => {
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', reason: 'specific', note: 'Wrong quantum fuel figure' });
        await markWikiPage(org, OWNER(), U.owner, { pageId: P.open, kind: 'stale' });
        await markWikiPage(org, OWNER(), U.owner, { pageId: P.open, kind: 'helped' });
        expect(page(P.open).stale_told_at).not.toBeNull();
        const out = await markWikiPageChecked(org, HIGH(), U.high, { pageId: P.open });
        expect(out).toMatchObject({ helpedCount: 1, staleCount: 0, checkedById: U.high });
        expect(marksOn(P.open).map((m) => m.kind)).toEqual(['helped']);
        expect(page(P.open)).toMatchObject({ checked_by_id: U.high, stale_told_at: null, stale_count: 0 });
        expect(page(P.open).checked_at).toBe(out.checkedAt);
    });

    it('an editor reads the reasons and notes, newest first, never who; a reader without wiki:edit_page reads none', async () => {
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', reason: 'not_how_we_do_it', note: 'We stack left now' });
        const editor = await getWikiPageDetail(org, HIGH(), P.open);
        expect(editor?.staleReasons).toEqual([{ reason: 'not_how_we_do_it', note: 'We stack left now' }]);
        expect(JSON.stringify(editor?.staleReasons)).not.toMatch(new RegExp(`\\b${U.reader}\\b`));
        const reader = await getWikiPageDetail(org, viewer(org, { permissions: ['wiki:view'] }), P.open);
        expect(reader).not.toBeNull();
        expect(reader?.staleReasons).toBeUndefined();
        expect(reader?.staleCount).toBe(1);
    });
});

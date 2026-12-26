import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The out-of-date notice's words are generic ("Bodies and pushes are GENERIC with a deep link"): no title of the page,
// no name of a member, no reason or note a reader gave, in the row or the push; the push says exactly what the row says
// (no push.content); the link is the page's address by id, a link the bell can open.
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
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, _id: number, perm: string) => perm === 'wiki:edit_page',
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, seedClearances, viewer, P, U } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { markWikiPage, WIKI_STALE_WORDS } from '../lib/db/wikiMarks';
import { isNotificationLink } from '../lib/notificationSpine';

const TITLE = 'Zebra Protocol Seventeen';
const NOTE = 'Quartz relay frequency moved';
let org: string;

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedClearances(seedWiki(org), org, { [U.reader]: 1, [U.owner]: 2, [U.high]: 3 }));
    h.spine = wikiNoticeSpine(() => h.world);
    Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.open)!, { title: TITLE, created_by_id: U.high, updated_by_id: U.owner });
});

describe('the out-of-date notice says nothing but that a page you look after was flagged', () => {
    it('no title, no name, no reason or note; the push is the row; the link is the page by id', async () => {
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale', reason: 'specific', note: NOTE });
        const sent = h.spine.calls.filter((c) => c.fn === 'notify').map((c) => c.args);
        expect(sent).toHaveLength(1);
        const n = sent[0];
        expect(n.title).toBe(WIKI_STALE_WORDS.title);
        expect(n.body).toBe(WIKI_STALE_WORDS.body);
        const names = h.world.tables.users.flatMap((u) => [u.name, u.display_name]).filter((x): x is string => typeof x === 'string' && x !== '');
        const words = JSON.stringify({ title: n.title, body: n.body, link: n.link, metadata: n.metadata ?? null, push: n.push ?? null, perRecipient: typeof n.perRecipient });
        for (const banned of [TITLE, 'Zebra', NOTE, 'specific', ...names]) expect(words, banned).not.toContain(banned);
        expect(n.push === undefined || n.push === false || (typeof n.push === 'object' && !('content' in (n.push as object)))).toBe(true);
        expect(n.perRecipient).toBeUndefined();
        expect(n.link).toBe(`?view=wiki&page=${P.open}`);
        expect(isNotificationLink(n.link)).toBe(true);
    });

    it('the words are fixed: no sentence is built from the page or a person', () => {
        expect(WIKI_STALE_WORDS).toEqual({ title: 'A wiki page was flagged', body: 'A wiki page you look after was flagged out of date.' });
        expect(`${WIKI_STALE_WORDS.title} ${WIKI_STALE_WORDS.body}`).not.toMatch(/—/);
    });
});

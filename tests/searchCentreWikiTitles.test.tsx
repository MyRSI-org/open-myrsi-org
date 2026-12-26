import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { answer, callFor, group, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Ported to the Search page from the Search Centre's wiki titles test. The Centre matched titles in the tree the browser
// held. That screen has landed: the wiki is searched on the server through `wiki_search` (034, titles, sections and
// summaries, the read rule in SQL), and the page draws exactly what it answered, in the order it answered, with the
// section that matched. Nothing comes from the tree, which the Wiki's own context still passes through unchanged.
// =============================================================================

const h = vi.hoisted(() => ({ calls: [] as RpcCall[], pages: [] as unknown[], refreshWiki: async () => undefined, rpc: async () => ({}) }));

vi.mock('../services/apiService', async () => {
    const { makeRpc } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: makeRpc(h.calls) } };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ wikiPages: h.pages, wikiPagesMeta: null, refreshWiki: h.refreshWiki, rpcAction: h.rpc }) }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => vi.fn() }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5 }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { WikiProvider, useWiki } = await import('../contexts/WikiContext');
type WikiPage = import('../types').WikiPage;

const page = (id: string, title: string, updatedAt: string, extra: Partial<WikiPage> = {}): WikiPage => ({
    id, parentPageId: null, title, classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt, ...extra,
});
const TREE = [
    page(uuid(1), 'Rescue call procedure', '2026-10-01T00:00:00Z'),
    page(uuid(2), 'Medical loadouts', '2026-10-05T00:00:00Z', { excerpt: 'Rescue kit for every hull' }),
    page(uuid(3), 'Rescue beacons', '2026-10-09T00:00:00Z'),
];

beforeEach(() => {
    vi.useFakeTimers();
    h.calls.length = 0;
    h.pages = TREE;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the wiki group is wiki_search\'s answer, never the tree\'s titles', () => {
    it('the rows the server answered, in its order, with the section that matched; a title the tree holds and the server did not answer is not drawn', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('rescue');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'wiki'), answer(group('wiki', 'server', [
            hit('wiki', uuid(1), 'Rescue call procedure', { sub: 'Who answers', snippet: 'the \uE000rescue\uE001 lead calls it', link: `?view=wiki&page=${uuid(1)}&section=h2` }),
            hit('wiki', uuid(2), 'Medical loadouts', { snippet: '\uE000Rescue\uE001 kit for every hull' }),
        ])));
        const rows = [...document.querySelectorAll('[data-search-row="wiki"]')].map((r) => r.textContent ?? '');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain('Rescue call procedure');
        expect(rows[0]).toContain('§ Who answers');
        expect(rows[0]).toContain('Page §');
        expect(rows[1]).toContain('Medical loadouts');
        expect(screen.queryByText('Rescue beacons')).toBeNull();
        expect([...document.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['rescue', 'Rescue']);
    });

    it('WikiContext still passes the tree through unchanged: what the Wiki shows is its own list', () => {
        let seen: WikiPage[] | null = null;
        function Probe() { seen = useWiki().pages; return <span>probe</span>; }
        render(<WikiProvider><Probe /></WikiProvider>);
        expect(screen.getByText('probe')).toBeInTheDocument();
        expect(seen).toBe(TREE);
    });
});

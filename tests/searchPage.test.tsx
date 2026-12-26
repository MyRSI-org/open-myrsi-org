import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import { expectPageScrolls } from './helpers/pageScroll';
import { answer, callFor, fail, group, groupLine, hit, key, land, pageEl, typeTerm, announced, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// The Search page. The real page, hook, groups, rows and kit parts run; the contexts are stubbed and `apiService.rpc`
// answers when each test says so.
// =============================================================================

const h = vi.hoisted(() => ({
    calls: [] as RpcCall[],
    open: vi.fn(),
    perms: new Set<string>(['user:view:roster']),
    members: new Map<number, unknown>(),
}));

vi.mock('../services/apiService', async () => {
    const { makeRpc: mk } = await import('./fixtures/searchPageWorld');
    // These tests answer band c (the ledger) themselves.
    return { default: { rpc: mk(h.calls, { bandC: 'record' }) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.open }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return { useAuth: () => ({ currentUser: { id: 99 }, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: h.members }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn(), viewMemberProfile: vi.fn() }) }));

const { SearchProvider, useSearch } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { SEARCH_ROWS } = await import('../components/views/search/rows');
const { SEARCHED_KINDS } = await import('../lib/search/kinds');
type SearchRows = import('../components/views/search/rows').SearchRows;
type Registry = import('../lib/db/search/registry').SearchAdapterRegistry;

const ANN = hit('member', '1', 'Pilot Ann', { mono: 'ann_rsi' });
const BEA = hit('member', '2', 'Pilot Bea');
const REQ = hit('request', uuid(1), 'Recovery', { status: 'Success', sub: 'Aaron Halo' });
const PAGE = hit('wiki', uuid(2), 'Salvage doctrine');

const mount = () => render(<SearchProvider><SearchPage /></SearchProvider>);

beforeEach(() => {
    vi.useFakeTimers();
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.open.mockReset();
    h.perms = new Set(['user:view:roster']);
    h.members = new Map([[1, { id: 1, name: 'Pilot Ann' }], [2, { id: 2, name: 'Pilot Bea' }]]);
    document.documentElement.removeAttribute('data-motion');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.documentElement.removeAttribute('data-motion');
});

describe('the page', () => {
    it('scrolls the width of the page: the results panel is inside the scroll, never a scroll box of its own', () => {
        const { container } = mount();
        const region = screen.getByRole('region', { name: 'Search results' });
        const panel = region.querySelector('[data-search-panel]') as HTMLElement;
        expect(expectPageScrolls(container, panel)).toBe(region);
        expect(panel.className).not.toMatch(/overflow-(y-)?(auto|scroll|hidden)/);
        expect(within(panel).getByTestId('search-idle')).toBeInTheDocument();
        // The panel sits on the one module cap, on the house gutter under the header's title.
        expect(panel.parentElement).toHaveAttribute('data-page-body', 'default');
        expect(panel.parentElement).toHaveClass('max-w-[1480px]', 'px-4', 'md:px-8');
    });
});

/** A first search answered in full, so the page knows which groups this viewer reads. */
async function answered(term = 'kestrel') {
    await typeTerm(term);
    await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN, BEA])));
    await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ]), group('wiki', 'server', [PAGE])));
    // Band c (the ledger) answers no kind for this viewer.
    await land(callFor(h.calls, 'ledger'), answer());
}

describe('what the page asks', () => {
    it('nothing on open, nothing under two characters, nothing until 600 ms after the last key; then one call a band', async () => {
        mount();
        await act(async () => { vi.advanceTimersByTime(5000); });
        expect(h.calls).toHaveLength(0);
        await typeTerm('k', 2000);
        expect(h.calls).toHaveLength(0);
        await typeTerm('ke', 599);
        expect(h.calls).toHaveLength(0);
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(h.calls.map((c) => c.action)).toEqual(['search:global', 'search:global', 'search:global']);
        // Each band names its declared kinds, so the server reads the registered ones at the band's cap of 20.
        expect(h.calls[0].payload).toEqual({ q: 'ke', kinds: ['member', 'event', 'hull', 'course', 'law', 'order', 'partner', 'blueprint'] });
        expect(h.calls[1].payload).toEqual({ q: 'ke', kinds: ['request', 'operation', 'subject', 'report', 'advisory', 'case', 'wiki'] });
        // The ledger is searched, so band c (stores and money) is asked too.
        expect(h.calls[2].payload).toEqual({ q: 'ke', kinds: ['stock', 'listing', 'contract', 'ledger'] });
    });

    it('a term handed in by Jump to is searched at once; it never reaches the address bar', async () => {
        const before = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        const length = window.history.length;
        // Jump to's row leaves the term in SearchContext, then the page opens.
        let setTerm: ((q: string) => void) | null = null;
        function Hand() {
            const { setGlobalSearchQuery } = useSearch();
            useEffect(() => { setTerm = setGlobalSearchQuery; }, [setGlobalSearchQuery]);
            return null;
        }
        const { rerender } = render(<SearchProvider><Hand /></SearchProvider>);
        await act(async () => { setTerm?.('kestrel'); });
        rerender(<SearchProvider><Hand /><SearchPage /></SearchProvider>);
        await act(async () => { vi.advanceTimersByTime(0); });
        expect(h.calls.map((c) => c.payload.q)).toEqual(['kestrel', 'kestrel', 'kestrel']);
        expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(before);
        expect(window.history.length).toBe(length);
    });

    it('an answer for a term the page has moved on from is dropped by that term', async () => {
        mount();
        await answered('alpha');
        expect(screen.getByText('Recovery')).toBeInTheDocument();
        await typeTerm('kestrel');
        const stale = h.calls.filter((c) => c.payload.q === 'kestrel');
        expect(stale).toHaveLength(3);
        await typeTerm('kraken', 100);
        // The old rows went at once, and kestrel's answers, landing inside kraken's debounce, are dropped by their term.
        await land(stale[0], answer(group('member', 'server', [ANN])));
        await land(stale[1], answer(group('request', 'server', [REQ])));
        expect(screen.queryByText('Recovery')).toBeNull();
        expect(screen.queryByText('Pilot Ann')).toBeNull();
        expect(groupLine('requests').getAttribute('data-group-provenance')).toBe('pending');
        await act(async () => { vi.advanceTimersByTime(500); });
        expect(h.calls.filter((c) => c.payload.q === 'kraken')).toHaveLength(3);
        expect(screen.queryByText('Recovery')).toBeNull();
    });
});

describe('each group answers alone, and shimmers until it has', () => {
    it('every group the viewer reads shimmers through the debounce; one band landing never answers another', async () => {
        mount();
        await answered();
        await typeTerm('kraken', 300);
        for (const g of ['people', 'requests', 'wiki']) {
            expect(groupLine(g).getAttribute('data-group-provenance')).toBe('pending');
            expect(groupLine(g).querySelector('[data-shimmer]')).not.toBeNull();
            expect(groupLine(g)).toHaveTextContent('Searching');
        }
        await act(async () => { vi.advanceTimersByTime(300); });
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        expect(groupLine('people').getAttribute('data-group-provenance')).toBe('server');
        expect(groupLine('people').querySelector('[data-shimmer]')).toBeNull();
        expect(groupLine('requests').querySelector('[data-shimmer]')).not.toBeNull();
        expect(groupLine('wiki').querySelector('[data-shimmer]')).not.toBeNull();
    });

    it('under Reduce motion no shimmer is drawn, and the line still says Searching', async () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        mount();
        await answered();
        await typeTerm('kraken', 300);
        for (const g of ['people', 'requests', 'wiki']) {
            expect(groupLine(g).getAttribute('data-group-provenance')).toBe('pending');
            expect(groupLine(g).querySelector('[data-shimmer]')).toBeNull();
            expect(groupLine(g)).toHaveTextContent('Searching');
        }
    });
});

describe('the keys walk the rows that open, never a skeleton', () => {
    it('Enter on the first search\'s skeleton opens nothing; ↓ lands on the first row that answered, past a group still searching', async () => {
        mount();
        await typeTerm('kestrel');
        expect(document.querySelector('[data-search-skeleton]')).not.toBeNull();
        key('ArrowDown');
        key('Enter');
        expect(h.open).not.toHaveBeenCalled();

        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ])));
        // Band a has not answered: nothing of it is a row, and the walk starts at the request.
        key('ArrowDown');
        key('Enter');
        expect(h.open).toHaveBeenCalledTimes(1);
        expect(h.open).toHaveBeenCalledWith(REQ.link);
    });

    it('a group searching again keeps its skeleton out of the walk', async () => {
        mount();
        await answered();
        await typeTerm('kraken');
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ])));
        // People is searching (its skeleton above): the first row the keys reach is the request below it.
        expect(groupLine('people').getAttribute('data-group-provenance')).toBe('pending');
        key('ArrowDown');
        key('Enter');
        expect(h.open).toHaveBeenCalledWith(REQ.link);
    });
});

describe('the count is said, and so is any group that did not answer', () => {
    it('announces the count across types and names the failed group; a group that answered keeps its rows', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN, BEA])));
        await land(callFor(h.calls, 'ledger'), answer());
        expect(announced()).toBe('');
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ]), group('wiki', 'failed')));
        expect(announced()).toBe('3 results across 2 types. Wiki did not answer.');
        expect(screen.getByText('Recovery')).toBeInTheDocument();
        expect(groupLine('wiki')).toHaveTextContent('Did not answer');
    });

    it('a whole band failing names its groups once the page knows them', async () => {
        mount();
        await answered();
        await typeTerm('kraken');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await land(callFor(h.calls, 'ledger'), answer());
        await fail(callFor(h.calls, 'request'));
        expect(announced()).toBe('1 result across 1 type. Service requests and Wiki did not answer.');
    });

    it('a kind of Intelligence failing leaves the other kind\'s rows on screen, counted as a floor, with Retry for the failed kind alone', async () => {
        h.perms.add('intel:view');
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        const R1 = hit('report', uuid(11), 'Kestrel_Actual', { sub: 'Person · High' });
        const R2 = hit('report', uuid(12), 'Kestrel_Two', { sub: 'Person · Low' });
        await land(callFor(h.calls, 'request'), answer(group('subject', 'failed'), group('report', 'server', [R1, R2])));
        expect(document.querySelectorAll('[data-search-group="intel"] [data-search-row]')).toHaveLength(2);
        expect(screen.getByText('Kestrel_Actual')).toBeInTheDocument();
        expect(groupLine('intel').getAttribute('data-group-provenance')).toBe('failed');
        expect(groupLine('intel')).toHaveTextContent('2+');
        const chips = screen.getByRole('group', { name: 'Show results from' });
        expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 2+', 'Intelligence 2+']);
        expect(announced()).toBe('2 results across 1 type. Intelligence did not answer.');
        const before = h.calls.length;
        await act(async () => { fireEvent.click(within(groupLine('intel')).getByRole('button', { name: 'Try again' })); });
        expect(h.calls.slice(before).map((c) => c.payload)).toEqual([{ q: 'kestrel', kinds: ['subject'] }]);
    });
});

describe('Try again asks only the kinds that did not answer', () => {
    it('the group\'s Retry sends that kind alone, focus goes to the results, and the answer replaces the failure', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ]), group('wiki', 'failed')));
        const before = h.calls.length;
        await act(async () => { fireEvent.click(within(groupLine('wiki')).getByRole('button', { name: 'Try again' })); });
        expect(h.calls).toHaveLength(before + 1);
        expect(h.calls[before].payload).toEqual({ q: 'kestrel', kinds: ['wiki'] });
        expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Search results' }));
        expect(groupLine('wiki').getAttribute('data-group-provenance')).toBe('pending');
        // The request group did not move.
        expect(groupLine('requests').getAttribute('data-group-provenance')).toBe('server');
        await land(h.calls[before], answer(group('wiki', 'server', [PAGE])));
        expect(groupLine('wiki').getAttribute('data-group-provenance')).toBe('server');
        expect(screen.getByText('Salvage doctrine')).toBeInTheDocument();
    });

    it('the could-not-look card retries every failed kind and nothing else', async () => {
        mount();
        await answered();
        await typeTerm('kraken');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await land(callFor(h.calls, 'request'), answer(group('request', 'failed'), group('wiki', 'failed')));
        const card = document.querySelector<HTMLElement>('[data-empty-kind="failed"]') as HTMLElement;
        expect(card).toHaveTextContent('1 result, two types did not answer');
        const before = h.calls.length;
        await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try those two again' })); });
        expect(h.calls.slice(before).map((c) => c.payload.kinds)).toEqual([['request', 'wiki']]);
    });
});

describe('the chips', () => {
    it('one a group the viewer reads, zero included; "20+" when capped; no number while it has not answered or did not', async () => {
        mount();
        await typeTerm('kestrel');
        const twenty = Array.from({ length: 20 }, (_, i) => hit('request', uuid(100 + i), `Request ${i}`));
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
        await land(callFor(h.calls, 'ledger'), answer());
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', twenty, { truncated: true }), group('wiki', 'failed'), group('subject', 'off')));
        const chips = screen.getByRole('group', { name: 'Show results from' });
        const names = within(chips).getAllByRole('button').map((b) => b.textContent);
        expect(names).toEqual(['All 20+', 'People 0', 'Requests 20+', 'Intelligence', 'Wiki']);
        expect(groupLine('requests')).toHaveTextContent('First 20 shown, more match');
    });

    it('a viewer the server answers no kind for has no chip for it and no group', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [PAGE])));
        const chips = screen.getByRole('group', { name: 'Show results from' });
        expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 1', 'Wiki 1']);
        expect(document.querySelector('[data-search-group="people"]')).toBeNull();
    });
});

describe('a 429 says so in words', () => {
    it('the refused band reads as not answered, with the words; the other band\'s rows stay', async () => {
        mount();
        await answered();
        await typeTerm('kraken');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await fail(callFor(h.calls, 'request'), Object.assign(new Error('x'), { status: 429, code: 'SEARCH_RATE_LIMITED' }));
        expect(screen.getByTestId('search-rate-limited')).toHaveTextContent('Too many searches in a minute. Wait a moment, then search again.');
        expect(groupLine('requests').getAttribute('data-group-provenance')).toBe('failed');
        expect(screen.getByText('Pilot Ann')).toBeInTheDocument();
    });
});

describe('a kind is searched in all three places or in none (the build holds it)', () => {
    it('the rows are one a searched kind', () => {
        expect(Object.keys(SEARCH_ROWS).sort()).toEqual([...SEARCHED_KINDS].sort());
        // @ts-expect-error a searched kind with no row does not compile
        const missing: SearchRows = { member: SEARCH_ROWS.member, request: SEARCH_ROWS.request, operation: SEARCH_ROWS.operation, subject: SEARCH_ROWS.subject, report: SEARCH_ROWS.report };
        expect(missing).toBeTruthy();
        const adapter = null as unknown as Registry['member'];
        // @ts-expect-error on purpose
        const early: Registry['case'] = adapter;
        expect(early).toBeNull();
    });
});

it('the page element the keys listen on is the page', () => {
    mount();
    expect(pageEl().getAttribute('data-testid')).toBe('search-page');
});

describe('Standing orders: in force only, by default; "Show ended orders too"', () => {
    const SO14 = hit('order', uuid(14), 'Salvage in contested space', { mono: 'SO-14', status: 'In force' });
    const SO09 = hit('order', uuid(9), 'Salvage claims', { mono: 'SO-09', status: 'Revoked' });
    const BAND_A = ['member', 'event', 'hull', 'course', 'law', 'order', 'partner', 'blueprint'];

    it('the line says so; the switch asks the orders again with ended, and every later call for the orders carries it', async () => {
        mount();
        await typeTerm('salvage');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [SO14])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        expect(groupLine('orders')).toHaveTextContent('In force only, by default');
        expect(h.calls.some((c) => 'ended' in c.payload)).toBe(false);
        expect(screen.queryByText('SO-09')).toBeNull();

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show ended orders too' })); });
        const asked = h.calls[h.calls.length - 1];
        expect(asked.payload).toEqual({ q: 'salvage', kinds: ['order'], ended: true });
        await land(asked, answer(group('order', 'server', [SO14, SO09])));
        expect(screen.getByText('SO-09')).toBeInTheDocument();
        expect(groupLine('orders')).toHaveTextContent('Ended orders too');
        expect(screen.getByRole('button', { name: 'In force only' })).toHaveAttribute('aria-pressed', 'true');

        await typeTerm('claims');
        expect(callFor(h.calls, 'member').payload).toEqual({ q: 'claims', kinds: BAND_A, ended: true });
        expect(callFor(h.calls, 'request').payload).toEqual({ q: 'claims', kinds: ['request', 'operation', 'subject', 'report', 'advisory', 'case', 'wiki'] });
    });

    it('The orders line and its switch stay under the empty answer, which leaves the orders out; the switch finds it', async () => {
        mount();
        await typeTerm('so-09');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        const card = document.querySelector<HTMLElement>('[data-empty-kind="everywhere"]') as HTMLElement;
        expect(card).toHaveTextContent('Searched on the server: People.');
        expect(document.querySelector('[data-search-group="people"]')).toBeNull();
        expect(groupLine('orders')).toHaveTextContent('In force only, by default');

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show ended orders too' })); });
        const asked = h.calls[h.calls.length - 1];
        expect(asked.payload).toEqual({ q: 'so-09', kinds: ['order'], ended: true });
        await land(asked, answer(group('order', 'server', [SO09])));
        expect(screen.getByText('SO-09')).toBeInTheDocument();
        expect(document.querySelector('[data-empty-kind]')).toBeNull();
    });

    it('a member matches and no order in force does: the orders line still offers the switch', async () => {
        mount();
        await typeTerm('salvage');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [hit('member', '1', 'Pilot Ann salvage')]), group('order', 'server', [])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        expect(screen.getByText('Pilot Ann salvage')).toBeInTheDocument();
        expect(groupLine('orders')).toHaveTextContent('In force only, by default');
        expect(screen.getByRole('button', { name: 'Show ended orders too' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('on, a later term with no order keeps the switch; turning it off asks in force again, and later calls drop ended', async () => {
        mount();
        await typeTerm('salvage');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [SO14])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show ended orders too' })); });
        await land(h.calls[h.calls.length - 1], answer(group('order', 'server', [SO14, SO09])));

        await typeTerm('kestrel');
        expect(callFor(h.calls, 'member').payload).toEqual({ q: 'kestrel', kinds: BAND_A, ended: true });
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        expect(groupLine('orders')).toHaveTextContent('Ended orders too');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'In force only' })); });
        const asked = h.calls[h.calls.length - 1];
        expect(asked.payload).toEqual({ q: 'kestrel', kinds: ['order'] });
        await land(asked, answer(group('order', 'server', [])));
        expect(groupLine('orders')).toHaveTextContent('In force only, by default');
        expect(screen.getByRole('button', { name: 'Show ended orders too' })).toHaveAttribute('aria-pressed', 'false');

        await typeTerm('claims');
        expect(callFor(h.calls, 'member').payload).toEqual({ q: 'claims', kinds: BAND_A });
    });

    it('the switch moved while the Orders chip was pressed: All asks the band of the orders again with ended, and keeps the bands it holds', async () => {
        mount();
        await typeTerm('salvage');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [SO14])));
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ])));
        await land(callFor(h.calls, 'ledger'), answer());

        h.calls.length = 0;
        await typeTerm('type:order salvage');
        await land(callFor(h.calls, 'order'), answer(group('order', 'server', [SO14])));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show ended orders too' })); });
        const asked = h.calls[h.calls.length - 1];
        expect(asked.payload).toMatchObject({ kinds: ['order'], ended: true });
        await land(asked, answer(group('order', 'server', [SO14, SO09])));

        // All: the orders held for this search were asked in force only, so they are not drawn under a switch that reads
        // ended-too; the band is asked again after the debounce, and only that band.
        h.calls.length = 0;
        await typeTerm('salvage', 0);
        expect(screen.queryByText('SO-14')).toBeNull();
        expect(screen.getByText('Recovery')).toBeInTheDocument();
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(h.calls.map((c) => c.payload)).toEqual([{ q: 'salvage', kinds: BAND_A, ended: true }]);
        await land(h.calls[0], answer(group('member', 'server'), group('order', 'server', [SO14, SO09])));
        expect(screen.getByText('SO-09')).toBeInTheDocument();
        expect(groupLine('orders')).toHaveTextContent('Ended orders too');
        expect(screen.getByText('Recovery')).toBeInTheDocument();
    });

    it('the switch moved on the search itself, then a chip and All: the orders are held under that switch, nothing is asked', async () => {
        mount();
        await typeTerm('salvage');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server'), group('order', 'server', [SO14])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show ended orders too' })); });
        await land(h.calls[h.calls.length - 1], answer(group('order', 'server', [SO14, SO09])));

        await typeTerm('type:order salvage');
        await land(callFor(h.calls, 'order'), answer(group('order', 'server', [SO14, SO09])));
        h.calls.length = 0;
        await typeTerm('salvage');
        expect(h.calls).toEqual([]);
        expect(screen.getByText('SO-09')).toBeInTheDocument();
    });

    it('a viewer who does not read the orders has no switch', async () => {
        mount();
        await answered();
        expect(screen.queryByRole('button', { name: 'Show ended orders too' })).toBeNull();
    });
});

// Search finds events. The Events group, its provenance, its 66 px rows opening the event's page; a cancelled event says so in its
// status tone; a viewer whose Operations gate is closed gets text, never a control.
describe('The Events group', () => {
    const EV = hit('event', uuid(40), 'Kestrel muster', { sub: 'Port Olisar · Everyone in the org', link: `?view=event-detail&event=${uuid(40)}` });
    const GONE = hit('event', uuid(41), 'Kestrel drill', { sub: 'Everus · A unit', status: 'Cancelled', link: `?view=event-detail&event=${uuid(41)}` });

    async function eventsAnswered() {
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN]), group('event', 'server', [EV, GONE])));
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
    }

    it('found on the server: the group says so, each row is 66 px on a desk and opens the event page; a cancelled one reads Cancelled', async () => {
        h.perms = new Set(['user:view:roster', 'operations:view']);
        mount();
        await eventsAnswered();
        expect(groupLine('events').getAttribute('data-group-provenance')).toBe('server');
        expect(groupLine('events')).toHaveTextContent('Events');
        const rows = document.querySelectorAll<HTMLElement>('[data-search-group="events"] [data-search-row="event"]');
        expect(rows).toHaveLength(2);
        expect(rows[0].className).toContain('md:h-[66px]');
        expect(rows[0]).toHaveTextContent('Port Olisar · Everyone in the org');
        expect(rows[1]).toHaveTextContent('Cancelled');
        expect(rows[1].querySelector('.text-risk')?.textContent).toBe('Cancelled');
        await act(async () => { fireEvent.click(rows[0]); });
        expect(h.open).toHaveBeenCalledWith(EV.link);
    });

    it('a row whose page the viewer cannot open is text, never a control', async () => {
        h.perms = new Set(['user:view:roster']);
        mount();
        await eventsAnswered();
        const rows = document.querySelectorAll<HTMLElement>('[data-search-group="events"] [data-search-row="event"]');
        expect(rows).toHaveLength(2);
        for (const r of rows) expect(r.getAttribute('data-activatable')).toBe('false');
    });
});

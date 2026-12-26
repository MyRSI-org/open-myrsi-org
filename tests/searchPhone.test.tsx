import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, within } from '@testing-library/react';
import { answer, callFor, group, groupLine, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Search on a phone. Rows are 56 px with two lines, the desk's third column dropped whole and a chevron on a row that opens;
// chips are 44 px; each group's provenance keeps its short words (SERVER, RECENT ONLY, NO ANSWER, OFF) whatever the width,
// the group's name giving way first; and a call that does not answer says so, never a shimmer that never ends and never an
// empty answer. jsdom has no media queries: the 390 px look is the main session's in a browser; here the classes that carry
// it and the words are pinned on the rendered page.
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

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { GroupProvenance } = await import('../components/shared/ui/surface/Provenance');
const { SEARCH_CALL_TIMEOUT_MS } = await import('../components/views/search/useSearchAnswer');
const { SEARCH_ROW_PHONE_PX } = await import('../components/views/search/searchWords');

const ANN = hit('member', '1', 'Pilot Ann', { mono: 'ann_rsi' });
const REQ = hit('request', uuid(1), 'Recovery, Kestrel wreck', { status: 'Success', sub: 'Aaron Halo' });
const PAGE = hit('wiki', uuid(2), 'Salvage doctrine');

const mount = () => render(<SearchProvider><SearchPage /></SearchProvider>);

beforeEach(() => {
    vi.useFakeTimers();
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.open.mockReset();
    h.perms = new Set(['user:view:roster']);
    h.members = new Map([[1, { id: 1, name: 'Pilot Ann' }]]);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

async function answered(term = 'kestrel') {
    await typeTerm(term);
    await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
    await land(callFor(h.calls, 'request'), answer(group('request', 'recent', [REQ]), group('wiki', 'server', [PAGE])));
}

/** The phone's words as drawn (the line sets them in capitals). */
const phoneWords = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-provenance-words] .md\\:hidden')?.textContent?.toUpperCase() ?? null;

describe('provenance keeps its words on a phone', () => {
    it.each([
        ['server', 'SERVER'],
        ['recent', 'RECENT ONLY'],
        ['failed', 'NO ANSWER'],
        ['off', 'OFF'],
    ] as const)('%s says %s, never giving way to a long name', (state, word) => {
        render(<GroupProvenance label="People Ops cases and applications in review" count={state === 'server' || state === 'recent' ? 20 : null} truncated cap={20} state={state} />);
        const line = document.querySelector<HTMLElement>('[data-group-provenance]') as HTMLElement;
        expect(phoneWords(line)).toBe(word);
        const words = line.querySelector('[data-provenance-words]') as HTMLElement;
        // The words never shrink or wrap away; the group's name truncates first.
        expect(words).toHaveClass('shrink-0', 'whitespace-nowrap');
        expect(words.className).not.toMatch(/(^|\s)(max-md:hidden|hidden|truncate|min-w-0)(\s|$)/);
        expect(within(line).getByRole('heading')).toHaveClass('min-w-0', 'truncate');
    });

    it('on the page, each group says where it looked in its phone words', async () => {
        mount();
        await answered();
        expect(phoneWords(groupLine('people'))).toBe('SERVER');
        expect(phoneWords(groupLine('requests'))).toBe('RECENT ONLY');
        expect(phoneWords(groupLine('wiki'))).toBe('SERVER');
    });
});

describe('rows and chips on a phone', () => {
    it('a row is 56 px with two lines; the third column goes whole; the date ends the second line; a chevron when it opens', async () => {
        mount();
        await answered();
        expect(SEARCH_ROW_PHONE_PX).toBe(56);
        const row = document.querySelector<HTMLElement>('[data-search-row="request"]') as HTMLElement;
        expect(row).toHaveClass('h-14', 'md:h-[66px]');
        expect(row.querySelector('[data-search-row-chevron]')).not.toBeNull();
        // The desk's status column is dropped on a phone, never squeezed.
        const status = within(row).getByText('Completed');
        expect(status).toHaveClass('max-md:hidden');
        expect(row.querySelector('[data-search-row-when="desk"]')).toHaveClass('max-md:hidden');
        const line = row.querySelector('[data-search-row-line]') as HTMLElement;
        expect(line.textContent?.startsWith('Aaron Halo')).toBe(true);
        expect(line.querySelector('[data-search-row-when="phone"]')).toHaveClass('md:hidden');
    });

    it('a row that does not open has no chevron (nothing that does nothing)', async () => {
        h.members = new Map();
        mount();
        await answered();
        const person = document.querySelector<HTMLElement>('[data-search-row="member"]') as HTMLElement;
        expect(person.getAttribute('data-activatable')).toBe('false');
        expect(person.querySelector('[data-search-row-chevron]')).toBeNull();
    });

    it('the type chips are 44 px on a phone', async () => {
        mount();
        await answered();
        const chips = screen.getByRole('group', { name: 'Show results from' });
        for (const b of within(chips).getAllByRole('button')) expect(b).toHaveClass('max-md:min-h-11');
    });
});

describe('a search that does not answer says so', () => {
    it('the first search: after the timeout, "did not answer", never a shimmer that never ends or an empty answer', async () => {
        mount();
        await typeTerm('kestrel');
        expect(h.calls).toHaveLength(3);
        await act(async () => { vi.advanceTimersByTime(SEARCH_CALL_TIMEOUT_MS - 1); });
        expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(screen.getByText('Part of the search did not answer')).toBeInTheDocument();
        expect(screen.getByText(/did not answer in time/)).toBeInTheDocument();
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
        expect(document.querySelector('[aria-busy="true"]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('a later search: the groups it could not hear say NO ANSWER, the rows that came stay; a late answer is dropped', async () => {
        mount();
        await answered('alpha');
        await typeTerm('kestrel');
        const late = callFor(h.calls, 'request');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await act(async () => { vi.advanceTimersByTime(SEARCH_CALL_TIMEOUT_MS); });
        expect(phoneWords(groupLine('people'))).toBe('SERVER');
        expect(screen.getByText('Pilot Ann')).toBeInTheDocument();
        expect(phoneWords(groupLine('requests'))).toBe('NO ANSWER');
        expect(phoneWords(groupLine('wiki'))).toBe('NO ANSWER');
        expect(screen.getByText(/did not answer in time/)).toBeInTheDocument();
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
        await land(late, answer(group('request', 'server', [REQ]), group('wiki', 'server', [PAGE])));
        expect(phoneWords(groupLine('requests'))).toBe('NO ANSWER');
        expect(screen.queryByText('Recovery, Kestrel wreck')).toBeNull();
    });

    it('an answer inside the time lands as ever', async () => {
        mount();
        await typeTerm('kestrel');
        await act(async () => { vi.advanceTimersByTime(SEARCH_CALL_TIMEOUT_MS - 50); });
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [ANN])));
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [REQ]), group('wiki', 'server', [])));
        await land(callFor(h.calls, 'ledger'), answer());
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(screen.getByText('Recovery, Kestrel wreck')).toBeInTheDocument();
        expect(screen.queryByText(/did not answer/)).toBeNull();
    });
});

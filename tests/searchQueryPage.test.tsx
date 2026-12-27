import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import { answer, callFor, group, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// The query you can check, on the page. The tokens drawn as chips, the query restated; a chip and `type:` one state
// (the term); `@` names someone only from the roster the viewer reads; "Match details" on a row; "Did you mean" only
// on the true negative, only from names the browser holds.
// =============================================================================

const h = vi.hoisted(() => ({
    calls: [] as RpcCall[],
    perms: new Set<string>(['user:view:roster']),
}));

vi.mock('../services/apiService', async () => {
    const { makeRpc: mk } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: mk(h.calls, { bandC: 'record' }) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => vi.fn() }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return { useAuth: () => ({ currentUser: { id: 99, timezone: 'UTC' }, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map([[7, { id: 7 }]]) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn(), viewMemberProfile: vi.fn() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

const OKONKWO = { id: 7, name: 'Mireille Okonkwo', rsiHandle: 'okonkwo' };
const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[7, OKONKWO], [8, { id: 8, name: 'Pilot Ann', rsiHandle: 'ann_rsi' }]]) } as never;

const mount = () => render(<MemberChipRosterContext value={roster}><SearchProvider><SearchPage /></SearchProvider></MemberChipRosterContext>);
const field = () => screen.getByRole('searchbox', { name: 'Search the org' }) as HTMLInputElement;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 12)));
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.perms = new Set(['user:view:roster']);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the query, drawn and restated (27i)', () => {
    it('the canvas query: four chips and one sentence; ships carry no date, so nothing is asked and the page says so', async () => {
        mount();
        await typeTerm('type:ship "aaron halo" @okonkwo since:march');
        const chips = within(screen.getByTestId('search-tokens')).getAllByRole('listitem').map((li) => li.textContent);
        expect(chips).toEqual(['Type · Ships', 'Phrase · “aaron halo”', 'Handle · Mireille Okonkwo', 'Since · 1 Mar']);
        // 27i: the field says how many tokens it holds; a plain search draws no count.
        expect(screen.getByTestId('search-token-count').textContent).toBe('4 tokens');
        expect(screen.getByTestId('search-restated').textContent).toContain(
            'Ships whose record mentions the exact phrase “aaron halo”, involving Mireille Okonkwo, since 1 March. Hulls have no date, so nothing is searched.');
        expect(h.calls).toEqual([]);
        expect(screen.getByTestId('search-out-of-scope')).toBeTruthy();
    });

    it('an empty scope asked nothing: it says why, naming only the tokens it holds, and never announces a count', async () => {
        mount();
        await typeTerm('type:ship kestrel since:march');
        const why = 'No records match these filters. Remove the type or the date to widen the search.';
        expect(screen.getByTestId('search-token-count').textContent).toBe('2 tokens');
        expect(screen.getByTestId('search-out-of-scope').textContent).toBe(why);
        expect(screen.getByTestId('search-announcement').textContent).toBe(why);
        expect(document.body.textContent).not.toMatch(/0 results|0 types/);
        expect(h.calls).toEqual([]);
    });

    it('the empty scope names only the tokens whose removal opens it: a handle naming nobody, or one that opens nothing, is not named', async () => {
        mount();
        await typeTerm('type:ship kestrel since:march @nobody');
        expect(screen.getByTestId('search-out-of-scope').textContent).toBe('No records match these filters. Remove the type or the date to widen the search.');
        // Hulls neither carry a date nor show who they involve: only taking the type out opens anything.
        await typeTerm('type:ship kestrel since:march @okonkwo');
        expect(screen.getByTestId('search-out-of-scope').textContent).toBe('No records match these filters. Remove the type to widen the search.');
        expect(h.calls).toEqual([]);
    });

    it('a resolved @ asks only the kinds that show who they involve; the date window rides with the viewer\'s zone', async () => {
        mount();
        await typeTerm('kestrel @okonkwo since:march');
        // Each band holds a kind that shows who it involves (a: orders and blueprints; b: requests and operations; c: contracts).
        expect(h.calls.map((c) => c.payload)).toEqual([
            { q: 'kestrel @okonkwo since:march', kinds: ['member', 'event', 'hull', 'course', 'law', 'order', 'partner', 'blueprint'], zone: 'UTC' },
            { q: 'kestrel @okonkwo since:march', kinds: ['request', 'operation', 'subject', 'report', 'advisory', 'case', 'wiki'], zone: 'UTC' },
            { q: 'kestrel @okonkwo since:march', kinds: ['stock', 'listing', 'contract', 'ledger'], zone: 'UTC' },
        ]);
        expect(screen.getByTestId('search-restated').textContent).toBe(
            'Search scope' + 'Records mentioning “kestrel”, involving Mireille Okonkwo, since 1 March. Only requests, operations, contracts, orders and blueprints can be filtered by member. Nothing else is searched. Records without a date are excluded.');
    });

    it('without the roster, @ is words: marked, restated as a word, and every band asked', async () => {
        h.perms = new Set();
        mount();
        await typeTerm('kestrel @okonkwo');
        expect(within(screen.getByTestId('search-tokens')).getByRole('listitem').textContent).toBe('As words · @okonkwo');
        expect(screen.getByTestId('search-restated').textContent).toContain('Records mentioning “kestrel” and “okonkwo”.');
        expect(h.calls).toHaveLength(3);
    });

    it('an unknown token is shown marked and searched as words; plain words draw no chips and no sentence', async () => {
        mount();
        await typeTerm('owner:kestrel medic');
        const chip = within(screen.getByTestId('search-tokens')).getByRole('listitem');
        expect([chip.textContent, chip.getAttribute('data-token')]).toEqual(['As words · owner:kestrel', 'unknown']);
        await typeTerm('kestrel medic');
        expect(screen.queryByTestId('search-tokens')).toBeNull();
        expect(screen.queryByTestId('search-restated')).toBeNull();
    });
});

describe('a chip and type: are one state', () => {
    it('pressing a chip writes its token and asks that kind alone; typing the token presses the chip; All takes it out', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [hit('member', '8', 'Pilot Ann')])));
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [hit('wiki', uuid(2), 'Kestrel doctrine')])));
        await land(callFor(h.calls, 'ledger'), answer());
        h.calls.length = 0;

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Wiki/ })); });
        expect(field().value).toBe('type:wiki kestrel');
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(h.calls.map((c) => c.payload)).toEqual([{ q: 'type:wiki kestrel', kinds: ['wiki'] }]);
        await land(h.calls[0], answer(group('wiki', 'server', [hit('wiki', uuid(2), 'Kestrel doctrine')])));
        expect(screen.getByRole('button', { name: /^Wiki/ }).getAttribute('aria-pressed')).toBe('true');

        h.calls.length = 0;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^All/ })); });
        expect(field().value).toBe('kestrel');
        // All over the search the chip was pressed on: its whole answer is held, so it stands and nothing is asked again.
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(h.calls).toEqual([]);
        expect(screen.getByRole('button', { name: /^All/ }).getAttribute('aria-pressed')).toBe('true');
        expect(document.body.textContent).toContain('Pilot Ann');

        await typeTerm('kestrel type:wiki');
        await land(callFor(h.calls, 'wiki'), answer(group('wiki', 'server', [hit('wiki', uuid(2), 'Kestrel doctrine')])));
        expect(screen.getByRole('button', { name: /^Wiki/ }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('button', { name: /^All/ }).getAttribute('aria-pressed')).toBe('false');
    });
});

describe('Match details', () => {
    it('a row says why it is where it is, in one line, on demand', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [hit('member', '8', 'Pilot Ann', { why: 'Name starts with; yours, changed in the last 30 days' })])));
        expect(screen.queryByText('Name starts with; yours, changed in the last 30 days.')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Match details' })); });
        expect(screen.getByText('Name starts with; yours, changed in the last 30 days.')).toBeTruthy();
    });
});

describe('Did you mean: held names only, only on the true negative', () => {
    async function nothingFound(term: string, state: 'server' | 'recent' = 'server', truncated = false) {
        await typeTerm(term);
        await land(callFor(h.calls, 'member'), answer(group('member', state, [], { truncated })));
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [])));
        await land(callFor(h.calls, 'ledger'), answer());
    }

    it('a misspelt colleague offers the right name, and choosing it searches it', async () => {
        mount();
        await nothingFound('okonkow');
        expect(screen.queryByTestId('search-token-count')).toBeNull();
        const offer = screen.getByTestId('search-did-you-mean');
        expect(offer.textContent).toBe('Did you mean okonkwo?');
        await act(async () => { fireEvent.click(within(offer).getByRole('button', { name: 'okonkwo' })); });
        expect(field().value).toBe('okonkwo');
    });

    it('a pressed chip that found nothing, where the same search without it found something: nothing offered', async () => {
        mount();
        await typeTerm('okonkow');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [hit('wiki', 'p1', 'The okonkow drill')])));
        await land(callFor(h.calls, 'ledger'), answer());
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
        h.calls.length = 0;
        await typeTerm('type:people okonkow');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
    });

    it('a misspelt title the browser does not hold (a classified one) offers nothing', async () => {
        mount();
        await nothingFound('operaton blackwatr');
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
    });

    it('not a true negative (a group looked at recent records only, or one was cut): nothing offered', async () => {
        mount();
        await nothingFound('okonkow', 'recent');
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
        await nothingFound('okonkwa', 'server', true);
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
    });
});

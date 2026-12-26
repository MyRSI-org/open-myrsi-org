import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { answer, callFor, group, groupLine, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Ported to the Search page from the Search Centre's People Ops test. The Centre asked People Ops' `people_ops_search`
// itself, a second server search beside Intelligence's; the page asks `search:global` alone, one call a band, and every
// kind answers through its own gates on the server. Each of the old three claims holds on the new page.
//   1. one debounced server search per term; the rows are shown as answered, each opening its record;
//   2. a failed search says so, never an empty group;
//   3. nothing is drawn for a kind the viewer may not read, and a kind the org switched off says so with no row.
// A case the server found is drawn under Cases with the rest, and the page asks no subset of its own.
// =============================================================================

const h = vi.hoisted(() => ({ calls: [] as RpcCall[], open: vi.fn(), subsets: [] as string[] }));

vi.mock('../services/apiService', async () => {
    const { makeRpc } = await import('./fixtures/searchPageWorld');
    // These tests answer band c (the ledger) themselves.
    return { default: { rpc: makeRpc(h.calls, { bandC: 'record' }), getStateSubset: async (q: string) => { h.subsets.push(q); return {}; } } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.open }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5 }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;

const OP = hit('operation', uuid(7), 'Smith escort', { status: 'Active' });

beforeEach(() => {
    vi.useFakeTimers();
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.subsets.length = 0;
    h.open.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the page asks search:global, never a module subset of its own', () => {
    it('one debounced call a band per term; its rows are the answer, each opening its record', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('smith');
        expect(h.calls.map((c) => [c.action, c.payload.q])).toEqual([['search:global', 'smith'], ['search:global', 'smith'], ['search:global', 'smith']]);
        await typeTerm('smith ');
        // The same search, spelt with a trailing space, is not asked again.
        expect(h.calls).toHaveLength(3);
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        await land(callFor(h.calls, 'operation'), answer(group('operation', 'server', [OP])));
        await act(async () => { fireEvent.click(screen.getByText('Smith escort').closest('button') as HTMLElement); });
        expect(h.open).toHaveBeenCalledWith(OP.link);
        expect(h.subsets).toEqual([]);
    });

    it('a failed search says so, never an empty group', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('smith');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [hit('member', '4', 'Smith Applicant')])));
        await land(callFor(h.calls, 'operation'), answer(group('operation', 'failed')));
        expect(groupLine('operations')).toHaveTextContent('Did not answer');
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
    });

    it('a kind the viewer may not read draws nothing; one switched off says so and draws no row; a group its call did not ask is dropped', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('smith');
        // A case group on the names' call, which never asks for cases, is dropped where the answer lands.
        await land(callFor(h.calls, 'member'), answer(group('case', 'server', [hit('case', uuid(9), 'Smith Conduct')])));
        await land(callFor(h.calls, 'ledger'), answer());
        await land(callFor(h.calls, 'operation'), answer(group('operation', 'off')));
        expect(screen.queryByText('Smith Conduct')).toBeNull();
        expect(document.querySelector('[data-search-group="cases"]')).toBeNull();
        expect(document.querySelector('[data-empty-kind="off"]')).toHaveTextContent('Operations is switched off');
        expect(document.querySelector('[data-search-group="people"]')).toBeNull();
    });

    it('A case the server found is drawn under Cases', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('smith');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        await land(callFor(h.calls, 'operation'), answer(group('case', 'server', [hit('case', uuid(9), 'Smith Conduct')])));
        expect(screen.getByText('Smith Conduct')).toBeTruthy();
        expect(document.querySelector('[data-search-group="cases"]')).not.toBeNull();
    });
});

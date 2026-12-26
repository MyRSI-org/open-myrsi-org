import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { answer, callFor, group, hit, key, land, typeTerm, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Ported to the Search page from the Search Centre's person-opening test. A person in the answer opens only when the
// record view is open to this viewer (canOpenView('member-record')) AND they are on the directory
// (MembersContext.memberById), exactly as the member chip decides whether it is a link; it opens through the one link path
// with the member's address. A row the viewer cannot open is TEXT (no button, no tab stop) and the arrow keys pass over
// it. The server's member kind already leaves the Client role and the departed out; the page keeps the chip's rule for
// anyone it is still handed who is not on the directory.
// =============================================================================

const h = vi.hoisted(() => ({
    calls: [] as RpcCall[],
    open: vi.fn(),
    perms: new Set<string>(['user:view:roster']),
    client: false,
    memberById: new Map<number, unknown>(),
}));

vi.mock('../services/apiService', async () => {
    const { makeRpc } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: makeRpc(h.calls) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.open }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.client, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 99 }, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: h.memberById }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;

// The server's order: Cid first (no longer on this browser's directory), then Ann, then Bea.
const CID = hit('member', '3', 'Pilot Cid');
const ANN = hit('member', '1', 'Pilot Ann');
const BEA = hit('member', '2', 'Pilot Bea');

beforeEach(() => {
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    vi.useFakeTimers();
    h.calls.length = 0;
    h.open.mockReset();
    h.perms = new Set(['user:view:roster']);
    h.client = false;
    h.memberById = new Map([[1, { id: 1 }], [2, { id: 2 }]]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function searchFor(q: string) {
    render(<SearchProvider><SearchPage /></SearchProvider>);
    await typeTerm(q);
    await land(callFor(h.calls, 'member'), answer(group('member', 'server', [CID, ANN, BEA])));
    await land(callFor(h.calls, 'request'), answer());
}
const rowOf = (name: string): HTMLElement => {
    const row = screen.getByText(name).closest<HTMLElement>('[data-search-row]');
    if (!row) throw new Error(`no row for ${name}`);
    return row;
};
const controlOf = (name: string) => screen.queryAllByRole('button').find((b) => b.textContent?.includes(name)) ?? null;

describe('a person in the answer opens the record the chip would open', () => {
    it('a directory member is a control, and opens their record for a viewer the record view is open to', async () => {
        await searchFor('pilot');
        const ann = controlOf('Pilot Ann');
        expect(ann).not.toBeNull();
        expect(ann?.tagName).toBe('BUTTON');
        fireEvent.click(ann as HTMLElement);
        expect(h.open).toHaveBeenCalledTimes(1);
        expect(h.open).toHaveBeenCalledWith('?view=member-record&member=1');
    });

    it('someone not on the directory is text: no button, no tab stop, and a click or Enter opens nothing', async () => {
        await searchFor('pilot');
        expect(controlOf('Pilot Cid')).toBeNull();
        const cid = rowOf('Pilot Cid');
        expect(cid.tagName).toBe('DIV');
        expect(cid).not.toHaveAttribute('role');
        expect(cid).not.toHaveAttribute('tabindex');
        fireEvent.click(cid);
        fireEvent.keyDown(cid, { key: 'Enter' });
        expect(h.open).not.toHaveBeenCalled();
    });

    it('↑/↓ and Enter pass over them to the people who open', async () => {
        await searchFor('pilot');
        key('ArrowDown');
        key('Enter');
        expect(h.open).toHaveBeenLastCalledWith(ANN.link);
        key('ArrowDown');
        key('Enter');
        expect(h.open).toHaveBeenLastCalledWith(BEA.link);
        key('ArrowDown');
        key('ArrowUp');
        key('ArrowUp');
        key('Enter');
        expect(h.open).toHaveBeenLastCalledWith(ANN.link);
        expect(h.open.mock.calls.map((c) => c[0])).not.toContain(CID.link);
    });

    it('the scroll follows the row the keys land on, counting the group line and the rows they pass over', async () => {
        await searchFor('pilot');
        const spy = vi.spyOn(Element.prototype, 'scrollTo');
        // jsdom lays nothing out (clientHeight 0), so a row below the fold scrolls to its bottom edge. Ann sits under the
        // People line (36 px) and Cid's row (66 px): her bottom edge is 36 + 66 + 66.
        key('ArrowDown');
        const tops = spy.mock.calls.map((c) => (c[0] as ScrollToOptions | undefined)?.top).filter((t): t is number => typeof t === 'number');
        expect(tops[tops.length - 1]).toBe(36 + 66 + 66);
        spy.mockRestore();
    });

    it('without the record view gate no person is a control, on the directory or not', async () => {
        h.perms = new Set();
        await searchFor('pilot');
        expect(controlOf('Pilot Ann')).toBeNull();
        expect(rowOf('Pilot Ann')).not.toHaveAttribute('tabindex');
        fireEvent.click(rowOf('Pilot Ann'));
        key('ArrowDown');
        key('Enter');
        expect(h.open).not.toHaveBeenCalled();
    });
});

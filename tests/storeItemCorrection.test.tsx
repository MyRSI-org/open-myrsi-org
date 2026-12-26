import React, { useEffect } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// A store page's correction of the item its address names is replaced, never pushed
// =============================================================================
// The Stock page, the Registry and the armoury open on the item the address names (a search's row, a notice, a bookmark).
// An item the page's read does not hold opens the page as it is and corrects the address through `replaceStoreItem`: the
// item's entry is replaced by the page's, so one open is one entry and Back leaves the page. (A push there minted a second
// entry; Back re-applied the item, the page corrected and pushed again, and Back never left the page.) The pages' own tests
// (logisticsS4, quartermasterS3) pin that each correction goes through this mover.

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1, role: 'Member' }, hasPermission: (p: string) => ['warehouse:view', 'blueprint:view', 'qm:view'].includes(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { warehouse: { enabled: true }, blueprints: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true } } } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => null }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { formatAddress, type StoreItemView } from '../lib/addressable';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const STORE_VIEWS: readonly StoreItemView[] = ['warehouse', 'blueprints-registry', 'quartermaster', 'blueprints'];
const isStoreView = (v: string): v is StoreItemView => (STORE_VIEWS as readonly string[]).includes(v);

/** Each store page's rule: the item its read holds stays; any other is corrected away. Here every page holds item 5. */
function Probe() {
    const nav = useNavigation();
    const view = nav.activeView;
    useEffect(() => {
        if (isStoreView(view) && nav.storeItem !== null && nav.storeItem !== '5') nav.replaceStoreItem(view, null);
    });
    return (
        <div>
            <span data-testid="where">{`${view}|${nav.qmPlace ?? ''}|${nav.storeItem ?? ''}`}</span>
            <button type="button" onClick={() => nav.openStoreItem('warehouse', '99')}>stock stale</button>
            <button type="button" onClick={() => nav.openStoreItem('blueprints-registry', '77')}>blueprint stale</button>
            <button type="button" onClick={() => nav.openQuartermaster('quartermaster', { place: 3, item: '31' })}>armoury stale</button>
            <button type="button" onClick={() => nav.openStoreItem('warehouse', '5')}>stock held</button>
            <button type="button" onClick={() => nav.replaceStoreItem('warehouse', '5')}>replace off its page</button>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);
const where = () => screen.getByTestId('where').textContent;

// The entries a step mints (jsdom's history.length does not grow when a push drops the entries ahead of a Back).
const pushes = () => vi.spyOn(window.history, 'pushState');
afterEach(() => { vi.restoreAllMocks(); });

const back = async () => {
    await act(async () => { window.history.back(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
};

describe('a store page correcting an item its read does not hold', () => {
    it.each([
        ['stock stale', 'warehouse||', formatAddress('/', { view: 'warehouse' })],
        ['blueprint stale', 'blueprints-registry||', formatAddress('/', { view: 'blueprints-registry' })],
        ['armoury stale', 'quartermaster|3|', formatAddress('/', { view: 'quartermaster', qmPlace: 3 })],
    ])('%s: one open is one entry, the page as it is (its place kept), and Back leaves the page', async (button, shown, address) => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(where()).toBe('requests||'));
        const pushed = pushes();
        await act(async () => { screen.getByText(button).click(); });
        await waitFor(() => expect(where()).toBe(shown));
        await waitFor(() => expect(here()).toBe(address));
        expect(pushed).toHaveBeenCalledTimes(1);
        await back();
        await waitFor(() => expect(here()).toBe('/?view=requests'));
        await waitFor(() => expect(where()).toBe('requests||'));
    });

    it('a stale bookmark: the boot lands on the page as it is and mints no entry', async () => {
        setUrl('/?view=warehouse&item=99');
        const pushed = pushes();
        mount();
        await waitFor(() => expect(where()).toBe('warehouse||'));
        await waitFor(() => expect(here()).toBe(formatAddress('/', { view: 'warehouse' })));
        expect(pushed).not.toHaveBeenCalled();
    });

    it("the owner's 11-22 answer: the crafting notice's address boots the craft requests on its build and keeps it; a stale one is corrected", async () => {
        setUrl('/?view=blueprints&request=5');
        const first = mount();
        await waitFor(() => expect(where()).toBe('blueprints||5'));
        await waitFor(() => expect(here()).toBe('/?view=blueprints&request=5'));
        first.unmount();
        setUrl('/?view=blueprints&request=99');
        const pushed = pushes();
        mount();
        await waitFor(() => expect(where()).toBe('blueprints||'));
        await waitFor(() => expect(here()).toBe(formatAddress('/', { view: 'blueprints' })));
        expect(pushed).not.toHaveBeenCalled();
    });

    it('an item the page holds is a move like any other, and stays on the address', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(where()).toBe('requests||'));
        const pushed = pushes();
        await act(async () => { screen.getByText('stock held').click(); });
        await waitFor(() => expect(here()).toBe(formatAddress('/', { view: 'warehouse', storeItem: '5' })));
        expect(where()).toBe('warehouse||5');
        expect(pushed).toHaveBeenCalledTimes(1);
    });

    it('a correction off its page changes nothing', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(where()).toBe('requests||'));
        const pushed = pushes();
        await act(async () => { screen.getByText('replace off its page').click(); });
        expect(where()).toBe('requests||');
        expect(here()).toBe('/?view=requests');
        expect(pushed).not.toHaveBeenCalled();
    });
});

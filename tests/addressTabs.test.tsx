import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// A tab is a place, so Dispatch's and Service requests' tabs live in the address (lib/addressable.ts, read and written by
// AddressableRecords): a reload or a followed link opens the tab it names, a switch is a history step, and the list's
// correction on arrival replaces the entry. Driven through the real NavigationProvider and AddressableRecords, the URL
// and the history the harness owns.

const { gate } = vi.hoisted(() => ({
    gate: {
        perms: new Set<string>(), features: {} as Record<string, unknown>,
        user: { role: 'Member' } as Record<string, unknown>, clientRoleId: undefined as number | undefined,
    },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: gate.user, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features, clientRoleId: gate.clientRoleId }, readEntityNow: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { REQUESTS_TABS, formatAddress, parseAddress } from '../lib/addressable';
import { REQUEST_TABS } from '../lib/requestStates';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="dispatch-tab">{nav.dispatchTab ?? 'cad'}</span>
            <span data-testid="requests-tab">{nav.requestsTab ?? 'open'}</span>
            <button type="button" onClick={() => nav.switchDispatchTab('mdt')}>to-mdt</button>
            <button type="button" onClick={() => nav.switchDispatchTab('crews')}>to-crews</button>
            <button type="button" onClick={() => nav.switchDispatchTab('shifts')}>to-shifts</button>
            <button type="button" onClick={() => nav.switchDispatchTab(null)}>to-cad</button>
            <button type="button" onClick={() => nav.switchRequestsTab('accepted')}>to-accepted</button>
            <button type="button" onClick={() => nav.switchRequestsTab('needs_triage')}>to-triage</button>
            <button type="button" onClick={() => nav.replaceRequestsTab('accepted')}>fix-accepted</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-home</button>
            <button type="button" onClick={() => nav.setActiveView('dispatch')}>go-dispatch</button>
            <button type="button" onClick={() => nav.setActiveView('requests')}>go-requests</button>
            <button type="button" onClick={() => nav.setActiveView('changelog')}>press-changelog</button>
            <button type="button" onClick={() => nav.replaceActiveView('whats-coming')}>walk-coming</button>
        </div>
    );
}
const mount = (onSettled?: () => void) => render(<NavigationProvider><AddressableRecords onSettled={onSettled} /><Probe /></NavigationProvider>);
const text = (id: string) => screen.getByTestId(id).textContent;
const click = async (name: string) => { await act(async () => { screen.getByText(name).click(); }); };
/** The real Back: jsdom fires popstate on history.back(). */
const back = async () => { await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 30)); }); };
const fwd = async () => { await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 30)); }); };

beforeEach(() => {
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['request:dispatch']);
    gate.features = {};
    gate.user = { role: 'Member' };
    gate.clientRoleId = undefined;
});

describe('the scheme', () => {
    it('reads and writes Dispatch\'s MDT and Service requests\' state tab; the first tab is the bare view; any other word is dropped', () => {
        expect(parseAddress('?view=dispatch&tab=mdt')).toEqual({ view: 'dispatch', dispatchTab: 'mdt' });
        expect(parseAddress('?view=dispatch&tab=cad')).toEqual({ view: 'dispatch' });
        expect(parseAddress('?view=dispatch&tab=accepted')).toEqual({ view: 'dispatch' });
        expect(parseAddress('?view=requests&tab=needs_triage')).toEqual({ view: 'requests', requestsTab: 'needs_triage' });
        expect(parseAddress('?view=requests&tab=open')).toEqual({ view: 'requests' });
        expect(parseAddress('?view=requests&tab=mine')).toEqual({ view: 'requests' });
        expect(parseAddress('?view=operations&tab=mdt')).toEqual({ view: 'operations' });
        expect(formatAddress('/', { view: 'dispatch', dispatchTab: 'mdt' })).toBe('/?view=dispatch&tab=mdt');
        expect(formatAddress('/', { view: 'dispatch', dispatchTab: 'cad' })).toBe('/?view=dispatch');
        // Crews and Shifts are places too, read and written the same way.
        for (const t of ['crews', 'shifts'] as const) {
            expect(parseAddress(`?view=dispatch&tab=${t}`)).toEqual({ view: 'dispatch', dispatchTab: t });
            expect(formatAddress('/', { view: 'dispatch', dispatchTab: t })).toBe(`/?view=dispatch&tab=${t}`);
            expect(parseAddress(formatAddress('/', { view: 'dispatch', dispatchTab: t }).slice(1))).toEqual({ view: 'dispatch', dispatchTab: t });
            // Never a Service requests tab.
            expect(parseAddress(`?view=requests&tab=${t}`)).toEqual({ view: 'requests' });
        }
        expect(formatAddress('/', { view: 'requests', requestsTab: 'closed_today' })).toBe('/?view=requests&tab=closed_today');
        expect(formatAddress('/', { view: 'requests', requestsTab: 'open' })).toBe('/?view=requests');
    });

    it('the address knows exactly the list\'s state tabs', () => {
        expect([...REQUESTS_TABS]).toEqual(REQUEST_TABS.map((t) => t.key));
    });
});

describe('a refresh keeps the tab', () => {
    it('a reload on Dispatch MDT opens Dispatch on MDT', async () => {
        setUrl('/?view=dispatch&tab=mdt');
        mount();
        await waitFor(() => expect(text('view')).toBe('dispatch'));
        expect(text('dispatch-tab')).toBe('mdt');
        expect(here()).toBe('/?view=dispatch&tab=mdt');
    });

    it('a reload on Dispatch Crews or Shifts opens Dispatch on that tab (the view decides whether the viewer may see it)', async () => {
        for (const t of ['crews', 'shifts']) {
            setUrl(`/?view=dispatch&tab=${t}`);
            const { unmount } = mount();
            await waitFor(() => expect(text('view')).toBe('dispatch'));
            expect(text('dispatch-tab')).toBe(t);
            expect(here()).toBe(`/?view=dispatch&tab=${t}`);
            unmount();
        }
    });

    it('a reload on a Service requests state tab opens it there', async () => {
        setUrl('/?view=requests&tab=accepted');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        expect(text('requests-tab')).toBe('accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
    });

    it('a viewer who may not open Dispatch is not taken there by its address', async () => {
        gate.perms = new Set();
        setUrl('/?view=dispatch&tab=mdt');
        mount();
        await waitFor(() => expect(here()).not.toContain('tab=mdt'));
        expect(text('view')).not.toBe('dispatch');
    });
});

describe('a switch is a history step: Back returns to the previous tab, then leaves the page', () => {
    it('Dispatch: CAD to MDT mints an entry; Back lands on the CAD, a second Back leaves Dispatch', async () => {
        setUrl('/?view=dashboard');
        // On Home the view reads dashboard before the boot has settled, and a press made then is the boot paint's write,
        // which replaces the Home entry: the press waits on the settle, never on the view.
        const settled = vi.fn();
        mount(settled);
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(text('view')).toBe('dashboard');
        await click('go-dispatch');
        expect(here()).toBe('/?view=dispatch');
        const length = window.history.length;
        await click('to-mdt');
        expect(here()).toBe('/?view=dispatch&tab=mdt');
        expect(text('dispatch-tab')).toBe('mdt');
        expect(window.history.length).toBe(length + 1);
        await back();
        await waitFor(() => expect(text('dispatch-tab')).toBe('cad'));
        expect(text('view')).toBe('dispatch');
        expect(here()).toBe('/?view=dispatch');
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('Dispatch: Crews and Shifts are entries too; Back walks them in turn back to the CAD', async () => {
        setUrl('/?view=dispatch');
        mount();
        await waitFor(() => expect(text('view')).toBe('dispatch'));
        await click('to-crews');
        expect(here()).toBe('/?view=dispatch&tab=crews');
        expect(text('dispatch-tab')).toBe('crews');
        await click('to-shifts');
        expect(here()).toBe('/?view=dispatch&tab=shifts');
        await back();
        await waitFor(() => expect(text('dispatch-tab')).toBe('crews'));
        expect(here()).toBe('/?view=dispatch&tab=crews');
        await back();
        await waitFor(() => expect(text('dispatch-tab')).toBe('cad'));
        expect(here()).toBe('/?view=dispatch');
    });

    it('Service requests: each state tab is an entry; Back walks them in turn, then leaves the page', async () => {
        setUrl('/?view=dashboard');
        // On Home the view reads dashboard before the boot has settled, and a press made then is the boot paint's write,
        // which replaces the Home entry: the press waits on the settle, never on the view.
        const settled = vi.fn();
        mount(settled);
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(text('view')).toBe('dashboard');
        await click('go-requests');
        expect(here()).toBe('/?view=requests');
        const length = window.history.length;
        await click('to-triage');
        await click('to-accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(window.history.length).toBe(length + 2);
        await back();
        await waitFor(() => expect(text('requests-tab')).toBe('needs_triage'));
        expect(here()).toBe('/?view=requests&tab=needs_triage');
        await back();
        await waitFor(() => expect(text('requests-tab')).toBe('open'));
        expect(text('view')).toBe('requests');
        expect(here()).toBe('/?view=requests');
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('walking away and Back lands on the tab that was open', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await click('to-accepted');
        const length = window.history.length;
        await click('go-home');
        expect(here()).toBe('/?view=dashboard');
        expect(window.history.length).toBe(length + 1);
        await back();
        await waitFor(() => expect(text('view')).toBe('requests'));
        expect(text('requests-tab')).toBe('accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
    });

    it('the list correction on arrival rewrites the entry the browser is on, never a new one', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        const length = window.history.length;
        await click('fix-accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(text('requests-tab')).toBe('accepted');
        expect(window.history.length).toBe(length);
    });

    it('The view opens on no state tab and the address drops the word, minting nothing', async () => {
        // A Client's `requests` is ClientRequestsView (DashboardApp), which has no state tabs and corrects nothing.
        gate.perms = new Set();
        gate.user = { id: 30, role: 'Client', roleId: 7 };
        gate.clientRoleId = 7;
        setUrl('/?view=requests&tab=accepted');
        const length = window.history.length;
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(text('requests-tab')).toBe('open');
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(length);
    });

    it('The entry is put right in place, and Back then Forward never name the tab', async () => {
        setUrl('/?view=requests');
        const view = mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await click('to-accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
        const length = window.history.length;
        gate.perms = new Set();
        await act(async () => { view.rerender(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>); });
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(length);
        await back();
        expect(here()).toBe('/?view=requests');
        await fwd();
        expect(here()).toBe('/?view=requests');
    });

    it('The tab is not applied and the entry is put right', async () => {
        gate.perms = new Set();
        window.history.pushState({}, '', '/?view=requests&tab=accepted');
        window.history.pushState({}, '', '/?view=dashboard');
        // The view reads dashboard before the boot has settled; Back is heard only once it has (the listener rides the
        // settled boot), so the press waits on that, never on the view: a loaded machine pressed Back into nothing.
        const settled = vi.fn();
        mount(settled);
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(text('view')).toBe('dashboard');
        const length = window.history.length;
        await back();
        await waitFor(() => expect(text('view')).toBe('requests'), { timeout: timeBudget(4_000) });
        expect(text('requests-tab')).toBe('open');
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(length);
    });

    // Help's pages are views: a tab pressed is a history step, one walked to by an arrow key replaces the entry.
    it('a page walked to from the keyboard replaces the entry; a page pressed pushes one', async () => {
        setUrl('/?view=help');
        const settled = vi.fn();
        mount(settled);
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        await click('press-changelog');
        expect(here()).toBe('/?view=changelog');
        await click('walk-coming');
        expect(text('view')).toBe('whats-coming');
        expect(here()).toBe('/?view=whats-coming');
        // One Back leaves the pages walked through for the page before the press: the walk took the pressed entry's place.
        await back();
        expect(here()).toBe('/?view=help');
    });

    it('walking into Service requests from elsewhere opens Open', async () => {
        setUrl('/?view=requests&tab=accepted');
        mount();
        await waitFor(() => expect(text('requests-tab')).toBe('accepted'));
        await click('go-home');
        await click('go-requests');
        expect(text('requests-tab')).toBe('open');
        expect(here()).toBe('/?view=requests');
    });
});

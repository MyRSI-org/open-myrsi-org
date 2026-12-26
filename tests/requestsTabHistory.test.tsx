import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent, within, cleanup } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// The REAL ServiceRequestsView under the REAL NavigationProvider and AddressableRecords, the URL and history jsdom owns;
// every other context is mocked. A press is one entry, the way back lands where the row was opened, the address never
// names a tab the viewer has none of, history replayed onto the list lands on the tab its entry names, and a tab reached
// from the keyboard's arrows swaps the entry in place.

const NOW = Date.now();
const MIN = 60_000;
const at = (o: number) => new Date(NOW + o).toISOString();
const ghost = { id: 9, name: 'Ghost Light', rsiHandle: 'ghost', reputation: 58, avatarUrl: '' };
const row = (over: Record<string, unknown>) => ({
    id: 'SR-XXXXXX', clientId: ghost.id, client: ghost, serviceType: 'Rescue', location: 'Daymar', description: 'x',
    status: 'Submitted', urgency: 'Medium', threatLevel: 'None', createdAt: at(-10 * MIN), updatedAt: at(-10 * MIN), rated: false,
    assignedMembers: [], assignedMemberIds: [], queuedReason: null, acceptedAt: null, closedAt: null, statusHistory: [],
    ...over,
});
const ROWS = [
    row({ id: 'SR-AAAAAA', status: 'Submitted', urgency: 'Critical', createdAt: at(-70 * MIN) }),
    row({ id: 'SR-CCCCCC', status: 'Accepted', createdAt: at(-30 * MIN), acceptedAt: at(-20 * MIN) }),
    row({ id: 'SR-DDDDDD', status: 'In-Progress', createdAt: at(-40 * MIN), acceptedAt: at(-35 * MIN) }),
];

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    user: { id: 5, name: 'Dispatcher', role: 'Dispatcher', roleId: 2 } as Record<string, unknown>,
    clientRoleId: 7 as number | null,
    rows: [] as Record<string, unknown>[],
    redirectOnMount: false,
}));
const iso = (v?: string | null) => String(v ?? '');
const FMT = Object.assign(iso, { date: iso, time: iso, prefs: {} });

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        hydratedServiceRequests: h.rows, isFetching: {}, orgMeta: { features: {}, clientRoleId: h.clientRoleId },
        readEntityNow: async (_s: string, id: string) => h.rows.find((r) => r.id === id) ?? null,
    }),
}));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ requestCounts: null, requestsMeta: null, acceptRequest: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [{ id: 1, name: 'Rescue', icon: 'fa-x', color: '', isActive: true }] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getRequestsPage: vi.fn() } }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
// The boot's afterViewChange held, so a press can land before the boot paint commits (a loaded machine's order). Unheld,
// the real one runs.
const held = vi.hoisted(() => ({ on: false, fns: [] as Array<() => void> }));
vi.mock('../lib/motion', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/motion')>();
    return { ...real, afterViewChange: (fn: () => void) => { if (held.on) held.fns.push(fn); else real.afterViewChange(fn); } };
});

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
const ServiceRequestsView = (await import('../components/views/operations/ServiceRequestsView')).default;

/** A view that leaves for Home as it mounts (SettleRoute's shape: an effect that calls setActiveView). Once. */
function RedirectOnMount({ go }: { go: () => void }) {
    React.useEffect(() => { h.redirectOnMount = false; go(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
}
function Shell() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="ctx-tab">{nav.requestsTab ?? 'open'}</span>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-home</button>
            <button type="button" onClick={() => nav.setActiveView('requests')}>go-requests</button>
            {nav.activeView === 'requests' && h.redirectOnMount && <RedirectOnMount go={() => nav.setActiveView('dashboard')} />}
            {nav.activeView === 'requests' && !h.redirectOnMount && (
                <ServiceRequestsView openCreateModal={vi.fn()} openAdHocModal={vi.fn()} openTriageModal={vi.fn()} openDispatchModal={vi.fn()} />
            )}
            {nav.activeView === 'request-detail' && (
                <div data-testid="detail">
                    {nav.selectedRequest?.id}
                    {/* DashboardApp's RequestDetailViewWrapper: onBack = setActiveView('requests'). */}
                    <button type="button" onClick={() => nav.setActiveView('requests')}>crumb-back</button>
                </div>
            )}
        </div>
    );
}

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.pushState({}, '', to); // a push drops any forward entries an earlier cell left
const mount = (onSettled?: () => void) => render(<NavigationProvider><AddressableRecords onSettled={onSettled} /><Shell /></NavigationProvider>);
/**
 * Mounts on the address in the bar and waits until the boot has followed it. On Home a wait on the view proves nothing:
 * the view reads dashboard before the boot has settled, and a press made then is the boot paint's write, which REPLACES
 * the entry the cell arrived on (a loaded machine lost the Home entry, and Back then left for the entry before it).
 */
const mountSettled = async () => {
    const settled = vi.fn();
    const view = mount(settled);
    await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
    return view;
};
const text = (id: string) => screen.getByTestId(id).textContent;
const click = async (name: string) => { await act(async () => { screen.getByText(name).click(); await new Promise((r) => setTimeout(r, 20)); }); };
const nav = async (fn: () => void) => { await act(async () => { fn(); await new Promise((r) => setTimeout(r, 40)); }); };
const back = () => nav(() => window.history.back());
const fwd = () => nav(() => window.history.forward());
const selectedTab = () => {
    const list = screen.queryByRole('tablist', { name: 'Filter requests by state' });
    if (!list) return null;
    const sel = within(list).getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true');
    return sel?.id.replace('requests-state-tab-', '') ?? null;
};
const tabNamed = async (re: RegExp) => {
    const list = screen.getByRole('tablist', { name: 'Filter requests by state' });
    const t = within(list).getAllByRole('tab').find((x) => re.test(x.textContent ?? ''));
    if (!t) throw new Error(`no tab ${re}`);
    await act(async () => { fireEvent.click(t); await new Promise((r) => setTimeout(r, 20)); });
};
const openRow = async (ref: string) => {
    const el = screen.getByText(ref).closest('[role="row"]') as HTMLElement;
    await act(async () => { fireEvent.click(within(el).getByRole('button', { name: 'Expand row' })); });
    const region = document.querySelector('[role="row"][id]') as HTMLElement;
    await act(async () => { fireEvent.click(within(region).getByRole('button', { name: /Open request/ })); await new Promise((r) => setTimeout(r, 40)); });
};

const BOARD = ['request:triage', 'request:accept', 'request:dispatch'];
beforeEach(() => {
    sessionStorage.clear();
    setUrl('/');
    h.perms = new Set(BOARD);
    h.user = { id: 5, name: 'Dispatcher', role: 'Dispatcher', roleId: 2 };
    h.clientRoleId = 7;
    h.rows = ROWS;
    held.on = false;
    held.fns = [];
    h.redirectOnMount = false;
});
afterEach(() => { fakeViewTransitions(false); cleanup(); });

/**
 * View Transitions as a browser that has them runs them: the update a frame later, inside the transition, and
 * updateCallbackDone settled once it has run (so the boot's afterViewChange waits on it). Off: jsdom's own (none).
 */
type VtDocument = { startViewTransition?: (update: () => void) => unknown };
function fakeViewTransitions(on: boolean) {
    const doc = document as unknown as VtDocument;
    if (!on) { delete doc.startViewTransition; return; }
    doc.startViewTransition = (update: () => void) => {
        const updated = new Promise<void>((r) => setTimeout(() => { update(); r(); }, 16));
        return { updateCallbackDone: updated, finished: updated.then(() => new Promise<void>((r) => setTimeout(r, 16))) };
    };
}

describe("Service requests' state tabs under the real address", () => {
    it('on Home the view reads dashboard before the boot has settled, so the cells that start there wait on the settle', async () => {
        setUrl('/?view=dashboard');
        const settled = vi.fn();
        mount(settled);
        // The view's own default, not the address followed: a wait on it would pass here, before the boot paint.
        expect(text('view')).toBe('dashboard');
        expect(settled).not.toHaveBeenCalled();
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(text('view')).toBe('dashboard');
        expect(here()).toBe('/?view=dashboard');
        // Settled, a press is a step: the Home entry stays, and Back returns to it.
        const L = window.history.length;
        await click('go-requests');
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(L + 1);
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('Back walks them, Forward restores them, the list follows', async () => {
        setUrl('/?view=dashboard');
        await mountSettled();
        expect(text('view')).toBe('dashboard');
        await click('go-requests');
        expect(here()).toBe('/?view=requests');
        expect(selectedTab()).toBe('open');
        const L = window.history.length;
        await tabNamed(/^Accepted/);
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(window.history.length).toBe(L + 1);
        await tabNamed(/^En route/);
        expect(here()).toBe('/?view=requests&tab=en_route');
        expect(window.history.length).toBe(L + 2);
        await back();
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(selectedTab()).toBe('accepted');
        await back();
        expect(here()).toBe('/?view=requests');
        expect(selectedTab()).toBe('open');
        await fwd();
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(selectedTab()).toBe('accepted');
        await fwd();
        expect(here()).toBe('/?view=requests&tab=en_route');
        expect(selectedTab()).toBe('en_route');
        expect(window.history.length).toBe(L + 2);
        await back(); await back(); await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('Accepted > open a row > the crumb back lands on Accepted, one entry; Back walks detail then Accepted', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await tabNamed(/^Accepted/);
        const L = window.history.length;
        await openRow('REF-CCCCCC');
        expect(text('view')).toBe('request-detail');
        expect(window.history.length).toBe(L + 1);
        await click('crumb-back');
        expect(text('view')).toBe('requests');
        expect(selectedTab()).toBe('accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(window.history.length).toBe(L + 2);
        await back();
        await waitFor(() => expect(text('view')).toBe('request-detail'));
        await back();
        await waitFor(() => expect(text('view')).toBe('requests'));
        expect(selectedTab()).toBe('accepted');
        expect(here()).toBe('/?view=requests&tab=accepted');
        await back();
        expect(here()).toBe('/?view=requests');
        expect(selectedTab()).toBe('open');
    });

    it('browser Back from the detail lands on the tab the row was opened from, no entry minted', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await tabNamed(/^En route/);
        await openRow('REF-DDDDDD');
        const L = window.history.length;
        await back();
        await waitFor(() => expect(text('view')).toBe('requests'));
        expect(selectedTab()).toBe('en_route');
        expect(here()).toBe('/?view=requests&tab=en_route');
        expect(window.history.length).toBe(L);
        await fwd();
        await waitFor(() => expect(text('view')).toBe('request-detail'));
        expect(window.history.length).toBe(L);
    });

    it('a deep link with tab= opens that tab and mints nothing', async () => {
        setUrl('/?view=requests&tab=en_route');
        const L = window.history.length;
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
        expect(selectedTab()).toBe('en_route');
        expect(here()).toBe('/?view=requests&tab=en_route');
        expect(window.history.length).toBe(L);
        // and the next press is still a push
        await tabNamed(/^Accepted/);
        expect(window.history.length).toBe(L + 1);
    });

    it('A tab= link is dropped from the address, nothing minted', async () => {
        h.perms = new Set();
        setUrl('/?view=requests&tab=accepted');
        const L = window.history.length;
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
        expect(selectedTab()).toBeNull();
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(L);
    });

    it('A tab= link to requests is dropped from the address (ClientRequestsView never corrects)', async () => {
        // DashboardApp draws ClientRequestsView for a Client on `requests` (DashboardApp.tsx:548), which has no state tabs and
        // never calls replaceRequestsTab. Model that: the Client shell draws no ServiceRequestsView.
        h.perms = new Set();
        h.user = { id: 30, name: 'Client', role: 'Client', roleId: 7 };
        setUrl('/?view=requests&tab=accepted');
        function ClientShell() {
            const n = useNavigation();
            return <div><span data-testid="view">{n.activeView}</span><span data-testid="ctx-tab">{n.requestsTab ?? 'open'}</span></div>;
        }
        render(<NavigationProvider><AddressableRecords /><ClientShell /></NavigationProvider>);
        await waitFor(() => expect(text('view')).toBe('requests'));
        await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
        // EXPECTED (the address must not show a tab the viewer has none of): '/?view=requests'
        expect(here()).toBe('/?view=requests');
    });

    it('Back then Forward onto the Accepted entry leaves the address naming a tab the member no longer has', async () => {
        setUrl('/?view=requests');
        const view = mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await tabNamed(/^Accepted/);
        expect(here()).toBe('/?view=requests&tab=accepted');
        // The role loses its board permissions (a realtime user_update re-renders with the new set).
        h.perms = new Set();
        await act(async () => { view.rerender(<NavigationProvider><AddressableRecords /><Shell /></NavigationProvider>); await new Promise((r) => setTimeout(r, 20)); });
        expect(selectedTab()).toBeNull();
        await back();
        expect(here()).toBe('/?view=requests');
        await fwd();
        expect(selectedTab()).toBeNull();
        // EXPECTED: the address does not name a tab this member has none of.
        expect(here()).toBe('/?view=requests');
    });

    it('Six presses mint nothing, Back leaves the page; a press is still a step', async () => {
        setUrl('/?view=dashboard');
        await mountSettled();
        expect(text('view')).toBe('dashboard');
        await click('go-requests');
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const L = window.history.length;
        const list = screen.getByRole('tablist', { name: 'Filter requests by state' });
        const first = within(list).getAllByRole('tab')[0];
        first.focus();
        for (let i = 0; i < 6; i += 1) {
            await act(async () => { fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowRight' }); await new Promise((r) => setTimeout(r, 10)); });
        }
        expect(selectedTab()).toBe('all');
        expect(here()).toBe('/?view=requests&tab=all');
        expect(window.history.length).toBe(L);
        // A tab pressed (a click; Enter and Space on a button are a click) is a step.
        await tabNamed(/^Accepted/);
        expect(here()).toBe('/?view=requests&tab=accepted');
        expect(window.history.length).toBe(L + 1);
        await back();
        expect(here()).toBe('/?view=requests&tab=all');
        expect(selectedTab()).toBe('all');
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('The list shows Open and the entry stays Open', async () => {
        setUrl('/?view=requests');
        mount();
        await waitFor(() => expect(text('view')).toBe('requests'));
        await tabNamed(/^Accepted/);
        await openRow('REF-CCCCCC');
        expect(text('view')).toBe('request-detail');
        await nav(() => window.history.go(-2));
        await waitFor(() => expect(text('view')).toBe('requests'));
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const shown = selectedTab();
        const addr = here();
        await fwd();
        const fwdAddr = here();
        // EXPECTED: Open is what the member picked; the entry they picked keeps its address; Forward then reaches Accepted.
        expect({ shown, addr, fwdAddr }).toEqual({ shown: 'open', addr: '/?view=requests', fwdAddr: '/?view=requests&tab=accepted' });
    });
    it('Back returns to Home, the app is not left', async () => {
        setUrl('/?view=dashboard');
        held.on = true;
        const settled = vi.fn();
        mount(settled);
        // The boot has followed the address and asked for its paint; the paint has not committed.
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(held.fns).toHaveLength(1);
        expect(settled).not.toHaveBeenCalled();
        const L = window.history.length;
        await act(async () => { screen.getByText('go-requests').click(); });
        expect(text('view')).toBe('requests');
        await act(async () => { held.on = false; held.fns.splice(0).forEach((f) => f()); });
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        // The press minted one entry; the Home entry the member arrived on is kept under it.
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(L + 1);
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });

    it('With no press the paint still mints nothing', async () => {
        setUrl('/?view=dashboard');
        held.on = true;
        const settled = vi.fn();
        mount(settled);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(held.fns).toHaveLength(1);
        const L = window.history.length;
        await act(async () => { held.on = false; held.fns.splice(0).forEach((f) => f()); screen.getByText('go-requests').click(); });
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(L + 1);
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
        cleanup();
        // The boot alone, held the same way: its paint fixes the entry it arrived on and mints nothing.
        setUrl('/?view=dashboard');
        held.on = true;
        const settledAlone = vi.fn();
        mount(settledAlone);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(held.fns).toHaveLength(1);
        const L2 = window.history.length;
        await act(async () => { held.on = false; held.fns.splice(0).forEach((f) => f()); });
        await waitFor(() => expect(settledAlone).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(here()).toBe('/?view=dashboard');
        expect(window.history.length).toBe(L2);
    });

    it('under a view transition, a view that redirects as the boot mounts it is folded into the boot paint, as before', async () => {
        setUrl('/?outside=1');
        setUrl('/?view=requests');
        const L = window.history.length;
        h.redirectOnMount = true;
        fakeViewTransitions(true);
        const settled = vi.fn();
        mount(settled);
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
        // The redirect ran inside the boot's transition: it is the boot's, not a press, so the paint fixes the entry the
        // member arrived on and mints nothing (a push would leave Back on an address that leaves again).
        expect(text('view')).toBe('dashboard');
        expect(here()).toBe('/?view=dashboard');
        expect(window.history.length).toBe(L);
    });

    it('under a view transition, a press before the boot paint commits is still its own entry', async () => {
        setUrl('/?outside=1');
        setUrl('/?view=dashboard');
        const L = window.history.length;
        fakeViewTransitions(true);
        const settled = vi.fn();
        mount(settled);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(settled).not.toHaveBeenCalled();
        await act(async () => { screen.getByText('go-requests').click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
        await waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: timeBudget(4_000) });
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(L + 1);
        fakeViewTransitions(false);
        await back();
        await waitFor(() => expect(text('view')).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
    });
});

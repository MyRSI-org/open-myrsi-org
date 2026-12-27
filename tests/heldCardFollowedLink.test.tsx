import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// A followed link to a page the member cannot open. A ROUTER harness, not a fixed mount (a fixed-id mount hides what the
// address bar does): the real NavigationProvider, the real AddressableRecords and the real HeldCard as DashboardApp mounts
// it, the URL and the gate driven by the test.
//   - a held page (on ASKABLE_VIEWS, its module on, a non-Client) draws the card at the top of the page the member stays on,
//     and sends ONE holders read (its own names) and one asks read; no toast;
//   - an admin page, a module switched off, and a Client keep what they had (dropped at boot, the toast on Back) and send none;
//   - Back to a held page draws the card in place of the toast; moving on drops it;
//   - ASKABLE_VIEWS: each view's nav gate opens on its names alone, and its module switch closes it;
//   - `?view=dashboard&arrange=1` asks the home to open Arrange once and the bar drops the word.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    addToast: vi.fn(),
    getStateSubset: vi.fn(),
    gate: { perms: new Set<string>(), roleId: 2, features: {} as Record<string, unknown>, governmentsEnabled: false },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, getServiceRequest: vi.fn(), rpc: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member', roleId: h.gate.roleId }, hasPermission: (p: string) => h.gate.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: h.gate.features, clientRoleId: 9 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.gate.governmentsEnabled } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const { default: AddressableRecords } = await import('../components/layout/AddressableRecords');
const { default: HeldCard } = await import('../components/layout/HeldCard');
const { clearHeldCard } = await import('../components/layout/heldCardStore');
const { ASKABLE_VIEWS, isHolderNameable } = await import('../lib/accessAsks');
const { canOpenView } = await import('../lib/viewGates');
const { parseAddress, formatAddress } = await import('../lib/addressable');
const { takeHomeArrange } = await import('../lib/homeArrange');

function Shell() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <button type="button" onClick={() => nav.setActiveView('operations')}>go-operations</button>
            <button type="button" onClick={() => nav.setActiveView('admin')}>go-admin</button>
            <button type="button" onClick={() => nav.setActiveView('requests')}>go-requests</button>
            <HeldCard activeView={nav.activeView} />
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Shell /></NavigationProvider>);
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const view = () => screen.getByTestId('view').textContent;
const card = () => document.querySelector('[data-held-card]') as HTMLElement | null;
const go = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };
const holderReads = () => h.getStateSubset.mock.calls.filter(([q]) => String(q).startsWith('permission_holders'));

beforeEach(() => {
    h.addToast.mockReset();
    h.getStateSubset.mockReset();
    h.getStateSubset.mockImplementation(async (q: string) => {
        if (q.startsWith('permission_holders&names=')) {
            const names = decodeURIComponent(q.slice('permission_holders&names='.length)).split(',');
            return { holders: Object.fromEntries(names.map((n) => [n, { state: 'ok', ids: [11], more: false }])), people: [{ id: 11, name: 'Kael Drexler', avatarUrl: null }] };
        }
        if (q === 'my_access_asks') return { asks: [] };
        throw new Error(`unexpected read ${q}`);
    });
    h.gate.perms = new Set();
    h.gate.roleId = 2;
    h.gate.features = { hr: { enabled: true } };
    h.gate.governmentsEnabled = false;
    sessionStorage.clear();
    clearHeldCard();
    takeHomeArrange();
    setUrl('/');
});
afterEach(cleanup);

describe('a link followed at boot', () => {
    it('a held page draws the card on the page the member stays on, with one read of its own names; no toast', async () => {
        setUrl('/?view=people-ops');
        mount();
        await waitFor(() => expect(card()).not.toBeNull());
        expect(within(card() as HTMLElement).getByRole('heading', { name: "You don't have access to People Ops." })).toBeInTheDocument();
        await waitFor(() => expect(within(card() as HTMLElement).getByRole('button', { name: 'Ask for access' })).toBeInTheDocument());
        expect(within(card() as HTMLElement).getByText('Kael Drexler')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(view()).toBe('dashboard');
        expect(here()).toBe('/?view=dashboard');
        expect(holderReads()).toHaveLength(1);
        expect(holderReads()[0][0]).toBe(`permission_holders&names=${encodeURIComponent('hr:view')}`);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an admin page, a module switched off, and a Client draw no card and send no read', async () => {
        setUrl('/?view=admin');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(card()).toBeNull();
        cleanup();

        h.gate.features = { hr: { enabled: false } };
        setUrl('/?view=people-ops');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(card()).toBeNull();
        cleanup();

        h.gate.features = { hr: { enabled: true } };
        h.gate.roleId = 9;
        setUrl('/?view=people-ops');
        mount();
        await act(async () => {});
        expect(card()).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
    });

    it('a page the member can open opens, with no card', async () => {
        h.gate.perms = new Set(['hr:view']);
        setUrl('/?view=people-ops');
        mount();
        await waitFor(() => expect(view()).toBe('people-ops'));
        expect(card()).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
    });
});

describe('Back and Forward', () => {
    it('Back to a held page draws the card in place of the toast, on the page the member stays on; moving on drops it', async () => {
        h.gate.perms = new Set(['operations:view']);
        mount();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('go-operations');
        expect(here()).toBe('/?view=operations');
        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        h.gate.perms = new Set();

        await back();
        await waitFor(() => expect(card()).not.toBeNull());
        expect(within(card() as HTMLElement).getByRole('heading', { name: "You don't have access to Operations." })).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(view()).toBe('requests');
        expect(here()).toBe('/?view=requests');
        expect(holderReads()).toHaveLength(1);
        expect(holderReads()[0][0]).toBe(`permission_holders&names=${encodeURIComponent('operations:view')}`);

        await go('go-admin');
        await waitFor(() => expect(card()).toBeNull());
        // Gone for good: back on the page it was drawn on, it is not drawn again.
        await go('go-requests');
        expect(view()).toBe('requests');
        expect(card()).toBeNull();
    });

    it('Back to an admin page the member may no longer open keeps the toast and draws no card', async () => {
        h.gate.perms = new Set(['admin:access']);
        mount();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('go-admin');
        await go('go-requests');
        h.gate.perms = new Set();
        await back();
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toMatch(/couldn't open/i);
        expect(card()).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
    });
});

describe('ASKABLE_VIEWS', () => {
    const ctx = (held: readonly string[], on: boolean) => ({
        hasPermission: (p: string) => held.includes(p),
        isClient: false,
        features: Object.fromEntries(['operations', 'hr', 'academy', 'marketplace'].map((k) => [k, { enabled: on }])),
        governmentsEnabled: on,
    });

    it("each view's nav gate opens on its own nameable names alone, refuses without them, and its module's switch closes it", () => {
        for (const [v, target] of Object.entries(ASKABLE_VIEWS)) {
            expect(target.key, v).toBe(`view:${v}`);
            for (const name of target.names) expect(isHolderNameable(name), name).toBe(true);
            expect(canOpenView(v, ctx(target.names, true)), v).toBe(true);
            expect(canOpenView(v, ctx([], true)), v).toBe(false);
            expect(canOpenView(v, ctx(target.names, false)), v).toBe(false);
        }
    });
});

describe('?view=dashboard&arrange=1', () => {
    it('asks the home to open Arrange once; the bar drops the word', async () => {
        expect(parseAddress('?view=dashboard&arrange=1')).toMatchObject({ view: 'dashboard', arrange: true });
        expect(parseAddress('?view=operations&arrange=1').arrange).toBeUndefined();
        expect(formatAddress('/', { view: 'dashboard', arrange: true })).not.toMatch(/arrange/);
        setUrl('/?view=dashboard&arrange=1');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(takeHomeArrange()).toBe(true);
        expect(takeHomeArrange()).toBe(false);
    });
});

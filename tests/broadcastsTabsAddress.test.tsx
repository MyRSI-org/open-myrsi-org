import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// Broadcasts' two tabs are places; the emergency messages the bare `?view=broadcasts`, Notices `&tab=notices`. A reload
// keeps the tab; a switch is a history step; a tab reached by the keyboard replaces the entry; a message open is on the
// emergency messages. The keyboard and the pointer are driven on the view's own kit TabStrip (BroadcastsView under the real
// navigation and AddressableRecords), its halves' panels stubbed: what is pinned here is the tab and the address, not the
// panels.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>() },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => gate.perms.has(p) }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => 'broadcasts' }));
vi.mock('../contexts/AnnouncementsContext', () => ({
    useAnnouncements: () => ({ announcements: [], noticesUpMeta: null, noticesPastMeta: null, updateAnnouncement: vi.fn(), deleteAnnouncement: vi.fn(), setAnnouncements: vi.fn() }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openNoticeModal: vi.fn(), openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../components/views/broadcasts/eamReads', () => ({ fetchEamLogPage: async () => ({ entries: [], next: null, since: null }) }));
vi.mock('../components/views/broadcasts/BroadcastsNow', () => ({ default: () => <div data-testid="eam-now" /> }));
vi.mock('../components/views/broadcasts/NoticesNow', () => ({ default: () => <div data-testid="notices-now" /> }));
vi.mock('../components/views/broadcasts/PastNotices', () => ({ default: () => null }));
vi.mock('../components/views/broadcasts/EamDeliveryPanel', () => ({ default: () => <div data-testid="delivery" /> }));
vi.mock('../components/views/broadcasts/EamThreadPanel', () => ({ default: () => null }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import BroadcastsView from '../components/views/broadcasts/BroadcastsView';

const EAM_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="tab">{nav.broadcastsTab ?? 'eam'}</span>
            <span data-testid="eam">{nav.viewingEamId ?? 'none'}</span>
            <button type="button" onClick={() => nav.openBroadcasts('notices')}>notices-tab</button>
            <button type="button" onClick={() => nav.openBroadcasts(null)}>eam-tab</button>
            <button type="button" onClick={() => nav.viewEam(EAM_ID)}>open-eam</button>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);
/** The page as DashboardApp draws it: Broadcasts only while it is the view. */
function BroadcastsPage() {
    const { activeView } = useNavigation();
    return activeView === 'broadcasts' ? <BroadcastsView /> : null;
}
/** Home, then `to` arrived at as a step (a link): Back from the page lands on Home. */
const mountOn = async (to: string) => {
    setUrl('/?view=home');
    const settled = bootSettled();
    render(<NavigationProvider><AddressableRecords /><Probe /><BroadcastsPage /></NavigationProvider>);
    await settled();
    act(() => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); });
};
const mountOnBroadcasts = async () => {
    await mountOn('/?view=broadcasts');
    return screen.findByRole('tab', { name: 'Emergency messages' });
};
const shownTab = () => document.querySelector('[data-broadcasts-tab]')?.getAttribute('data-broadcasts-tab');
const text = (t: string) => screen.getByTestId(t).textContent;

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['admin:broadcast:eam', 'admin:config:notices']);
});

describe("Broadcasts' tabs in the address bar", () => {
    it('a reload keeps Notices; a switch is a step: Back returns to the previous tab, Forward to Notices again', async () => {
        setUrl('/?view=broadcasts&tab=notices');
        const settled = bootSettled();
        mount();
        await waitFor(() => expect(text('tab')).toBe('notices'));
        expect(text('view')).toBe('broadcasts');
        await settled();
        expect(here()).toBe('/?view=broadcasts&tab=notices');

        act(() => { screen.getByText('eam-tab').click(); });
        await waitFor(() => expect(here()).toBe('/?view=broadcasts'));
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('tab')).toBe('notices'));
        expect(here()).toBe('/?view=broadcasts&tab=notices');
        act(() => { window.history.forward(); });
        await waitFor(() => expect(text('tab')).toBe('eam'));
        expect(here()).toBe('/?view=broadcasts');
    });

    it('a message opened from Notices is on the emergency messages; Back returns to Notices', async () => {
        setUrl('/?view=broadcasts');
        const settled = bootSettled();
        mount();
        await waitFor(() => expect(text('view')).toBe('broadcasts'));
        await settled();
        act(() => { screen.getByText('notices-tab').click(); });
        await waitFor(() => expect(here()).toBe('/?view=broadcasts&tab=notices'));
        act(() => { screen.getByText('open-eam').click(); });
        await waitFor(() => expect(text('eam')).toBe(EAM_ID));
        expect(text('tab')).toBe('eam');
        await waitFor(() => expect(here()).not.toContain('tab=notices'));
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('tab')).toBe('notices'));
        expect(text('eam')).toBe('none');
    });

    it("a tab reached by the keyboard on the view's TabStrip replaces the entry: Notices in the address, Back leaves the page", async () => {
        const eamTab = await mountOnBroadcasts();
        expect(eamTab).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(eamTab, { key: 'ArrowRight' });
        await waitFor(() => expect(here()).toBe('/?view=broadcasts&tab=notices'));
        expect(screen.getByRole('tab', { name: 'Notices' })).toHaveAttribute('aria-selected', 'true');
        expect(shownTab()).toBe('notices');
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('view')).toBe('home'));
        expect(here()).toBe('/?view=home');
    });

    it("a tab pressed on the view's TabStrip is a step: Back returns to the emergency messages, then leaves the page", async () => {
        await mountOnBroadcasts();
        fireEvent.click(screen.getByRole('tab', { name: 'Notices' }));
        await waitFor(() => expect(here()).toBe('/?view=broadcasts&tab=notices'));
        expect(shownTab()).toBe('notices');
        act(() => { window.history.back(); });
        await waitFor(() => expect(here()).toBe('/?view=broadcasts'));
        expect(text('view')).toBe('broadcasts');
        await waitFor(() => expect(shownTab()).toBe('eam'));
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('view')).toBe('home'));
    });

    it('a message picked on the emergency messages: Back closes it on the bare view, Back again leaves the page', async () => {
        await mountOn('/?view=broadcasts');
        await waitFor(() => expect(text('view')).toBe('broadcasts'));
        act(() => { screen.getByText('open-eam').click(); });
        await waitFor(() => expect(here()).toBe(`/?view=broadcasts&eam=${EAM_ID}`));
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('eam')).toBe('none'));
        expect(here()).toBe('/?view=broadcasts');
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('view')).toBe('home'));
    });

    it('a sender only on a stale tab=notices entry is put right in place: Back leaves the page', async () => {
        gate.perms = new Set(['admin:broadcast:eam']);
        await mountOn('/?view=broadcasts&tab=notices');
        await waitFor(() => expect(here()).toBe('/?view=broadcasts'));
        expect(text('tab')).toBe('eam');
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('view')).toBe('home'));
        expect(here()).toBe('/?view=home');
    });
});

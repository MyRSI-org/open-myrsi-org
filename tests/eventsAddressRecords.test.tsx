import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// v16 Events EB: the address bar for Operations' Events tab and an event's page (components/layout/AddressableRecords.tsx),
// as DashboardApp mounts it. Read once after auth through the Operations gate (a viewer without it gets the notice and stays
// where they were); written back canonical; Back and Forward move between the board, the tab and the page.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), features: { operations: { enabled: true } } as Record<string, unknown> },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: {} }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => gate.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => undefined }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';

const ID = 'AAAAAAAA-0000-4000-8000-000000000001';
const id = ID.toLowerCase();
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="tab">{nav.opsTab ?? 'board'}</span>
            <span data-testid="event">{nav.selectedEventId ?? 'none'}</span>
            <button type="button" onClick={() => nav.openOperations('events')}>events-tab</button>
            <button type="button" onClick={() => nav.viewEvent(id)}>open-event</button>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);
const text = (t: string) => screen.getByTestId(t).textContent;

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['operations:view']);
    gate.features = { operations: { enabled: true } };
});

describe('Events in the address bar', () => {
    it('opens an event\'s page from its link and writes the address back canonical', async () => {
        setUrl(`/?view=event-detail&event=${ID}`);
        mount();
        await waitFor(() => expect(text('view')).toBe('event-detail'));
        expect(text('event')).toBe(id);
        await waitFor(() => expect(here()).toBe(`/?view=event-detail&event=${id}`));
    });

    it('a viewer the Operations gate refuses (no operations:view, or Operations off) is told and stays put', async () => {
        for (const refuse of [() => { gate.perms = new Set(); }, () => { gate.features = { operations: { enabled: false } }; }]) {
            addToast.mockReset();
            refuse();
            setUrl(`/?view=event-detail&event=${id}`);
            const { unmount } = mount();
            await waitFor(() => expect(addToast).toHaveBeenCalled());
            expect(text('view')).toBe('dashboard');
            expect(text('event')).toBe('none');
            unmount();
            gate.perms = new Set(['operations:view']);
            gate.features = { operations: { enabled: true } };
        }
    });

    it('opens Operations on the Events tab, and Back and Forward walk the board, the tab and an event', async () => {
        setUrl('/?view=operations&tab=events');
        const settled = bootSettled();
        mount();
        await waitFor(() => expect(text('tab')).toBe('events'));
        expect(text('view')).toBe('operations');
        await settled();
        expect(here()).toBe('/?view=operations&tab=events');
        act(() => { screen.getByText('open-event').click(); });
        await waitFor(() => expect(here()).toBe(`/?view=event-detail&event=${id}`));
        act(() => { window.history.back(); });
        await waitFor(() => expect(text('view')).toBe('operations'));
        expect(text('tab')).toBe('events');
        act(() => { window.history.forward(); });
        await waitFor(() => expect(text('view')).toBe('event-detail'));
        expect(text('event')).toBe(id);
    });
});

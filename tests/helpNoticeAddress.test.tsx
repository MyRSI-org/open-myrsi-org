import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// The drawn pieces left (2/2): a voicer's notice carries its card to the page, by the bell and by a push. Opened from the bell
// (hooks/useOpenNotificationLink.ts), `?view=whats-coming&card=<thread id>` opens What's coming and holds the card for it
// (lib/help/landing.ts); a pushed notice arrives as the boot address (components/layout/AddressableRecords.tsx) and holds it
// the same way; a link naming no card holds none. Driven through the real NavigationProvider and AddressableRecords.
// =============================================================================

const { addToast, fmt } = vi.hoisted(() => ({
    addToast: vi.fn(),
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn(), getStateSubset: () => new Promise(() => undefined) } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: () => false }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { landHelp, takeHelpLanding } from '../lib/help/landing';

const T1 = '70000000-0000-4000-8000-000000000001';
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{nav.activeView}</span>
            <button type="button" onClick={() => openLink(`?view=whats-coming&card=${T1}`)}>link-card</button>
            <button type="button" onClick={() => openLink('?view=changelog&line=help')}>link-line</button>
            <button type="button" onClick={() => openLink('whats-coming')}>link-board</button>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };

beforeEach(() => {
    landHelp(null);
    addToast.mockReset();
    setUrl('/');
});

describe("a voicer's notice carries its card to the page", () => {
    it('from the bell: What\'s coming opens and holds the card; the changelog holds the line', async () => {
        mount();
        await click('link-card');
        await waitFor(() => expect(where()).toBe('whats-coming'));
        expect(takeHelpLanding('whats-coming')).toBe(T1);
        await click('link-line');
        await waitFor(() => expect(where()).toBe('changelog'));
        expect(takeHelpLanding('changelog')).toBe('help');
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a link naming no card holds none, and clears one held', async () => {
        mount();
        landHelp(`?view=whats-coming&card=${T1}`);
        await click('link-board');
        await waitFor(() => expect(where()).toBe('whats-coming'));
        expect(takeHelpLanding('whats-coming')).toBeNull();
    });

    it('from a push: the boot address opens the page and holds the card', async () => {
        setUrl(`/?view=whats-coming&card=${T1}`);
        mount();
        await waitFor(() => expect(where()).toBe('whats-coming'));
        expect(takeHelpLanding('whats-coming')).toBe(T1);
    });
});

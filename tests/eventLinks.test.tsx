import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

// =============================================================================
// v16 Events EB: an event notice's link (lib/db/events.ts eventLink, `?view=event-detail&event=<uuid>`) and Open Events
// (`?view=operations&tab=events`, the release notice and the 16.0 changelog line) through the app's ONE link opener
// (hooks/useOpenNotificationLink.ts) with the REAL NavigationProvider: the event's page and the Events tab, each behind the
// Operations gate, never the request fetch and never the board.
// =============================================================================

const h = vi.hoisted(() => ({
    addToast: vi.fn(),
    getServiceRequest: vi.fn(),
    perms: new Set<string>(),
    features: {} as Record<string, { enabled?: boolean }>,
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest, getOperation: vi.fn(), getStateSubset: () => new Promise(() => undefined) } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: h.features, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const { useOpenNotificationLink, LINK_REFUSED_MESSAGE } = await import('../hooks/useOpenNotificationLink');

const EV = 'aaaaaaaa-0000-4000-8000-000000000001';

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}|${nav.selectedEventId ?? ''}|${nav.opsTab ?? ''}`}</span>
            <button type="button" onClick={() => openLink(`?view=event-detail&event=${EV}`)}>event-notice</button>
            <button type="button" onClick={() => openLink('?view=operations&tab=events')}>open-events</button>
            <button type="button" onClick={() => openLink('?view=operations')}>open-board</button>
        </div>
    );
}

const where = () => screen.getByTestId('where').textContent;
const press = async (name: string) => {
    await act(async () => { screen.getByText(name).click(); });
    await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
    h.addToast.mockReset();
    h.getServiceRequest.mockReset();
    h.getServiceRequest.mockResolvedValue(null);
    h.perms = new Set(['operations:view']);
    h.features = { operations: { enabled: true } };
});

describe('an event notice opens the event\'s page', () => {
    it('event-detail on the event named, never the request fetch, no refusal', async () => {
        render(<NavigationProvider><Probe /></NavigationProvider>);
        await press('event-notice');
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(where()).toBe(`event-detail|${EV}|`);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('without operations:view, or with Operations off: refused in words, nothing opened, nothing fetched', async () => {
        for (const world of [{ perms: new Set<string>(), features: { operations: { enabled: true } } }, { perms: new Set(['operations:view']), features: { operations: { enabled: false } } }]) {
            h.perms = world.perms;
            h.features = world.features;
            h.addToast.mockReset();
            const { unmount } = render(<NavigationProvider><Probe /></NavigationProvider>);
            const before = where();
            await press('event-notice');
            expect(where()).toBe(before);
            expect(h.getServiceRequest).not.toHaveBeenCalled();
            expect(h.addToast).toHaveBeenCalledWith(LINK_REFUSED_MESSAGE, null, '', { variant: 'warning' });
            unmount();
        }
    });
});

describe('Open Events opens the Events tab', () => {
    it('?view=operations&tab=events lands on Operations › Events, and a bare Operations address on the board', async () => {
        render(<NavigationProvider><Probe /></NavigationProvider>);
        await press('open-events');
        expect(where()).toBe('operations||events');
        await press('open-board');
        expect(where()).toBe('operations||');
    });

    it('without operations:view: refused in words, nothing opened', async () => {
        h.perms = new Set();
        render(<NavigationProvider><Probe /></NavigationProvider>);
        const before = where();
        await press('open-events');
        expect(where()).toBe(before);
        expect(h.addToast).toHaveBeenCalledWith(LINK_REFUSED_MESSAGE, null, '', { variant: 'warning' });
    });
});

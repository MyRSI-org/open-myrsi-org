import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Needs you's row for the watch gap
// =============================================================================
// The gap is a spine action row linked to the cover at its week (`coverLink`). Driven through the REAL feed hook
// (useActionRequired), the REAL rail, the REAL notice opener and the REAL NavigationProvider:
//   - the row is on the rail as owed work, in the Operations and duty tile, never naming the holder;
//   - its open control opens Personnel on the Cover tab at the slot's week (and marks it read);
//   - resolved (somebody took it), it is no longer owed;
//   - a viewer who may not open Personnel is refused with the view notice, and nothing is opened.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['request:dispatch', 'user:view:roster']),
    notifications: [] as unknown[],
    markRead: vi.fn(async (_ids: number[]) => {}),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {}, clientRoleId: 1 }, rpcAction: async () => [] }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Dispatcher', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({
        notifications: h.notifications, unreadCount: 0, openActionCount: null, loaded: true,
        markRead: h.markRead, deleteNotification: async () => {},
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const { useActionRequired } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');
const { NeedsYouRailView } = await import('../components/views/home/NeedsYouRail');
const { coverLink } = await import('../lib/db/dutyWatches');

const SLOT_START = '2026-10-29T19:00:00.000Z';
const gapRow = (over: Record<string, unknown> = {}) => ({
    id: 41, organizationId: 'org-1', userId: 5, type: 'duty_watch_gap', title: 'A watch needs cover', body: null,
    link: coverLink(SLOT_START), metadata: null, kind: 'action', category: 'ops_duty', source: 'duty_watch', sourceId: 'w-9',
    voice: null, resolvedAt: null, resolvedBy: null, createdAt: '2026-10-20T08:00:00.000Z', readAt: null, recipients: 3, ...over,
});

function Rail() {
    const nav = useNavigation();
    const { needsYou } = useActionRequired();
    return (
        <>
            <span data-testid="where">{`${nav.activeView}:${nav.rosterTab ?? ''}:${nav.rosterWeek ?? ''}`}</span>
            <NeedsYouRailView items={needsYou} />
        </>
    );
}
const where = () => screen.getByTestId('where').textContent;
const rail = () => screen.getByRole('region', { name: 'Needs you' });

beforeEach(() => {
    window.history.replaceState({}, '', '/');
    h.perms = new Set(['request:dispatch', 'user:view:roster']);
    h.notifications = [gapRow()];
    h.markRead.mockClear();
    h.addToast.mockReset();
});
afterEach(cleanup);

describe('the gap on the keeper\'s rail', () => {
    it('is owed work in the Operations and duty tile, and never names the holder', () => {
        render(<NavigationProvider><ActionRequiredProvider><Rail /></ActionRequiredProvider></NavigationProvider>);
        const row = within(rail()).getByRole('listitem');
        expect(row).toHaveTextContent('A watch needs cover');
        expect(row).toHaveTextContent('3 people can do this · nobody has yet');
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent('1');
    });

    it('opens Personnel on the Cover tab at the slot\'s week, and marks the row read', async () => {
        render(<NavigationProvider><ActionRequiredProvider><Rail /></ActionRequiredProvider></NavigationProvider>);
        expect(where()).not.toMatch(/^roster/);
        await act(async () => { within(rail()).getByRole('button', { name: /open/i }).click(); });
        // The week is named by the slot's start instant; the roster opens the week it falls in for the viewer.
        expect(where()).toBe('roster:cover:2026-10-29T1900Z');
        expect(h.markRead).toHaveBeenCalledWith([41]);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('resolved (somebody took the slot), it is no longer owed', () => {
        h.notifications = [gapRow({ resolvedAt: '2026-10-20T09:00:00.000Z', resolvedBy: { by: 'user', name: 'K. Osei' } })];
        render(<NavigationProvider><ActionRequiredProvider><Rail /></ActionRequiredProvider></NavigationProvider>);
        expect(within(rail()).queryByRole('listitem')).toBeNull();
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent('0');
    });

    it('a viewer who may not open Personnel is refused with the view notice, and nothing is opened', async () => {
        h.perms = new Set(['request:dispatch']);
        render(<NavigationProvider><ActionRequiredProvider><Rail /></ActionRequiredProvider></NavigationProvider>);
        const before = where();
        await act(async () => { within(rail()).getByRole('button', { name: /open/i }).click(); });
        expect(where()).toBe(before);
        expect(h.addToast).toHaveBeenCalledTimes(1);
    });
});

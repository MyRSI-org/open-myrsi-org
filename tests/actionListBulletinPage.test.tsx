import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

// =============================================================================
// The action list's hostile bulletin opens Intelligence's Bulletins page (`openIntel('bulletins')`, the address
// `?view=intel&page=bulletins`), never the v15 bulletin window (BulletinDetailModal and NavigationContext's
// selectedBulletin are gone). Driven through the real feed; the contexts are fakes.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: ['intel:view'] as string[],
    bulletins: [] as unknown[],
    nav: {
        setActiveView: vi.fn(),
        viewRequestDetails: vi.fn(),
        openIntel: vi.fn(),
        openPeopleOps: vi.fn(),
        openGovernment: vi.fn(),
    },
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {}, clientRoleId: 1 }, rpcAction: async () => [] }),
}));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: h.bulletins }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member', roleId: 4 }, hasPermission: (p: string) => h.perms.includes(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ activeView: 'dashboard', ...h.nav }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({ notifications: [], unreadCount: 0, openActionCount: null, loaded: true, markRead: async () => {}, deleteNotification: async () => {} }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => () => {} }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('no read'); } } }));

const { useActionRequired } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');

const hostile = (id: string) => ({
    id, organizationId: 'org', title: 'Ninetails convoy at Yela belt', body: 'Three Cutlasses', threatLevel: 'Critical', location: null,
    durationMinutes: 60, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), classificationLevel: 0, limitingMarkers: [],
    createdById: 7, createdAt: new Date(Date.now() - 60_000).toISOString(),
});

beforeEach(() => {
    h.perms = ['intel:view'];
    h.bulletins = [hostile('b1')];
    for (const fn of Object.values(h.nav)) fn.mockClear();
});

describe("the action list's hostile bulletin", () => {
    it("opens Intelligence's Bulletins page, and nothing else", async () => {
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(result.current.loaded).toBe(true));
        const item = result.current.happened.find((i) => i.key === 'c-bulletin-b1');
        expect(item?.title).toBe('Hostile bulletin');
        expect(item?.classified).toBe(true);
        act(() => { item?.open(); });
        expect(h.nav.openIntel).toHaveBeenCalledTimes(1);
        expect(h.nav.openIntel).toHaveBeenCalledWith('bulletins');
        expect(h.nav.setActiveView).not.toHaveBeenCalled();
    });

    it('opens the Bulletins page even when the live list has moved on since the item was drawn', async () => {
        const { result, rerender } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(result.current.loaded).toBe(true));
        const item = result.current.happened.find((i) => i.key === 'c-bulletin-b1');
        h.bulletins = [];
        rerender();
        act(() => { item?.open(); });
        expect(h.nav.openIntel).toHaveBeenCalledWith('bulletins');
    });

    it('is no item at all for a reader without intel:view', async () => {
        h.perms = [];
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(result.current.loaded).toBe(true));
        expect(result.current.happened.find((i) => i.key === 'c-bulletin-b1')).toBeUndefined();
    });
});

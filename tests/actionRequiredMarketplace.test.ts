// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { PersistentNotification } from '../types';

// =============================================================================
// The action-required badge counts the Marketplace's OWED ROWS
// =============================================================================
// The v15 computed item ("Contract awaiting your response", read off `marketplace:my_contracts`) counted the same offer a
// second time; it is gone, and the hook never asks v15's read. Driven through the real hook.

const h = vi.hoisted(() => ({
    rows: [] as unknown[],
    rpc: vi.fn(async () => [] as unknown),
    perms: ['marketplace:view', 'marketplace:contract'] as string[],
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: { marketplace: { enabled: true } }, clientRoleId: 1 }, rpcAction: h.rpc }),
}));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member', roleId: 4 }, hasPermission: (p: string) => h.perms.includes(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {}, openPeopleOps: () => {}, openGovernment: () => {}, openAlliances: () => {} }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({ notifications: h.rows, unreadCount: 0, openActionCount: null, loaded: true, markRead: async () => {}, deleteNotification: async () => {} }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => () => {} }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('no read'); } } }));

const { useActionRequired } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');

const row = (id: number, over: Partial<PersistentNotification> = {}): PersistentNotification => ({
    id, type: 'marketplace_offer', title: 'An offer is waiting', body: '', link: 'marketplace', metadata: {}, readAt: null,
    createdAt: '2026-10-26T10:00:00Z', kind: 'action', category: 'trade', source: 'marketplace', sourceId: `contract:${id}`,
    resolvedAt: null, resolvedBy: null, voice: null, recipients: 1, ...over,
});

beforeEach(() => {
    h.rows = [];
    h.rpc.mockClear();
    h.perms = ['marketplace:view', 'marketplace:contract'];
});

describe('the badge counts the owed rows', () => {
    it('an offer and a confirmation owed are counted once each, from the spine; a resolved one is not', async () => {
        h.rows = [
            row(1),
            row(2, { type: 'marketplace_confirm', title: 'Confirm what arrived' }),
            row(3, { resolvedAt: '2026-10-26T11:00:00Z', resolvedBy: { by: 'system', reason: 'system:expired' } }),
        ];
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(result.current.loaded).toBe(true));
        expect(result.current.openActionCount).toBe(2);
        expect(result.current.needsYou.filter((i) => i.origin === 'spine' && i.kind === 'action').map((i) => i.title))
            .toEqual(['An offer is waiting', 'Confirm what arrived']);
    });

    it('no computed Marketplace item, and v15\'s my_contracts is never asked: an offer is never counted twice', async () => {
        h.rows = [row(1)];
        h.rpc.mockImplementation(async () => [{ id: 'c1', status: 'proposed', sellerId: 5, buyerId: 9, proposedById: 9, title: 'Quantanium run' }]);
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(result.current.loaded).toBe(true));
        await new Promise((r) => setTimeout(r, 0));
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:my_contracts', expect.anything());
        expect(result.current.needsYou.filter((i) => i.origin === 'computed')).toEqual([]);
        expect(result.current.openActionCount).toBe(1);
    });
});

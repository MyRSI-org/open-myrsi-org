import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// =============================================================================
// useActionRequired's HR items became ONE computed People Ops item
// =============================================================================
// The v15 items (unassigned applications, cases assigned to you, your applications in progress) read the v15 bundle.
// Now ONE item, computed from `people_needs_you` (every band the member's own): it counts what the spine does not
// already carry (the member's interviews, the cases they hold, the unclaimed cases a caseworker may claim; the owed rows
// ARE spine rows, already on the badge, so never twice), opens Action required, and is absent while People Ops is off, for a
// Client, without hr:view, and when the read failed (never a count it cannot vouch for). Driven through the real hook.

const h = vi.hoisted(() => ({
    perms: [] as string[],
    features: {} as Record<string, unknown>,
    roleId: 4,
    needs: (() => ({})) as () => unknown,
    reads: [] as string[],
    openPeopleOps: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: h.features, clientRoleId: 1 }, rpcAction: async () => [] }),
}));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member', roleId: h.roleId }, hasPermission: (p: string) => h.perms.includes(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {}, openPeopleOps: h.openPeopleOps }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({ notifications: [], unreadCount: 0, openActionCount: null, loaded: true, markRead: async () => {}, deleteNotification: async () => {} }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => () => {} }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (subset !== 'people_needs_you&view=home') throw new Error(`no read for ${subset}`);
            return h.needs();
        },
    },
}));

const { useActionRequired } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');

const NOW = Date.now();
const band = (rows: unknown[], more = false) => ({ rows, meta: null, more });
const interview = (id: string) => ({ id, withheld: false, applicationId: `c-${id}`, candidateName: 'Cand', scheduledAt: new Date(NOW + 86_400_000).toISOString(), completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 5, panelIds: [] });
const owedRow = (id: number) => ({ id, type: 'hr_case_owed', title: 'Owed', body: '', link: null, createdAt: new Date(NOW).toISOString(), source: 'hr_case', sourceId: 'x' });
const answer = (over: { owed?: unknown[]; interviews?: unknown[] } = {}) => ({
    peopleNeedsYou: { owed: band(over.owed ?? []), interviews: band(over.interviews ?? []), owned: null, unclaimed: null, month: null },
});
const peopleItem = (r: { current: ReturnType<typeof useActionRequired> }) => r.current.needsYou.find((i) => i.title.includes('People Ops'));

beforeEach(() => {
    h.perms = ['hr:view'];
    h.features = {};
    h.roleId = 4;
    h.reads = [];
    h.openPeopleOps.mockReset();
    h.needs = () => answer({ interviews: [interview('i1'), interview('i2')], owed: [owedRow(1), owedRow(2), owedRow(3)] });
});

describe('the one People Ops item', () => {
    it('counts what the spine does not carry (never the owed rows twice) and opens Action required', async () => {
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        await waitFor(() => expect(peopleItem(result)).toBeDefined());
        const item = peopleItem(result)!;
        expect(item.title).toBe('2 pending in People Ops');
        expect(result.current.needsYou.filter((i) => /application|caseload|assigned to you/i.test(i.title))).toEqual([]);
        act(() => item.open());
        expect(h.openPeopleOps).toHaveBeenCalledWith('needs-you', { tab: 'overview' });
    });

    it('absent while People Ops is off, for a Client, without hr:view, and when the read failed', async () => {
        for (const setup of [
            () => { h.features = { hr: { enabled: false } }; },
            () => { h.roleId = 1; },
            () => { h.perms = []; },
            () => { h.needs = () => { throw new Error('down'); }; },
        ]) {
            h.perms = ['hr:view']; h.features = {}; h.roleId = 4; h.reads = [];
            h.needs = () => answer({ interviews: [interview('i1')] });
            setup();
            const { result, unmount } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
            await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
            expect(peopleItem(result)).toBeUndefined();
            unmount();
        }
    });
});

// Who reads it (their id, role and permissions), the org's switches, the navigation it calls and the credits read. Each test
// file mocks the contexts through these factories, so they all read the one `cl` below.
import { vi } from 'vitest';

export const CLIENT_ROLE = 9;

export const cl = {
    user: { id: 5, roleId: 2 } as { id: number; roleId: number } | null,
    perms: new Set<string>(),
    features: {} as Record<string, { enabled?: boolean }>,
    governmentOn: false,
    setActiveView: vi.fn(),
    openConsole: vi.fn(),
    openOperations: vi.fn(),
    getStateSubset: vi.fn<(subset: string) => Promise<unknown>>(async () => ({ changelogCredits: [] })),
};

export function resetChangelogWorld(): void {
    cl.user = { id: 5, roleId: 2 };
    cl.perms = new Set();
    cl.features = {};
    cl.governmentOn = false;
    cl.setActiveView.mockReset();
    cl.openConsole.mockReset();
    cl.openOperations.mockReset();
    cl.getStateSubset.mockReset();
    cl.getStateSubset.mockResolvedValue({ changelogCredits: [] });
    try { window.localStorage.clear(); } catch { /* none */ }
}

const fmt = Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });

// One function for the session's life, as the real one is (SessionContext's useCallback): the page's memoised parts hold.
const hasPermission = (p: string) => cl.perms.has(p);

export const authMock = () => ({
    useAuth: () => ({ currentUser: cl.user, hasPermission }),
    useFormatDate: () => fmt,
});
export const dataMock = () => ({ useData: () => ({ orgMeta: { clientRoleId: CLIENT_ROLE, features: cl.features } }) });
export const navMock = () => ({ useNavigation: () => ({ setActiveView: cl.setActiveView, openConsole: cl.openConsole, openOperations: cl.openOperations }) });
export const govMock = () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: cl.governmentOn } }) });
export const configMock = () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: async () => {} }) });
export const apiMock = () => ({ default: { getStateSubset: (subset: string) => cl.getStateSubset(subset) } });

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// The leaderboard is removed, and the personnel views route
// =============================================================================
// The leaderboard ranked members by money earned and listed their failed jobs. What is pinned,
// behaviourally.
//   - the ONE module registry no longer knows it (so the founder wizard cannot offer it, Admin ›
//     Modules draws no card for it, and the features write allowlist refuses its switch);
//   - no navigation item gates or names it, and a stale `features.leaderboard` in an org's JSONB
//     decides nothing;
//   - the view itself is gone: DashboardApp's switch sends the old key home, and the file is gone;
//   - `me` → the member's own surface, `member-record` → the record view, `profile` (and a
//     member landing on `account`) → Settings on its own frame.
//   - and `needs-you` → the Needs-you page, for a member and for a Client (the switch's own case, never home).
// The route half mounts the REAL AppContent against mocked contexts and stub surfaces — the
// dashboardGates harness, with the active view driven per case.

const h = vi.hoisted(() => ({
    activeView: 'dashboard',
    perms: new Set<string>(),
    isClient: false,
    setActiveView: vi.fn(),
}));
const { passthrough, stubEl, nothing } = vi.hoisted(() => ({
    passthrough: (name: string) => ({ [name]: ({ children }: { children: unknown }) => children }),
    stubEl: (testid: string, attrs?: (p: Record<string, unknown>) => Record<string, string | undefined>) => ({
        default: (p: Record<string, unknown>) => React.createElement('div', { 'data-testid': testid, ...(attrs ? attrs(p) : {}) }),
    }),
    nothing: () => ({ default: () => null }),
}));

vi.mock('../contexts/AuthContext', () => ({
    ...passthrough('AuthProvider'),
    useAuth: () => ({
        currentUser: { id: 7, name: 'mira.vaunt', avatarUrl: '', role: h.isClient ? 'Client' : 'Member', rsiHandle: 'MiraVaunt', organizationId: 'org-1' },
        pendingUser: null, isLoadingAuth: false, isInitialized: true, needsSetup: false, authError: null, clearAuthError: vi.fn(),
        handleLogin: vi.fn(), config: {}, orgNotFound: false, banNotice: null, slug: 'lyra',
        hasPermission: (p: string) => h.perms.has(p), subscribeToPush: vi.fn(), isPushActive: true,
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    ...passthrough('DataProvider'),
    defaultIconUrl: '/media/cross-swords.png',
    useData: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' }, openGraphConfig: {}, hydratedServiceRequests: [],
        notifyDbConnected: vi.fn(), platformSettings: undefined, deleteBulletin: vi.fn(),
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ ...passthrough('ConfigProvider'), useConfig: () => ({ themeConfig: { enabled: false }, orgSuspended: false, setupState: null }) }));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/UIContext', async () => (await import('./helpers/uiContextMock')).uiContextMock(() => ({
    activeView: h.activeView, setActiveView: h.setActiveView,
    isMobileSidebarOpen: false, setIsMobileSidebarOpen: vi.fn(), isSidebarCollapsed: false, setIsSidebarCollapsed: vi.fn(),
    toasts: [], removeToast: vi.fn(), addToast: vi.fn(),
    operationAlert: null, setOperationAlert: vi.fn(), volume: 1,
    openModal: vi.fn(), viewRequestDetails: vi.fn(),
    confirmState: { isOpen: false, options: {} }, closeConfirm: vi.fn(), confirm: vi.fn(),
    viewDossier: vi.fn(),
    selectedRequest: null, selectedBulletin: null, isRadioOpen: false,
})));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: undefined, governmentsEnabled: false }),
}));
for (const [path, name] of [
    ['DataCoreContext', 'DataCoreProvider'], ['MembersContext', 'MembersProvider'], ['OperationsContext', 'OperationsProvider'],
    ['HRContext', 'HRProvider'], ['WarehouseContext', 'WarehouseProvider'],
    ['FleetContext', 'FleetProvider'], ['GovernmentContext', 'GovernmentProvider'],
    ['RequestsContext', 'RequestsProvider'], ['AnnouncementsContext', 'AnnouncementsProvider'], ['FinancesContext', 'FinancesProvider'],
    ['QuartermasterContext', 'QuartermasterProvider'], ['RadioContext', 'RadioProvider'], ['SearchContext', 'SearchProvider'],
    ['PersistentNotificationsContext', 'PersistentNotificationsProvider'], ['HIDPTTContext', 'HIDPTTProvider'],
] as const) {
    vi.doMock(`../contexts/${path}`, () => passthrough(name));
}
vi.mock('../components/shared/BootSplash', () => stubEl('boot-splash'));
vi.mock('../components/layout/Sidebar', () => stubEl('dashboard-tree'));
// Direction A: a Client's shell is the org's top bar in place of the sidebar; the same mark says the tree mounted.
vi.mock('../components/layout/ClientTopBar', () => stubEl('dashboard-tree'));
vi.mock('../components/views/operations/DashboardView', () => stubEl('member-home'));
vi.mock('../components/views/client/ClientHomeView', () => stubEl('client-home'));
vi.mock('../components/views/client/ClientFooter', () => stubEl('client-footer'));
vi.mock('../components/views/client/ClientAccountView', () => stubEl('client-account'));
vi.mock('../components/views/personnel/record/MeView', () => stubEl('me-view'));
vi.mock('../components/views/personnel/record/MemberRecordView', () => stubEl('member-record-view'));
vi.mock('../components/views/personnel/SettingsTab', () => stubEl('settings-tab', (p) => ({ 'data-standalone': p.standalone ? 'true' : 'false' })));
// The Needs-you page, as a stub that says it mounted (tests/needsYouPage.test.tsx renders the page).
vi.mock('../components/views/needsYou/NeedsYouPage', () => stubEl('needs-you-page'));
vi.mock('../components/layout/Header', nothing);
vi.mock('../components/layout/AddressableRecords', nothing);
vi.mock('../components/layout/JumpTo', nothing);
// Jump to's sources wrap it; here they pass their children through.
vi.mock('../components/layout/JumpToSources', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/layout/TenantSurface', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/shared/ui/surface/Toast', nothing);
vi.mock('../components/shared/OnlyCitizensOverlay', nothing);
vi.mock('../components/ui/PlatformNoticeSlot', nothing);
vi.mock('../components/ui/OrgCapEnforcementOverlay', nothing);
vi.mock('../components/ui/RadioOverlay', nothing);
vi.mock('../components/ui/RadioWidget', nothing);
vi.mock('../components/utility/NotificationListener', nothing);
vi.mock('../components/utility/DeployUpdateBanner', nothing);
vi.mock('../components/modals/ConfirmDialog', nothing);
vi.mock('../components/modals/CreateRequestModal', nothing);
vi.mock('../components/modals/CompleteRequestModal', nothing);
vi.mock('../components/modals/AddResponderModal', nothing);
vi.mock('../components/modals/CreateAdHocRequestModal', nothing);
vi.mock('../components/modals/UpdateRequestModal', nothing);
vi.mock('../components/modals/UnitModal', nothing);
vi.mock('../components/modals/NoticeModal', nothing);
vi.mock('../components/modals/RateRequestModal', nothing);
// The emergency message's surfaces render nothing here (tests/dashboardGates.test.tsx pins their mounts).
vi.mock('../contexts/EamContext', () => passthrough('EamProvider'));
vi.mock('../components/eam/EamBandStack', nothing);
vi.mock('../components/eam/EamTakeover', nothing);
vi.mock('../components/eam/EamMessageCard', nothing);
vi.mock('../components/eam/EamComposer', nothing);
vi.mock('../components/views/broadcasts/BroadcastsView', nothing);
vi.mock('../components/modals/OperationAlertModal', nothing);
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));

const { AppContent } = await import('../DashboardApp');
const { MODULES, FEATURE_MODULE_KEYS, moduleSpec } = await import('../lib/modules');
const { ALL_NAV_ITEMS, visibleNav, labelForView } = await import('../lib/navManifest');
const { GATED_VIEWS } = await import('../lib/viewGates');
const { RELEASE_NOTICE_TAGS } = await import('../lib/releaseNotices');

beforeEach(() => {
    h.activeView = 'dashboard';
    h.perms = new Set(['user:toggle_duty', 'user:view:roster']);
    h.isClient = false;
    h.setActiveView.mockReset();
    window.history.replaceState({}, '', '/');
});
afterEach(cleanup);

describe('the leaderboard is gone from every place that offered it', () => {
    it('the module registry no longer knows it (no wizard offer, no Modules card, no writable switch, no release tag)', () => {
        expect(MODULES.map((m) => m.key)).not.toContain('leaderboard');
        expect(moduleSpec('leaderboard')).toBeUndefined();
        expect(FEATURE_MODULE_KEYS).not.toContain('leaderboard');
        expect(MODULES.some((m) => m.nav === 'leaderboard')).toBe(false);
        expect(Object.keys(RELEASE_NOTICE_TAGS)).not.toContain('leaderboard');
    });

    it('no navigation item gates or names it, whatever the features blob says', () => {
        expect(ALL_NAV_ITEMS.some((i) => i.view === 'leaderboard' || (i.alsoActive ?? []).includes('leaderboard'))).toBe(false);
        expect(GATED_VIEWS).not.toContain('leaderboard');
        expect(labelForView('leaderboard')).toBeNull();
        for (const enabled of [true, false, undefined]) {
            const nav = visibleNav({ hasPermission: () => true, isClient: false, features: { leaderboard: { enabled } }, governmentsEnabled: true });
            expect(nav.groups.flatMap((g) => g.items.map((i) => i.label))).not.toContain('Leaderboard');
        }
    });

    it('the view is gone: the old key lands on the home, and its file no longer exists', async () => {
        h.activeView = 'leaderboard';
        render(<AppContent />);
        expect(await screen.findByTestId('member-home')).toBeInTheDocument();
        expect(existsSync(join(__dirname, '..', 'components', 'views', 'personnel', 'LeaderboardView.tsx'))).toBe(false);
    });
});

describe('DashboardApp routes the personnel views', () => {
    it('`me` → the member\'s own surface', async () => {
        h.activeView = 'me';
        render(<AppContent />);
        expect(await screen.findByTestId('me-view')).toBeInTheDocument();
    });

    it('`member-record` → the record view (behind the roster gate)', async () => {
        h.activeView = 'member-record';
        render(<AppContent />);
        expect(await screen.findByTestId('member-record-view')).toBeInTheDocument();
    });

    it('`profile` → Settings on its own frame; a member landing on `account` gets the same', async () => {
        h.activeView = 'profile';
        render(<AppContent />);
        expect(await screen.findByTestId('settings-tab')).toHaveAttribute('data-standalone', 'true');
        cleanup();
        h.activeView = 'account';
        render(<AppContent />);
        expect(await screen.findByTestId('settings-tab')).toHaveAttribute('data-standalone', 'true');
    });

    it('a Client never reaches `me` or a member record (their account is the client app\'s), and keeps Settings at `profile`', async () => {
        h.isClient = true;
        h.perms = new Set();
        h.activeView = 'me';
        render(<AppContent />);
        expect(await screen.findByTestId('client-home')).toBeInTheDocument();
        expect(screen.queryByTestId('me-view')).toBeNull();
        cleanup();
        h.activeView = 'profile';
        render(<AppContent />);
        expect(await screen.findByTestId('settings-tab')).toHaveAttribute('data-standalone', 'true');
    });
});

describe('DashboardApp routes the Needs-you page', () => {
    it('`needs-you` mounts the page for a member holding nothing, never the home', async () => {
        h.perms = new Set();
        h.activeView = 'needs-you';
        render(<AppContent />);
        expect(await screen.findByTestId('needs-you-page')).toBeInTheDocument();
        expect(screen.queryByTestId('member-home')).toBeNull();
    });

    it('a Client reaches it too (CLIENT_EXTRA_VIEWS), never sent to the client home', async () => {
        h.isClient = true;
        h.perms = new Set();
        h.activeView = 'needs-you';
        render(<AppContent />);
        expect(await screen.findByTestId('needs-you-page')).toBeInTheDocument();
        expect(screen.queryByTestId('client-home')).toBeNull();
    });
});

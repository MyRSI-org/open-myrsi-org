import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { MaintenanceBoot, MaintenanceBootAnswer } from '../types';
import { HOUSE_HEAD_ICON_LINKS } from '../lib/pwaIcons';

// =============================================================================
// Platform maintenance, gated on the SERVER's answer and spoken in the platform's voice. The old gate was
// `currentUser?.role !== 'Admin'`, and `role` is derived from admin:access — a seeded Dispatcher default — while the
// server's bypass (lib/maintenanceAdmin.ts) is tier 4 by role id. So a Dispatcher booted a full dashboard during
// maintenance and every read and write 503'd. The gate now reads the boot's `maintenance.bypass`.
//
// The REAL AppContent against mocked contexts and stub surfaces (the tests/dashboardGates.test.tsx harness), the REAL
// PlatformDownScreen: which surface mounts for each boot shape, and what the screen says.
// =============================================================================

type Viewer = { id: number; name: string; avatarUrl: string; role: string; rsiHandle: string; organizationId: string; permissions?: string[] };

const h = vi.hoisted(() => ({
    currentUser: null as Viewer | null,
    perms: new Set<string>(),
    platformSettings: undefined as undefined | { maintenance_mode?: boolean; maintenance_message?: string },
    maintenance: null as MaintenanceBoot | MaintenanceBootAnswer | null,
    branding: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' } as { name: string; iconUrl?: string },
}));

const { passthrough, stubEl, nothing } = vi.hoisted(() => ({
    passthrough: (name: string) => ({ [name]: ({ children }: { children: unknown }) => children }),
    stubEl: (testid: string) => ({ default: () => React.createElement('div', { 'data-testid': testid }) }),
    nothing: () => ({ default: () => null }),
}));

vi.mock('../contexts/AuthContext', () => ({
    ...passthrough('AuthProvider'),
    useAuth: () => ({
        currentUser: h.currentUser, pendingUser: null, isLoadingAuth: false, isInitialized: true, needsSetup: false,
        authError: null, clearAuthError: vi.fn(), handleLogin: vi.fn(), config: {}, orgNotFound: false, banNotice: null,
        slug: 'lyra', hasPermission: (p: string) => h.perms.has(p), subscribeToPush: vi.fn(), isPushActive: true,
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    ...passthrough('DataProvider'),
    defaultIconUrl: '/media/cross-swords.png',
    useData: () => ({
        brandingConfig: h.branding, openGraphConfig: {}, hydratedServiceRequests: [], notifyDbConnected: vi.fn(),
        platformSettings: h.platformSettings, deleteBulletin: vi.fn(),
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    ...passthrough('ConfigProvider'),
    useConfig: () => ({ themeConfig: { enabled: false }, orgSuspended: false, setupState: null, maintenance: h.maintenance }),
}));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/UIContext', async () => (await import('./helpers/uiContextMock')).uiContextMock(() => ({
    activeView: 'dashboard', setActiveView: vi.fn(), isMobileSidebarOpen: false, setIsMobileSidebarOpen: vi.fn(),
    isSidebarCollapsed: false, setIsSidebarCollapsed: vi.fn(), toasts: [], removeToast: vi.fn(), addToast: vi.fn(),
    operationAlert: null, setOperationAlert: vi.fn(), volume: 1, isIssueEamModalOpen: false, setIsIssueEamModalOpen: vi.fn(),
    openModal: vi.fn(), viewRequestDetails: vi.fn(), confirmState: { isOpen: false, options: {} }, closeConfirm: vi.fn(), confirm: vi.fn(),
    viewDossier: vi.fn(),
    selectedRequest: null, selectedBulletin: null, isRadioOpen: false,
})));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: undefined, governmentsEnabled: false }),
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
vi.mock('../components/public/OrgPublicPage', () => stubEl('door'));
vi.mock('../components/views/onboarding/OnboardingWizard', () => stubEl('onboarding-wizard'));
vi.mock('../components/views/onboarding/HandleChangeJourney', () => stubEl('handle-change-journey'));
vi.mock('../components/views/onboarding/setup/SetupWizard', () => stubEl('setup-wizard'));
vi.mock('../components/layout/Sidebar', () => stubEl('dashboard-tree'));
vi.mock('../components/views/operations/DashboardView', () => stubEl('member-home'));
vi.mock('../components/views/client/ClientHomeView', () => stubEl('client-home'));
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
vi.mock('../contexts/EamContext', () => passthrough('EamProvider'));
vi.mock('../components/eam/EamBandStack', nothing);
vi.mock('../components/eam/EamTakeover', nothing);
vi.mock('../components/eam/EamMessageCard', nothing);
vi.mock('../components/eam/EamComposer', nothing);
vi.mock('../components/views/broadcasts/BroadcastsView', nothing);
vi.mock('../components/modals/OperationAlertModal', nothing);
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => null }));

const { AppContent } = await import('../DashboardApp');
const { PLATFORM_DOWN_FALLBACK } = await import('../components/ui/PlatformDownScreen');

/**
 * A seeded Dispatcher, as the boot hands them over: the derived tier reads `Admin` (admin:access is a seeded Dispatcher
 * default), the permission is there — and the server's maintenance answer says they do not pass.
 */
const dispatcher = (): Viewer => ({
    id: 7, name: 'mira.vaunt', avatarUrl: '', role: 'Admin', rsiHandle: 'MiraVaunt', organizationId: 'org-1',
    permissions: ['admin:access', 'request:dispatch'],
});
const ON = { maintenance_mode: true, maintenance_message: 'We’re moving the database. Back by 04:00 UTC.' };

const mount = () => render(<AppContent />);
const down = () => screen.queryByTestId('platform-down');
const app = () => screen.queryByTestId('dashboard-tree');

beforeEach(() => {
    h.currentUser = null;
    h.perms = new Set();
    h.platformSettings = undefined;
    h.maintenance = null;
    h.branding = { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' };
    window.history.replaceState({}, '', '/');
});
afterEach(cleanup);

describe('the gate reads the server\'s answer, never the role', () => {
    it('a Dispatcher-shaped viewer whose role reads "Admin", with bypass false → the platform screen, and no dashboard', () => {
        h.currentUser = dispatcher();
        h.perms = new Set(['admin:access', 'request:dispatch']);
        h.platformSettings = ON;
        h.maintenance = { on: true, bypass: false };
        mount();
        expect(down()).not.toBeNull();
        expect(app()).toBeNull();
    });

    it('the same viewer with bypass true (the server lets them through) → the app', async () => {
        h.currentUser = dispatcher();
        h.perms = new Set(['admin:access', 'request:dispatch']);
        h.platformSettings = ON;
        h.maintenance = { on: true, bypass: true };
        mount();
        expect(down()).toBeNull();
        expect(app()).not.toBeNull();
        expect(await screen.findByTestId('member-home')).toBeInTheDocument();
    });

    it('bypass is never assumed: a member boot with no maintenance answer during maintenance → the platform screen', () => {
        h.currentUser = { ...dispatcher(), role: 'Member' };
        h.platformSettings = ON;
        h.maintenance = null;
        mount();
        expect(down()).not.toBeNull();
        expect(app()).toBeNull();
    });

    it('a visitor (no session, no answer) during maintenance → the platform screen, above the door', () => {
        h.platformSettings = ON;
        mount();
        expect(down()).not.toBeNull();
        expect(screen.queryByTestId('door')).toBeNull();
    });

    it('the server\'s `on` is enough on its own: the gate honours it even where the settings flag reads off', () => {
        h.currentUser = dispatcher();
        h.platformSettings = { maintenance_mode: false };
        h.maintenance = { on: true, bypass: false };
        mount();
        expect(down()).not.toBeNull();
        expect(app()).toBeNull();
    });

    it('no maintenance → the app, whatever a stale `bypass: false` says', async () => {
        h.currentUser = dispatcher();
        h.platformSettings = { maintenance_mode: false };
        h.maintenance = { on: false, bypass: false };
        mount();
        expect(down()).toBeNull();
        expect(await screen.findByTestId('member-home')).toBeInTheDocument();
    });

    it('the server\'s answer rules once it came: the operator after Open up keeps the app though the boot\'s flag still reads on', async () => {
        h.currentUser = dispatcher();
        h.platformSettings = { maintenance_mode: true, maintenance_message: 'Release day' };
        h.maintenance = { on: false, bypass: true, phase: 'none', window: null };
        mount();
        expect(down()).toBeNull();
        expect(await screen.findByTestId('member-home')).toBeInTheDocument();
    });

    it('a bare close met by a refused save draws the refusal\'s words, never the boot\'s out-of-date ones', () => {
        h.currentUser = { ...dispatcher(), role: 'Member' };
        h.platformSettings = { maintenance_mode: false, maintenance_message: 'Back by 04:00 UTC after the database move.' };
        h.maintenance = { on: true, bypass: false, phase: 'closed', window: null, message: 'Back after the patch.' };
        mount();
        expect(down()).toHaveTextContent('Back after the patch.');
        expect(down()).not.toHaveTextContent('Back by 04:00 UTC after the database move.');
        cleanup();
        h.maintenance = { on: true, bypass: false, phase: 'closed', window: null, message: null };
        mount();
        expect(down()).toHaveTextContent(PLATFORM_DOWN_FALLBACK);
        expect(down()).not.toHaveTextContent('Back by 04:00 UTC after the database move.');
    });
});

describe('the screen speaks in the platform\'s voice', () => {
    beforeEach(() => {
        h.platformSettings = ON;
        h.maintenance = { on: true, bypass: false };
    });

    it('the MYRSI plate, MAINTENANCE IN PROGRESS, the bare close heading, the operator\'s message, and the org the visitor was heading to', () => {
        mount();
        const screenEl = down() as HTMLElement;
        const mark = screenEl.querySelector('[data-voice]');
        expect(mark).toHaveAttribute('data-voice', 'platform');
        expect(within(screenEl).getByText('MyRSI notice')).toHaveClass('sr-only');
        expect(screenEl.querySelector('[data-chip]')).toHaveTextContent('Maintenance in progress');
        expect(within(screenEl).getByRole('heading', { level: 1 })).toHaveTextContent(PLATFORM_DOWN_FALLBACK);
        expect(within(screenEl).getByText('We’re moving the database. Back by 04:00 UTC.')).toBeInTheDocument();
        expect(within(screenEl).getByText('You were heading to Jim’s Rescue')).toBeInTheDocument();
        // The org is named, small and muted — never the speaker: no org word in the heading, its icon decorative.
        const icon = screenEl.querySelector('img');
        expect(icon).toHaveAttribute('alt', '');
        expect(icon).toHaveAttribute('src', '/media/lyra.png');
    });

    it('a decorative tape in maintenance blue, moving on its own CSS; nothing else on the screen animates', () => {
        mount();
        const screenEl = down() as HTMLElement;
        const tape = screenEl.querySelector('.sf-tape');
        expect(tape).toHaveClass('sf-tape-info');
        expect(tape).toHaveAttribute('aria-hidden', 'true');
        const animated = Array.from(screenEl.querySelectorAll('*')).filter((el) => /(^|\s)(animate-|motion-safe:animate-)/.test(el.getAttribute('class') ?? ''));
        expect(animated).toEqual([]);
    });

    it('a window: the page draws the window projection, never the stored words of the last bare close', () => {
        h.maintenance = {
            on: true, bypass: false, phase: 'closed',
            window: {
                phase: 'closed', pauseAt: null, closeAt: '2026-11-17T02:00:00.000Z', expectedEnd: '2026-11-17T04:00:00.000Z',
                firstExpectedEnd: '2026-11-17T04:00:00.000Z', title: 'The database moves tonight', stillWorks: 'Nothing filed is lost.',
                update: null, reference: 'MNT-20261117',
            },
        };
        mount();
        const screenEl = down() as HTMLElement;
        expect(screenEl).toHaveAttribute('data-shape', 'window');
        expect(within(screenEl).getByRole('heading', { level: 1 })).toHaveTextContent('The database moves tonight');
        expect(screenEl).not.toHaveTextContent('We’re moving the database. Back by 04:00 UTC.');
        expect(screenEl.querySelector('[data-reference]')).toHaveTextContent('MNT-20261117');
    });

    it('no message from the operator → one true sentence, never an invented time', () => {
        h.platformSettings = { maintenance_mode: true, maintenance_message: '   ' };
        mount();
        expect(within(down() as HTMLElement).getByText(PLATFORM_DOWN_FALLBACK)).toBeInTheDocument();
        expect(PLATFORM_DOWN_FALLBACK).toBe('This site is closed for maintenance.');
    });

    it('no org name (no branding) → no "heading to" line, and the default icon is never passed off as the org\'s', () => {
        h.branding = { name: '', iconUrl: '/media/cross-swords.png' };
        mount();
        expect(within(down() as HTMLElement).queryByText(/You were heading to/)).toBeNull();
        cleanup();
        h.branding = { name: 'Jim’s Rescue', iconUrl: '/media/cross-swords.png' };
        mount();
        expect(within(down() as HTMLElement).getByText('You were heading to Jim’s Rescue')).toBeInTheDocument();
        expect((down() as HTMLElement).querySelector('img')).toBeNull();
    });

    it('the page scrolls rather than clipping a long message, and centres with my-auto (never items-center on a scroller)', () => {
        mount();
        const screenEl = down() as HTMLElement;
        expect(screenEl.className).toMatch(/(^|\s)overflow-y-auto(\s|$)/);
        expect(screenEl.className).not.toMatch(/(^|\s)items-center(\s|$)/);
        expect(screenEl.querySelector('.my-auto')).not.toBeNull();
    });
});

// Once the branding lands, AppScreens' client failsafe holds the head's icons to what the server wrote (api/index.ts); the MyRSI
// set where the org has no icon or carries the seeder's stand-in, else its own icon, every icon link replaced.
describe("the head's icons once the branding lands (the client failsafe)", () => {
    const iconLinks = () => Array.from(document.head.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]'));
    beforeEach(() => {
        document.head.querySelectorAll('link').forEach((l) => l.remove());
        document.head.insertAdjacentHTML('beforeend', HOUSE_HEAD_ICON_LINKS);
    });
    afterEach(() => document.head.querySelectorAll('link').forEach((l) => l.remove()));

    it.each([
        ['the seeded stand-in', '/media/cross-swords.png'],
        ['no icon', undefined],
        ['the house SVG', '/icon.svg'],
    ])('%s: the MyRSI links the server wrote stay, untouched', (_why, iconUrl) => {
        const served = iconLinks();
        h.branding = { name: 'Jim’s Rescue', iconUrl };
        mount();
        expect(iconLinks()).toHaveLength(4);
        iconLinks().forEach((link, i) => expect(link).toBe(served[i]));
        expect(iconLinks().map((l) => l.getAttribute('href'))).toEqual(['/favicon-32.png', '/favicon-48.png', '/icon.svg', '/apple-touch-icon.png']);
    });

    it("an org's own icon takes every icon link, with no size or type claimed", () => {
        h.branding = { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' };
        mount();
        expect(iconLinks().map((l) => l.outerHTML)).toEqual(['<link rel="icon" href="/media/lyra.png">', '<link rel="apple-touch-icon" href="/media/lyra.png">']);
    });
});

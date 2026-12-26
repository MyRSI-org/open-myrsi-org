import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UiMockRoot } from './helpers/uiContextMock';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import type { BanNotice, SetupState } from '../types';
import { dismissHandleChange, clearHandleChangeDismissal } from '../lib/handleChangeDismiss';
import { holdSetupWizard, releaseSetupWizard } from '../hooks/useSetupWizardHold';
import { PLATFORM_ACCENT } from '../lib/orgTheme';

// =============================================================================
// DashboardApp's gate ORDER. The gates are early returns in AppContent, and the order is
// load-bearing: the suspension first; the ban ABOVE the door (the server withholds the
// session for a banned member) and above a pending identity; the wizard above maintenance;
// the handle change ABOVE the setup wizard; the setup wizard behind its permission and never
// widened by its hold.
//
// This file mounts the REAL AppContent against mocked contexts and STUB surfaces, and drives a
// table of the server's boot-payload shapes (api/query.ts handleInitialState — suspended /
// orgNotFound / needsSetup / public + banNotice / public / authed bundle) plus the in-memory
// facts (pendingUser, the handle-change dismissal, the setup hold, the viewer's permissions and
// tier) through it, asserting WHICH surface mounts. The payload → context mapping below is the
// one SessionContext.refreshUser and ConfigContext's slice setters perform, so a row is a
// server shape, not a hand-picked set of booleans (the route-swap lesson: a fixed mount hid a
// HIGH bug through ten green tests — make the table real).
// =============================================================================

type Viewer = { id: number; name: string; avatarUrl: string; role: string; rsiHandle: string; rsiHandlePending?: string; organizationId: string };
type ThemeCfg = { enabled: boolean; accent?: string; surface?: 'dark' | 'light' };

const h = vi.hoisted(() => ({
    // Session (useAuth)
    currentUser: null as Viewer | null,
    pendingUser: null as null | { discordId: string; name: string },
    isLoadingAuth: false,
    isInitialized: true,
    needsSetup: false,
    orgNotFound: false,
    banNotice: null as BanNotice | null,
    platformOutage: null as 'down' | 'unreachable' | null,
    slug: 'lyra' as string | undefined,
    perms: new Set<string>(),
    handleLogin: vi.fn(),
    // The boot config (useAuth().config).
    config: {} as Record<string, unknown>,
    // DataCore's door to the live stream (useData().notifyDbConnected), one fn across renders.
    notifyDbConnected: vi.fn(),
    // Config (useConfig)
    orgSuspended: false,
    themeConfig: { enabled: false } as ThemeCfg,
    setupState: null as SetupState | null,
    // Data (useData)
    platformSettings: undefined as undefined | { maintenance_mode?: boolean; maintenance_message?: string },
    // The org's seats (useData().orgMeta): over its cap or not.
    orgMeta: undefined as undefined | { memberLimit: number | null; memberCount: number; isLocked?: boolean; gracePeriodEndsAt?: string | null },
    // The request on screen, and each rare dialog whose code has been asked for.
    selectedRequest: null as null | { id: string },
    askedFor: [] as string[],
    // The record's Triage dialog asked for (its flag), lowered through its setter.
    triageOpen: false,
    // Gate context (useViewGateContext)
    isClient: false,
    // UI
    setActiveView: vi.fn(),
    activeView: 'dashboard',
    // The address bar's two props, and what the frame was told it is on.
    address: {} as { onSettled?: () => void; declined?: { current: boolean } },
    sidebarGo: (() => undefined) as (view: string) => void,
    headerView: '',
    selectedOperation: null as null | { id: string },
    // The EAM composer (ModalRegistry `isIssueEamModalOpen`): read on each render; the setter flips it.
    composerOpen: false,
    operationAlert: null as null | { message: string; key: number; sentAt?: string },
    // The app's one question (useUI().confirmState): asked or not.
    confirmOpen: false,
    // ... and the answer it is given (the asker's resolve, then the close).
    confirmResolve: vi.fn(),
    closeConfirm: vi.fn(),
    setComposerOpen: vi.fn(),
    // Who folds the sidebar (only the member, through its own control).
    setIsSidebarCollapsed: vi.fn(),
    // useData() refused (the field-store case).
    refuseWhole: false,
}));

// vi.mock factories are hoisted above every import, so the helpers they call live in vi.hoisted.
const { passthrough, stubEl, nothing, noopSet, setTriage, STAND_DOWN_ID } = vi.hoisted(() => ({
    STAND_DOWN_ID: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f',
    /** The Triage flag's setter: one function for the test's life, as the registry's useState setter is. */
    setTriage: (v: boolean) => { h.triageOpen = v; },
    /** A provider module AppContent never renders: the provider is a pass-through. */
    passthrough: (name: string) => ({ [name]: ({ children }: { children: unknown }) => children }),
    /** A SURFACE stub that says which one it is, plus the props the gate handed it. */
    stubEl: (testid: string, attrs?: (p: Record<string, unknown>) => Record<string, string | undefined>) => ({
        default: (p: Record<string, unknown>) => React.createElement('div', { 'data-testid': testid, ...(attrs ? attrs(p) : {}) }),
    }),
    /** A module in the dashboard tree that renders nothing here. */
    nothing: () => ({ default: () => null }),
    noopSet: () => undefined,
}));

vi.mock('../contexts/AuthContext', () => ({
    ...passthrough('AuthProvider'),
    useAuth: () => ({
        currentUser: h.currentUser,
        pendingUser: h.pendingUser,
        isLoadingAuth: h.isLoadingAuth,
        isInitialized: h.isInitialized,
        needsSetup: h.needsSetup,
        authError: null,
        clearAuthError: vi.fn(),
        handleLogin: h.handleLogin,
        config: h.config,
        orgNotFound: h.orgNotFound,
        banNotice: h.banNotice,
        platformOutage: h.platformOutage,
        slug: h.slug,
        hasPermission: (p: string) => h.perms.has(p),
        subscribeToPush: vi.fn(),
        isPushActive: true,
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    ...passthrough('DataProvider'),
    defaultIconUrl: '/media/cross-swords.png',
    useData: () => {
        // Under the field store AppContent reads by field; the whole value is refused there.
        if (h.refuseWhole) throw new Error('AppContent read the whole data value (useData); it reads by field');
        return {
            brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' },
            openGraphConfig: {},
            hydratedServiceRequests: [],
            notifyDbConnected: h.notifyDbConnected,
            platformSettings: h.platformSettings,
            orgMeta: h.orgMeta,
            deleteBulletin: vi.fn(),
        };
    },
}));
vi.mock('../contexts/ConfigContext', () => ({
    ...passthrough('ConfigProvider'),
    useConfig: () => ({ themeConfig: h.themeConfig, orgSuspended: h.orgSuspended, setupState: h.setupState }),
}));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/UIContext', async () => (await import('./helpers/uiContextMock')).uiContextMock(() => ({
    activeView: h.activeView, setActiveView: h.setActiveView,
    isMobileSidebarOpen: false, setIsMobileSidebarOpen: vi.fn(),
    isSidebarCollapsed: false, setIsSidebarCollapsed: h.setIsSidebarCollapsed,
    toasts: [], removeToast: vi.fn(), addToast: vi.fn(),
    operationAlert: h.operationAlert, setOperationAlert: vi.fn(), volume: 1,
    isIssueEamModalOpen: h.composerOpen,
    setIsIssueEamModalOpen: (v: boolean) => { h.composerOpen = v; h.setComposerOpen(v); },
    openModal: vi.fn(), viewRequestDetails: vi.fn(),
    isTriageModalOpen: h.triageOpen, setIsTriageModalOpen: setTriage,
    isCompleteModalOpen: false, isRateRequestModalOpen: false, isAddResponderModalOpen: false, isUpdateRequestModalOpen: false, isDispatchModalOpen: false,
    setIsCompleteModalOpen: noopSet, setIsRateRequestModalOpen: noopSet, setIsAddResponderModalOpen: noopSet, setIsUpdateRequestModalOpen: noopSet, setIsDispatchModalOpen: noopSet,
    confirmState: { isOpen: h.confirmOpen, options: { title: 'Discard your changes?' }, resolve: h.confirmResolve }, closeConfirm: h.closeConfirm, confirm: vi.fn(),
    viewDossier: vi.fn(),
    selectedOperation: h.selectedOperation, selectedRequest: h.selectedRequest, selectedBulletin: null, viewingMember: null, isRadioOpen: false,
})));
// The one feed the bell and Home take, marked so the last block can say where it is mounted.
vi.mock('../contexts/ActionRequiredProvider', () => ({
    ActionRequiredProvider: ({ children }: { children: React.ReactNode }) => <div data-testid="the-feed">{children}</div>,
}));
vi.mock('../contexts/DutyLineProvider', () => passthrough('DutyLineProvider'));
vi.mock('../contexts/ReadMemoryProvider', () => passthrough('ReadMemoryProvider'));
vi.mock('../contexts/MarketplaceLiveWorkContext', () => passthrough('MarketplaceLiveWorkProvider'));
// The chips' gate (the shell's chip links) asks the navigation's movers, which the mocked UIProvider does not give. Marked,
// so the last blocks can say what it holds: every chip the tenant tree draws must be inside it, or it never links.
vi.mock('../components/layout/ChipLinksProvider', () => ({
    ChipLinksProvider: ({ children }: { children: React.ReactNode }) => <div data-testid="chip-links">{children}</div>,
}));
vi.mock('../components/help/report/ReportSheetHost', async (orig) => ({ ...(await orig<object>()), ...passthrough('ReportSheetProvider') }));
vi.mock('../components/help/panel/helpPanelContext', async (orig) => ({ ...(await orig<object>()), ...passthrough('HelpPanelProvider') }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: undefined, governmentsEnabled: false }),
}));
// Providers AppContent never renders but DashboardApp imports (the module must resolve).
for (const [path, name] of [
    ['DataCoreContext', 'DataCoreProvider'], ['MembersContext', 'MembersProvider'], ['OperationsContext', 'OperationsProvider'],
    ['HRContext', 'HRProvider'], ['WarehouseContext', 'WarehouseProvider'],
    ['FleetContext', 'FleetProvider'], ['GovernmentContext', 'GovernmentProvider'],
    ['RequestsContext', 'RequestsProvider'], ['AnnouncementsContext', 'AnnouncementsProvider'], ['FinancesContext', 'FinancesProvider'],
    ['QuartermasterContext', 'QuartermasterProvider'], ['RadioContext', 'RadioProvider'], ['SearchContext', 'SearchProvider'],
    ['PersistentNotificationsContext', 'PersistentNotificationsProvider'], ['HIDPTTContext', 'HIDPTTProvider'],
] as const) {
    // The voice and the search providers are marked (their trees hold chips); the rest pass through.
    const marked = name === 'RadioProvider' ? 'radio-provider' : name === 'SearchProvider' ? 'search-provider' : null;
    vi.doMock(`../contexts/${path}`, () => (marked
        ? { [name]: ({ children }: { children: React.ReactNode }) => <div data-testid={marked}>{children}</div> }
        : passthrough(name)));
}

// The SURFACES each gate mounts — stubs that say which one they are (and the props the gate hands them).
vi.mock('../components/shared/BootSplash', () => stubEl('boot-splash'));
vi.mock('../components/public/OrgPublicPage', () => stubEl('door', (p) => {
    const refusal = p.refusal as { kind?: string } | undefined;
    const theme = p.theme as { accent: string; surface: string } | null | undefined;
    return {
        'data-refusal': refusal?.kind ?? '',
        'data-force-off': p.forceOff ? 'true' : 'false',
        'data-theme': theme ? `${theme.surface}:${theme.accent}` : '',
    };
}));
vi.mock('../components/ui/PlatformOutageScreen', () => stubEl('platform-outage', (p) => ({ 'data-org': String(p.orgName ?? '') })));
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => null }));
vi.mock('../components/views/onboarding/OnboardingWizard', () => stubEl('onboarding-wizard', (p) => ({ 'data-journey': String(p.journey) })));
vi.mock('../components/views/onboarding/HandleChangeJourney', () => stubEl('handle-change-journey'));
vi.mock('../components/views/onboarding/setup/SetupWizard', () => stubEl('setup-wizard'));
// The dashboard tree: the sidebar says the tree mounted; the two homes say which app.
vi.mock('../components/layout/Sidebar', () => ({
    default: (p: { activeView: string; setActiveView: (v: string) => void }) => {
        h.sidebarGo = p.setActiveView;
        return React.createElement('div', { 'data-testid': 'dashboard-tree', 'data-view': p.activeView });
    },
}));
// Direction A: a Client's shell is the org's top bar in place of the sidebar; it says the tree mounted and hands back its
// navigate the same way.
vi.mock('../components/layout/ClientTopBar', () => ({
    default: (p: { activeView: string; setActiveView: (v: string) => void }) => {
        h.sidebarGo = p.setActiveView;
        return React.createElement('div', { 'data-testid': 'dashboard-tree', 'data-view': p.activeView, 'data-client-top-bar': '' });
    },
}));
vi.mock('../components/views/operations/DashboardView', () => stubEl('member-home'));
vi.mock('../components/views/client/ClientHomeView', () => stubEl('client-home'));
vi.mock('../components/views/client/ClientFooter', () => stubEl('client-footer'));
vi.mock('../components/views/client/ClientAccountView', () => stubEl('client-account'));
// Everything else in the dashboard tree renders nothing here.
vi.mock('../components/layout/Header', () => ({ default: (p: { activeView: string }) => { h.headerView = p.activeView; return null; } }));
// The address bar: here the test says when the boot address has settled.
vi.mock('../components/layout/AddressableRecords', () => ({ default: (p: { onSettled?: () => void; declined?: { current: boolean } }) => { h.address = p; return null; } }));
vi.mock('../components/layout/JumpTo', nothing);
// Jump to's sources wrap it; here they pass their children through.
vi.mock('../components/layout/JumpToSources', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/layout/TenantSurface', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/shared/ui/surface/Toast', nothing);
vi.mock('../components/shared/OnlyCitizensOverlay', nothing);
vi.mock('../components/ui/PlatformNoticeSlot', () => stubEl('platform-notices'));
vi.mock('../components/ui/OrgCapEnforcementOverlay', () => { h.askedFor.push('org-cap'); return stubEl('org-cap'); });
vi.mock('../components/views/operations/ServiceRequestDetailView', () => stubEl('request-record'));
vi.mock('../components/modals/TriageRequestModal', () => stubEl('triage-dialog', (p) => ({ 'data-request': (p.request as { id?: string } | undefined)?.id })));
vi.mock('../components/views/client/ClientThreadView', () => stubEl('client-thread'));
vi.mock('../components/ui/RadioOverlay', nothing);
vi.mock('../components/ui/RadioWidget', nothing);
vi.mock('../components/utility/NotificationListener', nothing);
vi.mock('../components/utility/DeployUpdateBanner', () => stubEl('deploy-banner'));
// The app's one question: drawn (with its title) only while it is asked.
vi.mock('../components/modals/ConfirmDialog', () => ({
    default: (p: { isOpen: boolean; options: { title?: string }; onConfirm: () => void; onCancel: () => void }) => (p.isOpen ? React.createElement('div', { 'data-testid': 'confirm-dialog' }, p.options.title,
        React.createElement('button', { type: 'button', onClick: p.onConfirm }, 'Discard'), React.createElement('button', { type: 'button', onClick: p.onCancel }, 'Keep editing')) : null),
}));
vi.mock('../components/modals/CreateRequestModal', nothing);
for (const name of ['CompleteRequestModal', 'AddResponderModal', 'CreateAdHocRequestModal', 'UpdateRequestModal', 'UnitModal', 'NoticeModal', 'RateRequestModal']) {
    vi.doMock(`../components/modals/${name}`, () => { h.askedFor.push(name); return nothing(); });
}
// The emergency message's surfaces, as stubs that say they mounted (their own tests render them:
// eamTakeover, eamContext). The band stack's stub presses Stand down on one message.
vi.mock('../contexts/EamContext', () => passthrough('EamProvider'));
vi.mock('../components/eam/EamBandStack', () => ({
    default: (p: { onStandDown?: (id: string) => void }) => React.createElement('button', {
        'data-testid': 'eam-band-stack', type: 'button', onClick: () => p.onStandDown?.(STAND_DOWN_ID),
    }, 'Stand down'),
}));
vi.mock('../components/eam/EamTakeover', () => stubEl('eam-takeover'));
vi.mock('../components/eam/EamMessageCard', () => stubEl('eam-message-card'));
vi.mock('../components/eam/EamComposer', () => stubEl('eam-composer', (p) => ({
    'data-template': p.template === undefined ? '' : String(p.template),
    'data-eam-id': p.eamId === undefined ? '' : String(p.eamId),
})));
vi.mock('../components/views/broadcasts/BroadcastsView', () => stubEl('broadcasts-view'));
vi.mock('../components/views/help/TermsOfServiceView', () => stubEl('tos-page'));
vi.mock('../components/views/help/HelpHub', () => stubEl('help-page'));
// The page's own header is its one h1 (a view change hands focus to it).
vi.mock('../components/views/status/StatusView', () => ({
    default: () => React.createElement('div', { 'data-testid': 'status-view' }, React.createElement('h1', null, 'What\'s working')),
}));
vi.mock('../components/views/admin/AdminPanelView', () => stubEl('admin-console'));
// The centre and the create page (their own tests render them).
vi.mock('../components/views/operations/centre/OperationsCentre', () => stubEl('operations-centre', (p) => ({ 'data-code-for': p.codeFor ? 'yes' : '' })));
vi.mock('../components/views/operations/create/CreateOperationView', () => stubEl('create-operation'));
// An operation's record: which operation it MOUNTED for (its state is that operation's).
vi.mock('../components/views/operations/OperationDetailView', () => ({
    default: function OpRecord(p: { operation: { id: string } }) {
        const [mountedFor] = React.useState(p.operation.id);
        return React.createElement('div', { 'data-testid': 'op-record', 'data-mounted-for': mountedFor }, p.operation.id);
    },
}));
vi.mock('../components/modals/OperationAlertModal', () => ({
    // What its own window opened with: an alert that followed into the same window would keep the last one's.
    default: function OpAlert(p: { message: string; sentAt?: string }) {
        const [opened] = React.useState(p.message);
        return React.createElement('div', { 'data-testid': 'op-alert', 'data-opened': opened, 'data-sent': p.sentAt }, p.message);
    },
}));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));

const { AppContent, default: DashboardApp } = await import('../DashboardApp');

// ---------------------------------------------------------------------------------------------
// The server's boot-payload shapes (api/query.ts handleInitialState), mapped onto the contexts
// the way the client does it: SessionContext.refreshUser (orgNotFound / banNotice / needsSetup /
// currentUser — NOTE a needsSetup payload returns BEFORE the token is read, so no currentUser
// ever rides it) and ConfigContext's slice setters (`suspended === true`, `setupState` when
// carried, `themeConfig`).
// ---------------------------------------------------------------------------------------------
interface BootPayload {
    suspended?: true;
    orgNotFound?: true;
    slug?: string;
    needsSetup?: boolean;
    banNotice?: BanNotice;
    currentUser?: Viewer;
    setupState?: SetupState;
    themeConfig?: ThemeCfg;
    platformSettings?: { maintenance_mode?: boolean; maintenance_message?: string };
}

function applyBoot(p: BootPayload): void {
    h.orgSuspended = p.suspended === true;                       // ConfigContext: only a literal true sets it
    h.orgNotFound = p.orgNotFound === true;                       // SessionContext.refreshUser
    h.slug = p.slug ?? 'lyra';
    h.banNotice = p.banNotice ?? null;                            // always assigned
    h.needsSetup = p.needsSetup === true;
    h.currentUser = p.needsSetup ? null : (p.currentUser ?? null); // no session ever rides a needsSetup payload
    h.setupState = p.setupState ?? null;                          // slice setter: carried on the authed bundle / main only
    h.themeConfig = p.themeConfig ?? { enabled: false };
    h.platformSettings = p.platformSettings;
}

const ORG = 'org-1';
const member = (extra: Partial<Viewer> = {}): Viewer => ({ id: 7, name: 'mira.vaunt', avatarUrl: '', role: 'Member', rsiHandle: 'MiraVaunt', organizationId: ORG, ...extra });
const ban: BanNotice = { banId: 1, reason: 'x', expiresAt: null, bannedAt: '2026-09-01T00:00:00.000Z', appealStatus: null, canAppeal: false } as unknown as BanNotice;
const PENDING: SetupState = { startedAt: '2026-09-22T10:00:00.000Z', fresh: true };
const COMPLETED: SetupState = { startedAt: '2026-09-22T10:00:00.000Z', completedAt: '2026-09-22T10:30:00.000Z', completedBy: 7, skipped: false, fresh: true };
const ADMIN_PERMS = ['admin:access', 'admin:config:branding', 'admin:config:theme', 'admin:config:discord', 'admin:config:features'];

const mount = () => render(<AppContent />, { wrapper: UiMockRoot });
/** The lazy surfaces resolve on a microtask; the synchronous ones are already there. */
const surface = async (testid: string) => screen.findByTestId(testid);
const none = (testid: string) => expect(screen.queryByTestId(testid)).toBeNull();

beforeEach(() => {
    applyBoot({});
    h.pendingUser = null;
    h.platformOutage = null;
    h.isLoadingAuth = false;
    h.isInitialized = true;
    h.perms = new Set();
    h.isClient = false;
    h.handleLogin.mockReset();
    h.config = {};
    h.setActiveView.mockReset();
    h.activeView = 'dashboard';
    h.composerOpen = false;
    h.operationAlert = null;
    h.orgMeta = undefined;
    h.selectedRequest = null;
    h.askedFor = [];
    h.triageOpen = false;
    h.confirmOpen = false;
    h.confirmResolve.mockClear();
    h.closeConfirm.mockClear();
    h.setComposerOpen.mockReset();
    h.refuseWhole = false;
    clearHandleChangeDismissal();
    releaseSetupWizard();
    window.history.replaceState({}, '', '/');
});
afterEach(() => {
    cleanup();
    clearHandleChangeDismissal();
    releaseSetupWizard();
});

describe('the splash comes first', () => {
    it('until the session is initialised nothing else mounts — not even a suspension', () => {
        applyBoot({ suspended: true });
        h.isInitialized = false;
        mount();
        expect(screen.getByTestId('boot-splash')).toBeInTheDocument();
        none('door');
    });
});

describe('the boot-payload table — which surface mounts', () => {
    it('SUSPENDED `{ suspended, brandingConfig, themeConfig }` → the door with the ORG OFFLINE card, wearing the org, whatever else is in memory', async () => {
        applyBoot({ suspended: true, themeConfig: { enabled: true, accent: '#f0b429', surface: 'light' } });
        // Nothing below the suspension may mount — not a pending identity, not a claim, not a session.
        h.pendingUser = { discordId: '1', name: 'x' };
        h.needsSetup = true;
        h.currentUser = member();
        h.banNotice = ban;
        mount();
        const door = await surface('door');
        expect(door.getAttribute('data-refusal')).toBe('org_offline');
        expect(door.getAttribute('data-theme')).toBe('light:#f0b429');
        none('onboarding-wizard');
        none('dashboard-tree');
    });

    it('A Light ground saved with the org accent off is worn by every face of the door, on the platform accent', async () => {
        const faces: Array<[string, Record<string, unknown>]> = [['org_offline', { suspended: true }], ['banned', { banNotice: ban }], ['', {}]];
        for (const [refusal, boot] of faces) {
            applyBoot({ ...boot, themeConfig: { enabled: false, accent: '#f0b429', surface: 'light' } });
            const view = mount();
            const door = await surface('door');
            expect(door.getAttribute('data-refusal')).toBe(refusal);
            expect(door.getAttribute('data-theme')).toBe(`light:${PLATFORM_ACCENT}`);
            view.unmount();
        }
    });

    it('PUBLIC + banNotice → the door with the BANNED card, wearing the org — above `pendingUser` and above the sign-in door', async () => {
        // The public boot payload for a banned member still carries the org's theme: the refused
        // person knows whose door they are at. The same rule as the SUSPENDED and sign-in faces —
        // a `theme={null}` on the banned mount went unpinned once.
        applyBoot({ banNotice: ban, themeConfig: { enabled: true, accent: '#f0b429', surface: 'light' } });
        h.pendingUser = { discordId: '1', name: 'x' };
        mount();
        const door = await surface('door');
        expect(door.getAttribute('data-refusal')).toBe('banned');
        expect(door.getAttribute('data-theme')).toBe('light:#f0b429');
        none('onboarding-wizard');
    });

    it('a pending identity on an org WITH an admin → the member journey (DISCORD → RSI HANDLE → VERIFY → IN)', async () => {
        applyBoot({});
        h.pendingUser = { discordId: '1', name: 'mira.vaunt' };
        mount();
        expect((await surface('onboarding-wizard')).getAttribute('data-journey')).toBe('member');
        none('door');
    });

    it('a pending identity on an org with NO admin (needsSetup) → the FOUNDING journey (the wizard itself decides CLAIM vs VERIFY from the identity in hand)', async () => {
        applyBoot({ needsSetup: true });
        h.pendingUser = { discordId: '1', name: 'mira.vaunt' };
        mount();
        expect((await surface('onboarding-wizard')).getAttribute('data-journey')).toBe('founding');
    });

    it('NEEDS SETUP `{ needsSetup: true, … }` with no identity in hand → the founding journey (the CLAIM card), and it beats maintenance', async () => {
        applyBoot({ needsSetup: true, currentUser: member(), platformSettings: { maintenance_mode: true } });
        mount();
        expect((await surface('onboarding-wizard')).getAttribute('data-journey')).toBe('founding');
        none('platform-down');
        none('door');
    });

    it('PLATFORM MAINTENANCE with no session → the maintenance screen, above the door (in the platform voice)', () => {
        applyBoot({ platformSettings: { maintenance_mode: true, maintenance_message: 'Back at 09:00.' } });
        mount();
        const down = screen.getByTestId('platform-down');
        expect(down.querySelector('[data-voice="platform"]')).not.toBeNull();
        expect(screen.getByText('Back at 09:00.')).toBeInTheDocument();
        none('door');
    });

    it('MYRSI DOWN (DATABASE_UNAVAILABLE on the boot, or no answer) → the outage page above every other gate: no door, no wizard, no app', async () => {
        for (const reading of ['down', 'unreachable'] as const) {
            applyBoot({ suspended: true, banNotice: ban, needsSetup: true, platformSettings: { maintenance_mode: false } });
            h.platformOutage = reading;
            h.pendingUser = { discordId: '1', name: 'x' };
            mount();
            expect(screen.getByTestId('platform-outage'), reading).toBeInTheDocument();
            none('door');
            none('onboarding-wizard');
            none('dashboard-tree');
            cleanup();
        }
    });

    it('no outage → the outage page never mounts (a member boots to the app)', async () => {
        applyBoot({ currentUser: member() });
        mount();
        none('platform-outage');
        expect(await surface('dashboard-tree')).toBeInTheDocument();
    });

    it('PUBLIC (no session) → the sign-in door, no refusal; /login forces the OFF card', async () => {
        applyBoot({ themeConfig: { enabled: true, accent: '#2fb3a0' } });
        const first = mount();
        let door = await surface('door');
        expect(door.getAttribute('data-refusal')).toBe('');
        expect(door.getAttribute('data-force-off')).toBe('false');
        expect(door.getAttribute('data-theme')).toBe('dark:#2fb3a0');
        first.unmount();
        window.history.replaceState({}, '', '/login');
        mount();
        door = await surface('door');
        expect(door.getAttribute('data-force-off')).toBe('true');
    });

    it('AUTHED bundle, a member with a HANDLE CHANGE in flight → the HandleChangeJourney, above the setup wizard', async () => {
        applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }), setupState: PENDING });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        await surface('handle-change-journey');
        none('setup-wizard');
        none('dashboard-tree');
    });

    it('… and "Keep working as @old for now" (the tab flag) lets the gates below it answer — here the setup wizard', async () => {
        applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }), setupState: PENDING });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        await surface('handle-change-journey');
        act(() => { dismissHandleChange(); });
        await surface('setup-wizard');
        none('handle-change-journey');
    });

    it('… and with no setup pending the dismissed handle change lands on the dashboard', async () => {
        applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }) });
        dismissHandleChange();
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('handle-change-journey');
        await surface('member-home');
    });

    it('AUTHED bundle with setupState STARTED and not completed, for a viewer holding admin:config:branding → the SetupWizard', async () => {
        applyBoot({ currentUser: member({ role: 'Admin' }), setupState: PENDING });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        await surface('setup-wizard');
        none('dashboard-tree');
    });

    it('the same setup row for a member WITHOUT admin:config:branding → the dashboard (the gate needs the perm; hide, never block)', async () => {
        applyBoot({ currentUser: member(), setupState: PENDING });
        h.perms = new Set(['operations:view', 'admin:config:theme', 'admin:config:features']);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
        await surface('member-home');
    });

    it('… and branding WITHOUT admin:config:features → the dashboard too: that perm is behind admin:complete_setup, and a wizard you can enter but never leave is the trap', () => {
        applyBoot({ currentUser: member(), setupState: PENDING });
        h.perms = new Set(['admin:config:branding', 'admin:config:theme', 'admin:config:discord']);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
    });

    it('a CLIENT on an org with setup pending → the client app, never the wizard', async () => {
        applyBoot({ currentUser: member({ role: 'Client' }), setupState: PENDING });
        h.isClient = true;
        h.perms = new Set(['request:create']);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
        await surface('client-home');
        none('member-home');
    });

    it('a PRE-v16 org (no setupState row on the bundle) never routes into setup, even for an admin', async () => {
        applyBoot({ currentUser: member({ role: 'Admin' }) });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
        await surface('member-home');
    });

    it('a COMPLETED setup (completedAt set — finished or skipped) → the dashboard', () => {
        applyBoot({ currentUser: member({ role: 'Admin' }), setupState: COMPLETED });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
    });

    it('a setup row whose startedAt is EMPTY is not "started" (the client belt)', () => {
        applyBoot({ currentUser: member({ role: 'Admin' }), setupState: { startedAt: '' } });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
    });
});

describe('the setup wizard\'s HOLD through its DONE step', () => {
    it('a completed setup with the hold raised keeps the wizard mounted (FINISH wrote completedAt before DONE could show)', async () => {
        applyBoot({ currentUser: member({ role: 'Admin' }), setupState: COMPLETED });
        h.perms = new Set(ADMIN_PERMS);
        holdSetupWizard();
        mount();
        await surface('setup-wizard');
        none('dashboard-tree');
    });

    it('the hold flips LIVE: pending → completed keeps the wizard; releasing it lets the dashboard through', async () => {
        applyBoot({ currentUser: member({ role: 'Admin' }), setupState: PENDING });
        h.perms = new Set(ADMIN_PERMS);
        const view = mount();
        await surface('setup-wizard');
        // The wizard raised the hold on mount (the stub does not; do it as the real one would).
        act(() => { holdSetupWizard(); });
        h.setupState = COMPLETED;
        view.rerender(<AppContent />);
        await surface('setup-wizard');
        none('dashboard-tree');
        act(() => { releaseSetupWizard(); });
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
    });

    it('the hold never widens the permission half: held + no admin:config:branding → the dashboard', () => {
        applyBoot({ currentUser: member(), setupState: COMPLETED });
        h.perms = new Set(['operations:view', 'admin:config:features']);
        holdSetupWizard();
        mount();
        expect(screen.getByTestId('dashboard-tree')).toBeInTheDocument();
        none('setup-wizard');
    });

    it('the hold never outranks the gates above it: a held wizard with a handle change in flight shows the handle change', async () => {
        applyBoot({ currentUser: member({ role: 'Admin', rsiHandlePending: 'MiraV' }), setupState: COMPLETED });
        h.perms = new Set(ADMIN_PERMS);
        holdSetupWizard();
        mount();
        await surface('handle-change-journey');
        none('setup-wizard');
    });
});

// The emergency message's mounts. The org's command voice sits ABOVE the platform's notices; the takeover and the card are
// mounted for a member; none of it — and no composer, whatever a role drifted into — exists in the Client app. The app's one
// question (confirm(), the kit's "Discard your changes?") is drawn on every signed-in screen: Alt+B opens the report sheet
// over the handle change and the setup wizard too, and a question nothing draws never answers.
describe("the app's one question is drawn on every signed-in screen", () => {
    it.each([
        ['the handle change', 'handle-change-journey', () => applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }) })],
        ['the first-time setup', 'setup-wizard', () => { applyBoot({ currentUser: member({ role: 'Admin' }), setupState: PENDING }); h.perms = new Set(ADMIN_PERMS); }],
        ['the dashboard', 'dashboard-tree', () => applyBoot({ currentUser: member() })],
    ] as const)('%s', async (_name, testid, boot) => {
        boot();
        h.confirmOpen = true;
        mount();
        await surface(testid);
        expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('Discard your changes?');
    });

    it.each([
        ['the handle change', 'handle-change-journey', () => applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }) })],
        ['the dashboard', 'dashboard-tree', () => applyBoot({ currentUser: member() })],
    ] as const)('%s: the answer reaches the asker, then the question closes (Discard true, Keep false)', async (_name, testid, boot) => {
        boot();
        h.confirmOpen = true;
        mount();
        await surface(testid);
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(h.confirmResolve).toHaveBeenLastCalledWith(true);
        fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
        expect(h.confirmResolve).toHaveBeenLastCalledWith(false);
        expect(h.confirmResolve).toHaveBeenCalledTimes(2);
        expect(h.closeConfirm).toHaveBeenCalledTimes(2);
    });

    it('not asked: nothing drawn', async () => {
        applyBoot({ currentUser: member({ rsiHandlePending: 'MiraV' }) });
        mount();
        await surface('handle-change-journey');
        none('confirm-dialog');
    });
});

describe("the emergency message's mounts", () => {
    it('a member gets the band stack, the takeover and the card — the band above the platform notices', () => {
        applyBoot({ currentUser: member() });
        mount();
        const band = screen.getByTestId('eam-band-stack');
        const notices = screen.getByTestId('platform-notices');
        expect(band.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByTestId('eam-takeover')).toBeInTheDocument();
        expect(screen.getByTestId('eam-message-card')).toBeInTheDocument();
    });

    it('a Client gets none of them', async () => {
        applyBoot({ currentUser: member({ role: 'Client' }) });
        h.isClient = true;
        h.perms = new Set(['request:create', 'admin:broadcast:eam']);
        h.composerOpen = true;
        mount();
        await surface('client-home');
        none('eam-band-stack');
        none('eam-takeover');
        none('eam-message-card');
        none('eam-composer');
        expect(screen.getByTestId('platform-notices')).toBeInTheDocument();
    });

    it('the composer opens only for a holder of admin:broadcast:eam', async () => {
        applyBoot({ currentUser: member() });
        h.composerOpen = true;
        const first = mount();
        // The composer is lazy: let every dynamic import settle before saying it did not land.
        await act(async () => { await vi.dynamicImportSettled(); });
        await surface('member-home');
        none('eam-composer');
        first.unmount();
        h.perms = new Set(['admin:broadcast:eam']);
        mount();
        const composer = await surface('eam-composer');
        expect(composer.getAttribute('data-template')).toBe('');
    });

    it("the band's Stand down opens the composer on the Stand down template, for that message", async () => {
        applyBoot({ currentUser: member() });
        h.perms = new Set(['admin:broadcast:eam']);
        mount();
        none('eam-composer');
        act(() => { screen.getByTestId('eam-band-stack').click(); });
        expect(h.setComposerOpen).toHaveBeenCalledWith(true);
        const composer = await surface('eam-composer');
        expect(composer.getAttribute('data-template')).toBe('stand_down');
        expect(composer.getAttribute('data-eam-id')).toBe(STAND_DOWN_ID);
    });

    it('OPERATE › Broadcasts renders for a holder; anyone else is sent home', async () => {
        applyBoot({ currentUser: member() });
        h.activeView = 'broadcasts';
        h.perms = new Set(['admin:broadcast:eam']);
        const first = mount();
        await surface('broadcasts-view');
        first.unmount();
        h.perms = new Set(['user:receive:eam']);
        mount();
        await surface('member-home');
        none('broadcasts-view');
    });

    it('OPERATE › Broadcasts renders for a notices holder too; a Client holding both never', async () => {
        applyBoot({ currentUser: member() });
        h.activeView = 'broadcasts';
        h.perms = new Set(['admin:config:notices']);
        const first = mount();
        await surface('broadcasts-view');
        first.unmount();
        applyBoot({ currentUser: member({ role: 'Client' }) });
        h.isClient = true;
        h.perms = new Set(['request:create', 'admin:broadcast:eam', 'admin:config:notices']);
        mount();
        await surface('client-home');
        none('broadcasts-view');
    });
});

describe('The create page is a view behind operations:create', () => {
    it('`operation-new` renders the create page only for a holder; a member without it gets the centre (hide, never refuse after the fact)', async () => {
        applyBoot({ currentUser: member() });
        h.activeView = 'operation-new';
        h.perms = new Set(['operations:view', 'operations:create']);
        const first = mount();
        await surface('create-operation');
        first.unmount();
        h.perms = new Set(['operations:view']);
        mount();
        await surface('operations-centre');
        none('create-operation');
    });
});

describe('an operation alert has a window of its own', () => {
    it('the next one waiting opens afresh, never inside the one just acknowledged (faded out, its press spent)', async () => {
        applyBoot({ currentUser: member() });
        h.operationAlert = { message: 'Rally at the gate.', key: 1, sentAt: '2026-11-24T10:00:00+00:00' };
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await screen.findByTestId('member-home');
        expect(screen.getByTestId('op-alert')).toHaveAttribute('data-opened', 'Rally at the gate.');
        expect(screen.getByTestId('op-alert')).toHaveAttribute('data-sent', '2026-11-24T10:00:00+00:00');
        h.operationAlert = { message: 'Fall back.', key: 2, sentAt: '2026-11-24T10:00:04+00:00' };
        rerender(<AppContent />);
        expect(screen.getByTestId('op-alert')).toHaveAttribute('data-opened', 'Fall back.');
        expect(screen.getByTestId('op-alert')).toHaveAttribute('data-sent', '2026-11-24T10:00:04+00:00');
    });
});

describe('a push tap opens its record', () => {
    const OP = '4b71c9aa-1111-4c9a-8e00-000000000001';
    const at = (url: string) => window.history.replaceState({}, '', url);
    afterEach(() => { at('/'); });
    const frame = () => [screen.getByTestId('dashboard-tree').getAttribute('data-view'), h.headerView];
    // Every screen these rows could draw by mistake has its code already, so "not drawn" is the hold and never a chunk on its way.
    beforeEach(async () => {
        const { viewCodeOf } = await import('../lib/screenPreload');
        for (const view of ['dashboard', 'admin', 'status', 'operation-detail']) await viewCodeOf(view)?.preload();
    });

    it('Home is not mounted while the address names an operation: the frame is its own, until the address settles', async () => {
        h.perms.add('operations:view');
        at(`/?view=operation-detail&operation=${OP}`);
        applyBoot({ currentUser: member() });
        const { container } = render(<AppContent />, { wrapper: UiMockRoot });
        none('member-home');
        // Nothing under 200 ms, then the route skeleton (one status, "Loading"), never v15's 'Loading Module'.
        const main = container.querySelector('main') as HTMLElement;
        expect(within(main).queryByRole('status', { name: 'Loading' })).toBeNull();
        expect(frame()).toEqual(['operation-detail', 'operation-detail']);
        await act(async () => { await new Promise((r) => { setTimeout(r, 250); }); });
        expect(within(main).getByRole('status', { name: 'Loading' })).toHaveAttribute('data-route-skeleton');
        expect(main).not.toHaveTextContent('Loading Module');
        await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
        none('member-home');
        await act(async () => { h.address.onSettled?.(); });
        await surface('member-home');
        expect(frame()).toEqual(['dashboard', 'dashboard']);
        expect(h.address.declined?.current).toBe(false);
    });

    it('a page the viewer may not open holds nothing: Home at once, in its own frame', async () => {
        at(`/?view=operation-detail&operation=${OP}`);
        applyBoot({ currentUser: member() });
        render(<AppContent />, { wrapper: UiMockRoot });
        expect(screen.getByTestId('member-home')).toBeInTheDocument();
        expect(frame()).toEqual(['dashboard', 'dashboard']);
    });

    it('the page it lands on takes over at once, and Home is never held again', async () => {
        h.perms.add('operations:view');
        at(`/?view=operation-detail&operation=${OP}`);
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        none('member-home');
        h.activeView = 'status';
        rerender(<AppContent />);
        await surface('status-view');
        h.activeView = 'dashboard';
        rerender(<AppContent />);
        await surface('member-home');
    });

    it('Home pressed on the sidebar meanwhile is Home, and the address is declined', async () => {
        at('/?request=SR-A1B2C3');
        applyBoot({ currentUser: member() });
        render(<AppContent />, { wrapper: UiMockRoot });
        none('member-home');
        await act(async () => { h.sidebarGo('dashboard'); });
        await surface('member-home');
        expect(h.setActiveView).toHaveBeenCalledWith('dashboard');
        expect(h.address.declined?.current).toBe(true);
    });

    it("another operation (Back, a link) is another record: never the last one's state under this one's name", async () => {
        h.perms.add('operations:view');
        h.activeView = 'operation-detail';
        h.selectedOperation = { id: OP };
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('op-record');
        h.selectedOperation = { id: '9e20a4bb-2222-4c9a-8e00-000000000002' };
        rerender(<AppContent />);
        expect(screen.getByTestId('op-record')).toHaveAttribute('data-mounted-for', '9e20a4bb-2222-4c9a-8e00-000000000002');
        h.selectedOperation = null;
    });

    it('the console is held in its own frame, its rail and pages unmounted', async () => {
        h.perms.add('admin:access');
        at('/?view=admin&page=people.members');
        applyBoot({ currentUser: member() });
        render(<AppContent />, { wrapper: UiMockRoot });
        expect(within(screen.getByTestId('console-main')).queryByRole('status', { name: 'Loading' })).toBeNull();
        await act(async () => { await new Promise((r) => { setTimeout(r, 250); }); });
        expect(within(screen.getByTestId('console-main')).getByRole('status', { name: 'Loading' })).toHaveAttribute('data-route-skeleton');
        none('dashboard-tree');
        none('admin-console');
    });

    it("the page's code starts with the boot read, before anybody is known; a shared key waits", async () => {
        const { viewCodeOf } = await import('../lib/screenPreload');
        const wiki = viewCodeOf('wiki');
        const request = viewCodeOf('request-detail');
        const started = vi.spyOn(wiki as { preload: () => Promise<void> }, 'preload').mockResolvedValue(undefined);
        const waits = vi.spyOn(request as { preload: () => Promise<void> }, 'preload').mockResolvedValue(undefined);
        h.isLoadingAuth = true;
        at('/?view=wiki');
        const first = render(<AppContent />, { wrapper: UiMockRoot });
        expect(screen.getByTestId('boot-splash')).toBeInTheDocument();
        expect(started).toHaveBeenCalledTimes(1);
        first.unmount();
        at('/?request=SR-A1B2C3');
        render(<AppContent />, { wrapper: UiMockRoot }).unmount();
        expect(waits).not.toHaveBeenCalled();
        // An emergency message is shown over the page its reader is on: no page's code is started for it.
        const broadcasts = vi.spyOn(viewCodeOf('broadcasts') as { preload: () => Promise<void> }, 'preload').mockResolvedValue(undefined);
        at('/?eam=7c9e6679-7425-40de-944b-e07fc1f90ae7');
        render(<AppContent />, { wrapper: UiMockRoot });
        expect(broadcasts).not.toHaveBeenCalled();
        for (const spy of [started, waits, broadcasts]) spy.mockRestore();
    });
});

describe("the screens' code", () => {
    it('a view whose code is here is drawn in the same update as the press, with no loading mark between', async () => {
        const { preloadView } = await import('../lib/screenPreload');
        applyBoot({ currentUser: member() });
        const { rerender, container } = render(<AppContent />, { wrapper: UiMockRoot });
        await screen.findByTestId('member-home');
        preloadView('status');
        await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
        h.activeView = 'status';
        let marked = false;
        // A fallback drawn for even one commit starts a wait, which mounts the shell's pending layer (lib/chunkPending.ts).
        const seen = new MutationObserver(() => { marked ||= container.querySelector('[data-route-pending], [data-route-skeleton]') !== null; });
        seen.observe(container, { childList: true, subtree: true });
        rerender(<AppContent />);
        expect(screen.getByTestId('status-view')).toBeInTheDocument();
        await act(async () => { await Promise.resolve(); });
        seen.disconnect();
        expect(marked).toBe(false);
    });

    it("the shell says whose app it is: a Client's shared keys name the Client app's own screens", async () => {
        const { viewCodeOf } = await import('../lib/screenPreload');
        applyBoot({ currentUser: member() });
        const first = render(<AppContent />, { wrapper: UiMockRoot });
        await screen.findByTestId('member-home');
        const members = viewCodeOf('dashboard');
        first.unmount();
        h.isClient = true;
        render(<AppContent />, { wrapper: UiMockRoot });
        await screen.findByTestId('client-home');
        expect(viewCodeOf('dashboard')).not.toBe(members);
        expect(viewCodeOf('dashboard')?.isLoaded()).toBe(true);
    });

    it('a page drawn in the one commit opens at its top, and the page on screen keeps its place', async () => {
        const { preloadView } = await import('../lib/screenPreload');
        h.isClient = true;
        applyBoot({ currentUser: member() });
        const { rerender, container } = render(<AppContent />, { wrapper: UiMockRoot });
        await screen.findByTestId('client-home');
        preloadView('account');
        await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
        const main = container.querySelector('[data-main-view]') as HTMLElement;
        main.scrollTop = 400;
        rerender(<AppContent />);
        expect(main.scrollTop).toBe(400);
        h.activeView = 'account';
        rerender(<AppContent />);
        expect(screen.getByTestId('client-account')).toBeInTheDocument();
        expect(container.querySelector('[data-main-view]')).toBe(main);
        expect(main.scrollTop).toBe(0);
    });

    it("the idle pass starts the viewer's own nav once the shell is up, and stops with it", async () => {
        const { IDLE_AFTER_MS, viewCodeOf } = await import('../lib/screenPreload');
        vi.useFakeTimers();
        try {
            h.isClient = true;
            applyBoot({ currentUser: member() });
            const { unmount } = render(<AppContent />, { wrapper: UiMockRoot });
            const requests = vi.spyOn(viewCodeOf('requests')!, 'preload').mockResolvedValue(undefined);
            unmount();
            await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS + 2000); });
            expect(requests).not.toHaveBeenCalled();
            render(<AppContent />, { wrapper: UiMockRoot });
            await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS + 2000); });
            expect(requests).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            vi.restoreAllMocks();
        }
    });
});

// What is rare is code of its own, asked for where it is about to be needed and nowhere else.
describe('the rare dialogs and overlays', () => {
    const settled = () => act(async () => { await vi.dynamicImportSettled(); });

    it('the boot asks for none of them; the over-cap response only where it draws something (tests/orgCapCode.test.tsx)', async () => {
        const inGrace = { memberLimit: 50, memberCount: 51, isLocked: false, gracePeriodEndsAt: '2099-01-01T00:00:00Z' };
        for (const meta of [undefined, { memberLimit: null, memberCount: 900, isLocked: true }, { memberLimit: 50, memberCount: 50, isLocked: true }, inGrace]) {
            h.orgMeta = meta;
            applyBoot({ currentUser: member() });
            const { unmount } = mount();
            await screen.findByTestId('member-home');
            await settled();
            expect(h.askedFor).toEqual([]);
            none('org-cap');
            unmount();
        }
        h.orgMeta = { ...inGrace, isLocked: true };
        mount();
        await surface('org-cap');
        expect(h.askedFor).toEqual(['org-cap']);
        // The console draws its own.
        cleanup();
        h.activeView = 'admin';
        mount();
        none('org-cap');
    });

    it("a request's record starts the dialogs it opens (its keys open two with nothing to hover); a client's thread its rating's", async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        h.isClient = true;
        applyBoot({ currentUser: member() });
        mount();
        await surface('client-thread');
        await settled();
        expect(h.askedFor).toEqual(['RateRequestModal']);
        cleanup();
        h.isClient = false;
        mount();
        await surface('request-record');
        await settled();
        expect([...h.askedFor].sort()).toEqual(['AddResponderModal', 'CompleteRequestModal', 'RateRequestModal', 'UpdateRequestModal']);
    });

    it("a dialog asked for on a request's record is lowered when the record is left by the sidebar: it never opens over Home", async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('request-record');
        // Asked while the record is open: it opens over the record.
        await surface('triage-dialog');
        expect(h.triageOpen).toBe(true);
        h.activeView = 'dashboard';
        rerender(<AppContent />);
        await surface('member-home');
        rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(false);
        none('triage-dialog');
    });

    it("a dialog asked for on one request's record is lowered when another request's record opens: it never opens for that one", async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('request-record');
        expect((await surface('triage-dialog')).getAttribute('data-request')).toBe('SR-1');
        // Jump to's record row, the bell or a toast's Open: the view stays 'request-detail', the record changes.
        h.selectedRequest = { id: 'SR-2' };
        rerender(<AppContent />);
        rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(false);
        none('triage-dialog');
        await surface('request-record');
    });

    it("a dialog asked for on the record stays up when the record's request is read again (the same id)", async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('request-record');
        await surface('triage-dialog');
        // A press on the record (openModal) or a refresh hands a new object for the same request.
        h.selectedRequest = { id: 'SR-1' };
        rerender(<AppContent />);
        rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(true);
        expect((await surface('triage-dialog')).getAttribute('data-request')).toBe('SR-1');
    });

    it('a control that names one starts that one', async () => {
        const { preloadDialog } = await import('../lib/screenPreload');
        for (const key of ['ad-hoc', 'unit', 'notice'] as const) preloadDialog(key);
        await settled();
        expect([...h.askedFor].sort()).toEqual(['CreateAdHocRequestModal', 'NoticeModal', 'UnitModal']);

    });
});

describe('the chips\' gate is answered once, above the whole tenant tree', () => {
    it('every surface AppContent draws, the banner, the voice and the search providers are inside the one ChipLinksProvider', () => {
        applyBoot({ currentUser: member() });
        render(<DashboardApp subdomain="lyra" />);
        expect(screen.getAllByTestId('chip-links')).toHaveLength(1);
        const gate = screen.getByTestId('chip-links');
        for (const id of ['the-feed', 'dashboard-tree', 'member-home', 'deploy-banner', 'radio-provider', 'search-provider']) {
            expect(gate, id).toContainElement(screen.getByTestId(id));
        }
    });
});

describe('the one feed is mounted once, above the whole app', () => {
    it('every surface AppContent draws, the bell and Home among them, is inside it', () => {
        applyBoot({ currentUser: member() });
        render(<DashboardApp subdomain="lyra" />);
        expect(screen.getAllByTestId('the-feed')).toHaveLength(1);
        expect(screen.getByTestId('the-feed')).toContainElement(screen.getByTestId('dashboard-tree'));
        expect(screen.getByTestId('the-feed')).toContainElement(screen.getByTestId('member-home'));
    });
});

// The keyless browser: the dashboard's live updates start from the session's org over our own stream (DataCore,
// lib/liveClient.ts), whatever the boot config holds.
describe('the keyless browser: the live stream starts from the session, not the boot config', () => {
    it('opens the stream for the member org with the boot config unread', () => {
        applyBoot({ currentUser: member() });
        h.notifyDbConnected.mockClear();
        h.config = {};
        const first = mount();
        expect(h.notifyDbConnected).toHaveBeenCalledWith(member().organizationId);
        first.unmount();
        h.notifyDbConnected.mockClear();
        h.config = { buildVersion: '16.0.0' };
        mount();
        expect(h.notifyDbConnected).toHaveBeenCalledWith(member().organizationId);
    });

    // A close stops the stream; the closed page lifting in place (the heartbeat, no reload, no remount) must open it
    // again, or the dashboard draws with no live updates for the rest of the tab's life.
    it('the closed page lifting in place opens the stream again; the closed page itself asks for none', () => {
        applyBoot({ currentUser: member(), platformSettings: { maintenance_mode: true, maintenance_message: 'Back at 09:00.' } });
        h.notifyDbConnected.mockClear();
        const view = mount();
        expect(screen.getByText('Back at 09:00.')).toBeInTheDocument();
        expect(h.notifyDbConnected).not.toHaveBeenCalled();
        h.platformSettings = { maintenance_mode: false };
        view.rerender(<AppContent />);
        expect(screen.queryByText('Back at 09:00.')).toBeNull();
        expect(h.notifyDbConnected).toHaveBeenCalledTimes(1);
        // The first ready resyncs: a tab that booted into the close holds what it read while it was closed.
        expect(h.notifyDbConnected).toHaveBeenCalledWith(member().organizationId, { recover: true });
    });
});

// The shell's focus and its sidebar. A view change hands focus to the new page's h1 (never the first page the tab opens on);
// the skip link is the first stop and goes to the page's start; <main> is the skip link's target; and no page folds the
// sidebar on arrival or opens it on leaving.
describe('the shell\'s focus and its sidebar', () => {
    const tick = () => act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
    beforeEach(async () => {
        const { viewCodeOf } = await import('../lib/screenPreload');
        for (const view of ['dashboard', 'status']) await viewCodeOf(view)?.preload();
        h.setIsSidebarCollapsed.mockReset();
    });

    it('the first page takes no focus; a view change hands it to the new page\'s h1', async () => {
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('member-home');
        await tick();
        expect(document.activeElement).toBe(document.body);
        h.activeView = 'status';
        rerender(<AppContent />);
        await surface('status-view');
        await tick();
        const heading = screen.getByRole('heading', { level: 1, name: 'What\'s working' });
        expect(document.activeElement).toBe(heading);
        expect(heading).toHaveAttribute('tabindex', '-1');
    });

    it('a member who pressed a key after the change keeps their place', async () => {
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('member-home');
        const skip = screen.getByTestId('skip-to-content');
        skip.focus();
        h.activeView = 'status';
        rerender(<AppContent />);
        fireEvent.keyDown(document, { key: 'Tab' });
        await surface('status-view');
        await tick();
        expect(document.activeElement).toBe(skip);
    });

    it('main is the skip link\'s target, the skip link is the shell\'s first stop, and pressing it lands on the page\'s start', async () => {
        applyBoot({ currentUser: member() });
        const { container } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('member-home');
        const main = container.querySelector('main') as HTMLElement;
        expect(main.id).toBe('main');
        const skip = screen.getByRole('link', { name: 'Skip to content' });
        expect(skip).toHaveAttribute('href', '#main');
        expect(skip.className.split(/\s+/)).toEqual(expect.arrayContaining(['sr-only', 'focus:not-sr-only']));
        const shell = container.querySelector('[data-shell-root]') as HTMLElement;
        expect(shell.querySelector('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')).toBe(skip);
        fireEvent.click(skip);
        // Home's stub draws no h1: the main landmark itself takes focus.
        expect(document.activeElement).toBe(main);
    });

    it('no page folds the sidebar on arrival or opens it on leaving (the member\'s choice stands)', async () => {
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('member-home');
        for (const view of ['people-ops', 'academy', 'wiki', 'status', 'dashboard']) {
            h.activeView = view;
            rerender(<AppContent />);
        }
        expect(h.setIsSidebarCollapsed).not.toHaveBeenCalled();
    });
});


// A Client's shared member pages (Help, the legal pages, Settings, Marketplace, Blueprints) fall through to the member switch,
// so the page they draw owns its frame as it does for a member; a key a Client may not open draws their Home.
describe('a Client on a shared member page: the page owns its frame', () => {
    it.each([['tos', 'tos-page'], ['help', 'help-page']])('a Client on %s: main gives the page the whole frame, no padding', async (view, testid) => {
        h.isClient = true;
        h.activeView = view;
        applyBoot({ currentUser: member() });
        const { container } = mount();
        await screen.findByTestId(testid);
        const main = container.querySelector('[data-main-view]') as HTMLElement;
        expect(main).toHaveClass('overflow-hidden');
        expect(main).not.toHaveClass('p-4');
    });

    it('a Client on a member page they may not open gets their Home, on the padding of main', async () => {
        h.isClient = true;
        h.activeView = 'status';
        applyBoot({ currentUser: member() });
        const { container } = mount();
        await screen.findByTestId('client-home');
        expect(container.querySelector('[data-main-view]')).toHaveClass('overflow-y-auto', 'p-4');
    });
});

// Direction A: a Client is served in the org's top bar in place of the sidebar and the member header; a member keeps both
// exactly.
describe("the shell by tier: the org's top bar for a Client, the sidebar and header for a member", () => {
    it('a Client: the top bar, no sidebar, no member header, and the page in <main> beside Help', async () => {
        h.isClient = true;
        h.headerView = '';
        applyBoot({ currentUser: member({ role: 'Client' }) });
        h.perms = new Set(['request:create']);
        const { container } = mount();
        await screen.findByTestId('client-home');
        expect(screen.getByTestId('dashboard-tree')).toHaveAttribute('data-client-top-bar');
        expect(h.headerView).toBe('');
        expect(container.querySelector('[data-main-view]')).not.toBeNull();
        // The client's foot is the shell's, under every page, after <main>. It meets the screen's foot, so <main> reserves
        // neither the home indicator's inset nor the dock line's room under it (never paid twice).
        const foot = screen.getByTestId('client-footer');
        const main = container.querySelector('[data-main-view]') as HTMLElement;
        expect(main.contains(foot)).toBe(false);
        expect(main.className).not.toMatch(/--shell-inset-bottom|--dock-line-h/);
    });

    it('a member: the sidebar and the header, never the top bar', async () => {
        h.headerView = '';
        applyBoot({ currentUser: member({ role: 'Admin' }) });
        h.perms = new Set(ADMIN_PERMS);
        mount();
        await surface('member-home');
        expect(screen.getByTestId('dashboard-tree')).not.toHaveAttribute('data-client-top-bar');
        expect(h.headerView).toBe('dashboard');
        expect(screen.queryByTestId('client-footer')).toBeNull();
        // A member's <main> meets the screen's foot: it keeps the inset and the dock line's room.
        expect((document.querySelector('[data-main-view]') as HTMLElement).className).toMatch(/--shell-inset-bottom/);
    });
});

// AppContent reads the data value by field (useDataField), never whole. Under the field store DataProvider gives, with
// useData() refused, it renders; a slice it does not read commits nothing, one it reads commits.
describe('AppContent reads the data value by field', () => {
    it('under the field store it never reads the whole value: the Wiki tree commits nothing, the branding commits', async () => {
        const { createDataFieldStore, DataFieldContext } = await import('../contexts/dataFieldContext');
        type Value = Parameters<typeof createDataFieldStore>[0];
        h.refuseWhole = true;
        applyBoot({ currentUser: member() });
        const store = createDataFieldStore({
            brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' },
            openGraphConfig: {},
            hydratedServiceRequests: [],
            notifyDbConnected: h.notifyDbConnected,
            platformSettings: undefined,
            orgMeta: undefined,
            deleteBulletin: vi.fn(),
            wikiPages: [],
        } as unknown as Value);
        let commits = 0;
        render(
            <DataFieldContext value={store}>
                <React.Profiler id="app" onRender={() => { commits += 1; }}><AppContent /></React.Profiler>
            </DataFieldContext>,
        );
        await surface('member-home');
        await act(async () => { await Promise.resolve(); });
        let before = commits;
        act(() => store.set({ ...store.get(), wikiPages: [{ id: 'p1' }] } as unknown as Value));
        expect(commits - before).toBe(0);
        before = commits;
        act(() => store.set({ ...store.get(), brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra-2.png' } } as unknown as Value));
        expect(commits - before).toBeGreaterThan(0);
    });
});

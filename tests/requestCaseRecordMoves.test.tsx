import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UiMockRoot } from './helpers/uiContextMock';
import { render, screen, cleanup, act } from '@testing-library/react';
import type { BanNotice, SetupState } from '../types';
import { clearHandleChangeDismissal } from '../lib/handleChangeDismiss';
import { releaseSetupWizard } from '../hooks/useSetupWizardHold';

// =============================================================================
// A record that moves under a view that stays. The REAL AppContent against mocked contexts and stub surfaces (the
// dashboardGates harness).
//   - the requests list's Triage and Dispatch are lowered when the list is left, so a dialog whose code lands late
//     never opens over another request's record or the next view; while the list is on screen the ask stands;
//   - the request record is keyed by its request: another one is a fresh view (none of the last one's Stand down, Refuse
//     reason, draft or tab), and a refresh of the same one keeps it mounted;
//   - the retired v15 application file's key (`case-file-detail`) mounts the redirect to the case it names.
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
    // The case People Ops holds (useUI().peopleOpsCase), the People Ops page and tab, and the way there; how many times the
    // request record was mounted.
    peopleOpsCase: null as string | null,
    peopleOpsPage: null as string | null,
    peopleOpsTab: null as string | null,
    openPeopleOps: vi.fn(),
    recordMounts: 0,
    askedFor: [] as string[],
    // The record's Triage dialog asked for (its flag), lowered through its setter.
    triageOpen: false,
    // The Client thread's Rate dialog asked for (its flag), lowered through its setter.
    rateOpen: false,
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
}));

const gate = vi.hoisted(() => { let release: () => void = () => undefined; const p = new Promise<void>((r) => { release = r; }); return { p, release: () => release() }; });
const rateGate = vi.hoisted(() => { let release: () => void = () => undefined; const p = new Promise<void>((r) => { release = r; }); return { p, release: () => release() }; });
// vi.mock factories are hoisted above every import, so the helpers they call live in vi.hoisted.
const { passthrough, stubEl, nothing, noopSet, setTriage, setRate, STAND_DOWN_ID } = vi.hoisted(() => ({
    /** The Client's Rate flag's setter: one function for the test's life. */
    setRate: (v: boolean) => { h.rateOpen = v; },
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
    useData: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' },
        openGraphConfig: {},
        hydratedServiceRequests: [],
        notifyDbConnected: h.notifyDbConnected,
        platformSettings: h.platformSettings,
        orgMeta: h.orgMeta,
        deleteBulletin: vi.fn(),
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    ...passthrough('ConfigProvider'),
    useConfig: () => ({ themeConfig: h.themeConfig, orgSuspended: h.orgSuspended, setupState: h.setupState }),
}));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/UIContext', async () => (await import('./helpers/uiContextMock')).uiContextMock(() => ({
    activeView: h.activeView, setActiveView: h.setActiveView,
    isMobileSidebarOpen: false, setIsMobileSidebarOpen: vi.fn(),
    isSidebarCollapsed: false, setIsSidebarCollapsed: vi.fn(),
    toasts: [], removeToast: vi.fn(), addToast: vi.fn(),
    operationAlert: h.operationAlert, setOperationAlert: vi.fn(), volume: 1,
    isIssueEamModalOpen: h.composerOpen,
    setIsIssueEamModalOpen: (v: boolean) => { h.composerOpen = v; h.setComposerOpen(v); },
    openModal: vi.fn(), viewRequestDetails: vi.fn(),
    isTriageModalOpen: h.triageOpen, setIsTriageModalOpen: setTriage,
    isCompleteModalOpen: false, isRateRequestModalOpen: h.rateOpen, isAddResponderModalOpen: false, isUpdateRequestModalOpen: false, isDispatchModalOpen: false,
    setIsCompleteModalOpen: noopSet, setIsRateRequestModalOpen: setRate, setIsAddResponderModalOpen: noopSet, setIsUpdateRequestModalOpen: noopSet, setIsDispatchModalOpen: noopSet,
    confirmState: { isOpen: h.confirmOpen, options: { title: 'Discard your changes?' }, resolve: h.confirmResolve }, closeConfirm: h.closeConfirm, confirm: vi.fn(),
    viewDossier: vi.fn(),
    selectedOperation: h.selectedOperation, selectedRequest: h.selectedRequest, peopleOpsCase: h.peopleOpsCase, peopleOpsPage: h.peopleOpsPage, peopleOpsTab: h.peopleOpsTab, openPeopleOps: h.openPeopleOps, selectedBulletin: null, viewingMember: null, isRadioOpen: false,
})));
// The one feed the bell and Home take, marked so the last block can say where it is mounted.
vi.mock('../contexts/ActionRequiredProvider', () => ({
    ActionRequiredProvider: ({ children }: { children: React.ReactNode }) => <div data-testid="the-feed">{children}</div>,
}));
vi.mock('../contexts/DutyLineProvider', () => passthrough('DutyLineProvider'));
vi.mock('../contexts/MarketplaceLiveWorkContext', () => passthrough('MarketplaceLiveWorkProvider'));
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
    vi.doMock(`../contexts/${path}`, () => passthrough(name));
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
// A request's record: which one it MOUNTED for (its own state is that one's), and how often it mounted.
vi.mock('../components/views/operations/ServiceRequestDetailView', () => ({
    default: function RequestRecord(p: { request: { id: string } }) {
        const [mountedFor] = React.useState(() => { h.recordMounts += 1; return p.request.id; });
        return React.createElement('div', { 'data-testid': 'request-record', 'data-mounted-for': mountedFor }, p.request.id);
    },
}));
// The v15 case views' redirect: which case it was handed (its own move is tests/caseFileUi.test.tsx's).
vi.mock('../components/views/peopleOps/caseFile/LegacyCaseRedirect', () => ({
    default: function Redirect(p: { caseId?: string | null; storedKey?: string }) {
        return React.createElement('div', { 'data-testid': 'legacy-redirect', 'data-case': p.caseId ?? '', 'data-stored-key': p.storedKey ?? '' });
    },
}));
vi.mock('../components/views/operations/ServiceRequestsView', () => stubEl('requests-list'));
vi.mock('../components/modals/TriageRequestModal', async () => { await gate.p; return stubEl('triage-dialog', (p) => ({ 'data-request': (p.request as { id?: string } | undefined)?.id })); });
vi.mock('../components/views/client/ClientThreadView', () => stubEl('client-thread'));
vi.mock('../components/ui/RadioOverlay', nothing);
vi.mock('../components/ui/RadioWidget', nothing);
vi.mock('../components/utility/NotificationListener', nothing);
vi.mock('../components/utility/DeployUpdateBanner', nothing);
// The app's one question: drawn (with its title) only while it is asked.
vi.mock('../components/modals/ConfirmDialog', () => ({
    default: (p: { isOpen: boolean; options: { title?: string }; onConfirm: () => void; onCancel: () => void }) => (p.isOpen ? React.createElement('div', { 'data-testid': 'confirm-dialog' }, p.options.title,
        React.createElement('button', { type: 'button', onClick: p.onConfirm }, 'Discard'), React.createElement('button', { type: 'button', onClick: p.onCancel }, 'Keep editing')) : null),
}));
vi.mock('../components/modals/CreateRequestModal', nothing);
vi.mock('../components/modals/RateRequestModal', async () => { await rateGate.p; return stubEl('rate-dialog', (p) => ({ 'data-request': (p.request as { id?: string } | undefined)?.id })); });
for (const name of ['CompleteRequestModal', 'AddResponderModal', 'CreateAdHocRequestModal', 'UpdateRequestModal', 'UnitModal', 'NoticeModal']) {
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
vi.mock('../components/views/status/StatusView', () => stubEl('status-view'));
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

const { AppContent } = await import('../DashboardApp');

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
    h.peopleOpsCase = null;
    h.peopleOpsPage = null;
    h.peopleOpsTab = null;
    h.openPeopleOps.mockReset();
    h.recordMounts = 0;
    h.askedFor = [];
    h.triageOpen = false;
    h.rateOpen = false;
    h.confirmOpen = false;
    h.confirmResolve.mockClear();
    h.closeConfirm.mockClear();
    h.setComposerOpen.mockReset();
    clearHandleChangeDismissal();
    releaseSetupWizard();
    window.history.replaceState({}, '', '/');
});
afterEach(() => {
    cleanup();
    clearHandleChangeDismissal();
    releaseSetupWizard();
});

// RULE: a dialog asked from the requests list belongs to the list: leaving the list lowers it. (The first test releases the
// Triage dialog's code; the ones after it run with the code loaded.)
describe('the requests list: Triage and Dispatch asked from a row are lowered when the list is left', () => {
    const settled = () => act(async () => { await vi.dynamicImportSettled(); await new Promise((r) => setTimeout(r, 20)); });

    it("Triage pressed on SR-1's row while its code loads, then SR-2's row opened: no Triage dialog opens over SR-2", async () => {
        h.activeView = 'requests';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true; // ServiceRequestsView:794 openTriageModal(r) -> openModal sets selectedRequest SR-1 and the flag
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('requests-list');
        none('triage-dialog'); // code still loading: nothing drawn, the list still takes presses
        // The member presses another row (ServiceRequestsView:467 viewRequestDetails(SR-2)).
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-2' };
        rerender(<AppContent />);
        await surface('request-record');
        rerender(<AppContent />);
        gate.release();
        await settled();
        rerender(<AppContent />);
        await settled();
        const drawn = screen.queryByTestId('triage-dialog');
        // Wanted: nothing; the member never pressed Triage on SR-2.
        expect({ flag: h.triageOpen, dialogFor: drawn?.getAttribute('data-request') ?? null }).toEqual({ flag: false, dialogFor: null });
    });

    it('the list left for another view (the sidebar) lowers the ask', async () => {
        h.activeView = 'requests';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('requests-list');
        h.activeView = 'dashboard';
        rerender(<AppContent />);
        await surface('member-home');
        await settled();
        expect(h.triageOpen).toBe(false);
        rerender(<AppContent />);
        none('triage-dialog');
    });

    it('while the list stays on screen the ask stands: the dialog opens for the row it was pressed on', async () => {
        h.activeView = 'requests';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('requests-list');
        rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(true);
        expect((await surface('triage-dialog')).getAttribute('data-request')).toBe('SR-1');
    });

    it('the record: asked on SR-1, a move to SR-2 lowers it; a press on SR-2 (new object, same id) opens for SR-2 and stays through a refresh', async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member() });
        h.triageOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        expect((await surface('triage-dialog')).getAttribute('data-request')).toBe('SR-1');
        h.selectedRequest = { id: 'SR-2' };
        rerender(<AppContent />); rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(false);
        rerender(<AppContent />);
        none('triage-dialog');
        // The record's own Triage: openModal(setIsTriageModalOpen, request) -> setSelectedRequest(request) + the flag.
        h.selectedRequest = { id: 'SR-2' };
        h.triageOpen = true;
        rerender(<AppContent />); rerender(<AppContent />);
        await settled();
        rerender(<AppContent />);
        expect(h.triageOpen).toBe(true);
        expect((await surface('triage-dialog')).getAttribute('data-request')).toBe('SR-2');
        // A realtime refresh hands a new object for SR-2 while it is open.
        h.selectedRequest = { id: 'SR-2' };
        rerender(<AppContent />); rerender(<AppContent />);
        await settled();
        expect(h.triageOpen).toBe(true);
    });
});

// The Client's Rate, asked on the thread while its code loads, belongs to the thread: leaving it, or a move to another
// request, lowers it. (The first test releases the dialog's code.)
describe("the Client's thread: Rate asked while its code loads is lowered when the thread is left", () => {
    const settled = () => act(async () => { await vi.dynamicImportSettled(); await new Promise((r) => setTimeout(r, 20)); });
    const asClient = () => {
        h.isClient = true;
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-1' };
        applyBoot({ currentUser: member({ role: 'Client' }) });
    };

    it('Rate pressed cold, then the sidebar: no dialog opens over the next view', async () => {
        asClient();
        h.rateOpen = true; // ClientThreadView's Rate: openModal(setIsRateRequestModalOpen, request)
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('client-thread');
        none('rate-dialog');
        h.activeView = 'dashboard';
        rerender(<AppContent />);
        await surface('client-home');
        rateGate.release();
        await settled();
        rerender(<AppContent />);
        await settled();
        expect(h.rateOpen).toBe(false);
        none('rate-dialog');
    });

    it('a move to another request lowers it; a press that lands on the thread opens it for that request', async () => {
        asClient();
        h.rateOpen = true;
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        await surface('client-thread');
        h.selectedRequest = { id: 'SR-2' };
        rerender(<AppContent />); rerender(<AppContent />);
        await settled();
        expect(h.rateOpen).toBe(false);
        rerender(<AppContent />);
        none('rate-dialog');
        // The thread's own Rate on SR-2 (openModal sets the request, the same id, and the flag): it stands and opens.
        h.selectedRequest = { id: 'SR-2' };
        h.rateOpen = true;
        rerender(<AppContent />); rerender(<AppContent />);
        await settled();
        rerender(<AppContent />);
        expect(h.rateOpen).toBe(true);
        expect((await surface('rate-dialog')).getAttribute('data-request')).toBe('SR-2');
    });
});

// RULE: another request is another record, another case another case file: a fresh view, never the last one's own state.
// A refresh of the same one (a new object, the same id) keeps the view mounted.
describe('the request record is keyed by what it shows; the retired application file is a redirect', () => {
    it('a move to another request mounts a fresh record; a refresh of the same request does not', async () => {
        h.activeView = 'request-detail';
        h.selectedRequest = { id: 'SR-AAA111' };
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        expect((await surface('request-record')).getAttribute('data-mounted-for')).toBe('SR-AAA111');
        h.selectedRequest = { id: 'SR-BBB222' };
        rerender(<AppContent />);
        expect(screen.getByTestId('request-record')).toHaveAttribute('data-mounted-for', 'SR-BBB222');
        const mounts = h.recordMounts;
        h.selectedRequest = { id: 'SR-BBB222' };
        rerender(<AppContent />);
        expect(screen.getByTestId('request-record')).toHaveAttribute('data-mounted-for', 'SR-BBB222');
        expect(h.recordMounts).toBe(mounts);
    });

    // The v15 application file is retired onto the case file. Its key, held in the app or read from an old link, is the case
    // it names (People Ops' case), opened in place by the redirect; naming none, People Ops' landing.
    it('the retired key mounts the redirect to the case People Ops holds, and to none when it holds none', async () => {
        h.perms.add('hr:view');
        h.activeView = 'case-file-detail';
        h.peopleOpsCase = 'case-1';
        applyBoot({ currentUser: member() });
        const { rerender } = render(<AppContent />, { wrapper: UiMockRoot });
        const redirect = await surface('legacy-redirect');
        expect(redirect).toHaveAttribute('data-case', 'case-1');
        expect(redirect).toHaveAttribute('data-stored-key', '');
        expect(screen.queryByTestId('case-file')).toBeNull();
        h.peopleOpsCase = null;
        rerender(<AppContent />);
        expect(screen.getByTestId('legacy-redirect')).toHaveAttribute('data-case', '');
    });
});

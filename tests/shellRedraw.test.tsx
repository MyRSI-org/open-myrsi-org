import React, { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { DataContextType } from '../types';

// =============================================================================
// The shell's own state never redraws the open page. The REAL AppContent under the REAL UIProvider (the notification,
// navigation and modal registry providers), the REAL AuthProvider's merge and the REAL ActivityProvider (its idle minute),
// and the shell's data fields from a real field store. The pages are sentinels that count their renders, each inside a React
// Profiler that counts its commits: a toast, the question, the sound volume, the idle tick, a dialog opening or closing, the
// radio, the phone's drawer, the duty flag, an operation alert and a requests change the page does not draw each commit the
// open page 0 times, on Home, on the requests list and on a request's record. What each moves still lands where it is drawn
// (the toast in the stack, the question, the dialog, the alert), so a zero here is the page left alone, never the act lost.
// Every one of those acts committed the open page once (the requests change on Home and on the record too).
// =============================================================================

const h = vi.hoisted(() => ({
    renders: {} as Record<string, number>,
    commits: {} as Record<string, number>,
    toastsShown: 0,
    confirmShown: false,
    perms: new Set<string>(['request:view', 'request:dispatch', 'request:triage']),
}));

const { passthrough, nothing, sentinel, session, push } = vi.hoisted(() => {
    const user = { id: 7, name: 'mira.vaunt', avatarUrl: '', role: 'Member', rsiHandle: 'MiraVaunt', organizationId: 'org-1', permissions: [] as string[] };
    return {
        passthrough: (name: string) => ({ [name]: ({ children }: { children: unknown }) => children }),
        nothing: () => ({ default: () => null }),
        /** A page that counts its renders, and its commits through a Profiler of its own. */
        sentinel: (name: string) => ({
            default: function SentinelPage() {
                h.renders[name] = (h.renders[name] ?? 0) + 1;
                return React.createElement(Profiler, { id: name, onRender: () => { h.commits[name] = (h.commits[name] ?? 0) + 1; } },
                    React.createElement('div', { 'data-testid': `page-${name}` }));
            },
        }),
        // The session's value is one object for the test's life, as SessionProvider's memoised value is between its changes.
        session: {
            currentUser: user, pendingUser: null, isLoadingAuth: false, isInitialized: true, needsSetup: false, authError: null,
            clearAuthError: () => undefined, handleLogin: () => undefined, orgNotFound: false, banNotice: null, platformOutage: null,
            bootError: false, slug: 'lyra', hasPermission: (p: string) => h.perms.has(p), logout: () => undefined,
            sessionStartTime: { current: '' },
        },
        push: { isPushActive: true, subscribeToPush: async () => undefined, checkPushSubscription: async () => true },
    };
});

// The session and push providers stand in; the AuthProvider's merge and the ActivityProvider are the real ones.
vi.mock('../contexts/SessionContext', () => ({
    ...passthrough('SessionProvider'),
    useSession: () => session,
    useFormatDate: () => ({ prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: (s: string) => s, formatDateTime: (s: string) => s }),
}));
vi.mock('../contexts/PushNotificationContext', () => ({ ...passthrough('PushNotificationProvider'), usePushNotification: () => push }));
vi.mock('../contexts/ConfigContext', () => {
    const config = { themeConfig: { enabled: false }, orgSuspended: false, setupState: null, maintenance: null };
    return { ...passthrough('ConfigProvider'), useConfig: () => config, usePlatformNoticesFeed: () => null, useMaintenanceStampNote: () => () => undefined };
});
vi.mock('../contexts/DataContext', () => ({
    ...passthrough('DataProvider'),
    defaultIconUrl: '/media/cross-swords.png',
    useData: () => { throw new Error('the shell read the whole data value (useData); it reads by field'); },
}));
vi.mock('../hooks/useJumpTo', () => {
    const gate = { hasPermission: (p: string) => h.perms.has(p), isClient: false, features: undefined, governmentsEnabled: false };
    return { useViewGateContext: () => gate };
});
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({ data: {} })), getServiceRequest: vi.fn() } }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined, playCachedSoundIfAllowed: () => undefined, prefetchSound: () => undefined }));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/ActionRequiredProvider', () => passthrough('ActionRequiredProvider'));
vi.mock('../contexts/DutyLineProvider', () => passthrough('DutyLineProvider'));
vi.mock('../contexts/ReadMemoryProvider', () => passthrough('ReadMemoryProvider'));
vi.mock('../contexts/MarketplaceLiveWorkContext', () => passthrough('MarketplaceLiveWorkProvider'));
vi.mock('../contexts/EamContext', () => passthrough('EamProvider'));
vi.mock('../components/help/report/ReportSheetHost', async (orig) => ({ ...(await orig<object>()), ...passthrough('ReportSheetProvider') }));
vi.mock('../components/help/panel/helpPanelContext', async (orig) => ({ ...(await orig<object>()), ...passthrough('HelpPanelProvider') }));
for (const [path, name] of [
    ['DataCoreContext', 'DataCoreProvider'], ['MembersContext', 'MembersProvider'], ['OperationsContext', 'OperationsProvider'],
    ['HRContext', 'HRProvider'], ['WarehouseContext', 'WarehouseProvider'], ['FleetContext', 'FleetProvider'],
    ['GovernmentContext', 'GovernmentProvider'], ['RequestsContext', 'RequestsProvider'], ['AnnouncementsContext', 'AnnouncementsProvider'],
    ['FinancesContext', 'FinancesProvider'], ['QuartermasterContext', 'QuartermasterProvider'], ['RadioContext', 'RadioProvider'],
    ['SearchContext', 'SearchProvider'], ['PersistentNotificationsContext', 'PersistentNotificationsProvider'], ['HIDPTTContext', 'HIDPTTProvider'],
] as const) {
    vi.doMock(`../contexts/${path}`, () => passthrough(name));
}

// The pages: sentinels.
vi.mock('../components/views/operations/DashboardView', () => sentinel('home'));
vi.mock('../components/views/operations/ServiceRequestsView', () => sentinel('requests'));
vi.mock('../components/views/operations/ServiceRequestDetailView', () => sentinel('record'));
// The shell's chrome renders nothing here (its own tests render it); the stack and the question say what they hold.
vi.mock('../components/shared/ui/surface/Toast', () => ({ default: (p: { toasts: readonly unknown[] }) => { h.toastsShown = p.toasts.length; return null; } }));
vi.mock('../components/modals/ConfirmDialog', () => ({ default: (p: { isOpen: boolean }) => { h.confirmShown = p.isOpen; return null; } }));
vi.mock('../components/modals/CreateRequestModal', () => ({ default: () => React.createElement('div', { 'data-testid': 'create-request-dialog' }) }));
vi.mock('../components/modals/OperationAlertModal', () => ({ default: (p: { message: string }) => React.createElement('div', { 'data-testid': 'op-alert' }, p.message) }));
for (const path of [
    'layout/Sidebar', 'layout/Header', 'layout/ClientTopBar', 'layout/AddressableRecords', 'layout/JumpTo', 'layout/ShellGovernment',
    'layout/ScreenCodeHost', 'layout/HeldCard', 'layout/OfflineBanner', 'layout/AlertsPrompt', 'help/HelpPanel',
    'shared/OnlyCitizensOverlay', 'ui/PlatformNoticeSlot', 'ui/OrgCapEnforcement', 'ui/RadioOverlay', 'ui/RadioWidget',
    'utility/NotificationListener', 'utility/DeployUpdateBanner', 'eam/EamBandStack', 'eam/EamTakeover', 'eam/EamMessageCard',
    'modals/TriageRequestModal',
] as const) {
    vi.doMock(`../components/${path}`, nothing);
}
vi.mock('../components/layout/JumpToSources', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/layout/TenantSurface', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

const { AppContent } = await import('../DashboardApp');
const { UIProvider } = await import('../contexts/UIContext');
const { AuthProvider } = await import('../contexts/AuthContext');
const { useNotification } = await import('../contexts/NotificationContext');
const { useNavActions } = await import('../contexts/useNavActions');
const { useModalRegistry } = await import('../contexts/ModalRegistryContext');
const { useActivity } = await import('../contexts/ActivityContext');
const { createDataFieldStore, DataFieldContext } = await import('../contexts/dataFieldContext');

type Grab = {
    notify: ReturnType<typeof useNotification>;
    nav: ReturnType<typeof useNavActions>;
    modal: ReturnType<typeof useModalRegistry>;
    idle: number;
};
const grab = {} as Grab;
function Probe() {
    const now: Grab = { notify: useNotification(), nav: useNavActions(), modal: useModalRegistry(), idle: useActivity().idleTime };
    React.useLayoutEffect(() => { Object.assign(grab, now); });
    return null;
}

const REQUEST = { id: 'SR-1001', status: 'Submitted', clientId: 3, assignedMemberIds: [] as number[] };
const OTHER = { id: 'SR-1002', status: 'Submitted', clientId: 4, assignedMemberIds: [] as number[] };

function mount() {
    const store = createDataFieldStore({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' }, openGraphConfig: {}, hydratedServiceRequests: [REQUEST],
        notifyDbConnected: vi.fn(), platformSettings: undefined, orgMeta: undefined,
    } as unknown as DataContextType);
    render(
        <DataFieldContext value={store}>
            <UIProvider>
                <AuthProvider>
                    <Probe />
                    <AppContent />
                </AuthProvider>
            </UIProvider>
        </DataFieldContext>,
    );
    return store;
}

/** The renders and commits `page` makes while `act` runs (and settles). */
async function redraws(page: string, run: () => unknown): Promise<{ renders: number; commits: number }> {
    const r0 = h.renders[page] ?? 0;
    const c0 = h.commits[page] ?? 0;
    await act(async () => { await run(); });
    return { renders: (h.renders[page] ?? 0) - r0, commits: (h.commits[page] ?? 0) - c0 };
}
const NONE = { renders: 0, commits: 0 };

/** A toast, the question, the idle minute and a requests change the page does not draw, each 0 page commits. */
async function notificationActsLeave(page: string, store: ReturnType<typeof createDataFieldStore>) {
    expect(await redraws(page, () => grab.notify.addToast('Saved', null, '', { variant: 'success' }))).toEqual(NONE);
    expect(h.toastsShown).toBe(1);
    expect(await redraws(page, () => grab.notify.addToast('Saved again', null, '', { variant: 'info' }))).toEqual(NONE);
    expect(h.toastsShown).toBe(2);
    expect(await redraws(page, () => grab.notify.removeToast('nothing-by-that-id'))).toEqual(NONE);

    let answered: Promise<boolean> | null = null;
    expect(await redraws(page, () => { answered = grab.notify.confirm({ title: 'Discard your changes?', message: 'x' }); })).toEqual(NONE);
    expect(h.confirmShown).toBe(true);
    expect(await redraws(page, () => grab.notify.closeConfirm())).toEqual(NONE);
    expect(h.confirmShown).toBe(false);
    void answered;

    const idleBefore = grab.idle;
    expect(await redraws(page, () => { vi.advanceTimersByTime(60_000); })).toEqual(NONE);
    expect(grab.idle).toBe(idleBefore + 1);

    // A requests change that leaves the open request's row as it was.
    expect(await redraws(page, () => store.set({ ...store.get(), hydratedServiceRequests: [REQUEST, OTHER] } as DataContextType))).toEqual(NONE);
}

/** The sound volume, a dialog, the radio, the drawer, the sidebar's fold, the duty flag and an operation alert, each 0 page commits. */
async function shellFlagActsLeave(page: string) {
    expect(await redraws(page, () => grab.notify.setVolume(30))).toEqual(NONE);

    expect(await redraws(page, () => grab.modal.setIsCreateModalOpen(true))).toEqual(NONE);
    expect(screen.getByTestId('create-request-dialog')).toBeInTheDocument();
    expect(await redraws(page, () => grab.modal.setIsCreateModalOpen(false))).toEqual(NONE);
    expect(screen.queryByTestId('create-request-dialog')).toBeNull();

    expect(await redraws(page, () => grab.nav.setIsRadioOpen(true))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsRadioOpen(false))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsMobileSidebarOpen(true))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsMobileSidebarOpen(false))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsSidebarCollapsed(true))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsTogglingDuty(true))).toEqual(NONE);
    expect(await redraws(page, () => grab.nav.setIsTogglingDuty(false))).toEqual(NONE);

    expect(await redraws(page, () => grab.nav.setOperationAlert({ message: 'Form up at Port Olisar' }))).toEqual(NONE);
    expect(screen.getByTestId('op-alert')).toHaveTextContent('Form up at Port Olisar');
    expect(await redraws(page, () => grab.nav.setOperationAlert(null))).toEqual(NONE);
    expect(screen.queryByTestId('op-alert')).toBeNull();
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    h.renders = {};
    h.commits = {};
    h.toastsShown = 0;
    h.confirmShown = false;
    localStorage.removeItem('myrsi.sound.volume.v1');
    window.history.replaceState({}, '', '/');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the shell\'s own state never redraws the open page', () => {
    it('on Home', async () => {
        const store = mount();
        await screen.findByTestId('page-home');
        await notificationActsLeave('home', store);
        await shellFlagActsLeave('home');
    });

    it('on the requests list (its route wrapper reads the movers, never the dialogs\' flags)', async () => {
        const store = mount();
        await screen.findByTestId('page-home');
        await act(async () => { grab.nav.setActiveView('requests'); });
        await screen.findByTestId('page-requests');
        await notificationActsLeave('requests', store);
        await shellFlagActsLeave('requests');
    });

    it('on a request\'s record (its route wrapper redraws it for its own dialogs alone)', async () => {
        const store = mount();
        await screen.findByTestId('page-home');
        await act(async () => { grab.nav.viewRequestDetails(REQUEST as never); });
        await screen.findByTestId('page-record');
        await notificationActsLeave('record', store);
        await shellFlagActsLeave('record');
        // One of the record's own dialogs asked for: the record is told (dialogAsked), so it redraws.
        expect((await redraws('record', () => grab.modal.setIsTriageModalOpen(true))).renders).toBeGreaterThan(0);
    });
});

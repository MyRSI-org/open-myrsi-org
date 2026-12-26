import { timeBudget } from './helpers/timeBudget';
import { arbitraryValue, cssPx } from './helpers/cssLength';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
import { render, screen, cleanup, act, fireEvent, waitFor, within } from '@testing-library/react';
import { KIND_SPEC, type PlatformNoticeKind } from '../lib/platformNotices';
import type { PlatformNotice as Notice } from '../types';

// =============================================================================
// The shell's ONE full-width top stack (Kestrel: "across the TOP of the page"). Pinned on the REAL AppContent with the REAL
// notice slot, the REAL over-cap grace strip and the REAL deploy prompt.
//   - the stack spans the page: a direct child of the column-shaped shell root, ABOVE the row that holds the sidebar and
//     the content, and nothing in it narrows it;
//   - the order inside it: the org's EAM bands first, then MyRSI's notices, then the shell's own strips;
//   - What this harness stubs is not covered: the Sidebar (its phone drawer is a `fixed` modal the member opens) and
//     RadioOverlay, whose transient, pointer-events-none RX/TX chips (`fixed top-20 right-6`) may sit over a tall stack
//     while someone talks — an accepted overlap, like a toast.
//   - it is capped (it scrolls itself rather than pushing the app off a phone) and is not a stacking context or a
//     containing block, so the lockout overlays the cap check renders still cover the whole viewport.
// jsdom applies no media queries, so each width is checked by resolving the Tailwind breakpoint variants on the rendered
// classes (`sm:` 640, `md:` 768, `lg:` 1024, `xl:` 1280, `2xl:` 1536, `max-*`, `min-[Npx]:`): 390 (a phone), 1024, 1440.
// =============================================================================

type Viewer = { id: number; name: string; avatarUrl: string; role: string; rsiHandle: string; organizationId: string; permissions: string[] };

const h = vi.hoisted(() => ({
    currentUser: null as Viewer | null,
    perms: new Set<string>(),
    notices: [] as unknown[],
    orgMeta: null as null | Record<string, unknown>,
    /** The view on screen: `admin` is the full-screen console. */
    view: 'dashboard',
    /** This browser's push. On by default, so the alerts prompt stays away unless a case asks for it. */
    pushActive: true,
    subscribed: false,
    subscribeToPush: vi.fn<() => Promise<void>>(),
    checkPushSubscription: vi.fn<() => Promise<boolean>>(),
    addToast: vi.fn(),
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
        slug: 'lyra', hasPermission: (p: string) => h.perms.has(p), subscribeToPush: h.subscribeToPush, isPushActive: h.pushActive,
        checkPushSubscription: h.checkPushSubscription,
    }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    ...passthrough('DataProvider'),
    defaultIconUrl: '/media/cross-swords.png',
    useData: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '/media/lyra.png' }, openGraphConfig: {}, hydratedServiceRequests: [],
        notifyDbConnected: vi.fn(), platformSettings: undefined, deleteBulletin: vi.fn(), orgMeta: h.orgMeta,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    ...passthrough('ConfigProvider'),
    useConfig: () => ({ themeConfig: { enabled: false }, orgSuspended: false, setupState: null, maintenance: null, platformNotices: h.notices }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/IntelContext', () => ({ ...passthrough('IntelProvider'), useIntel: () => ({}) }));
vi.mock('../contexts/UIContext', async () => (await import('./helpers/uiContextMock')).uiContextMock(() => ({
    activeView: h.view, setActiveView: vi.fn(), isMobileSidebarOpen: false, setIsMobileSidebarOpen: vi.fn(),
    isSidebarCollapsed: false, setIsSidebarCollapsed: vi.fn(), toasts: [], removeToast: vi.fn(), addToast: h.addToast,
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
vi.mock('../components/views/week/WeekView', () => stubEl('week-view'));
vi.mock('../components/views/operations/DispatchCenterView', () => stubEl('dispatch-board'));
vi.mock('../components/layout/Header', () => stubEl('shell-header'));
// The full-screen admin console: its own frame is pinned in tests/adminConsole.test.tsx; here, where it sits.
vi.mock('../components/views/admin/AdminPanelView', () => stubEl('admin-console'));
vi.mock('../components/layout/AddressableRecords', nothing);
vi.mock('../components/layout/JumpTo', nothing);
// Jump to's sources wrap it; here they pass their children through.
vi.mock('../components/layout/JumpToSources', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/layout/TenantSurface', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/shared/ui/surface/Toast', nothing);
vi.mock('../components/shared/OnlyCitizensOverlay', nothing);
vi.mock('../components/ui/RadioOverlay', nothing);
vi.mock('../components/ui/RadioWidget', nothing);
vi.mock('../components/utility/NotificationListener', nothing);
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
vi.mock('../components/eam/EamBandStack', () => stubEl('eam-band-stack'));
vi.mock('../components/eam/EamTakeover', nothing);
vi.mock('../components/eam/EamMessageCard', nothing);
vi.mock('../components/eam/EamComposer', nothing);
vi.mock('../components/views/broadcasts/BroadcastsView', nothing);
vi.mock('../components/modals/OperationAlertModal', nothing);
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));

const { AppContent } = await import('../DashboardApp');
const { default: DeployUpdateBanner } = await import('../components/utility/DeployUpdateBanner');

// ── Tailwind breakpoints, resolved by hand (jsdom has no media queries) ──────────────────────────
const BREAKPOINT: Record<string, number> = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };
/** The utility a class applies at `width` with nothing hovered or focused, or null (another band, another state). */
function utilityAt(cls: string, width: number): string | null {
    const parts = cls.split(':');
    const utility = parts.pop() ?? '';
    for (const v of parts) {
        if (v in BREAKPOINT) { if (width < BREAKPOINT[v]) return null; continue; }
        const max = /^max-(sm|md|lg|xl|2xl)$/.exec(v);
        if (max) { if (width >= BREAKPOINT[max[1]]) return null; continue; }
        const minPx = /^min-\[(\d+)px\]$/.exec(v);
        if (minPx) { if (width < Number(minPx[1])) return null; continue; }
        const maxPx = /^max-\[(\d+)px\]$/.exec(v);
        if (maxPx) { if (width >= Number(maxPx[1])) return null; continue; }
        return null; // hover:, focus-visible:, motion-safe:, before:, group-…: not the element at rest
    }
    return utility;
}
const at = (el: Element, width: number): Set<string> =>
    new Set(Array.from(el.classList).map((c) => utilityAt(c, width)).filter((u): u is string => u !== null));
/** Fixed to the top edge of the viewport at `width`: what would cover the stack. */
const fixedToTop = (el: Element, width: number): boolean => {
    const u = at(el, width);
    return u.has('fixed') && (u.has('top-0') || u.has('inset-0') || u.has('inset-y-0') || [...u].some((c) => /^top-/.test(c)));
};

const notice = (kind: PlatformNoticeKind, over: Partial<Notice> = {}): Notice => ({
    id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-10-04T10:00:00Z', expiresAt: null, component: 'voice', stillWorks: 'What still works.',
    startsAt: '2026-10-04T10:40:00Z', endsAt: null, policyPath: null, updatedAt: '2026-10-04T10:00:00Z', ...over,
});

const admin = (): Viewer => ({ id: 7, name: 'mira.vaunt', avatarUrl: '', role: 'Admin', rsiHandle: 'MiraVaunt', organizationId: 'org-1', permissions: ['admin:user:update_role'] });
/** Over the cap, in grace (the server has not locked): an admin sees the grace strip. */
const IN_GRACE = { memberCount: 512, memberLimit: 500, pricingTier: 'standard', subscriptionStatus: 'active', isLocked: false, gracePeriodEndsAt: '2099-01-01T00:00:00Z' };

/** A deploy is detected: the booted build differs from the server's. */
async function deployLands(): Promise<void> {
    await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
    });
    await screen.findByTestId('deploy-update');
}

const WIDTHS = [390, 1024, 1440] as const;
const stack = () => screen.getByTestId('shell-top-stack');

beforeEach(() => {
    h.view = 'dashboard';
    h.currentUser = admin();
    h.perms = new Set(['admin:access', 'admin:user:update_role']);
    h.notices = [notice('incident'), notice('maintenance', { startsAt: '2099-01-01T03:00:00Z', endsAt: '2099-01-01T03:40:00Z' })];
    h.orgMeta = IN_GRACE;
    h.pushActive = true;
    h.subscribed = false;
    h.subscribeToPush.mockReset().mockImplementation(async () => { h.subscribed = true; });
    h.checkPushSubscription.mockReset().mockImplementation(async () => h.subscribed);
    h.addToast.mockReset();
    (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__ = 'build-booted';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ buildId: 'build-new' }) })));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    window.history.replaceState({}, '', '/');
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__;
});

const mountShell = async () => {
    const view = render(<><AppContent /><DeployUpdateBanner /></>);
    await screen.findByTestId('member-home');
    await deployLands();
    return view;
};

describe('the top stack spans the page, above the sidebar row', () => {
    it.each(WIDTHS)('at %ipx: a direct child of the column-shaped shell root, before the row holding the sidebar, the header and the content', async (width) => {
        await mountShell();
        const s = stack();
        const root = s.parentElement as HTMLElement;
        expect(at(root, width).has('flex')).toBe(true);
        expect(at(root, width).has('flex-col')).toBe(true);
        expect(at(root, width).has('h-dvh')).toBe(true);
        // The root clears the status bar for whatever is on top (the stack, the header, the console's bar); the phone
        // drawer, fixed outside it, clears it on its own (tests/sidebarShell.test.tsx).
        expect(at(root, width).has('pt-(--shell-inset-top)')).toBe(true);
        const sidebar = screen.getByTestId('dashboard-tree');
        const row = Array.from(root.children).find((c) => c.contains(sidebar)) as HTMLElement;
        expect(row).toBeDefined();
        expect(row).not.toBe(s);
        expect(row.contains(screen.getByTestId('shell-header'))).toBe(true);
        expect(row.contains(document.querySelector('main'))).toBe(true);
        expect(s.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(row.contains(s)).toBe(false);
        // The row takes the rest of the height, and may shrink under a tall stack.
        expect(at(row, width).has('flex-1')).toBe(true);
        expect(at(row, width).has('min-h-0')).toBe(true);
    });

    it.each(WIDTHS)('at %ipx: nothing narrows, hides or lifts the stack out of the flow', async (width) => {
        await mountShell();
        const u = at(stack(), width);
        for (const c of u) {
            expect(c, `stack class ${c}`).not.toMatch(/^(hidden|fixed|absolute|sticky|w-|max-w-|mx-auto|self-|basis-)/);
        }
        expect(u.has('shrink-0')).toBe(true);
    });
});

describe('inside the stack: the org first, then MyRSI, then the shell\'s own strips', () => {
    it('EAM bands, the notices (two bands), the over-cap grace strip, then the deploy prompt — in that order', async () => {
        await mountShell();
        // The grace strip is code of its own: it stands a moment after the shell.
        await screen.findByTestId('over-cap-grace', {}, { timeout: timeBudget(5_000) });
        const s = stack();
        const order = [
            screen.getByTestId('eam-band-stack'),
            screen.getByRole('region', { name: 'Notices from MyRSI' }),
            screen.getByTestId('over-cap-grace'),
            screen.getByTestId('deploy-update'),
        ];
        for (const el of order) expect(s.contains(el), el.getAttribute('data-testid') ?? el.tagName).toBe(true);
        for (let i = 1; i < order.length; i++) {
            expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING, `#${i - 1} before #${i}`).toBeTruthy();
        }
        expect(s.firstElementChild).toBe(screen.getByTestId('eam-band-stack'));
        expect(s.querySelectorAll('[data-platform-notice]')).toHaveLength(2);
    });

    // offline, the shell's own strip says so in the stack (in its flow, never over it), and goes when the browser is back.
    it('offline: the strip is in the stack, last, until the browser is online again', async () => {
        let online = true;
        const spy = vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
        await mountShell();
        expect(stack().querySelector('[data-offline-banner]')).toBeNull();
        online = false;
        act(() => { window.dispatchEvent(new Event('offline')); });
        const strip = stack().querySelector('[data-offline-banner]') as HTMLElement;
        expect(strip).toHaveTextContent("You're offline. Nothing was changed.");
        expect(stack().lastElementChild).toBe(strip);
        online = true;
        act(() => { window.dispatchEvent(new Event('online')); });
        expect(stack().querySelector('[data-offline-banner]')).toBeNull();
        spy.mockRestore();
    });

    // The alerts prompt is the shell's last strip, in the stack's flow under the offline strip, never at the foot of the
    // column (under the phone's dock line, with no home-indicator inset, as v15's banner was). jsdom has no push, so the
    // browser's three pieces are stubbed here; without them the prompt draws nothing in every other case.
    it('the alerts prompt: in the stack, after the offline strip, in its flow; Turn on alerts says so in a toast', async () => {
        Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {} });
        vi.stubGlobal('PushManager', function PushManager() { /* present */ });
        vi.stubGlobal('Notification', { permission: 'default' });
        h.pushActive = false;
        const spy = vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => false);
        try {
            await mountShell();
            act(() => { window.dispatchEvent(new Event('offline')); });
            const prompt = await waitFor(() => {
                const el = stack().querySelector('[data-alerts-prompt]');
                expect(el).not.toBeNull();
                return el as HTMLElement;
            });
            const offline = stack().querySelector('[data-offline-banner]') as HTMLElement;
            expect(offline).not.toBeNull();
            expect(offline.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(stack().lastElementChild).toBe(prompt);
            for (const width of WIDTHS) {
                for (let node: Element | null = prompt; node && node !== stack(); node = node.parentElement) {
                    const u = at(node, width);
                    expect(u.has('fixed') || u.has('absolute') || u.has('sticky'), `${width}: ${node.className}`).toBe(false);
                }
            }
            await act(async () => { fireEvent.click(within(prompt).getByRole('button', { name: 'Turn on alerts' })); });
            await waitFor(() => { expect(h.addToast).toHaveBeenCalledWith('Alerts are on for this device', null, '', { variant: 'success' }); });
            expect(h.subscribeToPush).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
            delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
        }
    });

    it('code on its way: the straight under the stack, a zero-height layer, after 200 ms, gone when the code lands', async () => {
        const { beginChunkWait } = await import('../lib/chunkPending');
        await mountShell();
        expect(document.querySelector('[data-route-pending]')).toBeNull();
        let end: () => void = () => undefined;
        act(() => { end = beginChunkWait(); });
        const layer = document.querySelector('[data-route-pending]') as HTMLElement;
        expect(stack().nextElementSibling).toBe(layer);
        expect(stack().contains(layer)).toBe(false);
        expect(layer).toHaveClass('h-0', 'relative');
        await act(async () => { await new Promise((r) => { setTimeout(r, 250); }); });
        expect(layer.querySelector('[data-route-pending-sweep]')).not.toBeNull();
        act(() => { end(); });
        expect(document.querySelector('[data-route-pending]')).toBeNull();
    });
});

describe('nothing floats over the stack', () => {
    it.each(WIDTHS)('at %ipx: nothing this harness renders is fixed to the top of the viewport (Sidebar and RadioOverlay are stubbed); the two old fixed-top strips sit in the stack\'s flow', async (width) => {
        await mountShell();
        await screen.findByTestId('over-cap-grace', {}, { timeout: timeBudget(5_000) });
        const offenders = Array.from(document.body.querySelectorAll('*')).filter((el) => fixedToTop(el, width));
        expect(offenders.map((el) => el.outerHTML.slice(0, 120))).toEqual([]);
        for (const id of ['over-cap-grace', 'deploy-update']) {
            const el = screen.getByTestId(id);
            for (let node: Element | null = el; node && node !== stack(); node = node.parentElement) {
                const u = at(node, width);
                expect(u.has('fixed') || u.has('absolute') || u.has('sticky'), `${id}: ${node.className}`).toBe(false);
            }
        }
    });

    it('vacuity: the same deploy prompt DOES float when there is no shell (the door), so the check above is not empty', async () => {
        h.currentUser = null;
        render(<><AppContent /><DeployUpdateBanner /></>);
        await screen.findByTestId('door');
        await deployLands();
        expect(fixedToTop(screen.getByTestId('deploy-update'), 1440)).toBe(true);
        expect(screen.queryByTestId('shell-top-stack')).toBeNull();
    });

    it('the prompt moves between the two places as the shell comes and goes (one instance, one poller)', async () => {
        h.currentUser = null;
        const view = render(<><AppContent /><DeployUpdateBanner /></>);
        await screen.findByTestId('door');
        await deployLands();
        expect(fixedToTop(screen.getByTestId('deploy-update'), 390)).toBe(true);
        expect(screen.getByTestId('deploy-update').querySelector('[data-update-notice="card"]')).not.toBeNull();
        h.currentUser = admin();
        view.rerender(<><AppContent /><DeployUpdateBanner /></>);
        await screen.findByTestId('member-home');
        expect(stack().contains(screen.getByTestId('deploy-update'))).toBe(true);
        // In the stack it is the platform band's full-width strip, drawn as the notices above it are.
        expect(screen.getByTestId('deploy-update').querySelector('[data-update-notice="strip"]')).not.toBeNull();
        expect(screen.getAllByTestId('deploy-update')).toHaveLength(1);
        expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    });
});

describe('the stack is capped, and is neither a stacking context nor a containing block', () => {
    // Measured in headless Edge with the real EamBandStack and the kit's maintenance strip: one EAM band carrying "+2
    // more" (135 px at 390, where its chips wrap) over one platform notice (158 px at 390, its Dismiss on its own row)
    // is 293 px; 221 px from 1024 up. The 12.5rem (200 px) cap clipped the notice's still-works line at EVERY width, so
    // the common case scrolled.
    const ONE_EAM_AND_ONE_NOTICE_AT_390_PX = 293;
    it('it fits one EAM band and one platform notice whole, and past that (or 45% of a short viewport) it scrolls itself', async () => {
        await mountShell();
        const u = at(stack(), 390);
        const caps = [...u].filter((c) => c.startsWith('max-h-'));
        expect(caps).toHaveLength(1);
        const m = /^max-h-\[min\((\d+(?:\.\d+)?)rem,45dvh\)\]$/.exec(caps[0]);
        expect(m).not.toBeNull();
        expect(Number(m![1]) * 16).toBeGreaterThanOrEqual(ONE_EAM_AND_ONE_NOTICE_AT_390_PX);
        // Still a cap: about one band from each voice, never the old 60% column.
        expect(Number(m![1]) * 16).toBeLessThanOrEqual(320);
        expect(u.has('overflow-y-auto')).toBe(true);
    });

    it.each(WIDTHS)('at %ipx: no z-index, transform, filter or backdrop on it — a lockout overlay inside it still covers the viewport', async (width) => {
        await mountShell();
        for (const c of at(stack(), width)) {
            expect(c).not.toMatch(/^(z-|transform|translate|rotate|scale|filter|blur|backdrop|opacity|contain|isolate|will-change)/);
        }
    });
});

// The look, the last of v15's surfaces.
const OLD_PAGE = /(^|\s)bg-(slate|black|gray|zinc)-?\d*(\/\d+)?(\s|$)/;
describe('the shell stands on the token ground', () => {
    it('the root every page sits on is the ground, and nothing between it and the page paints over it', async () => {
        await mountShell();
        const root = stack().parentElement as HTMLElement;
        expect(root).toHaveAttribute('data-shell-root');
        expect(root).toHaveClass('bg-ground');
        for (let el: Element | null = screen.getByTestId('member-home'); el && el !== root; el = el.parentElement) {
            expect(el.className, el.outerHTML.slice(0, 80)).not.toMatch(/(^|\s)bg-/);
        }
        expect(root.className).not.toMatch(OLD_PAGE);
    });

    it('The week owns its page: its header meets the page edge (no padded main round it), where Home keeps main\'s padding', async () => {
        h.view = 'week';
        const { container } = render(<AppContent />);
        await screen.findByTestId('week-view');
        const main = container.querySelector('[data-main-view]') as HTMLElement;
        expect(main).toHaveClass('overflow-hidden');
        expect(main.className).not.toMatch(/(^|\s)(sm:|md:|lg:)?p-\d/);
        cleanup();
        h.view = 'dashboard';
        const home = render(<AppContent />);
        await screen.findByTestId('member-home');
        expect(home.container.querySelector('[data-main-view]')).toHaveClass('overflow-y-auto', 'p-4');
    });

    // The frame follows the page drawn. A board keeps the whole frame (full bleed, no padded main); a key no page answers draws
    // Home, so it stands on main's padding as Home does (the retired list framed it as a full-screen page).
    it('a board keeps the whole frame; a key no page answers draws Home on main\'s padding', async () => {
        // The frame follows the gate, so the board's viewer is one who may open it (request:dispatch).
        h.perms.add('request:dispatch');
        h.view = 'dispatch';
        const board = render(<AppContent />);
        await screen.findByTestId('dispatch-board');
        const main = board.container.querySelector('[data-main-view]') as HTMLElement;
        expect(main).toHaveClass('overflow-hidden', 'h-full');
        expect(main.className).not.toMatch(/(^|\s)(sm:|md:|lg:)?p[xy]?-\d/);
        cleanup();
        h.view = 'marketplace-listing';
        const stray = render(<AppContent />);
        await screen.findByTestId('member-home');
        expect(stray.container.querySelector('[data-main-view]')).toHaveClass('overflow-y-auto', 'p-4', 'md:p-6', 'lg:p-8');
    });

    // The page's foot clears the home indicator and, while it shows, the phone's radio dock line, in both kinds of view; a
    // full-screen view's own sticky bars then sit on main's padding, so main zeroes their inset (not lifted twice).
    it('main\'s foot makes room for the home indicator and the dock line in both kinds of view', async () => {
        const footPads = (main: Element) => main.className.split(/\s+/).filter((t) => /^(?:[a-z]+:)?pb-\[calc\(/.test(t));
        const clearsBoth = (t: string) => t.includes('var(--dock-line-h)') && t.includes('var(--shell-inset-bottom)');
        h.view = 'week';
        const { container } = render(<AppContent />);
        await screen.findByTestId('week-view');
        const full = container.querySelector('[data-main-view]') as HTMLElement;
        expect(footPads(full).filter(clearsBoth)).toHaveLength(1);
        expect(full).toHaveClass('[--bar-inset-bottom:0px]');
        cleanup();
        h.view = 'dashboard';
        const home = render(<AppContent />);
        await screen.findByTestId('member-home');
        const padded = home.container.querySelector('[data-main-view]') as HTMLElement;
        const pads = footPads(padded);
        for (const bp of ['', 'md:', 'lg:']) expect(pads.filter((t) => t.startsWith(`${bp}pb-`) && clearsBoth(t)), bp || 'base').toHaveLength(1);
        expect(padded.className).not.toContain('--bar-inset-bottom');
        // Navigation option A's phone bar (below md): over it (--shell-bottom-nav, its height with the home indicator) the foot
        // clears the bar's top in both kinds of view, so a full-screen page's sticky bars sit above it; off a phone it is unchanged.
        for (const inset of [0, 34]) {
            const barH = 64 + inset;
            for (const [main, gap] of [[full, 0], [padded, 16]] as const) {
                const foot = (arbitraryValue(main, 'pb-') as string);
                expect(cssPx(foot, { '--dock-line-h': 0, '--shell-inset-bottom': inset, '--shell-bottom-nav': barH })).toBe(barH + gap);
                expect(cssPx(foot, { '--dock-line-h': 0, '--shell-inset-bottom': inset, '--shell-bottom-nav': 0 })).toBe(inset + gap);
            }
        }
        // Where main is the scroller (the padded frame), a focus scroll keeps the focused control above what is fixed over its
        // foot (the bar, the dock line, the home indicator): its scroll padding is its foot padding at each breakpoint, so a
        // control in that strip is scrolled clear rather than left under the bar (WCAG 2.4.11).
        for (const bp of ['', 'md:', 'lg:']) {
            const scrollFoot = arbitraryValue(padded, `${bp}scroll-pb-`);
            expect(scrollFoot, bp || 'base').not.toBeNull();
            const foot = arbitraryValue(padded, `${bp}pb-`) as string;
            for (const inset of [0, 34]) {
                for (const line of [0, 52]) {
                    for (const barH of [0, 64 + inset]) {
                        const vars = { '--dock-line-h': line, '--shell-inset-bottom': inset, '--shell-bottom-nav': barH };
                        expect(cssPx(scrollFoot as string, vars), `${bp || 'base'} ${JSON.stringify(vars)}`).toBe(cssPx(foot, vars));
                    }
                }
            }
        }
        // On a phone the strip a focus scroll keeps clear covers the bar's top with the dock line above it.
        const phoneScroll = arbitraryValue(padded, 'scroll-pb-') as string;
        expect(cssPx(phoneScroll, { '--dock-line-h': 52, '--shell-inset-bottom': 34, '--shell-bottom-nav': 98 })).toBeGreaterThanOrEqual(52 + 98);
    });

    it.each([
        ['a Client', 'Client', 'client-services-unavailable'],
        ['a member', 'Member', 'org-cap-lock'],
        ['an admin', 'Admin', 'org-cap-lock'],
    ])('the lock an org past its grace draws for %s is the kit Modal as a wall: the panel over the ground', async (_who, role, testId) => {
        h.currentUser = { ...admin(), role, permissions: role === 'Admin' ? ['admin:user:update_role'] : [] };
        h.orgMeta = { ...IN_GRACE, isLocked: true, gracePeriodEndsAt: null };
        render(<AppContent />);
        const lock = await screen.findByTestId(testId);
        expect(lock.tagName).toBe('DIALOG');
        expect(lock).toHaveAttribute('open');
        expect(lock).toHaveClass('bg-panel');
        expect([...lock.classList].some((c) => c.startsWith('backdrop:bg-scrim'))).toBe(true);
        expect(within(lock).queryByRole('button', { name: 'Close' })).toBeNull();
        for (const el of lock.querySelectorAll('*')) expect(String(el.getAttribute('class') ?? ''), el.outerHTML.slice(0, 100)).not.toMatch(/(slate|sky|red)-\d/);
        if (role === 'Admin') {
            expect(screen.getByRole('button', { name: 'Bulk demote' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Open the Admin console' })).toBeInTheDocument();
        } else {
            expect(screen.queryByRole('button', { name: 'Bulk demote' })).toBeNull();
        }
    });
});

// The console replaces the sidebar and the header with its own frame, and the top stack stays ABOVE it; the org's EAM
// bands and MyRSI's notices are never under the console.
describe('the full-screen admin console sits under the stack', () => {
    it.each(WIDTHS)('at %ipx: no sidebar and no header; the console fills the column after the stack, and the stack keeps the bands', async (width) => {
        h.view = 'admin';
        render(<><AppContent /><DeployUpdateBanner /></>);
        const consoleEl = await screen.findByTestId('admin-console');
        await deployLands();
        expect(screen.queryByTestId('dashboard-tree')).toBeNull();
        expect(screen.queryByTestId('shell-header')).toBeNull();
        const s = stack();
        const root = s.parentElement as HTMLElement;
        const main = screen.getByTestId('console-main');
        expect(main.parentElement).toBe(root);
        expect(main.contains(consoleEl)).toBe(true);
        expect(s.contains(main)).toBe(false);
        expect(s.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(at(main, width).has('flex-1')).toBe(true);
        expect(at(main, width).has('min-h-0')).toBe(true);
        // Above it, in order: the org's EAM bands, MyRSI's notices, the deploy prompt.
        expect(s.firstElementChild).toBe(screen.getByTestId('eam-band-stack'));
        expect(s.querySelectorAll('[data-platform-notice]')).toHaveLength(2);
        expect(s.contains(screen.getByTestId('deploy-update'))).toBe(true);
        // Nothing the shell renders is fixed over the stack in console mode either.
        const offenders = Array.from(document.body.querySelectorAll('*')).filter((el) => fixedToTop(el, width));
        expect(offenders.map((el) => el.outerHTML.slice(0, 120))).toEqual([]);
    });

    // The console's own save bars (People's set editor, office grants) are sticky at its scroller's foot: the console makes
    // the room <main> makes, the home indicator's and the phone's dock line, so Save is never under the line.
    it('its foot makes room for the home indicator and the dock line, and its bars sit on that room', async () => {
        h.view = 'admin';
        render(<AppContent />);
        await screen.findByTestId('admin-console');
        const main = screen.getByTestId('console-main');
        const pads = main.className.split(/\s+/).filter((t) => /^pb-\[calc\(/.test(t));
        expect(pads.filter((t) => t.includes('var(--dock-line-h)') && t.includes('var(--shell-inset-bottom)'))).toHaveLength(1);
        expect(main).toHaveClass('[--bar-inset-bottom:0px]');
    });
});

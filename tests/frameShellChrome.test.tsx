import React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// THE FRAME OUTSIDE THE PAGE IS SHAPES UNLESS MARKED AS CHROME (lib/capture/classifiedViews.ts frameLayersOf)
// =============================================================================
// Six rounds found words reached by a relation in the app's frame, outside <main data-capture-content>, one element at a time.
// The default is inverted: everything in the app outside the content area is shapes, but what carries CHROME_WORDS_MARK (a nav
// label, the view's name, the org's name and logo, a static label). This renders the REAL shell (Header with its real bell,
// Sidebar, ToastHost, OperationAlertModal) beside a page, with nets that know NO name, so only the structure can keep a word
// out; and reads the copy and the swept SVG.

const PAGE = 'Warehouse stock: 12 Hammerhead parts';
const HOT_NET = 'Kareah strike net Hammerheads on pad 4';
const ALERT = 'Rendezvous at Kareah 2100 bring the Hammerhead';
const TOAST = 'Case C-1207 opened against Mercer';
const TOAST_LINE = 'Sealed by the court';
const ME = 'Ghostlight Vance';
const DUTY = 'Medic';
const BELL = '17';
const ORG = 'Lyra Org';

const h = vi.hoisted(() => ({
    viewingId: null as number | null,
    perms: new Set<string>(['warehouse:view', 'operations:view', 'user:toggle_duty', 'admin:broadcast:eam', 'intel:view']),
    radio: {
        isConnected: true, isTransmitting: false, activeSpeakers: [] as string[],
        nets: [{ room: 'op-room-1', name: 'Kareah strike net Hammerheads on pad 4' }], talkRoom: 'op-room-1' as string | null,
    },
}));

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const user = { id: 7, name: 'Ghostlight Vance', avatarUrl: '/a.png', role: 'Member', isDuty: true, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'DD/MM/YYYY' };
    const noop = () => Promise.resolve();
    return {
        useAuth: () => ({
            currentUser: user, logout: () => undefined, hasPermission: (p: string) => permissionSatisfied([...h.perms], p), idleTime: 0,
            startDuty: noop, topUpDuty: noop, endDuty: noop, formCrew: noop, joinCrew: noop, leaveCrew: noop,
        }),
        useFormatDate: () => ({ prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: (s: string) => s, formatDateTime: (s: string) => s }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: { warehouse: { enabled: true }, quartermaster: { enabled: true } }, clientRoleId: 3 },
        hydratedServiceRequests: [], governmentsFeatureConfig: { enabled: false },
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 },
        radioConfig: { channelName: 'ops', configured: true }, starCommsConfig: {}, serviceTypes: [], serverBuildVersion: null,
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: false, isInstalled: false, promptInstall: () => undefined }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [], dutyMode: 'on', onDutyCount: 1, specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false,
        myElement: null, myWatch: null, myWatchUnknown: false,
        myShift: { id: 's1', capability: 'Medic', state: 'active', startedAt: '2026-11-16T07:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ volume: 50, setVolume: () => undefined, addToast: () => undefined, playSound: () => undefined }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        isRadioOpen: false, setIsRadioOpen: () => undefined, isTogglingDuty: false, openMe: () => undefined, viewingMemberId: h.viewingId,
        viewingMember: h.viewingId === null ? null : { id: h.viewingId, name: 'Mercer Kade' }, openFinances: () => undefined, qmHolder: null, openPeopleOps: () => undefined, setActiveView: () => undefined,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: () => undefined }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => h.radio }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ markAllRead: () => undefined }) }));
vi.mock('../hooks/useActionRequired', () => ({ useActionRequired: () => ({ needsYou: [], happened: [], openActionCount: 17, unreadCount: 0 }) }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));

const Header = (await import('../components/layout/Header')).default;
const Sidebar = (await import('../components/layout/Sidebar')).default;
const OperationAlertModal = (await import('../components/modals/OperationAlertModal')).default;
const ToastHost = (await import('../components/shared/ui/surface/Toast')).default;
const { buildNameNet } = await import('../lib/capture/frameNets');
const { prepareFrame, takeSnapshot } = await import('../lib/capture/frameClone');
const { frameSvg } = await import('../lib/capture/drawFrame');
const { layerRootsOf } = await import('../lib/capture/classifiedViews');
const { labelForView } = await import('../lib/navManifest');

const serialise = (n: Node) => new XMLSerializer().serializeToString(n);
const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => { h.radio = { ...h.radio, isConnected: true, talkRoom: 'op-room-1' }; h.viewingId = null; });
afterEach(() => { cleanup(); document.body.innerHTML = ''; });

/** DashboardApp's layout (DashboardApp.tsx:789-878): the sidebar and the header round the content area, the toasts and the alert beside it. */
function Shell({ view, newWidget = false }: { view: string; newWidget?: boolean }) {
    return (
        <div className="flex flex-col h-screen" data-testid="app-root">
            <div className="flex flex-1 min-h-0">
                <Sidebar activeView={view} setActiveView={() => undefined} isSidebarCollapsed={false} setIsSidebarCollapsed={() => undefined} isMobileOpen={false} setIsMobileOpen={() => undefined} />
                <div className="flex-1 flex flex-col min-w-0 relative">
                    <Header activeView={view} setActiveView={() => undefined} toggleMobileSidebar={() => undefined} isMobileSidebarOpen={false} />
                    <main data-main-view="" data-capture-content=""><div><p>{PAGE}</p></div></main>
                </div>
            </div>
            <ToastHost toasts={[{ id: 't1', message: TOAST, description: TOAST_LINE, variant: 'success', durationMs: 5000, persistent: true, createdAt: 0 }]} onDismiss={() => undefined} />
            {newWidget && <div className="fixed top-2 right-2" data-testid="new-widget">Rescue 1 tasked to Yela</div>}
            <OperationAlertModal message={ALERT} senderName="Command" operationId="op-1" onClose={() => undefined} />
        </div>
    );
}

async function picture(view: string) {
    // Nets that know no name, no classified title: only the frame's structure keeps a word out.
    const snap = takeSnapshot({ view, names: buildNameNet([], new Set()) });
    // The words each draws: the copy's text, and the SVG's text with its style sheet out (class names are not words).
    const copy = prepareFrame(snap, { reveal: true, brush: [] }).textContent ?? '';
    const svg = serialise(await frameSvg({ snapshot: snap, reveal: true, brush: [] }, { font: false }))
        .replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');
    return { copy, svg, snap };
}

const LEAKS: Record<string, string> = {
    'the operation alert\'s message': ALERT,
    'the alert\'s sender': 'Command',
    'the hot net\'s name (the header radio chip)': HOT_NET,
    'the bell\'s count': BELL,
    'a toast\'s title': TOAST,
    'a toast\'s line': TOAST_LINE,
    'the member\'s name (the avatar menu)': ME,
    'the duty line': DUTY,
    'the duty clock': ' left',
};

const CHROME = [ORG, 'Help', 'Issue EAM', 'Jump to', 'Logistics'];

describe('the real shell beside a page: the frame is shapes but for the chrome marked as the app\'s own words', () => {
    for (const view of ['warehouse', 'intel']) {
        it(`on ${view}: the copy and the swept SVG hold the chrome labels and none of the frame's relation-reached words`, async () => {
            render(<Shell view={view} />);
            // The member's name is in the avatar menu, open as the report is pressed.
            act(() => { fireEvent.click(screen.getByTestId('avatar-menu-trigger')); });
            const live = document.body.textContent ?? '';
            for (const [what, words] of Object.entries(LEAKS)) expect(live, `live: ${what}`).toContain(words);
            expect(screen.getByTestId('radio-chip-label')).toHaveTextContent(HOT_NET);
            expect(screen.getByTestId('bell-badge')).toHaveTextContent(BELL);

            const { copy, svg: svgText } = await picture(view);
            for (const [what, words] of Object.entries(LEAKS)) {
                expect(copy.includes(words), `copy: ${what}`).toBe(false);
                expect(svgText.includes(words), `svg: ${what}`).toBe(false);
            }
            for (const label of [...CHROME, labelForView(view) ?? '?']) {
                expect(copy, `copy keeps the chrome label ${label}`).toContain(label);
                expect(svgText, `svg keeps the chrome label ${label}`).toContain(label);
            }
            if (view === 'warehouse') {
                expect(copy).toContain(PAGE);
                expect(svgText).toContain(PAGE);
            } else {
                // A classified view: the page is shapes too, the chrome is not.
                expect(copy).not.toContain(PAGE);
                expect(svgText).not.toContain(PAGE);
            }
        }, timeBudget(60_000));
    }

    it('an unmarked new element in the app outside the content area is shapes (the fail-closed default), its box kept', async () => {
        render(<Shell view="warehouse" newWidget />);
        expect(document.body.textContent).toContain('Rescue 1 tasked');
        expect(layerRootsOf(document.body)).toContain(screen.getByTestId('new-widget'));
        const { copy, svg, snap } = await picture('warehouse');
        expect(copy).not.toContain('Rescue 1');
        expect(svg).not.toContain('Rescue 1');
        expect(snap.root.querySelectorAll('.fixed.top-2.right-2').length).toBe(1);
        expect(copy).toContain(PAGE);
    }, timeBudget(60_000));

    it('the operation alert is an alert dialog (a screen reader is told; a second cover for the picture)', () => {
        render(<Shell view="warehouse" />);
        const alert = screen.getByRole('alertdialog');
        expect(alert).toHaveAttribute('aria-modal', 'true');
        expect(alert).toHaveAccessibleName(/Operations Alert/i);
        expect(layerRootsOf(document.body)).toContain(alert);
    });

    it('the chrome mark sits on the bar\'s org mark, never on the radio chip, the bell\'s count or the duty pill', () => {
        render(<Shell view="warehouse" />);
        expect(screen.getByTestId('header-org')).toHaveAttribute('data-capture-chrome');
        expect(screen.getByTestId('header-org')).toHaveTextContent(ORG);
        expect(screen.getByTestId('radio-chip-label').closest('[data-capture-chrome]')).toBeNull();
        expect(screen.getByTestId('bell-badge').closest('[data-capture-chrome]')).toBeNull();
        expect(screen.getByTestId('duty-toggle').closest('[data-capture-chrome]')).toBeNull();
    });

    it('on another member\'s record the bar names no one (no view name, no h1): the picture holds the org, never the member', async () => {
        h.viewingId = 9;
        render(<Shell view="member-record" />);
        expect(screen.getByTestId('shell-header')).not.toHaveTextContent('Mercer Kade');
        expect(screen.getByTestId('shell-header').querySelector('h1')).toBeNull();
        const { copy, svg } = await picture('member-record');
        expect(copy).not.toContain('Mercer Kade');
        expect(svg).not.toContain('Mercer Kade');
        expect(copy).toContain(ORG);
    }, timeBudget(60_000));
});

// The chrome allowlist is guarded. A count, a name or a new widget put inside one of them, or a mark put anywhere new, turns
// this red before it reaches a picture.
describe('the chrome allowlist: the eight sites and nothing else', () => {
    it('four containers holding only their own words, and leaves that are the manifest\'s labels, Issue EAM and Help', async () => {
        const { ALL_NAV_ITEMS, NAV_GROUPS, CLIENT_NAV } = await import('../lib/navManifest');
        render(<Shell view="warehouse" />);
        const marked = [...document.querySelectorAll('[data-capture-chrome]')];
        const words = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
        const containers = marked.filter((e) => e.children.length > 0).map(words);
        expect(containers).toHaveLength(4);
        expect(containers[0]).toBe(ORG);
        expect(containers[1]).toMatch(/^Jump to…(Ctrl\+K|⌘K)$/);
        expect(containers[2]).toMatch(/^v\d+\.\d+\.\d+(-[a-z0-9.]+)?$/);
        // The bar's org mark (below lg, where the sidebar is a drawer): the org's name and logo alone.
        expect(containers[3]).toBe(ORG);
        // The phone's bottom bar (below md) names the same items, by a row's label or its bar word, and its More.
        const vocabulary = new Set([
            ...ALL_NAV_ITEMS.map((i) => i.label), ...NAV_GROUPS.map((g) => g.label), ...CLIENT_NAV.map((i) => i.label),
            ...[...ALL_NAV_ITEMS, ...CLIENT_NAV].flatMap((i) => (i.barLabel ? [i.barLabel] : [])), 'More',
            'Issue EAM', 'Help',
        ]);
        const leaves = marked.filter((e) => e.children.length === 0);
        for (const leaf of leaves) expect(vocabulary.has(words(leaf)), `a chrome mark on "${words(leaf)}"`).toBe(true);
        // The frame holds no h1 at all (the page's own header is its one h1).
        expect(document.querySelectorAll('[data-testid="shell-header"] h1, aside h1')).toHaveLength(0);
    });
});

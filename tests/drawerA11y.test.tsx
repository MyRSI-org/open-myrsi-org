import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// =============================================================================
// The phone drawer. Below lg the sidebar is a drawer: shut, it is inert (never a tab stop, never a screen reader's line
// while it sits off-screen); opened from the menu pill, focus moves to its close button; Esc or the close button shuts it
// and gives focus back to the menu pill; a destination chosen in it leaves no focus inside it. From lg it is a column and
// none of this applies. The ⌘K hint is a keyboard's only (hidden on a coarse pointer). The REAL Sidebar and Header. The
// header's menu pill opens it from md to lg (900px wide here); below md the phone's bottom bar's More opens it, and it
// gives focus back to More (the last block).
// =============================================================================

// The window's width and the browser's default font size, which a media query's rem is (not the page's).
const h = vi.hoisted(() => ({ width: 900, font: 16, go: vi.fn() }));

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const user = { id: 7, name: 'Ghostlight Vance', avatarUrl: '/a.png', role: 'Member', isDuty: false, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'DD/MM/YYYY' };
    const noop = () => Promise.resolve();
    return {
        useAuth: () => ({
            currentUser: user, logout: () => undefined, hasPermission: (p: string) => permissionSatisfied(['warehouse:view', 'user:toggle_duty'], p), idleTime: 0,
            startDuty: noop, topUpDuty: noop, endDuty: noop, formCrew: noop, joinCrew: noop, leaveCrew: noop,
        }),
        useFormatDate: () => ({ prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: (s: string) => s, formatDateTime: (s: string) => s }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { warehouse: { enabled: true } }, clientRoleId: 3 }, hydratedServiceRequests: [], governmentsFeatureConfig: { enabled: false } }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 }, radioConfig: {}, starCommsConfig: {}, serviceTypes: [], serverBuildVersion: null }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: false, isInstalled: false, promptInstall: () => undefined }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [], dutyMode: 'off', onDutyCount: 0, specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false,
        myElement: null, myWatch: null, myWatchUnknown: false, myShift: null, dutyReads: 0,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ volume: 50, setVolume: () => undefined, addToast: () => undefined, playSound: () => undefined }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        isRadioOpen: false, setIsRadioOpen: () => undefined, isTogglingDuty: false, openMe: () => undefined,
        openFinances: () => undefined, openPeopleOps: () => undefined, setActiveView: () => undefined,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: () => undefined }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ markAllRead: () => undefined }) }));
vi.mock('../hooks/useActionRequired', () => ({ useActionRequired: () => ({ needsYou: [], happened: [], openActionCount: 0, unreadCount: 0 }) }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));

const Header = (await import('../components/layout/Header')).default;
const Sidebar = (await import('../components/layout/Sidebar')).default;

/**
 * A width query answered as a browser answers it: px as given, rem at the browser's default font size. A width the
 * evaluator does not read, and every other query (reduced motion), does not match.
 */
function widthMatches(query: string): boolean {
    const px = (n: string, unit: string) => Number(n) * (unit === 'px' ? 1 : h.font);
    const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|rem|em)\)$/.exec(query.trim());
    if (range) {
        const [, op, n, unit] = range;
        const edge = px(n, unit);
        return op === '<' ? h.width < edge : op === '<=' ? h.width <= edge : op === '>' ? h.width > edge : h.width >= edge;
    }
    const minMax = /^\((max|min)-width:\s*([\d.]+)(px|rem|em)\)$/.exec(query.trim());
    if (minMax) {
        const [, side, n, unit] = minMax;
        return side === 'max' ? h.width <= px(n, unit) : h.width >= px(n, unit);
    }
    return false;
}

const realMatchMedia = window.matchMedia;
beforeEach(() => {
    h.width = 900;
    h.font = 16;
    h.go.mockReset();
    window.matchMedia = ((query: string) => ({
        matches: widthMatches(query), media: query, onchange: null,
        addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined,
        dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia; });

function Shell() {
    const [open, setOpen] = React.useState(false);
    return (
        <div>
            <Sidebar activeView="warehouse" setActiveView={h.go} isSidebarCollapsed={false} setIsSidebarCollapsed={() => undefined} isMobileOpen={open} setIsMobileOpen={setOpen} />
            <Header activeView="warehouse" setActiveView={h.go} toggleMobileSidebar={() => setOpen((o) => !o)} isMobileSidebarOpen={open} />
            <main id="main"><h1>Stock</h1></main>
        </div>
    );
}

const drawer = () => screen.getByRole('complementary', { name: 'Sidebar', hidden: true });
const menuPill = () => within(screen.getByTestId('shell-header')).getByRole('button', { name: /^(Open|Close) menu$/ });
const openDrawer = () => act(() => { fireEvent.click(menuPill()); });

describe('the phone drawer', () => {
    it('shut, it is inert; opened from the menu pill, it is not, and focus moves to its close button', () => {
        render(<Shell />);
        expect(drawer()).toHaveAttribute('inert');
        expect(menuPill()).toHaveAttribute('aria-controls', drawer().id);
        openDrawer();
        expect(drawer()).not.toHaveAttribute('inert');
        expect(menuPill()).toHaveAttribute('aria-expanded', 'true');
        expect(document.activeElement).toBe(within(drawer()).getByRole('button', { name: 'Close menu' }));
    });

    // Light mode: the dim behind the open drawer is the scrim, the ground itself on dark (what bg-ground/75 drew) and a navy dim
    // on light, where the ground at 75% is a white frost (tests/lightGroundPairs.test.ts proves both on the built css).
    it('its dim is the scrim at 75%, never the ground', () => {
        render(<Shell />);
        openDrawer();
        const dim = drawer().previousElementSibling as HTMLElement;
        expect(dim).toHaveAttribute('aria-hidden', 'true');
        const classes = dim.className.split(/\s+/);
        expect(classes).toEqual(expect.arrayContaining(['fixed', 'inset-0', 'bg-scrim/75', 'opacity-100']));
        expect(classes.filter((c) => c.startsWith('bg-ground'))).toEqual([]);
    });

    it('Esc shuts it and gives focus back to the menu pill', () => {
        render(<Shell />);
        openDrawer();
        act(() => { fireEvent.keyDown(document, { key: 'Escape' }); });
        expect(drawer()).toHaveAttribute('inert');
        expect(document.activeElement).toBe(menuPill());
        expect(menuPill()).toHaveAttribute('aria-expanded', 'false');
    });

    it('its close button shuts it and gives focus back to the menu pill', () => {
        render(<Shell />);
        openDrawer();
        act(() => { fireEvent.click(within(drawer()).getByRole('button', { name: 'Close menu' })); });
        expect(drawer()).toHaveAttribute('inert');
        expect(document.activeElement).toBe(menuPill());
    });

    it('a destination chosen in it goes there and leaves no focus inside the shut drawer', () => {
        render(<Shell />);
        openDrawer();
        act(() => { fireEvent.click(within(drawer()).getByRole('button', { name: 'Dashboard' })); });
        expect(h.go).toHaveBeenCalledWith('dashboard');
        expect(drawer()).toHaveAttribute('inert');
        expect(drawer().contains(document.activeElement)).toBe(false);
        expect(document.activeElement).toBe(menuPill());
    });

    it('from lg it is a column: never inert, and Esc takes nothing from the page', () => {
        h.width = 1280;
        render(<Shell />);
        expect(drawer()).not.toHaveAttribute('inert');
        const heading = screen.getByRole('heading', { level: 1, name: 'Stock' });
        heading.tabIndex = -1;
        heading.focus();
        act(() => { fireEvent.keyDown(document, { key: 'Escape' }); });
        expect(document.activeElement).toBe(heading);
    });

    // lg is 64rem, at the browser's default font size, not 16px. The drawer switches where the sidebar's lg: classes do,
    // or a visible column is inert (a Small font: 64rem = 768px) or an off-screen drawer is a tab stop (a Large one).
    it.each([
        { font: 12, width: 900, drawn: 'a column', inert: false },
        { font: 12, width: 760, drawn: 'a drawer', inert: true },
        { font: 20, width: 1100, drawn: 'a drawer', inert: true },
        { font: 20, width: 1300, drawn: 'a column', inert: false },
    ])('at a $font px default font and $width px wide it is $drawn, as lg: draws it', ({ font, width, inert }) => {
        h.font = font;
        h.width = width;
        render(<Shell />);
        if (inert) expect(drawer()).toHaveAttribute('inert');
        else expect(drawer()).not.toHaveAttribute('inert');
    });

    it('the ⌘K hint is a keyboard\'s only: drawn for a fine pointer, hidden on a coarse one', () => {
        render(<Shell />);
        openDrawer();
        expect(within(drawer()).getByTestId('jump-to-kbd').className.split(/\s+/)).toContain('pointer-coarse:hidden');
    });
});

// Navigation option A's phone board: below md the header draws no menu pill and the bottom bar's More opens the drawer; Esc,
// its close button or a destination gives focus back to More, never to the pill the phone does not draw.
describe('below md, the bottom bar\'s More opens the drawer', () => {
    const more = () => within(screen.getByRole('navigation', { name: 'Main sections' })).getByRole('button', { name: 'More' });
    const openFromMore = () => act(() => { fireEvent.click(more()); });

    it('More opens it, and the header\'s menu pill is drawn only from md', () => {
        h.width = 390;
        render(<Shell />);
        expect(menuPill().parentElement?.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'md:flex', 'lg:hidden']));
        expect(more()).toHaveAttribute('aria-controls', drawer().id);
        expect(more()).toHaveAttribute('aria-expanded', 'false');
        openFromMore();
        expect(drawer()).not.toHaveAttribute('inert');
        expect(more()).toHaveAttribute('aria-expanded', 'true');
        expect(document.activeElement).toBe(within(drawer()).getByRole('button', { name: 'Close menu' }));
    });

    it.each(['Escape', 'close button', 'destination'])('%s gives focus back to More', (how) => {
        h.width = 390;
        render(<Shell />);
        openFromMore();
        act(() => {
            if (how === 'Escape') fireEvent.keyDown(document, { key: 'Escape' });
            else if (how === 'close button') fireEvent.click(within(drawer()).getByRole('button', { name: 'Close menu' }));
            else fireEvent.click(within(drawer()).getByRole('button', { name: 'Dashboard' }));
        });
        expect(drawer()).toHaveAttribute('inert');
        expect(document.activeElement).toBe(more());
    });
});

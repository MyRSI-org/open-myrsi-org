import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { APP_VERSION, APP_VERSION_LABEL, isBuildDrift } from '../../lib/version';
import { useAuth } from '../../contexts/AuthContext';
import { useDataField } from '../../contexts/useDataField';
import { useConfig } from '../../contexts/ConfigContext';
import { useGovernment } from '../../contexts/GovernmentContext';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useSidebarGroups } from '../../hooks/useSidebarGroups';
import { groupForView, itemMatchesView, logisticsCountingStores, sidebarSections, visibleNav } from '../../lib/navManifest';
import { logisticsTotal, logisticsTotalWords, useStoreCounts, viewerKey } from '../../hooks/useStoreCounts';
import type { NavGroupKey, NavItem as NavItemDef, ViewGateContext, VisibleNavGroup } from '../../lib/navManifest';
import { isClientTier } from '../../lib/clientTier';
import ActionButton from '../shared/ui/surface/ActionButton';
import MonoLabel from '../shared/ui/surface/MonoLabel';
import Popover from '../shared/ui/surface/Popover';
import { cx } from '../shared/ui/surface/cx';
import { commandKeyWords } from '../../lib/readerKeys';
import { viewIntent } from '../../lib/screenPreload';
import { jumpToIntent } from './jumpToCode';
import { CHROME_WORDS_MARK, SHAPES_MARK } from '../../lib/capture/marks';
import { OrgBanner, OrgMark } from './orgChrome';
import { useOrgChrome } from './orgChromeModel';
import { SHELL_SIDEBAR_ID, shellMenuPill } from './shellIds';
import IosInstallSteps from './IosInstallSteps';
import PhoneNavBar from './PhoneNavBar';

/**
 * The shell's sidebar.
 *
 * Top to bottom: brand row · "Jump to… ⌘K" · the five pinned · the three FIXED groups as native <details>, open until
 * the member folds one (the fold remembered, useSidebarGroups; a group of one is drawn flat, `sidebarSections`) · the
 * foot row (Help, Admin console) · the build row (version, or the "new build" reload prompt that STAYS, never a toast)
 * with the public News / Roadmap links. A row is 44px for touch and 36px for a fine pointer. There is no member row: who
 * is signed in is said once, in the header's avatar menu (v16 dashboard shell; the 1e sidebar spec).
 *
 * Every destination comes from lib/navManifest.ts (`visibleNav`), the same table the
 * deep-link gate answers from, so the sidebar and `canOpenView` cannot drift. Nothing
 * here decides a permission on its own. The duty toggle and the EAM button live in the
 * header now (components/layout/Header.tsx).
 *
 * A Client gets the client app's shape: the same brand row, then the four flat destinations
 * `visibleNav` hands a Client (Home · My requests · Marketplace · My account — no groups,
 * so nothing folds), the same build row. No "Jump to…": there is no ⌘K in the client app,
 * and a button that asks for a palette DashboardApp does not mount would be a control that
 * does nothing. The tier is read here ONLY to pick the shape — every gate is still the
 * manifest's.
 *
 * Collapsed (lg and up, the expand toggle's choice remembered per member), the sidebar is the RAIL: icons alone, each
 * named on hover and on keyboard focus by a tooltip beside it. A destination's icon navigates and the rail stays a rail;
 * a group's icon is a menu button that opens the group's rows in a menu beside the rail (the kit Popover's `right-start`),
 * drawn as the open sidebar draws them. Only the expand toggle expands it.
 *
 * Below lg the sidebar is a drawer: shut, it is inert (off-screen, so never a tab stop or a screen reader's line); opened,
 * focus moves to its close button; Esc or the close button shuts it and gives focus back to what opened it (the header's
 * menu pill from md, the bottom bar's More below md). A destination chosen in it hands focus to the new page's heading
 * (DashboardApp). The ⌘K key hint is a keyboard's only: a coarse pointer (a phone, a tablet) never sees it. Below md the
 * phone's bottom bar (PhoneNavBar) draws this navigation's first four pinned rows and More, which opens the drawer.
 */

/**
 * Where the sidebar stops being a column and becomes a drawer: below lg, as its own `lg:` classes draw it. In rem, as
 * Tailwind's `lg:` is (64rem): a media query's rem is the browser's default font size, so a px breakpoint parts from the
 * CSS one whenever that size is not 16px (a visible column set inert, or a shut drawer left in the tab order).
 */
const DRAWER_QUERY = '(width < 64rem)';
const drawerQuery = (): MediaQueryList | null =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DRAWER_QUERY) : null;
const subscribeDrawer = (onChange: () => void): (() => void) => {
    const query = drawerQuery();
    if (!query) return () => undefined;
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
};
const drawerNow = (): boolean => drawerQuery()?.matches ?? false;
function useDrawer(): boolean {
    return useSyncExternalStore(subscribeDrawer, drawerNow, () => false);
}

interface SidebarProps {
    activeView: string;
    setActiveView: (view: string) => void;
    isSidebarCollapsed: boolean;
    setIsSidebarCollapsed: (collapsed: boolean) => void;
    isMobileOpen: boolean;
    setIsMobileOpen: (isOpen: boolean) => void;
}

const ROW = 'flex items-center text-left text-sm font-medium border-l-2 rounded-r-lg transition-colors duration-150';
/** A row is 44px for touch and 36px for a fine pointer (a mouse). The rail's icons stay 44px. */
const ROW_HEIGHT = 'min-h-11 pointer-fine:min-h-9';
const RAIL_ICON = 'w-full min-h-11 justify-center px-0';
const ROW_ACTIVE = 'bg-accent-soft text-ink border-accent';
const ROW_IDLE = 'text-ink-2 border-transparent hover:bg-ghost hover:text-ink';

/** The rail's tooltip and group menu sit this far right of the rail's edge, in px. */
const RAIL_OFFSET = 8;
/** The rail's gutter (its `px-2`): a rail icon's inline-end edge is this far inside the rail's edge, in px. */
const RAIL_GUTTER = 8;

/**
 * The collapsed or expanded choice, per member (the expand toggle writes it; the rail reads it back on arrival). A
 * per-viewer convenience: storage that throws or comes back empty leaves the sidebar as the shell starts it.
 */
const RAIL_CHOICE_KEY = 'sidebar-collapsed-v1';
const railChoiceKey = (memberId: number | string): string => `${RAIL_CHOICE_KEY}:${memberId}`;
function readRailChoice(memberId: number | string): boolean | null {
    try {
        const raw = window.localStorage.getItem(railChoiceKey(memberId));
        return raw === '1' ? true : raw === '0' ? false : null;
    } catch {
        return null;
    }
}
function writeRailChoice(memberId: number | string, collapsed: boolean): void {
    try {
        window.localStorage.setItem(railChoiceKey(memberId), collapsed ? '1' : '0');
    } catch {
        /* storage unavailable: the choice lasts this visit */
    }
}

/** What a rail icon spreads to show its tooltip on hover and on keyboard focus (Esc puts it away). */
type TipHandlers = Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur' | 'onKeyDown'>;

interface RailTipState {
    label: string;
    /** A group's row count, drawn after a dot ("People · 5"). */
    count?: number;
    /** Viewport px: the icon's vertical middle, and the rail's edge plus RAIL_OFFSET. */
    top: number;
    left: number;
}

/** Native Popover API: the tooltip goes in the top layer, over the page and clear of the sidebar's own stacking. */
const supportsPopover = (): boolean =>
    typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

/**
 * The rail's label beside an icon (the drawn 32px chip with its arrow). The icon carries the name as its aria-label, so
 * this is the sighted echo of it and hidden from assistive technology. In the top layer (a manual popover) where the
 * browser has one, so neither the sidebar's stacking nor its scroller clips it; fixed on the dropdown layer otherwise.
 */
const RailTip: React.FC<RailTipState> = ({ label, count, top, left }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [native] = useState(supportsPopover);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!native || !el) return undefined;
        try { el.showPopover(); } catch { /* already shown */ }
        return () => { try { el.hidePopover(); } catch { /* already hidden */ } };
    }, [native]);
    return (
        <div
            ref={ref}
            role="tooltip"
            aria-hidden="true"
            popover={native ? 'manual' : undefined}
            data-rail-tip=""
            style={{ inset: 'auto', margin: 0, top, left }}
            className="fixed z-dropdown -translate-y-1/2 pointer-events-none overflow-visible flex items-center gap-1.5 h-8 px-3 py-0 rounded-lg border border-line-strong bg-panel text-ink text-xs font-medium whitespace-nowrap shadow-lift"
            {...CHROME_WORDS_MARK}
        >
            <span aria-hidden="true" className="absolute -left-1 top-1/2 -translate-y-1/2 size-2 rotate-45 bg-panel border-l border-b border-line-strong" />
            {label}
            {typeof count === 'number' && (
                <>
                    <span className="text-mute">·</span>
                    {/* A count is never chrome: drawn as a shape inside the tip's kept words, as the nav row's count is. */}
                    <span className="tabular-nums" {...SHAPES_MARK}>{count}</span>
                </>
            )}
        </div>
    );
};

const NavRow: React.FC<{
    item: NavItemDef;
    active: boolean;
    rail: boolean;
    /** A row of the rail's group menu: a menuitem, reached by the menu's arrow keys rather than Tab. */
    menu?: boolean;
    /** The rail's tooltip, on hover and on keyboard focus (rail icons only). */
    tip?: TipHandlers;
    /** A foot row: as wide as its words, beside the other, a little tighter; the last of two takes the row's rest. */
    foot?: boolean;
    grow?: boolean;
    onSelect: (view: string) => void;
    /** A count beside the label (the client's open requests, canvas 4a "My requests 6"); hidden at zero and on the rail. */
    count?: number;
    /** The count is a floor ("3+"): a part of it could not be read. */
    countFloor?: boolean;
    /** What the count counts, in the words a screen reader hears after it ("waiting on you"). */
    countWord?: string;
    /** 'risk': the count is overdue kit, drawn red; otherwise work waiting, amber. Unset: the accent (My requests). */
    countTone?: 'warn' | 'risk';
    /** The count told store by store, on hover and as the row's description ("Quartermaster 1 overdue, Warehouse 3 waiting"). */
    countTitle?: string;
}> = ({ item, active, rail, menu, tip, foot, grow, onSelect, count, countFloor, countWord, countTone, countTitle }) => {
    const intent = viewIntent(item.view);
    const railTip = rail ? tip : undefined;
    return (
    <button
        type="button"
        onClick={() => onSelect(item.view)}
        {...railTip}
        {...intent}
        // Focus starts the page's code AND names the rail icon: both handlers run.
        onFocus={(e) => { intent.onFocus(); railTip?.onFocus?.(e); }}
        role={menu ? 'menuitem' : undefined}
        tabIndex={menu ? -1 : undefined}
        aria-current={active ? 'page' : undefined}
        aria-label={rail ? item.label : undefined}
        title={!rail && typeof count === 'number' && count > 0 ? countTitle : undefined}
        className={cx(ROW, rail ? RAIL_ICON : cx(ROW_HEIGHT, foot ? cx('min-w-0 px-3 gap-2', grow && 'flex-1') : 'w-full px-4 gap-3'), active ? ROW_ACTIVE : ROW_IDLE)}
    >
        <i className={`fa-solid ${item.icon} fa-fw shrink-0`} aria-hidden="true"></i>
        {/* The label is the app's own words (a report's picture keeps them); its count is not. */}
        {!rail && <span className="truncate" {...CHROME_WORDS_MARK}>{item.label}</span>}
        {!rail && typeof count === 'number' && count > 0 && (
            <>
                {/* A count with words is read "Logistics 3 waiting on you" (the Client's My requests row reads as it always has).
                    It is the viewer's own (their overdue kit, their requests): a report's picture draws it as a shape. */}
                {countWord && ' '}
                <MonoLabel tone={countTone ?? 'accent'} size={countTone ? 'sm' : 'xs'} weight={countTone ? 'semibold' : undefined} className="ml-auto shrink-0 tabular-nums" data-testid={`nav-count-${item.view}`} {...SHAPES_MARK}>
                    {`${count}${countFloor ? '+' : ''}`}{countWord && <>{' '}<span className="sr-only">{countWord}</span></>}
                </MonoLabel>
            </>
        )}
    </button>
    );
};

const Sidebar: React.FC<SidebarProps> = ({
    activeView,
    setActiveView,
    isSidebarCollapsed,
    setIsSidebarCollapsed,
    isMobileOpen,
    setIsMobileOpen,
}) => {
    const { currentUser, hasPermission } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const hydratedServiceRequests = useDataField('hydratedServiceRequests');
    const { serverBuildVersion } = useConfig();
    const org = useOrgChrome('ORG');
    const { governmentsFeatureConfig } = useGovernment();
    const { canInstall, isInstalled, promptInstall, iosSteps } = usePWAInstall();
    // iOS Safari has no install prompt: Install app opens the Share steps, drawn beside the drawer, never inside its inert.
    const [iosStepsOpen, setIosStepsOpen] = useState(false);
    const { isExpanded, toggle, ensureExpanded } = useSidebarGroups();

    // The product switch reads the server's fact — the system Client role id the boot
    // bundle carries — never the name-derived tier alone (lib/clientTier.ts).
    const isClient = isClientTier(currentUser, orgMeta);
    const features = orgMeta?.features as ViewGateContext['features'];
    const governmentsEnabled = governmentsFeatureConfig?.enabled === true;
    const gateCtx = useMemo<ViewGateContext>(
        () => ({ hasPermission, isClient, features, governmentsEnabled }),
        [hasPermission, isClient, features, governmentsEnabled],
    );
    const nav = useMemo(() => visibleNav(gateCtx), [gateCtx]);

    // The client's requests, counted on the My requests row (canvas 4a "My requests 6" beside
    // "ALL 6 →" — the same number): their own slice is already only their rows. Not the open
    // count — the server allows one open request at a time, so that would read 1 or nothing.
    // A member's rows are the queue's business, not the sidebar's — the ONE gate is at the
    // render site (the Client's My requests row), so the count is simply the viewer's own rows.
    const requestCount = useMemo(() => {
        if (!currentUser) return 0;
        return (hydratedServiceRequests ?? []).filter(r => r.clientId === currentUser.id).length;
    }, [currentUser, hydratedServiceRequests]);
    // A pinned row's count, on the sidebar's row and the phone bar's tab alike.
    const pinnedCount = (view: string) => (isClient && view === 'requests' ? requestCount : undefined);

    // The Logistics row carries what waits on the viewer across the stores (the hub's old "N on you"), summed from the
    // counts Logistics pages last read (hooks/useStoreCounts.ts); nothing before a Logistics page has read one, a floor
    // while a store that counts was not read, never for a Client (no Logistics).
    const storeCounts = useStoreCounts(viewerKey(currentUser?.id));
    const logisticsCount = useMemo(
        () => (isClient ? null : logisticsTotal(storeCounts, logisticsCountingStores(gateCtx))),
        [isClient, storeCounts, gateCtx],
    );

    // The group housing the current view opens on arrival (stops "where am I?"); the
    // member can still fold it, and that choice persists like any other. A Client has no
    // groups, so a client view (Marketplace sits in ASSETS for a member) opens nothing and
    // writes nothing to the per-user group memory.
    const activeGroup = useMemo(() => (isClient ? null : groupForView(activeView)), [isClient, activeView]);
    useEffect(() => {
        if (activeGroup) ensureExpanded(activeGroup);
    }, [activeGroup, ensureExpanded]);

    const drawer = useDrawer();
    const closeRef = useRef<HTMLButtonElement>(null);
    // Shut by Esc or the close button: focus goes back to the menu pill that opened it (the drawer turns inert).
    const shut = useCallback(() => {
        setIsMobileOpen(false);
        shellMenuPill()?.focus({ preventScroll: true });
    }, [setIsMobileOpen]);
    // Opened: focus moves into it, to its close button.
    useEffect(() => {
        if (drawer && isMobileOpen) closeRef.current?.focus({ preventScroll: true });
    }, [drawer, isMobileOpen]);
    useEffect(() => {
        if (!drawer || !isMobileOpen) return undefined;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            // An Esc in a dialog opened from the drawer (the iOS install steps) is that dialog's own close request: left
            // uncancelled so the platform closes it, and the drawer stays open under it for focus to return to.
            if (e.target instanceof Element && e.target.closest('dialog')) return;
            e.preventDefault();
            shut();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [drawer, isMobileOpen, shut]);

    const handleNavClick = useCallback((view: string) => {
        // From the drawer, focus leaves it before it turns inert: to the menu pill, and from there to the new page's heading.
        if (drawer && isMobileOpen) shellMenuPill()?.focus({ preventScroll: true });
        setActiveView(view);
        setIsMobileOpen(false);
    }, [setActiveView, setIsMobileOpen, drawer, isMobileOpen]);

    // Desktop collapsed rail: icons only. The mobile drawer always shows the full shape.
    const rail = isSidebarCollapsed && !isMobileOpen;
    // Signature touch 02: the banner plate, when the org set a banner and the sidebar is open (the rail keeps the mark alone).
    const plate = !rail && !!org.banner;

    // The expand toggle's choice, read back once per member on arrival (before the first paint, so an expanded sidebar
    // never flashes); the toggle writes it. Nothing else collapses or expands the sidebar.
    const memberId = currentUser?.id ?? null;
    useLayoutEffect(() => {
        if (memberId === null) return;
        const stored = readRailChoice(memberId);
        if (stored !== null) setIsSidebarCollapsed(stored);
    }, [memberId, setIsSidebarCollapsed]);
    const toggleCollapsed = () => {
        const next = !isSidebarCollapsed;
        if (memberId !== null) writeRailChoice(memberId, next);
        setIsSidebarCollapsed(next);
    };

    // The rail's tooltip: one at a time, beside the icon it names; none once the sidebar is not a rail.
    const [tip, setTip] = useState<RailTipState | null>(null);
    if (!rail && tip !== null) setTip(null);
    const hideTip = useCallback(() => setTip(null), []);
    const showTip = useCallback((el: HTMLElement, label: string, count?: number) => {
        const r = el.getBoundingClientRect();
        const railEdge = el.closest('aside')?.getBoundingClientRect().right ?? r.right + RAIL_GUTTER;
        setTip({ label, count, top: r.top + r.height / 2, left: railEdge + RAIL_OFFSET });
    }, []);
    const tipFor = (label: string): TipHandlers => ({
        onMouseEnter: (e) => showTip(e.currentTarget, label),
        onMouseLeave: hideTip,
        onFocus: (e) => showTip(e.currentTarget, label),
        onBlur: hideTip,
        onKeyDown: (e) => { if (e.key === 'Escape') hideTip(); },
    });
    const jumpTip = rail ? tipFor(`Jump to… ${commandKeyWords('K')}`) : undefined;
    const jumpIntent = jumpToIntent();

    // The rail's group menu: one open at a time. It shuts on a route change and whenever the sidebar stops being a rail
    // (expanded, the drawer opened, or the window down to drawer width): adjusted during render, React's "derive from a
    // change" pattern, so a stale menu never paints.
    const railMenus = rail && !drawer;
    const [openGroup, setOpenGroup] = useState<NavGroupKey | null>(null);
    // The group whose icon the pointer has just moved the open menu to: a pointer always enters an icon before it presses
    // it, so the press that follows keeps that menu open (a switch) instead of toggling it shut. Leaving the icon or the
    // press itself clears it.
    const hoverSwitchedRef = useRef<NavGroupKey | null>(null);
    const [menuView, setMenuView] = useState(activeView);
    if (menuView !== activeView) {
        setMenuView(activeView);
        if (openGroup !== null) setOpenGroup(null);
    }
    if (!railMenus && openGroup !== null) setOpenGroup(null);
    const onMenuChange = useCallback((key: NavGroupKey, next: boolean) => {
        if (next) setTip(null);
        setOpenGroup(prev => (next ? key : prev === key ? null : prev));
    }, []);
    // A row picked from the menu: it shuts (the same row picked again changes no view), then the shell navigates and
    // hands focus to the new page's heading (DashboardApp).
    const pickFromMenu = useCallback((view: string) => {
        setOpenGroup(null);
        handleNavClick(view);
    }, [handleNavClick]);

    if (!currentUser) return null;

    const drifted = isBuildDrift(serverBuildVersion, APP_VERSION);

    // A group on the rail: its icon is a menu button; the menu beside the rail holds the group's rows as the open
    // sidebar draws them, the current one marked and focused on open. Hover names the icon; while another group's menu
    // is open, hover moves the menu to this group (the menubar habit) and the press that follows keeps it there. From
    // cold, hover opens nothing.
    const railGroup = (g: VisibleNavGroup) => (
        <Popover
            key={g.key}
            placement="right-start"
            role="menu"
            label={g.label}
            gap={RAIL_GUTTER + RAIL_OFFSET}
            initialFocus='[aria-current="page"]'
            open={railMenus && openGroup === g.key}
            onOpenChange={next => onMenuChange(g.key, next)}
            trigger={p => (
                <button
                    type="button"
                    {...p}
                    aria-label={g.label}
                    data-nav-rail-group={g.key}
                    onClick={() => {
                        const switched = hoverSwitchedRef.current === g.key && openGroup === g.key;
                        hoverSwitchedRef.current = null;
                        if (!switched) p.onClick();
                    }}
                    onMouseEnter={e => {
                        if (openGroup !== null) {
                            if (openGroup !== g.key) {
                                hoverSwitchedRef.current = g.key;
                                setOpenGroup(g.key);
                            }
                            return;
                        }
                        showTip(e.currentTarget, g.label, g.items.length);
                    }}
                    onMouseLeave={() => {
                        hoverSwitchedRef.current = null;
                        hideTip();
                    }}
                    onFocus={e => { if (openGroup === null) showTip(e.currentTarget, g.label, g.items.length); }}
                    onBlur={hideTip}
                    onKeyDown={e => {
                        if (e.key === 'Escape') hideTip();
                        if (e.key === 'ArrowRight' && openGroup !== g.key) {
                            e.preventDefault();
                            hideTip();
                            setOpenGroup(g.key);
                        }
                    }}
                    className={cx(ROW, RAIL_ICON, activeGroup === g.key ? ROW_ACTIVE : ROW_IDLE)}
                >
                    <i className={`fa-solid ${g.icon} fa-fw`} aria-hidden="true"></i>
                </button>
            )}
        >
            {/* ArrowLeft goes back to the icon (Esc too, the kit's); Tab leaves the menu and shuts it. */}
            <div
                className="min-w-55"
                onKeyDown={e => {
                    if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        e.stopPropagation();
                        setOpenGroup(null);
                    } else if (e.key === 'Tab') {
                        setOpenGroup(null);
                    }
                }}
            >
                <MonoLabel tone="mute" className="flex items-center h-7 px-3" {...CHROME_WORDS_MARK}>{g.label}</MonoLabel>
                <div className="space-y-0.5">
                    {g.items.map(item => treeRow(item, { rail: false, menu: true }))}
                </div>
            </div>
        </Popover>
    );

    // One row of the tree, the Logistics row with what waits on the viewer across the stores.
    const treeRow = (item: NavItemDef, opts: { rail: boolean; foot?: boolean; grow?: boolean; menu?: boolean }) => (
        <NavRow
            key={item.view}
            item={item}
            active={itemMatchesView(item, activeView)}
            rail={opts.rail}
            menu={opts.menu}
            tip={opts.rail ? tipFor(item.label) : undefined}
            foot={opts.foot}
            grow={opts.grow}
            onSelect={opts.menu ? pickFromMenu : handleNavClick}
            {...(item.view === 'logistics' && logisticsCount
                ? {
                    count: logisticsCount.n,
                    countFloor: logisticsCount.floor,
                    countWord: logisticsCount.overdueOnly ? 'overdue' : 'waiting on you',
                    countTone: logisticsCount.overdueOnly ? 'risk' : 'warn',
                    countTitle: logisticsTotalWords(logisticsCount),
                }
                : {})}
        />
    );
    const sections = sidebarSections(nav.groups);

    return (
        <>
            {/* The drawer's dim is the scrim: the ground itself on dark (what bg-ground/75 drew), a navy dim on light, where the
                ground at 75% was a white frost over the page. */}
            <div
                className={cx(
                    'fixed inset-0 bg-scrim/75 backdrop-blur-[3px] z-90 lg:hidden transition-opacity duration-(--dur-slow) ease-standard',
                    isMobileOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none',
                )}
                onClick={shut}
                aria-hidden="true"
            />

            <aside
                id={SHELL_SIDEBAR_ID}
                aria-label="Sidebar"
                inert={drawer && !isMobileOpen}
                className={cx(
                    'fixed top-0 bottom-0 left-0 z-100 lg:static lg:z-auto flex flex-col bg-chrome border-r border-line transition-[width,translate,box-shadow] duration-(--dur-slow) ease-standard w-72 max-lg:pt-(--shell-inset-top) max-lg:pl-(--shell-inset-left) pb-(--shell-inset-bottom)',
                    isMobileOpen ? 'translate-x-0 shadow-lift' : '-translate-x-full lg:translate-x-0 lg:shadow-none',
                    isSidebarCollapsed ? 'lg:w-20' : 'lg:w-72',
                )}
            >
                <div className="flex flex-col h-full">
                    {/* Brand row: the shell bar's height (`--spacing-shell-bar`, the header's too), so the two bottom edges meet in one line;
                        with the org's banner set (signature touch 02, orgChrome.tsx) a taller plate with the banner behind the mark, the
                        name as the org wrote it and its motto. The rail keeps the mark alone. The org's own words and pictures, the same
                        for every member: a report's picture keeps them (CHROME_WORDS_MARK). */}
                    <div
                        data-testid="sidebar-brand"
                        data-org-plate={plate ? 'banner' : 'plain'}
                        className={cx(
                            'relative isolate flex shrink-0 border-b border-line-2',
                            plate ? 'h-[104px] items-end overflow-hidden px-3 pb-2.5' : 'h-shell-bar items-center',
                            !plate && (rail ? 'justify-center px-0' : 'gap-3 px-5'),
                        )}
                        {...CHROME_WORDS_MARK}
                    >
                        {plate && <OrgBanner src={org.banner} testId="sidebar-banner" wash="bg-linear-to-t from-chrome from-[8%] via-chrome/70 to-chrome/20" />}
                        <div className={cx('flex min-w-0 items-center', !rail && 'flex-1 gap-3')}>
                            <OrgMark
                                org={org}
                                arrival
                                className={cx('transition-[width,height] duration-(--dur-slow) ease-standard', rail ? 'h-8 w-8' : 'h-10 w-10', plate && 'rounded-lg border border-line-strong bg-panel')}
                            />
                            {!rail && (
                                <div className="flex min-w-0 flex-col text-left">
                                    <span className="truncate text-[15px] font-bold leading-5 text-ink" data-testid="sidebar-org-name">{org.name}</span>
                                    {org.motto && <span className="truncate font-serif text-[13px] leading-[18px] text-ink-2" data-testid="sidebar-org-motto">{org.motto}</span>}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={toggleCollapsed}
                            {...(rail ? tipFor('Expand sidebar') : undefined)}
                            className={cx(
                                'hidden lg:flex items-center justify-center h-7 w-7 rounded-md text-mute hover:text-ink hover:bg-ghost transition-colors',
                                rail ? 'absolute -bottom-3.5 left-1/2 -translate-x-1/2 bg-chrome border border-line' : plate ? 'absolute top-1.5 right-2 border border-line bg-chrome/70' : 'ml-auto',
                            )}
                            aria-label={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                            title={rail ? undefined : isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        >
                            <i className={`fa-solid ${isSidebarCollapsed ? 'fa-angles-right' : 'fa-angles-left'} text-xs`} aria-hidden="true"></i>
                        </button>
                        <button
                            ref={closeRef}
                            type="button"
                            onClick={shut}
                            className={cx('lg:hidden h-11 w-11 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-ghost', plate ? 'absolute top-1 right-1 bg-chrome/70' : 'ml-auto')}
                            aria-label="Close menu"
                        >
                            <i className="fa-solid fa-xmark text-lg" aria-hidden="true"></i>
                        </button>
                    </div>

                    {/* Jump to… ⌘K (this only asks for it). Not for a Client.
                           the client app has no ⌘K and DashboardApp mounts no palette for them. */}
                    {!isClient && (
                        <div className={cx('shrink-0', rail ? 'px-2 pt-5 pb-2' : 'px-3 pt-4 pb-2')} {...CHROME_WORDS_MARK}>
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                className={cx('w-full', rail ? 'px-0' : 'justify-between')}
                                icon={<i className="fa-solid fa-magnifying-glass fa-fw" aria-hidden="true"></i>}
                                trailing={rail ? undefined : <kbd className="font-mono text-[10px] text-faint pointer-coarse:hidden" data-testid="jump-to-kbd">{commandKeyWords('K')}</kbd>}
                                aria-label={`Jump to… ${commandKeyWords('K')}`}
                                title={rail ? undefined : `Jump to… (${commandKeyWords('K')})`}
                                {...jumpTip}
                                {...jumpIntent}
                                // Focus starts the palette's code AND names the rail icon: both handlers run.
                                onFocus={(e: React.FocusEvent<HTMLButtonElement>) => { jumpIntent.onFocus(); jumpTip?.onFocus?.(e); }}
                                onClick={() => { setIsMobileOpen(false); window.dispatchEvent(new CustomEvent('app:jump-to')); }}
                            >
                                {rail ? undefined : 'Jump to…'}
                            </ActionButton>
                        </div>
                    )}

                    {/* One Primary landmark: the tree scrolls, the foot row stays above the build row. */}
                    <nav aria-label="Primary" className="flex-1 min-h-0 flex flex-col text-left">
                        <div onScroll={rail ? hideTip : undefined} className={cx('flex-1 min-h-0 overflow-y-auto overflow-x-hidden custom-scrollbar pb-4', rail ? 'px-2' : 'pl-0 pr-3', isClient && 'pt-4')}>
                            <div className="space-y-0.5">
                                {nav.pinned.map(item => (
                                    <NavRow
                                        key={item.view}
                                        item={item}
                                        active={itemMatchesView(item, activeView)}
                                        rail={rail}
                                        tip={rail ? tipFor(item.label) : undefined}
                                        onSelect={handleNavClick}
                                        count={pinnedCount(item.view)}
                                    />
                                ))}
                            </div>

                            {rail ? (
                                sections.length > 0 && (
                                    <div className="mt-3 pt-3 border-t border-line space-y-0.5">
                                        {/* A group is its icon; a flat row is a destination like the pinned. */}
                                        {sections.map(s => (s.kind === 'group'
                                            ? railGroup(s.group)
                                            : s.items.map(item => treeRow(item, { rail: true }))))}
                                    </div>
                                )
                            ) : (
                                sections.map(s => {
                                    if (s.kind === 'flat') {
                                        // A group of one is not a group; its row stands under a rule, with no header.
                                        return (
                                            <div key={`flat-${s.keys.join('-')}`} className="mt-3 pt-3 border-t border-line space-y-0.5" data-nav-flat={s.keys.join(' ')}>
                                                {s.items.map(item => treeRow(item, { rail: false }))}
                                            </div>
                                        );
                                    }
                                    const g = s.group;
                                    // Open until the member folds it; the fold is remembered.
                                    const open = isExpanded(g.key, true);
                                    return (
                                        <details key={g.key} open={open} className="mt-3 group/nav" data-nav-group={g.key}>
                                            <summary
                                                onClick={e => { e.preventDefault(); toggle(g.key, true); }}
                                                className="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex items-center gap-2 min-h-9 pointer-fine:min-h-6 pl-4 pr-3 rounded-r-lg hover:bg-ghost transition-colors"
                                            >
                                                <MonoLabel tone={open ? 'mute' : 'faint'} className="truncate" {...CHROME_WORDS_MARK}>{g.label}</MonoLabel>
                                                <i className={cx('fa-solid fa-chevron-down text-[9px] text-faint shrink-0 ml-auto transition-transform', open ? 'rotate-180' : 'rotate-0')} aria-hidden="true"></i>
                                            </summary>
                                            <div className="mt-0.5 space-y-0.5">
                                                {g.items.map(item => treeRow(item, { rail: false }))}
                                            </div>
                                        </details>
                                    );
                                })
                            )}
                        </div>

                        {nav.foot.length > 0 && (
                            <div className={cx('shrink-0 border-t border-line py-2', rail ? 'px-2 space-y-0.5' : 'pl-0 pr-3 flex items-center gap-1')} data-nav-foot="">
                                {nav.foot.map((item, i) => treeRow(item, { rail, foot: !rail, grow: !rail && nav.foot.length > 1 && i === nav.foot.length - 1 }))}
                            </div>
                        )}
                    </nav>

                    {/* No member row: who is signed in is said once, in the header's avatar menu (v16 dashboard shell). */}

                    {/* Build row: the app's own words, kept in a report's picture (CHROME_WORDS_MARK). */}
                    <div className={cx('shrink-0 border-t border-line bg-well/40', rail ? 'px-2 py-3 space-y-2' : 'px-4 py-3 space-y-2')} {...CHROME_WORDS_MARK}>
                        {canInstall && !isInstalled && (
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                className={cx('w-full', rail && 'px-0')}
                                icon={<i className="fa-solid fa-download fa-fw" aria-hidden="true"></i>}
                                aria-label="Install app"
                                title={rail ? undefined : 'Install app'}
                                {...(rail ? tipFor('Install app') : undefined)}
                                onClick={iosSteps ? () => setIosStepsOpen(true) : promptInstall}
                            >
                                {rail ? undefined : 'Install app'}
                            </ActionButton>
                        )}

                        {drifted ? (
                            <div className="space-y-2">
                                <p role="status" className={cx('text-xs text-ink-2 leading-snug', rail && 'sr-only')}>
                                    A newer build is running on the server
                                </p>
                                <ActionButton
                                    variant="primary"
                                    size="sm"
                                    className={cx('w-full', rail && 'px-0')}
                                    icon={<i className="fa-solid fa-rotate-right fa-fw" aria-hidden="true"></i>}
                                    aria-label="New build · reload"
                                    title={rail ? undefined : 'New build · reload'}
                                    {...(rail ? tipFor('New build · reload') : undefined)}
                                    onClick={() => window.location.reload()}
                                >
                                    {rail ? undefined : 'New build · reload'}
                                </ActionButton>
                            </div>
                        ) : (
                            !rail && (
                                <button
                                    type="button"
                                    onClick={() => handleNavClick('changelog')}
                                    className="block w-full text-left hover:text-ink transition-colors"
                                    title="What changed in this build"
                                >
                                    <MonoLabel tone="faint">{APP_VERSION_LABEL}</MonoLabel>
                                </button>
                            )
                        )}

                    </div>
                </div>
                {rail && tip && <RailTip {...tip} />}
            </aside>
            {iosStepsOpen && <IosInstallSteps open onClose={() => setIosStepsOpen(false)} />}

            {/* Below md, the phone's bottom bar (option A): this navigation's first four pinned rows and More, which opens the drawer. */}
            <PhoneNavBar activeView={activeView} nav={nav} countFor={pinnedCount} onSelect={handleNavClick} isMobileOpen={isMobileOpen} setIsMobileOpen={setIsMobileOpen} />
        </>
    );
};

export default Sidebar;

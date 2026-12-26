import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';

// WHY THIS FILE EXISTS
// --------------------
// The v16 shell re-cuts the sidebar onto the one navigation manifest. A destination you
// cannot open, a group with nothing in it, a locked or teaser state, the duty toggle and
// the EAM button (moved to the header), a "new build" toast that scrolls away (it is a
// prompt that stays). A restyle that rewrites every className is exactly the change that
// quietly drops one of these, so they are pinned by BEHAVIOUR here: what renders for a
// given viewer, what the active row announces, what a click persists, and what the build
// row becomes on drift.

const { auth, data, config, gov, pwa } = vi.hoisted(() => ({
    auth: {
        perms: new Set<string>(),
        role: 'Member',
        user: { id: 7, name: 'Cdr. Vale', avatarUrl: 'https://cdn.example/avatar.png', role: 'Member', rank: { name: 'Commander' }, isDuty: false } as
            { id: number; name: string; avatarUrl: string; role: string; rank: { name: string }; isDuty: boolean } | null,
    },
    data: { features: {} as Record<string, unknown>, requests: [] as Array<{ id: string; clientId: number; status: string }>, clientRoleId: null as number | null },
    config: { serverBuildVersion: null as string | null | undefined, name: 'Test Org', banner: '', motto: '', iconUrl: 'https://cdn.example/icon.png' },
    gov: { enabled: false },
    pwa: { canInstall: false, isInstalled: false, promptInstall: vi.fn(), iosSteps: false },
}));

// The session's hasPermission reads the implication ladder (contexts/SessionContext.tsx).
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
    useAuth: () => ({
        currentUser: auth.user ? { ...auth.user, role: auth.role } : null,
        hasPermission: (p: string) => permissionSatisfied([...auth.perms], p),
        // The duty control used to be wired here; the sidebar must not reach for it any more
        // (it is startDuty / topUpDuty / endDuty on the header now).
        idleTime: 0,
    }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: data.features, clientRoleId: data.clientRoleId }, hydratedServiceRequests: data.requests }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: config.name, iconUrl: config.iconUrl }, publicPageConfig: { heroImageUrl: config.banner, motto: config.motto }, serverBuildVersion: config.serverBuildVersion }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: gov.enabled } }),
}));
vi.mock('../hooks/usePWAInstall', () => ({
    usePWAInstall: () => pwa,
}));

import Sidebar from '../components/layout/Sidebar';
import { APP_VERSION, APP_VERSION_LABEL } from '../lib/version';
import { commandKeyWords } from '../lib/readerKeys';

/** The reader's platform, as navigator reports it, for one test; put back after. */
function onPlatform<T>(platform: string, run: () => T): T {
    Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
    try { return run(); } finally { delete (window.navigator as { platform?: string }).platform; }
}

const ALL_PERMS = [
    'request:dispatch', 'operations:view', 'warrant:view', 'intel:view', 'user:toggle_duty', 'user:view:roster', 'hr:view',
    'fleet:view', 'alliance:view', 'gov:view', 'marketplace:view', 'blueprint:view', 'finance:view', 'qm:view',
    'warehouse:view', 'academy:view', 'wiki:view', 'radio:manage', 'admin:access', 'admin:broadcast:eam',
];
const ALL_FEATURES = Object.fromEntries(
    ['leaderboard', 'externalTools', 'marketplace', 'blueprints', 'finances', 'quartermaster', 'warehouse', 'academy']
        .map(k => [k, { enabled: true, client_visible: true }]),
);

const asFullViewer = () => {
    auth.perms = new Set(ALL_PERMS);
    data.features = ALL_FEATURES;
    gov.enabled = true;
};
const asNobody = () => {
    auth.perms = new Set();
    data.features = {};
    gov.enabled = false;
};

const STORAGE_KEY = 'sidebar-group-state-v2';

function mount(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
    const setActiveView = vi.fn();
    const setIsSidebarCollapsed = vi.fn();
    const setIsMobileOpen = vi.fn();
    const utils = render(
        <Sidebar
            activeView="dashboard"
            setActiveView={setActiveView}
            isSidebarCollapsed={false}
            setIsSidebarCollapsed={setIsSidebarCollapsed}
            isMobileOpen={false}
            setIsMobileOpen={setIsMobileOpen}
            {...props}
        />,
    );
    return { ...utils, setActiveView, setIsSidebarCollapsed, setIsMobileOpen };
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' });
const navButtons = () => within(nav()).getAllByRole('button').map(b => b.textContent?.trim() ?? '');
const summaries = () => Array.from(nav().querySelectorAll('summary'));
const groupOf = (key: string) => nav().querySelector(`details[data-nav-group="${key}"]`) as HTMLDetailsElement | null;
const footRow = () => nav().querySelector('[data-nav-foot]') as HTMLElement | null;
const footLabels = () => within(footRow() as HTMLElement).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '');
const flatRows = () => Array.from(nav().querySelectorAll('[data-nav-flat]')) as HTMLElement[];

beforeEach(() => {
    data.requests = [];
    data.clientRoleId = null;
    window.localStorage.clear();
    config.serverBuildVersion = null;
    config.banner = '';
    config.name = 'Test Org';
    config.motto = '';
    config.iconUrl = 'https://cdn.example/icon.png';
    auth.role = 'Member';
    asNobody();
});

describe('The sidebar hides what you cannot open', () => {
    it('a viewer with no permissions sees Dashboard, Service requests, External tools (every member’s, drawn flat) and Help (the foot row) — and no group header', () => {
        mount();
        expect(navButtons()).toEqual(['Dashboard', 'Service requests', 'External tools', 'Help']);
        // No group summary: People/Assets are not rendered at all, Org's one row is drawn flat, and Help is the foot row's.
        expect(summaries()).toHaveLength(0);
        for (const key of ['people', 'assets', 'org']) expect(groupOf(key)).toBeNull();
        expect(footLabels()).toEqual(['Help']);
    });

    it('a full viewer gets option A: five pinned, PEOPLE · ASSETS · ORG with no count on the headers, then the foot row', () => {
        asFullViewer();
        mount();
        expect(navButtons()).toEqual([
            'Dashboard', 'Service requests', 'Dispatch', 'Operations', 'Intelligence',
            'Personnel', 'Org chart', 'People Ops', 'Academy', 'Alliances',
            'Fleet', 'Logistics', 'Finances', 'Marketplace',
            'Wiki', 'External tools', 'Government', 'Broadcasts', 'Comms',
            'Help', 'Admin console',
        ]);
        // The "N places" count left the headers; the header is its word and the fold's chevron.
        expect(summaries().map(s => s.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['People', 'Assets', 'Org']);
        expect(nav().textContent).not.toMatch(/\d+ places?\b/);
        expect(footLabels()).toEqual(['Help', 'Admin console']);
        // As drawn: Help as wide as its word, the console taking the rest of the row.
        expect(within(footRow() as HTMLElement).getByRole('button', { name: 'Admin console' }).className.split(/\s+/)).toContain('flex-1');
        expect(within(footRow() as HTMLElement).getByRole('button', { name: 'Help' }).className.split(/\s+/)).not.toContain('flex-1');
        expect(flatRows()).toHaveLength(0);
    });

    it('a gated-out item never renders, even inside a group that is otherwise shown — and nothing says locked', () => {
        asFullViewer();
        auth.perms.delete('gov:view');               // Government gone; Org keeps Wiki, External tools, Broadcasts and Comms
        data.features = { ...ALL_FEATURES, finances: { enabled: false } }; // Finances gone: module off
        auth.perms.delete('request:dispatch');       // a PINNED item gone
        mount();
        const labels = navButtons();
        expect(labels).not.toContain('Government');
        expect(labels).not.toContain('Finances');
        expect(labels).not.toContain('Dispatch');
        expect(labels).toContain('Admin console');
        // No Caution Notes row for anyone; a caution note is an advisory, reached through Intelligence.
        expect(labels).not.toContain('Caution Notes');
        expect(labels).toContain('Intelligence');
        const org = within(groupOf('org') as HTMLElement).getAllByRole('button').map(b => b.textContent?.trim());
        expect(org).toEqual(['Wiki', 'External tools', 'Broadcasts', 'Comms']);
        expect(document.body.textContent?.toLowerCase()).not.toMatch(/locked|upgrade|unavailable|no access/);
        expect(document.querySelectorAll('[aria-disabled="true"], button:disabled')).toHaveLength(0);
    });

    it('a Client never sees the Academy even with the permission and the module on', () => {
        asFullViewer();
        auth.role = 'Client';
        mount();
        expect(navButtons()).not.toContain('Academy');
        // …but Marketplace (client_visible) stays.
        expect(navButtons()).toContain('Marketplace');
    });

    it('an org that has not turned Operations on sees Dashboard and Service requests alone above the groups', () => {
        asFullViewer();
        auth.perms.delete('operations:view');
        auth.perms.delete('request:dispatch');
        mount();
        expect(navButtons().slice(0, 2)).toEqual(['Dashboard', 'Service requests']);
        expect(navButtons()).not.toContain('Operations');
    });
});

describe('the active destination', () => {
    it('the row carries aria-current="page" and its group is open; a detail view lights its parent', () => {
        asFullViewer();
        mount({ activeView: 'case-file-detail' });
        const current = within(nav()).getByRole('button', { current: 'page' });
        expect(current).toHaveTextContent('People Ops');
        expect(current.className).toMatch(/\bbg-accent-soft\b/);
        expect(current.className).toMatch(/\bborder-accent\b/);
        expect(groupOf('people')?.open).toBe(true);
        // The other groups are open too — a group starts open until the member folds it.
        for (const key of ['assets', 'org']) expect(groupOf(key)?.open).toBe(true);
        expect(within(nav()).getAllByRole('button', { current: 'page' })).toHaveLength(1);
    });

    it('option A: Intelligence is pinned (lit by the old Caution Notes key too) and Help and the console are lit in the foot row', () => {
        asFullViewer();
        const a = mount({ activeView: 'warrants' });
        const intel = within(nav()).getByRole('button', { current: 'page' });
        expect(intel).toHaveTextContent('Intelligence');
        expect(intel.closest('details, [data-nav-flat], [data-nav-foot]')).toBeNull();
        a.unmount();
        for (const view of ['help', 'admin']) {
            const { unmount } = mount({ activeView: view });
            expect(within(footRow() as HTMLElement).getByRole('button', { current: 'page' })).toHaveTextContent(view === 'help' ? 'Help' : 'Admin console');
            unmount();
        }
    });

    it('People Ops is ONE row, lit by its own view, by a v15 case-file view, and opened at people-ops', () => {
        asFullViewer();
        const { setActiveView } = mount({ activeView: 'people-ops' });
        const people = within(groupOf('people') as HTMLElement).getAllByRole('button').map((b) => b.textContent?.trim() ?? '');
        expect(people.filter((w) => /People Ops/.test(w))).toHaveLength(1);
        // Its sections are the module header's tabs, never sidebar rows; the hub's old name is gone from the sidebar.
        for (const word of ['HR Hub', 'Needs you', 'Recruitment', 'Casework', 'Onboarding', 'Openings']) expect(people.some((w) => w.includes(word)), word).toBe(false);
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveTextContent('People Ops');
        fireEvent.click(within(nav()).getByRole('button', { current: 'page' }));
        expect(setActiveView).toHaveBeenCalledWith('people-ops');
    });

    it('a pinned detail view lights its pinned parent and writes nothing to the group memory', () => {
        asFullViewer();
        mount({ activeView: 'request-detail' });
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveTextContent('Service requests');
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({});
    });

    it('an inactive row has the quiet treatment, not the accent', () => {
        asFullViewer();
        mount({ activeView: 'dashboard' });
        const wiki = within(nav()).getByRole('button', { name: 'Wiki' });
        expect(wiki).not.toHaveAttribute('aria-current');
        expect(wiki.className).toMatch(/\btext-ink-2\b/);
        expect(wiki.className).not.toMatch(/\bbg-accent-soft\b/);
    });
});

describe('groups remember themselves per user (useSidebarGroups)', () => {
    it('With nothing remembered every group starts open; a summary folds it and the fold persists; again opens it', () => {
        asFullViewer();
        mount({ activeView: 'dashboard' });
        for (const key of ['people', 'assets', 'org']) expect(groupOf(key)?.open, key).toBe(true);
        const assets = groupOf('assets') as HTMLDetailsElement;
        fireEvent.click(assets.querySelector('summary') as HTMLElement);
        expect(assets.open).toBe(false);
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({ assets: false });
        fireEvent.click(assets.querySelector('summary') as HTMLElement);
        expect(assets.open).toBe(true);
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({ assets: true });
    });

    it('a remembered fold comes back folded on the next mount, the others open', () => {
        asFullViewer();
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ org: false }));
        mount({ activeView: 'dashboard' });
        expect(groupOf('org')?.open).toBe(false);
        expect(groupOf('assets')?.open).toBe(true);
        expect(groupOf('people')?.open).toBe(true);
    });

    it('the memory written while every group started folded (v1) is not read: the tree starts open once', () => {
        asFullViewer();
        window.localStorage.setItem('sidebar-group-state-v1', JSON.stringify({ people: false, assets: false }));
        mount({ activeView: 'dashboard' });
        expect(groupOf('people')?.open).toBe(true);
        expect(groupOf('assets')?.open).toBe(true);
    });

    it('the active view\'s group opens on arrival even when folded, and the member can still fold it', () => {
        asFullViewer();
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ assets: false }));
        mount({ activeView: 'fleet' });
        const assets = groupOf('assets') as HTMLDetailsElement;
        expect(assets.open).toBe(true);
        fireEvent.click(assets.querySelector('summary') as HTMLElement);
        expect(assets.open).toBe(false);
    });
});

describe('navigation', () => {
    it('clicking a row navigates and closes the mobile drawer', () => {
        asFullViewer();
        const { setActiveView, setIsMobileOpen } = mount({ isMobileOpen: true });
        fireEvent.click(within(nav()).getByRole('button', { name: 'Fleet' }));
        expect(setActiveView).toHaveBeenCalledWith('fleet');
        expect(setIsMobileOpen).toHaveBeenCalledWith(false);
    });

    it('a row pressed hands no glyph to the new page\'s header; the brand row keeps the boot\'s arrival mark', () => {
        asFullViewer();
        (document as unknown as { startViewTransition?: unknown }).startViewTransition = vi.fn();
        try {
            const { setActiveView } = mount({ activeView: 'dashboard' });
            const fleet = within(nav()).getByRole('button', { name: 'Fleet' });
            fireEvent.click(fleet);
            expect(setActiveView).toHaveBeenCalledWith('fleet');
            expect(nav().querySelectorAll('[data-vt-glyph]')).toHaveLength(0);
            expect(within(screen.getByTestId('sidebar-brand')).getByTestId('org-mark')).toHaveAttribute('data-arrival-mark');
        } finally {
            delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
        }
    });

    it('"Jump to…" names the reader\'s own keys: ⌘K on a Mac, Ctrl+K on Windows and Linux', () => {
        for (const [platform, words] of [['MacIntel', '⌘K'], ['Win32', 'Ctrl+K'], ['Linux x86_64', 'Ctrl+K']] as const) {
            onPlatform(platform, () => {
                const { unmount } = mount();
                const jump = screen.getByRole('button', { name: `Jump to… ${words}` });
                expect(jump).toHaveAttribute('title', `Jump to… (${words})`);
                expect(jump.querySelector('kbd')).toHaveTextContent(words);
                unmount();
            });
        }
    });

    it('"Jump to…" asks for the palette with the app:jump-to window event and navigates nowhere itself', () => {
        const heard = vi.fn();
        window.addEventListener('app:jump-to', heard);
        const { setActiveView } = mount();
        fireEvent.click(screen.getByRole('button', { name: `Jump to… ${commandKeyWords('K')}` }));
        expect(heard).toHaveBeenCalledTimes(1);
        expect(setActiveView).not.toHaveBeenCalled();
        window.removeEventListener('app:jump-to', heard);
    });

    it('the collapsed rail shows the pinned five, one icon per visible group, then the foot row\'s icons; a group icon opens its menu and never expands the sidebar', () => {
        asFullViewer();
        const { setIsSidebarCollapsed, setActiveView } = mount({ isSidebarCollapsed: true, activeView: 'dashboard' });
        expect(summaries()).toHaveLength(0);
        const buttons = within(nav()).getAllByRole('button');
        expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual([
            'Dashboard', 'Service requests', 'Dispatch', 'Operations', 'Intelligence',
            'People', 'Assets', 'Org',
            'Help', 'Admin console',
        ]);
        // The foot row is an icon alone on the rail, and it navigates like the pinned.
        expect(within(footRow() as HTMLElement).getByRole('button', { name: 'Admin console' }).textContent?.trim()).toBe('');
        fireEvent.click(within(footRow() as HTMLElement).getByRole('button', { name: 'Help' }));
        expect(setActiveView).toHaveBeenCalledWith('help');
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
        // Item 3: a group icon is a menu button; it opens the group's menu beside the rail and leaves the rail a rail.
        const org = within(nav()).getByRole('button', { name: 'Org' });
        expect(org).toHaveAttribute('aria-haspopup', 'menu');
        expect(org).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(org);
        expect(org).toHaveAttribute('aria-expanded', 'true');
        const menu = screen.getByRole('menu', { name: 'Org' });
        expect(org.getAttribute('aria-controls')).toBe(menu.id);
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({});
    });

    it('the collapsed rail draws a group of one as its row\'s own icon, which navigates', () => {
        // A new org's member with External tools switched off: Fleet is all of ASSETS and Wiki all of ORG.
        auth.perms = new Set(['operations:view', 'intel:view', 'user:toggle_duty', 'user:view:roster', 'hr:view', 'fleet:view', 'wiki:view']);
        data.features = { externalTools: { enabled: false } };
        const { setActiveView, setIsSidebarCollapsed } = mount({ isSidebarCollapsed: true, activeView: 'dashboard' });
        expect(within(nav()).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual([
            'Dashboard', 'Service requests', 'Operations', 'Intelligence', 'People', 'Fleet', 'Wiki', 'Help',
        ]);
        fireEvent.click(within(nav()).getByRole('button', { name: 'Fleet' }));
        expect(setActiveView).toHaveBeenCalledWith('fleet');
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
    });

    it('the collapsed rail drops a group whose every item is gated out', () => {
        asFullViewer();
        // ORG is Wiki (wiki:view), External tools, Government (gov:view), Broadcasts (admin:broadcast:eam) and Comms
        // (radio:manage): all must go.
        for (const p of ['wiki:view', 'gov:view', 'admin:broadcast:eam', 'radio:manage']) auth.perms.delete(p);
        data.features = { ...ALL_FEATURES, externalTools: { enabled: false } };
        mount({ isSidebarCollapsed: true });
        expect(within(nav()).queryByRole('button', { name: 'Org' })).toBeNull();
        expect(within(nav()).getByRole('button', { name: 'People' })).toBeInTheDocument();
    });

    it('a sender who is not a radio manager has Broadcasts in ORG and no Comms', () => {
        asFullViewer();
        auth.perms.delete('radio:manage');
        const { setActiveView } = mount({ activeView: 'broadcasts' });
        const row = within(groupOf('org') as HTMLElement).getByRole('button', { name: 'Broadcasts' });
        expect(row).toHaveAttribute('aria-current', 'page');
        expect(within(nav()).queryByRole('button', { name: 'Comms' })).toBeNull();
        fireEvent.click(row);
        expect(setActiveView).toHaveBeenCalledWith('broadcasts');
    });

    it('a radio manager who cannot send emergency messages sees Comms and no Broadcasts — hidden, never greyed', () => {
        asFullViewer();
        auth.perms.delete('admin:broadcast:eam');
        mount();
        expect(within(nav()).queryByRole('button', { name: 'Broadcasts' })).toBeNull();
        expect(within(groupOf('org') as HTMLElement).getByRole('button', { name: 'Comms' })).toBeInTheDocument();
    });

    it('A group with one row for the viewer is drawn flat, with no header; a run of them shares one flat section', () => {
        // A new org's member: PEOPLE has three rows, ASSETS only Fleet, ORG only Wiki.
        auth.perms = new Set(['operations:view', 'intel:view', 'user:toggle_duty', 'user:view:roster', 'hr:view', 'fleet:view', 'wiki:view', 'gov:view']);
        data.features = { externalTools: { enabled: false } };
        const { setActiveView } = mount({ activeView: 'fleet' });
        expect(summaries().map(s => s.textContent?.trim())).toEqual(['People']);
        expect(groupOf('assets')).toBeNull();
        expect(groupOf('org')).toBeNull();
        const [flat] = flatRows();
        expect(flatRows()).toHaveLength(1);
        expect(within(flat).getAllByRole('button').map(b => b.textContent?.trim())).toEqual(['Fleet', 'Wiki']);
        expect(within(flat).getByRole('button', { current: 'page' })).toHaveTextContent('Fleet');
        expect(nav().textContent).not.toMatch(/Assets/);
        expect(within(nav()).queryByText('Org')).toBeNull();
        // A flat row writes no fold: there is nothing to fold.
        fireEvent.click(within(flat).getByRole('button', { name: 'Wiki' }));
        expect(setActiveView).toHaveBeenCalledWith('wiki');
        expect(navButtons()).toEqual(['Dashboard', 'Service requests', 'Operations', 'Intelligence', 'Personnel', 'Org chart', 'People Ops', 'Fleet', 'Wiki', 'Help']);
    });

    it('The Logistics row keeps its count when it is drawn flat', async () => {
        const { publishStoreCount, resetStoreCounts } = await import('../hooks/useStoreCounts');
        resetStoreCounts();
        auth.perms = new Set(['qm:view']);
        data.features = { quartermaster: { enabled: true } };
        act(() => { publishStoreCount('7', 'quartermaster', { n: 2, urgent: true, word: 'overdue', tone: 'risk' }); });
        mount({ activeView: 'logistics' });
        expect(groupOf('assets')).toBeNull();
        expect(within(flatRows()[0]).getByRole('button', { name: 'Logistics 2 overdue' })).toBeInTheDocument();
        resetStoreCounts();
    });

    it('A row is 44px for touch and 36px for a fine pointer; the rail\'s icons stay 44px', () => {
        asFullViewer();
        const a = mount();
        for (const name of ['Dashboard', 'Intelligence', 'Fleet', 'Comms', 'Help', 'Admin console']) {
            const classes = within(nav()).getByRole('button', { name }).className.split(/\s+/);
            expect(classes, name).toEqual(expect.arrayContaining(['min-h-11', 'pointer-fine:min-h-9']));
        }
        a.unmount();
        mount({ isSidebarCollapsed: true });
        for (const name of ['Dashboard', 'People', 'Help']) {
            const classes = within(nav()).getByRole('button', { name }).className.split(/\s+/);
            expect(classes, name).toContain('min-h-11');
            expect(classes, name).not.toContain('pointer-fine:min-h-9');
        }
    });

    it('a member without a console permission has Help alone in the foot row; the console\'s avatar row and the header ? are not the sidebar\'s', () => {
        auth.perms = new Set(['wiki:view']);
        const { setActiveView } = mount();
        expect(footLabels()).toEqual(['Help']);
        fireEvent.click(within(footRow() as HTMLElement).getByRole('button', { name: 'Help' }));
        expect(setActiveView).toHaveBeenCalledWith('help');
    });

    it('the phone drawer draws the same tree as the open sidebar, even while the desktop rail is collapsed', () => {
        asFullViewer();
        const open = mount();
        const tree = navButtons();
        const groups = summaries().map(s => s.textContent?.trim());
        open.unmount();
        mount({ isSidebarCollapsed: true, isMobileOpen: true });
        expect(navButtons()).toEqual(tree);
        expect(summaries().map(s => s.textContent?.trim())).toEqual(groups);
        expect(summaries()).toHaveLength(3);
        expect(footLabels()).toEqual(['Help', 'Admin console']);
    });

    it('the phone drawer clears the status bar, the notch side and the home indicator; the desktop column does not double the top', () => {
        asFullViewer();
        mount({ isMobileOpen: true });
        const classes = [...screen.getByRole('complementary', { name: 'Sidebar' }).classList];
        expect(classes).toEqual(expect.arrayContaining(['max-lg:pt-(--shell-inset-top)', 'max-lg:pl-(--shell-inset-left)', 'pb-(--shell-inset-bottom)']));
        expect(classes).not.toContain('pt-(--shell-inset-top)');
    });
});

describe('the collapsed rail: a label beside each icon, a group opens its menu beside the rail', () => {
    const RAIL_KEY = 'sidebar-collapsed-v1:7';
    const railMount = (props: Partial<React.ComponentProps<typeof Sidebar>> = {}) => {
        asFullViewer();
        return mount({ isSidebarCollapsed: true, activeView: 'dashboard', ...props });
    };
    const icon = (name: string) => within(nav()).getByRole('button', { name });
    const tooltip = () => document.querySelector('[data-rail-tip]') as HTMLElement | null;
    const menu = () => screen.queryByRole('menu');
    const rows = () => within(menu() as HTMLElement).getAllByRole('menuitem');
    const rowNames = () => rows().map(r => r.textContent?.trim());

    afterEach(() => { vi.restoreAllMocks(); });

    it('item 1: every rail icon is named and carries no native title; hover and keyboard focus show its label beside it, a group\'s with its count; Esc puts it away', () => {
        railMount();
        for (const b of within(nav()).getAllByRole('button')) {
            expect(b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
            expect(b, b.getAttribute('aria-label') ?? '').not.toHaveAttribute('title');
        }
        expect(screen.getByRole('button', { name: /^Jump to/ })).not.toHaveAttribute('title');
        expect(screen.getByRole('button', { name: 'Expand sidebar' })).not.toHaveAttribute('title');

        expect(tooltip()).toBeNull();
        fireEvent.mouseEnter(icon('Operations'));
        expect(tooltip()?.textContent).toBe('Operations');
        fireEvent.mouseLeave(icon('Operations'));
        expect(tooltip()).toBeNull();

        act(() => { icon('People').focus(); });
        expect(tooltip()?.textContent).toBe('People·5');
        fireEvent.keyDown(icon('People'), { key: 'Escape' });
        expect(tooltip()).toBeNull();
        act(() => { icon('Help').focus(); });
        expect(tooltip()?.textContent).toBe('Help');
        act(() => { icon('Help').blur(); });
        expect(tooltip()).toBeNull();
    });

    it('the expanded sidebar keeps no rail tooltip', () => {
        asFullViewer();
        mount();
        fireEvent.mouseEnter(within(nav()).getByRole('button', { name: 'Operations' }));
        expect(tooltip()).toBeNull();
    });

    it('item 2: a destination icon (pinned, a flat row, a foot row) navigates and never touches the collapse', () => {
        auth.perms = new Set(['operations:view', 'intel:view', 'user:toggle_duty', 'user:view:roster', 'hr:view', 'fleet:view', 'wiki:view', 'admin:access']);
        const { setActiveView, setIsSidebarCollapsed } = mount({ isSidebarCollapsed: true });
        for (const [name, view] of [['Operations', 'operations'], ['Fleet', 'fleet'], ['Admin console', 'admin']] as const) {
            fireEvent.click(icon(name));
            expect(setActiveView).toHaveBeenLastCalledWith(view);
        }
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
        expect(menu()).toBeNull();
    });

    it('items 3 and 4: a group icon is a menu button; its menu holds the group\'s rows as the open sidebar draws them, the current one marked', async () => {
        const { publishStoreCount, resetStoreCounts } = await import('../hooks/useStoreCounts');
        resetStoreCounts();
        asFullViewer();
        act(() => { publishStoreCount('7', 'quartermaster', { n: 2, urgent: true, word: 'overdue', tone: 'risk' }); });
        // The open sidebar's rows of Assets, for the same viewer.
        const open = mount({ activeView: 'finances' });
        const drawn = within(groupOf('assets') as HTMLElement).getAllByRole('button').map(b => b.textContent?.trim());
        open.unmount();

        const { setIsSidebarCollapsed } = mount({ isSidebarCollapsed: true, activeView: 'finances' });
        const assets = icon('Assets');
        expect(assets).toHaveAttribute('aria-haspopup', 'menu');
        expect(menu()).toBeNull();
        fireEvent.click(assets);
        expect(assets).toHaveAttribute('aria-expanded', 'true');
        expect(menu()).toHaveAccessibleName('Assets');
        expect(assets.getAttribute('aria-controls')).toBe(menu()?.id);
        expect(rowNames()).toEqual(drawn);
        expect(within(menu() as HTMLElement).getByRole('menuitem', { name: 'Logistics 2 overdue' })).toBeInTheDocument();
        expect(within(menu() as HTMLElement).getByRole('menuitem', { current: 'page' })).toHaveTextContent('Finances');
        expect(within(menu() as HTMLElement).getByText('Assets')).toBeInTheDocument();
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
        resetStoreCounts();
    });

    it('item 5: picking a row navigates, shuts the menu and leaves the rail a rail; the new page\'s heading then takes focus', async () => {
        const { setActiveView, setIsSidebarCollapsed } = railMount();
        const page = document.createElement('main');
        page.id = 'main';
        page.innerHTML = '<h1>Org chart</h1>';
        document.body.appendChild(page);
        try {
            fireEvent.click(icon('People'));
            fireEvent.click(within(menu() as HTMLElement).getByRole('menuitem', { name: 'Org chart' }));
            expect(setActiveView).toHaveBeenCalledWith('org-chart');
            expect(menu()).toBeNull();
            expect(icon('People')).toHaveAttribute('aria-expanded', 'false');
            expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
            // DashboardApp's hand-off after the view change: the menu's close must not take focus back afterwards.
            const { handFocusToNewPage } = await import('../components/layout/handFocusToMain');
            const stop = handFocusToNewPage();
            await act(async () => { await new Promise(r => setTimeout(r, 5)); });
            expect(document.activeElement).toBe(page.querySelector('h1'));
            stop();
        } finally {
            page.remove();
        }
    });

    it('item 7: ArrowRight opens on the current row (else the first); the arrows travel and wrap, Home and End jump; ArrowLeft and Esc go back to the icon', () => {
        railMount({ activeView: 'academy' });
        const people = icon('People');
        act(() => { people.focus(); });
        fireEvent.keyDown(people, { key: 'ArrowRight' });
        expect(menu()).not.toBeNull();
        expect(document.activeElement).toHaveTextContent('Academy');
        const names = rowNames();
        const key = (k: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key: k });
        key('ArrowDown');
        expect(document.activeElement).toHaveTextContent(names[names.indexOf('Academy') + 1] as string);
        key('End');
        expect(document.activeElement).toHaveTextContent(names[names.length - 1] as string);
        key('ArrowDown');
        expect(document.activeElement).toHaveTextContent(names[0] as string);
        key('ArrowUp');
        expect(document.activeElement).toHaveTextContent(names[names.length - 1] as string);
        key('Home');
        expect(document.activeElement).toHaveTextContent(names[0] as string);
        key('ArrowLeft');
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(people);

        // Not on a row of this group: the first row takes focus. Esc goes back to the icon.
        const org = icon('Org');
        act(() => { org.focus(); });
        fireEvent.keyDown(org, { key: 'ArrowRight' });
        expect(document.activeElement).toHaveTextContent('Wiki');
        key('Escape');
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(org);
    });

    it('item 6: it shuts on a click outside, Tab, a second click on its icon, another group, a route change and a resize to drawer width', () => {
        const listeners = new Set<() => void>();
        let narrow = false;
        const realMatchMedia = window.matchMedia;
        window.matchMedia = ((query: string) => ({
            get matches() { return query === '(width < 64rem)' ? narrow : false; },
            media: query, onchange: null,
            addEventListener: (_: string, fn: () => void) => { listeners.add(fn); },
            removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn); },
            addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        try {
            const { rerender } = railMount();
            const props = (activeView: string) => (
                <Sidebar activeView={activeView} setActiveView={vi.fn()} isSidebarCollapsed setIsSidebarCollapsed={vi.fn()} isMobileOpen={false} setIsMobileOpen={vi.fn()} />
            );
            fireEvent.click(icon('People'));
            fireEvent.mouseDown(document.body);
            expect(menu()).toBeNull();

            fireEvent.click(icon('People'));
            fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Tab' });
            expect(menu()).toBeNull();

            fireEvent.click(icon('People'));
            fireEvent.click(icon('People'));
            expect(menu()).toBeNull();

            // Another group is a switch: a real pointer enters the icon (the hover moves the menu) before it presses it,
            // and that press keeps the menu there.
            fireEvent.click(icon('People'));
            fireEvent.mouseEnter(icon('Org'));
            fireEvent.mouseDown(icon('Org'));
            fireEvent.click(icon('Org'));
            expect(screen.getAllByRole('menu')).toHaveLength(1);
            expect(menu()).toHaveAccessibleName('Org');
            expect(icon('People')).toHaveAttribute('aria-expanded', 'false');
            // Only that one press: the next press on the same icon shuts it.
            fireEvent.click(icon('Org'));
            expect(menu()).toBeNull();
            // Leaving the icon ends the switch too: back on it, a press shuts the menu.
            fireEvent.click(icon('People'));
            fireEvent.mouseEnter(icon('Org'));
            fireEvent.mouseLeave(icon('Org'));
            fireEvent.mouseEnter(icon('Org'));
            fireEvent.click(icon('Org'));
            expect(menu()).toBeNull();
            // Without a pointer (a press with no hover), another group's icon still switches.
            fireEvent.click(icon('People'));
            fireEvent.click(icon('Org'));
            expect(menu()).toHaveAccessibleName('Org');

            rerender(props('fleet'));
            expect(menu()).toBeNull();

            fireEvent.click(icon('People'));
            expect(menu()).not.toBeNull();
            act(() => { narrow = true; listeners.forEach(fn => fn()); });
            expect(menu()).toBeNull();
            // Item 12: at drawer width there is no menu at all.
            fireEvent.click(icon('People'));
            expect(menu()).toBeNull();
        } finally {
            window.matchMedia = realMatchMedia;
        }
    });

    it('item 8: hover only names an icon from cold; while one menu is open, hovering another group moves the menu there', () => {
        railMount();
        fireEvent.mouseEnter(icon('People'));
        expect(menu()).toBeNull();
        expect(tooltip()?.textContent).toBe('People·5');
        fireEvent.mouseLeave(icon('People'));
        fireEvent.click(icon('People'));
        expect(tooltip()).toBeNull();
        fireEvent.mouseEnter(icon('Assets'));
        expect(menu()).toHaveAccessibleName('Assets');
        expect(screen.getAllByRole('menu')).toHaveLength(1);
        expect(tooltip()).toBeNull();
    });

    it('item 9: a group icon draws the active row while the current view is in that group', () => {
        railMount({ activeView: 'logistics' });
        expect(icon('Assets').className.split(/\s+/)).toEqual(expect.arrayContaining(['bg-accent-soft', 'border-accent']));
        expect(icon('People').className.split(/\s+/)).not.toContain('bg-accent-soft');
    });

    it('item 10: only the expand toggle changes the collapse, and the choice is remembered per member', () => {
        asFullViewer();
        const open = mount();
        fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
        expect(open.setIsSidebarCollapsed).toHaveBeenCalledWith(true);
        expect(window.localStorage.getItem(RAIL_KEY)).toBe('1');
        open.unmount();

        // Arrival: the member's stored choice is put back once; another member on this browser does not inherit it.
        const back = mount();
        expect(back.setIsSidebarCollapsed).toHaveBeenCalledTimes(1);
        expect(back.setIsSidebarCollapsed).toHaveBeenCalledWith(true);
        back.unmount();
        const seven = auth.user;
        auth.user = seven && { ...seven, id: 8 };
        try {
            const other = mount();
            expect(other.setIsSidebarCollapsed).not.toHaveBeenCalled();
            other.unmount();
        } finally {
            auth.user = seven;
        }

        const rail = mount({ isSidebarCollapsed: true });
        fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
        expect(rail.setIsSidebarCollapsed).toHaveBeenCalledWith(false);
        expect(window.localStorage.getItem(RAIL_KEY)).toBe('0');
    });

    it('item 10: storage that throws leaves the sidebar as the shell starts it, and the toggle still works', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        asFullViewer();
        const { setIsSidebarCollapsed } = mount();
        expect(setIsSidebarCollapsed).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
        expect(setIsSidebarCollapsed).toHaveBeenCalledWith(true);
    });

    it('item 12: the drawer draws the whole tree, never a menu button', () => {
        asFullViewer();
        mount({ isSidebarCollapsed: true, isMobileOpen: true });
        expect(nav().querySelector('[aria-haspopup="menu"]')).toBeNull();
        expect(summaries()).toHaveLength(3);
    });
});

describe('the profile is said once (in the header) and the build row', () => {
    it('draws no member row: no avatar, name or rank anywhere in the sidebar', () => {
        mount();
        expect(screen.queryByTestId('sidebar-member-row')).toBeNull();
        const aside = screen.getByRole('complementary', { name: 'Sidebar' });
        expect(aside.querySelector('img[src="https://cdn.example/avatar.png"]')).toBeNull();
        expect(aside).not.toHaveTextContent('Cdr. Vale');
        expect(aside).not.toHaveTextContent('Commander');
    });

    it('with no drift the build row is the plain version label (opens the changelog) and no reload prompt exists', () => {
        const { setActiveView } = mount();
        const version = screen.getByText(APP_VERSION_LABEL);
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('button', { name: /reload/i })).toBeNull();
        fireEvent.click(version.closest('button') as HTMLElement);
        expect(setActiveView).toHaveBeenCalledWith('changelog');
    });

    it('a server build equal to the client\'s is not drift; an empty or missing one is not drift', () => {
        for (const v of [APP_VERSION, '', undefined, null]) {
            config.serverBuildVersion = v;
            const { unmount } = mount();
            expect(screen.queryByRole('status')).toBeNull();
            expect(screen.getByText(APP_VERSION_LABEL)).toBeInTheDocument();
            unmount();
        }
    });

    it('a drifted server build turns the row into the reload prompt — a status line that stays, and NOT the plain label', () => {
        config.serverBuildVersion = `${APP_VERSION}+later`;
        mount();
        expect(screen.getByRole('status')).toHaveTextContent('A newer build is running on the server');
        const reload = screen.getByRole('button', { name: 'New build · reload' });
        expect(reload).toBeInTheDocument();
        expect(reload).not.toBeDisabled();
        expect(screen.queryByText(APP_VERSION_LABEL)).toBeNull();
    });

    it('the reload prompt reloads the page, not the app state', () => {
        config.serverBuildVersion = '99.0.0';
        const reload = vi.fn();
        const original = window.location;
        Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload, hostname: 'localhost', protocol: 'http:', port: '' } });
        try {
            mount();
            fireEvent.click(screen.getByRole('button', { name: 'New build · reload' }));
            expect(reload).toHaveBeenCalledTimes(1);
        } finally {
            Object.defineProperty(window, 'location', { configurable: true, value: original });
        }
    });

    it('sends nobody to the hosted service: no news and no roadmap link', () => {
        mount();
        expect(screen.queryByRole('link', { name: /news|roadmap/i })).toBeNull();
        expect([...document.querySelectorAll('a[href]')].filter((a) => /myrsi\.org/.test(a.getAttribute('href') ?? ''))).toEqual([]);
    });

    it('the PWA install button is kept, rendered only when the browser offers it', () => {
        const { unmount } = mount();
        expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
        unmount();
        pwa.canInstall = true;
        try {
            mount();
            fireEvent.click(screen.getByRole('button', { name: 'Install app' }));
            expect(pwa.promptInstall).toHaveBeenCalledTimes(1);
        } finally {
            pwa.canInstall = false;
        }
    });

    it('on iOS Safari Install app opens the Share steps instead of a prompt', () => {
        pwa.canInstall = true;
        pwa.iosSteps = true;
        pwa.promptInstall.mockClear();
        try {
            mount();
            expect(screen.queryByTestId('ios-install-steps')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Install app' }));
            const steps = screen.getByTestId('ios-install-steps');
            expect(steps.textContent).toMatch(/Tap Share/);
            expect(steps.textContent).toMatch(/Add to Home Screen, then Add/);
            expect(pwa.promptInstall).not.toHaveBeenCalled();
            // Drawn beside the drawer, never inside it: a shut drawer is inert, and so would be a dialog in it.
            expect(steps.closest('aside')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            expect(screen.queryByTestId('ios-install-steps')).toBeNull();
        } finally {
            pwa.canInstall = false;
            pwa.iosSteps = false;
        }
    });

    it("Esc in the iOS steps opened from the phone drawer is the dialog's: the drawer stays open and the key is left to the dialog", () => {
        pwa.canInstall = true;
        pwa.iosSteps = true;
        const realMatchMedia = window.matchMedia;
        window.matchMedia = ((query: string) => ({
            matches: query === '(width < 64rem)', media: query, onchange: null,
            addEventListener: () => undefined, removeEventListener: () => undefined,
            addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        try {
            const { setIsMobileOpen } = mount({ isMobileOpen: true });
            fireEvent.click(screen.getByRole('button', { name: 'Install app' }));
            // fireEvent answers false when a listener cancelled the keydown (a cancelled Esc is no close request).
            const leftToDialog = fireEvent.keyDown(screen.getByRole('button', { name: 'Done' }), { key: 'Escape' });
            expect(leftToDialog).toBe(true);
            expect(setIsMobileOpen).not.toHaveBeenCalledWith(false);
            expect(screen.getByTestId('ios-install-steps')).toBeInTheDocument();
            // With the steps gone, Esc in the drawer still shuts it.
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Install app' }), { key: 'Escape' })).toBe(false);
            expect(setIsMobileOpen).toHaveBeenCalledWith(false);
        } finally {
            window.matchMedia = realMatchMedia;
            pwa.canInstall = false;
            pwa.iosSteps = false;
        }
    });
});

// Signature touch 02: the org in the chrome, from what ConfigContext already holds.
describe('the org in the sidebar\'s brand row', () => {
    const brand = () => screen.getByTestId('sidebar-brand');

    it('the name as the org wrote it, never set in capitals, and its motto under it; no Terminal', () => {
        config.name = 'Meridian Rescue';
        config.motto = 'First in, last out.';
        mount();
        const name = screen.getByTestId('sidebar-org-name');
        expect(name).toHaveTextContent(/^Meridian Rescue$/);
        expect(name.className).not.toMatch(/\buppercase\b/);
        expect(screen.getByTestId('sidebar-org-motto')).toHaveTextContent(/^First in, last out\.$/);
        expect(brand()).not.toHaveTextContent('Terminal');
        expect(brand()).toHaveAttribute('data-capture-chrome');
    });

    it('no motto: the name alone; no banner: plain chrome at the bar\'s height', () => {
        mount();
        expect(screen.queryByTestId('sidebar-org-motto')).toBeNull();
        expect(brand()).toHaveAttribute('data-org-plate', 'plain');
        expect(brand()).toHaveClass('h-shell-bar');
        expect(screen.queryByTestId('sidebar-banner')).toBeNull();
    });

    it('a banner set: the plate carries it behind the mark, the name and the motto, and the collapse control stays', () => {
        config.banner = 'https://cdn.example/banner.jpg';
        config.motto = 'First in, last out.';
        mount();
        expect(brand()).toHaveAttribute('data-org-plate', 'banner');
        expect(screen.getByTestId('sidebar-banner')).toHaveAttribute('src', 'https://cdn.example/banner.jpg');
        expect(within(brand()).getByTestId('sidebar-org-name')).toHaveTextContent('Test Org');
        expect(within(brand()).getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
    });

    it('the rail keeps the mark alone, banner or not; the phone drawer is the full plate', () => {
        config.banner = 'https://cdn.example/banner.jpg';
        const a = mount({ isSidebarCollapsed: true });
        expect(brand()).toHaveAttribute('data-org-plate', 'plain');
        expect(screen.queryByTestId('sidebar-banner')).toBeNull();
        expect(screen.queryByTestId('sidebar-org-name')).toBeNull();
        a.unmount();
        mount({ isSidebarCollapsed: true, isMobileOpen: true });
        expect(brand()).toHaveAttribute('data-org-plate', 'banner');
        expect(screen.getByTestId('sidebar-org-name')).toHaveTextContent('Test Org');
    });

    it('no icon: the org\'s initials stand as its mark', () => {
        config.iconUrl = '';
        config.name = 'Meridian Rescue';
        mount();
        expect(within(brand()).getByTestId('org-mark')).toHaveTextContent(/^MR$/);
    });
});

describe('what moved out of the sidebar', () => {
    it('renders no duty toggle and no EAM control, even for a viewer who holds both', () => {
        asFullViewer();
        mount();
        expect(screen.queryByRole('button', { name: /on duty|off duty/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /eam/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(/on duty|off duty|status control|issue eam/i);
    });

    it('renders no profile row — My record is reached from the avatar menu', () => {
        asFullViewer();
        mount();
        expect(navButtons()).not.toContain('My Account');
        expect(within(nav()).queryByRole('button', { name: /profile|my account|my record/i })).toBeNull();
    });
});

describe('the client app', () => {
    const asClient = () => {
        asFullViewer();
        auth.role = 'Client';
        // A Client's real permission set (lib/clientRolePermissions.ts); the member perms a
        // demoted row might still carry must change nothing, so both shapes are driven below.
        auth.perms = new Set(['request:create', 'request:cancel', 'request:rate', 'marketplace:view', 'marketplace:contract', 'blueprint:view', 'blueprint:request']);
    };

    it('flat rows — Home · My requests · Marketplace · Blueprints · My account — and nothing else: no group, no summary, no Academy', () => {
        asClient();
        mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints', 'My account']);
        expect(summaries()).toHaveLength(0);
        expect(nav().querySelector('details')).toBeNull();
        for (const word of ['Dashboard', 'Service requests', 'Academy', 'Help', 'Admin console', 'Personnel']) {
            expect(navButtons()).not.toContain(word);
        }
    });

    it('a Client who somehow carries every member permission still gets the client rows — the tier picks the product, not the perms', () => {
        asFullViewer();
        auth.role = 'Client';
        mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints', 'My account']);
        expect(summaries()).toHaveLength(0);
    });

    it('Marketplace keeps its own gate: gone without the permission, gone when the org hides the module from clients, gone when the module is off — the others stay', () => {
        asClient();
        auth.perms.delete('marketplace:view');
        const a = mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Blueprints', 'My account']);
        a.unmount();

        asClient();
        data.features = { ...ALL_FEATURES, marketplace: { enabled: true, client_visible: false } };
        const b = mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Blueprints', 'My account']);
        b.unmount();

        asClient();
        data.features = { ...ALL_FEATURES, marketplace: { enabled: false } };
        mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Blueprints', 'My account']);
        expect(document.body.textContent?.toLowerCase()).not.toMatch(/locked|upgrade|unavailable|no access|plan|seat|billing/);
    });

    it('has no "Jump to…" — there is no ⌘K in the client app — and asks for no palette', () => {
        asClient();
        const heard = vi.fn();
        window.addEventListener('app:jump-to', heard);
        try {
            mount();
            expect(screen.queryByRole('button', { name: /^Jump to/ })).toBeNull();
            expect(document.body.textContent).not.toMatch(/jump to|⌘K|Ctrl\+K/i);
            expect(heard).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('app:jump-to', heard);
        }
    });

    it('the brand row is unchanged and nothing names the member or a rank a demoted member\'s row still carries', () => {
        asClient();
        // The fixture user carries rank "Commander" (a demotion keeps rank_id); a Client must not read it.
        expect(auth.user?.rank.name).toBe('Commander');
        mount();
        expect(screen.getByText('Test Org')).toBeInTheDocument();
        expect(screen.queryByText('Terminal')).toBeNull();
        expect(screen.queryByTestId('sidebar-member-row')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Cdr\. Vale|Commander/);
    });

    it('the active row follows the client manifest: the thread lights My requests, My account lights itself, and nothing writes to the group memory', () => {
        asClient();
        const a = mount({ activeView: 'request-detail' });
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveTextContent('My requests');
        a.unmount();

        const b = mount({ activeView: 'account' });
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveTextContent('My account');
        b.unmount();

        // Marketplace lives in ASSETS for a member; a Client on it has no group to open.
        mount({ activeView: 'marketplace' });
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveTextContent('Marketplace');
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({});
    });

    it('a click navigates to the client view key and closes the drawer', () => {
        asClient();
        const { setActiveView, setIsMobileOpen } = mount({ isMobileOpen: true });
        fireEvent.click(within(nav()).getByRole('button', { name: 'My account' }));
        expect(setActiveView).toHaveBeenCalledWith('account');
        expect(setIsMobileOpen).toHaveBeenCalledWith(false);
        fireEvent.click(within(nav()).getByRole('button', { name: 'Home' }));
        expect(setActiveView).toHaveBeenCalledWith('dashboard');
    });

    it('the collapsed rail is the client icons, no group icon, no Jump to', () => {
        asClient();
        mount({ isSidebarCollapsed: true, activeView: 'dashboard' });
        expect(within(nav()).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints', 'My account']);
        expect(nav().querySelector('[aria-haspopup="menu"]')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Jump to/ })).toBeNull();
        expect(within(nav()).getByRole('button', { current: 'page' })).toHaveAttribute('aria-label', 'Home');
    });

    it('carries no org internal: no duty word, no rank, no roster, no module group, no plan word', () => {
        asClient();
        mount();
        expect(document.body.textContent).not.toMatch(/on duty|off duty|roster|rank|operate|people|assets|govern|knowledge|plan|seat|billing|upgrade/i);
    });

    // Canvas 4a: "My requests 6" beside "ALL 6 →" — the count of the client's requests, from
    // their own slice (not the open count: the server allows one open request at a time, so
    // that would read 1 or nothing). Another client's row is never counted, nor a member's.
    it('the My requests row carries the count of the client\'s requests, and nothing at zero', () => {
        asClient();
        const me = auth.user!.id;
        data.requests = [
            { id: 'SR-1', clientId: me, status: 'Submitted' },
            { id: 'SR-2', clientId: me, status: 'In-Progress' },
            { id: 'SR-3', clientId: me, status: 'Success' },
            { id: 'SR-4', clientId: me + 1, status: 'Accepted' },
        ];
        mount();
        expect(screen.getByTestId('nav-count-requests')).toHaveTextContent('3');
        expect(within(nav()).getByRole('button', { name: /My requests/ })).toHaveTextContent('My requests3');
        cleanup();
        data.requests = [{ id: 'SR-4', clientId: me + 1, status: 'Accepted' }];
        mount();
        expect(screen.queryByTestId('nav-count-requests')).toBeNull();
    });

    // The product switch reads the SERVER's fact (lib/clientTier.ts): with orgMeta.clientRoleId
    // in the bundle, the row's role id decides — a member on a permission-light custom role,
    // whose derived tier fell back to 'Client', keeps the member shell and every view their
    // perms open; a real Client is one whatever their derived tier says.
    it('with the client role id in the bundle, a derived-tier "Client" on another role id is a MEMBER', () => {
        asFullViewer();
        auth.role = 'Client';
        auth.user = { ...auth.user!, roleId: 9 } as typeof auth.user;
        data.clientRoleId = 3;
        mount();
        expect(navButtons()).not.toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints', 'My account']);
        expect(navButtons()).toContain('Dashboard');
        expect(summaries().length).toBeGreaterThan(0);
    });

    it('with the client role id in the bundle, the Client role id is a Client whatever the derived tier says', () => {
        asFullViewer();
        auth.role = 'Dispatcher';
        auth.user = { ...auth.user!, roleId: 3 } as typeof auth.user;
        data.clientRoleId = 3;
        mount();
        expect(navButtons()).toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints', 'My account']);
        expect(summaries()).toHaveLength(0);
    });

    it('a member\'s Service requests row never carries the count', () => {
        asFullViewer();
        data.requests = [{ id: 'SR-1', clientId: auth.user!.id, status: 'Submitted' }];
        mount();
        expect(screen.queryByTestId('nav-count-requests')).toBeNull();
    });
});

describe('the sidebar renders nothing without a member', () => {
    it('returns null when there is no current user', () => {
        const user = auth.user;
        auth.user = null;
        try {
            const { container } = mount();
            expect(container).toBeEmptyDOMElement();
        } finally {
            auth.user = user;
        }
    });
});

// The Logistics row carries what waits on the viewer across the stores (the old hub's "N on you"), from the counts
// the Logistics pages read (hooks/useStoreCounts.ts), never a read of its own.
describe('the Logistics row\'s count', () => {
    const logistics = () => within(nav()).getByRole('button', { name: /^Logistics/ });
    beforeEach(async () => {
        const { resetStoreCounts } = await import('../hooks/useStoreCounts');
        resetStoreCounts();
    });

    it('nothing before a Logistics page has read a count, then the sum of the stores that count for the viewer', async () => {
        const { publishStoreCount } = await import('../hooks/useStoreCounts');
        asFullViewer();
        mount({ activeView: 'logistics' });
        expect(screen.queryByTestId('nav-count-logistics')).toBeNull();
        // A member (no manager's permissions): only Quartermaster counts for them (their overdue kit).
        act(() => { publishStoreCount('7', 'quartermaster', { n: 2, urgent: true, word: 'overdue', tone: 'risk' }); });
        // Their own overdue kit reads as overdue, red, never as work waiting; the row says each store's part on hover.
        expect(logistics()).toHaveAccessibleName('Logistics 2 overdue');
        expect(screen.getByTestId('nav-count-logistics')).toHaveClass('text-risk');
        expect(logistics()).toHaveAttribute('title', 'Quartermaster 2 overdue');
        // A store that does not count for them adds nothing.
        act(() => { publishStoreCount('7', 'warehouse', { n: 5, urgent: true }); });
        expect(screen.getByTestId('nav-count-logistics')).toHaveTextContent(/^2 overdue$/);
    });

    it('a report\'s picture draws the count as a shape: the viewer\'s own overdue kit (a Q-Record relation) rides on every screen', async () => {
        const { publishStoreCount } = await import('../hooks/useStoreCounts');
        const { takeSnapshot, prepareFrame } = await import('../lib/capture/frameClone');
        const { buildNameNet } = await import('../lib/capture/frameNets');
        asFullViewer();
        mount({ activeView: 'warehouse' });
        act(() => { publishStoreCount('7', 'quartermaster', { n: 2, urgent: true, word: 'overdue', tone: 'risk' }); });
        expect(screen.getByTestId('nav-count-logistics')).toHaveTextContent(/^2 overdue$/);
        // The sidebar beside a content area, as DashboardApp lays it out: outside it only the chrome mark keeps words.
        const main = document.createElement('main');
        main.setAttribute('data-capture-content', '');
        document.querySelector('aside')!.parentElement!.appendChild(main);
        const text = prepareFrame(takeSnapshot({ view: 'warehouse', names: buildNameNet([], new Set()) }), { reveal: false, brush: [] }).textContent ?? '';
        expect(text).not.toContain('overdue');
        // The labels are the app's own words (CHROME_WORDS_MARK): the nav label, the org's name, the build row.
        expect(text).toContain('Logistics');
        expect(text).toContain('Test Org');
        // The group headers carry no "N places" count any more, so no count of the viewer's reach is drawn.
        expect(document.body.textContent).not.toMatch(/\d+ places?/);
        expect(text).toContain('Assets');
    });

    it('a floor while a store that counts is unread; another viewer\'s counts are never theirs', async () => {
        const { publishStoreCount } = await import('../hooks/useStoreCounts');
        asFullViewer();
        auth.perms = new Set([...ALL_PERMS, 'qm:manage', 'warehouse:manage']);
        act(() => { publishStoreCount('7', 'quartermaster', { n: 3, urgent: true }); });
        mount({ activeView: 'logistics' });
        expect(logistics()).toHaveAccessibleName('Logistics 3+ waiting on you');
        // The "+" is explained on hover: the store not read yet is named.
        expect(logistics().getAttribute('title')).toMatch(/^Quartermaster 3 waiting, Warehouse not counted yet/);
        expect(screen.getByTestId('nav-count-logistics')).toHaveClass('text-warn');
        act(() => { publishStoreCount('7', 'warehouse', { n: 1, urgent: true }); });
        expect(logistics()).toHaveAccessibleName('Logistics 4 waiting on you');
        cleanup();
        act(() => { publishStoreCount('8', 'warehouse', { n: 9, urgent: true }); });
        mount({ activeView: 'logistics' });
        expect(screen.queryByTestId('nav-count-logistics')).toBeNull();
    });

    it('a Client has no Logistics and no count', async () => {
        const { publishStoreCount } = await import('../hooks/useStoreCounts');
        asFullViewer();
        const user = auth.user;
        auth.user = { ...auth.user!, roleId: 3 } as typeof auth.user;
        data.clientRoleId = 3;
        try {
            act(() => { publishStoreCount('7', 'quartermaster', { n: 2, urgent: true }); });
            mount();
            expect(screen.queryByTestId('nav-count-logistics')).toBeNull();
            expect(within(nav()).queryByRole('button', { name: /^Logistics/ })).toBeNull();
        } finally {
            auth.user = user;
        }
    });
});

describe("a row starts its page's code before it is pressed", () => {
    it('a rest of the pointer, the focus or a press: its own view and no other, and it goes nowhere until clicked', async () => {
        const { registerViewCode } = await import('../lib/screenPreload');
        const calls: string[] = [];
        registerViewCode(Object.fromEntries(['dashboard', 'requests', 'fleet', 'wiki'].map((k) => [k, { preload: async () => { calls.push(k); }, isLoaded: () => false }])), {});
        try {
            asFullViewer();
            const { setActiveView } = mount();
            fireEvent.pointerDown(within(nav()).getByRole('button', { name: /^Service requests/ }));
            fireEvent.focus(within(groupOf('assets')!).getByRole('button', { name: /^Fleet/, hidden: true }));
            expect(calls).toEqual(['requests', 'fleet']);
            expect(setActiveView).not.toHaveBeenCalled();
        } finally {
            registerViewCode({}, {});
        }
    });
});

import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import {
    CANVAS_NOW, CANVAS_ORG, CANVAS_SETUP, COMMS_OFFICER_PERMISSIONS, OWNER_PERMISSIONS, canvasAdminData, canvasAnalytics, canvasHome, canvasModules,
    canvasPurgePreview, pageMeta, scopedHome,
} from './fixtures/consoleCanvasOrg';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { AdminAnalytics } from '../types';

// =============================================================================
// The full-screen admin console, driven through the REAL AdminPanelView, its frame, rail and pages, with the
// real NavigationProvider (so a page change is the real `openConsole`) and the console's reads answered from
// the canvas org (tests/fixtures/consoleCanvasOrg.ts). Pinned here.
//   - the console is entered by ANY page permission and refused otherwise, never to a Client.
//   - the rail lists only the areas the viewer can open, and a page the viewer cannot open is refused at
//     its address (the console goes Home).
//   - Home: a block that could not be read says "Couldn't read this." + Try again, never a zero; Issue EAM only
//     for a sender; Health check only for admin:config:roles; the set-up list's "Keep it" writes answer_setup;
//   - Modules: a switch states its consequence in people BEFORE anything changes;
//   - Data & maintenance: the count is the server's and the purge arms only on the exact phrase;
//   - the narrow layout: the top bar's menu button opens the rail as a sheet with 44px rows, focus kept inside.
//   - the rail lists AREAS only; inside an area its pages are the area header's tabs.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    features: {} as Record<string, unknown>,
    govOn: false,
    reads: new Map<string, () => unknown>(),
    readLog: [] as string[],
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshMainState: vi.fn(async () => undefined),
    land: vi.fn(),
    saveSetting: async (_order: string, send: () => Promise<unknown>, accepted: (answer: unknown) => unknown) => { h.land(accepted(await send())); },
    updateOrgFeatures: vi.fn(async (_p: Record<string, unknown>) => undefined),
    updateBrandingConfig: vi.fn(async (_c: Record<string, unknown>) => undefined),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    openIssueEamModal: vi.fn(),
    dutyMode: 'availability' as 'availability' | 'off',
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.readLog.push(q);
            const base = q.split('&')[0];
            const answer = h.reads.get(q) ?? h.reads.get(base);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
    },
}));
vi.mock('../components/open/Upkeep', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: h.client ? 'Cal Client' : 'Jim Halloran', roleId: h.client ? 1 : 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: h.features, memberCount: CANVAS_ORG.members, memberLimit: CANVAS_ORG.limit, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: h.govOn },
        rpcAction: h.rpc,
        refreshMainState: h.refreshMainState,
        refreshWiki: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.govOn } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        roles: [{ id: 4, name: 'Admin' }, { id: 1, name: 'Client' }],
        allUsers: [], members: Array.from({ length: 4 }, (_, i) => ({ id: i + 1 })), onDutyCount: 3, dutyMode: h.dutyMode,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: CANVAS_ORG.name, iconUrl: '', dutyTimeoutMinutes: 30 },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {},
        starCommsConfig: { configured: false },
        updateOrgFeatures: h.updateOrgFeatures,
        saveSetting: h.saveSetting,
        updateBrandingConfig: h.updateBrandingConfig,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openIssueEamModal: h.openIssueEamModal,
        openAdjustReputationModal: vi.fn(), openReputationHistoryModal: vi.fn(),
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
const ConsolePageFrame = (await import('../components/views/admin/console/shell/ConsolePage')).default;

/** The console as DashboardApp mounts it, opened on a page; a probe shows where it is. */
function Console({ page = 'home', item = null }: { page?: ConsolePageId; item?: string | null }) {
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item }: { page: ConsolePageId; item: string | null }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem, activeView, wikiTab } = useNavigation();
    return (
        <>
            <span data-testid="where">{`${activeView}:${consolePage}:${consoleItem ?? ''}`}</span>
            <span data-testid="wiki-tab">{wikiTab}</span>
        </>
    );
}
const where = () => screen.getByTestId('where').textContent;
const rail = () => screen.getByRole('navigation', { name: 'Admin console' });
const railButtons = () => within(rail()).getAllByRole('button').map((b) => b.textContent?.trim() ?? '');

const setReads = (over: Record<string, () => unknown> = {}) => {
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('modules', 'admin:config:features'),
        console_modules: () => canvasModules(),
        admin_data: () => canvasAdminData(),
        ...over,
    }));
};

beforeEach(() => {
    // The canvas's clock (its ages and dates are measured from it); only Date is faked, the timers stay real.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    h.perms = new Set(OWNER_PERMISSIONS);
    h.client = false;
    h.features = {};
    h.govOn = false;
    h.dutyMode = 'availability';
    h.readLog = [];
    setReads();
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.refreshMainState.mockClear();
    h.land.mockClear();
    h.updateOrgFeatures.mockClear();
    h.updateBrandingConfig.mockClear();
    h.addToast.mockClear();
    h.confirm.mockClear();
    h.openIssueEamModal.mockClear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the gate — any console page enters; nothing else does', () => {
    it('a viewer with no console page permission is refused', () => {
        h.perms = new Set(['request:dispatch', 'operations:view']);
        render(<Console />);
        expect(screen.getByTestId('admin-console-refused')).toHaveTextContent("The admin console isn't open to you.");
        expect(screen.queryByRole('navigation', { name: 'Admin console' })).toBeNull();
    });

    it('a Client is refused by the Client ROLE ID, whatever they hold', () => {
        h.client = true;
        h.perms = new Set(['admin:access', 'admin:config:features']);
        render(<Console />);
        expect(screen.getByTestId('admin-console-refused')).toBeInTheDocument();
    });

    it('the comms officer enters on admin:config:discord and sees Home and Connections; notices are OPERATE › Broadcasts\'', async () => {
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        setReads({ console_home: () => scopedHome() });
        render(<Console />);
        expect(railButtons()).toEqual(['Home', 'Connections']);
        expect(await screen.findByRole('heading', { level: 1, name: 'One thing is yours, Jim' })).toBeInTheDocument();
        for (const absent of ['People', 'Structure', 'Modules', 'Broadcast', 'Branding', 'Server', 'Analytics']) {
            expect(within(rail()).queryByRole('button', { name: absent })).toBeNull();
        }
    });

    it('a notices holder with no other console page is refused: Broadcasts is where their notices are written', () => {
        h.perms = new Set(['admin:config:notices']);
        render(<Console />);
        expect(screen.getByTestId('admin-console-refused')).toBeInTheDocument();
    });

    it("the owner's rail is Home, the six areas in their order, then Analytics: areas only, People carrying its appeals", async () => {
        render(<Console />);
        await waitFor(() => expect(railButtons()).toEqual(['Home', 'People2', 'Structure', 'Modules', 'Connections', 'Branding', 'Server', 'Analytics']));
        // No page rows nested under an area, wherever the viewer is.
        cleanup();
        render(<Console page="public.preview" />);
        await waitFor(() => expect(where()).toBe('admin:public.preview:'));
        expect(railButtons()).toEqual(['Home', 'People2', 'Structure', 'Modules', 'Connections', 'Branding', 'Server', 'Analytics']);
        expect(within(rail()).getByRole('button', { name: 'Branding' })).toHaveAttribute('aria-current', 'location');
        expect(within(rail()).queryByRole('button', { name: 'Link preview' })).toBeNull();
    });

    it('a page the viewer cannot open is refused at its address: the console goes Home', async () => {
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        setReads({ console_home: () => scopedHome() });
        render(<Console page="people.sets" />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        expect(screen.queryByRole('region', { name: 'Permission sets' })).toBeNull();
    });

    it('a module page is absent while its module is off: Government with the switch off', () => {
        h.perms = new Set(['gov:admin', 'admin:config:discord']);
        h.govOn = false;
        render(<Console />);
        // Modules stays, Government's switch on it (where Government comes back on); Structure goes.
        expect(railButtons()).toEqual(['Home', 'Modules', 'Connections']);
        cleanup();
        h.govOn = true;
        render(<Console />);
        expect(railButtons()).toEqual(['Home', 'Structure', 'Modules', 'Connections']);
    });

    it("an area's pages are its header's tabs, only the ones the viewer opens: People for a roster reader who bans", async () => {
        h.perms = new Set(['admin:view:roster', 'admin:user:ban']);
        render(<Console page="people.bans" />);
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
        const tabs = await screen.findByRole('navigation', { name: 'People' }, { timeout: 20_000 });
        expect(screen.getByRole('heading', { level: 1, name: 'People' })).toBeInTheDocument();
        expect(within(tabs).getByRole('link', { name: /^Bans & appeals/ })).toHaveAttribute('aria-current', 'page');
        expect(within(tabs).getByRole('link', { name: 'Members' })).not.toHaveAttribute('aria-current');
        expect(within(tabs).queryByRole('link', { name: /Clients/ })).toBeNull();
        expect(within(tabs).queryByRole('link', { name: /Permission sets/ })).toBeNull();
        // The rail has the area, not its pages.
        expect(within(rail()).getByRole('button', { name: /^People/ })).toHaveAttribute('aria-current', 'location');
        expect(within(rail()).queryByRole('button', { name: 'Members' })).toBeNull();
        fireEvent.click(within(tabs).getByRole('link', { name: 'Members' }));
        await waitFor(() => expect(where()).toBe('admin:people.members:'));
    });

    it("an area the viewer opens one page of draws no tab row: the page is named beside the area (one page, one name)", async () => {
        h.perms = new Set(['admin:data:purge']);
        render(<Console page="platform.data" />);
        await waitFor(() => expect(where()).toBe('admin:platform.data:'));
        expect(await screen.findByRole('heading', { level: 1, name: 'Server' }, { timeout: 20_000 })).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Server' })).toBeNull();
        expect(document.querySelector('[data-module-here]')).toHaveTextContent('Data & maintenance');
    });

    it("the comms officer's cards offer only their own pages", async () => {
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        setReads({ console_home: () => scopedHome() });
        render(<Console />);
        const connections = await screen.findByRole('article', { name: 'Connections' });
        expect(within(connections).getAllByRole('button').map((b) => b.textContent)).toEqual(['Connections', 'Discord']);
        expect(screen.queryByRole('article', { name: 'Broadcast' })).toBeNull();
    });

    it('a rail row opens its area on its first page, and that page is the current tab', async () => {
        render(<Console />);
        fireEvent.click(within(rail()).getByRole('button', { name: 'Server' }));
        await waitFor(() => expect(where()).toBe('admin:platform.capacity:'));
        const tabs = await screen.findByRole('navigation', { name: 'Server' }, { timeout: 20_000 });
        expect(within(tabs).getByRole('link', { name: 'Member capacity' })).toHaveAttribute('aria-current', 'page');
        expect(within(tabs).getByRole('link', { name: 'Data & maintenance' })).toBeInTheDocument();
        expect(within(rail()).getByRole('button', { name: 'Server' })).toHaveAttribute('aria-current', 'location');
    });

    it('an area with an overview opens on it when the viewer has two or more of its pages; the overview is the first tab', async () => {
        render(<Console />);
        fireEvent.click(within(rail()).getByRole('button', { name: 'Connections' }));
        await waitFor(() => expect(where()).toBe('admin:connections:'));
        const tabs = await screen.findByRole('navigation', { name: 'Connections' }, { timeout: 20_000 });
        expect(within(tabs).getAllByRole('link').map((l) => l.textContent?.trim())).toEqual(['Overview', 'Discord', 'AI', 'Feeds and keys', 'Links members use', "What's working"]);
        expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    });
});

describe('Home (1b, 1c)', () => {
    it("the owner's subline is the capacity fact and the clients: no tier, no owner", async () => {
        render(<Console />);
        expect(await screen.findByText('412 of 500 members · 38 clients')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Good (morning|afternoon|evening), Jim$/);
        expect(document.body.textContent).not.toMatch(/Standard tier|Owner/);
    });

    it('a card whose block could not be read says so with Try again — never a zero', async () => {
        setReads({
            console_home: () => canvasHome({
                areas: { ...canvasHome().areas, people: { state: 'unavailable' } },
                needsHuman: { items: [{ kind: 'terms_unpublished', clients: 38 }], unavailable: ['ban_appeals'] },
            }),
        });
        render(<Console />);
        const people = await screen.findByRole('article', { name: 'People' });
        await waitFor(() => expect(people).toHaveTextContent("Couldn't read this."));
        expect(within(people).queryByText(/^0$/)).toBeNull();
        expect(within(people).queryByText(/appeals waiting/)).toBeNull();
        const needs = screen.getByRole('region', { name: 'Needs a human' });
        expect(within(needs).getByText("Couldn't read this.")).toBeInTheDocument();
        const before = h.readLog.filter((q) => q === 'console_home').length;
        fireEvent.click(within(people).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.readLog.filter((q) => q === 'console_home').length).toBe(before + 1));
    });

    it('a home that could not be read at all says so, and draws no card figures', async () => {
        setReads({ console_home: () => { throw new Error('down'); } });
        render(<Console />);
        expect(await screen.findByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.queryByTestId('area-cards')).toBeNull();
    });

    it('needs-a-human rows say what waits, oldest first in the header, and open the page that clears them', async () => {
        render(<Console />);
        const needs = await screen.findByRole('region', { name: 'Needs a human' });
        expect(within(needs).getByText('Oldest has been waiting 4 days')).toBeInTheDocument();
        expect(within(needs).getByTestId('needs-human-count')).toHaveTextContent('3');
        fireEvent.click(within(needs).getByRole('button', { name: /2 ban appeals waiting on a decision/ }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
    });

    it('a needs-a-human row whose page the viewer cannot open is said, never offered', async () => {
        h.perms = new Set(OWNER_PERMISSIONS.filter((p) => p !== 'admin:user:ban'));
        render(<Console />);
        const needs = await screen.findByRole('region', { name: 'Needs a human' });
        expect(within(needs).getByText('2 ban appeals waiting on a decision')).toBeInTheDocument();
        expect(within(needs).queryByRole('button', { name: /2 ban appeals waiting on a decision/ })).toBeNull();
        // The rows this viewer can act on stay controls.
        expect(within(needs).getByRole('button', { name: /terms of service/ })).toBeInTheDocument();
    });

    it('Issue EAM is drawn only for a sender, and opens the composer', async () => {
        render(<Console />);
        fireEvent.click(await screen.findByRole('button', { name: 'Issue EAM' }));
        expect(h.openIssueEamModal).toHaveBeenCalledTimes(1);
        cleanup();
        h.perms = new Set(['admin:access', 'admin:config:roles']);
        render(<Console />);
        await screen.findByRole('heading', { level: 1 });
        expect(screen.queryByRole('button', { name: 'Issue EAM' })).toBeNull();
    });

    it('Health check is drawn only for admin:config:roles, and runs the database check', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:db:check'
            ? [{ check: 'Total Service Requests', status: 'OK', count: 1204 }, { check: 'Users Missing Role', status: 'WARNING', count: 2, action: 'Repairable' }]
            : {}));
        render(<Console />);
        fireEvent.click(await screen.findByRole('button', { name: 'Health check' }));
        expect(await screen.findByText('Users Missing Role')).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('admin:db:check', {});
        expect(screen.getByRole('button', { name: 'Repair' })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['admin:access', 'admin:broadcast:eam']);
        render(<Console />);
        await screen.findByRole('heading', { level: 1 });
        expect(screen.queryByRole('button', { name: 'Health check' })).toBeNull();
    });
});

// The Health check never passes a check it could not run.
describe('Health check — "Couldn\'t check", never "Healthy", for a read that failed', () => {
    const lines = (over: Array<Record<string, unknown>> = []) => [
        { check: 'Total Service Requests', status: 'OK', count: 1204 },
        { check: 'Total Intel Reports', status: 'OK', count: 88 },
        { check: 'User Role Integrity', status: 'OK', count: 0 },
        { check: 'Total Operations Logged', status: 'OK', count: 1847 },
        { check: 'HR Case Files', status: 'OK', count: 9 },
    ].map((l) => ({ ...l, ...(over.find((o) => o.check === l.check) ?? {}) }));
    const open = async () => {
        render(<Console />);
        fireEvent.click(await screen.findByRole('button', { name: 'Health check' }));
        return within(document.querySelector('dialog') as HTMLDialogElement);
    };
    const lineOf = (d: ReturnType<typeof within>, check: string) => d.getByText(check).closest('li') as HTMLElement;

    it('every check passed: the summary is Healthy, each line its count', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:db:check' ? lines() : {}));
        const d = await open();
        const summary = await d.findByTestId('health-summary');
        expect(within(summary).getByText('Healthy')).toBeInTheDocument();
        expect(summary).toHaveTextContent('All 5 checks passed.');
        expect(lineOf(d, 'Total Intel Reports')).toHaveTextContent('88');
    });

    it('a check the server could not run says "Couldn\'t check" with no count, and the summary says so with Try again', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:db:check'
            ? lines([{ check: 'Total Intel Reports', status: 'UNKNOWN', count: null }, { check: 'User Role Integrity', status: 'UNKNOWN', count: null }])
            : {}));
        const d = await open();
        const summary = await d.findByTestId('health-summary');
        expect(within(summary).queryByText('Healthy')).toBeNull();
        expect(within(summary).getByText("Couldn't check")).toBeInTheDocument();
        expect(summary).toHaveTextContent('Of 5 checks, 2 couldn’t run.');
        const intel = lineOf(d, 'Total Intel Reports');
        expect(within(intel).getByText("Couldn't check")).toBeInTheDocument();
        expect(intel.textContent).not.toMatch(/\d/);
        // The role check that could not run is never "0 missing" under a pass.
        const role = lineOf(d, 'User Role Integrity');
        expect(within(role).queryByText('Healthy')).toBeNull();
        expect(role.textContent).not.toMatch(/\b0\b/);
        // Try again runs the check again.
        const calls = h.rpc.mock.calls.filter(([a]) => a === 'admin:db:check').length;
        fireEvent.click(within(summary).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.rpc.mock.calls.filter(([a]) => a === 'admin:db:check').length).toBe(calls + 1));
    });

    it('the worst word leads: a line that needs you and one that could not run — never Healthy', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:db:check'
            ? lines([{ check: 'User Role Integrity', status: 'WARNING', count: 2, action: 'Repairable' }, { check: 'HR Case Files', status: 'UNKNOWN', count: null }])
            : {}));
        const d = await open();
        const summary = await d.findByTestId('health-summary');
        expect(within(summary).getByText('Needs you')).toBeInTheDocument();
        expect(summary).toHaveTextContent('Of 5 checks, 1 needs you and 1 couldn’t run.');
        expect(d.getByRole('button', { name: 'Repair' })).toBeInTheDocument();
    });

    it('a status the console does not know is never a pass, and an empty answer is a check that did not run', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:db:check' ? lines([{ check: 'HR Case Files', status: 'MAYBE' }]) : {}));
        const d = await open();
        const summary = await d.findByTestId('health-summary');
        expect(within(summary).queryByText('Healthy')).toBeNull();
        expect(within(lineOf(d, 'HR Case Files')).getByText("Couldn't check")).toBeInTheDocument();
        cleanup();
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:db:check' ? [] : {}));
        const e = await open();
        expect(await e.findByText('The check did not run.')).toBeInTheDocument();
        expect(e.queryByTestId('health-summary')).toBeNull();
    });
});

describe('the set-up list (Broadcasts 1j, home&item=setup)', () => {
    it('counts what is answered, starts at the first open decision, and "Keep it" writes answer_setup, then re-reads', async () => {
        render(<Console page="home" item="setup" />);
        expect(await screen.findByTestId('setup-answered')).toHaveTextContent('2 of 6 answered');
        const start = screen.getByTestId('setup-start-here');
        expect(start).toHaveTextContent('Who may send an emergency message?');
        expect(start).toHaveTextContent("31 people can ring every member's phone, 29 of them outside the Admin set");
        const row = document.querySelector('[data-setup-row="roles.emergency_senders"]') as HTMLElement;
        expect(within(row).getByText('Too wide')).toBeInTheDocument();
        const reads = h.readLog.length;
        fireEvent.click(within(row).getByRole('button', { name: 'Keep it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:answer_setup', { key: 'roles.emergency_senders' }));
        await waitFor(() => expect(h.readLog.length).toBeGreaterThan(reads));
        // An answered row reads Answered and offers no Keep it.
        const answered = document.querySelector('[data-setup-row="discord.alert_routes"]') as HTMLElement;
        expect(within(answered).getByText('Answered')).toBeInTheDocument();
        expect(within(answered).queryByRole('button', { name: 'Keep it' })).toBeNull();
    });

    it('A gov:admin opens Modules but is never drawn the set-up list; Home is drawn and the item leaves', async () => {
        h.perms = new Set(['gov:admin']);
        render(<Console page="home" item="setup" />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        expect(screen.queryByTestId('setup-answered')).toBeNull();
    });

    it('"Keep it" is drawn only where the viewer holds the row\'s own permission too', async () => {
        h.perms = new Set(['admin:config:features']);
        render(<Console page="home" item="setup" />);
        await screen.findByTestId('setup-answered');
        const roles = document.querySelector('[data-setup-row="roles.emergency_senders"]') as HTMLElement;
        expect(within(roles).queryByRole('button', { name: 'Keep it' })).toBeNull();
        const duty = document.querySelector('[data-setup-row="duty.shifts"]') as HTMLElement;
        expect(within(duty).queryByRole('button', { name: 'Keep it' })).toBeNull();
        // Modules is this viewer's page: "Change it" opens it; the row's Keep it is theirs to press.
        const modules = document.querySelector('[data-setup-row="modules.arrived_on"]') as HTMLElement;
        expect(within(modules).queryByRole('button', { name: 'Keep it' })).toBeNull(); // answered already
        fireEvent.click(within(modules).getByRole('button', { name: 'Change it' }));
        await waitFor(() => expect(where()).toBe('admin:modules:'));
    });

    it('"Change it" is drawn only where the viewer can open the page that changes it', async () => {
        h.perms = new Set(['admin:config:features']);
        render(<Console page="home" item="setup" />);
        await screen.findByTestId('setup-answered');
        // Permission sets is not this viewer's page: the emergency senders row says what it is and offers no way there.
        const roles = document.querySelector('[data-setup-row="roles.emergency_senders"]') as HTMLElement;
        expect(within(roles).queryByRole('button', { name: 'Change it' })).toBeNull();
        expect(within(screen.getByTestId('setup-start-here')).queryByRole('button', { name: 'Change it' })).toBeNull();
        // Modules opens for this viewer, but the Duty shifts switch there is admin:config:branding's: "Change it" would
        // land on a page with nothing for them to change.
        const duty = document.querySelector('[data-setup-row="duty.shifts"]') as HTMLElement;
        expect(within(duty).queryByRole('button', { name: 'Change it' })).toBeNull();
        cleanup();
        h.perms = new Set(['admin:config:features', 'admin:config:branding']);
        render(<Console page="home" item="setup" />);
        await screen.findByTestId('setup-answered');
        const dutyAgain = document.querySelector('[data-setup-row="duty.shifts"]') as HTMLElement;
        fireEvent.click(within(dutyAgain).getByRole('button', { name: 'Change it' }));
        // Straight to Duty shifts' own page on Modules.
        await waitFor(() => expect(where()).toBe('admin:modules:duty'));
        expect(await screen.findByRole('radiogroup', { name: 'Duty shifts' })).toBeInTheDocument();
    });
});

describe('Modules (1m) — a live switch with a consequence confirm, no save bar', () => {
    it('a switch states its consequence in people before anything changes', async () => {
        h.features = { warehouse: { enabled: true } };
        render(<Console page="modules" />);
        const sw = await screen.findByRole('switch', { name: 'Warehouse' });
        expect(sw).toHaveAttribute('aria-checked', 'true');
        await waitFor(() => expect(screen.getByRole('region', { name: 'Warehouse' })).toHaveTextContent('61 people would lose Warehouse.'));
        fireEvent.click(sw);
        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        expect(within(dialog).getByText((_t, el) => el?.tagName === 'P' && el.textContent === '61 people lose Warehouse.')).toBeInTheDocument();
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off for 61 people' }));
        // Logistics has no stored switch here (it reads on from Warehouse): the flip stores it as shown. Its own
        // key alone: a feature's flip never stores the Logistics parent.
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ warehouse: { enabled: false } }));
        // No save bar: nothing counts unsaved changes or saves the page; a card saves itself.
        expect(screen.queryByRole('button', { name: /^Save —/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/unsaved change/i);
    });

    it('the six modules read on at features = {} (default-on), in order with the registry\'s words', async () => {
        render(<Console page="modules" />);
        for (const name of ['Operations', 'People Ops', 'Wiki', 'Alliances', 'Fleet', 'Intelligence']) {
            expect(await screen.findByRole('switch', { name })).toHaveAttribute('aria-checked', 'true');
        }
        const order = Array.from(document.querySelectorAll('[data-module]')).map((el) => el.getAttribute('data-module'));
        expect(order.slice(0, 5)).toEqual(['duty', 'operations', 'hr', 'wiki', 'alliances']);
    });

    it('Government flips through gov:update_feature_config and lands what was stored', async () => {
        h.govOn = true;
        render(<Console page="modules" />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Government' }));
        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        fireEvent.click(within(dialog).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_feature_config', { config: { enabled: false } }));
        await waitFor(() => expect(h.land).toHaveBeenCalledWith({ governmentsConfig: { enabled: false } }));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
    });

    it("a module's figures could not be read: every switch still works and its people are said in words, once", async () => {
        setReads({ console_modules: () => { throw new Error('down'); } });
        render(<Console page="modules" />);
        const region = await screen.findByRole('region', { name: 'Operations' });
        await waitFor(() => expect(region).toHaveTextContent('Everyone who can open Operations loses it.'));
        // The page's notice says the read failed; the row does not repeat it.
        expect(region).not.toHaveTextContent('could not be counted');
    });

    it('the debrief window rides the Operations row while Operations is on', async () => {
        render(<Console page="modules" item="operations" />);
        expect(await screen.findByTestId('debrief-window')).toBeInTheDocument();
        cleanup();
        h.features = { operations: { enabled: false } };
        render(<Console page="modules" item="operations" />);
        await screen.findByRole('switch', { name: 'Operations' });
        expect(screen.queryByTestId('debrief-window')).toBeNull();
    });

    it('the door to a module is drawn only for a viewer who can open it (the compact row draws no place without a door)', async () => {
        h.perms = new Set(['admin:config:features', 'operations:view']);
        render(<Console page="modules" item="operations" />);
        const ops = await screen.findByRole('region', { name: 'Operations' });
        fireEvent.click(within(ops).getByRole('button', { name: 'Open Operations' }));
        await waitFor(() => expect(where()).toBe('operations:modules:operations'));
        cleanup();
        render(<Console page="modules" item="wiki" />);
        const wiki = await screen.findByRole('region', { name: 'Wiki' });
        expect(within(wiki).queryByRole('button', { name: /Wiki/ })).toBeNull();
        expect(wiki).not.toHaveTextContent('Where this lands');
    });

    it('Duty shifts is drawn only for admin:config:branding, and only the confirm writes the mode', async () => {
        render(<Console page="modules" item="duty" />);
        // The four modes' radio group; Off is the flip that takes the duty control.
        fireEvent.click(within(await screen.findByRole('radiogroup', { name: 'Duty shifts' })).getByRole('radio', { name: 'Off' }));
        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        // Who it reaches is the server's count of the duty control's holders (console_modules `duty`: the canvas org's 412).
        fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off for 412 people' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledWith(expect.objectContaining({ dutyMode: 'off' })));
        cleanup();
        h.perms = new Set(['admin:config:features']);
        // Its address too: without admin:config:branding the page is not theirs, so the index is drawn.
        render(<Console page="modules" item="duty" />);
        await screen.findByRole('switch', { name: 'Operations' });
        expect(screen.queryByRole('radiogroup', { name: 'Duty shifts' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Duty shifts settings' })).toBeNull();
    });
});

describe('Data & maintenance (1n) — the purge', () => {
    const phrase = () => within(screen.getByTestId('purge-panel')).getByLabelText(/to confirm/);
    const purgeButton = () => screen.getByRole('button', { name: 'Purge 1,847 records' });

    beforeEach(() => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:data_purge_preview' ? canvasPurgePreview() : { target: 'operations', olderThanDays: 365, confirmed: 1847, deleted: 1847 }));
    });

    it("the count is the server's, and the button arms only on the exact phrase", async () => {
        render(<Console page="platform.data" />);
        expect(await screen.findByTestId('purge-count')).toHaveTextContent('1,847');
        expect(h.rpc).toHaveBeenCalledWith('admin:data_purge_preview', { target: 'operations', olderThanDays: 365 });
        expect(screen.getByTestId('purge-preview')).toHaveTextContent('4,102 crew places, RSVPs and attendance marks');
        expect(screen.getByTestId('purge-preview')).toHaveTextContent('Op credits on 389 member records.');
        expect(purgeButton()).toBeDisabled();
        for (const typed of ['PURGE 1847 OP', 'purge 1847 ops', 'PURGE 1848 OPS', 'PURGE 1847 OPS!']) {
            fireEvent.change(phrase(), { target: { value: typed } });
            expect(purgeButton(), typed).toBeDisabled();
        }
        fireEvent.change(phrase(), { target: { value: 'PURGE 1847 OPS' } });
        expect(purgeButton()).toBeEnabled();
        fireEvent.click(purgeButton());
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:data_purge', { target: 'operations', olderThanDays: 365, phrase: 'PURGE 1847 OPS' }));
    });

    it('a stale phrase is refused by the server and the new count is shown', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:data_purge_preview') return canvasPurgePreview();
            const err = Object.assign(new Error('The count changed.'), { code: 'STALE_PREVIEW', body: { count: 1850, phrase: 'PURGE 1850 OPS' } });
            throw err;
        });
        render(<Console page="platform.data" />);
        await screen.findByTestId('purge-count');
        fireEvent.change(phrase(), { target: { value: 'PURGE 1847 OPS' } });
        fireEvent.click(purgeButton());
        expect(await screen.findByText('The count changed to 1,850 since you looked. Type the new phrase.')).toBeInTheDocument();
    });

    it('the deletion floor is drawn only for admin:data:purge; the wiki keeps its count here and its tools on the Wiki', async () => {
        h.perms = new Set(['admin:access']);
        render(<Console page="platform.data" />);
        expect(await screen.findByTestId('full-export')).toHaveTextContent('Last taken 6 days ago.');
        expect(screen.queryByTestId('purge-panel')).toBeNull();
        expect(screen.queryByTestId('hazard-tape')).toBeNull();
        // The console mounts no wiki export or import; the count and the door are wiki:edit_page's.
        expect(screen.queryByTestId('wiki-tools')).toBeNull();
        expect(screen.queryByTestId('wiki-tools-door')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
        cleanup();
        h.perms = new Set(['admin:data:purge', 'wiki:edit_page', 'wiki:add_page']);
        render(<Console page="platform.data" />);
        const door = await screen.findByTestId('wiki-tools-door');
        expect(door).toHaveTextContent('84 pages. Its export and import are on the Wiki\'s Tools page.');
        expect(within(door).queryByRole('button', { name: 'Export' })).toBeNull();
        expect(within(door).queryByRole('button', { name: 'Import' })).toBeNull();
        expect(await screen.findByTestId('purge-panel')).toBeInTheDocument();
        fireEvent.click(within(door).getByRole('button', { name: 'Wiki tools' }));
        await waitFor(() => expect(where()).toMatch(/^wiki:/));
        // Parity row 19: the door lands on the Wiki's Tools section (`tab=tools`), not its Home.
        expect(screen.getByTestId('wiki-tab').textContent).toBe('tools');
    });
});

describe('the narrow layout', () => {
    it('the top bar\'s menu button opens the rail as a sheet of 44px rows, each area with its line; the area picker is gone', async () => {
        render(<Console />);
        await waitFor(() => expect(railButtons()[1]).toBe('People2'));
        expect(screen.queryByTestId('console-area-picker')).toBeNull();
        const menu = screen.getByRole('button', { name: 'Console areas' });
        expect(menu.className).toMatch(/\blg:hidden\b/);
        expect(menu.className).toMatch(/\bsize-11\b/);
        expect(menu).toHaveAttribute('aria-haspopup', 'dialog');
        fireEvent.click(menu);
        expect(menu).toHaveAttribute('aria-expanded', 'true');
        const sheet = screen.getByTestId('console-rail-sheet');
        const rows = within(sheet).getAllByRole('button').filter((b) => b.closest('nav'));
        expect(rows.map((b) => b.querySelector('span > span')?.textContent?.trim())).toEqual(['Home', 'People', 'Structure', 'Modules', 'Connections', 'Branding', 'Server', 'Analytics']);
        for (const row of rows) expect(row.className).toMatch(/\bmin-h-11\b/);
        expect(within(sheet).getByRole('button', { name: /^Modules/ })).toHaveTextContent('What this org runs');
        fireEvent.click(within(sheet).getByRole('button', { name: /^Modules/ }));
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        await waitFor(() => expect(screen.queryByTestId('console-rail-sheet')).toBeNull());
    });

    it('the sheet keeps Tab inside it, opens on where you are, and Esc closes it with the focus back on the menu button', async () => {
        render(<Console page="platform.data" />);
        await waitFor(() => expect(where()).toBe('admin:platform.data:'));
        const menu = screen.getByRole('button', { name: 'Console areas' });
        menu.focus();
        fireEvent.click(menu);
        const sheet = screen.getByTestId('console-rail-sheet');
        // Opens on the row where the viewer is.
        await waitFor(() => expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: /^Server/ })));
        const focusables = Array.from(sheet.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'));
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        last.focus();
        fireEvent.keyDown(last, { key: 'Tab' });
        expect(document.activeElement).toBe(first);
        fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(last);
        // Esc: the native dialog's cancel.
        fireEvent(sheet, new Event('cancel', { cancelable: true }));
        await waitFor(() => expect(screen.queryByTestId('console-rail-sheet')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(menu));
    });
});

// =============================================================================
// Each case with a fix failed on 95a423d before it; the Exit case and Analytics' whole-org and unavailable
// cases pin what 95a423d already did.
// =============================================================================

describe('review — never a figure for a check that did not run', () => {
    it('a needs-a-human check that failed takes the count out of the heading: "· 0" would claim nothing waits', async () => {
        setReads({ console_home: () => canvasHome({ needsHuman: { items: [], unavailable: ['ban_appeals'] } }) });
        render(<Console />);
        const needs = await screen.findByRole('region', { name: 'Needs a human' });
        expect(within(needs).getByRole('heading', { level: 2 })).toHaveTextContent(/^Needs a human$/);
        expect(within(needs).queryByTestId('needs-human-count')).toBeNull();
        expect(within(needs).getByText("Couldn't read this.")).toBeInTheDocument();
        cleanup();
        // With rows beside a failed check the heading still claims no total.
        setReads({ console_home: () => canvasHome({ needsHuman: { items: [{ kind: 'terms_unpublished', clients: 38 }], unavailable: ['setup'] } }) });
        render(<Console />);
        const again = await screen.findByRole('region', { name: 'Needs a human' });
        expect(within(again).queryByTestId('needs-human-count')).toBeNull();
        expect(within(again).getByText("Your terms of service aren't published")).toBeInTheDocument();
        cleanup();
        // Every check ran: the count is the heading's.
        setReads();
        render(<Console />);
        expect(within(await screen.findByRole('region', { name: 'Needs a human' })).getByTestId('needs-human-count')).toHaveTextContent('3');
    });

    it('a set-up row whose facts could not be read offers no "Keep it": an answer would say the owner looked at it', async () => {
        const rows = CANVAS_SETUP.rows.map((r) => (r.key === 'duty.shifts' ? { ...r, facts: { state: 'unavailable' as const } } : r));
        setReads({ console_home: () => canvasHome({ setup: { state: 'ok', data: { ...CANVAS_SETUP, rows } } }) });
        render(<Console page="home" item="setup" />);
        await screen.findByTestId('setup-answered');
        const duty = document.querySelector('[data-setup-row="duty.shifts"]') as HTMLElement;
        expect(within(duty).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(within(duty).queryByRole('button', { name: 'Keep it' })).toBeNull();
        // The rows that could be read keep theirs.
        const nets = document.querySelector('[data-setup-row="comms.net_managers"]') as HTMLElement;
        expect(within(nets).getByRole('button', { name: 'Keep it' })).toBeInTheDocument();
    });

    it('the decision to start with is the START HERE card alone (1j): the table lists the rest, and the card keeps its NOW word and its people', async () => {
        render(<Console page="home" item="setup" />);
        const start = await screen.findByTestId('setup-start-here');
        expect(document.querySelectorAll('[data-setup-row="roles.emergency_senders"]')).toHaveLength(1);
        expect(start).toHaveAttribute('data-setup-row', 'roles.emergency_senders');
        const table = screen.getByRole('table', { name: 'Decisions' });
        expect(within(table).queryByText('Who may send an emergency message?')).toBeNull();
        expect(within(table).getAllByRole('row')).toHaveLength(1 + CANVAS_SETUP.rows.length - 1);
        expect(within(start).getByText('Too wide')).toBeInTheDocument();
        expect(within(start).getByText('Start here · 31 people')).toBeInTheDocument();
    });

    it('the set-up list\'s address is the list from the first paint: a home read that failed says so under its own title, never Home', async () => {
        setReads({ console_home: () => { throw new Error('down'); } });
        render(<Console page="home" item="setup" />);
        expect(await screen.findByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Finish setting up');
        cleanup();
        // A viewer the list is not for (no Modules) is shown Home at that address — read or failed.
        setReads({ console_home: () => scopedHome() });
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        render(<Console page="home" item="setup" />);
        expect(await screen.findByRole('heading', { level: 1, name: 'One thing is yours, Jim' })).toBeInTheDocument();
        cleanup();
        setReads({ console_home: () => { throw new Error('down'); } });
        render(<Console page="home" item="setup" />);
        expect(await screen.findByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('One thing is yours, Jim');
    });

    it('op credits that could not be counted are still said, without a number', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:data_purge_preview' ? canvasPurgePreview({ members: null }) : {}));
        render(<Console page="platform.data" />);
        const preview = await screen.findByTestId('purge-preview');
        expect(preview).toHaveTextContent('Op credits on member records. How many could not be counted. Service histories get shorter.');
        expect(preview).not.toHaveTextContent(/Op credits on \d/);
    });

    it("Home's capacity line that could not be read sits in a block, never a <div> inside the explainer's <p>", async () => {
        setReads({ console_home: () => canvasHome({ counts: { state: 'unavailable' } }) });
        render(<Console />);
        const heading = await screen.findByRole('heading', { level: 1 });
        await waitFor(() => expect(heading.parentElement?.querySelector('[data-console-unavailable]')).not.toBeNull());
        const unavailable = heading.parentElement?.querySelector('[data-console-unavailable]') as HTMLElement;
        expect(unavailable.closest('p')).toBeNull();
    });
});

describe('review — a control only where the viewer can use it (hide, never grey)', () => {
    it("Government's switch is drawn only for gov:admin, the permission its write sits on (gov:update_feature_config)", async () => {
        h.govOn = true;
        h.perms = new Set(['admin:config:features']);
        render(<Console page="modules" />);
        const gov = await screen.findByRole('region', { name: 'Government' });
        // The state still shows (the row's chip); no switch is offered for a write the server would refuse.
        expect(gov.querySelector('[data-status]')).toHaveAttribute('data-status', 'On');
        expect(within(gov).queryByRole('switch')).toBeNull();
        expect(within(gov).queryByRole('button')).toBeNull();
        // Another module's switch is this viewer's.
        expect(screen.getByRole('switch', { name: 'Operations' })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['admin:config:features', 'gov:admin']);
        render(<Console page="modules" />);
        expect(await screen.findByRole('switch', { name: 'Government' })).toBeInTheDocument();
    });

    it('Duty shifts has a door to the duty roster only for a viewer the roster opens for', async () => {
        h.perms = new Set(['admin:config:features', 'admin:config:branding']);
        render(<Console page="modules" item="duty" />);
        const duty = await screen.findByRole('region', { name: 'Duty shifts' });
        expect(within(duty).queryByRole('button', { name: /duty roster/ })).toBeNull();
        expect(duty).not.toHaveTextContent(/duty roster/i);
        cleanup();
        h.perms = new Set(['admin:config:features', 'admin:config:branding', 'user:toggle_duty']);
        render(<Console page="modules" item="duty" />);
        fireEvent.click(within(await screen.findByRole('region', { name: 'Duty shifts' })).getByRole('button', { name: 'Open the duty roster' }));
        await waitFor(() => expect(where()).toBe('roster:modules:duty'));
    });

    it('a legacy-chrome page (the roster, an appeal) is bounded to the page area and scrolls in its own body, as in the old panel (the roster and clients lists virtualise against it)', async () => {
        // Measured in Edge (review-fidelity/probe): under a page that grows with its content the roster's list was 5,000px
        // of 5,000 — never scrolled, so its virtualised window drew every row. Bounded, it is 416 of 5,000.
        render(<NavigationProvider><ConsolePageFrame page="people.members" chrome="legacy"><div data-testid="tab" className="h-full flex flex-col" /></ConsolePageFrame></NavigationProvider>);
        const tab = screen.getByTestId('tab');
        const body = tab.parentElement as HTMLElement;
        for (const c of ['flex-1', 'min-h-0', 'overflow-y-auto']) expect(body.classList.contains(c), c).toBe(true);
        const section = tab.closest('[data-console-page]') as HTMLElement;
        expect(section.classList.contains('h-full')).toBe(true);
        expect(section.classList.contains('min-h-full')).toBe(false);
        // The footnote follows the tab inside that body, so a tall tab never runs under it.
        await waitFor(() => expect(within(body).getByTestId('console-footnote')).toBeInTheDocument());
        cleanup();
        // A console page of its own still grows with its content (the page area scrolls it).
        render(<NavigationProvider><ConsolePageFrame page="modules"><div data-testid="own" /></ConsolePageFrame></NavigationProvider>);
        const own = screen.getByTestId('own').closest('[data-console-page]') as HTMLElement;
        expect(own.classList.contains('min-h-full')).toBe(true);
    });

    it("1b's card grid is always full: an owner's six cards fill it with no span, five stretch the last; one card never spans", async () => {
        render(<Console />);
        const cards = await screen.findByTestId('area-cards');
        expect(within(cards).getAllByRole('article')).toHaveLength(6);
        for (const card of within(cards).getAllByRole('article')) expect(card.className).not.toMatch(/col-span/);
        expect(within(cards).queryByRole('article', { name: 'Broadcast' })).toBeNull();
        // 1b's Branding card: the live page names its address, a custom theme shows its accent.
        const face = within(cards).getByRole('article', { name: 'Branding' });
        await waitFor(() => expect(within(face).getByTestId('theme-swatch')).toBeInTheDocument());
        cleanup();
        // Five cards (an owner without the Platform area's pages): the fifth takes the rest of its row.
        h.perms = new Set(OWNER_PERMISSIONS.filter((p) => !['admin:config:servicetypes', 'admin:data:purge', 'admin:access', 'admin:config:roles', 'admin:view:roster', 'admin:user:update_role'].includes(p)));
        render(<Console />);
        const five = within(await screen.findByTestId('area-cards')).getAllByRole('article');
        expect(five).toHaveLength(5);
        expect(five[4].className).toMatch(/\bmd:col-span-2\b/);
        cleanup();
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        setReads({ console_home: () => scopedHome() });
        render(<Console />);
        for (const card of within(await screen.findByTestId('area-cards')).getAllByRole('article')) expect(card.className).not.toMatch(/col-span/);
    });

    it('"Exit to dashboard" leaves the console for the dashboard, from any page', async () => {
        render(<Console page="platform.data" />);
        await screen.findByTestId('full-export');
        fireEvent.click(screen.getByRole('button', { name: /^Exit/ }));
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
    });
});

describe('Analytics — a figure that only counts what you can see says so', () => {
    const yours = (): AdminAnalytics => {
        const base = canvasAnalytics();
        if (base.requests.state !== 'ok') throw new Error('fixture');
        return { ...base, requests: { state: 'ok', data: { ...base.requests.data, scope: 'yours' } } };
    };
    beforeEach(() => {
        h.reads.set('admin_analytics', () => canvasAnalytics());
        h.reads.set('console_page_meta', () => pageMeta('analytics', 'admin:access'));
    });

    it('the whole org: no scope words, and the types nobody asked for are said for the range', async () => {
        render(<Console page="analytics" />);
        const types = await screen.findByTestId('types-chart');
        expect(types).toHaveTextContent('2 service types have never been requested in this range.');
        expect(within(types).getByRole('button', { name: 'Review service types' })).toBeInTheDocument();
        expect(screen.queryByText('Requests you can see')).toBeNull();
    });

    it('requests the viewer can see: every requests figure says so — the tile, the activity, the outcomes and what clients ask for', async () => {
        h.reads.set('admin_analytics', yours);
        render(<Console page="analytics" />);
        const types = await screen.findByTestId('types-chart');
        expect(screen.getByText('of 1,204 requests you can see')).toBeInTheDocument();
        expect(within(screen.getByTestId('activity-chart')).getByText('Requests you can see')).toBeInTheDocument();
        expect(within(screen.getByTestId('outcomes-chart')).getByText('Requests you can see')).toBeInTheDocument();
        expect(within(types).getByText('Requests you can see')).toBeInTheDocument();
        // "Never requested" is an org-wide claim a scoped count cannot make.
        expect(types).not.toHaveTextContent('never been requested');
        expect(types).toHaveTextContent('2 service types appear in none of the requests you can see.');
        expect(within(types).queryByRole('button', { name: 'Review service types' })).toBeNull();
    });

    it('a block the server could not read says so, and no tile is drawn for a figure the viewer is not sent', async () => {
        h.reads.set('admin_analytics', () => ({ ...canvasAnalytics(), requests: { state: 'unavailable' }, clients: undefined, applications: undefined }));
        render(<Console page="analytics" />);
        const tiles = await screen.findByTestId('analytics-tiles');
        expect(within(tiles).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(tiles.querySelector('[data-tile="clients"]')).toBeNull();
        expect(tiles.querySelector('[data-tile="applications"]')).toBeNull();
        expect(within(screen.getByTestId('types-chart')).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.queryByTestId('outcomes-total')).toBeNull();
    });
});

// "In admin console I don't need to know when I last did an export, it's not a 'needs a human' action."
describe('An area card the server sends no line for says so, never an empty card', () => {
    it('a holder of the invite, the links and the link preview alone: Connections and Branding each say Nothing here needs you', async () => {
        h.perms = new Set(['admin:config:branding', 'admin:config:tools', 'admin:config:metadata']);
        const base = canvasHome();
        h.reads.set('console_home', () => ({ ...base, areas: { ...base.areas, connections: { state: 'ok', data: {} }, public: { state: 'ok', data: {} } } }));
        render(<Console />);
        expect(await screen.findByRole('article', { name: 'Connections' })).toHaveTextContent('Nothing here needs you.');
        expect(screen.getByRole('article', { name: 'Branding' })).toHaveTextContent('Nothing here needs you.');
    });
});

describe('No export reminder on the console', () => {
    it('Home: no last-export row in Needs a human and no export line on the Platform card, however old the export', async () => {
        render(<Console />);
        const cards = await screen.findByRole('article', { name: 'Server' });
        expect(cards).toHaveTextContent('Nothing here needs you.');
        expect(cards).not.toHaveTextContent(/export/i);
        expect(document.body.textContent).not.toMatch(/No export in|never been exported|Last export|Never exported/);
    });
    it('the home read refuses a last-export row (a rule that fails if undone), and the export date stays a plain fact on Data & maintenance', async () => {
        const { landConsoleHome } = await import('../components/views/admin/console/shell/consoleHomeData');
        const base = canvasHome();
        expect(landConsoleHome(base)).not.toBeNull();
        expect(landConsoleHome({ ...base, needsHuman: { items: [{ kind: 'no_export', lastExportedAt: null }], unavailable: [] } })).toBeNull();
        h.reads.set('admin_data', () => ({ ...canvasAdminData(), lastExportedAt: { state: 'ok', data: new Date(CANVAS_NOW - 400 * 86_400_000).toISOString() } }));
        render(<Console page="platform.data" />);
        const line = await screen.findByTestId('last-export');
        expect(line).toHaveTextContent('Last taken');
        expect(line.innerHTML).not.toMatch(/text-warn/);
    });
});

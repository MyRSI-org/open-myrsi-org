import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import { CANVAS_NOW, OWNER_PERMISSIONS, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import {
    MIRA, PEOPLE_MEMBERS, PEOPLE_OWNER_EXTRA, PEOPLE_RANKS, PEOPLE_ROLES, PEOPLE_SHIFTS, PEOPLE_UNITS, PEOPLE_USERS, SET, peopleRequests,
} from './fixtures/consolePeopleCanvas';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import { UserRole, type User } from '../types';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The register and a client's record, through the REAL console over the canvas org. Canon over the drawing; no
// Adjust reputation, no VIP, no "Watchful"; the bands are lib/reputation.ts's. Pinned.
//   - sorted by standing, lowest first; the counted filters and the foot say only what the viewer's requests can
//     tell (no "never filed" over a cut window, no request figure at all without the board).
//   - the select boxes and each act — bulk and on the record — render on their own permission (hidden, never greyed);
//   - every refusal is said in words (the member cap as a fact, never a tier);
//   - a member at a client address goes to their member record (the system Client ROLE ID decides).
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    reads: new Map<string, () => unknown>(),
    members: {} as Record<string, unknown>,
    data: {} as Record<string, unknown>,
    requestsMeta: null as null | Record<string, unknown>,
    warrants: [] as Array<Record<string, unknown>>,
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshRoster: vi.fn(async () => undefined),
    refreshMainState: vi.fn(async () => undefined),
    promote: vi.fn<(id: number) => Promise<unknown>>(),
    updateUserRecord: vi.fn<(id: number, data: unknown) => Promise<unknown>>(),
    repHistory: vi.fn<(userId: number) => Promise<unknown>>(),
    addToast: vi.fn(),
    confirm: vi.fn<(opts: Record<string, unknown>) => Promise<boolean>>(),
    intelIndex: new Map<string, string>(),
    formatDate: Object.assign((s?: string | null) => (s ? new Date(s).toISOString().slice(0, 16).replace('T', ' ') : '—'), {
        date: (s?: string | null) => (s ? new Date(s).toISOString().slice(0, 10) : '—'),
        time: (s?: string | null) => (s ? new Date(s).toISOString().slice(11, 16) : '—'),
        prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
    }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const answer = h.reads.get(q) ?? h.reads.get(q.split('&')[0]);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
        getPersonnelRecord: async () => null,
        getPersonnelHistoryPage: async () => ({ rows: [], next: null }),
        rpc: async (action: string, payload?: unknown) => ({ data: await h.rpc(action, payload) }),
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 107, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
        clearDuty: async () => undefined,
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ requestsMeta: h.requestsMeta }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ warrants: h.warrants }), useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ intelTargetIndex: h.intelIndex }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [], hrApplicants: [], hrTransfers: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openIssueEamModal: () => undefined, setIsManageSpecializationsModalOpen: () => undefined,
    }),
}));

// The first render loads the People area's lazy chunk: on a loaded machine it can take longer than vitest's 5 s.
vi.setConfig({ testTimeout: timeBudget(30_000) });

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

function Console({ page = 'people.clients', item = null }: { page?: ConsolePageId; item?: string | null }) {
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
let navigation: ReturnType<typeof useNavigation> | null = null;
function Probe() {
    const nav = useNavigation();
    const { consolePage, consoleItem, activeView } = nav;
    useEffect(() => { navigation = nav; });
    return <span data-testid="where">{`${activeView}:${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;
const register = () => screen.findByTestId('clients-register', undefined, { timeout: 20_000 });
const bodyRows = () => within(screen.getByRole('table', { name: 'Clients' })).getAllByRole('row').slice(1);
const record = () => screen.findByTestId('client-record', undefined, { timeout: 20_000 });
const VEX = 201;

function setMembers(over: Record<string, unknown> = {}) {
    h.members = {
        allUsers: PEOPLE_USERS, members: PEOPLE_MEMBERS, units: PEOPLE_UNITS, ranks: PEOPLE_RANKS, roles: PEOPLE_ROLES,
        clientRoleId: SET.client, rosterState: 'loaded', usersMeta: { cap: 1000, returned: 450, saturated: false, oldestIncludedAt: null },
        dutyMode: 'availability', dutyUnknown: false, shiftsWithheld: false,
        shiftFor: (id: number) => PEOPLE_SHIFTS.find((s) => s.userId === id) ?? null,
        refreshRoster: h.refreshRoster, securityClearances: [], limitingMarkers: [],
        updateUserRecord: h.updateUserRecord, promoteUserToMember: h.promote,
        ...over,
    };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    window.history.replaceState({}, '', '/');
    h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA]);
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('people.clients', 'admin:view:clients'),
    }));
    h.requestsMeta = { cap: 500, returned: 300, saturated: false, oldestIncludedAt: null };
    h.warrants = [];
    h.intelIndex = new Map();
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.refreshRoster.mockClear();
    h.refreshMainState.mockClear();
    h.promote.mockReset();
    h.promote.mockResolvedValue(undefined);
    h.updateUserRecord.mockReset();
    h.updateUserRecord.mockResolvedValue(undefined);
    h.repHistory.mockReset();
    h.repHistory.mockResolvedValue([]);
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.data = {
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: SET.client },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: h.rpc,
        refreshMainState: h.refreshMainState,
        getReputationHistory: h.repHistory,
        hydratedServiceRequests: peopleRequests(),
    };
    setMembers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('People › Clients — the register (1f)', () => {
    it('sorted by standing, lowest first, each band in words; the counted filters and the foot over a complete board', async () => {
        render(<Console />);
        await register();
        expect(bodyRows()[0]).toHaveTextContent('Vex Grady');
        const vex = bodyRows()[0];
        expect(vex.querySelector('[data-band]')).toHaveAttribute('data-band', 'POOR');
        expect(vex).toHaveTextContent(/6\s*Poor\s*3 refusals/);
        // The counted filters are the one filter bar's quick row, after its one search.
        const bar = screen.getByRole('search', { name: 'Filter clients' });
        const filters = within(bar).getByRole('group', { name: 'Filter clients by standing' });
        expect(within(filters).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
            'All 38', 'Poor standing 3', 'Affiliates 4', 'No requests yet 9',
        ]);
        // The total is the page footer's alone, and "never filed" the No requests yet count: no foot line says either again.
        expect(screen.queryByTestId('clients-scope')).toBeNull();
        expect(screen.queryByText(/never filed/)).toBeNull();
        // 25 a page, the whole on the page footer.
        expect(bodyRows()).toHaveLength(25);
        const pages = screen.getByRole('navigation', { name: 'Client pages' });
        expect(pages).toHaveTextContent('Page 1 of 2');
        expect(pages).toHaveTextContent('38 clients');
        fireEvent.click(within(pages).getByRole('button', { name: /Next/ }));
        await waitFor(() => expect(bodyRows()).toHaveLength(13));
        fireEvent.click(within(filters).getByRole('button', { name: /^Poor standing/ }));
        // A filter goes back to page one.
        expect(bodyRows()).toHaveLength(3);
        fireEvent.click(within(filters).getByRole('button', { name: /^Affiliates/ }));
        expect(bodyRows().map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Hale Prosper')]));
        expect(bodyRows()).toHaveLength(4);
        fireEvent.change(within(bar).getByRole('searchbox', { name: 'Search clients' }), { target: { value: 'prosper' } });
        expect(bodyRows()).toHaveLength(1);
    });

    it('Order: lowest standing first until Newest is picked, then the newest accounts first and the bar says so', async () => {
        const newcomer = PEOPLE_USERS.find((u) => u.name === 'Hale Prosper')!;
        setMembers({ allUsers: PEOPLE_USERS.map((u) => (u.id === newcomer.id ? { ...u, createdAt: new Date(CANVAS_NOW).toISOString() } : u)) });
        render(<Console />);
        await register();
        const bar = screen.getByRole('search', { name: 'Filter clients' });
        const order = within(bar).getByRole('radiogroup', { name: 'Order' });
        expect(within(order).getByRole('radio', { name: 'By standing' })).toBeChecked();
        expect(bodyRows()[0]).toHaveTextContent('Vex Grady');
        expect(bar).toHaveTextContent('lowest standing first');
        fireEvent.click(within(order).getByRole('radio', { name: 'Newest' }));
        expect(bodyRows()[0]).toHaveTextContent('Hale Prosper');
        expect(bar).toHaveTextContent('newest first');
        expect(bar).not.toHaveTextContent('lowest standing first');
        fireEvent.click(within(order).getByRole('radio', { name: 'By standing' }));
        expect(bodyRows()[0]).toHaveTextContent('Vex Grady');
    });

    it('VIP is a hand-set flag beside the band (Kestrel 2026-10-04): its chip on a VIP\'s row and record only; no Adjust reputation, no "Watchful"', async () => {
        const vip = PEOPLE_USERS.map((u) => (u.id === VEX ? { ...u, isVip: true } : u));
        setMembers({ allUsers: vip });
        render(<Console />);
        await register();
        const vex = bodyRows().find((r) => r.textContent?.includes('Vex Grady')) as HTMLElement;
        expect(within(vex).getByTestId('client-vip-chip')).toHaveTextContent('VIP');
        // The band is still there beside it: VIP does not replace standing.
        expect(vex.querySelector('[data-band]')).toHaveAttribute('data-band', 'POOR');
        expect(screen.getAllByTestId('client-vip-chip')).toHaveLength(1);
        expect(document.body.textContent).not.toMatch(/Adjust reputation|Watchful/i);
        fireEvent.click(screen.getByText('Vex Grady'));
        const card = await record();
        expect(within(card).getByTestId('client-record-vip')).toHaveTextContent('VIP');
        expect(document.body.textContent).not.toMatch(/Adjust reputation|Watchful|rating given/i);
    });

    it("a client's mark is the SERVER's word: WATCH or worse and Not checked; nothing without intel:view or with Intelligence off", async () => {
        const asked: string[] = [];
        const get = h.reads.get.bind(h.reads);
        h.reads.get = ((q: string) => { if (q.startsWith("intel_client_words&")) asked.push(q); return get(q); }) as typeof h.reads.get;
        h.reads.set("intel_client_words", () => ({ intelClientWords: { [String(VEX)]: "hostile", 9999: "clear" } }));
        render(<Console />);
        await register();
        await waitFor(() => expect(bodyRows()[0].querySelector('[data-assessment="hostile"]')).not.toBeNull());
        // The page's own ids, in one read; the handles are the server's to look up.
        expect(asked[0]).toMatch(/^intel_client_words&ids=[\d,]+$/);
        expect(asked[0].split('=')[1].split(',')).toContain(String(VEX));
        expect(document.querySelectorAll('[data-assessment]')).toHaveLength(1);
        cleanup();

        // A read that failed is Not checked on every row it asked about, never a clean list.
        h.reads.set('intel_client_words', () => { throw Object.assign(new Error('down'), { status: 500 }); });
        render(<Console />);
        await register();
        await waitFor(() => expect(bodyRows()[0].querySelector('[data-assessment="not_checked"]')).not.toBeNull());
        expect(bodyRows()[0]).toHaveTextContent('Not checked');
        cleanup();

        asked.length = 0;
        h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA].filter((p) => p !== 'intel:view'));
        render(<Console />);
        await register();
        expect(asked).toEqual([]);
        expect(document.querySelector('[data-assessment]')).toBeNull();
        cleanup();

        h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA]);
        h.data = { ...h.data, orgMeta: { ...(h.data.orgMeta as Record<string, unknown>), features: { intel: { enabled: false } } } };
        render(<Console />);
        await register();
        expect(asked).toEqual([]);
        expect(document.querySelector('[data-assessment]')).toBeNull();
    });

    it('without the request board there is no request figure at all — no column, no "never filed", no refusals', async () => {
        h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA].filter((p) => p !== 'request:dispatch'));
        render(<Console />);
        await register();
        expect(screen.queryByRole('columnheader', { name: 'Requests' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^No requests yet/ })).toBeNull();
        expect(screen.queryByTestId('clients-scope')).toBeNull();
        expect(screen.getByRole('navigation', { name: 'Client pages' })).toHaveTextContent('38 clients');
        expect(bodyRows()[0].textContent).not.toMatch(/refusal/);
    });

    it('over a cut window the figures are labelled and "never filed" is not claimed', async () => {
        h.requestsMeta = { cap: 300, returned: 300, saturated: true, oldestIncludedAt: null };
        render(<Console />);
        await register();
        expect(screen.getByRole('columnheader', { name: 'Requests' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^No requests yet/ })).toBeNull();
        expect(screen.getByTestId('clients-scope')).toHaveTextContent('Requests counted from the newest 300 you can see.');
    });

    it('a roster that could not be read is "Couldn’t read this." with Try again — never an empty register', async () => {
        setMembers({ rosterState: 'missing', allUsers: [] });
        render(<Console />);
        const status = await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 });
        expect(screen.queryByTestId('clients-register')).toBeNull();
        expect(screen.queryByText('No clients yet.')).toBeNull();
        fireEvent.click(within(status.closest('[data-console-unavailable]') as HTMLElement).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.refreshRoster).toHaveBeenCalledTimes(1));
    });
});

describe('People › Clients — the bulk acts on their own permission (hidden, never greyed)', () => {
    const toolbarButtons = () => within(screen.getByRole('toolbar', { name: 'Selected clients' })).getAllByRole('button').map((b) => b.textContent?.trim());

    it('a register reader with no act gets no select boxes', async () => {
        h.perms = new Set(['admin:view:clients']);
        render(<Console />);
        await register();
        expect(screen.queryByRole('checkbox', { name: 'Select Vex Grady' })).toBeNull();
        expect(screen.queryByRole('checkbox', { name: 'Select every client shown' })).toBeNull();
    });

    it('admin:user:update alone sets the affiliate and VIP flags', async () => {
        h.perms = new Set(['admin:view:clients', 'admin:user:update']);
        render(<Console />);
        await register();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Vex Grady' }));
        expect(toolbarButtons()).toEqual(['Set affiliate', 'Set VIP', 'Clear']);
    });

    it('without admin:user:update there is no flag to set: neither bulk action, nor the record\'s switches', async () => {
        h.perms = new Set(['admin:view:clients', 'admin:user:update_role']);
        render(<Console item={String(VEX)} />);
        const card = await record();
        expect(within(card).queryByRole('switch', { name: /VIP/ })).toBeNull();
        expect(within(card).getByRole('region', { name: 'Account' })).toHaveTextContent(/VIP\s*No/);
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Clients' }));
        fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Vex Grady' }));
        expect(toolbarButtons()).not.toContain('Set VIP');
    });

    it('admin:user:update_role alone promotes, and says how many spare seats it uses', async () => {
        h.perms = new Set(['admin:view:clients', 'admin:user:update_role']);
        render(<Console />);
        await register();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Vex Grady' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lira Tenn' }));
        expect(toolbarButtons()).toEqual(['Promote to member', 'Clear']);
        expect(screen.getByRole('toolbar', { name: 'Selected clients' })).toHaveTextContent('Promoting uses 2 of your 88 spare seats');
    });

    it('past the spare seats the seat line says so — never "uses 2 of your 1"', async () => {
        h.perms = new Set(['admin:view:clients', 'admin:user:update_role']);
        h.data = { ...h.data, orgMeta: { ...(h.data.orgMeta as Record<string, unknown>), memberCount: 499, memberLimit: 500 } };
        render(<Console />);
        await register();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Vex Grady' }));
        expect(screen.getByTestId('clients-seats')).toHaveTextContent(/^Promoting uses 1 of your 1 spare seat$/);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lira Tenn' }));
        expect(screen.getByTestId('clients-seats')).toHaveTextContent(/^Promoting needs 2 seats. You have 1 spare$/);
    });

    it('the footnote says the register is SEEN on admin:view:clients', async () => {
        render(<Console />);
        await register();
        expect(await screen.findByTestId('console-footnote')).toHaveTextContent(/^You can see this because you hold admin:view:clients\./);
    });
});

describe('A client’s record (1f)', () => {
    it("carries the server's word on the client's handle through the SubjectChip; nothing without one", async () => {
        h.reads.set('intel_client_words', () => ({ intelClientWords: { [String(VEX)]: 'hostile' } }));
        render(<Console />);
        await register();
        fireEvent.click(screen.getByText('Vex Grady'));
        const card = await record();
        const intel = await within(card).findByTestId('client-intel');
        expect(intel.querySelector('[data-subject-chip]')).not.toBeNull();
        expect(intel).toHaveTextContent(/vexg/i);
        expect(intel).toHaveTextContent(/hostile/i);
        // The file sits apart from the person (vignette 04): its own card, On file, with no explainer.
        expect(within(card).getByRole('region', { name: 'On file' })).toBe(intel);
        expect(intel).not.toHaveTextContent(/separate track|reads this handle as/i);
        cleanup();
        h.reads.set('intel_client_words', () => ({ intelClientWords: {} }));
        render(<Console />);
        await register();
        fireEvent.click(screen.getByText('Vex Grady'));
        const plain = await record();
        expect(within(plain).queryByTestId('client-intel')).toBeNull();
    });

    it('opens as a record view in the console: the rail stays, People › Clients › the client on the bar, the name the one h1, the list put away', async () => {
        render(<Console />);
        await register();
        fireEvent.click(screen.getByText('Vex Grady'));
        await waitFor(() => expect(where()).toBe(`admin:people.clients:${VEX}`));
        const card = await record();
        expect(screen.getByRole('complementary', { name: 'Console areas' })).toBeInTheDocument();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['People', 'Clients', 'Vex Grady']);
        expect(within(crumbs).getByRole('button', { name: 'Clients' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Vex Grady']);
        expect(screen.queryByRole('table', { name: 'Clients' })).toBeNull();
        expect(within(card).queryByRole('button', { name: 'Clients' })).toBeNull();
        expect(within(card).getByTestId('standing-dial')).toHaveTextContent('6');
        expect(within(card).getByTestId('client-standing')).toHaveTextContent('Poor standing');
        expect(within(card).getByTestId('client-standing')).toHaveTextContent("At 10 or below, they can't send a new request until it rises.");
        const account = within(card).getByRole('region', { name: 'Account' });
        expect(account).toHaveTextContent(/Requests filed\s*14/);
        expect(account).toHaveTextContent(/Completed \/ refused\s*8 \/ 3/);
        const requests = within(within(card).getByRole('region', { name: 'Requests' })).getAllByRole('listitem');
        expect(requests).toHaveLength(3);
        expect(requests[0]).toHaveTextContent('“Location did not match the report.”');
    });

    // dispatch-3 (review): the console's address names the client, so a request opened from the record names them as its way back.
    it('a request opened from the record names the client as its first crumb', async () => {
        render(<Console />);
        await register();
        fireEvent.click(screen.getByText('Vex Grady'));
        const card = await record();
        const rows = within(within(card).getByRole('region', { name: 'Requests' })).getAllByRole('button');
        act(() => { fireEvent.click(rows[0]); });
        await waitFor(() => expect(where()).toMatch(/^request-detail:/));
        expect(navigation?.requestBackLabel).toBe('Vex Grady');
    });

    it('the crumb and Back return to the register as it was left: its search, its filter and the console’s scroll', async () => {
        render(<Console />);
        await register();
        const scroller = document.getElementById('admin-content-container') as HTMLElement;
        let top = 0;
        Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
        const bar = screen.getByRole('search', { name: 'Filter clients' });
        fireEvent.click(within(within(bar).getByRole('group', { name: 'Filter clients by standing' })).getByRole('button', { name: /^Poor standing/ }));
        fireEvent.change(within(bar).getByRole('searchbox', { name: 'Search clients' }), { target: { value: 'vex' } });
        expect(bodyRows()).toHaveLength(1);
        top = 420;
        fireEvent.scroll(scroller);

        fireEvent.click(screen.getByText('Vex Grady'));
        await record();
        expect(where()).toBe(`admin:people.clients:${VEX}`);
        expect(top).toBe(0);

        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Clients' }));
        await waitFor(() => expect(where()).toBe('admin:people.clients:'));
        expect(screen.queryByTestId('client-record')).toBeNull();
        expect(screen.getByRole('searchbox', { name: 'Search clients' })).toHaveValue('vex');
        expect(bodyRows()).toHaveLength(1);
        expect(top).toBe(420);

        // Back is the same move (the address's `item` goes, tests/consoleAddress.test.tsx): the register is still as it was.
        act(() => { fireEvent.click(screen.getByText('Vex Grady')); });
        await record();
        const { openConsole } = navigation!;
        act(() => { openConsole('people.clients', null); });
        await waitFor(() => expect(screen.queryByTestId('client-record')).toBeNull());
        expect(screen.getByRole('searchbox', { name: 'Search clients' })).toHaveValue('vex');
        expect(top).toBe(420);
    });

    it('History loads no window code and reads nothing until it is pressed', async () => {
        h.perms = new Set(['admin:view:clients', 'admin:user:view_history']);
        const started = watchDialogCode();
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.pointerDown(within(card).getByRole('button', { name: 'History' }));
        expect(started).toEqual([]);
        expect(h.repHistory).not.toHaveBeenCalled();
        expect(within(card).queryByTestId('client-history')).toBeNull();
    });

    it.each([
        ['admin:user:view_history', ['History']],
        // Vex Grady has a note already: its Edit is the notes' control.
        ['admin:user:update', ['Edit']],
        ['admin:user:update_role', ['Promote to member']],
        ['admin:user:ban', ['Ban from this org']],
    ])('%s alone draws exactly its own control', async (perm, controls) => {
        h.perms = new Set(['admin:view:clients', perm]);
        render(<Console item={String(VEX)} />);
        const card = await record();
        const named = within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim()).filter((t) => t && t !== 'Clients');
        expect(named).toEqual(expect.arrayContaining(controls));
        for (const absent of ['History', 'Add a note', 'Edit', 'Promote to member', 'Ban from this org'].filter((c) => !controls.includes(c))) {
            expect(within(card).queryByRole('button', { name: absent })).toBeNull();
        }
        // The affiliate flag is a switch only with its write; without it, a fact.
        if (perm === 'admin:user:update') expect(within(card).getByRole('switch', { name: /Affiliate/ })).toBeInTheDocument();
        else {
            expect(within(card).queryByRole('switch')).toBeNull();
            expect(within(card).getByRole('region', { name: 'Account' })).toHaveTextContent(/Affiliate\s*No/);
        }
    });

    it('History opens the client’s reputation history in the standing card, never a window; pressed again it folds', async () => {
        h.repHistory.mockResolvedValue([
            { id: 1, userId: VEX, oldReputation: 40, newReputation: 31, reason: 'No-show at the pickup', changeDate: '2026-11-20T10:00:00Z', adminUser: { id: 107, name: 'Jim Halloran', avatarUrl: '' } },
        ]);
        render(<Console item={String(VEX)} />);
        const card = await record();
        const toggle = within(card).getByRole('button', { name: 'History' });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        const history = within(card).getByTestId('client-history');
        expect(within(card).getByRole('region', { name: 'Standing' })).toContainElement(history);
        expect(toggle.getAttribute('aria-controls')).toBe(history.id);
        expect(h.repHistory).toHaveBeenCalledWith(VEX);
        const changes = await within(history).findByRole('list', { name: 'Reputation changes' });
        expect(changes).toHaveTextContent('No-show at the pickup');
        expect(changes).toHaveTextContent(/40\s*31/);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(toggle);
        expect(within(card).queryByTestId('client-history')).toBeNull();
    });

    it('a history that could not be read says so with Try again, never an empty history; Try again reads again', async () => {
        h.repHistory.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([]);
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'History' }));
        const alert = await within(card).findByRole('alert');
        expect(alert).toHaveTextContent('Could not load the reputation history.');
        expect(within(card).queryByText('No reputation changes on record.')).toBeNull();
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        expect(await within(card).findByText('No reputation changes on record.')).toBeInTheDocument();
        expect(h.repHistory).toHaveBeenCalledTimes(2);
    });

    it('the affiliate switch SETS the flag to what it shows for this client (never a toggle), then reads the roster again', async () => {
        h.rpc.mockResolvedValue({ updated: 1, total: 1, skipped: 0 });
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('switch', { name: /Affiliate/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:bulk_set_affiliate', { targetUserIds: [VEX], value: true }));
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('admin:toggle_affiliate');
        await waitFor(() => expect(h.refreshMainState).toHaveBeenCalled());
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Marked as an affiliate', null, '', { variant: 'success' }));
    });

    it('a stale switch — another officer already set the flag — changes nothing and says so, never the opposite', async () => {
        // The register still shows Vex as not an affiliate; the server already has them as one, so setting it moves nothing.
        h.rpc.mockResolvedValue({ updated: 0, total: 1, skipped: 1 });
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('switch', { name: /Affiliate/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:bulk_set_affiliate', { targetUserIds: [VEX], value: true }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Nothing changed', null, '', {
            variant: 'info', description: 'Vex Grady was already an affiliate, or is no longer a client.',
        }));
        expect(h.addToast).not.toHaveBeenCalledWith('Marked as an affiliate', null, '', expect.anything());
    });

    it('the VIP switch SETS the flag through admin:bulk_set_vip (never a toggle), then reads the roster again', async () => {
        h.rpc.mockResolvedValue({ updated: 1, total: 1, skipped: 0 });
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('switch', { name: /VIP/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:bulk_set_vip', { targetUserIds: [VEX], value: true }));
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('admin:toggle_vip');
        await waitFor(() => expect(h.refreshMainState).toHaveBeenCalled());
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Marked as VIP', null, '', { variant: 'success' }));
    });

    // The notes save themselves, leaving the box (or a pause) sending adminNotes alone; no Save, no toast.
    it('admin notes say they are staff-only and save themselves through the record write, on leaving the box', async () => {
        render(<Console item={String(VEX)} />);
        const card = await record();
        const notes = within(card).getByTestId('client-notes');
        expect(notes).toHaveTextContent('Third refusal in nine months.');
        expect(notes).toHaveTextContent("Staff only");
        fireEvent.click(within(notes).getByRole('button', { name: 'Edit' }));
        expect(within(notes).queryByRole('button', { name: 'Save notes' })).toBeNull();
        const box = within(notes).getByRole('textbox', { name: 'Admin notes' });
        fireEvent.change(box, { target: { value: 'Fourth refusal.' } });
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(box); });
        // Leaving sends at once, not after the pause.
        expect(h.updateUserRecord).toHaveBeenCalledWith(VEX, { adminNotes: 'Fourth refusal.' });
        expect(h.updateUserRecord).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(within(notes).getByText(/^Saved/)).toBeInTheDocument());
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it("a refused note save says Not saved in the server's words with Try again, the words kept; Done sends what waits", async () => {
        h.updateUserRecord.mockRejectedValueOnce(new Error('This member is no longer a client.'));
        render(<Console item={String(VEX)} />);
        const card = await record();
        const notes = within(card).getByTestId('client-notes');
        fireEvent.click(within(notes).getByRole('button', { name: 'Edit' }));
        const box = within(notes).getByRole('textbox', { name: 'Admin notes' });
        fireEvent.change(box, { target: { value: 'Fourth refusal.' } });
        await act(async () => { fireEvent.blur(box); });
        const alert = await within(notes).findByRole('alert');
        expect(alert).toHaveTextContent('Not saved. This member is no longer a client.');
        expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(box).toHaveValue('Fourth refusal.');
        expect(h.addToast).not.toHaveBeenCalled();
        // Typed and closed before the pause: Done sends it as the box goes.
        fireEvent.change(box, { target: { value: 'Fifth refusal.' } });
        await act(async () => { fireEvent.click(within(notes).getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenLastCalledWith(VEX, { adminNotes: 'Fifth refusal.' }));
        expect(within(notes).queryByRole('textbox', { name: 'Admin notes' })).toBeNull();
    });

    it('Promote asks with its consequence in seats; the cap refuses as a fact, never a tier', async () => {
        h.promote.mockRejectedValueOnce(new Error('MEMBER_CAP_EXCEEDED:{"allowed":false,"currentCount":500,"limit":500} (ref: abc)'));
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'Promote to member' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({
            message: 'Vex Grady moves to the Member permission set and gets a service record. They take one of your 88 spare seats. Their requests stay attached.',
        });
        expect(await within(card).findByRole('alert')).toHaveTextContent('Your org is at its member capacity: 500 of 500 members. Free a seat first.');
        expect(card.textContent).not.toMatch(/tier|upgrade/i);
    });

    it('a refusal with the server’s words is said in them; one without is said in the page’s', async () => {
        h.promote.mockRejectedValueOnce(Object.assign(new Error('Only a client can be promoted to member. (ref: r1)'), { body: { message: 'Only a client can be promoted to member.' } }));
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'Promote to member' }));
        expect(await within(card).findByRole('alert')).toHaveTextContent(/^Only a client can be promoted to member\.$/);
        cleanup();
        h.promote.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        render(<Console item={String(VEX)} />);
        const again = await record();
        fireEvent.click(within(again).getByRole('button', { name: 'Promote to member' }));
        expect(await within(again).findByRole('alert')).toHaveTextContent('They were not promoted. Try again.');
    });

    it('a declined confirm promotes nobody', async () => {
        h.confirm.mockResolvedValueOnce(false);
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'Promote to member' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.promote).not.toHaveBeenCalled();
    });

    it('Ban from this org opens 1i’s panel on this client', async () => {
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'Ban from this org' }));
        const panel = await screen.findByTestId('ban-panel');
        expect(within(panel).getByRole('heading', { level: 2 })).toHaveTextContent('Vex Grady · vexg');
        expect(within(panel).getByLabelText('Reason · shown to Vex')).toBeInTheDocument();
    });

    it('who is a client is the ROLE ID: the role word neither keeps a member here nor sends a client away', async () => {
        const wordy = { ...PEOPLE_MEMBERS[2], id: 9001, name: 'Wordy Client', rsiHandle: 'wordy', role: UserRole.Client, roleId: SET.member } as User;
        const quiet = { ...PEOPLE_MEMBERS[2], id: 9002, name: 'Quiet Payer', rsiHandle: 'quiet', role: UserRole.Member, roleId: SET.client, reputation: 50 } as User;
        setMembers({ allUsers: [...PEOPLE_USERS, wordy, quiet] });
        render(<Console item="9001" />);
        await waitFor(() => expect(where()).toBe('admin:people.members:9001'));
        cleanup();
        render(<Console item="9002" />);
        const card = await record();
        expect(within(card).getByRole('heading', { level: 1 })).toHaveTextContent('Quiet Payer');
        expect(where()).toBe('admin:people.clients:9002');
        // The register counts by the ROLE ID too: Quiet Payer is in it, Wordy Client is not.
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Clients' }));
        expect(await screen.findByRole('navigation', { name: 'Client pages' })).toHaveTextContent('39 clients');
    });

    it('a member at a client address goes to their member record; an id that is nobody says so', async () => {
        render(<Console item={String(MIRA)} />);
        await waitFor(() => expect(where()).toBe(`admin:people.members:${MIRA}`));
        cleanup();
        render(<Console item="99999" />);
        expect(await screen.findByText("That client isn't on the roster.", undefined, { timeout: 20_000 })).toBeInTheDocument();
    });

    it('a member at a client address, for a viewer who cannot open Members, goes back to the register — never Home', async () => {
        h.perms = new Set(['admin:view:clients']);
        render(<Console item={String(MIRA)} />);
        await waitFor(() => expect(where()).toBe('admin:people.clients:'));
        expect(await register()).toBeInTheDocument();
    });
});

// The ban panel's reason, typed in its sheet, is asked about before Esc or the X drops it.
describe('the ban sheet on a client record asks before a typed reason is dropped', () => {
    it('Esc asks and Keep holds the reason; the X asks again and Discard closes the sheet', async () => {
        render(<Console item={String(VEX)} />);
        const card = await record();
        fireEvent.click(within(card).getByRole('button', { name: 'Ban from this org' }));
        const panel = await screen.findByTestId('ban-panel');
        const dialog = panel.closest('dialog') as HTMLElement;
        const reason = within(panel).getByLabelText('Reason · shown to Vex');
        fireEvent.change(reason, { target: { value: 'Repeated griefing' } });
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
        expect(reason).toHaveValue('Repeated griefing');
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close' })); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        await waitFor(() => expect(screen.queryByTestId('ban-panel')).toBeNull());
    });
});

describe('People › Clients — the selection reaches past the page', () => {
    const bar = () => screen.getByRole('toolbar', { name: 'Selected clients' });
    const header = () => screen.getByRole('checkbox', { name: 'Select every client shown' });
    const nextPage = () => fireEvent.click(within(screen.getByRole('navigation', { name: 'Client pages' })).getByRole('button', { name: /Next/ }));

    it('the header adds this page to the selection, never replacing it; unticked, it takes only this page out', async () => {
        render(<Console />);
        await register();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Vex Grady' }));
        nextPage();
        await waitFor(() => expect(screen.getByRole('navigation', { name: 'Client pages' })).toHaveTextContent('Page 2 of 2'));
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('14 selected');
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('1 selected');
    });

    it('past the page the bar offers every client the filters leave, then Clear selection empties it', async () => {
        render(<Console />);
        await register();
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('25 selected');
        expect(screen.getByTestId('select-matching')).toHaveTextContent('All 25 on this page are selected.');
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 38 matching' }));
        expect(bar()).toHaveTextContent('38 selected');
        expect(screen.getByTestId('select-matching')).toHaveTextContent('All 38 matching are selected.');
        fireEvent.click(within(bar()).getByRole('button', { name: 'Clear selection' }));
        expect(screen.queryByRole('toolbar', { name: 'Selected clients' })).toBeNull();
    });

    it('"matching" is what the search and the filter leave: 34 for a search past the page, no line while they fit on it', async () => {
        render(<Console />);
        await register();
        // The 34 handles c210 to c243: more than a page, fewer than all 38.
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search clients' }), { target: { value: 'c2' } });
        await waitFor(() => expect(screen.getByRole('navigation', { name: 'Client pages' })).toHaveTextContent('34 clients'));
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('25 selected');
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 34 matching' }));
        expect(bar()).toHaveTextContent('34 selected');
        expect(screen.getByTestId('select-matching')).toHaveTextContent('All 34 matching are selected.');
        fireEvent.click(within(bar()).getByRole('button', { name: 'Clear selection' }));
        // Poor standing leaves 3, all on the page: the header takes them and no line offers more.
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search clients' }), { target: { value: '' } });
        fireEvent.click(within(screen.getByRole('group', { name: 'Filter clients by standing' })).getByRole('button', { name: /^Poor standing/ }));
        await waitFor(() => expect(bodyRows()).toHaveLength(3));
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('3 selected');
        expect(screen.queryByTestId('select-matching')).toBeNull();
    });
});

import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { CANVAS_NOW, OWNER_PERMISSIONS, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import {
    ALUKO, JIM, MIRA, OKONKWO, PEOPLE_MEMBERS, PEOPLE_OWNER_EXTRA, PEOPLE_RANKS, PEOPLE_ROLES, PEOPLE_SHIFTS, PEOPLE_UNITS, PEOPLE_USERS, SET, peopleRequests,
} from './fixtures/consolePeopleCanvas';
import { recordFor } from './fixtures/memberRecordPayload';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { RecordTab } from '../lib/addressable';
import { UserRole, type User } from '../types';
import { timeBudget } from './helpers/timeBudget';
import { CLIENT_CLEARANCE_WORDS } from '../lib/clearanceLapse';
import { openRosterWith } from '../components/views/admin/console/people/rosterState';

// =============================================================================
// People › Members and the member record, through the REAL console (AdminPanelView, its frame and registry, the
// real NavigationProvider) over the canvas org (tests/fixtures/consolePeopleCanvas.ts). Pinned here.
//   - the strip names the roster's own fault as a filter and capacity as a FACT — no tier, no Tiers, no last seen;
//   - units under their headers (the first open, Unassigned last); the filter row reads as a sentence with its count;
//   - a member is anyone NOT on the system Client ROLE ID — the role word is never read;
//   - the select boxes and each bulk action render on their own permission (hidden, never greyed); Demote sits apart;
//   - duty shows only when the org runs it and the board is readable (never "0 on duty" for "can't tell");
//   - A roster that could not be read — or whose Client role cannot be placed — is "Couldn't read this." + Try again.
//   - the record is THE record (MemberRecord) with the Manage tab only for a staff viewer, its place in the roster in
//     the bar; a client at a member address goes to their client record.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    reads: new Map<string, () => unknown>(),
    records: new Map<number, unknown>(),
    members: {} as Record<string, unknown>,
    data: {} as Record<string, unknown>,
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshRoster: vi.fn(async () => undefined),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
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
        getPersonnelRecord: async (id: number) => h.records.get(id) ?? null,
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
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ requestsMeta: { cap: 500, returned: 300, saturated: false, oldestIncludedAt: null } }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ warrants: [] }), useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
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
        openIssueEamModal: () => undefined, openReputationHistoryModal: () => undefined, setIsManageSpecializationsModalOpen: () => undefined,
        openAwardSingleCertModal: () => undefined, openAwardSingleCommendModal: () => undefined, openAddConductEntryModal: () => undefined,
        openGenericCaseFileModal: () => undefined, openSecurityVettingModal: () => undefined,
    }),
}));

// The first render loads the People area's lazy chunk: on a loaded machine it can take longer than vitest's 5 s.
vi.setConfig({ testTimeout: timeBudget(30_000) });

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

function Console({ page, item = null }: { page: ConsolePageId; item?: string | null }) {
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item, tab }: { page: ConsolePageId; item: string | null; tab?: RecordTab }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item, tab); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem, activeView } = useNavigation();
    return <span data-testid="where">{`${activeView}:${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;
const roster = () => screen.findByTestId('members-roster', undefined, { timeout: 20_000 });
const headers = () => screen.getAllByTestId('roster-unit-header');
const headNames = () => headers().map((x) => x.querySelector('h3')?.textContent?.trim());
/** The filter bar's live count ("41 of 412" while narrowed; only the order while not). */
const countLine = () => (document.querySelector('[data-filter-count]') as HTMLElement | null)?.textContent ?? '';
const pager = () => screen.getByRole('navigation', { name: 'Member pages' });
const next = () => fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));

function setMembers(over: Record<string, unknown> = {}) {
    h.members = {
        allUsers: PEOPLE_USERS, members: PEOPLE_MEMBERS, units: PEOPLE_UNITS, ranks: PEOPLE_RANKS, roles: PEOPLE_ROLES,
        clientRoleId: SET.client, rosterState: 'loaded', usersMeta: { cap: 1000, returned: 450, saturated: false, oldestIncludedAt: null },
        dutyMode: 'availability', dutyUnknown: false, shiftsWithheld: false,
        shiftFor: (id: number) => PEOPLE_SHIFTS.find((s) => s.userId === id) ?? null,
        refreshRoster: h.refreshRoster, securityClearances: [], limitingMarkers: [],
        updateUserRecord: vi.fn(async () => undefined), promoteUserToMember: vi.fn(async () => undefined), updateUserClearance: vi.fn(async () => undefined),
        revokeCertification: vi.fn(async () => undefined), revokeCommendation: vi.fn(async () => undefined),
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
        console_page_meta: () => pageMeta('people.members', 'admin:view:roster'),
    }));
    h.records = new Map([[MIRA, recordFor(MIRA, 'Mira Kovač')]]);
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.refreshRoster.mockClear();
    h.addToast.mockClear();
    h.confirm.mockClear();
    h.data = {
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: SET.client },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: h.rpc,
        refreshMainState: vi.fn(async () => undefined),
        refreshHR: vi.fn(async () => undefined),
        fetchUserDetail: async (id: number) => PEOPLE_USERS.find((u) => u.id === id) ?? null,
        hydratedServiceRequests: peopleRequests(),
    };
    setMembers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('People › Members — the strip, the filter bar and the page footer', () => {
    it('names the roster’s own fault as a filter, and capacity as a fact — no tier, no Tiers, no last seen', async () => {
        render(<Console page="people.members" />);
        const list = await roster();
        expect(screen.getByTestId('roster-no-unit')).toHaveTextContent('3 members have no unit');
        expect(screen.getByTestId('roster-capacity')).toHaveTextContent('412 of 500 members');
        expect(list.textContent).not.toMatch(/\btiers?\b|last seen|upgrade/i);
        expect(screen.queryByRole('columnheader', { name: /last seen/i })).toBeNull();
        // Not narrowed: the bar says only the order, the footer the whole.
        expect(countLine()).not.toMatch(/of 412/);
        expect(pager()).toHaveTextContent('412 members');

        fireEvent.click(within(screen.getByTestId('roster-no-unit')).getByRole('button', { name: 'Show them' }));
        expect(countLine()).toMatch(/3 of 412/);
        expect(within(screen.getByTestId('roster-filter')).getByRole('button', { name: /^Unit\s*No unit/ })).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(countLine()).not.toMatch(/of 412/);
        expect(screen.queryAllByRole('button', { name: 'Clear all' })).toHaveLength(0);
    });

    it('the banner assigns ALL the members with no unit, from page 1 (their head is on page 17); the list says its total once', async () => {
        render(<Console page="people.members" />);
        await roster();
        expect(pager()).toHaveTextContent('Page 1 of 17');
        fireEvent.click(within(screen.getByTestId('roster-no-unit')).getByRole('button', { name: 'Assign all to a unit' }));
        expect(screen.getByRole('toolbar', { name: 'Selected members' })).toHaveTextContent('3 selected');
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        // The total is the page footer's alone: no foot line under it saying it again.
        expect(screen.queryByTestId('roster-foot')).toBeNull();
        expect(screen.getByTestId('members-roster').textContent).not.toMatch(/\d+ units? · \d+ members/);
    });

    it('the filter row is the one filter bar: one search, Unit and Rank as round menus, On duty now as the quick row, no sentence', async () => {
        render(<Console page="people.members" />);
        await roster();
        const bar = within(screen.getByTestId('roster-filter')).getByRole('search', { name: 'Filter members' });
        expect(within(bar).getAllByRole('searchbox')).toHaveLength(1);
        expect(within(bar).getByRole('button', { name: /^Unit/ })).toHaveAttribute('aria-haspopup');
        expect(within(bar).getByRole('button', { name: /^Rank/ })).toHaveAttribute('aria-haspopup');
        expect(within(bar).getByRole('button', { name: /^On duty now/ })).toHaveAttribute('aria-pressed', 'false');
        expect(bar.textContent).not.toMatch(/^Showing/);
        // The view control is the bar's, never a pill: By unit / By name.
        expect(within(bar).getByRole('radio', { name: 'By unit' })).toHaveAttribute('aria-checked', 'true');
    });

    it('units sit under their headers, 25 rows a page: a unit that runs on heads the next page "continued"; the empty one says so; Unassigned last', async () => {
        render(<Console page="people.members" />);
        await roster();
        expect(headNames()).toEqual(['Rescue 3 · Medical']);
        expect(headers()[0]).toHaveTextContent('28 members · 9 on duty');
        expect(headers()[0]).not.toHaveTextContent('continued');
        expect(screen.getByText('Mira Kovač')).toBeInTheDocument();
        expect(pager()).toHaveTextContent('Page 1 of 17');
        next();
        await waitFor(() => expect(headNames()).toEqual(['Rescue 3 · Medical', 'Flight Ops']));
        expect(headers()[0]).toHaveTextContent('continued');
        expect(headers()[1]).not.toHaveTextContent('continued');
        for (let p = 3; p <= 17; p++) next();
        await waitFor(() => expect(pager()).toHaveTextContent('Page 17 of 17'));
        expect(headNames()).toEqual(['Logistics', 'Reserve', 'Unassigned personnel']);
        expect(headers()[0]).toHaveTextContent('continued');
        expect(headers()[1]).toHaveTextContent('no members');
    });

    it('Select unit checks the unit’s members on this page: the ones on screen to be seen and unchecked (1d)', async () => {
        render(<Console page="people.members" />);
        await roster();
        const header = (name: string) => headers().find((x) => x.textContent?.includes(name)) as HTMLElement;
        fireEvent.click(within(header('Rescue 3')).getByRole('button', { name: 'Select unit' }));
        expect(screen.getByRole('toolbar', { name: 'Selected members' })).toHaveTextContent('25 selected');
        next();
        await waitFor(() => expect(headNames()[0]).toBe('Rescue 3 · Medical'));
        fireEvent.click(within(header('Rescue 3')).getByRole('button', { name: 'Select unit' }));
        expect(screen.getByRole('toolbar', { name: 'Selected members' })).toHaveTextContent('28 selected');
    });

    it('the footnote says the roster is SEEN on admin:view:roster — a view permission changes nobody', async () => {
        render(<Console page="people.members" />);
        await roster();
        const foot = await screen.findByTestId('console-footnote');
        expect(foot).toHaveTextContent(/^You can see this because you hold admin:view:roster\./);
        expect(foot.textContent).not.toMatch(/can change/);
    });

    it('On duty now narrows to the live shifts — 41 of 412 — and a search finds a member on any page', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('button', { name: /^On duty now/ }));
        expect(countLine()).toMatch(/41 of 412/);
        fireEvent.click(screen.getByRole('button', { name: /^Everyone/ }));
        expect(countLine()).not.toMatch(/of 412/);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'marek' } });
        expect(countLine()).toMatch(/1 of 412/);
        expect(screen.getByText('V. Marek')).toBeInTheDocument();
    });

    it('By name is the bar\'s view: one list A to Z, no unit heads, the page footer the same', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('radio', { name: 'By name' }));
        expect(screen.queryAllByTestId('roster-unit-header')).toHaveLength(0);
        expect(countLine()).toMatch(/by name/i);
        expect(pager()).toHaveTextContent('Page 1 of 17');
    });
});

describe('People › Members — who is a member (the system Client ROLE ID, never the role word)', () => {
    it('someone on a member set with a client-sounding role word is a member; someone on the Client set is not', async () => {
        const wordy = { ...PEOPLE_MEMBERS[2], id: 9001, name: 'Wordy Client', rsiHandle: 'wordy', role: UserRole.Client, roleId: SET.member } as User;
        const quiet = { ...PEOPLE_MEMBERS[2], id: 9002, name: 'Quiet Payer', rsiHandle: 'quiet', role: UserRole.Member, roleId: SET.client } as User;
        setMembers({ allUsers: [...PEOPLE_USERS, wordy, quiet] });
        render(<Console page="people.members" />);
        await roster();
        expect(pager()).toHaveTextContent('413 members');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'wordy' } });
        expect(screen.getByText('Wordy Client')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'quiet' } });
        expect(screen.queryByText('Quiet Payer')).toBeNull();
        expect(screen.getByText('Nobody matches. Clear the filters to see everyone.')).toBeInTheDocument();
    });

    it('A departed member (on the Client role) is marked Departed under the roster, never counted in it, and opens their record here', async () => {
        const gone = { ...PEOPLE_MEMBERS[2], id: 9003, name: 'Gone Away', rsiHandle: 'gone', roleId: SET.client, departedAt: '2026-10-10T12:00:00Z' } as User;
        setMembers({ allUsers: [...PEOPLE_USERS, gone] });
        render(<Console page="people.members" />);
        await roster();
        expect(pager()).toHaveTextContent('412 members');
        const departed = screen.getByTestId('roster-departed');
        expect(departed).toHaveTextContent('Departed · 1');
        expect(within(departed).getByText('Gone Away')).toBeInTheDocument();
        expect(within(departed).getByText('Departed')).toHaveAttribute('data-status', 'Departed');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'zzz' } });
        expect(screen.queryByTestId('roster-departed')).toBeNull();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'gone' } });
        fireEvent.click(within(screen.getByTestId('roster-departed')).getByRole('button', { name: /Gone Away/ }));
        // Their record stays on Members (a departed member is not a client), never bounced to the Clients page.
        await waitFor(() => expect(where()).toBe('admin:people.members:9003'));
    });
});

describe('People › Members — every control on its own permission (hidden, never greyed)', () => {
    const toolbarButtons = () => within(screen.getByRole('toolbar', { name: 'Selected members' })).getAllByRole('button').map((b) => b.textContent?.trim());

    it('a roster reader with no action gets no select boxes at all', async () => {
        h.perms = new Set(['admin:view:roster']);
        render(<Console page="people.members" />);
        await roster();
        expect(screen.queryByRole('checkbox', { name: 'Select Mira Kovač' })).toBeNull();
        expect(screen.queryByRole('checkbox', { name: 'Select every member shown' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Select unit' })).toBeNull();
    });

    it.each([
        ['admin:user:update', ['Assign unit', 'Assign rank', 'Assign position']],
        ['admin:award:certification', ['Grant certification']],
        ['admin:award:commendation', ['Grant commendation']],
        ['admin:user:update_role', ['Change permission set', 'Demote to client']],
        ['admin:user:manage_clearance', ['Set clearance']],
    ])('%s alone offers exactly its own bulk actions', async (perm, actions) => {
        h.perms = new Set(['admin:view:roster', perm]);
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));
        expect(toolbarButtons()).toEqual([...actions, 'Clear']);
        for (const b of within(screen.getByRole('toolbar', { name: 'Selected members' })).getAllByRole('button')) expect(b).not.toBeDisabled();
    });

    it('the bulk bar counts the selection, keeps Demote apart, and Demote opens its dialog on the selected', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Dele Okafor' }));
        const bar = screen.getByRole('toolbar', { name: 'Selected members' });
        expect(bar).toHaveTextContent('2 selected');
        expect(toolbarButtons()).toEqual(['Assign unit', 'Assign rank', 'Assign position', 'Grant certification', 'Grant commendation', 'Change permission set', 'Demote to client', 'Clear']);
        fireEvent.click(within(bar).getByRole('button', { name: 'Demote to client' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Demote to Client');
        expect(dialog).toHaveTextContent('Their permission set becomes Client. Rank, unit and records stay.');
    });

    it('the bulk bar counts the members its act will reach — one made a client meanwhile drops out, and none left hides it', async () => {
        const { rerender } = render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Dele Okafor' }));
        expect(screen.getByRole('toolbar', { name: 'Selected members' })).toHaveTextContent('2 selected');
        // Another officer demotes Dele: the roster refreshes with Dele on the Client set.
        const asClient = (ids: number[]) => PEOPLE_USERS.map((u) => (ids.includes(u.id) ? { ...u, roleId: SET.client } : u));
        const dele = PEOPLE_USERS.find((u) => u.name === 'Dele Okafor') as User;
        const mira = PEOPLE_USERS.find((u) => u.name === 'Mira Kovač') as User;
        setMembers({ allUsers: asClient([dele.id]) });
        rerender(<Console page="people.members" />);
        await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Selected members' })).toHaveTextContent('1 selected'));
        setMembers({ allUsers: asClient([dele.id, mira.id]) });
        rerender(<Console page="people.members" />);
        await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selected members' })).toBeNull());
    });

    it('the viewer’s own row has no select box', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'halloran' } });
        expect(screen.getByText('Jim Halloran')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Select Jim Halloran' })).toBeNull();
    });

    it('Member capacity opens Platform › Member capacity', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(within(screen.getByTestId('roster-capacity')).getByRole('button', { name: 'Member capacity' }));
        await waitFor(() => expect(where()).toBe('admin:platform.capacity:'));
    });
});

describe('People › Members — duty is a reading only when there is one', () => {
    it('an org that runs no duty shows no duty column, no on-duty filter and no on-duty count', async () => {
        setMembers({ dutyMode: 'off' });
        render(<Console page="people.members" />);
        await roster();
        expect(screen.queryByRole('columnheader', { name: 'Duty' })).toBeNull();
        expect(screen.queryByRole('button', { name: /on duty now/i })).toBeNull();
        expect(headers()[0]).toHaveTextContent('28 members');
        expect(headers()[0].textContent).not.toMatch(/on duty/);
        expect(screen.queryByTestId('member-shift')).toBeNull();
    });

    it('a board that could not be read says so — never "0 on duty"', async () => {
        setMembers({ dutyUnknown: true });
        render(<Console page="people.members" />);
        await roster();
        expect(screen.getByText("Duty couldn't be read.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /on duty now/i })).toBeNull();
        expect(headers()[0].textContent).not.toMatch(/on duty/);
    });

    it('a live shift shows its word and when it ends', async () => {
        render(<Console page="people.members" />);
        await roster();
        expect(screen.getByRole('columnheader', { name: 'Duty' })).toBeInTheDocument();
        const shifts = screen.getAllByTestId('member-shift');
        expect(shifts.length).toBe(9);
        expect(shifts[0]).toHaveTextContent(/Available.*ends \d\d:\d\d/);
    });
});

describe('People › Members — honest results', () => {
    it('a roster that could not be read is "Couldn’t read this." with Try again — never an empty org', async () => {
        setMembers({ rosterState: 'missing', allUsers: [] });
        render(<Console page="people.members" />);
        const status = await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 });
        expect(screen.queryByTestId('members-roster')).toBeNull();
        expect(screen.queryByText(/Nobody is on the roster/)).toBeNull();
        fireEvent.click(within(status.closest('[data-console-unavailable]') as HTMLElement).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.refreshRoster).toHaveBeenCalledTimes(1));
    });

    it('a roster whose Client role cannot be placed is not drawn either (nobody could be told from a client)', async () => {
        setMembers({ clientRoleId: null });
        render(<Console page="people.members" />);
        expect(await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 })).toBeInTheDocument();
        expect(screen.queryByTestId('members-roster')).toBeNull();
    });

    it('a cut roster says where it stops', async () => {
        setMembers({ usersMeta: { cap: 1000, returned: 1000, saturated: true, oldestIncludedAt: null } });
        render(<Console page="people.members" />);
        await roster();
        expect(screen.getByText('The roster stops at 1,000 members. The first 1,000 are shown.')).toHaveAttribute('role', 'status');
    });
});

describe('The member record (1e)', () => {
    it('a row opens THE record at item=<id>, under People › Members › name, with its place in the roster', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByText('Mira Kovač'));
        await waitFor(() => expect(where()).toBe(`admin:people.members:${MIRA}`));
        expect(await screen.findByRole('heading', { level: 2, name: /Mira Kovač/ }, { timeout: 20_000 })).toBeInTheDocument();
        const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('listitem').map((li) => li.textContent);
        expect(crumbs).toEqual(['People', 'Members', 'Mira Kovač']);
        expect(screen.getByTestId('record-position')).toHaveTextContent('1 of 412 in Rescue 3 · Medical');
        expect(screen.getByRole('button', { name: 'Previous member' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Next member' }));
        await waitFor(() => expect(screen.getByTestId('record-position')).toHaveTextContent('2 of 412'));
        expect(where()).not.toBe(`admin:people.members:${MIRA}`);
        // One bar, the console's kit PageBar: its page crumb is the way back (the record draws no second crumb bar).
        expect(screen.getAllByRole('navigation', { name: 'Breadcrumb' })).toHaveLength(1);
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Members' }));
        await roster();
    });

    it('carries the Manage tab for a staff viewer — Demote and Ban among its consequences — and none for a reader', async () => {
        render(<Console page="people.members" item={String(MIRA)} />);
        await screen.findByRole('heading', { level: 2, name: /Mira Kovač/ }, { timeout: 20_000 });
        fireEvent.click(await screen.findByRole('tab', { name: 'Manage' }));
        const block = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="consequences"]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(within(block).getByRole('button', { name: 'Demote to client' })).toBeInTheDocument();
        expect(within(block).getByRole('button', { name: 'Ban from this org' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Adjust reputation|\bVIP\b/);
        cleanup();

        h.perms = new Set(['admin:view:roster']);
        render(<Console page="people.members" item={String(MIRA)} />);
        await screen.findByRole('heading', { level: 2, name: /Mira Kovač/ }, { timeout: 20_000 });
        expect(document.querySelector('[data-manage-block]')).toBeNull();
        // No Manage tab at all (hidden, never greyed), no column beside the record, and no Actions sheet to open.
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(document.querySelector('[data-member-record] aside, [data-member-record] [role="complementary"]')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
    });

    it('who is a client is the ROLE ID: the role word neither sends a member away nor keeps a client here', async () => {
        const wordy = { ...PEOPLE_MEMBERS[2], id: 9001, name: 'Wordy Client', rsiHandle: 'wordy', role: UserRole.Client, roleId: SET.member } as User;
        const quiet = { ...PEOPLE_MEMBERS[2], id: 9002, name: 'Quiet Payer', rsiHandle: 'quiet', role: UserRole.Member, roleId: SET.client } as User;
        setMembers({ allUsers: [...PEOPLE_USERS, wordy, quiet] });
        h.records.set(9001, recordFor(9001, 'Wordy Client'));
        render(<Console page="people.members" item="9001" />);
        await screen.findByRole('heading', { level: 2, name: /Wordy Client/ }, { timeout: 20_000 });
        expect(where()).toBe('admin:people.members:9001');
        cleanup();
        render(<Console page="people.members" item="9002" />);
        await waitFor(() => expect(where()).toBe('admin:people.clients:9002'));
    });

    it('a client opened at a member address goes to their client record — or back to the list without Clients', async () => {
        render(<Console page="people.members" item="201" />);
        await waitFor(() => expect(where()).toBe('admin:people.clients:201'));
        cleanup();
        h.perms = new Set(['admin:view:roster']);
        render(<Console page="people.members" item="201" />);
        await waitFor(() => expect(where()).toBe('admin:people.members:'));
    });

    it('the viewer’s own record shows no Demote or Ban (the server refuses both for self)', async () => {
        h.records.set(JIM, recordFor(JIM, 'Jim Halloran', { isSelf: true }));
        render(<Console page="people.members" item={String(JIM)} />);
        await screen.findByRole('heading', { level: 2, name: /Jim Halloran/ }, { timeout: 20_000 });
        // Manage is there (its other blocks are the viewer's to use on themselves) — just not these acts.
        fireEvent.click(await screen.findByRole('tab', { name: 'Manage' }));
        await waitFor(() => expect(document.querySelector('[data-manage-block]')).not.toBeNull());
        expect(screen.queryByRole('button', { name: 'Demote to client' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Ban from this org' })).toBeNull();
    });
});

// The console's record is THE record with its tabs; the tab rides the console's address (`&tab=service`,
// NavigationContext recordTab), and stepping to another member opens their Overview.
describe('The member record in tabs', () => {
    function TabProbe() {
        const { recordTab } = useNavigation();
        return <span data-testid="record-tab">{recordTab}</span>;
    }
    it('Overview, Service, Awards, then Manage (no Profile here); a tab chosen is the address\'s; Next member opens Overview', async () => {
        render(<NavigationProvider><Open page="people.members" item={String(MIRA)} /><AdminPanelView /><TabProbe /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: /Mira Kovač/ }, { timeout: 20_000 });
        const names = () => screen.getAllByRole('tab').map((t) => t.querySelector('span')?.textContent);
        await waitFor(() => expect(names()).toEqual(['Overview', 'Service', 'Awards', 'Manage']));
        expect(screen.getByRole('tablist', { name: 'Member record' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        await waitFor(() => expect(screen.getByTestId('record-tab')).toHaveTextContent('service'));
        expect(document.querySelector('[data-record-section="record-history"]')).not.toBeNull();
        // The staff tools are their own tab, never beside Service.
        expect(document.querySelector('[data-manage-block]')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Manage' }));
        await waitFor(() => expect(screen.getByTestId('record-tab')).toHaveTextContent('manage'));
        await waitFor(() => expect(document.querySelector('[data-manage-block]')).not.toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'Next member' }));
        await waitFor(() => expect(screen.getByTestId('record-tab')).toHaveTextContent('record'));
    });

    it('a reader addressed at `tab=manage` lands on Overview, the address corrected', async () => {
        h.perms = new Set(['admin:view:roster']);
        render(<NavigationProvider><Open page="people.members" item={String(MIRA)} tab="manage" /><AdminPanelView /><TabProbe /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: /Mira Kovač/ }, { timeout: 20_000 });
        await waitFor(() => expect(screen.getByTestId('record-tab')).toHaveTextContent('record'));
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
    });
});

describe('People › Members — the selection reaches past the page', () => {
    const bar = () => screen.getByRole('toolbar', { name: 'Selected members' });
    const header = () => screen.getByRole('checkbox', { name: 'Select every member shown' });

    it('the header ticks the page; past it the bar offers every match, then Clear selection empties it', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('25 selected');
        expect(screen.getByTestId('select-matching')).toHaveTextContent('All 25 on this page are selected.');
        // Every member the filters leave, on every page, the viewer's own row excepted (412 less Jim).
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 411 matching' }));
        expect(bar()).toHaveTextContent('411 selected');
        expect(screen.getByTestId('select-matching')).toHaveTextContent('All 411 matching are selected.');
        fireEvent.click(within(bar()).getByRole('button', { name: 'Clear selection' }));
        expect(screen.queryByRole('toolbar', { name: 'Selected members' })).toBeNull();
    });

    it('"matching" is what the filters leave: On duty now offers its 41, never the whole roster', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('button', { name: /^On duty now/ }));
        fireEvent.click(header());
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 41 matching' }));
        expect(bar()).toHaveTextContent('41 selected');
    });

    it('no line while the filters leave no more than the page', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(within(screen.getByTestId('roster-no-unit')).getByRole('button', { name: 'Show them' }));
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('3 selected');
        expect(screen.queryByTestId('select-matching')).toBeNull();
    });

    it('unticking the header takes only that page\'s rows out: the other pages keep theirs', async () => {
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(header());
        next();
        await waitFor(() => expect(pager()).toHaveTextContent('Page 2 of 17'));
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('50 selected');
        fireEvent.click(header());
        expect(bar()).toHaveTextContent('25 selected');
        expect(header()).not.toBeChecked();
    });
});

describe('People › Members — Set clearance for many', () => {
    const LEVELS = [{ id: 52, level: 3, name: 'Confidential' }, { id: 51, level: 2, name: 'Restricted' }, { id: 53, level: 4, name: 'Secret' }];
    const MARKERS = [{ id: 61, code: 'NOFORN', name: 'No foreign' }, { id: 62, code: 'ORCON', name: 'Originator controlled' }];
    const clearanceCalls = () => h.rpc.mock.calls.filter(([a]) => a === 'admin:bulk_update_user_clearances').map(([, p]) => p as Record<string, unknown>);
    const sends = () => clearanceCalls().filter((p) => p.check !== true);
    const checks = () => clearanceCalls().filter((p) => p.check === true);
    const openDialog = async (pick: () => void) => {
        render(<Console page="people.members" />);
        await roster();
        pick();
        fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected members' })).getByRole('button', { name: 'Set clearance' }));
        return screen.findByRole('dialog');
    };
    const pickMira = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));

    beforeEach(() => {
        h.perms = new Set(['admin:view:roster', 'admin:user:manage_clearance']);
        setMembers({ securityClearances: LEVELS, limitingMarkers: MARKERS });
    });

    it('sends every member selected 100 at a time, with the level, the markers and the reason, and says Updated N of M', async () => {
        let first = true;
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_update_user_clearances' || (payload as { check?: boolean }).check) return {};
            const n = (payload as { targetUserIds: number[] }).targetUserIds.length;
            // The server skips one (the granter's own row or a failed write) in the first send.
            const out = { updated: first ? n - 1 : n, total: n };
            first = false;
            return out;
        });
        const dialog = await openDialog(() => {
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
            fireEvent.click(screen.getByRole('button', { name: 'Select all 411 matching' }));
        });
        // The levels in order, after Leave unchanged and No clearance.
        const level = within(dialog).getByRole('combobox', { name: 'Level' });
        expect([...(level as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Leave unchanged', 'No clearance', 'L2 · Restricted', 'L3 · Confidential', 'L4 · Secret']);
        fireEvent.change(level, { target: { value: '52' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), { target: { value: '  Annual review  ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'NOFORN' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

        await waitFor(() => expect(sends()).toHaveLength(5), { timeout: timeBudget(5_000) });
        expect(sends().map((p) => (p.targetUserIds as number[]).length)).toEqual([100, 100, 100, 100, 11]);
        // Every send was checked first, with the same members and payload.
        expect(checks().map(({ check: _c, ...rest }) => rest)).toEqual(sends());
        const everyone = sends().flatMap((p) => p.targetUserIds as number[]);
        expect(new Set(everyone).size).toBe(411);
        expect(everyone).not.toContain(JIM);
        for (const p of sends()) {
            expect(p).toEqual(expect.objectContaining({ levelId: 52, markerIds: [61], markerMode: 'add', reason: 'Annual review' }));
        }
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Updated 410 of 411', expect.anything(), expect.any(String)));
    });

    it('Leave unchanged sends no level and no reason; Apply waits for a change; Replace with nothing picked clears the markers', async () => {
        h.rpc.mockResolvedValue({ updated: 1, total: 1 });
        const dialog = await openDialog(pickMira);
        expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled();
        expect(within(dialog).queryByRole('textbox', { name: 'Reason' })).toBeNull();
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Replace theirs' }));
        expect(within(dialog).getByTestId('bulk-clearance-clears')).toHaveTextContent('Clears their limiting markers.');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(sends()).toHaveLength(1));
        expect(sends()[0]).toEqual({ targetUserIds: [MIRA], markerIds: [], markerMode: 'replace' });
    });

    it('No clearance sends a null level (a removal), with no reason', async () => {
        h.rpc.mockResolvedValue({ updated: 1, total: 1 });
        const dialog = await openDialog(pickMira);
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Level' }), { target: { value: 'none' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(sends()).toHaveLength(1));
        expect(sends()[0]).toEqual({ targetUserIds: [MIRA], levelId: null, markerIds: [], markerMode: 'add' });
    });

    it('a refusal of the whole send is said inside the dialog, the form kept to change and send again', async () => {
        h.rpc.mockImplementation(async (action) => {
            if (action === 'admin:bulk_update_user_clearances') throw new Error(CLIENT_CLEARANCE_WORDS);
            return {};
        });
        const dialog = await openDialog(pickMira);
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Level' }), { target: { value: '53' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(CLIENT_CLEARANCE_WORDS);
        expect(within(dialog).getByRole('combobox', { name: 'Level' })).toHaveValue('53');
        expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeEnabled();
        expect(h.addToast).not.toHaveBeenCalled();
        // The form is back and so is the keyboard: on its first field, never the page.
        await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('combobox', { name: 'Level' })));
    });

    // A refusal that only a later send would meet is met by the check pass, before the first write; nothing is updated, the
    // words are said, the form is kept.
    it('every send is checked before the first write: a refusal in a later send writes nothing', async () => {
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_update_user_clearances') return {};
            const p = payload as { targetUserIds: number[]; check?: boolean };
            if (p.targetUserIds.length === 11) throw new Error(CLIENT_CLEARANCE_WORDS);
            return { updated: p.targetUserIds.length, total: p.targetUserIds.length };
        });
        const dialog = await openDialog(() => {
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
            fireEvent.click(screen.getByRole('button', { name: 'Select all 411 matching' }));
        });
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Level' }), { target: { value: '53' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Wing-wide' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
        expect(await within(dialog).findByRole('alert', {}, { timeout: timeBudget(5_000) })).toHaveTextContent(CLIENT_CLEARANCE_WORDS);
        expect(checks()).toHaveLength(5);
        expect(sends()).toEqual([]);
        expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeEnabled();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a send that fails after others went through says what was updated and how many were not sent, and reads the roster again', async () => {
        let n = 0;
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_update_user_clearances' || (payload as { check?: boolean }).check) return {};
            if (++n === 3) throw new Error('Failed to fetch');
            const k = (payload as { targetUserIds: number[] }).targetUserIds.length;
            return { updated: k, total: k };
        });
        const dialog = await openDialog(() => {
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
            fireEvent.click(screen.getByRole('button', { name: 'Select all 411 matching' }));
        });
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Level' }), { target: { value: '52' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(dialog).toHaveTextContent('Updated 200 of 411. 211 were not sent.'), { timeout: timeBudget(5_000) });
        expect(sends()).toHaveLength(3);
        // A wire failure after a send went through never says nothing was saved.
        expect(within(dialog).getByRole('alert')).toHaveTextContent('The next batch did not go through.');
        expect(dialog).not.toHaveTextContent('Not saved');
        // The roster is read again after the dialog speaks; under load that read can land later.
        await waitFor(() => expect(h.data.refreshMainState).toHaveBeenCalled(), { timeout: timeBudget(5_000) });
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('People › Members — Change permission set', () => {
    type SetRoleSend = { targetUserIds: number[]; roleId: number; check?: boolean };
    const calls = () => h.rpc.mock.calls.filter(([a]) => a === 'admin:bulk_set_role').map(([, p]) => p as SetRoleSend);
    const sends = () => calls().filter((p) => p.check !== true);
    const checks = () => calls().filter((p) => p.check === true);
    const bar = () => screen.getByRole('toolbar', { name: 'Selected members' });
    const facet = (name: RegExp) => fireEvent.click(within(screen.getByTestId('roster-filter')).getByRole('button', { name }));
    const choices = async () => (await screen.findAllByRole('menuitemradio')).map((i) => (i.textContent ?? '').replace(/\s+/g, ' ').trim());
    const openDialog = async () => {
        fireEvent.click(within(bar()).getByRole('button', { name: 'Change permission set' }));
        return screen.findByRole('dialog');
    };

    beforeEach(() => {
        h.perms = new Set(['admin:view:roster', 'admin:user:update_role']);
    });

    it('the Permission set filter lists the member sets only, each counted with the other filters, and narrows the roster', async () => {
        render(<Console page="people.members" />);
        await roster();
        facet(/^Permission set/);
        const sets = (await choices()).filter((t) => !/^Any/.test(t));
        expect(sets.some((t) => /^Client/.test(t))).toBe(false);
        expect(sets.map((t) => t.replace(/\s*\d[\d,]*$/, ''))).toEqual(['Admin', 'Comms Officer', 'Deputy', 'Dispatcher', 'Member']);
        expect(sets.map((t) => Number(/(\d[\d,]*)$/.exec(t)?.[1].replace(',', '')))).toEqual([1, 1, 2, 1, 407]);
        fireEvent.click(screen.getByRole('menuitemradio', { name: /^Deputy/ }));
        await waitFor(() => expect(screen.queryByText('Mira Kovač')).toBeNull());
        expect(screen.getByText('R. Okonkwo')).toBeInTheDocument();
        expect(screen.getByText('T. Aluko')).toBeInTheDocument();
        // And it counts with them: a search for "okonkwo" leaves Ana (Comms Officer) and R. Okonkwo (Deputy), one each.
        facet(/^Permission set/);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Any/ }));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'okonkwo' } });
        facet(/^Permission set/);
        const narrowed = (await choices()).filter((t) => !/^Any/.test(t)).map((t) => Number(/(\d[\d,]*)$/.exec(t)?.[1].replace(',', '') ?? 0));
        expect(narrowed).toEqual([0, 1, 1, 0, 0]);
        fireEvent.click(screen.getByRole('menuitemradio', { name: /^Deputy/ }));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: '' } });
        await waitFor(() => expect(screen.getByText('T. Aluko')).toBeInTheDocument());
        // The other facets count with it: Unit now counts Deputy's two, both in one unit, every other unit none.
        facet(/^Unit/);
        const counts = (await choices()).filter((t) => !/^Any/.test(t)).map((t) => Number(/(\d[\d,]*)$/.exec(t)?.[1].replace(',', '') ?? 0));
        expect(counts.filter((c) => c > 0)).toEqual([2]);
    });

    it('moves the selected to another set, the dialog listing member sets only, and says Moved N of M', async () => {
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_set_role') return {};
            const n = (payload as { targetUserIds: number[] }).targetUserIds.length;
            return { updated: n, total: n, skipped: 0 };
        });
        render(<Console page="people.members" />);
        await roster();
        facet(/^Permission set/);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Deputy/ }));
        await waitFor(() => expect(screen.queryByText('Mira Kovač')).toBeNull());
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
        expect(bar()).toHaveTextContent('2 selected');
        const dialog = await openDialog();
        const select = within(dialog).getByRole('combobox', { name: 'Permission set' });
        expect([...(select as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Choose a set', 'Admin', 'Comms Officer', 'Deputy', 'Dispatcher', 'Member']);
        expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled();
        fireEvent.change(select, { target: { value: String(SET.deputy) } });
        expect(dialog).toHaveTextContent('2 already hold Deputy.');
        fireEvent.change(select, { target: { value: String(SET.comms) } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move 2 to Comms Officer' }));
        await waitFor(() => expect(sends()).toHaveLength(1));
        expect(sends()[0].roleId).toBe(SET.comms);
        expect([...sends()[0].targetUserIds].sort()).toEqual([OKONKWO, ALUKO].sort());
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Moved 2 of 2', expect.anything(), expect.any(String)));
    });

    it('sends every member selected 25 at a time, never the viewer, and counts what the server moved', async () => {
        let first = true;
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_set_role') return {};
            const n = (payload as { targetUserIds: number[] }).targetUserIds.length;
            if ((payload as SetRoleSend).check === true) return { updated: 0, total: n, skipped: 0, checked: true };
            // One in the first send was already on the set: the server moved the rest.
            const out = { updated: first ? n - 1 : n, total: n };
            first = false;
            return out;
        });
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 411 matching' }));
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Permission set' }), { target: { value: String(SET.member) } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move 411 to Member' }));
        await waitFor(() => expect(sends()).toHaveLength(17), { timeout: timeBudget(10_000) });
        expect(sends().map((p) => p.targetUserIds.length)).toEqual([...Array(16).fill(25), 11]);
        const everyone = sends().flatMap((p) => p.targetUserIds);
        expect(new Set(everyone).size).toBe(411);
        expect(everyone).not.toContain(JIM);
        // Every member was checked, 100 a call, before the first write.
        expect(checks().map((p) => p.targetUserIds.length)).toEqual([100, 100, 100, 100, 11]);
        expect(new Set(checks().flatMap((p) => p.targetUserIds))).toEqual(new Set(everyone));
        expect(calls().findIndex((p) => p.check !== true)).toBe(5);
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Moved 410 of 411', expect.anything(), expect.any(String)));
    });

    it('a refusal the second check finds moves nobody: no write at all, the form kept, the keyboard on the set', async () => {
        const words = "You can't change the role of someone at or above your own level.";
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_set_role') return {};
            const p = payload as SetRoleSend;
            if (p.check === true && checks().length === 2) throw new Error(words);
            return { updated: p.check ? 0 : p.targetUserIds.length, total: p.targetUserIds.length };
        });
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 411 matching' }));
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Permission set' }), { target: { value: String(SET.member) } });
        // Pressed as a keyboard user would: focus on Move, which is busy while the checks run.
        const move = within(dialog).getByRole('button', { name: 'Move 411 to Member' });
        move.focus();
        fireEvent.click(move);
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
        expect(checks()).toHaveLength(2);
        expect(sends()).toHaveLength(0);
        const select = within(dialog).getByRole('combobox', { name: 'Permission set' });
        expect(select).toHaveValue(String(SET.member));
        expect(within(dialog).getByRole('button', { name: 'Move 411 to Member' })).toBeEnabled();
        await waitFor(() => expect(document.activeElement).toBe(select));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a send refused after another went through (a change meanwhile) says Moved N of M and how many were not sent, then reads the roster again', async () => {
        const words = 'Some of them are clients. Clients become members through Promote to member.';
        h.rpc.mockImplementation(async (action, payload) => {
            if (action !== 'admin:bulk_set_role') return {};
            const p = payload as SetRoleSend;
            if (p.check !== true && sends().length === 2) throw new Error(words);
            return { updated: p.check ? 0 : p.targetUserIds.length, total: p.targetUserIds.length };
        });
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every member shown' }));
        fireEvent.click(within(bar()).getByRole('button', { name: 'Select all 411 matching' }));
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Permission set' }), { target: { value: String(SET.member) } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move 411 to Member' }));
        await waitFor(() => expect(dialog).toHaveTextContent('Moved 25 of 411. 386 were not sent.'), { timeout: timeBudget(5_000) });
        expect(sends()).toHaveLength(2);
        expect(within(dialog).getByRole('alert')).toHaveTextContent(words);
        expect(dialog).not.toHaveTextContent('Nothing was changed');
        // The roster is read again after the dialog speaks; under load that read can land later.
        await waitFor(() => expect(h.data.refreshMainState).toHaveBeenCalled(), { timeout: timeBudget(5_000) });
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a refusal of the whole send is said inside the dialog, the form kept to change and send again, no toast', async () => {
        const words = "You can't change the role of someone at or above your own level.";
        h.rpc.mockImplementation(async (action) => {
            if (action === 'admin:bulk_set_role') throw new Error(words);
            return {};
        });
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Permission set' }), { target: { value: String(SET.member) } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move 1 to Member' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
        expect(within(dialog).getByRole('combobox', { name: 'Permission set' })).toHaveValue(String(SET.member));
        expect(within(dialog).getByRole('button', { name: 'Move 1 to Member' })).toBeEnabled();
        expect(h.addToast).not.toHaveBeenCalled();
        // The check refused it: nothing was written.
        expect(sends()).toHaveLength(0);
    });

    it('a first write refused after its check passed (a change meanwhile) keeps the form, the keyboard back on the set', async () => {
        const words = "You can't change the role of someone at or above your own level.";
        h.rpc.mockImplementation(async (action, payload) => {
            if (action === 'admin:bulk_set_role' && (payload as SetRoleSend).check !== true) throw new Error(words);
            return {};
        });
        render(<Console page="people.members" />);
        await roster();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mira Kovač' }));
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Permission set' }), { target: { value: String(SET.member) } });
        const move = within(dialog).getByRole('button', { name: 'Move 1 to Member' });
        move.focus();
        fireEvent.click(move);
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
        expect(sends()).toHaveLength(1);
        await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('combobox', { name: 'Permission set' })));
        expect(h.data.refreshMainState).not.toHaveBeenCalled();
    });

    it("a held set's way out opens Members filtered by that set, once", async () => {
        openRosterWith({ set: SET.deputy });
        render(<Console page="people.members" />);
        await roster();
        expect(screen.getByText('R. Okonkwo')).toBeInTheDocument();
        expect(screen.queryByText('Mira Kovač')).toBeNull();
        cleanup();
        render(<Console page="people.members" />);
        await roster();
        expect(screen.getByText('Mira Kovač')).toBeInTheDocument();
    });
});

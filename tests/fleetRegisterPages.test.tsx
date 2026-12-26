import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Hulls (one paged list, grouped), the command groups (Hulls grouped by Command group) and Setup › Berths
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - a Client never reaches Fleet (nothing is read for them); Setup is fleet:manage's alone;
//   - the command reading's controls (Create group, each group's and hull's menu, drag) are fleet:manage's, absent
//     without it (hidden, never greyed); a fleet:view member reads the same tree with none of them;
//   - a private hull is never a row: counted per capability and per group as a withheld line, never per owner or berth;
//   - every reorder, reparent and placement by keyboard makes the same calls as the drag;
//   - Each block that failed says so (the funnel, the hulls, the groups, the berths), never a zero; bookings unread
//     call nothing "Clear".
//   - a berth over capacity warns and saves; a delete names the count the server checks.

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: 'hulls' as string | null,
    query: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
    confirm: vi.fn(async () => true),
    members: [] as Array<Record<string, unknown>>,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.members, members: h.members }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const moves = await import('../components/views/fleet/groups/groupMoves');
const list = await import('../components/views/fleet/fleetList/listModel');
const berthModel = await import('../components/views/fleet/setup/berthModel');

const model = (role: string, size = 'Small') => ({ id: 1, name: `${role} model`, manufacturer: role === 'Medical' ? 'Drake' : 'RSI', role, career: null, size, crewMin: 2, crewMax: 3, cargoCapacity: 0, imageUrl: null });
const CAP: Record<string, string> = { Medical: 'medical', Exploration: 'search_recovery', Cargo: 'transport_salvage' };
const hull = (id: number, name: string | null, role: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model(role), name, claimLevel: 'pledged',
    condition: 'flyable', berthId: 7, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false, capability: CAP[role] ?? 'other',
    size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const ROWS = [
    hull(10, 'MERCY', 'Medical', { lentOut: true }),
    hull(11, 'PISCES', 'Medical'),
    hull(12, 'ALBATROSS', 'Exploration'),
    hull(13, 'LONG WATCH', 'Exploration', { condition: 'needs_work', ownerId: 5, owner: { id: 5, name: 'Dee Okonkwo', avatarUrl: null } }),
    hull(14, 'OXEN', 'Cargo', { orgOwned: true, ownerId: null, owner: null, claimLevel: 'loanable', berthId: null }),
];
const funnel = (over: Record<string, unknown> = {}) => ({
    status: 'ok', onPaper: 9, shared: 5, keptPrivate: 4, flyableNow: 2, needWork: 1, bookedNow: 1, lent: 1, crewableTonight: 'not_assessed',
    exclusions: { archived: 2, departedOrClient: 0 }, bookedNowIds: [12], ...over,
});
const register = (rows: unknown[] = ROWS, over: Record<string, unknown> = {}) => ({
    hulls: { status: 'ok', rows, hullsMeta: { cap: 10000, returned: rows.length, saturated: false, oldestIncludedAt: null } },
    funnel: funnel(),
    privateByCapability: { status: 'ok', counts: { medical: 3, search_recovery: 1 } },
    ...over,
});
const BERTHS = {
    berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: 11, site: { name: 'Area18', path: 'Stanton > ArcCorp > Area18' }, maxSize: 'large', capacity: 8, storageOnly: false, sortOrder: 10, occupants: 6 }] },
    unplaced: { status: 'ok', count: 1 },
};
const placed = (id: number, assignmentId: number) => ({ assignmentId, hull: ROWS.find((r) => r.id === id) });
const G = (id: number, name: string, parentId: number | null, sortOrder: number, hulls: Array<ReturnType<typeof placed>>, withheld = 0) =>
    ({ id, name, type: 'Squadron', parentId, commanderId: null, description: null, icon: null, sortOrder, hulls, withheld });
const GROUPS = () => ({
    groups: { status: 'ok', rows: [
        G(1, 'Rescue Wing', null, 10, []),
        G(2, 'Search Squadron', 1, 10, [placed(12, 201), placed(13, 202)]),
        G(3, 'Medical Flight', 1, 20, [placed(10, 301), placed(11, 302)], 2),
        G(4, 'Escort Flight', 1, 30, []),
    ] },
    unplaced: { status: 'ok', count: 1 },
});

/**
 * A reading is the list's Group by, carried by the address (`by=`). `group` is the chain of command itself; for fleet
 * staff Setup's Command groups tab (`tab=groups`), where it is edited; for anyone else it opens in place from the line
 * above the Hulls list grouped by command group, to read.
 */
async function show(reading: string | null = 'capability') {
    window.localStorage.clear();
    const staffTree = reading === 'group' && h.perms.has('fleet:manage');
    if (staffTree) { h.page = 'setup'; h.query = { tab: 'groups' }; }
    else if (reading === 'group') { h.page = 'hulls'; h.query = { by: 'command' }; }
    else if (reading && reading !== 'capability') h.query = { ...h.query, by: reading === 'group' ? 'command' : reading };
    const view = render(<FleetManagerView />);
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    if (reading === 'group' && !staffTree) {
        fireEvent.click(screen.getByTestId('hulls-command-tree'));
        for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    }
    return view;
}
async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); }
const asOfficer = () => { h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 }; h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']); };
const asMember = () => { h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 }; h.perms = new Set(['fleet:manage_own', 'fleet:view']); };
const calls = () => h.rpc.mock.calls.map(([action, payload]) => ({ action, payload }));
const dt = () => ({ dataTransfer: { setData: () => undefined, effectAllowed: 'move' } });

beforeEach(() => {
    asOfficer();
    h.page = 'hulls';
    h.query = {};
    h.openFleet.mockReset();
    h.replaceFleet.mockReset();
    h.subsets = { fleet_register: register(), fleet_berths: BERTHS, fleet_groups: GROUPS() };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.confirm.mockClear();
    h.members = [];
});

describe('who reaches the officer\'s register', () => {
    it('a Client never reaches Fleet or Setup, even holding every fleet permission, and nothing is read', async () => {
        h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
        for (const page of ['hulls', 'setup']) {
            h.page = page;
            await show();
            expect(screen.getByTestId('fleet-refused')).toBeInTheDocument();
            expect(screen.queryByTestId('fleet-page-hulls')).toBeNull();
            expect(screen.queryByTestId('fleet-page-setup')).toBeNull();
            cleanup();
        }
        expect(h.reads).toEqual([]);
    });

    it('Setup is fleet:manage\'s: a member asking for it lands on their landing and never reads the berths page', async () => {
        asMember();
        h.page = 'setup';
        await show();
        expect(screen.queryByTestId('fleet-page-setup')).toBeNull();
        expect(h.replaceFleet).toHaveBeenCalledWith('hangar', null);
    });
});

describe('Hulls: one paged list, its groups and what it leaves out', () => {
    const groupOf = (key: string) => document.querySelector(`[data-hull-group="${key}"]`) as HTMLElement;

    it('the foot states what the list leaves out (the funnel\'s figures), in plain words; the header states the totals', async () => {
        await show();
        const f = screen.getByTestId('hulls-foot');
        expect(f).toHaveTextContent('Hulls on record: 9');
        expect(f).toHaveTextContent('4 kept private, never listed');
        expect(f).toHaveTextContent('2 retired not counted');
        expect(f).not.toHaveTextContent('on paper');
        expect(f).not.toHaveTextContent(/crew/i);
        // The header's meta: on record and shared, from the same read.
        expect(document.querySelector('[data-module-meta]')).toHaveTextContent('9 hulls · 5 shared');
        // The count is the bar's alone; the order is the pager's (officers read worst first), never a control-like word.
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent(/^5 hulls$/);
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('worst first');
        expect(screen.getByTestId('hulls-group-by')).toHaveTextContent('Group byCapability');
    });

    it('By capability: each group leads with how many are clear now; private hulls are a withheld line, never a row', async () => {
        const own = hull(99, 'HIDDEN', 'Medical', { claimLevel: 'private', mine: true });
        h.subsets.fleet_register = register([...ROWS, own]);
        await show();
        expect(screen.queryByText('HIDDEN')).toBeNull();
        const medical = groupOf('medical');
        expect(within(medical).getByRole('heading', { level: 3 })).toHaveTextContent('Medical5 hulls');
        expect(medical.querySelector('[data-clear]')).toHaveTextContent('1 clear now');
        expect(medical.querySelector('[data-withheld="3"]')).toHaveTextContent('3 medical hulls kept private · counted in the 5');
        // Booked now is not clear: ALBATROSS reads Booked, and the booking is live (the kit's live dot).
        expect(document.querySelector('[data-hull-row="12"]')).toHaveTextContent('Booked');
        expect(document.querySelector('[data-hull-row="12"] [data-live]')).not.toBeNull();
    });

    it('By berth and By owner never count a private hull in a group (it would place it or name its owner)', async () => {
        for (const reading of ['berth', 'owner']) {
            await show(reading);
            expect(document.querySelectorAll('[data-withheld]')).toHaveLength(0);
            expect(screen.getByTestId('hulls-list')).toHaveAttribute('data-by', reading);
            cleanup();
        }
        await show('berth');
        expect(groupOf('b-7')).toHaveTextContent('Area18 · Hangar A');
        expect(groupOf('b-none')).toHaveTextContent('Somewhere else');
        expect(document.querySelector('[data-hull-row="10"]')).toHaveTextContent('Lent out');
        // Under its own berth's head a row never repeats the berth.
        expect(document.querySelector('[data-hull-row="11"]')).not.toHaveTextContent('Hangar A');
    });

    it('grouped by command group the list keeps its bar and its pages; Not in a group counts its own rows; the chain opens from the line above', async () => {
        await show('command');
        expect(screen.getByRole('searchbox', { name: 'Search hulls, owners, makers' })).toBeInTheDocument();
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('5 hulls');
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toBeInTheDocument();
        const loose = groupOf('g-none');
        expect(loose.querySelector('h3')).toHaveTextContent('Not in a group1 hull');
        expect(loose.querySelectorAll('[data-hull-row]')).toHaveLength(1);
        expect(groupOf('g-3').querySelector('h3')).toHaveTextContent('Rescue Wing › Medical Flight4 hulls');
        expect(groupOf('g-3').querySelector('[data-withheld="2"]')).toHaveTextContent('2 hulls kept private · counted in the 4');
        expect(screen.queryByTestId('group-create')).toBeNull();
        // Fleet staff arrange the chain on Setup's Command groups tab, never on Hulls.
        expect(screen.getByTestId('hulls-command-tree')).toHaveTextContent('Arrange the chain of command');
        fireEvent.click(screen.getByTestId('hulls-command-tree'));
        await flush();
        expect(h.openFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        expect(screen.queryByTestId('group-create')).toBeNull();
        cleanup();
        // A member reads the chain in place, with nothing to arrange, and goes back to the list.
        asMember();
        await show('command');
        expect(screen.getByTestId('hulls-command-tree')).toHaveTextContent('See the chain of command');
        fireEvent.click(screen.getByTestId('hulls-command-tree'));
        await flush();
        expect(screen.getByTestId('groups-loose')).toHaveTextContent('Not in a group · 1 hull');
        expect(screen.queryByTestId('group-create')).toBeNull();
        fireEvent.click(screen.getByTestId('hulls-command-list'));
        await flush();
        expect(screen.getByTestId('hulls-list')).toHaveAttribute('data-by', 'command');
    });

    it('each row opens its hull\'s record', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: /PISCES/ }));
        expect(h.openFleet).toHaveBeenCalledWith(null, 11);
    });

    it('a filter narrows the rows and leaves out per-group private counts (they cannot be filtered); each filter rides the address', async () => {
        h.query = { maker: 'Drake' };
        await show();
        expect(screen.queryByText('ALBATROSS')).toBeNull();
        expect(screen.getByText('PISCES')).toBeInTheDocument();
        expect(document.querySelectorAll('[data-withheld]')).toHaveLength(0);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search hulls, owners, makers' }), { target: { value: 'zzz' } });
        expect(h.replaceFleet).toHaveBeenLastCalledWith('hulls', null, { maker: 'Drake', q: 'zzz' });
        cleanup();
        h.query = { q: 'zzz' };
        await show();
        expect(screen.getByTestId('hulls-no-match')).toHaveTextContent('No hull matches.');
        fireEvent.click(within(screen.getByTestId('hulls-no-match')).getByRole('button', { name: 'Clear the filters' }));
        expect(h.replaceFleet).toHaveBeenLastCalledWith('hulls', null, {});
    });

    it('A failed register says so; a failed funnel says so beside the rows; unread bookings call nothing Clear', async () => {
        h.subsets.fleet_register = 500;
        await show();
        expect(screen.getByTestId('hulls-unavailable')).toHaveTextContent("Couldn't read the hulls.");
        expect(screen.queryByText(/^0$/)).toBeNull();
        cleanup();
        h.subsets.fleet_register = register(ROWS, { funnel: { status: 'unavailable' } });
        await show();
        const list = screen.getByTestId('hulls-list');
        expect(document.querySelector('[data-hull-row="11"]')).toHaveTextContent('Flyable');
        expect(within(list).queryByText('Clear')).toBeNull();
        expect(document.querySelector('[data-clear="unknown"]')).toHaveTextContent('Not loaded');
        expect(screen.getByTestId('fleet-funnel-unavailable')).toHaveTextContent("Couldn't read the fleet's figures.");
        expect(screen.getByTestId('hulls-foot')).not.toHaveTextContent('on record');
        // Clear and Booked carry no count (never "Clear 0"), and asking for them says the bookings are unread.
        const pill = (word: string) => screen.getAllByRole('button').find((b) => b.textContent?.startsWith(word.toUpperCase()) || b.textContent?.startsWith(word));
        expect(pill('Clear')?.textContent).not.toMatch(/\d/);
        expect(pill('Booked')?.textContent).not.toMatch(/\d/);
        expect(pill('Lent')?.textContent).toMatch(/1/);
        cleanup();
        h.query = { state: 'clear' };
        await show();
        expect(screen.getByTestId('hulls-booked-unavailable')).toHaveTextContent("Couldn't read who is booked right now.");
        expect(screen.queryByTestId('hulls-no-match')).toBeNull();
        cleanup();
        // Nothing listed and the private count unread: never "No hulls registered yet".
        h.query = {};
        h.subsets.fleet_register = register([], { funnel: { status: 'unavailable' } });
        await show();
        expect(screen.getByTestId('hulls-figures-unavailable')).toHaveTextContent("Couldn't read the fleet's figures.");
        expect(screen.queryByTestId('hulls-empty')).toBeNull();
    });

    it('signature touch 06: nothing registered draws the hangar, and Register a hull only for who may register one', async () => {
        h.subsets.fleet_register = register([], { funnel: funnel({ keptPrivate: 0 }), privateByCapability: { status: 'ok', counts: {} } });
        await show();
        const empty = screen.getByTestId('hulls-empty');
        expect(empty).toHaveTextContent('No hulls registered yet.');
        expect(empty.querySelector('[data-empty-drawing="hangar"]')).not.toBeNull();
        expect(within(empty).getByRole('button', { name: 'Register a hull' })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['fleet:view']);
        await show();
        expect(screen.getByTestId('hulls-empty').querySelector('[data-empty-drawing="hangar"]')).not.toBeNull();
        expect(within(screen.getByTestId('hulls-empty')).queryByRole('button', { name: 'Register a hull' })).toBeNull();
    });
});

describe('Command groups (1m; Hulls grouped by Command group): the command reading', () => {
    it('fleet staff: Create group, a menu on every group and hull, and drag; a member reads the same tree with none of them', async () => {
        await show('group');
        expect(screen.getByTestId('group-create')).toBeInTheDocument();
        expect(screen.getByTestId('group-menu-2')).toBeInTheDocument();
        expect(screen.getByTestId('hull-menu-12')).toBeInTheDocument();
        expect(document.querySelector('[data-hull-line="12"]')).toHaveAttribute('draggable', 'true');
        expect(screen.getByTestId('place-14')).toBeInTheDocument();
        cleanup();
        asMember();
        await show('group');
        expect(screen.getByText('Search Squadron')).toBeInTheDocument();
        expect(screen.queryByTestId('group-create')).toBeNull();
        expect(screen.queryByTestId('group-menu-2')).toBeNull();
        expect(screen.queryByTestId('hull-menu-12')).toBeNull();
        expect(screen.queryByTestId('place-14')).toBeNull();
        expect(document.querySelector('[data-hull-line="12"]')).not.toHaveAttribute('draggable');
        expect(screen.queryByRole('button', { name: /actions/ })).toBeNull();
    });

    it('a group with nothing in it says so; private placements are a withheld line in the group, counted', async () => {
        await show('group');
        const escort = document.querySelector('[data-group-id="4"]') as HTMLElement;
        expect(escort.querySelector('[data-group-state="empty"]')).toHaveTextContent('No hulls');
        const medical = document.querySelector('[data-group-id="3"]') as HTMLElement;
        expect(medical.querySelector('[data-withheld="2"]')).toHaveTextContent('2 hulls kept private · counted in the 4');
        expect(screen.getByTestId('groups-loose')).toHaveTextContent('Not in a group · 1 hull');
    });

    it('Move up equals dropping the group on the one above; Move under… equals dropping it into that group', async () => {
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-3'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
        await flush();
        const keyboard = calls();
        expect(keyboard).toEqual([{ action: 'fleet:reorder_groups', payload: { orderedIds: [3, 2, 4] } }]);
        expect(moves.planGroupDrop((GROUPS().groups.rows as never[]).map(moves.toMove), 3, 2, 'before')).toEqual(keyboard);

        h.rpc.mockClear();
        fireEvent.click(screen.getByTestId('group-menu-4'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move under…' }));
        fireEvent.change(screen.getByTestId('pick-group'), { target: { value: '2' } });
        fireEvent.click(screen.getByTestId('pick-group-save'));
        await flush();
        const viaMenu = calls();
        h.rpc.mockClear();
        // The drag: Escort Flight's head dropped on Search Squadron's head (jsdom has no geometry: a drop lands inside).
        const head = (id: number) => (document.querySelector(`[data-group-id="${id}"]`) as HTMLElement).querySelector('header') as HTMLElement;
        fireEvent.dragStart(head(4), dt());
        fireEvent.dragOver(head(2), dt());
        fireEvent.drop(head(2), dt());
        await flush();
        expect(viaMenu).toEqual([{ action: 'fleet:reparent_group', payload: { groupId: 4, newParentId: 2, newSortOrder: 10 } }]);
        expect(calls()).toEqual(viaMenu);
    });

    it('a hull: Move up equals the drag onto the hull above; Move to group… equals the drag onto that group; Place in… equals the drag of a loose hull', async () => {
        await show('group');
        const line = (id: number) => document.querySelector(`[data-hull-line="${id}"]`) as HTMLElement;
        fireEvent.click(screen.getByTestId('hull-menu-13'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
        await flush();
        const keyboard = calls();
        expect(keyboard).toEqual([{ action: 'fleet:reorder_group_ships', payload: { fleetGroupId: 2, orderedAssignmentIds: [202, 201] } }]);
        h.rpc.mockClear();
        fireEvent.dragStart(line(13), dt());
        fireEvent.dragOver(line(12), dt());
        fireEvent.drop(line(12), dt());
        await flush();
        expect(calls()).toEqual(keyboard);

        h.rpc.mockClear();
        fireEvent.click(screen.getByTestId('hull-menu-12'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move to group…' }));
        fireEvent.change(screen.getByTestId('pick-group'), { target: { value: '4' } });
        fireEvent.click(screen.getByTestId('pick-group-save'));
        await flush();
        const viaMenu = calls();
        // Placed first, then taken out: a refused placement never loses the one it had.
        expect(viaMenu).toEqual([
            { action: 'fleet:assign_ship', payload: { fleetGroupId: 4, userShipId: 12 } },
            { action: 'fleet:unassign_ship', payload: { fleetGroupId: 2, userShipId: 12 } },
        ]);
        h.rpc.mockClear();
        const head = (id: number) => (document.querySelector(`[data-group-id="${id}"]`) as HTMLElement).querySelector('header') as HTMLElement;
        fireEvent.dragStart(line(12), dt());
        fireEvent.dragOver(head(4), dt());
        fireEvent.drop(head(4), dt());
        await flush();
        expect(calls()).toEqual(viaMenu);

        h.rpc.mockClear();
        fireEvent.click(screen.getByTestId('place-14'));
        fireEvent.change(screen.getByTestId('pick-group'), { target: { value: '3' } });
        fireEvent.click(screen.getByTestId('pick-group-save'));
        await flush();
        const placeMenu = calls();
        expect(placeMenu).toEqual([{ action: 'fleet:assign_ship', payload: { fleetGroupId: 3, userShipId: 14 } }]);
        h.rpc.mockClear();
        fireEvent.dragStart(document.querySelector('[data-loose-hull="14"]') as HTMLElement, dt());
        fireEvent.dragOver(head(3), dt());
        fireEvent.drop(head(3), dt());
        await flush();
        expect(calls()).toEqual(placeMenu);
    });

    it('the commander picker never offers a Client (by the Client ROLE ID)', async () => {
        h.members = [{ id: 5, name: 'Dee Okonkwo', roleId: 4 }, { id: 77, name: 'A client', roleId: 9 }];
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-2'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const picker = screen.getByRole('combobox', { name: 'Commander' });
        expect(within(picker).getByRole('option', { name: 'Dee Okonkwo' })).toBeInTheDocument();
        expect(within(picker).queryByRole('option', { name: 'A client' })).toBeNull();
    });

    it('delete says what it moves before it goes', async () => {
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-1'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        await flush();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Rescue Wing?', message: '3 groups move up a level.' }));
        expect(calls()).toEqual([{ action: 'fleet:delete_group', payload: { groupId: 1 } }]);
    });

    it('Groups that could not be read say so, never "No groups yet"', async () => {
        h.subsets.fleet_groups = 500;
        await show('group');
        expect(screen.getByTestId('groups-unavailable')).toHaveTextContent("Couldn't read the groups.");
        expect(screen.queryByTestId('groups-empty')).toBeNull();
    });
});

describe('Setup › Berths (1l)', () => {
    beforeEach(() => { h.page = 'setup'; });

    it('berths read as places with capacity under their catalogue site; the hulls with no berth are Somewhere else', async () => {
        await show(null);
        expect(screen.getByTestId('berths-meta')).toHaveTextContent('1 site · 1 berth · 6 hulls placed');
        const cell = document.querySelector('[data-berth-cell="7"]') as HTMLElement;
        expect(within(cell).getByRole('img')).toHaveAccessibleName('6 of 8.');
        expect(screen.getByRole('heading', { name: 'Area18' })).toBeInTheDocument();
        expect(screen.getByTestId('berths-nowhere')).toHaveTextContent('1 hull has no berth.');
    });

    it('a berth over capacity warns and saves', async () => {
        await show(null);
        fireEvent.click(screen.getByTestId('berth-edit-7'));
        fireEvent.change(screen.getByTestId('berth-capacity'), { target: { value: '4' } });
        expect(screen.getByTestId('berth-over')).toHaveTextContent('Hangar A holds 6 now, 2 over this.');
        expect(screen.getByTestId('berth-save')).not.toBeDisabled();
        fireEvent.click(screen.getByTestId('berth-save'));
        await flush();
        expect(calls()).toEqual([{ action: 'fleet:update_berth', payload: { berthId: 7, platformLocationId: 11, name: 'Hangar A', maxSize: 'large', capacity: 4, storageOnly: false } }]);
    });

    it('a berth over capacity on the page says so in words', async () => {
        h.subsets.fleet_berths = { ...BERTHS, berths: { status: 'ok', rows: [{ ...BERTHS.berths.rows[0], capacity: 5 }] } };
        await show(null);
        expect(screen.getByTestId('berths-over')).toHaveTextContent('1 berth is over capacity');
        expect(document.querySelector('[data-berth-cell="7"]')).toHaveAttribute('data-over', 'true');
    });

    it('delete names the count first and sends it for the server to check', async () => {
        await show(null);
        fireEvent.click(screen.getByTestId('berth-edit-7'));
        fireEvent.click(screen.getByTestId('berth-delete'));
        await flush();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '6 hulls will read Somewhere else.' }));
        expect(calls()).toEqual([{ action: 'fleet:delete_berth', payload: { berthId: 7, expectedHulls: 6 } }]);
    });

    it('Berths that could not be read say so, never "No berths yet"; New berth stays', async () => {
        h.subsets.fleet_berths = 500;
        await show(null);
        expect(screen.getByTestId('berths-unavailable')).toHaveTextContent("Couldn't read the berths.");
        expect(screen.queryByTestId('berths-empty')).toBeNull();
        expect(screen.getByTestId('berth-new')).toBeInTheDocument();
    });

    it('Setup holds Berths and Command groups as page tabs; the second counts the hulls in no group, and the tab rides the address in place', async () => {
        await show(null);
        const tabs = screen.getByRole('tablist', { name: 'Setup' });
        expect(within(tabs).getByRole('tab', { name: 'Berths' })).toHaveAttribute('aria-selected', 'true');
        // TabStrip spaces every badge and says a warn count is waiting work.
        expect(within(tabs).getByRole('tab', { name: /Command groups/ })).toHaveTextContent('Command groups 1 waiting');
        expect(screen.queryByTestId('group-create')).toBeNull();
        fireEvent.click(within(tabs).getByRole('tab', { name: /Command groups/ }));
        expect(h.replaceFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        cleanup();
        h.query = { tab: 'groups' };
        await show(null);
        expect(screen.getByTestId('fleet-page-setup')).toHaveAttribute('data-setup-tab', 'groups');
        expect(screen.getByTestId('group-create')).toBeInTheDocument();
        expect(screen.queryByTestId('berth-new')).toBeNull();
    });
});

describe('the rules, without a screen', () => {
    it('a row is clear only when shared, flyable, not lent and not booked; unread bookings call nothing clear', () => {
        const base = ROWS[1] as never;
        expect(list.rowState(base, new Set(), null)).toMatchObject({ chip: 'Clear', clear: true });
        expect(list.rowState(base, new Set([11]), null)).toMatchObject({ chip: 'Booked', clear: false, place: { text: 'Booked now' } });
        expect(list.rowState(base, null, null)).toMatchObject({ chip: 'Flyable', clear: null });
        expect(list.rowState(ROWS[0] as never, new Set(), null)).toMatchObject({ chip: 'Lent', place: { text: 'Lent out' } });
        expect(list.rowState(ROWS[3] as never, new Set(), null)).toMatchObject({ chip: 'Needs work', rank: 2 });
    });

    it('the list never carries a private hull, even the viewer\'s own', () => {
        expect(list.listedHulls([...ROWS, hull(99, 'HIDDEN', 'Medical', { claimLevel: 'private', mine: true })] as never).map((x) => x.id)).not.toContain(99);
    });

    it('every keyboard step is the drag it twins', () => {
        const g = (GROUPS().groups.rows as never[]).map(moves.toMove);
        expect(moves.planGroupStep(g, 3, 'up')).toEqual(moves.planGroupDrop(g, 3, 2, 'before'));
        expect(moves.planGroupStep(g, 3, 'down')).toEqual(moves.planGroupDrop(g, 3, 4, 'after'));
        expect(moves.planGroupStep(g, 2, 'up')).toBeNull();
        expect(moves.planGroupUnder(g, 1, 2)).toBeNull(); // never beneath its own descendant
        expect(moves.planHullStep(g, 2, 201, 'down')).toEqual(moves.planHullDrop(g, { groupId: 2, assignmentId: 201, hullId: 12 }, { kind: 'hull', groupId: 2, assignmentId: 202, position: 'after' }));
        expect(moves.planHullToGroup(g, { groupId: 2, assignmentId: 201, hullId: 12 }, 3)).toEqual(moves.planHullDrop(g, { groupId: 2, assignmentId: 201, hullId: 12 }, { kind: 'group', groupId: 3 }));
        // Across parents: reparent, then the new siblings' order.
        expect(moves.planGroupDrop(g, 2, 1, 'after')).toEqual([
            { action: 'fleet:reparent_group', payload: { groupId: 2, newParentId: null, newSortOrder: 20 } },
            { action: 'fleet:reorder_groups', payload: { orderedIds: [1, 2] } },
        ]);
    });

    it('berths gather by site; size limits read in words', () => {
        expect(berthModel.sizeLimitWords('capital')).toBe('takes up to capital');
        expect(berthModel.sizeLimitWords('medium')).toBe('medium and below');
        expect(berthModel.sizeLimitWords('vehicle')).toBe('vehicle only');
        expect(berthModel.sitesOf(BERTHS.berths.rows as never)).toMatchObject([{ name: 'Area18', above: 'Stanton · ArcCorp', used: 6, capacity: 8 }]);
    });
});

describe('review fixes', () => {
    const groupEl = (id: number) => document.querySelector(`[data-group-id="${id}"]`) as HTMLElement;

    it('A long list pages instead of folding; 25 rows a page, the group heads again "continued" across the break', async () => {
        const many = Array.from({ length: 40 }, (_, i) => hull(2000 + i, `M${String(i).padStart(2, '0')}`, 'Medical'));
        h.subsets.fleet_register = register(many, { funnel: funnel({ bookedNowIds: [] }) });
        await show();
        expect(document.querySelectorAll('[data-hull-row]')).toHaveLength(25);
        expect(document.querySelector('[data-more="15"]')).toHaveTextContent('15 more in Medical on the next page');
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('Page 1 of 2');
        // Nothing folds any more: no group head is a toggle.
        expect(document.querySelector('[aria-expanded][aria-controls^="hulls-group"]')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Next/ })); });
        expect(document.querySelectorAll('[data-hull-row]')).toHaveLength(15);
        expect(document.querySelector('[data-hull-group="medical"]')).toHaveAttribute('data-continued', 'true');
        expect(document.querySelector('[data-hull-group="medical"] h3')).toHaveTextContent('continued');
        expect(h.replaceFleet).toHaveBeenLastCalledWith('hulls', null, { p: 2 });
    });

    it('a refused group save keeps the dialog and what was typed', async () => {
        await show('group');
        h.rpc.mockRejectedValueOnce(new Error('A Client cannot command a fleet group'));
        fireEvent.click(screen.getByTestId('group-create'));
        fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'Night Watch' } });
        fireEvent.click(screen.getByTestId('group-save'));
        await flush();
        expect(screen.getByTestId('group-save')).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: /Name/ })).toHaveValue('Night Watch');
        h.rpc.mockResolvedValueOnce({});
        fireEvent.click(screen.getByTestId('group-save'));
        await flush();
        expect(screen.queryByTestId('group-save')).toBeNull();
    });

    it('a new group and a move to the top level land past the largest order, never at (n + 1) * 10', async () => {
        const g = [{ id: 1, parentId: null, sortOrder: 10, hulls: [] }, { id: 2, parentId: null, sortOrder: 500, hulls: [] }, { id: 3, parentId: 1, sortOrder: 10, hulls: [] }];
        expect(moves.endOrder(g, null)).toBe(510);
        expect(moves.planGroupUnder(g, 3, null)).toEqual([
            { action: 'fleet:reparent_group', payload: { groupId: 3, newParentId: null, newSortOrder: 510 } },
            { action: 'fleet:reorder_groups', payload: { orderedIds: [1, 2, 3] } },
        ]);
        expect(moves.planGroupDrop(g, 3, 2, 'inside')).toEqual([{ action: 'fleet:reparent_group', payload: { groupId: 3, newParentId: 2, newSortOrder: 10 } }]);
    });

    it('delete says the hulls leave the group (a hull may sit in another group too)', async () => {
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-3'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        await flush();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '4 hulls leave Medical Flight.' }));
    });

    it('a hull line says its size in words, its model with the maker, and its owner as every reading does', async () => {
        await show('group');
        const line = document.querySelector('[data-hull-line="12"]') as HTMLElement;
        expect(line).toHaveTextContent('RSI Exploration model · M. Sovik · Small');
        // The tile and the chip share one hue: a booked hull is info, never the accent.
        expect(within(line).getByRole('img', { name: 'Small' }).className).toContain('bg-info');
    });

    it('group heads use the same readiness head as the readings', async () => {
        await show('group');
        expect(groupEl(2).querySelector('[data-clear]')).toHaveTextContent('0 clear now');
        expect(groupEl(2).querySelector('[data-clear]')?.className).toContain('text-risk');
    });

    it('With the hulls unread, Not in a group and Place hulls say so, never "all placed"', async () => {
        h.subsets.fleet_register = register(ROWS, { hulls: { status: 'unavailable' } });
        await show('group');
        expect(screen.getByTestId('loose-unavailable')).toHaveTextContent("Couldn't read the hulls.");
        fireEvent.click(screen.getByTestId('group-menu-4'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Place hulls here…' }));
        expect(screen.getByRole('dialog')).toHaveTextContent("Couldn't read the hulls.");
        expect(screen.getByRole('dialog')).not.toHaveTextContent('Every hull is in this group.');
    });

    it('Place hulls groups by owner and says when it shows only the first 200', async () => {
        const many = Array.from({ length: 205 }, (_, i) => hull(1000 + i, `H${i}`, 'Cargo', { ownerId: 30 + (i % 3), owner: { id: 30 + (i % 3), name: `Pilot ${i % 3}`, avatarUrl: null } }));
        h.subsets.fleet_register = register(many);
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-4'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Place hulls here…' }));
        expect(screen.getByTestId('place-capped')).toHaveTextContent('First 200 of 205. Search to narrow.');
        expect(document.querySelectorAll('[data-place-owner]').length).toBe(3);
    });

    it('Place them places the loose hulls in a picked group', async () => {
        await show('group');
        fireEvent.click(screen.getByTestId('loose-place-all'));
        fireEvent.change(screen.getByTestId('pick-group'), { target: { value: '4' } });
        fireEvent.click(screen.getByTestId('pick-group-save'));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Place OXEN' }));
        await flush();
        expect(calls()).toEqual([{ action: 'fleet:assign_ship', payload: { fleetGroupId: 4, userShipId: 14 } }]);
    });

    it('the edit form keeps a commander the loaded members do not carry', async () => {
        h.subsets.fleet_groups = { ...GROUPS(), groups: { status: 'ok', rows: GROUPS().groups.rows.map((g) => (g.id === 2 ? { ...g, commanderId: 55 } : g)) } };
        await show('group');
        fireEvent.click(screen.getByTestId('group-menu-2'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const picker = screen.getByRole('combobox', { name: 'Commander' });
        expect(picker).toHaveValue('55');
        expect(within(picker).getByRole('option', { name: 'Current commander (current)' })).toBeInTheDocument();
    });

    it('a berth holding a hull larger than it takes warns on the page and in the form, and still saves', async () => {
        h.page = 'setup';
        h.subsets.fleet_berths = { ...BERTHS, berths: { status: 'ok', rows: [{ ...BERTHS.berths.rows[0], largestHeld: 'capital' }] } };
        await show(null);
        expect(screen.getByTestId('berths-oversize')).toHaveTextContent('1 berth holds a hull too large for it');
        expect(document.querySelector('[data-berth-cell="7"]')).toHaveAttribute('data-oversize', 'capital');
        expect(document.querySelector('[data-berth-cell="7"]')).not.toHaveTextContent('not ready the same night');
        fireEvent.click(screen.getByTestId('berth-edit-7'));
        expect(screen.getByTestId('berth-oversize')).toHaveTextContent('Hangar A holds a capital hull now.');
        expect(screen.getByTestId('berth-site')).toHaveTextContent('Stanton · ArcCorp · Area18');
        fireEvent.click(screen.getByTestId('berth-save'));
        await flush();
        expect(calls()).toHaveLength(1);
    });

    it('one hue per state: the place line takes the hue of the chip, never the accent; By berth drops its own berth', () => {
        expect(list.rowState(ROWS[1] as never, new Set([11]), null).place).toMatchObject({ text: 'Booked now', tone: 'info', live: true });
        expect(list.rowState(ROWS[0] as never, new Set(), null).place).toMatchObject({ text: 'Lent out', tone: 'neutral' });
        expect(list.rowState(ROWS[1] as never, new Set(), new Map([[7, 'Area18 · Hangar A']]), { inBerth: true }).place.text).toBe('');
        expect(list.hullTone('Needs work')).toBe('warn');
        expect(list.clearTone(2, 2)).toBe('ok');
        expect(list.clearTone(1, 2)).toBe('warn');
        expect(list.clearTone(0, 2)).toBe('risk');
        expect(list.clearTone(null, 2)).toBe('faint');
    });
});

// "Fleet views are aligned left, when nearly everything else in the app is centred."
describe('Every Fleet page sits in the centred column the other modules use', () => {
    it('a destination is drawn inside the one centred container (mx-auto, the kit PageBody\'s 1480 cap), for staff and members', async () => {
        const { FLEET_BODY } = await import('../components/views/fleet/shell/fleetPages');
        expect(FLEET_BODY.split(' ')).toEqual(expect.arrayContaining(['mx-auto', 'w-full', 'max-w-[1480px]']));
        for (const [as, page, testId] of [[asOfficer, 'hulls', 'fleet-page-hulls'], [asOfficer, 'overview', 'fleet-page-overview'], [asOfficer, 'setup', 'fleet-page-setup']] as const) {
            as();
            h.page = page;
            await show();
            const pageEl = await screen.findByTestId(testId);
            const body = pageEl.closest('[data-fleet-body]');
            expect(body, page).not.toBeNull();
            expect(body).toHaveClass('mx-auto', 'max-w-[1480px]');
            cleanup();
        }
    });
    it('a rule that fails if undone: no Fleet page carries its own left-aligned max width, and the hull record and Register a hull are centred too', async () => {
        const { readFileSync } = await import('node:fs');
        const read = (f: string) => readFileSync(`components/views/fleet/${f}`, 'utf8');
        for (const f of ['hangar/HangarPage.tsx', 'hulls/HullsPage.tsx', 'overview/OverviewPage.tsx', 'setup/SetupPage.tsx', 'bookings/BookingsPage.tsx']) {
            expect(read(f), f).not.toMatch(/max-w-\[1[0-9]{3}px\]/);
        }
        expect(read('shell/FleetShell.tsx')).toMatch(/<div className=\{FLEET_BODY\} data-fleet-body="">\s*<DestinationPage/);
        expect(read('hull/HullRecordPage.tsx')).toMatch(/min-h-full \$\{FLEET_BODY\}`\} data-fleet-body=""/);
        expect(read('register/RegisterPage.tsx')).toMatch(/\$\{FLEET_BODY\}`\} data-fleet-body=""/);
    });
});

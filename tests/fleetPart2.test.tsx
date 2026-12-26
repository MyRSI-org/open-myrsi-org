import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Bookings on the filter bar, Setup holds berths and groups, My hangar's row controls
// =============================================================================
// "Views become massive scrolls for users with large fleets ... I'm not entirely sure what I'm doing or where I'm going
// for what in fleet." Part 2's rules, each with a test that fails if it is undone.
//   - Bookings opens on the hulls with something in the shown week; "Show every hull" draws the rest; each state count
//     is the rows it draws; the waiting card stays above the bar; a 300-hull org draws 25 rows a page;
//   - Hulls filters to one command group (`group=`), or none; with the groups unread a set filter says so, and the
//     facet is not drawn; a private hull is never a row;
//   - Setup's tab and the Hulls group filter ride the address, each only on its own page; the old aliases still land;
//   - My hangar: "Org may" is a button opening the claim dialog, and the row's menu (condition, berth, lent out and
//     back, retire) comes from the read's per-row `can` only: each control is absent without its flag; past 25 hulls
//     the kit Pager; the section head's "Find in the org's fleet" opens Hulls (one search field on the page).
//   - review: Bookings' filters ride the address (has=); next week's bookings in the second calendar read are never this
//     week's; the week is said once, on the stepper over the grid, and a phone can step weeks with no grid; the waiting
//     card folds under md; a lent hull is a thin lane under its bookings; the row's condition and berth open their
//     dialogs and each dialog sends its own write for that row; Setup reads the groups once and badges the tab on both
//     tabs with the panel's own count, its panel named by its tab; the Overview offers the groups tab.

const h = vi.hoisted(() => ({
    viewer: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    page: null as string | null,
    query: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
    rerender: null as null | (() => void),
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
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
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
const bm = await import('../components/views/fleet/bookings/bookingsModel');
const { rowMenu } = await import('../components/views/fleet/hangar/hangarRows');
const { parseAddress, formatAddress } = await import('../lib/addressable');

// ── an org with 300 hulls on paper: 34 private ──
const ROLES = ['Medical', 'Exploration', 'Cargo', 'Combat', 'Mining'] as const;
const CAP: Record<string, string> = { Medical: 'medical', Exploration: 'search_recovery', Cargo: 'transport_salvage', Combat: 'escort', Mining: 'industrial' };
const ship = (i: number) => { const role = ROLES[i % 5]; return { id: i % 5, name: `${role} model`, manufacturer: i % 2 ? 'Drake' : 'RSI', role, career: null, size: 'Small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null }; };
const HULLS = Array.from({ length: 300 }, (_, i) => {
    const orgOwned = i % 9 === 0;
    const ownerId = orgOwned ? null : (i % 40) + 1;
    return {
        id: 1000 + i, ownerId, owner: ownerId ? { id: ownerId, name: `Pilot ${ownerId}`, avatarUrl: null } : null, orgOwned, mine: ownerId === 3, ship: ship(i),
        name: `HULL ${String(i).padStart(3, '0')}`, claimLevel: orgOwned ? 'loanable' : i % 9 === 4 ? 'private' : 'pledged',
        condition: 'flyable', berthId: i % 5 === 0 ? null : 7, coverUntil: null, coverLti: true, lentOut: i === 32, inStorage: false, isPrimary: false,
        capability: CAP[ROLES[i % 5]], size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z',
    };
});
const SHARED = HULLS.filter((x) => x.claimLevel !== 'private');
const PRIVATE_IDS = new Set(HULLS.filter((x) => x.claimLevel === 'private').map((x) => x.id));
const REGISTER = {
    hulls: { status: 'ok', rows: SHARED, hullsMeta: { cap: 10000, returned: SHARED.length, saturated: false, oldestIncludedAt: null } },
    funnel: { status: 'ok', onPaper: 300, shared: SHARED.length, keptPrivate: PRIVATE_IDS.size, flyableNow: 0, needWork: 0, bookedNow: 0, lent: 1, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] },
    privateByCapability: { status: 'ok', counts: {} },
};
const BERTHS = { berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: 11, site: { name: 'Area18', path: 'Area18' }, maxSize: 'large', capacity: 400, storageOnly: false, sortOrder: 10, occupants: 200, largestHeld: 'small' }] }, unplaced: { status: 'ok', count: 60 } };
const now = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const OP = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeff01';
const booking = (id: string, hullId: number, state: string, extra: Record<string, unknown> = {}) => ({
    id, userShipId: hullId, state, holderKind: 'operation', startsAt: at(now + 3_600_000), endsAt: at(now + 4 * 3_600_000),
    requestedUntil: state === 'requested' ? at(now + 1_800_000) : null, operation: { visible: true, id: OP, name: 'TIDE LINE' }, mineToAnswer: false, createdBy: 5, ...extra,
});
const BOOKINGS = [
    booking('r1', SHARED[3].id, 'requested'), booking('r2', SHARED[8].id, 'requested'),
    booking('h1', SHARED[10].id, 'held'), booking('h2', SHARED[11].id, 'held'), booking('h3', SHARED[12].id, 'held'),
    booking('o1', SHARED[20].id, 'held', { holderKind: 'owner_reserved', operation: null }),
];
const CALENDAR = (rows: unknown[] = BOOKINGS) => ({ window: { startsAt: at(now), endsAt: at(now + 7 * 86_400_000) }, hulls: { status: 'ok', rows: SHARED }, bookings: { status: 'ok', rows } });
// The command groups: group 1 holds six shared hulls and two private ones (withheld), group 2 four.
const GROUPS = { groups: { status: 'ok', rows: [
    { id: 1, name: 'Rescue Wing', type: 'Wing', parentId: null, commanderId: 7, description: null, icon: null, sortOrder: 10, hulls: SHARED.slice(0, 6).map((x, k) => ({ assignmentId: 500 + k, hull: x })), withheld: 2 },
    { id: 2, name: 'Logistics Division', type: 'Division', parentId: null, commanderId: 6, description: null, icon: null, sortOrder: 20, hulls: SHARED.slice(6, 10).map((x, k) => ({ assignmentId: 600 + k, hull: x })), withheld: 0 },
] }, unplaced: { status: 'ok', count: SHARED.length - 10 } };

// My hangar: the member's own hulls, one private.
type Can = { setClaim: boolean; edit: boolean; reportOrMove: boolean; retire: boolean };
const ALL: Can = { setClaim: true, edit: true, reportOrMove: true, retire: true };
const mine = (n: number) => Array.from({ length: n }, (_, k) => ({ ...HULLS[2], id: 9000 + k, name: `OWN ${String(k).padStart(2, '0')}`, mine: true, claimLevel: k === 1 ? 'private' : 'pledged' }));
const hangar = (rows = mine(4), can: Record<string, Can> | null = Object.fromEntries(rows.map((r) => [String(r.id), ALL]))) => ({
    hulls: { status: 'ok', rows, ...(can ? { can } : {}) },
    ahead: { status: 'ok', rows: [] },
    summary: { status: 'ok', registered: rows.length, flyable: rows.length, needsWork: 0, private: 1, retired: 0, soonestCoverLapse: null },
});

async function show() {
    const view = render(<FleetManagerView />);
    h.rerender = () => view.rerender(<FleetManagerView />);
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
const asOfficer = () => { h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 }; h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']); };
const asMember = () => { h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 }; h.perms = new Set(['fleet:manage_own', 'fleet:view']); };
const gridRows = () => [...within(screen.getByRole('grid')).getAllByRole('rowheader')].map((r) => r.textContent ?? '');
const stateRow = () => within(screen.getByRole('group', { name: 'What the hull has this week' }));
const pill = (name: RegExp) => stateRow().getByRole('button', { name });

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    asMember();
    h.page = null;
    h.query = {};
    h.subsets = { fleet_register: REGISTER, fleet_berths: BERTHS, fleet_groups: GROUPS, fleet_calendar: CALENDAR(), fleet_hangar: hangar() };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.openFleet.mockReset();
    h.replaceFleet.mockReset();
    // Bookings' filters ride the address as Hulls' do; a replace on the shown page lands as the new query.
    h.replaceFleet.mockImplementation((page: string | null, _hull?: number | null, q?: Record<string, unknown>) => { if (page === h.page && q !== undefined) { h.query = q; h.rerender?.(); } });
});

describe('Bookings: the filter bar over the week', () => {
    beforeEach(() => { asOfficer(); h.page = 'bookings'; });

    it('opens on the hulls with something in the week (booked, requested, reserved or lent), never every hull; the waiting card stays on top', async () => {
        await show();
        const busy = new Set([...BOOKINGS.map((b) => b.userShipId), HULLS[32].id]);
        expect(gridRows()).toHaveLength(busy.size);
        expect(pill(/Busy this week/)).toHaveAttribute('aria-pressed', 'true');
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent(`${busy.size} of ${SHARED.length}`);
        expect(screen.queryByRole('navigation', { name: 'Hull pages' })).toBeNull();
        // The answer that waits is the focal point, above the bar.
        const waiting = screen.getByTestId('bookings-waiting');
        const bar = document.querySelector('[data-filter-bar]') as HTMLElement;
        expect(waiting.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('"Show every hull" draws all 266, 25 a page with the kit Pager; a 300-hull org is never one long scroll', async () => {
        await show();
        await act(async () => { fireEvent.click(pill(/^Every hull/)); });
        await settle();
        expect(gridRows()).toHaveLength(25);
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent(`Page 1 of 11 · ${SHARED.length} hulls`);
    });

    it('each state count is the rows it draws; Find and Capability narrow the same rows', async () => {
        await show();
        for (const [name, n] of [[/^Requested/, 2], [/^Booked/, 3], [/^Owner reserved/, 1], [/^On loan/, 1]] as const) {
            expect(pill(name)).toHaveTextContent(String(n));
            await act(async () => { fireEvent.click(pill(name)); });
            await settle();
            expect(gridRows(), String(name)).toHaveLength(n);
        }
        await act(async () => { fireEvent.click(pill(/^Every hull/)); });
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find a hull, owner or maker' }), { target: { value: 'HULL 012' } });
        await settle();
        expect(gridRows()).toEqual([expect.stringContaining('HULL 012')]);
    });

    it('a quiet week says so and offers every hull, never an empty grid', async () => {
        h.subsets.fleet_calendar = { ...CALENDAR([]), hulls: { status: 'ok', rows: SHARED.map((x) => ({ ...x, lentOut: false })) } };
        await show();
        expect(screen.getByTestId('bookings-quiet')).toHaveTextContent('Nothing is booked, requested or lent this week.');
        expect(screen.queryByRole('grid')).toBeNull();
        await act(async () => { fireEvent.click(within(screen.getByTestId('bookings-quiet')).getByRole('button', { name: 'Show every hull' })); });
        await settle();
        expect(gridRows()).toHaveLength(25);
    });

    it('the rules, without a screen: a facet counts with the other filters on; unread berths draw no Berth facet', () => {
        const blocks = bm.weekBlocks(SHARED as never, BOOKINGS as never, bm.weekStartOf(now), now);
        const states = bm.weekStates(blocks);
        const f = { ...bm.NO_BOOKING_FILTERS, state: 'all' as const };
        const c = bm.bookingCounts(SHARED as never, f, states, new Map([[7, 'Area18 · Hangar A']]));
        expect(c.cap.reduce((n, x) => n + x.count, 0)).toBe(SHARED.length);
        expect(c.berth?.map((b) => b.label)).toEqual(['Area18 · Hangar A', 'Somewhere else']);
        expect(c.state.find((s) => s.key === 'week')?.count).toBe(states.size);
        expect(bm.bookingCounts(SHARED as never, f, states, null).berth).toBeNull();
        const medical = bm.bookingCounts(SHARED as never, { ...f, cap: 'medical' }, states, null);
        expect(medical.state.find((s) => s.key === 'all')?.count).toBe(SHARED.filter((x) => x.capability === 'medical').length);
    });
});

describe('Bookings: the review', () => {
    beforeEach(() => { asOfficer(); h.page = 'bookings'; });

    it('a pill writes the address (has=), and an address opens on its filters', async () => {
        await show();
        await act(async () => { fireEvent.click(pill(/^Requested/)); });
        expect(h.replaceFleet).toHaveBeenLastCalledWith('bookings', null, { has: 'requested' });
        cleanup();
        h.query = { has: 'held' };
        await show();
        expect(pill(/^Booked/)).toHaveAttribute('aria-pressed', 'true');
        expect(gridRows()).toHaveLength(3);
        // Every hull comes first, as Hulls' Any does, in the same accent.
        expect(stateRow().getAllByRole('button')[0]).toHaveTextContent(/^Every hull/);
    });

    it('next week\'s bookings in the second calendar read are never this week\'s blocks, states or counts', () => {
        const start = bm.weekStartOf(now);
        const nextWeek = new Date(start); nextWeek.setDate(nextWeek.getDate() + 8);
        const later = { ...booking('n1', SHARED[40].id, 'held'), startsAt: nextWeek.toISOString(), endsAt: new Date(nextWeek.getTime() + 3_600_000).toISOString() };
        const lastWeek = { ...booking('p1', SHARED[41].id, 'held'), startsAt: new Date(start.getTime() - 2 * 86_400_000).toISOString(), endsAt: new Date(start.getTime() - 86_400_000).toISOString() };
        const read1 = BOOKINGS;
        const read2 = [...BOOKINGS.slice(0, 2), later];
        const blocks = bm.weekBlocks(SHARED as never, bm.mergeBookings(read1 as never, read2 as never, [lastWeek] as never), start, now);
        const states = bm.weekStates(blocks);
        expect(states.has(SHARED[40].id)).toBe(false);
        expect(states.has(SHARED[41].id)).toBe(false);
        const c = bm.bookingCounts(SHARED as never, bm.NO_BOOKING_FILTERS, states, null);
        expect(c.state.find((s) => s.key === 'held')?.count).toBe(3);
    });

    it('the week is said once, on the stepper under the bar; the phone keeps a week stepper while no grid is drawn', async () => {
        await show();
        expect(screen.getByTestId('bookings-meta')).not.toHaveTextContent('Week of');
        const bar = document.querySelector('[data-filter-bar]') as HTMLElement;
        const stepper = screen.getByTestId('bookings-stepper');
        expect(bar.compareDocumentPosition(stepper) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(stepper.compareDocumentPosition(screen.getByRole('grid')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getAllByTestId('bookings-week')).toHaveLength(1);
        // With a grid the phone walks weeks through the grid's day stepper; with none, the week stepper shows at every width.
        expect(stepper.firstElementChild).toHaveClass('max-sm:hidden');
        cleanup();
        h.subsets.fleet_calendar = { ...CALENDAR([]), hulls: { status: 'ok', rows: SHARED.map((x) => ({ ...x, lentOut: false })) } };
        await show();
        expect(screen.getByTestId('bookings-quiet')).toBeInTheDocument();
        const quietStepper = screen.getByTestId('bookings-stepper');
        expect(quietStepper.firstElementChild).not.toHaveClass('max-sm:hidden');
        expect(within(quietStepper).getByRole('button', { name: 'Next week' })).toBeInTheDocument();
    });

    it('under md the waiting card shows its first ask and folds the rest behind "N more waiting"', async () => {
        await show();
        const card = screen.getByTestId('bookings-waiting');
        const items = card.querySelectorAll('[data-waiting]');
        expect(items).toHaveLength(2);
        expect(items[0]).not.toHaveClass('max-md:hidden');
        expect(items[1]).toHaveClass('max-md:hidden');
        const more = within(card).getByRole('button', { name: '1 more waiting' });
        expect(more).toHaveClass('md:hidden');
        await act(async () => { fireEvent.click(more); });
        expect(card.querySelectorAll('[data-waiting]')[1]).not.toHaveClass('max-md:hidden');
        expect(more).toHaveAttribute('aria-expanded', 'true');
    });

    it('A hull on loan draws "On loan", a block that opens nothing and never names the borrower; its row says On loan', async () => {
        h.query = { has: 'out' };
        await show();
        const grid = screen.getByRole('grid');
        const block = grid.querySelector('[data-block-state="loan"]') as HTMLElement;
        expect(block).not.toBeNull();
        expect(block).toHaveTextContent('On loan');
        expect(block).not.toHaveClass('pointer-events-auto');
        expect(grid.querySelector('[data-block-state="out"]')).toBeNull();
        expect(gridRows()[0]).toContain('On loan');
    });
});

describe('Setup and the Overview: the chain of command', () => {
    beforeEach(() => { asOfficer(); });

    it('Setup reads the groups once; the Command groups badge stays on both tabs and matches the panel\'s own count', async () => {
        h.page = 'setup';
        await show();
        const tab = () => screen.getByRole('tab', { name: /Command groups/ });
        expect(tab()).toHaveTextContent(String(SHARED.length - 10));
        cleanup();
        h.reads = [];
        h.query = { tab: 'groups' };
        await show();
        expect(h.reads.filter((q) => q.startsWith('fleet_groups'))).toHaveLength(1);
        const head = screen.getByTestId('groups-loose').querySelector('h3')?.textContent ?? '';
        const n = Number(/(\d+) hulls/.exec(head)?.[1]);
        expect(n).toBe(SHARED.length - 10);
        expect(tab()).toHaveTextContent(String(n));
        // The panel is named by its tab.
        const panel = screen.getByRole('tabpanel');
        expect(panel.getAttribute('aria-labelledby')).toBe(tab().id);
        expect(tab()).toHaveAttribute('aria-controls', panel.id);
    });

    it('A group past 12 hulls and the hulls not in a group page on the kit Pager; a hull on page 2 keeps its place in the group', async () => {
        const wing = { ...GROUPS.groups.rows[0], hulls: SHARED.slice(0, 14).map((x, k) => ({ assignmentId: 500 + k, hull: x })), withheld: 0 };
        h.subsets.fleet_groups = { groups: { status: 'ok', rows: [wing] }, unplaced: { status: 'ok', count: SHARED.length - 14 } };
        h.page = 'setup';
        h.query = { tab: 'groups' };
        await show();
        expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
        const wingList = () => screen.getByRole('list', { name: 'Hulls in Rescue Wing' });
        const menus = () => within(wingList()).getAllByRole('button', { name: / actions$/ });
        const pager = within(wingList()).getByRole('navigation', { name: 'Rescue Wing hull pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('14 hulls');
        expect(menus()).toHaveLength(12);
        await act(async () => { fireEvent.click(within(pager).getByRole('button', { name: 'Next' })); });
        expect(pager).toHaveTextContent('Page 2 of 2');
        expect(menus()).toHaveLength(2);
        // The new page takes the focus at the top of the group's hulls, never left on the Pager at their foot.
        expectFocusAtPageTop(wingList(), 'Hulls in Rescue Wing, page 2');
        // The first hull on page 2 is 13th in the group: it can still move up (its place is the group's, not the page's).
        await act(async () => { fireEvent.click(menus()[0]); });
        expect(screen.getByRole('menuitem', { name: 'Move up' })).toBeInTheDocument();
        // The hulls not in a group: eight a page on the rail, every one a page away.
        const loose = screen.getByTestId('groups-loose');
        const loosePager = within(loose).getByRole('navigation', { name: 'Pages of hulls not in a group' });
        const looseRows = () => loose.querySelectorAll('[data-loose-hull]');
        expect(looseRows()).toHaveLength(8);
        const first = looseRows()[0].getAttribute('data-loose-hull');
        await act(async () => { fireEvent.click(within(loosePager).getByRole('button', { name: 'Next' })); });
        expect(loosePager).toHaveTextContent('Page 2');
        expectFocusAtPageTop(within(loose).getByRole('list', { name: 'Hulls not in a group' }), 'Hulls not in a group, page 2');
        expect(looseRows()[0].getAttribute('data-loose-hull')).not.toBe(first);
    });

    it('the Overview offers the chain of command apart from the berths', async () => {
        h.page = 'overview';
        await show();
        fireEvent.click(screen.getByRole('button', { name: /Arrange command groups/ }));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        fireEvent.click(screen.getByRole('button', { name: /^Set up berths/ }));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null);
    });
});

describe('Hulls: the Command group filter', () => {
    beforeEach(() => { asOfficer(); h.page = 'hulls'; });
    const listed = () => [...document.querySelectorAll('[data-hull-row]')].map((r) => Number(r.getAttribute('data-hull-row')));

    it('group=<id> keeps the hulls placed in that group; its withheld private hulls are never rows', async () => {
        h.query = { group: '1' };
        await show();
        expect(listed().sort()).toEqual(SHARED.slice(0, 6).map((x) => x.id).sort());
        expect(listed().some((id) => PRIVATE_IDS.has(id))).toBe(false);
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent(`6 of ${SHARED.length}`);
    });

    it('group=none keeps the hulls in no group; the facet offers each group with its count, and Not in a group', async () => {
        h.query = { group: 'none' };
        await show();
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent(`${SHARED.length - 10} of ${SHARED.length}`);
        expect(listed().some((id) => SHARED.slice(0, 10).some((x) => x.id === id))).toBe(false);
    });

    it('with the groups unread: a set filter says so (never "No hull matches"), and with none set the facet is not drawn', async () => {
        h.subsets.fleet_groups = 500;
        h.query = { group: '1' };
        await show();
        expect(screen.getByTestId('hulls-command-unavailable')).toHaveTextContent("Couldn't read the command groups.");
        expect(screen.queryByTestId('hulls-no-match')).toBeNull();
        cleanup();
        h.query = {};
        await show();
        expect(screen.getByTestId('hulls-list')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Command/ })).toBeNull();
    });

    it('a group set while the groups are unread keeps its facet, so Clear all can still drop it', async () => {
        h.subsets.fleet_groups = 500;
        h.query = { group: '1', cap: 'medical' };
        await show();
        expect(screen.getByTestId('hulls-command-unavailable')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /^Command/ }).length).toBeGreaterThan(0);
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(h.replaceFleet).toHaveBeenLastCalledWith('hulls', null, {});
    });
});

describe('the address: each page carries only its own keys; the old addresses still land', () => {
    it('group rides Hulls, tab rides Setup, neither leaks onto the other page; a bad value is dropped', () => {
        expect(parseAddress('?view=fleet&page=hulls&group=4&tab=groups')).toEqual({ view: 'fleet', fleetPage: 'hulls', fleetQuery: { group: '4' } });
        expect(parseAddress('?view=fleet&page=setup&tab=groups&group=4&q=x')).toEqual({ view: 'fleet', fleetPage: 'setup', fleetQuery: { tab: 'groups' } });
        expect(parseAddress('?view=fleet&page=hulls&group=x1')).toEqual({ view: 'fleet', fleetPage: 'hulls' });
        expect(parseAddress('?view=fleet&page=bookings&tab=groups')).toEqual({ view: 'fleet', fleetPage: 'bookings' });
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'setup', fleetQuery: { tab: 'groups', q: 'x' } })).toBe('/?view=fleet&page=setup&tab=groups');
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'hulls', fleetQuery: { group: 'none', tab: 'groups' } })).toBe('/?view=fleet&page=hulls&group=none');
        // The bare Maintenance address is Repairs now; its old state= link still lands on Hulls' needs-work list.
        expect(parseAddress('?view=fleet&page=maintenance')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'repairs' } });
        expect(parseAddress('?view=fleet&page=readiness')).toEqual({ view: 'fleet', fleetPage: 'overview' });
        expect(parseAddress('?view=fleet&page=fleet')).toEqual({ view: 'fleet', fleetPage: 'hulls' });
    });

    it('Bookings carries its find, Capability, Berth and state row (has=), and nothing of Hulls\' or Setup\'s', () => {
        expect(parseAddress('?view=fleet&page=bookings&has=requested&cap=medical&berth=7&q=tide&group=1&tab=groups&state=lent&p=3'))
            .toEqual({ view: 'fleet', fleetPage: 'bookings', fleetQuery: { q: 'tide', cap: 'medical', berth: '7', has: 'requested' } });
        expect(parseAddress('?view=fleet&page=bookings&has=week')).toEqual({ view: 'fleet', fleetPage: 'bookings' });
        expect(parseAddress('?view=fleet&page=hulls&has=all')).toEqual({ view: 'fleet', fleetPage: 'hulls' });
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'bookings', fleetQuery: { has: 'all', state: 'lent', tab: 'groups' } })).toBe('/?view=fleet&page=bookings&has=all');
        expect(bm.bookingQueryOf(bm.bookingFiltersOf({ has: 'out', berth: 'none' }))).toEqual({ has: 'out', berth: 'none' });
        expect(bm.bookingQueryOf(bm.NO_BOOKING_FILTERS)).toEqual({});
    });
});

describe('My hangar: each row\'s controls one step away, from the read\'s can only', () => {
    beforeEach(() => { h.page = 'hangar'; });
    const row = (id: number) => document.querySelector(`[data-hull-row="${id}"]`) as HTMLElement;

    it('"Org may" is a button that opens the claim dialog for that hull; the row itself still opens the record', async () => {
        await show();
        const r = row(9000);
        fireEvent.click(within(r).getByRole('button', { name: /^Org may: Pledge\. Change the claim level of OWN 00/ }));
        await settle();
        expect(within(screen.getByRole('dialog')).getByText('Change claim level')).toBeInTheDocument();
        fireEvent.click(r.querySelector('[data-row-open]') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith(null, 9000);
    });

    it('The row menu sets the condition, moves the berth and retires it', async () => {
        await show();
        const r = row(9002);
        fireEvent.click(within(r).getByRole('button', { name: 'More for OWN 02' }));
        await settle();
        expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Report damage', 'Move berth', 'Retire from the register']);
        expect(h.rpc.mock.calls.filter((c) => c[0] === 'fleet:set_markers')).toHaveLength(0);
    });

    it('every control is absent without its flag (hidden, never greyed); a row the read gave no flags draws none', async () => {
        const rows = mine(2);
        for (const flag of ['setClaim', 'edit', 'reportOrMove', 'retire'] as const) {
            cleanup();
            h.subsets.fleet_hangar = hangar(rows, Object.fromEntries(rows.map((r) => [String(r.id), { ...ALL, [flag]: false }])));
            await show();
            const r = row(9000);
            const claim = within(r).queryByRole('button', { name: /^Org may/ });
            if (flag === 'setClaim') expect(claim).toBeNull(); else expect(claim).not.toBeNull();
            fireEvent.click(within(r).getByRole('button', { name: 'More for OWN 00' }));
            await settle();
            const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
            expect(items.includes('Report damage'), flag).toBe(flag !== 'reportOrMove');
            expect(items.includes('Move berth'), flag).toBe(flag !== 'reportOrMove');
            expect(items.some((i) => /lent out|It’s back/.test(i ?? '')), flag).toBe(false);
            expect(items.includes('Retire from the register'), flag).toBe(flag !== 'retire');
            expect(r.querySelectorAll('[disabled],[aria-disabled="true"]')).toHaveLength(0);
        }
        cleanup();
        h.subsets.fleet_hangar = hangar(rows, null);
        await show();
        expect(within(row(9000)).queryByRole('button', { name: /^Org may/ })).toBeNull();
        expect(within(row(9000)).queryByRole('button', { name: /^More for/ })).toBeNull();
        expect(row(9000)).toHaveTextContent('Pledge');
        expect(rowMenu({ condition: 'flyable', archived: null }, null)).toEqual([]);
        expect(rowMenu({ condition: 'flyable', archived: { at: null, reason: 'sold' } }, ALL)).toEqual([]);
        expect(rowMenu({ condition: 'needs_work', archived: null }, ALL).map((m) => m.label)).toEqual(['Set the condition', 'Move berth', 'Retire from the register']);
    });

    it('past 25 hulls the kit Pager, 25 a page; at 25 or fewer, none', async () => {
        h.subsets.fleet_hangar = hangar(mine(30));
        await show();
        expect(document.querySelectorAll('[data-hull-row]')).toHaveLength(25);
        expect(screen.getByRole('navigation', { name: 'Hangar pages' })).toHaveTextContent('Page 1 of 2 · 30 hulls');
        cleanup();
        h.subsets.fleet_hangar = hangar(mine(25));
        await show();
        expect(document.querySelectorAll('[data-hull-row]')).toHaveLength(25);
        expect(screen.queryByRole('navigation', { name: 'Hangar pages' })).toBeNull();
    });

    it('"Find in the org\'s fleet" in the section head opens Hulls; one search field on the page; without fleet:view it is not drawn', async () => {
        h.subsets.fleet_hangar = hangar(mine(8));
        await show();
        expect(screen.getAllByRole('searchbox')).toHaveLength(1);
        expect(screen.getByRole('searchbox', { name: 'Search your hangar' })).toBeInTheDocument();
        fireEvent.click(within(screen.getByTestId('hangar-hulls')).getByRole('button', { name: "Find in the org's fleet" }));
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null);
        cleanup();
        h.perms = new Set(['fleet:manage_own']);
        await show();
        expect(screen.queryByRole('button', { name: "Find in the org's fleet" })).toBeNull();
    });

    it('the condition chip and the berth open their dialogs, and every dialog sends its own write for that row', async () => {
        await show();
        const r = () => row(9002);
        const save = async (testId: string) => { await act(async () => { fireEvent.click(screen.getByTestId(testId)); }); await settle(); };
        fireEvent.click(within(r()).getByRole('button', { name: /^Condition: Flyable\. Report damage on OWN 02/ }));
        await settle();
        expect(within(screen.getByRole('dialog')).getByText('Report damage')).toBeInTheDocument();
        await save('condition-save');
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_condition', { userShipId: 9002, condition: 'needs_work' });
        fireEvent.click(within(r()).getByRole('button', { name: /^Berth: .*\. Move OWN 02/ }));
        await settle();
        await save('berth-save');
        expect(h.rpc).toHaveBeenCalledWith('fleet:move_berth', { userShipId: 9002, berthId: 7 });
        fireEvent.click(within(r()).getByRole('button', { name: /^Org may: .*Change the claim level of OWN 02/ }));
        await settle();
        await save('claim-save');
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_claim_level', { userShipId: 9002, level: 'pledged' });
        fireEvent.click(within(r()).getByRole('button', { name: 'More for OWN 02' }));
        await settle();
        await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Retire from the register' })); });
        await settle();
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByText('Sold'));
        const confirm = within(dialog).getByText(/^Type .* to confirm/).textContent ?? '';
        const name = confirm.replace(/^Type /, '').replace(/ to confirm.*$/, '');
        // A mistyped name holds Retire it (never a press that does nothing and says nothing).
        fireEvent.change(screen.getByTestId('retire-confirm'), { target: { value: `${name}X` } });
        expect(screen.getByTestId('retire-save')).toBeDisabled();
        fireEvent.change(screen.getByTestId('retire-confirm'), { target: { value: name } });
        expect(screen.getByTestId('retire-save')).not.toBeDisabled();
        await save('retire-save');
        expect(h.rpc).toHaveBeenCalledWith('fleet:retire_hull', { userShipId: 9002, reason: 'sold', confirmName: name });
    });

    it('a Client never reaches My hangar or its controls, and nothing is read', async () => {
        h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        await show();
        expect(screen.getByTestId('fleet-refused')).toBeInTheDocument();
        expect(document.querySelector('[data-hull-row]')).toBeNull();
        expect(h.reads).toEqual([]);
    });
});

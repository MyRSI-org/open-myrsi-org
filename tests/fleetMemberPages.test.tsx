import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { render as rtlRender, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Fleet's shell and the member's half (My hangar, Register a hull, the hull record, the ladder)
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - a Client never reaches Fleet, whatever their grants (nothing is read for them);
//   - each destination is on its own permission and is absent (never greyed) without it; an address naming one the
//     viewer cannot open lands on their landing, as a correction;
//   - each hull-record control is on its own server-decided flag (`can`): the owner's controls are absent for staff;
//   - a private hull is never named to anyone but its owner (the read never sends one; the page never invents one);
//   - A read that failed says so ("Couldn't read"), never a zero or an empty hangar; the record has one 404.

const h = vi.hoisted(() => ({
    viewer: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    page: null as string | null,
    hull: null as number | null,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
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
    useNavigation: () => ({ fleetPage: h.page, fleetHull: h.hull, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/FleetContext', () => ({
    useFleet: () => ({ userShips: [], fleetGroups: [], refreshFleet: async () => undefined, setUserShips: () => undefined, setFleetGroups: () => undefined, setShipCatalog: () => undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const key = q.split('&')[0];
            const raw = h.subsets[key];
            const v = typeof raw === 'function' ? (raw as (q: string) => unknown)(q) : raw;
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            if (v === 404) throw Object.assign(new Error('404'), { status: 404 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { FLEET_UPDATE_EVENT } = await import('../components/views/fleet/useFleetRead');

const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string | null, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: true, ship: model, name, loadoutNotes: null,
    claimLevel: 'visible', condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const hangar = (rows: unknown[], over: Record<string, unknown> = {}) => ({
    hulls: { status: 'ok', rows },
    ahead: { status: 'ok', rows: [] },
    summary: { status: 'ok', registered: rows.length, flyable: rows.length, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null },
    ...over,
});
const berths = { berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: null, maxSize: 'capital', capacity: 8, storageOnly: false, sortOrder: 0, occupants: 3 }] }, unplaced: { status: 'ok', count: 0 } };
const CAN_NONE = { setClaim: false, edit: false, reportOrMove: false, retire: false, requestBooking: false, askClaim: false, book: false };
// A loan as its full readers get it (fleet_hull, fleet_hangar), and a row's loan flags.
const DAY = 86_400_000;
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
const loanOf = (id: string, userShipId: number, over: Record<string, unknown> = {}) => ({
    id, userShipId, source: 'issued', borrowerId: 14, borrowerLabel: null, lentById: 3, issuedAt: isoIn(-6 * DAY), dueAt: isoIn(2 * DAY),
    conditionOut: 'flyable', note: null, extendedCount: 0, nudgedAt: null, state: 'out', daysOverdue: 0, ...over,
});
const LOAN_NONE = { returnLoan: false, extendLoan: false, nudgeLoan: false, nameBorrower: false };
const LOAN_ALL = { returnLoan: true, extendLoan: true, nudgeLoan: true, nameBorrower: false };
const record = (hullOver: Record<string, unknown>, can: Partial<typeof CAN_NONE> & Record<string, boolean>) => ({
    hull: hull(1184, 'ALBATROSS', hullOver),
    berth: { status: 'ok', berth: null },
    committed: { status: 'ok', rows: [] },
    history: { status: 'ok', rows: [{ id: 1, kind: 'registered', fromLabel: null, toLabel: 'ALBATROSS', actorId: 3, operation: null, createdAt: '2026-01-01T00:00:00Z' }], next: null },
    flownOn: { status: 'ok', count: 2 },
    can: { ...CAN_NONE, ...can },
});

async function show() {
    const view = render(<FleetManagerView />);
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const asMember = () => { h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 }; h.perms = new Set(['fleet:manage_own', 'fleet:view']); };
const asOfficer = () => { h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 }; h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']); };
// The module header's sections are real links (open in a new tab); the phone's section button is not one.
const tabs = () => within(screen.getByRole('navigation', { name: 'Fleet' })).queryAllByRole('link').map((t) => t.textContent);

beforeEach(() => {
    asMember();
    h.page = null;
    h.hull = null;
    h.subsets = { fleet_hangar: hangar([hull(1, 'ALBATROSS')]), fleet_berths: berths };
    h.reads = [];
    h.rpc.mockReset();
    h.openFleet.mockReset();
    h.replaceFleet.mockReset();
});

describe('the shell: who reaches Fleet, and which destinations they see', () => {
    it('a Client never reaches Fleet, even holding every fleet permission, and nothing is read for them', async () => {
        h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        h.page = 'hangar';
        await show();
        expect(screen.getByTestId('fleet-refused')).toHaveTextContent("You can't open Fleet.");
        expect(screen.queryByRole('navigation', { name: 'Fleet' })).toBeNull();
        expect(h.reads).toEqual([]);
    });

    it('a member sees My hangar, Hulls and Diagrams only, and lands on My hangar', async () => {
        await show();
        expect(tabs()).toEqual(['My hangar', 'Hulls', 'Diagrams']);
        // The header names the module, never who is looking; a member has no Setup.
        expect(document.querySelector('[data-module-header]')).not.toHaveTextContent('Mira Sovik');
        expect(screen.queryByTestId('fleet-setup-open')).toBeNull();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hangar');
    });

    it('Fleet staff see Overview, My hangar, Hulls, Bookings, Maintenance and Diagrams, land on the Overview, and have Setup as an action', async () => {
        asOfficer();
        await show();
        expect(tabs()).toEqual(['Overview', 'My hangar', 'Hulls', 'Bookings', 'Maintenance', 'Diagrams']);
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'overview');
        expect(screen.getByTestId('fleet-setup-open')).toHaveTextContent('Setup');
        cleanup();
        h.page = 'bookings';
        await show();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'bookings');
        expect(screen.getByTestId('fleet-page-bookings')).toBeInTheDocument();
    });

    it('each destination is on its own permission: fleet:view alone sees Hulls and Diagrams, landing on Hulls', async () => {
        h.perms = new Set(['fleet:view']);
        h.subsets.fleet_register = { hulls: { status: 'ok', rows: [], hullsMeta: { cap: 10000, returned: 0, saturated: false, oldestIncludedAt: null } }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } };
        await show();
        expect(tabs()).toEqual(['Hulls', 'Diagrams']);
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hulls');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Fleet');
        expect(screen.queryByTestId('fleet-setup-open')).toBeNull();
    });

    it('fleet:manage_own alone reads the Fleet header with no section row and no links', async () => {
        h.perms = new Set(['fleet:manage_own']);
        await show();
        expect(screen.queryByRole('navigation', { name: 'Fleet' })).toBeNull();
        expect(document.querySelector('[data-page-bar-links]')).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Fleet' })).toBeInTheDocument();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hangar');
    });

    it('an address naming a staff page lands a member on their landing, as a correction (never a push)', async () => {
        h.page = 'setup';
        await show();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hangar');
        expect(h.replaceFleet).toHaveBeenCalledWith('hangar', null);
        expect(h.openFleet).not.toHaveBeenCalled();
    });
});

describe('My hangar (1b)', () => {
    it('leads with the hulls the member owns, sorted by what needs them, the private one dimmed and locked', async () => {
        h.subsets.fleet_hangar = hangar([
            hull(1, 'ALBATROSS'),
            hull(2, 'SECOND WIND', { condition: 'needs_work' }),
            hull(3, 'PROSPECTOR', { claimLevel: 'private' }),
        ], { summary: { status: 'ok', registered: 3, flyable: 2, needsWork: 1, private: 1, retired: 0, soonestCoverLapse: null } });
        await show();
        const rows = screen.getAllByRole('listitem').filter((li) => li.hasAttribute('data-hull-row'));
        expect(rows.map((r) => r.getAttribute('data-hull-row'))).toEqual(['2', '1', '3']);
        expect(rows[2]).toHaveAttribute('data-private');
        expect(within(rows[2]).getByLabelText('Private')).toBeInTheDocument();
        expect(screen.getByTestId('hangar-count')).toHaveTextContent('3');
        // Nothing committed: the band is not drawn at all (never a box that says only "nothing").
        expect(screen.queryByTestId('hangar-committed')).toBeNull();
    });

    it('a request on the member’s hull is theirs to answer: Approve answers it through answer_booking', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'PISCES')], {
            ahead: { status: 'ok', rows: [{ id: '0b4f1c2e-1111-4222-8333-444455556666', userShipId: 1, state: 'requested', holderKind: 'operation', startsAt: '2026-10-07T19:00:00Z', endsAt: '2026-10-07T22:00:00Z', requestedUntil: '2026-10-07T18:00:00Z', operation: { visible: true, id: 'op', name: 'TIDE LINE' }, mineToAnswer: true, createdBy: 1 }] },
        });
        h.rpc.mockResolvedValue({});
        await show();
        const band = screen.getByTestId('hangar-committed');
        expect(band).toHaveTextContent('Op TIDE LINE');
        await act(async () => { fireEvent.click(within(band).getByRole('button', { name: 'Approve' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:answer_booking', { bookingId: '0b4f1c2e-1111-4222-8333-444455556666', approve: true });
    });

    it('A hangar that could not be read says so, never "No hulls yet" or a zero', async () => {
        h.subsets.fleet_hangar = 500;
        await show();
        expect(screen.getByTestId('hangar-unavailable')).toHaveTextContent("Couldn't read your hangar.");
        expect(screen.queryByTestId('hangar-empty')).toBeNull();
        expect(screen.queryByTestId('hangar-count')).toBeNull();
    });

    it('A failed summary block says so beside rows that did load', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS')], { summary: { status: 'unavailable' } });
        await show();
        expect(screen.getByText("Couldn't read your totals.")).toBeInTheDocument();
        expect(screen.queryByTestId('hangar-count')).toBeNull();
        expect(screen.getAllByRole('listitem').some((li) => li.getAttribute('data-hull-row') === '1')).toBe(true);
    });

    it('an empty hangar is one line, the way to register, and the org\'s count from the berths read', async () => {
        h.subsets.fleet_hangar = hangar([]);
        await show();
        expect(screen.getByTestId('hangar-empty')).toHaveTextContent('No hulls yet.');
        // The empty state's eyebrow is the card's header: the accent, as in the hangar's other two states.
        expect(within(screen.getByTestId('hangar-empty')).getByText('Your hangar').className).toMatch(/\btext-accent\b/);
        // Hangar A holds 3 and nothing is unplaced: the org's state, private hulls counted, before the one line.
        expect(screen.getByTestId('hangar-empty-org')).toHaveTextContent('Org has 3 hulls on paper');
        fireEvent.click(screen.getByTestId('hangar-empty-org'));
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null);
        fireEvent.click(screen.getByTestId('register-hull-open'));
        expect(h.openFleet).toHaveBeenCalledWith('register', null);
    });

    it('An empty hangar whose berths read failed claims no org count (never "0 hulls on paper")', async () => {
        h.subsets.fleet_hangar = hangar([]);
        h.subsets.fleet_berths = 500;
        await show();
        expect(screen.queryByTestId('hangar-empty-org')).toBeNull();
    });

    it('a hangar that could not be read keeps Register a hull beside the line (registering never needs the hangar)', async () => {
        h.subsets.fleet_hangar = 500;
        await show();
        expect(within(screen.getByTestId('hangar-unavailable')).getByTestId('register-hull-open')).toBeInTheDocument();
    });

    it('With the bookings unread, NEXT says "Not loaded" (never "Free"), and the lent hull stays in COMMITTED under the line', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS'), hull(2, 'MERCY', { lentOut: true })], {
            ahead: { status: 'unavailable' },
            outOnLoan: { status: 'ok', rows: [{ userShipId: 2, loan: loanOf('a1000000-0000-4000-8000-000000000002', 2), can: LOAN_NONE }] },
        });
        await show();
        const band = screen.getByTestId('hangar-committed');
        expect(band).toHaveTextContent("Couldn't read your bookings.");
        expect(within(band).getByText('MERCY')).toBeInTheDocument();
        const row = screen.getAllByRole('listitem').find((li) => li.getAttribute('data-hull-row') === '1') as HTMLElement;
        expect(row.querySelector('[data-next]')).toHaveTextContent('Not loaded');
        expect(row).not.toHaveTextContent('Free');
    });

    it('a lent hull reads Lent out in the berth cell and NEXT never repeats it', async () => {
        h.subsets.fleet_hangar = hangar([hull(2, 'MERCY', { lentOut: true, berthId: 7 })]);
        await show();
        const row = screen.getAllByRole('listitem').find((li) => li.getAttribute('data-hull-row') === '2') as HTMLElement;
        expect(row.querySelector('[data-berth]')).toHaveTextContent('Lent out');
        expect(row.querySelector('[data-next]')).toHaveTextContent('Free');
    });

    it('a berths read still in flight is a quiet placeholder, never "Berth not loaded"', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS', { berthId: 7 })]);
        h.subsets.fleet_berths = new Promise(() => undefined);
        await show();
        expect(screen.queryByText('Berth not loaded')).toBeNull();
        expect(document.querySelector('[data-berth="loading"]')).not.toBeNull();
    });

    it('re-reads on Fleet\'s realtime signal and when the tab comes back into view (members never hear the staff channel)', async () => {
        await show();
        const count = () => h.reads.filter((q) => q === 'fleet_hangar').length;
        const before = count();
        await act(async () => { window.dispatchEvent(new Event(FLEET_UPDATE_EVENT)); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(count()).toBe(before + 1);
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(count()).toBe(before + 2);
    });
});

describe('the hull record (1d)', () => {
    it('round-trips its id into the read, and a 404 is one line for every reason', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = 404;
        await show();
        expect(h.reads).toContain('fleet_hull&id=1184');
        expect(screen.getByTestId('hull-missing')).toHaveTextContent('That hull could not be opened.');
    });

    it('a failed read is "Couldn’t load", never the 404', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = 500;
        await show();
        expect(screen.queryByTestId('hull-missing')).toBeNull();
        expect(screen.getByText("Couldn't read this hull.")).toBeInTheDocument();
    });

    it('the owner’s controls follow `can`: claim, condition, berth, markers, reserve, retire (the name, notes, star and cover are edited where they show)', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = record({}, { setClaim: true, edit: true, reportOrMove: true, retire: true, book: true });
        await show();
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        const actions = within(rail).getAllByRole('button').map((b) => b.getAttribute('data-action'));
        // The Lent out switch left the rail (Lend it and the carried loan's question replace it, on their own flags).
        expect(actions).toEqual(['claim', 'condition', 'berth', 'reserve', 'storage', 'retire', 'remove']);
        expect(within(rail).queryByText('Request a booking')).toBeNull();
    });

    it('the rail\'s cards carry their consequence from data in hand: the bookings that stand, the berth\'s count', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = { ...record({ berthId: 7 }, { setClaim: true, reportOrMove: true }), berth: { status: 'ok', berth: { id: 7, name: 'Hangar A' } } };
        await show();
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        expect(within(rail).getByText('Nothing is booked on it.')).toBeInTheDocument();
        expect(within(rail).getByText('Hangar A is at 3 of 8.')).toBeInTheDocument();
    });

    it('A bookings read that failed is never "nothing stands": no Remove, and Retire cancels "any booking"', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = { ...record({}, { setClaim: true, edit: true, retire: true }), committed: { status: 'unavailable' } };
        await show();
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        expect(within(rail).queryByRole('button', { name: 'Remove it instead' })).toBeNull();
        expect(within(rail).getByText(/Cancels any booking on it\./)).toBeInTheDocument();
        expect(within(rail).getByText('Any booking on it stands.')).toBeInTheDocument();
        expect(within(rail).queryByText('Nothing is booked on it.')).toBeNull();
    });

    it('retire asks for the words the server checks: a hull with no name and no catalogue model is "your ship"', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = record({ name: null, ship: null }, { retire: true });
        await show();
        await act(async () => { fireEvent.click(within(screen.getByRole('complementary', { name: 'What you can do' })).getByRole('button', { name: /Retire from the register/ })); });
        expect(screen.getByText('Type your ship to confirm')).toBeInTheDocument();
    });

    it('the history pages on the kit Pager, one page at a time; older pages are dropped when page 1 moves (a new event never hides the old boundary row)', async () => {
        h.hull = 1184;
        const ev = (id: number, to: string) => ({ id, kind: 'name', fromLabel: null, toLabel: to, actorId: null, operation: null, createdAt: '2026-01-01T00:00:00Z' });
        let page1 = [ev(10, 'TEN')];
        h.subsets.fleet_hull = (q: string) => ({
            ...record({}, {}),
            history: q.includes('before=') ? { status: 'ok', rows: [ev(5, 'FIVE')], next: null } : { status: 'ok', rows: page1, next: { before: '2026-01-01T00:00:00Z', beforeId: 10 } },
        });
        await show();
        // No list-end button; the kit Pager's Older reads the page after the last line shown.
        expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
        const pager = within(screen.getByTestId('hull-history')).getByRole('navigation', { name: 'History pages' });
        await act(async () => { fireEvent.click(within(pager).getByRole('button', { name: 'Older' })); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(screen.getByTestId('hull-history')).toHaveTextContent('Renamed FIVE');
        expect(screen.getByTestId('hull-history')).not.toHaveTextContent('Renamed TEN');
        expect(pager).toHaveTextContent('Page 2');
        expectFocusAtPageTop(screen.getByTestId('hull-history').querySelector('ol')!, 'History, page 2');
        page1 = [ev(11, 'ELEVEN'), ev(10, 'TEN')];
        await act(async () => { window.dispatchEvent(new Event(FLEET_UPDATE_EVENT)); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        const history = screen.getByTestId('hull-history');
        expect(history).toHaveTextContent('Renamed ELEVEN');
        expect(history).not.toHaveTextContent('Renamed FIVE');
        expect(within(history).getByRole('navigation', { name: 'History pages' })).toHaveTextContent('Page 1');
        expect(within(history).getByRole('button', { name: 'Older' })).toBeInTheDocument();
    });

    it('fleet staff on a member’s pledged hull: Request a booking and Report damage, never the owner’s controls', async () => {
        asOfficer();
        h.hull = 1184;
        h.subsets.fleet_hull = record({ mine: false, claimLevel: 'pledged', loadoutNotes: undefined }, { reportOrMove: true, requestBooking: true });
        await show();
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        const actions = within(rail).getAllByRole('button').map((b) => b.getAttribute('data-action'));
        expect(actions).toEqual(['request', 'condition', 'berth']);
        // The staff cards carry no explainer line.
        expect(screen.queryByText('For an operation. Its owner answers.')).toBeNull();
        for (const owner of ['Change claim level', 'Name and notes', 'Retire from the register', 'Set cover', 'Reserve it for yourself']) {
            expect(screen.queryByText(owner)).toBeNull();
        }
        // A pledged hull's loadout notes are not the org's to read: no Loadout band at all.
        expect(screen.queryByTestId('hull-loadout')).toBeNull();
    });

    it('each staff control is on its own flag: Ask to pledge only where askClaim says so', async () => {
        asOfficer();
        h.hull = 1184;
        h.subsets.fleet_hull = record({ mine: false, claimLevel: 'visible', loadoutNotes: undefined }, { askClaim: true });
        await show();
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        expect(within(rail).getAllByRole('button').map((b) => b.getAttribute('data-action'))).toEqual(['ask']);
    });

    it('a viewer with no flag sees no rail at all (hidden, never greyed)', async () => {
        h.perms = new Set(['fleet:view']);
        h.hull = 1184;
        h.subsets.fleet_hull = record({ mine: false, loadoutNotes: undefined }, {});
        await show();
        expect(screen.queryByRole('complementary', { name: 'What you can do' })).toBeNull();
        expect(screen.queryByTestId('hull-action-row')).toBeNull();
        expect(screen.queryByRole('button', { name: /Retire/ })).toBeNull();
    });

    it('another member’s unnamed hull reads as its model and owner, never as an invented name', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = record({ mine: false, name: null, loadoutNotes: undefined }, {});
        await show();
        expect(screen.getByTestId('hull-title')).toHaveTextContent('Carrack (M. Sovik)');
    });
});

describe('My hangar’s two loan groups', () => {
    const LOAN_A = 'a1000000-0000-4000-8000-00000000000a';
    const LOAN_B = 'a1000000-0000-4000-8000-00000000000b';
    const theirs = hull(50, 'NOMAD', { mine: false, ownerId: 9, owner: { id: 9, name: 'Jo Vance', avatarUrl: null }, claimLevel: 'loanable' });

    it('Out on loan and Lent to you lead the promises, each with its overdue flag; the owner’s acts follow the row’s can, the borrower’s row has none', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS'), hull(2, 'MERCY', { lentOut: true })], {
            ahead: { status: 'ok', rows: [{ id: '0b4f1c2e-1111-4222-8333-444455556666', userShipId: 1, state: 'held', holderKind: 'operation', startsAt: isoIn(DAY), endsAt: isoIn(DAY + 3_600_000), requestedUntil: null, operation: { visible: true, id: 'op', name: 'TIDE LINE' }, mineToAnswer: false, createdBy: 1 }] },
            outOnLoan: { status: 'ok', rows: [{ userShipId: 2, loan: loanOf(LOAN_A, 2, { state: 'overdue', daysOverdue: 2, dueAt: isoIn(-2 * DAY) }), can: LOAN_ALL }] },
            lentToYou: { status: 'ok', rows: [{ hull: theirs, loan: loanOf(LOAN_B, 50, { borrowerId: 3, lentById: 9, state: 'overdue', daysOverdue: 1 }) }] },
        });
        h.rpc.mockResolvedValue({});
        await show();
        const band = screen.getByTestId('hangar-committed');
        const text = band.textContent ?? '';
        // The promises with other people attached come first, then this week's bookings.
        expect(text.indexOf('Out on loan')).toBeLessThan(text.indexOf('Lent to you'));
        expect(text.indexOf('Lent to you')).toBeLessThan(text.indexOf('Op TIDE LINE'));
        const out = band.querySelector('[data-out-loan="2"]') as HTMLElement;
        expect(out).toHaveTextContent('2 days overdue');
        expect(out).toHaveTextContent('went out flyable');
        expect(within(out).getAllByRole('button').map((b) => b.textContent)).toEqual(['MERCY', 'Record the return', 'Nudge the borrower', 'Extend the loan']);
        const lent = band.querySelector('[data-lent-to-you="50"]') as HTMLElement;
        expect(lent).toHaveTextContent('NOMAD · lent to you by');
        expect(lent).toHaveTextContent('1 day overdue');
        // The borrower's only control here: the name, which opens the record.
        expect(within(lent).getAllByRole('button').map((b) => b.textContent)).toEqual(['NOMAD']);
        fireEvent.click(within(lent).getByRole('button', { name: 'NOMAD' }));
        expect(h.openFleet).toHaveBeenCalledWith(null, 50);
        await act(async () => { fireEvent.click(within(out).getByRole('button', { name: 'Nudge the borrower' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:nudge_loan', { loanId: LOAN_A });
    });

    it('an act the row withholds is not drawn; a carried loan asks for Name them and It’s back, which returns it as it left', async () => {
        h.subsets.fleet_hangar = hangar([hull(2, 'MERCY', { lentOut: true }), hull(3, 'PISCES', { lentOut: true })], {
            outOnLoan: { status: 'ok', rows: [
                { userShipId: 2, loan: loanOf(LOAN_A, 2, { source: 'unrecorded', borrowerId: null, lentById: null, issuedAt: null, dueAt: null, conditionOut: null }), can: { ...LOAN_NONE, returnLoan: true, nameBorrower: true } },
                { userShipId: 3, loan: loanOf(LOAN_B, 3), can: LOAN_NONE },
            ] },
        });
        h.rpc.mockResolvedValue({});
        await show();
        const carried = document.querySelector('[data-out-loan="2"]') as HTMLElement;
        expect(carried).toHaveTextContent('lent out, nobody recorded');
        expect(within(carried).getAllByRole('button').map((b) => b.textContent)).toEqual(['MERCY', 'Name them', 'It’s back']);
        expect(within(document.querySelector('[data-out-loan="3"]') as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(['PISCES']);
        await act(async () => { fireEvent.click(within(carried).getByRole('button', { name: 'It’s back' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:return_loan', { loanId: LOAN_A, outcome: 'as_left' });
    });

    it('Loans that could not be read say so, never "nothing out"; the row menu holds no Lent out switch', async () => {
        h.subsets.fleet_hangar = hangar([], {
            hulls: { status: 'ok', rows: [hull(2, 'MERCY', { lentOut: true })], can: { 2: { setClaim: true, edit: true, reportOrMove: true, retire: true } } },
            outOnLoan: { status: 'unavailable' }, lentToYou: { status: 'unavailable' },
        });
        await show();
        const band = screen.getByTestId('hangar-committed');
        expect(band).toHaveTextContent("Couldn't read your hulls out on loan.");
        expect(band).toHaveTextContent("Couldn't read the hulls lent to you.");
        fireEvent.click(screen.getByRole('button', { name: 'More for MERCY' }));
        await act(async () => { await Promise.resolve(); });
        expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Report damage', 'Move berth', 'Retire from the register']);
    });

    // A member named to fly a hull an ally lent the org finds it here, by model, even with no hull of their own; nothing of
    // the lender's is drawn, and the row opens nothing (the hull's record is the lender's).
    it('a hull an ally lent the org for this member to fly sits in Lent to you, by model, with no hull of their own', async () => {
        h.subsets.fleet_hangar = hangar([], {
            summary: { status: 'ok', registered: 0, flyable: 0, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null },
            lentToYou: { status: 'ok', rows: [] },
            lentByAllies: { status: 'ok', rows: [{ loanId: LOAN_B, model: 'Cutlass Black', manufacturer: 'Drake', dueAt: isoIn(-DAY), overdue: true, daysOverdue: 1 }] },
        });
        await show();
        const group = screen.getByTestId('hangar-lent-to-you');
        const row = group.querySelector(`[data-ally-lent="${LOAN_B}"]`) as HTMLElement;
        expect(row).toHaveTextContent('Cutlass Black · lent by an allied org, for you to fly');
        expect(row).toHaveTextContent('1 day overdue');
        expect(within(row).queryAllByRole('button')).toEqual([]);
    });

    it('The allied part that could not be read says so', async () => {
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS')], { lentToYou: { status: 'ok', rows: [] }, lentByAllies: { status: 'unavailable' } });
        await show();
        expect(screen.getByTestId('hangar-committed')).toHaveTextContent("Couldn't read the hulls an ally lent you.");
    });
});

describe('The hull record’s loan and claim bands', () => {
    const LOAN_ID = 'a1000000-0000-4000-8000-0000000000c1';

    it('the loan in full to its full readers: the facts, Nudge and Extend on their flags; Record the return leads the rail, once', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = { ...record({ lentOut: true }, { returnLoan: true, nudgeLoan: true, extendLoan: true }), loan: { status: 'ok', loan: loanOf(LOAN_ID, 1184, { note: 'Fuel is low' }) } };
        h.rpc.mockResolvedValue({});
        await show();
        const band = screen.getByTestId('hull-loan');
        expect(band).toHaveAttribute('data-loan', 'full');
        for (const fact of ['Lent by', 'Held by', 'Out since', 'Due back', 'Went out']) expect(band).toHaveTextContent(fact);
        expect(band).toHaveTextContent('Handover note from the owner:');
        expect(within(band).getAllByRole('button').map((b) => b.textContent)).toEqual(['Nudge the borrower', 'Extend the loan']);
        const rail = screen.getByRole('complementary', { name: 'What you can do' });
        expect(within(rail).getAllByRole('button').map((b) => b.getAttribute('data-action'))).toContain('return');
        await act(async () => { fireEvent.click(within(band).getByRole('button', { name: 'Nudge the borrower' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:nudge_loan', { loanId: LOAN_ID });
    });

    it('anyone else who may open the hull reads "On loan" only, exactly as the read sends it', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = { ...record({ mine: false, lentOut: true }, {}), loan: { status: 'ok', loan: { onLoan: true } } };
        await show();
        const band = screen.getByTestId('hull-loan');
        expect(band).toHaveAttribute('data-loan', 'on-loan');
        expect(band).toHaveTextContent('It is out on loan.');
        expect(band).not.toHaveTextContent('Held by');
    });

    it('a borrower reads the loan in full and is offered no control of the owner’s, nor any loan act', async () => {
        h.hull = 1184;
        h.viewer = { id: 14, name: 'Bea Borrow', organizationId: 'org-1', roleId: 4 };
        h.perms = new Set(['fleet:manage_own']);
        h.subsets.fleet_hull = { ...record({ mine: false, ownerId: 3, lentOut: true, claimLevel: 'loanable' }, {}), loan: { status: 'ok', loan: loanOf(LOAN_ID, 1184, { state: 'overdue', daysOverdue: 3 }) } };
        await show();
        const band = screen.getByTestId('hull-loan');
        expect(band).toHaveTextContent('3 days overdue');
        expect(within(band).queryAllByRole('button')).toEqual([]);
        expect(screen.queryByRole('complementary', { name: 'What you can do' })).toBeNull();
        expect(screen.queryByTestId('hull-action-row')).toBeNull();
    });

    it('A loan that could not be read says so; none open draws no band', async () => {
        h.hull = 1184;
        h.subsets.fleet_hull = { ...record({}, {}), loan: { status: 'unavailable' } };
        await show();
        expect(screen.getByTestId('hull-loan')).toHaveTextContent("Couldn't read its loan.");
        cleanup();
        h.subsets.fleet_hull = { ...record({}, {}), loan: { status: 'ok', loan: null } };
        await show();
        expect(screen.queryByTestId('hull-loan')).toBeNull();
    });

    it('the claim band: destroyed how long ago, the timer it opened with, its days left; Settle now only where reportOrMove holds', async () => {
        h.hull = 1184;
        const claim = { status: 'ok', claim: { openedAt: isoIn(-4 * DAY), dueAt: isoIn(3 * DAY - 60_000) } };
        h.subsets.fleet_hull = { ...record({ condition: 'destroyed' }, { reportOrMove: true }), claim };
        h.rpc.mockResolvedValue({});
        await show();
        const band = screen.getByTestId('hull-claim');
        expect(band).toHaveTextContent('Destroyed 4 days ago.');
        expect(band).toHaveTextContent('Claim timer set by the org at 7 days.');
        expect(band).toHaveTextContent('3 days left');
        await act(async () => { fireEvent.click(within(band).getByRole('button', { name: 'Settle now' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:settle_claim', { userShipId: 1184 });
        cleanup();
        h.subsets.fleet_hull = { ...record({ condition: 'destroyed' }, {}), claim: { status: 'ok', claim: { openedAt: isoIn(-DAY), dueAt: null } } };
        await show();
        expect(screen.getByTestId('hull-claim')).toHaveTextContent('No claim timer: settled by hand.');
        expect(screen.queryByRole('button', { name: 'Settle now' })).toBeNull();
    });
});

describe('Register a hull (1c)', () => {
    const catalog = { status: 'ok', rows: [model, { ...model, id: 2, name: 'Cutlass Red', manufacturer: 'Drake' }], catalogMeta: { cap: 1000, returned: 2, saturated: false, oldestIncludedAt: null } };

    it('nothing is written until a model is chosen; then one register_hull with the chosen rung', async () => {
        h.page = 'register';
        h.subsets.fleet_catalog = catalog;
        h.rpc.mockResolvedValue({ userShipId: 501, warnings: [] });
        await show();
        await act(async () => { fireEvent.click(screen.getByTestId('register-submit')); });
        expect(screen.getByRole('alert')).toHaveTextContent('Pick a model from the catalogue.');
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.getByTestId('catalog-count')).toHaveTextContent('2 of 2');
        fireEvent.click(screen.getByRole('button', { name: /Carrack/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /What do you call it/ }), { target: { value: 'ALBATROSS' } });
        fireEvent.click(screen.getByLabelText('Pledge'));
        expect(screen.getByTestId('register-claim-line')).toHaveTextContent('The org may plan with ALBATROSS.');
        await act(async () => { fireEvent.click(screen.getByTestId('register-submit')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:register_hull', { shipId: 1, customName: 'ALBATROSS', berthId: null, claimLevel: 'pledged' });
        expect(h.openFleet).toHaveBeenCalledWith(null, 501);
    });

    it('"Owned by the org" is fleet staff’s alone, and fixes the hull at Loan out', async () => {
        h.page = 'register';
        h.subsets.fleet_catalog = catalog;
        await show();
        expect(screen.queryByTestId('register-org-owned')).toBeNull();
        cleanup();
        asOfficer();
        h.rpc.mockResolvedValue({ userShipId: 9, warnings: [] });
        await show();
        fireEvent.click(screen.getByRole('switch', { name: 'Owned by the org' }));
        expect(screen.queryByTestId('register-claim-line')).toBeNull();
        expect(screen.queryByRole('radio', { name: 'Private' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Carrack/ }));
        await act(async () => { fireEvent.click(screen.getByTestId('register-submit')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:register_hull', { shipId: 1, customName: null, berthId: null, orgOwned: true });
    });

    it('A catalogue that could not be read says so, never "empty"', async () => {
        h.page = 'register';
        h.subsets.fleet_catalog = 500;
        await show();
        expect(screen.getByText("Couldn't read the catalogue.")).toBeInTheDocument();
        expect(screen.queryByTestId('catalog-empty')).toBeNull();
    });

    it('an empty catalogue names who fixes it, and draws no filters and no Register', async () => {
        h.page = 'register';
        h.subsets.fleet_catalog = { status: 'ok', rows: [], catalogMeta: { cap: 1000, returned: 0, saturated: false, oldestIncludedAt: null } };
        await show();
        expect(screen.getByTestId('catalog-empty')).toHaveTextContent('Ask an admin to sync the ship catalogue.');
        expect(screen.queryByRole('searchbox', { name: 'Search the catalogue' })).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Manufacturer' })).toBeNull();
        expect(screen.queryByTestId('register-submit')).toBeNull();
    });

    it('A capped catalogue says its cap from the read, never a hard-coded figure', async () => {
        h.page = 'register';
        h.subsets.fleet_catalog = { ...catalog, catalogMeta: { cap: 500, returned: 500, saturated: true, oldestIncludedAt: null } };
        await show();
        expect(screen.getByTestId('catalog-capped')).toHaveTextContent('The catalogue shows its first 500 models.');
    });
});

describe('the roster card everywhere: who a hangar line and a hull record name carries the chip’s link and card', () => {
    const LOAN_A = 'a1000000-0000-4000-8000-00000000000a';
    const LOAN_B = 'a1000000-0000-4000-8000-00000000000b';
    const BOOKING = '0b4f1c2e-1111-4222-8333-444455556666';
    async function showWithRoster() {
        const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui');
        const byId = new Map([[1, { id: 1, name: 'Tom Halloran' }], [9, { id: 9, name: 'Jo Vance' }], [14, { id: 14, name: 'Bea Borrow' }]]);
        render(<MemberChipRosterContext value={{ ...EMPTY_MEMBER_CHIP_ROSTER, byId: byId as never }}><FleetManagerView /></MemberChipRosterContext>);
        for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    }
    const opens = (el: HTMLElement, name: string) => within(el).getByRole('link', { name: `Open ${name}'s record` });

    it('My hangar: who booked a hull, who has one out on loan and whose hull is lent to the viewer', async () => {
        h.perms.add('user:view:roster'); // the record's own gate: the Personnel row's
        const theirs = hull(50, 'NOMAD', { mine: false, ownerId: 9, owner: { id: 9, name: 'Jo Vance', avatarUrl: null }, claimLevel: 'loanable' });
        h.subsets.fleet_hangar = hangar([hull(1, 'ALBATROSS'), hull(2, 'MERCY', { lentOut: true })], {
            ahead: { status: 'ok', rows: [{ id: BOOKING, userShipId: 1, state: 'held', holderKind: 'operation', startsAt: isoIn(DAY), endsAt: isoIn(DAY + 3_600_000), requestedUntil: null, operation: { visible: true, id: 'op', name: 'TIDE LINE' }, mineToAnswer: false, createdBy: 1 }] },
            outOnLoan: { status: 'ok', rows: [{ userShipId: 2, loan: loanOf(LOAN_A, 2), can: LOAN_NONE }] },
            lentToYou: { status: 'ok', rows: [{ hull: theirs, loan: loanOf(LOAN_B, 50, { borrowerId: 3, lentById: 9 }) }] },
        });
        await showWithRoster();
        const band = screen.getByTestId('hangar-committed');
        expect(opens(band.querySelector(`[data-booking="${BOOKING}"]`) as HTMLElement, 'Tom Halloran')).toHaveTextContent('Tom Halloran');
        expect(opens(band.querySelector('[data-out-loan="2"]') as HTMLElement, 'Bea Borrow')).toBeInTheDocument();
        expect(opens(band.querySelector('[data-lent-to-you="50"]') as HTMLElement, 'Jo Vance')).toBeInTheDocument();
    });

    it('a hull record: who booked it and who made each history line', async () => {
        h.perms.add('user:view:roster');
        h.hull = 1184;
        h.subsets.fleet_hull = {
            ...record({}, {}),
            committed: { status: 'ok', rows: [{ id: BOOKING, userShipId: 1184, state: 'held', holderKind: 'operation', startsAt: isoIn(DAY), endsAt: isoIn(DAY + 3_600_000), requestedUntil: null, operation: { visible: true, id: 'op', name: 'TIDE LINE' }, mineToAnswer: false, createdBy: 1 }] },
            history: { status: 'ok', rows: [{ id: 1, kind: 'registered', fromLabel: null, toLabel: 'ALBATROSS', actorId: 9, operation: null, createdAt: '2026-01-01T00:00:00Z' }], next: null },
        };
        await showWithRoster();
        expect(opens(screen.getByTestId('hull-committed'), 'Tom Halloran')).toBeInTheDocument();
        expect(opens(screen.getByTestId('hull-history'), 'Jo Vance')).toBeInTheDocument();
    });
});

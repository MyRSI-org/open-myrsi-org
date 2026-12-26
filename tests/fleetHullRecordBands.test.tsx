import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// The hull record's repair band and rail
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - the live repair is drawn to anyone who may open the hull (its state, the report, what is wrong, the cost); Paid from
//     only where the read carries the account; a repair that could not be read says so; none open draws no band;
//   - Report damage (the owner, the open loan's borrower) or Raise a repair (fleet staff) only on `can.raiseRepair`, and it
//     sends fleet:raise_repair with what was written, nothing before something is;
//   - Set the condition offers Flyable, and the claim dialog the Private rung, only on `can.markFlyable` and `can.setPrivate`
//     (never over a live repair: REPAIR_OPEN), the current choice always drawn;
//   - the repair history lines read in words.

const h = vi.hoisted(() => ({
    viewer: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    hull: null as number | null,
    subsets: {} as Record<string, unknown>,
    rpc: vi.fn(),
    confirm: vi.fn(async (_o: Record<string, unknown>) => true),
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
    useNavigation: () => ({ fleetPage: null, fleetHull: h.hull, openFleet: vi.fn(), replaceFleet: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/FleetContext', () => ({
    useFleet: () => ({ userShips: [], fleetGroups: [], refreshFleet: async () => undefined, setUserShips: () => undefined, setFleetGroups: () => undefined, setShipCatalog: () => undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const DAY = 86_400_000;
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const HULL_ID = 1184;
const hull = (extra: Record<string, unknown> = {}) => ({
    id: HULL_ID, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: true, ship: model, name: 'ALBATROSS', loadoutNotes: null,
    claimLevel: 'visible', condition: 'needs_work', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const CAN_NONE = { setClaim: false, edit: false, reportOrMove: false, retire: false, requestBooking: false, askClaim: false, book: false };
const REPAIR_ID = 'b00c0000-0000-4000-8000-0000000000a1';
const repairOf = (over: Record<string, unknown> = {}) => ({
    id: REPAIR_ID, state: 'open', raisedAt: isoIn(-3 * DAY), report: 'Left wing scraped on landing.', fault: null, estimate: null, cost: null, readyBy: null, version: 0, ...over,
});
const record = (o: { hull?: Record<string, unknown>; can?: Record<string, boolean>; repair?: unknown; loan?: unknown; history?: unknown[] } = {}) => ({
    hull: hull(o.hull),
    berth: { status: 'ok', berth: null },
    committed: { status: 'ok', rows: [] },
    history: { status: 'ok', rows: o.history ?? [{ id: 1, kind: 'registered', fromLabel: null, toLabel: 'ALBATROSS', actorId: 3, operation: null, createdAt: '2026-01-01T00:00:00Z' }], next: null },
    flownOn: { status: 'ok', count: 2 },
    loan: o.loan ?? { status: 'ok', loan: null },
    repair: o.repair === undefined ? { status: 'ok', repair: null } : o.repair,
    claim: { status: 'ok', claim: null },
    can: { ...CAN_NONE, ...(o.can ?? {}) },
});

async function show() {
    const view = render(<FleetManagerView />);
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const rail = () => screen.queryByRole('complementary', { name: 'What you can do' });
const railKeys = () => { const r = rail(); return r ? within(r).getAllByRole('button').map((b) => b.getAttribute('data-action')) : []; };
const openFromRail = async (key: string) => {
    fireEvent.click((rail() as HTMLElement).querySelector(`[data-action="${key}"]`) as HTMLElement);
    await settle();
    return screen.getByRole('dialog');
};
const asOwner = () => { h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 }; h.perms = new Set(['fleet:manage_own', 'fleet:view']); };
const asOfficer = () => { h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 }; h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']); };

beforeEach(() => {
    cleanup();
    asOwner();
    h.hull = HULL_ID;
    h.subsets = { fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } } };
    h.rpc.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
});

describe('one h1', () => {
    it('the record keeps its own title as the one h1 at the record title size; the bar names none', async () => {
        asOfficer();
        h.perms = new Set(['fleet:view']);
        h.subsets.fleet_hull = record({ hull: { mine: false } });
        await show();
        const title = screen.getByTestId('hull-title');
        expect(screen.getByRole('heading', { level: 1 })).toBe(title);
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(title.closest('[data-page-bar]')).toBeNull();
        expect(title.className).toMatch(/(^|\s)text-\[24px\](\s|$)/);
        expect(title.className).toMatch(/(^|\s)sm:text-\[26px\](\s|$)/);
        expect(title.className).not.toMatch(/md:text-/);
    });

    it('while the title is the owner\'s name field, the bar keeps the one h1', async () => {
        h.subsets.fleet_hull = record({ can: { edit: true } });
        await show();
        expect(screen.queryByTestId('hull-title')).toBeNull();
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(screen.getByRole('heading', { level: 1 }).closest('[data-page-bar]')).not.toBeNull();
    });
});

describe('the repair band (anyone who may open the hull)', () => {
    it('open: its state and age, the report in quotes, the cost; no Paid from without the account in the read', async () => {
        asOfficer();
        h.perms = new Set(['fleet:view']);
        h.subsets.fleet_hull = record({ hull: { mine: false }, repair: { status: 'ok', repair: repairOf({ cost: 240_000 }) } });
        await show();
        const band = screen.getByTestId('hull-repair');
        expect(band).toHaveAttribute('data-repair-state', 'open');
        expect(band.querySelector('[data-repair-mark]')).toHaveTextContent('Open · Raised 3 days ago');
        expect(band.querySelector('[data-repair-report] q')).toHaveTextContent('Left wing scraped on landing.');
        expect(band.querySelector('[data-repair-fact="cost"]')).toHaveTextContent('240,000');
        expect(band.querySelector('[data-repair-stain]')).not.toBeNull();
        expect(band.querySelector('[data-repair-fact="account"]')).toBeNull();
        expect(within(band).queryAllByRole('button')).toEqual([]);
    });

    it('in hand: what is wrong, the estimate, ready by, no stain; Paid from where the read gives the account, or that none is named', async () => {
        asOfficer();
        h.subsets.fleet_hull = record({ hull: { mine: false }, repair: { status: 'ok', repair: repairOf({ state: 'in_hand', fault: 'Quantum drive dead', estimate: 90_000, readyBy: '2026-11-04', account: { id: 3, name: 'Hangar fund' } }) } });
        await show();
        const band = screen.getByTestId('hull-repair');
        expect(band.querySelector('[data-repair-mark]')).toHaveTextContent('In hand');
        expect(band.querySelector('[data-repair-fact="fault"]')).toHaveTextContent('Quantum drive dead');
        expect(band.querySelector('[data-repair-fact="estimate"]')).toHaveTextContent('90,000');
        expect(band.querySelector('[data-repair-fact="readyBy"]')).toHaveTextContent('2026-11-04');
        expect(band.querySelector('[data-repair-fact="account"]')).toHaveTextContent('Hangar fund');
        expect(band.querySelector('[data-repair-stain]')).toBeNull();
        cleanup();
        h.subsets.fleet_hull = record({ hull: { mine: false }, repair: { status: 'ok', repair: repairOf({ account: null }) } });
        await show();
        expect(screen.getByTestId('hull-repair').querySelector('[data-repair-fact="account"]')).toHaveTextContent('Not named yet');
    });

    it('Withdraw the report on can.withdrawRepair alone: asked first, then fleet:withdraw_repair; a no sends nothing', async () => {
        h.subsets.fleet_hull = record({ can: { reportOrMove: true, withdrawRepair: true }, repair: { status: 'ok', repair: repairOf() } });
        h.rpc.mockResolvedValue({ version: 1 });
        await show();
        const press = async () => {
            await act(async () => { fireEvent.click(within(screen.getByTestId('hull-repair')).getByRole('button', { name: 'Withdraw the report' })); });
            await settle();
        };
        h.confirm.mockResolvedValueOnce(false);
        await press();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'The job ends and the ship is marked flyable.', confirmText: 'Withdraw' }));
        expect(h.rpc).not.toHaveBeenCalled();
        await press();
        expect(h.rpc).toHaveBeenCalledWith('fleet:withdraw_repair', { repairId: REPAIR_ID });
        cleanup();
        h.subsets.fleet_hull = record({ can: { reportOrMove: true }, repair: { status: 'ok', repair: repairOf() } });
        await show();
        expect(within(screen.getByTestId('hull-repair')).queryAllByRole('button')).toEqual([]);
    });

    it('A repair that could not be read says so; none open draws no band', async () => {
        h.subsets.fleet_hull = record({ repair: { status: 'unavailable' } });
        await show();
        expect(screen.getByTestId('hull-repair')).toHaveTextContent("Couldn't read its repair.");
        cleanup();
        h.subsets.fleet_hull = record({ repair: { status: 'ok', repair: null } });
        await show();
        expect(screen.queryByTestId('hull-repair')).toBeNull();
    });
});

describe('the rail: Report damage, Raise a repair (on can.raiseRepair)', () => {
    it('the owner reports damage: nothing is sent until something is written, then fleet:raise_repair with it', async () => {
        h.subsets.fleet_hull = record({ hull: { condition: 'flyable' }, can: { reportOrMove: true, raiseRepair: true, markFlyable: true } });
        h.rpc.mockResolvedValue({ repairId: REPAIR_ID });
        await show();
        expect(railKeys()).toEqual(['repair', 'condition', 'berth']);
        const rail1 = rail() as HTMLElement;
        expect(rail1.querySelector('[data-action="repair"]')).toHaveTextContent('Report damage');
        expect(rail1.querySelector('[data-action="condition"]')).toHaveTextContent('Set the condition');
        const dialog = await openFromRail('repair');
        expect(within(dialog).getByRole('heading', { name: 'Report damage' })).toBeInTheDocument();
        expect(screen.getByTestId('repair-raise')).toBeDisabled();
        fireEvent.change(screen.getByTestId('repair-report'), { target: { value: '  Scraped the left wing.  ' } });
        expect(screen.getByTestId('repair-raise')).not.toBeDisabled();
        await act(async () => { fireEvent.click(screen.getByTestId('repair-raise')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:raise_repair', { userShipId: HULL_ID, report: 'Scraped the left wing.' });
    });

    it('fleet staff on a member’s hull read it as Raise a repair', async () => {
        asOfficer();
        h.subsets.fleet_hull = record({ hull: { mine: false, condition: 'flyable' }, can: { reportOrMove: true, raiseRepair: true, requestBooking: true } });
        await show();
        expect((rail() as HTMLElement).querySelector('[data-action="repair"]')).toHaveTextContent('Raise a repair');
        const dialog = await openFromRail('repair');
        expect(within(dialog).getByRole('heading', { name: 'Raise a repair' })).toBeInTheDocument();
    });

    it('the open loan’s borrower holds no owner’s control, yet reports damage on the hull they hold', async () => {
        h.viewer = { id: 14, name: 'Bea Borrow', organizationId: 'org-1', roleId: 4 };
        h.perms = new Set(['fleet:manage_own']);
        const loan = {
            id: 'a1000000-0000-4000-8000-0000000000c1', userShipId: HULL_ID, source: 'issued', borrowerId: 14, borrowerLabel: null, lentById: 3, issuedAt: isoIn(-2 * DAY),
            dueAt: isoIn(3 * DAY), conditionOut: 'flyable', note: null, extendedCount: 0, nudgedAt: null, state: 'out', daysOverdue: 0,
        };
        h.subsets.fleet_hull = record({ hull: { mine: false, claimLevel: 'loanable', condition: 'flyable', lentOut: true }, loan: { status: 'ok', loan }, can: { raiseRepair: true } });
        h.rpc.mockResolvedValue({ repairId: REPAIR_ID });
        await show();
        expect(railKeys()).toEqual(['repair']);
        expect((rail() as HTMLElement).querySelector('[data-action="repair"]')).toHaveTextContent('Report damage');
        await openFromRail('repair');
        fireEvent.change(screen.getByTestId('repair-report'), { target: { value: 'Shield generator failed.' } });
        await act(async () => { fireEvent.click(screen.getByTestId('repair-raise')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:raise_repair', { userShipId: HULL_ID, report: 'Shield generator failed.' });
    });

    it('without the flag (a live repair, or the read withheld it) there is no Report damage', async () => {
        h.subsets.fleet_hull = record({ can: { reportOrMove: true }, repair: { status: 'ok', repair: repairOf() } });
        await show();
        expect(railKeys()).toEqual(['condition', 'berth']);
        expect(screen.queryByText('Report damage')).toBeNull();
    });
});

describe('Flyable and the Private rung over a live repair', () => {
    it('Set the condition offers no Flyable while the repair stands, and says closing it does; with none, Flyable is offered', async () => {
        h.subsets.fleet_hull = record({ can: { reportOrMove: true, markFlyable: false }, repair: { status: 'ok', repair: repairOf() } });
        await show();
        expect((rail() as HTMLElement).querySelector('[data-action="condition"]')).toHaveTextContent('Closing its repair makes it flyable.');
        let dialog = await openFromRail('condition');
        expect(within(dialog).queryByRole('radio', { name: /^Flyable/ })).toBeNull();
        expect(within(dialog).getByRole('radio', { name: /^Needs work/ })).toBeChecked();
        cleanup();
        h.subsets.fleet_hull = record({ can: { reportOrMove: true, markFlyable: true } });
        await show();
        expect((rail() as HTMLElement).querySelector('[data-action="condition"]')).toHaveTextContent('Flyable puts it back in every count.');
        dialog = await openFromRail('condition');
        expect(within(dialog).getByRole('radio', { name: /^Flyable/ })).toBeInTheDocument();
    });

    it('the claim dialog draws the Private rung only on can.setPrivate; a hull already Private keeps it drawn', async () => {
        h.subsets.fleet_hull = record({ can: { setClaim: true, setPrivate: false }, repair: { status: 'ok', repair: repairOf() } });
        await show();
        let dialog = await openFromRail('claim');
        expect(within(dialog).queryByRole('radio', { name: /^Private/ })).toBeNull();
        expect(within(dialog).getByRole('radio', { name: /^Pledge/ })).toBeInTheDocument();
        cleanup();
        h.subsets.fleet_hull = record({ hull: { claimLevel: 'private' }, can: { setClaim: true, setPrivate: false }, repair: { status: 'ok', repair: repairOf() } });
        await show();
        dialog = await openFromRail('claim');
        expect(within(dialog).getByRole('radio', { name: /^Private/ })).toBeChecked();
        cleanup();
        h.subsets.fleet_hull = record({ can: { setClaim: true, setPrivate: true } });
        await show();
        dialog = await openFromRail('claim');
        expect(within(dialog).getByRole('radio', { name: /^Private/ })).toBeInTheDocument();
    });
});

describe('the repair history lines, as writes them', () => {
    it('raised, taken in hand, repaired and withdrawn read in words', async () => {
        const line = (id: number, to: string) => ({ id, kind: 'repair', fromLabel: null, toLabel: to, actorId: 3, operation: null, createdAt: isoIn(-id * DAY) });
        h.subsets.fleet_hull = record({ history: [line(1, 'Repair withdrawn'), line(2, 'Repaired'), line(3, 'Repair in hand'), line(4, 'Repair raised')] });
        await show();
        const items = within(screen.getByTestId('hull-history')).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(items.map((t) => ['Repair withdrawn', 'Repaired', 'Repair taken in hand', 'Repair raised'].find((s) => t.includes(s)))).toEqual(['Repair withdrawn', 'Repaired', 'Repair taken in hand', 'Repair raised']);
    });
});

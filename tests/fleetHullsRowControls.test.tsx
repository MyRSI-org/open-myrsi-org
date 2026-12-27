import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Row controls over a live repair
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - Hulls asked for repair states: Mark flyable only on the rows fleet_maintenance flags (setCondition's rule on the
//     server: never over a live repair, REPAIR_OPEN); a row it does not flag, or a read that sends no flag, has none;
//   - Overview's Action required: the same flag;
//   - My hangar's rows: the claim dialog offers the Private rung, and the condition dialog Flyable, only on the row's own
//     flags (setPrivate, markFlyable), the current choice always drawn.

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: null as string | null,
    query: {} as Record<string, unknown>,
    openFleet: vi.fn(),
    rerender: null as null | (() => void),
    replaceFleet: vi.fn((page: string | null, _hull?: number | null, q?: Record<string, unknown>) => { if (page === h.page && q !== undefined) { h.query = q; h.rerender?.(); } }),
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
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
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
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

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name,
    claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: true, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const ALBATROSS = hull(11, 'ALBATROSS');
const SECOND = hull(12, 'SECOND WIND', { condition: 'needs_work' });
const DRY = hull(17, 'DRYDOCK', { condition: 'in_repair' });
const register = (rows: unknown[]) => ({
    hulls: { status: 'ok', rows, hullsMeta: { cap: 10000, returned: rows.length, saturated: false, oldestIncludedAt: null } },
    funnel: { status: 'ok', onPaper: rows.length, shared: rows.length, keptPrivate: 0, flyableNow: 1, needWork: 2, bookedNow: 0, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] },
    privateByCapability: { status: 'ok', counts: {} },
});
const maintenance = (needsWork: Record<string, unknown>) => ({
    conditions: { status: 'ok', flyable: 1, needsWork: 1, inRepair: 1, destroyed: 0 },
    needsWork: { status: 'ok', rows: [SECOND, DRY], marks: [{ userShipId: 12, at: at(now - 3 * DAY), actorId: 5 }, { userShipId: 17, at: at(now - 11 * DAY), actorId: 5 }], ...needsWork },
    cover: { status: 'ok', lti: 0, lapsingSoon: [], lapsed: [], notRecorded: 0 },
    claims: { status: 'ok', rows: [], withheld: 0 },
});
const calendar = () => ({ window: { startsAt: at(now), endsAt: at(now + 7 * DAY) }, hulls: { status: 'ok', rows: [ALBATROSS, SECOND, DRY] }, bookings: { status: 'ok', rows: [] } });
const loans = () => ({ open: { status: 'ok', rows: [], counts: { out: 0, overdue: 0 }, withheld: 0 }, returned: { status: 'ok', rows: [], withheld: 0 } });
const hangar = (rows: unknown[], can: Record<string, unknown>) => ({
    hulls: { status: 'ok', rows, can }, ahead: { status: 'ok', rows: [] },
    summary: { status: 'ok', registered: rows.length, flyable: 0, needsWork: rows.length, private: 0, retired: 0, soonestCoverLapse: null },
    outOnLoan: { status: 'ok', rows: [] }, lentToYou: { status: 'ok', rows: [] },
});

async function show() {
    const view = render(<FleetManagerView />);
    h.rerender = () => view.rerender(<FleetManagerView />);
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
const rowOf = (id: number) => document.querySelector(`[data-hull-row="${id}"]`) as HTMLElement;

beforeEach(() => {
    cleanup();
    h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 };
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
    h.page = null;
    h.query = {};
    h.openFleet.mockReset();
    h.rpc.mockReset();
    h.reads = [];
    h.subsets = {
        fleet_register: register([ALBATROSS, SECOND, DRY]), fleet_calendar: calendar(), fleet_loans: loans(),
        fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } },
        fleet_groups: { groups: { status: 'ok', rows: [] } },
    };
});

describe('Hulls asked for repair states: Mark flyable on the read’s own flag (never over a live repair)', () => {
    beforeEach(() => { h.page = 'hulls'; h.query = { state: 'needs_work,in_repair' }; });

    it('only the row the server flags offers Mark flyable, and it is the lead; the one with a live repair has none', async () => {
        h.subsets.fleet_maintenance = maintenance({ can: { 12: { markFlyable: true }, 17: { markFlyable: false } } });
        h.rpc.mockResolvedValue({});
        await show();
        expect(rowOf(17)).toHaveTextContent('pending 11 days');
        expect(rowOf(17).querySelector('[data-action="mark-flyable"]')).toBeNull();
        expect(rowOf(12).querySelector('[data-action="mark-flyable"]')).toHaveAttribute('data-lead', 'true');
        await act(async () => { fireEvent.click(within(rowOf(12)).getByRole('button', { name: 'Mark flyable' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_condition', { userShipId: 12, condition: 'flyable' });
    });

    it('a read that sends no flag draws no Mark flyable on any row (hidden, never a control the server refuses)', async () => {
        h.subsets.fleet_maintenance = maintenance({});
        await show();
        expect(rowOf(12)).toBeInTheDocument();
        expect(document.querySelector('[data-action="mark-flyable"]')).toBeNull();
    });
});

describe('Overview’s Action required: Mark flyable on the same flag', () => {
    it('the hull with a live repair is listed without Mark flyable; the other keeps it', async () => {
        h.subsets.fleet_maintenance = maintenance({ can: { 12: { markFlyable: true }, 17: { markFlyable: false } } });
        await show();
        const nw = screen.getByTestId('overview-needs-you');
        expect(nw).toHaveTextContent('DRYDOCK');
        expect(nw).toHaveTextContent('SECOND WIND');
        const marks = within(nw).getAllByRole('button', { name: 'Mark flyable' });
        expect(marks).toHaveLength(1);
        expect(marks[0].closest('li')).toHaveTextContent('SECOND WIND');
    });
});

describe('My hangar’s rows: the Private rung and Flyable on the row’s own flags', () => {
    const MINE = hull(21, 'OWN 01', { mine: true, ownerId: 1, owner: { id: 1, name: 'Tom Halloran', avatarUrl: null }, claimLevel: 'visible', condition: 'needs_work' });
    const ALL = { setClaim: true, edit: true, reportOrMove: true, retire: true };
    const openOn = async (action: 'claim' | 'condition') => {
        fireEvent.click(rowOf(21).querySelector(`[data-action="${action}"]`) as HTMLElement);
        await settle();
        return screen.getByRole('dialog');
    };
    const closeIt = async (dialog: HTMLElement) => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await settle();
    };

    it('while a repair is live (both flags false): no Private rung and no Flyable; the other choices stay', async () => {
        h.page = 'hangar';
        h.subsets.fleet_hangar = hangar([MINE], { 21: { ...ALL, setPrivate: false, markFlyable: false } });
        await show();
        const claim = await openOn('claim');
        expect(within(claim).queryByRole('radio', { name: /^Private/ })).toBeNull();
        for (const rung of [/^Visible/, /^Pledge/, /^Loanable/]) expect(within(claim).getByRole('radio', { name: rung })).toBeInTheDocument();
        await closeIt(claim);
        const cond = await openOn('condition');
        expect(within(cond).queryByRole('radio', { name: /^Flyable/ })).toBeNull();
        for (const c of [/^Needs work/, /^In repair/, /^Destroyed/]) expect(within(cond).getByRole('radio', { name: c })).toBeInTheDocument();
    });

    it('with no live repair (both flags true) both are offered; a row whose read sends neither flag offers neither', async () => {
        h.page = 'hangar';
        h.subsets.fleet_hangar = hangar([MINE], { 21: { ...ALL, setPrivate: true, markFlyable: true } });
        await show();
        const claim = await openOn('claim');
        expect(within(claim).getByRole('radio', { name: /^Private/ })).toBeInTheDocument();
        await closeIt(claim);
        expect(within(await openOn('condition')).getByRole('radio', { name: /^Flyable/ })).toBeInTheDocument();
        cleanup();
        h.subsets.fleet_hangar = hangar([MINE], { 21: ALL });
        await show();
        const bare = await openOn('claim');
        expect(within(bare).queryByRole('radio', { name: /^Private/ })).toBeNull();
        await closeIt(bare);
        expect(within(await openOn('condition')).queryByRole('radio', { name: /^Flyable/ })).toBeNull();
    });
});

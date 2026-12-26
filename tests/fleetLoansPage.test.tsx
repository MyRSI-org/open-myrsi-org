import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Maintenance › Loans: the open loans as LoanCards, overdue first; the header's "N out · N overdue" from the read's
// exact counts; Record the return, Nudge <name> and Extend the loan each only where the row's `can` allows it AND the
// viewer holds fleet:manage_own (hidden, never greyed); a carried loan's Name them and It's back; the return dialog's
// three choices and their sentences, the berth pre-filled; returned in 30 days below; a failed read is Unavailable in
// words, never 0 or "nothing out"; each write re-reads.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: 'maintenance' as string | null,
    query: { tab: 'loans' } as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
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
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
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

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui');

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const model = { id: 2, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: null, size: 'small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 7, owner: { id: 7, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name,
    claimLevel: 'loanable', condition: 'flyable', berthId: 101, coverUntil: null, coverLti: true, lentOut: true, inStorage: false, isPrimary: false,
    capability: 'medical', size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const loan = (id: string, userShipId: number, extra: Record<string, unknown> = {}) => ({
    id, userShipId, source: 'issued', borrowerId: 14, borrowerLabel: null, lentById: 7, issuedAt: at(now - 4 * DAY), dueAt: at(now + 3 * DAY),
    conditionOut: 'flyable', note: null, extendedCount: 0, nudgedAt: null, state: 'out', daysOverdue: 0, ...extra,
});
const ALL = { returnLoan: true, extendLoan: true, nudgeLoan: true, nameBorrower: false };
const NONE = { returnLoan: false, extendLoan: false, nudgeLoan: false, nameBorrower: false };
const L_SOON = 'aaaaaaaa-0000-4000-8000-000000000001';
const L_LATE = 'aaaaaaaa-0000-4000-8000-000000000002';
const L_CARRIED = 'aaaaaaaa-0000-4000-8000-000000000003';
const L_BACK = 'aaaaaaaa-0000-4000-8000-000000000004';
const loans = (over: Record<string, unknown> = {}) => ({
    open: {
        status: 'ok', counts: { out: 3, overdue: 1 }, withheld: 0,
        rows: [
            // The server's order is not trusted: the overdue loan arrives second.
            { hull: hull(31, 'FREELANCER'), loan: loan(L_SOON, 31), can: ALL },
            { hull: hull(32, 'MERCY'), loan: loan(L_LATE, 32, { dueAt: at(now - 2 * DAY), state: 'overdue', daysOverdue: 2, note: 'Please refuel before you bring it back.' }), can: ALL },
            { hull: hull(33, 'DRIFT'), loan: loan(L_CARRIED, 33, { source: 'unrecorded', borrowerId: null, lentById: null, issuedAt: null, dueAt: null, conditionOut: null }), can: { ...NONE, returnLoan: true, nameBorrower: true } },
        ],
    },
    returned: { status: 'ok', withheld: 0, rows: [{ hull: hull(34, 'NOMAD', { lentOut: false }), loan: { ...loan(L_BACK, 34), returnedAt: at(now - 5 * DAY), returnedById: 7, outcome: 'needs_work' } }] },
    ...over,
});
const berths = { berths: { status: 'ok', rows: [{ id: 101, name: 'Hangar A', platformLocationId: null, site: null, maxSize: 'large', capacity: 4, storageOnly: false, sortOrder: 1, occupants: 2, largestHeld: null }, { id: 102, name: 'B-07', platformLocationId: null, site: null, maxSize: 'large', capacity: 4, storageOnly: false, sortOrder: 2, occupants: 0, largestHeld: null }] }, unplaced: { status: 'ok', count: 0 } };

const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[14, { id: 14, name: 'Bea Borrow' }], [7, { id: 7, name: 'Mira Sovik' }]]) as never };
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() {
    render(<MemberChipRosterContext value={roster}><FleetManagerView /></MemberChipRosterContext>);
    await settle();
}
const card = (loanId: string) => screen.getByTestId(`loan-${loanId}`);
const acts = (loanId: string) => within(card(loanId)).queryAllByRole('button').map((b) => b.textContent).filter((t) => !['FREELANCER', 'MERCY', 'DRIFT'].includes(t ?? ''));

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
    h.page = 'maintenance';
    h.query = { tab: 'loans' };
    h.subsets = { fleet_loans: loans(), fleet_berths: berths, fleet_calendar: 500 };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
});

describe('Maintenance › Loans', () => {
    it('overdue first, then due soonest, the carried loan last; "N days overdue" on the late card; the header says the counts', async () => {
        await show();
        const order = screen.getAllByTestId(/^loan-/).map((el) => el.getAttribute('data-testid'));
        expect(order).toEqual([`loan-${L_LATE}`, `loan-${L_SOON}`, `loan-${L_CARRIED}`]);
        expect(within(card(L_LATE)).getByText('2 days overdue')).toHaveClass('text-warn');
        expect(card(L_LATE)).toHaveAttribute('data-overdue', 'true');
        expect(card(L_SOON)).not.toHaveAttribute('data-overdue');
        expect(screen.getByText('3 out · 1 overdue')).toBeInTheDocument();
        // The facts, and the carried loan's "Not recorded" where nothing was recorded (never a blank).
        expect(within(card(L_CARRIED)).getAllByText('Not recorded')).toHaveLength(5);
        expect(within(card(L_LATE)).getByText(/Handover note from the owner/)).toHaveAttribute('data-capture', 'classified');
        expect(screen.getByTestId(`returned-${L_BACK}`)).toHaveTextContent('Needs work');
    });

    it('the three acts on an issued loan, Name them and It’s back on a carried one, for a holder of both permissions', async () => {
        await show();
        expect(acts(L_LATE)).toEqual(['Record the return', 'Nudge Bea Borrow', 'Extend the loan']);
        expect(acts(L_CARRIED)).toEqual(['Name them', 'It’s back']);
    });

    it('each act is hidden (not greyed) where the row’s flag says no', async () => {
        h.subsets.fleet_loans = loans({ open: { status: 'ok', counts: { out: 1, overdue: 0 }, withheld: 0, rows: [{ hull: hull(31, 'FREELANCER'), loan: loan(L_SOON, 31), can: { ...ALL, nudgeLoan: false } }] } });
        await show();
        expect(acts(L_SOON)).toEqual(['Record the return', 'Extend the loan']);
        cleanup();
        h.subsets.fleet_loans = loans({ open: { status: 'ok', counts: { out: 1, overdue: 0 }, withheld: 0, rows: [{ hull: hull(31, 'FREELANCER'), loan: loan(L_SOON, 31), can: NONE }] } });
        await show();
        expect(acts(L_SOON)).toEqual([]);
        expect(card(L_SOON).querySelector('[data-loan-acts]')).toBeNull();
        expect(card(L_SOON).querySelector('button[disabled]')).toBeNull();
    });

    it('a fleet:manage holder without fleet:manage_own sees no act, whatever the row’s flags say', async () => {
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        for (const id of [L_LATE, L_SOON, L_CARRIED]) expect(acts(id), id).toEqual([]);
    });

    it('a failed read is Unavailable in words: no count, no "Nothing out", no header fact', async () => {
        h.subsets.fleet_loans = 500;
        await show();
        expect(screen.getByText('Couldn\'t read the loans.')).toBeInTheDocument();
        expect(screen.queryByText(/\bout\b · |Nothing out|Nothing is out on loan|^0/)).toBeNull();
        cleanup();
        h.subsets.fleet_loans = loans({ open: { status: 'unavailable' } });
        await show();
        expect(screen.getByText('Couldn\'t read the loans out.')).toBeInTheDocument();
        expect(screen.queryByText('Nothing is out on loan.')).toBeNull();
        expect(screen.queryByText(/out · /)).toBeNull();
        // Empty only on a success.
        cleanup();
        h.subsets.fleet_loans = loans({ open: { status: 'ok', counts: { out: 0, overdue: 0 }, withheld: 0, rows: [] } });
        await show();
        expect(screen.getByTestId('loans-none')).toHaveTextContent('Nothing is out on loan.');
        expect(screen.getByText('Nothing out')).toBeInTheDocument();
    });

    it('a loan on a hull the viewer may not open is counted, never named', async () => {
        h.subsets.fleet_loans = loans({ open: { status: 'ok', counts: { out: 2, overdue: 0 }, withheld: 1, rows: [{ hull: hull(31, 'FREELANCER'), loan: loan(L_SOON, 31), can: ALL }] } });
        await show();
        expect(screen.getByTestId('loans-withheld')).toHaveTextContent('1 more loan is on a hull you can’t open.');
    });

    it("who held a returned loan carries the chip's link and card, as the open loan's holder does (the roster card everywhere)", async () => {
        h.perms.add('user:view:roster'); // the record's own gate: the Personnel row's
        await show();
        const back = screen.getByTestId(`returned-${L_BACK}`);
        expect(within(back).getByRole('link', { name: "Open Bea Borrow's record" })).toHaveTextContent('Bea Borrow');
        expect(within(card(L_SOON)).getByRole('link', { name: "Open Bea Borrow's record" })).toBeInTheDocument();
    });
});

describe('the acts and their writes', () => {
    it('Record the return: the three choices, each with its sentence; the berth pre-filled; the write, then a re-read', async () => {
        await show();
        fireEvent.click(within(card(L_LATE)).getByRole('button', { name: 'Record the return' }));
        await settle();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByTestId('return-berth')).toHaveValue('101');
        expect(within(dialog).getByTestId('return-sentence')).toHaveTextContent(/as it left/i);
        fireEvent.click(within(dialog).getByRole('radio', { name: /Needs work/ }));
        expect(within(dialog).getByTestId('return-sentence')).toHaveTextContent('Needs work raises a repair against the hull and names Bea Borrow on it.');
        fireEvent.click(within(dialog).getByRole('radio', { name: /Did not/ }));
        expect(within(dialog).getByTestId('return-sentence')).toHaveTextContent('Did not starts an insurance claim and takes the hull out of every count until it is settled.');
        fireEvent.change(within(dialog).getByTestId('return-berth'), { target: { value: '102' } });
        const before = h.reads.filter((q) => q === 'fleet_loans').length;
        await act(async () => { fireEvent.click(within(dialog).getByTestId('return-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:return_loan', { loanId: L_LATE, outcome: 'did_not', berthId: 102 });
        expect(h.reads.filter((q) => q === 'fleet_loans').length).toBe(before + 1);
    });

    it('Nudge and Extend send their own writes; the extension stays within 30 days', async () => {
        await show();
        await act(async () => { fireEvent.click(within(card(L_LATE)).getByRole('button', { name: 'Nudge Bea Borrow' })); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:nudge_loan', { loanId: L_LATE });
        fireEvent.click(within(card(L_SOON)).getByRole('button', { name: 'Extend the loan' }));
        await settle();
        const dialog = screen.getByRole('dialog');
        await act(async () => { fireEvent.click(within(dialog).getByTestId('extend-save')); });
        await settle();
        const [, payload] = h.rpc.mock.calls.find((c) => c[0] === 'fleet:extend_loan') as unknown as [string, { loanId: string; dueAt: string }];
        expect(payload.loanId).toBe(L_SOON);
        const ahead = Date.parse(payload.dueAt) - Date.now();
        expect(ahead).toBeGreaterThan(0);
        expect(ahead).toBeLessThanOrEqual(30 * DAY);
    });

    it('a carried loan: It’s back ends it as it left', async () => {
        await show();
        await act(async () => { fireEvent.click(within(card(L_CARRIED)).getByRole('button', { name: 'It’s back' })); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:return_loan', { loanId: L_CARRIED, outcome: 'as_left' });
    });
});

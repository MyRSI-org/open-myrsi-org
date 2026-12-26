import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Lend it on the hull record, and a carried loan's question.
//   - Lend it is drawn only where the record's `can.lend` says (Loan out or org-owned, decided on the server); hidden,
//     never greyed;
//   - the borrower is picked from members who may borrow: never the hull's owner, never a Client by the Client ROLE ID,
//     never a departed member;
//   - the due date is held to 30 days; Went out is the recorded condition, shown and never sent; the note goes as typed;
//   - Record the return leads the rail for an issued loan (its flag);
//   - a carried loan asks "Who has this, and when is it due?" with Name them (fleet:name_borrower) and It's back
//     (fleet:return_loan, as it left), each on its own flag; the old Lent out switch is gone from the rail.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 7, name: 'Mira Sovik', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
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
    useNavigation: () => ({ fleetPage: null, fleetHull: 41, fleetQuery: {}, openFleet: vi.fn(), replaceFleet: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.members, members: h.members, usersMeta: { cap: 500, returned: 5, saturated: false, oldestIncludedAt: null } }) }));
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
const { dueAtOf, dueBounds } = await import('../components/views/fleet/loans/loanModel');

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const LOAN = 'bbbbbbbb-0000-4000-8000-000000000001';
const HULL = {
    id: 41, ownerId: 7, owner: { id: 7, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: true,
    ship: { id: 2, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: null, size: 'small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null },
    name: 'MERCY', loadoutNotes: null, claimLevel: 'loanable', condition: 'needs_work', berthId: null, coverUntil: null, coverLti: true, lentOut: false,
    inStorage: false, isPrimary: false, capability: 'medical', size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z',
};
const CAN = { setClaim: true, edit: true, reportOrMove: true, retire: true, requestBooking: false, askClaim: false, book: true, lend: true, returnLoan: false, extendLoan: false, nudgeLoan: false, nameBorrower: false };
const record = (over: Record<string, unknown> = {}, can: Record<string, unknown> = {}, hull: Record<string, unknown> = {}) => ({
    hull: { ...HULL, ...hull },
    berth: { status: 'ok', berth: null },
    committed: { status: 'ok', rows: [] },
    history: { status: 'ok', rows: [], next: null },
    flownOn: { status: 'ok', count: 0 },
    loan: { status: 'ok', loan: null },
    repair: { status: 'ok', repair: null },
    claim: { status: 'ok', claim: null },
    can: { ...CAN, ...can },
    ...over,
});
const carried = { id: LOAN, userShipId: 41, source: 'unrecorded', borrowerId: null, borrowerLabel: null, lentById: null, issuedAt: null, dueAt: null, conditionOut: null, note: null, extendedCount: 0, nudgedAt: null, state: 'out', daysOverdue: 0 };
const issued = { ...carried, source: 'issued', borrowerId: 14, lentById: 7, issuedAt: at(now - DAY), dueAt: at(now + 4 * DAY), conditionOut: 'flyable' };

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() {
    render(<FleetManagerView />);
    await settle();
}
const rail = () => screen.getByRole('complementary', { name: 'What you can do' });
const railKeys = () => [...rail().querySelectorAll('[data-action]')].map((b) => b.getAttribute('data-action'));

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:manage_own', 'fleet:view']);
    h.subsets = { fleet_hull: record(), fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } } };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.members = [
        { id: 7, name: 'Mira Sovik', roleId: 2, departedAt: null },
        { id: 14, name: 'Bea Borrow', roleId: 2, departedAt: null },
        { id: 15, name: 'Tom Halloran', roleId: 2, departedAt: null },
        { id: 12, name: 'Cal Client', roleId: 9, departedAt: null },
        { id: 16, name: 'Dee Departed', roleId: 2, departedAt: at(now - DAY) },
    ];
    // The rail is drawn from 1100px; jsdom draws every class, so both rows are in the document.
});

describe('Lend it', () => {
    it('is drawn only on the record’s flag (hidden, never greyed); the Lent out switch is gone from the rail', async () => {
        await show();
        expect(railKeys()).toContain('lend');
        expect(railKeys()).not.toContain('lent');
        expect(screen.queryByText('Mark it lent out')).toBeNull();
        cleanup();
        h.subsets.fleet_hull = record({}, { lend: false });
        await show();
        expect(railKeys()).not.toContain('lend');
        expect(screen.queryByRole('button', { name: 'Lend it' })).toBeNull();
    });

    it('offers members who may borrow: never the owner, a Client by its role id or a departed member', async () => {
        await show();
        fireEvent.click(within(rail()).getByRole('button', { name: /Lend it/ }));
        await settle();
        const pick = screen.getByTestId('lend-borrower');
        const names = within(pick).getAllByRole('radio').map((r) => r.closest('label')?.textContent ?? '');
        expect(names.some((n) => n.includes('Bea Borrow'))).toBe(true);
        expect(names.some((n) => n.includes('Tom Halloran'))).toBe(true);
        for (const gone of ['Mira Sovik', 'Cal Client', 'Dee Departed']) expect(names.some((n) => n.includes(gone)), gone).toBe(false);
    });

    it('sends the borrower, a due date within 30 days and the note; Went out is shown and never sent', async () => {
        await show();
        fireEvent.click(within(rail()).getByRole('button', { name: /Lend it/ }));
        await settle();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByTestId('lend-went-out')).toHaveTextContent('Needs work');
        const due = within(dialog).getByTestId('loan-due');
        expect(due).toHaveAttribute('max', dueBounds(now).max);
        expect(within(dialog).getByTestId('lend-save')).toBeDisabled();
        const bea = within(dialog).getAllByRole('radio').find((r) => r.closest('label')?.textContent?.includes('Bea Borrow')) as HTMLElement;
        fireEvent.click(bea);
        fireEvent.change(within(dialog).getByTestId('lend-note'), { target: { value: 'Refuel it, please.' } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('lend-save')); });
        await settle();
        const call = h.rpc.mock.calls.find((c) => c[0] === 'fleet:lend') as unknown as [string, Record<string, unknown>];
        expect(call[1]).toMatchObject({ userShipId: 41, borrowerId: 14, note: 'Refuel it, please.' });
        expect(Object.keys(call[1]).sort()).toEqual(['borrowerId', 'dueAt', 'note', 'userShipId']);
        const ahead = Date.parse(String(call[1].dueAt)) - Date.now();
        expect(ahead).toBeGreaterThan(0);
        expect(ahead).toBeLessThanOrEqual(30 * DAY);
        // The write re-read the record.
        expect(h.reads.filter((q) => q.startsWith('fleet_hull')).length).toBeGreaterThan(1);
    });

    it('a picked day past 30 days, or not ahead, sends nothing', () => {
        expect(dueAtOf('1999-01-01', now)).toBeNull();
        expect(dueAtOf('not a day', now)).toBeNull();
        const far = new Date(now + 40 * DAY);
        const d = `${far.getFullYear()}-${String(far.getMonth() + 1).padStart(2, '0')}-${String(far.getDate()).padStart(2, '0')}`;
        const sent = dueAtOf(d, now);
        expect(sent === null || Date.parse(sent) - now <= 30 * DAY).toBe(true);
    });
});

describe('an open loan on the record', () => {
    it('Record the return leads the rail for an issued loan, on its flag', async () => {
        h.subsets.fleet_hull = record({ loan: { status: 'ok', loan: issued } }, { lend: false, returnLoan: true }, { lentOut: true });
        await show();
        expect(railKeys()[0]).toBe('return');
        cleanup();
        h.subsets.fleet_hull = record({ loan: { status: 'ok', loan: issued } }, { lend: false, returnLoan: false }, { lentOut: true });
        await show();
        expect(railKeys()).not.toContain('return');
    });

    it('a carried loan asks its question: Name them and It’s back, each on its own flag', async () => {
        h.subsets.fleet_hull = record({ loan: { status: 'ok', loan: carried } }, { lend: false, returnLoan: true, nameBorrower: true }, { lentOut: true });
        await show();
        const q = screen.getByTestId('hull-carried-loan');
        expect(q).toHaveTextContent('Who has this, and when is it due?');
        await act(async () => { fireEvent.click(within(q).getByRole('button', { name: 'It’s back' })); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:return_loan', { loanId: LOAN, outcome: 'as_left' });
        fireEvent.click(within(q).getByRole('button', { name: 'Name them' }));
        await settle();
        const dialog = screen.getByRole('dialog', { name: /Who has this, and when is it due\?/ });
        fireEvent.click(within(dialog).getAllByRole('radio').find((r) => r.closest('label')?.textContent?.includes('Tom Halloran')) as HTMLElement);
        await act(async () => { fireEvent.click(within(dialog).getByTestId('name-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:name_borrower', expect.objectContaining({ loanId: LOAN, borrowerId: 15 }));
    });

    it('without the flags the question draws nothing to press; "On loan" alone (another viewer) asks nothing', async () => {
        h.subsets.fleet_hull = record({ loan: { status: 'ok', loan: carried } }, { lend: false, returnLoan: false, nameBorrower: false }, { lentOut: true });
        await show();
        expect(screen.queryByTestId('hull-carried-loan')).toBeNull();
        cleanup();
        h.subsets.fleet_hull = record({ loan: { status: 'ok', loan: { onLoan: true } } }, { lend: false, returnLoan: true, nameBorrower: true }, { lentOut: true, mine: false });
        await show();
        expect(screen.queryByTestId('hull-carried-loan')).toBeNull();
        expect(railKeys()).not.toContain('return');
    });
});

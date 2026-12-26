import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Maintenance › Repairs.
//   - the bare Maintenance opens Repairs: the four condition cards with their exact counts and 1k's header fact;
//   - open repairs oldest first, whatever order they arrive in: "Raised N days ago", the report in quotes, the op it
//     followed only where the read names it;
//   - every control only where the row's `can` allows it (hidden, never greyed); take, work and withdraw also need
//     fleet:manage_own, so a fleet:manage holder without it sees only Assign; a field nobody here may work is text;
//   - the in-hand fields saved on change on the version read; STALE in the server's words, then the latest shown;
//   - Paid from a picker only on `can.setAccount` with the accounts (fleet staff while Finances is on); the close
//     dialog's charge sentence; the account saved first, the close on the version it returned;
//   - the charge's state in words; Send it again only on `can.sendCharge`;
//   - Parts only with warehouse:request and Warehouse on, with the request's state;
//   - a read that failed is Unavailable in words, never 0.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage', 'warehouse:request']),
    features: { fleet: { enabled: true }, warehouse: { enabled: true } } as Record<string, unknown>,
    page: 'maintenance' as string | null,
    query: { tab: 'repairs' } as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
    toast: vi.fn(),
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
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: h.features }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: h.toast }) }));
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

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui');

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const model = { id: 2, name: 'Vulture', manufacturer: 'Aegis', role: 'Salvage', career: null, size: 'small', crewMin: 1, crewMax: 1, cargoCapacity: 12, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 7, owner: { id: 7, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name,
    claimLevel: 'loanable', condition: 'needs_work', berthId: 101, coverUntil: null, coverLti: true, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'salvage', size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const ALL = { sendCharge: false, take: true, assign: true, work: true, withdraw: true, setAccount: true };
const NONE = { sendCharge: false, take: false, assign: false, work: false, withdraw: false, setAccount: false };
const R = { older: 'aaaa0000-0000-4000-8000-000000000001', newer: 'aaaa0000-0000-4000-8000-000000000002', inHand: 'aaaa0000-0000-4000-8000-000000000003',
    waiting: 'aaaa0000-0000-4000-8000-000000000004', rejected: 'aaaa0000-0000-4000-8000-000000000005', unsent: 'aaaa0000-0000-4000-8000-000000000006',
    unsendable: 'aaaa0000-0000-4000-8000-000000000007', unknown: 'aaaa0000-0000-4000-8000-000000000008' };
const repair = (id: string, h0: ReturnType<typeof hull>, extra: Record<string, unknown> = {}) => ({
    id, hull: h0, state: 'open', raisedAt: at(now - 2 * DAY), raisedById: 7, assigneeId: null, daysWaited: 2, operation: null,
    report: 'salvage arm jammed, power plant running hot.', fault: null, estimate: null, cost: null, readyBy: null, closedAt: null, closedById: null,
    parts: null, version: 1, can: ALL, ...extra,
});
const inHand = (extra: Record<string, unknown> = {}) => repair(R.inHand, hull(33, 'FREELANCER', { orgOwned: true, ownerId: null, owner: null, condition: 'in_repair' }), {
    state: 'in_hand', daysWaited: null, assigneeId: 21, fault: 'Shield generator', estimate: 200_000, cost: 240_000, readyBy: '2026-11-04', version: 3,
    account: { id: 801, name: 'Hangar fund' }, parts: { requestId: 'r1', status: 'fulfilled' }, ...extra,
});
const closed = (id: string, name: string, charge: string, can: Record<string, boolean>) => repair(id, hull(40 + Number(id.slice(-1)), name, { condition: 'flyable' }), {
    state: 'closed', daysWaited: null, cost: 900, closedAt: at(now - DAY), closedById: 1, account: { id: 804, name: 'Ammo fund' }, charge, can: { ...NONE, ...can },
});
const repairs = (over: Record<string, unknown> = {}) => ({
    open: {
        status: 'ok', withheld: 0,
        rows: [
            // The server's order is not trusted: the newer arrives first.
            repair(R.newer, hull(31, 'MERCY'), { raisedAt: at(now - 2 * DAY), daysWaited: 2, operation: { visible: false } }),
            repair(R.older, hull(32, 'SECOND WIND'), { raisedAt: at(now - 11 * DAY), daysWaited: 11, operation: { visible: true, id: 'op-1', name: 'BLACK SAND' } }),
        ],
    },
    inHand: { status: 'ok', withheld: 0, rows: [inHand()] },
    closed: {
        status: 'ok', withheld: 0,
        rows: [
            closed(R.waiting, 'APOLLO', 'waiting', {}),
            closed(R.rejected, 'NOMAD', 'rejected', {}),
            closed(R.unsent, 'CUTTER', 'not_sent', { sendCharge: true, setAccount: true }),
            closed(R.unsendable, 'PISCES', 'not_sent', {}),
            closed(R.unknown, 'AURORA', 'unknown', {}),
        ],
    },
    accounts: { status: 'ok', rows: [{ id: 804, name: 'Ammo fund' }, { id: 801, name: 'Hangar fund' }] },
    financesOn: true,
    ...over,
});
const maintenance = (over: Record<string, unknown> = {}) => ({
    conditions: { status: 'ok', flyable: 22, needsWork: 6, inRepair: 2, destroyed: 1 },
    needsWork: { status: 'ok', rows: [] },
    cover: { status: 'ok', lti: 0, lapsingSoon: [], lapsed: [], notRecorded: 0 },
    claims: { status: 'ok', rows: [], withheld: 1 },
    ...over,
});

const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[21, { id: 21, name: 'D. Okonkwo' }], [7, { id: 7, name: 'Mira Sovik' }]]) as never };
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() {
    render(<MemberChipRosterContext value={roster}><FleetManagerView /></MemberChipRosterContext>);
    await settle();
}
const card = (id: string) => screen.getByTestId(`repair-${id}`);
const acts = (id: string) => [...card(id).querySelectorAll('[data-repair-act]')].map((b) => b.textContent);

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage', 'warehouse:request']);
    h.features = { fleet: { enabled: true }, warehouse: { enabled: true } };
    h.page = 'maintenance';
    h.query = { tab: 'repairs' };
    h.subsets = { fleet_repairs: repairs(), fleet_maintenance: maintenance(), fleet_calendar: 500 };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.toast.mockReset();
});

describe('Maintenance › Repairs', () => {
    it('the bare Maintenance opens Repairs: the tab first, the four condition cards, 1k’s header fact', async () => {
        h.query = {};
        await show();
        expect(screen.getByTestId('fleet-page-maintenance')).toHaveAttribute('data-maintenance-tab', 'repairs');
        expect(within(screen.getByTestId('maintenance-tabs')).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Repairs', 'Loans', 'Cover']);
        const cells = screen.getByTestId('repairs-conditions');
        expect([...cells.querySelectorAll('[data-condition]')].map((c) => [c.getAttribute('data-condition'), c.textContent?.match(/\d+/)?.[0]]))
            .toEqual([['flyable', '22'], ['needs_work', '6'], ['in_repair', '2'], ['destroyed', '1']]);
        expect(screen.getByText('6 need work · 2 in repair · 1 claim open')).toBeInTheDocument();
        expect(h.reads.some((q) => q.startsWith('fleet_loans'))).toBe(false);
    });

    it('1k’s header fact on Cover too; a zero part left out; nothing drawn while the conditions are unread', async () => {
        h.query = { tab: 'cover' };
        h.subsets.fleet_maintenance = maintenance({ conditions: { status: 'ok', flyable: 22, needsWork: 1, inRepair: 0, destroyed: 0 }, claims: { status: 'ok', rows: [], withheld: 2 } });
        await show();
        expect(screen.getByTestId('fleet-cover')).toBeInTheDocument();
        expect(screen.getByText('1 needs work · 2 claims open')).toBeInTheDocument();
        cleanup();
        h.subsets.fleet_maintenance = maintenance({ conditions: { status: 'unavailable' } });
        await show();
        expect(screen.queryByText(/\bneeds? work\b|claims? open|Nothing needs work/)).toBeNull();
    });

    it('open repairs oldest first, the jobs in hand under them in the same band (1k); the report in quotes after the op only where the read names it', async () => {
        const second = repair('aaaa0000-0000-4000-8000-000000000009', hull(34, 'TALON'), { state: 'in_hand', daysWaited: null, assigneeId: 7, raisedAt: at(now - 20 * DAY), version: 2 });
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 1, rows: [inHand(), second] } });
        await show();
        const order = [...screen.getByTestId('repairs-open').querySelectorAll('[data-repair-card]')].map((el) => el.getAttribute('data-testid'));
        expect(order).toEqual([`repair-${R.older}`, `repair-${R.newer}`, `repair-${second.id}`, `repair-${R.inHand}`]);
        expect(screen.queryByTestId('repairs-in_hand')).toBeNull();
        expect(screen.queryByText('In hand')).toBeNull();
        expect(screen.getByTestId('repairs-in_hand-withheld')).toHaveTextContent('1 more repair is in hand on a hull you can’t open.');
        cleanup();
        // The in-hand block unread: said in words under the open cards, never "No repair is open".
        h.subsets.fleet_repairs = repairs({ open: { status: 'ok', withheld: 0, rows: [] }, inHand: { status: 'unavailable' } });
        await show();
        expect(screen.getByText('Couldn\'t read the repairs in hand.')).toBeInTheDocument();
        expect(screen.queryByTestId('repairs-open-none')).toBeNull();
        cleanup();
        h.subsets.fleet_repairs = repairs();
        await show();
        expect(within(card(R.older)).getByText('Raised 11 days ago')).toBeInTheDocument();
        const named = card(R.older).querySelector('[data-repair-report]')!;
        expect(named.textContent).toBe('Reported after Op BLACK SAND: salvage arm jammed, power plant running hot. Nobody has picked the job up.');
        expect(named.querySelector('q')).toHaveTextContent('salvage arm jammed, power plant running hot.');
        expect(named).toHaveAttribute('data-capture', 'classified');
        expect(card(R.newer).querySelector('[data-repair-report]')!.textContent).toMatch(/^Reported: /);
        expect(card(R.older).querySelector('[data-repair-stain]')).toHaveAttribute('data-repair-stain', '11');
        expect(acts(R.older)).toEqual(['Take the job', 'Assign someone', 'Withdraw']);
        expect(within(card(R.inHand)).getByText('D. Okonkwo has it')).toBeInTheDocument();
        expect(within(card(R.older)).getByText('Aegis Vulture · Mira Sovik')).toBeInTheDocument();
        expect(within(card(R.inHand)).getByText('Aegis Vulture · org-owned')).toBeInTheDocument();
    });

    it('each control hidden (not greyed) where the row’s flag says no; a field nobody here may work is text', async () => {
        h.subsets.fleet_repairs = repairs({
            open: { status: 'ok', withheld: 0, rows: [repair(R.older, hull(32, 'SECOND WIND'), { can: { ...NONE, assign: true } })] },
            inHand: { status: 'ok', withheld: 0, rows: [inHand({ can: NONE })] },
        });
        await show();
        expect(acts(R.older)).toEqual(['Assign someone']);
        expect(acts(R.inHand)).toEqual([]);
        expect(card(R.inHand).querySelector('input, select, button[disabled]')).toBeNull();
        expect(within(card(R.inHand)).getByText('Shield generator')).toBeInTheDocument();
        expect(card(R.inHand).querySelector('[data-repair-fact="cost"]')).toHaveTextContent('240,000');
        expect(card(R.inHand).querySelector('[data-repair-fact="account"]')).toHaveTextContent('Hangar fund');
    });

    it('a fleet:manage holder without fleet:manage_own sees only Assign and the account, whatever the flags say', async () => {
        h.perms = new Set(['fleet:view', 'fleet:manage', 'warehouse:request']);
        await show();
        expect(acts(R.older)).toEqual(['Assign someone']);
        expect(acts(R.inHand)).toEqual(['Assign someone']);
        expect(card(R.inHand).querySelector('input')).toBeNull();
        expect(within(card(R.inHand)).queryByText('Ask Logistics for parts')).toBeNull();
        expect(screen.getByTestId(`repair-account-${R.inHand}`)).toBeInTheDocument();
    });

    it('a field saved on change carries the version read; STALE is said in the server’s words and the latest shown', async () => {
        await show();
        const cost = screen.getByTestId(`repair-cost-${R.inHand}`) as HTMLInputElement;
        expect(cost.value).toBe('240,000');
        h.rpc.mockRejectedValueOnce(new Error('Someone changed this a moment ago. Here is the latest.'));
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ cost: 260_000, version: 4 })] } });
        fireEvent.change(cost, { target: { value: '250000' } });
        fireEvent.blur(cost);
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:update_repair', { repairId: R.inHand, cost: 250_000, expectedVersion: 3 });
        expect(h.toast).toHaveBeenCalledWith('That did not go through', null, '', expect.objectContaining({ description: 'Someone changed this a moment ago. Here is the latest.' }));
        expect((screen.getByTestId(`repair-cost-${R.inHand}`) as HTMLInputElement).value).toBe('260,000');
        // An unchanged field writes nothing; a malformed amount is refused before any write.
        h.rpc.mockClear();
        fireEvent.blur(screen.getByTestId(`repair-fault-${R.inHand}`));
        fireEvent.change(screen.getByTestId(`repair-estimate-${R.inHand}`), { target: { value: '12k' } });
        fireEvent.blur(screen.getByTestId(`repair-estimate-${R.inHand}`));
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.getByText('A whole number of aUEC.')).toBeInTheDocument();
    });

    it('Paid from is a picker only on can.setAccount with the accounts (fleet staff while Finances is on)', async () => {
        await show();
        expect(screen.getByTestId(`repair-account-${R.inHand}`)).toHaveValue('801');
        cleanup();
        // Finances off: the read carries no accounts and no setAccount flag; the named account is said, never picked.
        h.subsets.fleet_repairs = repairs({ accounts: undefined, financesOn: false, inHand: { status: 'ok', withheld: 0, rows: [inHand({ can: { ...ALL, setAccount: false } })] } });
        await show();
        expect(screen.queryByTestId(`repair-account-${R.inHand}`)).toBeNull();
        expect(card(R.inHand).querySelector('[data-repair-fact="account"]')).toHaveTextContent('Hangar fund');
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.queryByTestId('close-account')).toBeNull();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Finances is switched off, so closing it sends no charge.');
    });

    it('the close sentence says the switch the read sent, never one guessed from the fields: a finance:view closer while Finances is on', async () => {
        // A closer with finance:view who is not fleet staff: no accounts (not fleet staff), the account named (a money reader).
        h.subsets.fleet_repairs = repairs({ accounts: undefined, financesOn: true, inHand: { status: 'ok', withheld: 0, rows: [inHand({ can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 240,000 aUEC from Hangar fund. Finance approves it.');
        cleanup();
        // Fleet staff while Finances is on, the accounts list unread: the named account still charges, and is said so.
        h.subsets.fleet_repairs = repairs({ accounts: { status: 'unavailable' }, financesOn: true, inHand: { status: 'ok', withheld: 0, rows: [inHand({ can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 240,000 aUEC from Hangar fund. Finance approves it.');
        cleanup();
        // A switch that is not true or false or null: the read is refused whole, never drawn.
        h.subsets.fleet_repairs = repairs({ financesOn: 'yes' });
        await show();
        expect(screen.queryByTestId(`repair-${R.inHand}`)).toBeNull();
    });

    it('the close sentence never states what this viewer could not tell: the switch unread, or a closer not shown the money', async () => {
        h.subsets.fleet_repairs = repairs({ accounts: { status: 'unavailable' }, financesOn: null, inHand: { status: 'ok', withheld: 0, rows: [inHand({ can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 240,000 aUEC from Hangar fund if Finances is on. Finance approves it.');
        cleanup();
        // A closer who is not fleet staff: no accounts and no account in the read, Finances on.
        h.subsets.fleet_repairs = repairs({ accounts: undefined, inHand: { status: 'ok', withheld: 0, rows: [inHand({ account: undefined, can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing sends a charge only if an account is named and Finances is on.');
        cleanup();
        // A closer who is not fleet staff, the named account archived since: told so and who can name another, never a proposal.
        h.subsets.fleet_repairs = repairs({ accounts: undefined, inHand: { status: 'ok', withheld: 0, rows: [inHand({ account: { id: 805, name: 'Old fund', archived: true }, can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Old fund is archived, so it can’t be charged. Fleet staff can name another one.');
        expect(screen.getByTestId('close-save')).toBeDisabled();
        cleanup();
        // A named account whose name could not be read: never "No account is named".
        h.subsets.fleet_repairs = repairs({ accounts: undefined, inHand: { status: 'ok', withheld: 0, rows: [inHand({ account: { id: 801, name: null }, can: { ...ALL, setAccount: false } })] } });
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing sends a charge only if an account is named and Finances is on.');
    });

    it('the close dialog’s charge sentence; a changed account is saved first and the close carries the version it returned', async () => {
        await show();
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 240,000 aUEC from Hangar fund. Finance approves it.');
        fireEvent.change(screen.getByTestId('close-account'), { target: { value: '804' } });
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 240,000 aUEC from Ammo fund. Finance approves it.');
        fireEvent.change(screen.getByTestId('close-account'), { target: { value: '' } });
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('No account is named, so closing it sends no charge.');
        fireEvent.change(screen.getByTestId('close-account'), { target: { value: '804' } });
        h.rpc.mockImplementation(async (action: string) => (action === 'fleet:set_repair_account' ? { version: 4, accountId: 804 } : { repairId: R.inHand, state: 'closed', version: 5, conditionSet: true, charge: { state: 'waiting', reason: null } }));
        await act(async () => { fireEvent.click(screen.getByTestId('close-save')); });
        await settle();
        expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(['fleet:set_repair_account', 'fleet:close_repair']);
        expect(h.rpc.mock.calls[1][1]).toEqual({ repairId: R.inHand, expectedVersion: 4 });
        expect(h.toast).toHaveBeenCalledWith('FREELANCER is repaired. The charge is waiting for Finance.', null, '', expect.anything());
    });

    it('the charge’s state in words; Send it again only where can.sendCharge says so', async () => {
        await show();
        const mark = (id: string) => card(id).querySelector('[data-repair-mark]')?.textContent;
        expect([R.waiting, R.rejected, R.unsent, R.unsendable, R.unknown].map(mark)).toEqual(['Waiting for Finance', 'Rejected', 'Charge not sent', 'Charge not sent', 'Charge unavailable']);
        expect(acts(R.unsent)).toEqual(['Send it again']);
        for (const id of [R.waiting, R.rejected, R.unsendable, R.unknown]) expect(acts(id), id).toEqual([]);
        await act(async () => { fireEvent.click(within(card(R.unsent)).getByText('Send it again')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:send_repair_charge', { repairId: R.unsent });
    });

    it('Parts: the request’s state; Ask Logistics only with warehouse:request and Warehouse on; Warehouse off hides the line', async () => {
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ parts: null })] } });
        await show();
        expect(within(card(R.inHand)).getByText('Ask Logistics for parts')).toBeInTheDocument();
        cleanup();
        h.perms.delete('warehouse:request');
        await show();
        expect(card(R.inHand).querySelector('[data-repair-fact="parts"]')).toBeNull();
        cleanup();
        h.perms.add('warehouse:request');
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ parts: { requestId: 'r1', status: 'pending' } })] } });
        await show();
        expect(card(R.inHand).querySelector('[data-repair-fact="parts"]')).toHaveTextContent('Asked of Logistics');
        expect(within(card(R.inHand)).queryByText('Ask Logistics for parts')).toBeNull();
        cleanup();
        h.features = { fleet: { enabled: true } };
        await show();
        expect(card(R.inHand).querySelector('[data-repair-fact="parts"]')).toBeNull();
    });

    it('a read that failed is Unavailable in words, never 0; empty only on a success; a hidden hull counted, never named', async () => {
        h.subsets.fleet_maintenance = 500;
        h.subsets.fleet_repairs = repairs({ open: { status: 'unavailable' } });
        await show();
        expect(screen.getByText('Couldn\'t read the condition counts.')).toBeInTheDocument();
        expect(screen.getByText('Couldn\'t read the open repairs.')).toBeInTheDocument();
        expect(screen.queryByTestId('repairs-conditions')).toBeNull();
        expect(screen.queryByText('No repair is open.')).toBeNull();
        expect(screen.queryByText(/need work|Nothing needs work/)).toBeNull();
        expect(screen.getByTestId('fleet-repairs').textContent).not.toMatch(/\b0\b/);
        cleanup();
        h.subsets.fleet_repairs = 500;
        await show();
        expect(screen.getByText('Couldn\'t read the repairs.')).toBeInTheDocument();
        cleanup();
        h.subsets.fleet_maintenance = maintenance();
        const noneInHand = { status: 'ok', withheld: 0, rows: [] };
        h.subsets.fleet_repairs = repairs({ open: { status: 'ok', withheld: 2, rows: [] }, inHand: noneInHand });
        await show();
        expect(screen.queryByTestId('repairs-open-none')).toBeNull();
        expect(screen.getByTestId('repairs-open-withheld')).toHaveTextContent('2 more repairs are open on hulls you can’t open.');
        cleanup();
        // A job in hand is a live repair in the same band: no "No repair is open." beside it.
        h.subsets.fleet_repairs = repairs({ open: { status: 'ok', withheld: 0, rows: [] } });
        await show();
        expect(screen.queryByTestId('repairs-open-none')).toBeNull();
        expect(within(screen.getByTestId('repairs-open')).getByTestId(`repair-${R.inHand}`)).toBeInTheDocument();
        cleanup();
        h.subsets.fleet_repairs = repairs({ open: { status: 'ok', withheld: 0, rows: [] }, inHand: noneInHand });
        await show();
        expect(screen.getByTestId('repairs-open-none')).toHaveTextContent('No repair is open.');
    });
});

// ── Review fixes: the member's own saves never lose an edit or come back as someone else's change; an archived account. ──
describe('Maintenance › Repairs: the in-hand card’s own writes', () => {
    /** update_repair and set_repair_account as the server keeps them: compare-and-set on the version, the re-read returns what it wrote. */
    function server() {
        const s = { version: 3, fault: 'Shield generator' as string | null, estimate: 200_000 as number | null, cost: 240_000 as number | null, calls: [] as Array<Record<string, unknown>> };
        const land = () => { h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ fault: s.fault, estimate: s.estimate, cost: s.cost, version: s.version })] } }); };
        h.rpc.mockImplementation(async (action: string, payload?: unknown) => {
            const p = payload as Record<string, unknown>;
            s.calls.push({ action, ...p });
            if (action === 'fleet:set_repair_account') { s.version += 1; land(); return { version: s.version, accountId: p.accountId }; }
            if (action === 'fleet:close_repair') {
                if (p.expectedVersion !== s.version) throw new Error('Someone changed this a moment ago. Here is the latest.');
                return { repairId: R.inHand, state: 'closed', version: s.version + 1, conditionSet: true, charge: { state: 'waiting', reason: null } };
            }
            if (action !== 'fleet:update_repair') return {};
            if (p.expectedVersion !== s.version) throw new Error('Someone changed this a moment ago. Here is the latest.');
            for (const k of ['fault', 'estimate', 'cost'] as const) if (k in p) (s as Record<string, unknown>)[k] = p[k];
            s.version += 1;
            land();
            return { version: s.version };
        });
        return s;
    }
    const field = (name: string) => screen.getByTestId(`repair-${name}-${R.inHand}`) as HTMLInputElement;
    const versionsSent = (s: ReturnType<typeof server>, action = 'fleet:update_repair') => s.calls.filter((c) => c.action === action).map((c) => c.expectedVersion);

    it('typing in the next field while the first field’s save re-reads is not wiped', async () => {
        const s = server();
        await show();
        fireEvent.change(field('fault'), { target: { value: 'Shield generator, coolant leak' } });
        fireEvent.blur(field('fault'));
        fireEvent.change(field('estimate'), { target: { value: '210000' } });
        await settle();
        expect(s.fault).toBe('Shield generator, coolant leak');
        expect(field('fault').value).toBe('Shield generator, coolant leak');
        expect(field('estimate').value).toBe('210000');
        fireEvent.blur(field('estimate'));
        await settle();
        expect(versionsSent(s)).toEqual([3, 4]);
        expect(s.estimate).toBe(210_000);
        expect(field('estimate').value).toBe('210,000');
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a second field left before the first save’s answer goes on the version that save returned, never refused as someone else’s', async () => {
        const s = server();
        await show();
        fireEvent.change(field('fault'), { target: { value: 'Shield generator, coolant leak' } });
        fireEvent.blur(field('fault'));
        fireEvent.change(field('estimate'), { target: { value: '210000' } });
        fireEvent.blur(field('estimate'));
        await settle();
        expect(versionsSent(s)).toEqual([3, 4]);
        expect([s.fault, s.estimate]).toEqual(['Shield generator, coolant leak', 210_000]);
        expect(h.toast).not.toHaveBeenCalledWith('That did not go through', null, '', expect.anything());
        // Paid from moves the version too: the field left right after it goes on the version it returned.
        s.calls.length = 0;
        fireEvent.change(screen.getByTestId(`repair-account-${R.inHand}`), { target: { value: '804' } });
        fireEvent.change(field('cost'), { target: { value: '250000' } });
        fireEvent.blur(field('cost'));
        await settle();
        expect(s.calls.map((c) => c.action)).toEqual(['fleet:set_repair_account', 'fleet:update_repair']);
        expect(versionsSent(s)).toEqual([6]);
        expect(s.cost).toBe(250_000);
    });

    it('the close straight after a field is left: the cost it says is the saved one, on the version that save returned', async () => {
        const s = server();
        await show();
        fireEvent.change(field('cost'), { target: { value: '250000' } });
        fireEvent.blur(field('cost'));
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing proposes 250,000 aUEC from Hangar fund. Finance approves it.');
        await act(async () => { fireEvent.click(screen.getByTestId('close-save')); });
        await settle();
        expect(versionsSent(s, 'fleet:close_repair')).toEqual([4]);
        expect(h.toast).toHaveBeenCalledWith('FREELANCER is repaired. The charge is waiting for Finance.', null, '', expect.anything());
    });

    it('someone else’s change of the field being typed in is shown and said, never kept silently or overwritten', async () => {
        await show();
        fireEvent.change(field('estimate'), { target: { value: '210000' } });
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ estimate: 230_000, version: 4 })] } });
        await act(async () => { window.dispatchEvent(new Event('app:realtime:fleet-update')); });
        await settle();
        expect(field('estimate').value).toBe('230,000');
        expect(within(card(R.inHand)).getByRole('alert')).toHaveTextContent('Someone changed this a moment ago. Here is the latest.');
        // Another field of the job changed meanwhile: what is typed here stays.
        fireEvent.change(field('cost'), { target: { value: '250000' } });
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ estimate: 230_000, fault: 'Coolant', version: 5 })] } });
        await act(async () => { window.dispatchEvent(new Event('app:realtime:fleet-update')); });
        await settle();
        expect(field('fault').value).toBe('Coolant');
        expect(field('cost').value).toBe('250000');
    });

    it('a named account archived since is drawn as itself, archived, and the close says another must be named', async () => {
        h.subsets.fleet_repairs = repairs({ inHand: { status: 'ok', withheld: 0, rows: [inHand({ account: { id: 805, name: 'Old fund' } })] } });
        await show();
        const pick = screen.getByTestId(`repair-account-${R.inHand}`) as HTMLSelectElement;
        expect(pick.selectedOptions[0]?.textContent).toBe('Old fund (archived)');
        expect(pick.selectedOptions[0]).toBeDisabled();
        expect([...pick.options].map((o) => o.textContent)).toEqual(['No account', 'Old fund (archived)', 'Ammo fund', 'Hangar fund']);
        fireEvent.click(within(card(R.inHand)).getByText('Close the repair'));
        await settle();
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Old fund is archived, so it can’t be charged. Name another account, or No account.');
        expect((screen.getByTestId('close-account') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Old fund (archived)');
        expect(screen.getByTestId('close-save')).toBeDisabled();
        fireEvent.change(screen.getByTestId('close-account'), { target: { value: '' } });
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('No account is named, so closing it sends no charge.');
        expect(screen.getByTestId('close-save')).not.toBeDisabled();
    });
});

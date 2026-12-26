import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { TreasuryAccount } from '../types';
import { archivedHeldOf, ARCHIVED_MONEY_WORDS } from '../components/views/finances/accounts/archivedMoney';

// =============================================================================
// On Accounts & rules an archived account that still holds money is drawn on its own with its two ways out for
// finance:manage (Move the balance, Write it off; each the existing call, each one signed entry), an archived account at
// zero is kept under Archived; the Treasury says how much sits in archived accounts while any does (counted until moved)
// and offers a treasurer the way there.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: [] as string[],
    finances: {} as Record<string, unknown>,
    position: null as unknown,
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    open: vi.fn(),
    nav: { page: 'accounts' },
}));

const fmt = vi.hoisted(() => Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: () => '', prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 9, features: { finances: { enabled: true } } } }) }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.finances }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [{ id: 3, name: 'Ander Kraus', roleId: 2 }] }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ financePage: h.nav.page, financeEntry: null, openFinances: h.open, replaceFinances: vi.fn(), viewOperationDetails: vi.fn(), openMe: vi.fn() }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async (q: string) => (q === 'finance_position' ? h.position : null) } }));

const FinancesView = (await import('../components/views/finances/FinancesView')).default;

const account = (o: Partial<TreasuryAccount> = {}): TreasuryAccount => ({
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 6_400_000,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...o,
});
const ACCOUNTS = [
    account(),
    account({ id: 2, name: 'Hull fund', type: 'reserve', balanceCached: 2_000_000 }),
    account({ id: 3, name: 'Old ops float', type: 'ops', gameHandle: null, balanceCached: 840_000, isActive: false }),
    account({ id: 4, name: 'Contract pot', type: 'project', gameHandle: null, balanceCached: 0, isActive: false }),
    account({ id: 5, name: 'Overdrawn', gameHandle: null, balanceCached: -1_200, isActive: false }),
];
const ok = <T,>(data: T) => ({ state: 'ok', data });
const positionFor = (accounts: TreasuryAccount[]) => {
    const total = accounts.reduce((s, a) => s + a.balanceCached, 0);
    return {
        held: ok({ total, accounts: accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, gameHandle: a.gameHandle, balance: a.balanceCached, isActive: a.isActive })) }),
        committed: ok({ total: 0, lines: [] }), available: ok(total), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }),
        whereItWent: ok({ since: '', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }),
    };
};
const setWorld = (accounts: TreasuryAccount[]) => {
    h.position = positionFor(accounts);
    h.finances = {
        financesOverview: null, treasuryAccounts: accounts, treasuryLedger: [], treasuryPending: { entries: [], total: 0 },
        treasuryReceivables: { entries: [], total: 0 }, treasuryReadyOps: { ops: [], total: 0 }, refreshFinances: vi.fn(async () => undefined),
    };
};

beforeEach(() => {
    h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
    h.rpc.mockReset(); h.rpc.mockImplementation(async () => ({}));
    h.open.mockReset();
    setWorld(ACCOUNTS);
});
afterEach(cleanup);

describe('what sits in archived accounts (pure)', () => {
    it('only an archived account with money counts; none says nothing', () => {
        expect(archivedHeldOf([{ isActive: true, balance: 5 }, { isActive: false, balance: 0 }])).toBeNull();
        expect(archivedHeldOf([{ isActive: false, balance: 840_000 }, { isActive: false, balance: -1_200 }, { isActive: true, balance: 9 }])).toEqual({ total: 838_800, count: 2, name: null, canMove: true });
        expect(archivedHeldOf([{ isActive: false, balance: -45_000, name: 'Old ops float' }])).toEqual({ total: -45_000, count: 1, name: 'Old ops float', canMove: false });
    });
    it('the words: the account and the figure it is in, signed; Move offered only when something above zero can move', () => {
        const one = { total: 840_000, count: 1, name: 'Old ops float', canMove: true };
        expect(ARCHIVED_MONEY_WORDS.treasuryLine(one)).toBe('840,000 aUEC of what is held sits in Old ops float (archived).');
        expect(ARCHIVED_MONEY_WORDS.treasuryAction(one)).toBe('Move or write it off');
        const short = { total: -45_000, count: 1, name: 'Old ops float', canMove: false };
        expect(ARCHIVED_MONEY_WORDS.treasuryLine(short)).toBe('Old ops float (archived) is 45,000 aUEC short.');
        expect(ARCHIVED_MONEY_WORDS.treasuryAction(short)).toBe('Write it off');
        expect(ARCHIVED_MONEY_WORDS.treasuryLine({ total: -5, count: 2, name: null, canMove: true })).toBe('2 archived accounts are 5 aUEC short between them.');
        expect(ARCHIVED_MONEY_WORDS.panelLead([840_000])).toBe('Archived with 840,000 aUEC still in it. It is part of what is held.');
        expect(ARCHIVED_MONEY_WORDS.panelLead([-45_000])).toBe('Archived 45,000 aUEC short. The shortfall comes off what is held.');
        expect(ARCHIVED_MONEY_WORDS.heldAcross(2, 1)).toBe('Held across 2 accounts and 1 archived');
        expect(ARCHIVED_MONEY_WORDS.heldAcross(1, 1)).toBe('Held across 1 account and 1 archived');
        expect(ARCHIVED_MONEY_WORDS.heldAcross(0, 2)).toBe('Held in 2 archived accounts');
    });
});

describe('Accounts & rules', () => {
    const page = async () => {
        h.nav.page = 'accounts';
        render(<FinancesView />);
        await screen.findByTestId('accounts-list');
    };

    it('an archived account with money is drawn on its own with both ways out; one at zero stays under Archived', async () => {
        await page();
        const holding = screen.getByTestId('accounts-archived-holding');
        const rows = within(holding).getAllByTestId('archived-holding-row');
        expect(rows.map((r) => r.getAttribute('data-account'))).toEqual(['3', '5']);
        expect(within(rows[0]).getByText('840,000')).toBeInTheDocument();
        // Money out needs money above zero; a write-off is always offered.
        expect(within(rows[0]).getByTestId('archived-move')).toBeInTheDocument();
        expect(within(rows[1]).queryByTestId('archived-move')).toBeNull();
        expect(within(rows[1]).getByTestId('archived-write-off')).toBeInTheDocument();
        // The fold keeps only the archived account at zero; the active list only the active ones.
        expect(screen.getByTestId('accounts-archived')).toHaveTextContent('Archived · 1');
        expect(within(screen.getByTestId('accounts-list')).getAllByRole('listitem')).toHaveLength(2);
        expect(screen.getByText('Held across 2 accounts and 2 archived')).toBeInTheDocument();
    });

    it('Move the balance is the existing transfer, all of it, into an active account', async () => {
        await page();
        fireEvent.click(within(screen.getAllByTestId('archived-holding-row')[0]).getByTestId('archived-move'));
        await screen.findByTestId('move-funds');
        expect(screen.getByTestId('move-archived-from')).toHaveTextContent('Old ops float');
        // The amount is fixed: a figure, never a box to type in.
        expect(screen.queryByTestId('move-amount')).toBeNull();
        expect(screen.getByTestId('move-amount-fixed')).toHaveTextContent('840,000');
        expect(screen.getByTestId('move-reason')).toHaveAttribute('placeholder', 'Closing out the old float');
        fireEvent.change(screen.getByTestId('move-reason'), { target: { value: 'Closing the old float' } });
        fireEvent.click(screen.getByTestId('move-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:transfer', expect.objectContaining({ fromAccountId: 3, toAccountId: 1, amount: 840_000, reason: 'Closing the old float' })));
    });

    it('Write it off is the existing adjustment: exactly −balance, with a reason', async () => {
        await page();
        fireEvent.click(within(screen.getAllByTestId('archived-holding-row')[1]).getByTestId('archived-write-off'));
        await screen.findByTestId('write-off-dialog');
        fireEvent.click(screen.getByTestId('write-off-submit'));
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(screen.getByTestId('write-off-reason'), { target: { value: 'Never existed in game' } });
        fireEvent.click(screen.getByTestId('write-off-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:record_adjustment', { accountId: 5, amount: 1_200, reason: 'Never existed in game', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }));
    });

    it('Write it off below zero keeps the sign, says what held becomes, and confirms in the danger tone', async () => {
        await page();
        fireEvent.click(within(screen.getAllByTestId('archived-holding-row')[1]).getByTestId('archived-write-off'));
        const dialog = await screen.findByTestId('write-off-dialog');
        // Held here is 6,400,000 + 2,000,000 + 840,000 − 1,200 = 9,238,800; writing the shortfall off adds 1,200.
        expect(within(dialog).getByText('Balance, −1,200 to 0 aUEC')).toBeInTheDocument();
        expect(screen.getByTestId('write-off-held')).toHaveTextContent('9,238,800');
        expect(screen.getByTestId('write-off-held')).toHaveTextContent('9,240,000');
        expect(dialog).not.toHaveTextContent('stops counting');
        expect(screen.getByTestId('write-off-submit').className).toContain('text-risk');
        expect(screen.getByTestId('write-off-reason').getAttribute('placeholder')).not.toMatch(/v\d/);
    });

    it('an archived row holding money keeps Edit and its alt line (nothing the Archived fold offered is lost)', async () => {
        await page();
        const row = screen.getAllByTestId('archived-holding-row')[0];
        expect(within(row).getByTestId('account-edit')).toBeInTheDocument();
        expect(within(row).getByText('No alt named')).toBeInTheDocument();
        fireEvent.click(within(row).getByTestId('account-edit'));
        expect(await screen.findByDisplayValue('Old ops float')).toBeInTheDocument();
    });

    it('with no archived money the page is as it was: no panel, every archived account under Archived', async () => {
        setWorld([ACCOUNTS[0], ACCOUNTS[1], ACCOUNTS[3]]);
        await page();
        expect(screen.queryByTestId('accounts-archived-holding')).toBeNull();
        expect(screen.getByText('Held across 2 accounts')).toBeInTheDocument();
    });
});

describe('the Treasury', () => {
    const treasury = async () => {
        h.nav.page = 'treasury';
        render(<FinancesView />);
        await screen.findByTestId('available-figure');
    };

    it('says how much sits in archived accounts (counted in held), and a treasurer is offered the way there', async () => {
        await treasury();
        const line = await screen.findByTestId('held-archived');
        expect(line).toHaveTextContent('838,800 aUEC of what is held sits in 2 archived accounts.');
        fireEvent.click(within(line).getByTestId('held-archived-open'));
        expect(h.open).toHaveBeenCalledWith('accounts', null);
    });

    it('a reader without finance:manage reads the line and gets no link (hidden, never greyed)', async () => {
        h.perms = ['finance:view'];
        await treasury();
        expect(await screen.findByTestId('held-archived')).toBeInTheDocument();
        expect(screen.queryByTestId('held-archived-open')).toBeNull();
    });

    it('one archived account short of zero: named, signed as short, and only Write it off is offered', async () => {
        setWorld([ACCOUNTS[0], ACCOUNTS[3], ACCOUNTS[4]]);
        await treasury();
        const line = await screen.findByTestId('held-archived');
        expect(line).toHaveTextContent('Overdrawn (archived) is 1,200 aUEC short.');
        expect(within(line).getByTestId('held-archived-open')).toHaveTextContent('Write it off');
    });

    it('nothing in archived accounts: nothing said, and an archived account at zero is left out of the breakdown', async () => {
        setWorld([ACCOUNTS[0], ACCOUNTS[3]]);
        await treasury();
        expect(screen.queryByTestId('held-archived')).toBeNull();
        expect(screen.queryByText('Contract pot')).toBeNull();
    });
});

import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { LedgerEntry, TreasuryAccount } from '../types';
import type { FinanceShell } from '../components/views/finances/registry/types';

// =============================================================================
// A member's money, Accounts & rules and the first run, by behaviour; the money left the personnel record for
// Finances (My money; one member's money for an approver); the section's assertions moved here onto the pages.
// =============================================================================

const HALO = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    perms: [] as string[],
    viewer: { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    features: { finances: { enabled: true } } as Record<string, unknown>,
    finances: {} as Record<string, unknown>,
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    confirm: vi.fn(async (_o: unknown) => true),
    toast: vi.fn(),
    open: vi.fn(),
    viewMember: vi.fn(),
    members: [{ id: 3, name: 'Ander Kraus', roleId: 2 }] as Array<{ id: number; name: string; roleId: number }>,
    nav: { page: 'accounts', who: null as number | null },
    replace: vi.fn(),
    fmt: Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `d(${String(s).slice(0, 10)})`, time: () => '', prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 9, features: h.features } }) }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.finances }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [{ id: HALO, name: 'Halo Sweep' }] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: h.members }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ financePage: h.nav.page, financeEntry: null, financeWho: h.nav.who, openFinances: h.open, replaceFinances: h.replace, viewOperationDetails: vi.fn(), openMe: vi.fn(), viewMemberProfile: h.viewMember }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const { MyMoneyPage, MemberMoneyPage } = await import('../components/views/finances/money/MoneyPage');
const { YourMoney } = await import('../components/views/finances/firstRun/TreasuryStates');
const FinancesView = (await import('../components/views/finances/FinancesView')).default;
const { rejectionReason, moneyRowWord, waitingSub, owedSub, onlyClaimReference, landMoney } = await import('../components/views/finances/money/moneyModel');
const { presetGrants, presetSteps, altInput, nameProblem, landBooks } = await import('../components/views/finances/accounts/accountsModel');
const { FigureCard, NumberedStep, Money } = await import('../components/shared/ui');

let seq = 0;
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => {
    seq += 1;
    return {
        id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq).padStart(12, '0')}`, organizationId: 'org-1', accountId: 1, entryType: 'deposit', amount: 1000, status: 'confirmed',
        memo: null, counterpartyUserId: 3, counterpartyText: null, category: null, source: null, sourceId: null, operationUuid: null, relatedInventoryId: null,
        relatedEntryId: null, transferGroupId: null, createdByUserId: 3, approvedByUserId: null, approvedAt: null, notes: null,
        createdAt: '2026-09-14T12:00:00.000Z', updatedAt: '2026-09-14T12:00:00.000Z', ...o,
    };
};
const ok = <T,>(data: T) => ({ state: 'ok', data });
const UNAVAILABLE = { state: 'unavailable' };
const owedRow = () => entry({ entryType: 'payout', status: 'pending', amount: -190_272, source: 'operation', sourceId: HALO, operationUuid: HALO, category: 'payout' });
const money = (o: Record<string, unknown> = {}) => ({
    owedToMe: ok({ amount: 190_272, entries: 1, latestAt: '2026-10-03T00:00:00Z' }),
    paidIn: ok({ amount: 2_140_000, entries: 9 }),
    waiting: ok({ claims: { amount: 840_000, entries: 1 }, requests: { amount: 0, entries: 0 }, oldest: '2026-10-02T00:00:00Z' }),
    entries: ok({ rows: [owedRow(), entry({ status: 'pending', amount: 840_000, memo: 'LYRA-8F2KQ', notes: 'Salvage run' }), entry({ status: 'rejected', amount: 120_000, notes: 'Cargo\n[rejected] nothing arrived under this reference.' })], total: 3, next: null }),
    ...o,
});
const my = (o: Record<string, unknown> = {}) => ({
    ...money(), depositTargets: ok([{ id: 1, name: 'General', type: 'general', gameHandle: 'LYRAR_BANK', referenceSeq: 0 }]), confirmers: ok(5), ledgerOpenToMembers: ok(true), referenceSlug: 'lyrar', ...o,
});
const fail = (status: number) => Object.assign(new Error('nope'), { status });

/** My money (self) or one member's money (an approver's page, `who`), as the Finances shell mounts them. */
const memberShell = (id: number) => ({ who: id } as unknown as FinanceShell);
function Host({ self, id = 3 }: { self: boolean; id?: number }) {
    return <div data-testid="money-host">{self ? <MyMoneyPage /> : <MemberMoneyPage shell={memberShell(id)} />}</div>;
}

let myBody: unknown;
let memberBody: unknown;
let booksBody: unknown;
beforeEach(() => {
    h.perms = ['finance:view', 'finance:deposit', 'finance:withdraw_request'];
    h.viewer = { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 };
    h.features = { finances: { enabled: true } };
    h.members = [{ id: 3, name: 'Ander Kraus', roleId: 2 }];
    h.viewMember.mockReset();
    h.rpc.mockReset(); h.rpc.mockImplementation(async () => ({}));
    h.confirm.mockReset(); h.confirm.mockImplementation(async () => true);
    h.toast.mockReset(); h.open.mockReset(); h.replace.mockReset();
    h.nav.who = null;
    myBody = my();
    memberBody = money();
    booksBody = {
        memberSet: ok({ roleId: 2, preset: 'open_books' }), otherReadingSets: ok([{ roleId: 7, name: 'Officers', members: 12 }]),
        holders: { view: ok(412), deposit: ok(412), approve: ok(5), manage: ok(3) }, mayChange: true,
    };
    h.subset.mockReset();
    h.subset.mockImplementation(async (q: string) => {
        const pick = (b: unknown) => { if (b instanceof Error) throw b; return b; };
        if (q.startsWith('finance_my')) return pick(myBody);
        if (q.startsWith('finance_member')) return pick(memberBody);
        if (q.startsWith('finance_books')) return pick(booksBody);
        if (q === 'finance_position') return { held: ok({ total: 9_240_000, accounts: [] }), committed: ok({ total: 0, lines: [] }), available: ok(9_240_000), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }), whereItWent: ok({ since: '', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }) };
        return null;
    });
});
afterEach(cleanup);

describe('Summary only on My money', () => {
    const summary = (o: Record<string, unknown> = {}) => ({
        held: ok(10_000_000), committed: ok(2_500_000), available: ok(7_500_000),
        whereItWent: ok({ since: '2026-09-01T00:00:00Z', lines: [{ category: 'payout', moneyIn: 0, moneyOut: 400_000, entries: 3 }] }),
        thirtyDayNet: ok(-350_000), comb: ok({ weeks: [] }), otherEntries: ok(1204), ...o,
    });
    it('the org\'s figures and categories beside their own money, the count kept honest, no way into a ledger', async () => {
        h.perms = ['finance:deposit'];
        myBody = my({ booksSummary: ok(summary()) });
        render(<Host self />);
        const block = await screen.findByTestId('books-summary');
        expect(within(block).getByTestId('summary-available')).toHaveTextContent('7,500,000');
        expect(within(block).getByTestId('summary-held')).toHaveTextContent('10,000,000');
        expect(within(block).getByTestId('summary-committed')).toHaveTextContent('2,500,000');
        expect(block.querySelector('[data-where-it-went]')).not.toBeNull();
        expect(block.querySelector('[data-thirty-day-net]')).not.toBeNull();
        // 1,204 of (1,204 + the 3 of their own): withheld by mechanism, in the kit's panel.
        expect(within(block).getByRole('note')).toHaveTextContent(/1,204 of 1,207 entries are withheld/);
        expect(within(block).queryByRole('button', { name: /Payouts/ })).toBeNull();
        // Their own money is still there.
        expect(await screen.findByTestId('money-owed')).toBeInTheDocument();
    });
    it('a figure that failed says so, never 0; a summary that failed says so as a whole', async () => {
        h.perms = ['finance:deposit'];
        myBody = my({ booksSummary: ok(summary({ available: UNAVAILABLE, otherEntries: UNAVAILABLE })) });
        render(<Host self />);
        const block = await screen.findByTestId('books-summary');
        expect(within(block).queryByTestId('summary-available')).toBeNull();
        expect(within(block).getByTestId('summary-held')).toBeInTheDocument();
        expect(within(block).queryByRole('note')).toBeNull();
        cleanup();
        // Their own count could not be read: "all of them withheld" would be a claim it cannot make.
        myBody = my({ booksSummary: ok(summary()), entries: UNAVAILABLE });
        render(<Host self />);
        const unsure = await screen.findByTestId('books-summary');
        expect(within(unsure).queryByRole('note')).toBeNull();
        expect(unsure).toHaveTextContent(/how many entries are withheld/);
        cleanup();
        myBody = my({ booksSummary: UNAVAILABLE });
        render(<Host self />);
        const whole = await screen.findByTestId('books-summary');
        expect(within(whole).queryByTestId('summary-held')).toBeNull();
        expect(whole).toHaveTextContent(/the org's totals/);
    });
    it.each([['no summary', {}], ['null', { booksSummary: null }]])('a reader not under it draws nothing of it (%s)', async (_what, o) => {
        myBody = my(o);
        render(<Host self />);
        await screen.findByTestId('money-owed');
        expect(screen.queryByTestId('books-summary')).toBeNull();
    });
});

describe('a member\'s first money screen says who keeps the treasury', () => {
    const nothing = (o: Record<string, unknown> = {}) => my({
        owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), paidIn: ok({ amount: 0, entries: 0 }),
        waiting: ok({ claims: { amount: 0, entries: 0 }, requests: { amount: 0, entries: 0 }, oldest: null }),
        entries: ok({ rows: [], total: 0, next: null }), ...o,
    });
    const answer = (body: unknown) => {
        const was = h.subset.getMockImplementation() as (q: string) => Promise<unknown>;
        h.subset.mockImplementation(async (q: string) => { if (q === 'finance_treasurers') { if (body instanceof Error) throw body; return body; } return was(q); });
    };
    it('names them under the empty line; a read that failed says nothing rather than nobody', async () => {
        h.perms = ['finance:deposit'];
        myBody = nothing();
        answer({ treasurers: ok({ people: [{ id: 40, name: 'Cdr Vale', avatarUrl: null }], more: false }) });
        render(<Host self />);
        await waitFor(() => expect(screen.getByTestId('treasurers-line')).toHaveTextContent(/Cdr Vale keeps the treasury\.$/));
        cleanup();
        answer(new Error('down'));
        render(<Host self />);
        await screen.findByTestId('money-empty');
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_treasurers'));
        expect(screen.queryByTestId('treasurers-line')).toBeNull();
    });
    it('a member with money, a treasurer, or an officer reading another member is not told: it is not their first screen', async () => {
        h.perms = ['finance:deposit'];
        render(<Host self />);
        await screen.findByTestId('money-owed');
        expect(h.subset).not.toHaveBeenCalledWith('finance_treasurers');
        cleanup();
        h.subset.mockClear();
        h.perms = ['finance:deposit', 'finance:manage'];
        myBody = nothing();
        render(<Host self />);
        await screen.findByTestId('money-empty');
        expect(h.subset).not.toHaveBeenCalledWith('finance_treasurers');
    });
});

describe('a member\'s money (My money; one member\'s money): who gets it', () => {
    it('My money: owed first and signed, then paid in and waiting with the claim\'s reference', async () => {
        render(<Host self />);
        await screen.findByTestId('money-owed');
        const host = screen.getByTestId('money-host');
        // A Finances page of its own (never a card on the personnel record).
        expect(host.querySelector('[data-finance-page="money"]')).not.toBeNull();
        const cards = [...host.querySelectorAll('[data-figure-card]')];
        expect(cards[0]).toHaveTextContent('The org owes me');
        expect(cards[0]).toHaveAttribute('data-focal');
        expect(screen.getByTestId('money-owed')).toHaveTextContent('plus 190,272 aUEC');
        expect(screen.getByTestId('money-waiting-card')).toHaveTextContent('LYRA-8F2KQ');
        expect(screen.getByTestId('money-waiting')).toHaveAttribute('data-money-state', 'pending');
        expect(screen.getByTestId('money-reason')).toHaveTextContent('Nothing arrived under this reference.');
        expect(screen.getByTestId('money-visibility')).toHaveTextContent('Open books');
        expect(h.subset).toHaveBeenCalledWith('finance_my');
        expect(document.body).not.toHaveTextContent('finance:');
    });
    it('Record a deposit and Request a withdrawal each sit on their own permission (hidden, never greyed)', async () => {
        h.perms = ['finance:view', 'finance:deposit'];
        render(<Host self />);
        await screen.findByTestId('money-owed');
        expect(screen.getByTestId('money-record-deposit')).toBeInTheDocument();
        expect(screen.queryByTestId('money-request-withdrawal')).toBeNull();
        cleanup();
        h.perms = ['finance:view'];
        render(<Host self />);
        await screen.findByTestId('money-owed');
        expect(screen.queryByTestId('money-record-deposit')).toBeNull();
        expect(screen.queryByTestId('money-request-withdrawal')).toBeNull();
        expect(document.querySelectorAll('button[disabled]')).toHaveLength(0);
    });
    it('Officers only keeps it working: no finance:view, still the figures and Record a deposit; the line says who sees it', async () => {
        h.perms = ['finance:deposit', 'finance:withdraw_request'];
        myBody = my({ ledgerOpenToMembers: ok(false) });
        render(<Host self />);
        await screen.findByTestId('money-owed');
        expect(screen.getByTestId('money-record-deposit')).toBeInTheDocument();
        expect(screen.getByTestId('money-visibility')).toHaveTextContent('Only you and those who read the ledger see these entries.');
    });
    it('a Client never reaches it, and nothing is read', async () => {
        h.viewer = { ...h.viewer, roleId: 9 };
        render(<Host self />);
        expect(screen.getByTestId('money-absent')).toBeInTheDocument();
        expect(screen.queryByTestId('money-owed-card')).toBeNull();
        expect(h.subset).not.toHaveBeenCalled();
    });
    it('Finances switched off: no money, nothing read', () => {
        h.features = { finances: { enabled: false } };
        render(<Host self />);
        expect(screen.getByTestId('money-absent')).toBeInTheDocument();
        expect(h.subset).not.toHaveBeenCalled();
    });
    it('another member\'s money needs finance:approve: without it the address lands on the viewer\'s landing and nothing of theirs is read', async () => {
        setFinances([account()]);
        h.nav.page = 'member'; h.nav.who = 4;
        h.perms = ['finance:view', 'finance:deposit'];
        render(<FinancesView />);
        await waitFor(() => expect(h.replace).toHaveBeenCalledWith('treasury', null));
        await new Promise((r) => setTimeout(r, 20));
        expect(h.subset.mock.calls.some(([q]) => String(q).startsWith('finance_member'))).toBe(false);
        expect(document.querySelector('[data-finance-page="member"]')).toBeNull();
    });
    it('a refused read (404: a Client subject, someone gone) is one line and no figure, for the officer and for oneself', async () => {
        h.perms = ['finance:approve'];
        memberBody = fail(404);
        render(<Host self={false} id={4} />);
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_member&id=4'));
        expect(await screen.findByTestId('money-absent')).toHaveTextContent("There's no money to show for this member.");
        expect(screen.queryByTestId('money-owed-card')).toBeNull();
        cleanup();
        myBody = fail(403);
        render(<Host self />);
        await waitFor(() => expect(screen.getByTestId('money-absent')).toBeInTheDocument());
    });
    it('a failed read says so, never a zero; a failed block is said on its own card', async () => {
        myBody = fail(500);
        render(<Host self />);
        expect(await screen.findByText("Couldn't read the money.")).toBeInTheDocument();
        expect(screen.queryByTestId('money-owed')).toBeNull();
        cleanup();
        myBody = my({ owedToMe: UNAVAILABLE });
        render(<Host self />);
        await screen.findByTestId('money-paid-in');
        expect(screen.queryByTestId('money-owed')).toBeNull();
        expect(within(screen.getByTestId('money-owed-card')).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.getByTestId('money-owed-card')).not.toHaveTextContent(/\b0\b/);
    });
    it('an approver on one member: I\'ve paid it on the owed payout only, its own call; the desk is one link away', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        render(<Host self={false} id={3} />);
        await screen.findByTestId('money-owed');
        expect(screen.getByTestId('money-owed-card')).toHaveTextContent('The org owes Ander');
        expect(screen.queryByTestId('money-record-deposit')).toBeNull();
        expect(screen.queryByTestId('money-visibility')).toBeNull();
        const pays = screen.getAllByTestId('money-pay');
        expect(pays).toHaveLength(1);
        fireEvent.click(pays[0]);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:approve_entry', { entryId: expect.any(String) }));
        // The desk is the Waiting card's own action; the member's owed note is theirs alone.
        fireEvent.click(within(screen.getByTestId('money-waiting-card')).getByTestId('money-open-desk'));
        expect(h.open).toHaveBeenCalledWith('desk');
        expect(screen.queryByTestId('money-owed-note')).toBeNull();
        expect(screen.getByTestId('money-pay-everyone')).toBeInTheDocument();
    });
    it('the entries page with the one Pager: Older reads the page after the cursor, Newer goes back; no Load older', async () => {
        const first = money({ entries: ok({ rows: [entry({ notes: 'Newest' })], total: 2, next: { before: '2026-09-14T12:00:00.000Z', beforeId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000999' } }) });
        myBody = { ...my(), ...first };
        render(<Host self />);
        const pager = await screen.findByRole('navigation', { name: 'Entry pages' });
        await waitFor(() => expect(pager).not.toHaveAttribute('aria-busy'));
        expect(pager.querySelector('p')).toHaveTextContent('Page 1 · 2 entries');
        expect(screen.queryByText('Load older')).toBeNull();
        expect(screen.queryByTestId('money-shown')).toBeNull();
        myBody = { ...my(), entries: ok({ rows: [entry({ notes: 'Older one' })], total: 2, next: null }) };
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        expect(await screen.findByText('Older one')).toBeInTheDocument();
        expect(screen.queryByText('Newest')).toBeNull();
        expect(h.subset).toHaveBeenCalledWith('finance_my&before=2026-09-14T12%3A00%3A00.000Z&before_id=aaaaaaaa-aaaa-4aaa-8aaa-000000000999');
        expect(pager.querySelector('p')).toHaveTextContent('Page 2 · 2 entries');
        fireEvent.click(within(pager).getByRole('button', { name: /Newer/ }));
        expect(await screen.findByText('Newest')).toBeInTheDocument();
    });
});

const account = (o: Partial<TreasuryAccount> = {}): TreasuryAccount => ({
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 5_000_000,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...o,
});
const setFinances = (accounts: TreasuryAccount[]) => {
    h.finances = {
        financesOverview: null, treasuryAccounts: accounts, treasuryLedger: [], treasuryPending: { entries: [], total: 0 },
        treasuryReceivables: { entries: [], total: 0 }, treasuryReadyOps: { ops: [], total: 0 }, refreshFinances: vi.fn(async () => undefined),
    };
};
const accountsPage = async () => {
    render(<FinancesView />);
    await screen.findByTestId('accounts-list');
};

describe('Accounts & rules: controls on their own permission and count', () => {
    beforeEach(() => {
        h.perms = ['finance:view', 'finance:manage'];
        h.nav.page = 'accounts';
    });
    it('leads with held and the accounts; Move funds needs two active accounts, an adjustment one', async () => {
        setFinances([account(), account({ id: 2, name: 'Insurance reserve', type: 'reserve', gameHandle: null, balanceCached: 0 })]);
        await accountsPage();
        await waitFor(() => expect(screen.getByTestId('accounts-held')).toHaveTextContent('9,240,000'));
        expect(screen.getByTestId('move-open')).toBeInTheDocument();
        expect(screen.getByTestId('adjust-open')).toBeInTheDocument();
        // An account with no alt offers to name it.
        expect(screen.getAllByTestId('account-name-alt')).toHaveLength(1);
        cleanup();
        setFinances([account()]);
        await accountsPage();
        expect(screen.queryByTestId('move-open')).toBeNull();
        expect(screen.getByTestId('adjust-open')).toBeInTheDocument();
    });
    it('Archive is refused before the call while the account holds money, and offers Move funds', async () => {
        setFinances([account(), account({ id: 2, name: 'Spare', balanceCached: 0 })]);
        await accountsPage();
        h.confirm.mockImplementationOnce(async () => true);
        fireEvent.click(screen.getAllByTestId('account-archive')[0]);
        await screen.findByTestId('move-funds');
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Move its balance out first.', confirmText: 'Move funds' }));
        expect(h.rpc).not.toHaveBeenCalledWith('finance:archive_account', expect.anything());
    });
    it('an empty account archives through its own call; the server\'s refusal is shown in its words', async () => {
        setFinances([account(), account({ id: 2, name: 'Spare', balanceCached: 0 })]);
        await accountsPage();
        h.rpc.mockImplementation(async (a: string) => { if (a === 'finance:archive_account') throw new Error("Clear what's waiting on it first."); return {}; });
        fireEvent.click(screen.getAllByTestId('account-archive')[1]);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:archive_account', { accountId: 2 }));
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Not archived', null, '', expect.objectContaining({ description: "Clear what's waiting on it first." })));
    });
    it('Name the alt opens the account in its row with the alt focused; a bad handle is refused before the call; a good one sends its own column on leaving', async () => {
        setFinances([account({ gameHandle: null })]);
        await accountsPage();
        fireEvent.click(screen.getByTestId('account-name-alt'));
        const fields = await screen.findByTestId('account-fields');
        expect(screen.queryByRole('dialog')).toBeNull();
        const alt = within(fields).getByLabelText('Which alt holds it');
        expect(alt).toHaveFocus();
        fireEvent.change(alt, { target: { value: 'not a handle!' } });
        fireEvent.blur(alt);
        expect(await within(fields).findByText('Letters, numbers, - and _ only, up to 60.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalledWith('finance:update_account', expect.anything());
        fireEvent.change(alt, { target: { value: '@LYRAR_BANK' } });
        await act(async () => { fireEvent.blur(alt); });
        expect(h.rpc).toHaveBeenCalledWith('finance:update_account', { accountId: 1, gameHandle: 'LYRAR_BANK' });
    });
    it('Edit opens the row (no dialog, no Save); the name saves itself, what it is for as it is chosen, each its own column, no toast', async () => {
        setFinances([account()]);
        await accountsPage();
        fireEvent.click(screen.getByTestId('account-edit'));
        const fields = await screen.findByTestId('account-fields');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(fields).queryByRole('button', { name: /^Save/ })).toBeNull();
        const name = within(fields).getByLabelText('Name');
        fireEvent.change(name, { target: { value: 'General fund ' } });
        await act(async () => { fireEvent.keyDown(name, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenCalledWith('finance:update_account', { accountId: 1, name: 'General fund' });
        await act(async () => { fireEvent.click(within(fields).getByRole('radio', { name: /^Ops/ })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:update_account', { accountId: 1, type: 'ops' });
        expect(h.toast).not.toHaveBeenCalled();
        fireEvent.click(within(fields).getByTestId('account-fields-done'));
        expect(screen.queryByTestId('account-fields')).toBeNull();
    });
    it('A refused rename is said under the field in the server\'s words, with Try again', async () => {
        setFinances([account()]);
        await accountsPage();
        h.rpc.mockImplementation(async (a: string) => { if (a === 'finance:update_account') throw new Error('That name is taken. (ref: 2)'); return {}; });
        fireEvent.click(screen.getByTestId('account-edit'));
        const fields = await screen.findByTestId('account-fields');
        const name = within(fields).getByLabelText('Name');
        fireEvent.change(name, { target: { value: 'Ops float' } });
        await act(async () => { fireEvent.blur(name); });
        await waitFor(() => expect(within(fields).getByRole('alert')).toHaveTextContent('Not saved. That name is taken.'));
        expect(within(fields).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });
    it('Move funds writes one transfer with its request id, and warns when the alts differ', async () => {
        setFinances([account(), account({ id: 2, name: 'Ops float', type: 'ops', gameHandle: 'LYRAR_OPS', balanceCached: 1_000_000 })]);
        await accountsPage();
        fireEvent.click(screen.getByTestId('move-open'));
        await screen.findByTestId('move-funds');
        expect(screen.getByTestId('move-alts')).toHaveTextContent('LYRAR_BANK');
        fireEvent.change(screen.getByTestId('move-amount'), { target: { value: '6000000' } });
        fireEvent.change(screen.getByTestId('move-reason'), { target: { value: 'Cover' } });
        fireEvent.click(screen.getByTestId('move-submit'));
        expect(await screen.findByText('General holds 5,000,000 aUEC.')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('move-all'));
        fireEvent.click(screen.getByTestId('move-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:transfer', expect.objectContaining({ fromAccountId: 1, toAccountId: 2, amount: 5_000_000, reason: 'Cover', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })));
    });
    it('Record an adjustment is signed and booked through its own call, with the sign from Add / Take out', async () => {
        setFinances([account()]);
        await accountsPage();
        fireEvent.click(screen.getByTestId('adjust-open'));
        await screen.findByTestId('adjust-dialog');
        expect(document.querySelector('[data-signed-line]')).toHaveTextContent('Stated by Ander Kraus');
        fireEvent.click(screen.getByText('Take out'));
        fireEvent.change(screen.getByTestId('adjust-amount'), { target: { value: '2500' } });
        fireEvent.change(screen.getByTestId('adjust-reason'), { target: { value: 'Count was short' } });
        fireEvent.click(screen.getByTestId('adjust-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:record_adjustment', { accountId: 1, amount: -2500, reason: 'Count was short', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }));
    });
    it('One opening sends one request id, whatever is pressed again after a failure; a lost answer is not called a refusal', async () => {
        setFinances([account()]);
        await accountsPage();
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'finance:record_adjustment') throw new Error('The adjustment may have been applied. Look at the ledger before recording it again. (ref: 1f)');
            return {};
        });
        fireEvent.click(screen.getByTestId('adjust-open'));
        const dialog = await screen.findByTestId('adjust-dialog');
        fireEvent.change(screen.getByTestId('adjust-amount'), { target: { value: '2500' } });
        fireEvent.change(screen.getByTestId('adjust-reason'), { target: { value: 'Count was short' } });
        fireEvent.click(screen.getByTestId('adjust-submit'));
        expect(await within(dialog).findByText('Not confirmed')).toBeInTheDocument();
        expect(within(dialog).queryByText('Not recorded')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('adjust-submit')).toBeEnabled());
        fireEvent.click(screen.getByTestId('adjust-submit'));
        const ids = () => h.rpc.mock.calls.filter((c: unknown[]) => c[0] === 'finance:record_adjustment').map((c: unknown[]) => (c[1] as { requestId: string }).requestId);
        await waitFor(() => expect(ids()).toHaveLength(2));
        expect(new Set(ids()).size).toBe(1);
    });
});

describe('Who sees the money (1m)', () => {
    beforeEach(() => {
        h.perms = ['finance:view', 'finance:manage'];
        h.nav.page = 'accounts';
        setFinances([account()]);
    });
    const preview = { roleId: 2, baseVersion: 'v7', grants: { added: [], removed: [] }, effects: [{ permission: 'finance:view', description: null, direction: 'lose', affectedCount: 400 }], impliedNoChange: [], affected: { count: 400, members: [{ id: 3, label: 'Ander Kraus' }], more: 399 }, zeroHolder: { refused: false, permissions: [] }, escalation: { refused: false, reason: null, permissions: [] }, tierChange: null };
    const editor = (save: () => Promise<unknown>) => h.rpc.mockImplementation(async (a: string) => {
        if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:view', 'finance:deposit'] }, baseVersion: 'v7' };
        if (a === 'admin:preview_role_permissions') return preview;
        if (a === 'admin:update_role_permissions') return save();
        return {};
    });
    it('without admin:config:roles the card is read with no control (no radio at all)', async () => {
        booksBody = { ...(booksBody as object), mayChange: false };
        await accountsPage();
        await screen.findByTestId('books-readonly');
        expect(document.querySelectorAll('input[name="books-preset"]')).toHaveLength(0);
        // No heading line restating the chosen card; the head counts sit in Holders right now.
        expect(screen.queryByTestId('books-now')).toBeNull();
        expect(screen.getByTestId('books-holders')).toHaveTextContent('412can read the ledger');
    });
    it('a choice names who it reaches, then saves the Member set without finance:view at the read version', async () => {
        editor(async () => ({ affectedCount: 400, baseVersion: 'v8' }));
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members lose the ledger.');
        fireEvent.click(screen.getByTestId('books-save'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:update_role_permissions', { roleId: 2, permissionNames: ['finance:deposit'], baseVersion: 'v7' }));
    });
    describe('Summary only: one permission and one switch, in the order that fails towards less', () => {
        const order = () => h.rpc.mock.calls.map(([a, p]) => (a === 'finance:set_books_summary' ? `switch:${(p as { on: boolean }).on}` : a === 'admin:update_role_permissions' ? 'set' : null)).filter(Boolean);
        const from = (preset: string) => { booksBody = { ...(booksBody as object), memberSet: ok({ roleId: 2, preset }) }; };
        const previewOf = (args: { permissionNames: string[] }) => { lastPreview = args.permissionNames; };
        let lastPreview: string[] = [];
        const wire = (over: { fail?: string } = {}) => h.rpc.mockImplementation(async (a: string, p?: unknown) => {
            if (a === 'admin:get_role_details') return { role: { id: 2, permissions: (booksBody as { memberSet: { data: { preset: string } } }).memberSet.data.preset === 'open_books' ? ['finance:view', 'finance:deposit'] : ['finance:deposit'] }, baseVersion: 'v7' };
            if (a === 'admin:preview_role_permissions') {
                previewOf(p as { permissionNames: string[] });
                return { baseVersion: 'v7', affected: { count: 400, members: [{ label: 'Bea' }, { label: 'Cole' }], more: 398 }, effects: [{ permission: 'finance:view', affectedCount: 400 }], escalation: { refused: false, reason: null, permissions: [] }, zeroHolder: { refused: false, permissions: [] }, impliedNoChange: [] };
            }
            if (over.fail && a === over.fail) throw new Error('down');
            return {};
        });
        beforeEach(() => { lastPreview = []; });

        it('offers the three presets, and reads Summary only as today\'s when the server says so', async () => {
            wire(); from('summary_only');
            await accountsPage();
            const summaryChoice = await screen.findByLabelText(/Summary only/);
            const radios = [...document.querySelectorAll('input[name="books-preset"]')] as HTMLInputElement[];
            expect(radios.map((r) => r.value)).toEqual(['open_books', 'summary_only', 'officers_only']);
            expect(radios.find((r) => r.checked)?.value).toBe('summary_only');
            expect(summaryChoice.closest('label')).toHaveTextContent("Other people's amounts are withheld.");
        });
        it('Open books to Summary only: the set loses the ledger first, then the switch; named', async () => {
            wire(); from('open_books');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Summary only/));
            expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members lose the ledger and keep the totals.');
            expect(screen.getByTestId('books-confirm')).toHaveTextContent('Bea, Cole and 398 more');
            expect(screen.getByTestId('books-confirm')).toHaveTextContent("On an operation's debrief a member sees their own payout, and everyone else's reads Withheld.");
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(order()).toEqual(['set', 'switch:true']));
            expect(h.rpc).toHaveBeenCalledWith('admin:update_role_permissions', { roleId: 2, permissionNames: ['finance:deposit'], baseVersion: 'v7' });
        });
        it('Open books to Officers only: the switch off before the set loses the ledger, so it never lands on Summary only', async () => {
            wire(); from('open_books');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Officers only/));
            await screen.findByTestId('books-reach');
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(order()).toEqual(['switch:false', 'set']));
        });
        it('Summary only to Officers only: the switch alone, no permission written; the preview names who loses the totals', async () => {
            wire(); from('summary_only');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Officers only/));
            expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members lose the totals.');
            // Asked as if the set gained the ledger: who it holds that does not read it. Never saved.
            expect(lastPreview).toContain('finance:view');
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(order()).toEqual(['switch:false']));
        });
        it('Officers only to Summary only: the switch alone, who gains the totals named', async () => {
            wire(); from('officers_only');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Summary only/));
            expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members gain the totals.');
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(order()).toEqual(['switch:true']));
        });
        it('a move that changes no permission is never refused for the preview it asked: nothing of that preview is saved', async () => {
            h.rpc.mockImplementation(async (a: string) => {
                if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:deposit'] }, baseVersion: 'v7' };
                if (a === 'admin:preview_role_permissions') return { baseVersion: 'v7', affected: { count: 400, members: [], more: 0 }, effects: [{ permission: 'finance:view', affectedCount: 400 }], escalation: { refused: true, reason: 'tier', permissions: [] }, zeroHolder: { refused: false, permissions: [] }, impliedNoChange: [] };
                return {};
            });
            from('officers_only');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Summary only/));
            expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members gain the totals.');
            expect(screen.queryByTestId('books-refusal')).toBeNull();
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(order()).toEqual(['switch:true']));
        });
        it('Summary only to Open books: the set first; a failed tidy of the switch still saves, for it means nothing now', async () => {
            wire({ fail: 'finance:set_books_summary' }); from('summary_only');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Open books/));
            expect(await screen.findByTestId('books-reach')).toHaveTextContent('400 members gain the ledger.');
            fireEvent.click(screen.getByTestId('books-save'));
            await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Saved', null, '', expect.objectContaining({ description: 'Open books' })));
            expect(screen.queryByTestId('books-save-error')).toBeNull();
        });
        it('the set moved and the switch failed: said in words, Load it again, and Switch is not offered twice', async () => {
            wire({ fail: 'finance:set_books_summary' }); from('open_books');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Summary only/));
            await screen.findByTestId('books-reach');
            fireEvent.click(screen.getByTestId('books-save'));
            expect(await screen.findByTestId('books-save-error')).toHaveTextContent("Members no longer read the ledger, but the summary didn't switch on.");
            expect(screen.queryByTestId('books-save')).toBeNull();
            expect(screen.getByTestId('books-reread')).toBeInTheDocument();
            expect(h.toast).not.toHaveBeenCalledWith('Saved', null, '', expect.anything());
        });
        it('a set that reads the ledger another way is refused for Summary only too', async () => {
            h.rpc.mockImplementation(async (a: string) => {
                if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:view', 'finance:approve'] }, baseVersion: 'v7' };
                if (a === 'admin:preview_role_permissions') return { baseVersion: 'v7', affected: { count: 0, members: [], more: 0 }, effects: [], escalation: { refused: false, reason: null, permissions: [] }, zeroHolder: { refused: false, permissions: [] }, impliedNoChange: [{ permission: 'finance:view', by: 'finance:approve' }] };
                return {};
            });
            from('open_books');
            await accountsPage();
            fireEvent.click(await screen.findByLabelText(/Summary only/));
            expect(await screen.findByTestId('books-refusal')).toBeInTheDocument();
            expect(screen.queryByTestId('books-save')).toBeNull();
        });
    });

    it('a stale editor is refused in its words and offers to read again; zero holders likewise', async () => {
        editor(async () => { throw Object.assign(new Error('This role changed while you were editing. Reload and try again.'), { code: 'STALE_PREVIEW' }); });
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        fireEvent.click(await screen.findByTestId('books-save'));
        // The roles editor's words, and a button that says what they say.
        expect(await screen.findByTestId('books-save-error')).toHaveTextContent('This permission set changed while you were editing. Load it again to see the change, then make yours.');
        expect(screen.getByTestId('books-save-error')).not.toHaveTextContent('Reload and try again');
        expect(screen.getByTestId('books-reread')).toHaveTextContent('Load it again');
        expect(screen.queryByTestId('books-save')).toBeNull();
        cleanup();
        editor(async () => { throw Object.assign(new Error('Nobody would hold finance:approve.'), { code: 'ZERO_HOLDER', body: { message: 'x', permissions: [{ name: 'finance:approve', description: 'Confirm money moved' }] } }); });
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        fireEvent.click(await screen.findByTestId('books-save'));
        expect(await screen.findByTestId('books-save-error')).toHaveTextContent('Nobody else would have Confirm money moved. Give it to another permission set first.');
    });
    it('a set that moved between the read and the preview is stale before Switch is offered, in the editor\'s words', async () => {
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:view', 'finance:deposit'] }, baseVersion: 'v7' };
            if (a === 'admin:preview_role_permissions') return { ...preview, baseVersion: 'v8' };
            return {};
        });
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        expect(await screen.findByTestId('books-refusal')).toHaveTextContent('This permission set changed while you were editing.');
        expect(screen.queryByTestId('books-save')).toBeNull();
        expect(screen.getByTestId('books-reread')).toHaveTextContent('Load it again');
        expect(h.rpc).not.toHaveBeenCalledWith('admin:update_role_permissions', expect.anything());
    });
    it('a change above the viewer\'s own set says so in the editor\'s words, never "permissions you hold"', async () => {
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:view'] }, baseVersion: 'v7' };
            if (a === 'admin:preview_role_permissions') return { ...preview, escalation: { refused: true, reason: 'tier', permissions: [] } };
            return {};
        });
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        expect(await screen.findByTestId('books-refusal')).toHaveTextContent('This change would put the set at or above your own');
        expect(screen.getByTestId('books-refusal')).not.toHaveTextContent('permissions you hold');
    });
    it('a set that reads the ledger another way is refused before any save', async () => {
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'admin:get_role_details') return { role: { id: 2, permissions: ['finance:view', 'finance:approve'] }, baseVersion: 'v7' };
            if (a === 'admin:preview_role_permissions') return { ...preview, impliedNoChange: [{ permission: 'finance:view', by: 'finance:approve' }] };
            return {};
        });
        await accountsPage();
        fireEvent.click(await screen.findByLabelText(/Officers only/));
        expect(await screen.findByTestId('books-refusal')).toBeInTheDocument();
        expect(screen.queryByTestId('books-save')).toBeNull();
    });
});

describe('the first run (1o)', () => {
    beforeEach(() => {
        h.nav.page = 'treasury';
        setFinances([]);
        h.subset.mockImplementation(async (q: string) => (q === 'finance_position'
            ? { held: ok({ total: 0, accounts: [] }), committed: ok({ total: 0, lines: [] }), available: ok(0), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }), whereItWent: ok({ since: '', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }) }
            : null));
    });
    it('a treasurer opens it in three steps; the opening balance is signed by them', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        render(<FinancesView />);
        await screen.findByTestId('first-run-open');
        fireEvent.change(screen.getByTestId('first-run-alt'), { target: { value: 'LYRAR_BANK' } });
        fireEvent.change(screen.getByTestId('first-run-amount'), { target: { value: '2000000' } });
        expect(screen.getByTestId('first-run-opening')).toHaveTextContent('Stated by Ander Kraus');
        fireEvent.click(screen.getByTestId('first-run-open'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:open_treasury', { name: 'General', gameHandle: 'LYRAR_BANK', openingBalance: 2_000_000 }));
    });
    it('another treasurer got there first: the server\'s words, and Reload', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error('The treasury is already set up. Add an account in Accounts & rules instead.'), { code: 'TREASURY_OPEN' }); });
        render(<FinancesView />);
        fireEvent.click(await screen.findByTestId('first-run-open'));
        expect(await screen.findByTestId('first-run-refusal')).toHaveTextContent('The treasury is already set up.');
        expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    });
    it('without finance:manage: who sets it up, and no control; their own money is one press away', async () => {
        h.perms = ['finance:view', 'finance:deposit'];
        render(<FinancesView />);
        expect(await screen.findByText('A treasurer sets it up.')).toBeInTheDocument();
        expect(screen.queryByTestId('first-run-open')).toBeNull();
        expect(screen.getByTestId('treasury-your-money')).toBeInTheDocument();
    });
    describe('the treasurer named', () => {
        const answer = (body: unknown) => {
            const was = h.subset.getMockImplementation() as (q: string) => Promise<unknown>;
            h.subset.mockImplementation(async (q: string) => {
                if (q === 'finance_treasurers') { if (body instanceof Error) throw body; return body; }
                return was(q);
            });
        };
        const people = [{ id: 40, name: 'Cdr Vale', avatarUrl: null }, { id: 41, name: 'Rhee', avatarUrl: null }];
        beforeEach(() => { h.perms = ['finance:view', 'finance:deposit']; });
        it('names them, through the chip, "and others" when there may be more', async () => {
            answer({ treasurers: ok({ people, more: true }) });
            render(<FinancesView />);
            const line = await screen.findByText(/Cdr Vale/);
            await waitFor(() => expect(screen.getByTestId('treasurers-line')).toHaveTextContent(/Cdr Vale, .*Rhee and others set it up\.$/));
            expect(line.closest('[data-member-chip]')).not.toBeNull();
        });
        it('one treasurer and two read as a sentence', async () => {
            answer({ treasurers: ok({ people: people.slice(0, 1), more: false }) });
            render(<FinancesView />);
            await waitFor(() => expect(screen.getByTestId('treasurers-line')).toHaveTextContent(/Cdr Vale sets it up\.$/));
            cleanup();
            answer({ treasurers: ok({ people, more: false }) });
            render(<FinancesView />);
            await waitFor(() => expect(screen.getByTestId('treasurers-line')).toHaveTextContent(/Cdr Vale and .*Rhee set it up\.$/));
        });
        it.each([
            ['a failed read', () => new Error('down')],
            ['a failed block', () => ({ treasurers: UNAVAILABLE })],
            ['an empty answer that may be missing someone', () => ({ treasurers: ok({ people: [], more: true }) })],
        ])('could not tell (%s) keeps the plain sentence, never nobody', async (_what, body) => {
            answer(body());
            render(<FinancesView />);
            await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_treasurers'));
            expect(await screen.findByText('A treasurer sets it up.')).toBeInTheDocument();
            expect(screen.queryByText(/Nobody/)).toBeNull();
        });
        it('only a read that vouches for it says nobody', async () => {
            answer({ treasurers: ok({ people: [], more: false }) });
            render(<FinancesView />);
            expect(await screen.findByText('Nobody here holds the treasury yet.')).toBeInTheDocument();
        });
    });
});

describe('the pure halves', () => {
    it('presetSteps: what each move writes, in the only safe order', () => {
        expect(presetSteps('open_books', 'summary_only')).toEqual(['set', 'summary_on']);
        expect(presetSteps('open_books', 'officers_only')).toEqual(['summary_off', 'set']);
        expect(presetSteps('summary_only', 'open_books')).toEqual(['set', 'summary_off']);
        expect(presetSteps('officers_only', 'open_books')).toEqual(['set', 'summary_off']);
        expect(presetSteps('summary_only', 'officers_only')).toEqual(['summary_off']);
        expect(presetSteps('officers_only', 'summary_only')).toEqual(['summary_on']);
        expect(presetSteps('summary_only', 'summary_only')).toEqual([]);
    });
    it('row words from the member\'s side, and a rejected claim\'s reason', () => {
        expect(moneyRowWord({ entryType: 'payout', status: 'pending' })).toBe('Owed');
        expect(moneyRowWord({ entryType: 'payout', status: 'confirmed' })).toBe('Paid');
        expect(moneyRowWord({ entryType: 'withdrawal', status: 'pending' })).toBe('Requested');
        expect(moneyRowWord({ entryType: 'deposit', status: 'pending' })).toBe('Pending');
        expect(rejectionReason({ status: 'rejected', notes: 'x\n[rejected] first\n[rejected] wrong alt' })).toBe('Wrong alt');
        expect(rejectionReason({ status: 'confirmed', notes: '[rejected] x' })).toBeNull();
    });
    it('the lines under the figures are absolute and plain', () => {
        const d = (s: string) => `d(${s.slice(0, 10)})`;
        expect(owedSub({ entries: 0, latestAt: null }, d)).toBe('No payout waiting');
        expect(owedSub({ entries: 2, latestAt: '2026-10-03T00:00:00Z' }, d)).toBe('2 payouts · settled d(2026-10-03)');
        expect(waitingSub({ claims: { entries: 1 }, requests: { entries: 0 }, oldest: '2026-10-02T00:00:00Z' }, d, 'LYRA-8F2KQ')).toBe('1 claim · LYRA-8F2KQ · since d(2026-10-02)');
        // Requests are never folded into the claims' line (they get their own, under the figure).
        expect(waitingSub({ claims: { entries: 1 }, requests: { entries: 1 }, oldest: null }, d, 'LYRA-8F2KQ')).toBe('1 claim');
        expect(waitingSub({ claims: { entries: 0 }, requests: { entries: 2 }, oldest: null }, d, null)).toBe('2 requests');
        expect(onlyClaimReference([entry({ status: 'pending', memo: 'A' }), entry({ status: 'pending', memo: 'B' })])).toBeNull();
    });
    it('a body of the wrong shape is a failed read, and a block that is not ok stays unavailable', () => {
        expect(landMoney({ owedToMe: {} })).toBeNull();
        const m = landMoney({ owedToMe: { state: 'ok', data: { amount: 'x' } }, paidIn: UNAVAILABLE, waiting: UNAVAILABLE, entries: UNAVAILABLE });
        expect(m?.owedToMe.state).toBe('unavailable');
        expect(landBooks({ holders: { view: { state: 'ok', data: 3 } }, mayChange: 'yes' })?.mayChange).toBe(false);
    });
    it('a preset touches finance:view and nothing else; names and alts are refused, never cut', () => {
        expect(presetGrants(['finance:deposit', 'finance:view'], 'officers_only')).toEqual(['finance:deposit']);
        expect(presetGrants(['finance:deposit'], 'open_books')).toEqual(['finance:deposit', 'finance:view']);
        expect(presetGrants(['finance:view'], 'open_books')).toEqual(['finance:view']);
        expect(altInput('https://robertsspaceindustries.com/citizens/LYRAR_BANK')).toEqual({ value: 'LYRAR_BANK', problem: null });
        expect(altInput('')).toEqual({ value: null, problem: null });
        expect(altInput('two words').problem).not.toBeNull();
        expect(nameProblem('x'.repeat(61))).toBe('Keep it to 60 characters.');
        expect(nameProblem('  ')).toBe('Name the account.');
    });
});

describe('kit: FigureCard and NumberedStep', () => {
    it('FigureCard draws the caller\'s figure under its label, toned, and never a zero of its own', () => {
        render(<FigureCard tone="ok" focal label="The org owes me" figure={<Money amount={190_272} size="lg" sign="signed" />} sub="1 payout" />);
        const card = document.querySelector('[data-figure-card="ok"]') as HTMLElement;
        expect(card).toHaveAttribute('data-focal');
        expect(within(card).getByRole('heading')).toHaveTextContent('The org owes me');
        expect(card).toHaveTextContent('1 payout');
        cleanup();
        render(<FigureCard label="Paid in" figure={null} />);
        expect(document.querySelector('[data-figure-card="neutral"]')).not.toHaveTextContent(/\d/);
    });
    it('NumberedStep is a section named by its question; optional and done say so', () => {
        render(<><NumberedStep n={1} title="Name the account" done hint="One is enough." /><NumberedStep n={2} title="Whose behalf" optional /></>);
        const first = screen.getByRole('region', { name: /Step 1:\s*Name the account/ });
        expect(first).toHaveAttribute('data-done');
        expect(first).toHaveTextContent('One is enough.');
        expect(screen.getByRole('region', { name: /Step 2:\s*Whose behalf/ })).toHaveTextContent('Optional');
    });
});

// =============================================================================
// Slice 4 review: the defects the design and correctness reviews found, each pinned by its behaviour.
// =============================================================================
const { memberGlyph, waitingFigure, moneyLines } = await import('../components/views/finances/money/moneyModel');
const { previewRefusal } = await import('../components/views/finances/accounts/booksRefusal');
const { nearCap } = await import('../components/views/finances/accounts/accountsModel');
const { formatUserDate } = await import('../lib/time');

/** One member's money for someone the roster cannot name (id 99 is not on it). */
function Named() {
    return <section data-testid="money-host"><MemberMoneyPage shell={memberShell(99)} /></section>;
}

const position0 = () => ({ held: ok({ total: 0, accounts: [] }), committed: ok({ total: 0, lines: [] }), available: ok(0), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }), whereItWent: ok({ since: '', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }) });

describe('review: a member\'s money', () => {
    it('an officer\'s "I\'ve paid it" leaves the row in place, and the re-read shows it Paid (never hidden for good)', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        const owed = owedRow();
        memberBody = money({ entries: ok({ rows: [owed], total: 1, next: null }) });
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'finance:approve_entry') {
                memberBody = money({ owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), entries: ok({ rows: [{ ...owed, status: 'confirmed' }], total: 1, next: null }) });
                return { applied: true };
            }
            return {};
        });
        render(<Host self={false} id={3} />);
        fireEvent.click(await screen.findByTestId('money-pay'));
        await waitFor(() => expect(document.querySelector('[data-money-line="entry"]')).toHaveAttribute('data-word', 'Paid'));
        expect(document.querySelectorAll('[data-money-line]')).toHaveLength(1);
        expect(screen.queryByTestId('money-pay')).toBeNull();
        expect(screen.queryByTestId('money-shown')).toBeNull();
    });
    it('An officer\'s "I\'ve paid it" the account cannot cover is refused under the button in those words; the payout stays owed', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        const owed = owedRow();
        memberBody = money({ entries: ok({ rows: [owed], total: 1, next: null }) });
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'finance:approve_entry') throw Object.assign(new Error("This would take the account below zero, so it can't be approved. (ref: 5)"), { status: 409, code: 'ACCOUNT_BELOW_ZERO' });
            return {};
        });
        render(<Host self={false} id={3} />);
        fireEvent.click(await screen.findByTestId('money-pay'));
        const refused = await screen.findByTestId('money-pay-refused');
        expect(refused).toHaveAttribute('role', 'alert');
        expect(refused).toHaveTextContent(/^This would take the account below zero, so it can't be approved\.$/);
        await waitFor(() => expect(screen.getByTestId('money-pay')).toBeEnabled());
        expect(document.querySelector('[data-money-line="entry"]')).not.toHaveAttribute('data-word', 'Paid');
        expect(h.toast).not.toHaveBeenCalled();
    });
    describe('a member takes back their own waiting request', () => {
        const mine = () => entry({ status: 'pending', entryType: 'withdrawal', amount: -900, notes: 'Fuel' });
        const taken = (e: LedgerEntry): LedgerEntry => ({ ...e, status: 'rejected', withdrawnByMember: true, approvedAt: '2026-09-15T12:00:00.000Z' });
        const body = (...rows: LedgerEntry[]) => my({ entries: ok({ rows, total: rows.length, next: null }) });
        const line = () => document.querySelector('[data-money-line="entry"]') as HTMLElement;
        it('asks first, sends the entry alone, and the re-read shows it Withdrawn by them, never declined', async () => {
            const e = mine();
            myBody = body(e);
            h.rpc.mockImplementation(async () => { myBody = body(taken(e)); return { withdrawn: true }; });
            render(<Host self />);
            fireEvent.click(await screen.findByTestId('money-withdraw'));
            await waitFor(() => expect(line()).toHaveAttribute('data-word', 'Withdrawn'));
            expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw this request?', confirmText: 'Withdraw' }));
            expect(h.rpc.mock.calls).toEqual([['finance:withdraw_entry', { entryId: e.id }]]);
            expect(line()).toHaveTextContent('You took this request back.');
            expect(line()).not.toHaveTextContent(/rejected|declined/i);
            expect(screen.queryByTestId('money-withdraw')).toBeNull();
            expect(screen.queryByTestId('money-reason')).toBeNull();
        });
        it('answered no, nothing is sent', async () => {
            myBody = body(mine());
            h.confirm.mockImplementation(async () => false);
            render(<Host self />);
            fireEvent.click(await screen.findByTestId('money-withdraw'));
            await waitFor(() => expect(h.confirm).toHaveBeenCalled());
            expect(h.rpc).not.toHaveBeenCalled();
        });
        it('an officer decided first: the server\'s words, and the row read again as decided', async () => {
            const e = mine();
            myBody = body(e);
            h.rpc.mockImplementation(async () => {
                myBody = body({ ...e, status: 'confirmed' });
                throw Object.assign(new Error('An officer already decided this one, so it can no longer be withdrawn. (ref: 9)'), { status: 409 });
            });
            render(<Host self />);
            fireEvent.click(await screen.findByTestId('money-withdraw'));
            await waitFor(() => expect(line()).toHaveAttribute('data-word', 'Confirmed'));
            expect(h.toast).toHaveBeenCalledWith('Not withdrawn', null, '', { variant: 'error', description: 'An officer already decided this one, so it can no longer be withdrawn.' });
        });
        it('on a later page, that page is read again', async () => {
            const e = mine();
            let second = [e];
            myBody = my({ entries: ok({ rows: [entry()], total: 2, next: { before: 'b', beforeId: 'i' } }) });
            const was = h.subset.getMockImplementation() as (q: string) => Promise<unknown>;
            h.subset.mockImplementation(async (q: string) => (q.includes('before') ? my({ entries: ok({ rows: second, total: 2, next: null }) }) : was(q)));
            h.rpc.mockImplementation(async () => { second = [taken(e)]; return { withdrawn: true }; });
            render(<Host self />);
            await screen.findByTestId('money-entries');
            // The entries show from the body before the pager has taken page 1, and a press while it is busy does nothing.
            await waitFor(() => expect(screen.getByRole('navigation', { name: 'Entry pages' })).not.toHaveAttribute('aria-busy'));
            fireEvent.click(screen.getByRole('button', { name: /older/i }));
            fireEvent.click(await screen.findByTestId('money-withdraw'));
            await waitFor(() => expect(line()).toHaveAttribute('data-word', 'Withdrawn'));
        });
        it('is offered on nothing else: decided, someone else\'s, recorded for or by another, a module\'s, a payout owed', async () => {
            myBody = body(
                entry(), entry({ status: 'pending', createdByUserId: 7 }), entry({ status: 'pending', counterpartyUserId: 7 }),
                entry({ status: 'pending', source: 'fleet', sourceId: 'repair:1' }), entry({ status: 'pending', relatedEntryId: 'x' }), owedRow(),
            );
            render(<Host self />);
            await screen.findByTestId('money-entries');
            expect(document.querySelectorAll('[data-money-line]')).toHaveLength(6);
            expect(screen.queryByTestId('money-withdraw')).toBeNull();
        });
        it('never on a member\'s money as an officer reads it, whatever the officer holds', async () => {
            h.perms = ['finance:view', 'finance:approve', 'finance:manage', 'finance:withdraw_request', 'finance:deposit'];
            h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
            const e = mine();
            memberBody = money({ entries: ok({ rows: [e, taken({ ...e, id: 'b' })], total: 2, next: null }) });
            render(<Host self={false} id={3} />);
            await screen.findByTestId('money-entries');
            expect(screen.queryByTestId('money-withdraw')).toBeNull();
            expect(document.querySelector('[data-word="Withdrawn"]')).toHaveTextContent('The member took this request back.');
        });
    });
    it('Waiting never adds claims (in) to requests (out): the claims are the figure, the requests their own line', async () => {
        myBody = my({ waiting: ok({ claims: { amount: 1_000_000, entries: 1 }, requests: { amount: 1_000_000, entries: 1 }, oldest: null }) });
        render(<Host self />);
        const fig = await screen.findByTestId('money-waiting');
        expect(fig).toHaveTextContent(/1,000,000/);
        expect(screen.getByTestId('money-waiting-card')).not.toHaveTextContent(/2,000,000/);
        expect(screen.getByTestId('money-waiting-requests')).toHaveTextContent('1 request');
        expect(waitingFigure({ claims: { amount: 0, entries: 0 }, requests: { amount: 50, entries: 1 } })).toEqual({ kind: 'requests', amount: 50, other: null });
    });
    it('a member with nothing at all gets one line and Record a deposit, never three cards of 0', async () => {
        myBody = my({
            owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), paidIn: ok({ amount: 0, entries: 0 }),
            waiting: ok({ claims: { amount: 0, entries: 0 }, requests: { amount: 0, entries: 0 }, oldest: null }), entries: ok({ rows: [], total: 0, next: null }),
        });
        render(<Host self />);
        expect(await screen.findByTestId('money-empty')).toHaveTextContent('Nothing with your name on it yet.');
        expect(document.querySelectorAll('[data-figure-card]')).toHaveLength(0);
        expect(screen.getByTestId('money-record-deposit')).toBeInTheDocument();
    });
    it('with nothing yet, Request a withdrawal is offered on its own permission and opens its dialog (assets-3)', async () => {
        const nothing = () => my({
            owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), paidIn: ok({ amount: 0, entries: 0 }),
            waiting: ok({ claims: { amount: 0, entries: 0 }, requests: { amount: 0, entries: 0 }, oldest: null }), entries: ok({ rows: [], total: 0, next: null }),
        });
        h.perms = ['finance:withdraw_request'];
        myBody = nothing();
        render(<Host self />);
        await screen.findByTestId('money-empty');
        expect(screen.queryByTestId('money-record-deposit')).toBeNull();
        fireEvent.click(screen.getByTestId('money-request-withdrawal'));
        expect(await screen.findByRole('dialog', { name: 'Request a withdrawal' })).toBeInTheDocument();
        cleanup();
        h.perms = ['finance:deposit'];
        render(<Host self />);
        await screen.findByTestId('money-empty');
        expect(screen.queryByTestId('money-request-withdrawal')).toBeNull();
    });
    it('a member the roster cannot name: the officer\'s words say "this member", never a gap', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        render(<Named />);
        expect(await screen.findByTestId('money-owed-card')).toHaveTextContent('The org owes this member');
        expect(screen.getByTestId('money-host').textContent).not.toMatch(/owes {2}|naming {2}| {2}yet/);
    });
    it('"Open my money" opens My money in Finances, never the personnel record', () => {
        render(<YourMoney />);
        fireEvent.click(screen.getByTestId('treasury-your-money'));
        expect(h.open).toHaveBeenCalledWith('money');
        expect(screen.getByTestId('treasury-your-money')).not.toHaveTextContent(/record/i);
    });
    it('a re-read (a notice about the viewer) holds a later page still; back on page 1 the fresh first page shows', async () => {
        const cursor = { before: '2026-09-14T12:00:00.000Z', beforeId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000999' };
        let first = { ...my(), entries: ok({ rows: [entry({ notes: 'Newest' })], total: 2, next: cursor }) };
        const older = { ...my(), entries: ok({ rows: [entry({ notes: 'Older one' })], total: 2, next: null }) };
        h.subset.mockImplementation(async (q: string) => (q.includes('before=') ? older : first));
        render(<Host self />);
        const pager = await screen.findByRole('navigation', { name: 'Entry pages' });
        await waitFor(() => expect(pager).not.toHaveAttribute('aria-busy'));
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        expect(await screen.findByText('Older one')).toBeInTheDocument();
        first = { ...my(), entries: ok({ rows: [entry({ notes: 'Brand new' }), entry({ notes: 'Newest' })], total: 3, next: cursor }) };
        const calls = h.subset.mock.calls.length;
        window.dispatchEvent(new Event('app:realtime:notification-update'));
        await waitFor(() => expect(h.subset.mock.calls.length).toBeGreaterThan(calls));
        await new Promise((r) => setTimeout(r, 20));
        expect(screen.getByText('Older one')).toBeInTheDocument();
        fireEvent.click(within(pager).getByRole('button', { name: /Newer/ }));
        expect(await screen.findByText('Brand new')).toBeInTheDocument();
    });
    it('rows read from the member\'s side: money to them is an up arrow in its state; a settlement batch is unfolded', () => {
        expect(memberGlyph({ entryType: 'payout', status: 'confirmed', amount: -10, relatedEntryId: null })).toMatchObject({ icon: 'fa-arrow-up', tone: 'ok' });
        expect(memberGlyph({ entryType: 'payout', status: 'pending', amount: -10, relatedEntryId: null })).toMatchObject({ icon: 'fa-arrow-up', tone: 'warn' });
        expect(memberGlyph({ entryType: 'withdrawal', status: 'confirmed', amount: -10, relatedEntryId: null }).tone).toBe('ok');
        expect(memberGlyph({ entryType: 'deposit', status: 'pending', amount: 10, relatedEntryId: null }).icon).toBe('fa-hourglass-half');
        const group = '22222222-2222-4222-8222-222222222222';
        const batch = [
            entry({ entryType: 'payout', status: 'pending', amount: -100, source: 'operation', sourceId: HALO, transferGroupId: group }),
            entry({ entryType: 'payout', status: 'confirmed', amount: -200, source: 'operation', sourceId: HALO, transferGroupId: group }),
        ];
        expect(moneyLines(batch).map((l) => l.kind)).toEqual(['entry', 'entry']);
    });
    it('the visibility line leads My money and claims no more than is true', async () => {
        render(<Host self />);
        expect(await screen.findByTestId('money-visibility')).toHaveTextContent('Open books: members who read the ledger see these entries.');
        expect(screen.getByTestId('money-visibility')).not.toHaveTextContent('every member');
    });
});

describe('The way to one\'s own money, and the shared pieces', () => {
    it('a member who cannot read the treasury lands on My money; a Client is refused and offered no money', async () => {
        h.nav.page = 'treasury';
        h.perms = [];
        h.viewer = { ...h.viewer, roleId: 9 };
        render(<FinancesView />);
        await screen.findByTestId('finances-closed');
        expect(screen.queryByTestId('treasury-your-money')).toBeNull();
        expect(h.subset).not.toHaveBeenCalled();
        cleanup();
        h.viewer = { ...h.viewer, roleId: 2 };
        render(<FinancesView />);
        await screen.findByTestId('money-owed');
        expect(document.querySelector('[data-finance-page="money"]')).not.toBeNull();
        expect(screen.queryByTestId('finances-closed')).toBeNull();
        expect(h.replace).toHaveBeenCalledWith('money', null);
    });
    it('a short month is three letters in every list (never "Sept" beside "Oct")', () => {
        const out = formatUserDate('2026-09-22T12:00:00Z', { timezone: 'UTC', dateFormat: 'compact_12h' });
        expect(out).not.toMatch(/Sept/);
        expect(out).toMatch(/22 Sep 26/);
        expect(formatUserDate('2026-10-02T12:00:00Z', { timezone: 'UTC', dateFormat: 'compact_12h' })).toMatch(/02 Oct 26/);
    });
    it('a counter shows only from 80% of its cap', () => {
        expect(nearCap(0, 60)).toBeUndefined();
        expect(nearCap(47, 60)).toBeUndefined();
        expect(nearCap(48, 60)).toBe('48 / 60');
    });
    it('previewRefusal: a moved set is stale; not-held and zero holders are the editor\'s sentences', () => {
        const base = { baseVersion: 'v7', grants: { added: [], removed: [] }, effects: [], impliedNoChange: [], affected: { count: 0, members: [], more: 0 }, zeroHolder: { refused: false, permissions: [] }, escalation: { refused: false, reason: null, permissions: [] }, tierChange: null, roleId: 2 } as unknown as Parameters<typeof previewRefusal>[1];
        const details = { baseVersion: 'v7', allPermissions: [{ name: 'finance:approve', description: 'Confirm money moved' }] } as unknown as Parameters<typeof previewRefusal>[0];
        expect(previewRefusal(details, base, 'officers_only')).toBeNull();
        expect(previewRefusal(details, { ...base, baseVersion: 'v8' }, 'officers_only')?.stale).toBe(true);
        expect(previewRefusal(details, { ...base, escalation: { refused: true, reason: 'not_held', permissions: ['finance:approve'] } }, 'open_books')?.words)
            .toBe('You can’t give a permission your own set doesn’t have: Confirm money moved.');
        expect(previewRefusal(details, { ...base, zeroHolder: { refused: true, permissions: [{ name: 'finance:approve', description: 'Confirm money moved' }] } }, 'officers_only')?.words)
            .toBe('Nobody else would have Confirm money moved. Give it to another permission set first.');
    });
});

describe('Accounts & rules and the first run', () => {
    beforeEach(() => {
        h.perms = ['finance:view', 'finance:manage'];
        h.nav.page = 'accounts';
    });
    it('an account below zero offers Move funds INTO it (the dialog opens with it as To), never a dead end', async () => {
        setFinances([account({ id: 1, name: 'General', balanceCached: 5_000_000 }), account({ id: 2, name: 'Ops float', type: 'ops', gameHandle: null, balanceCached: -20_000 })]);
        await accountsPage();
        fireEvent.click(screen.getByRole('button', { name: 'Archive Ops float' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ops float is 20,000 aUEC below zero', message: 'Move funds into it first.' })));
        const dialog = await screen.findByTestId('move-funds');
        expect((within(dialog).getByTestId('move-to') as HTMLSelectElement).value).toBe('2');
        expect((within(dialog).getByTestId('move-from') as HTMLSelectElement).value).toBe('1');
        expect(h.rpc).not.toHaveBeenCalledWith('finance:archive_account', expect.anything());
    });
    it('each share bar is the account\'s share of what is held; the page is three headed panels', async () => {
        setFinances([account({ id: 1, balanceCached: 5_000_000 })]);
        await accountsPage();
        await waitFor(() => expect(document.querySelector('[data-share]')).toHaveAttribute('data-share', '54'));
        expect([...document.querySelectorAll('[data-rule-panel]')].map((p) => p.getAttribute('data-rule-panel'))).toEqual(['accounts', 'who-sees', 'service-fees', 'categories']);
        expect(within(document.querySelector('[data-rule-panel="categories"]') as HTMLElement).getByText('Entries with no category.')).toBeInTheDocument();
    });
    it('a first run that failed part-way says so, offers Reload, reads the treasury again and keeps the server\'s words', async () => {
        h.nav.page = 'treasury';
        setFinances([]);
        h.subset.mockImplementation(async (q: string) => (q === 'finance_position' ? position0() : null));
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error('The treasury was set up, but its opening balance was not recorded. Record it as an adjustment.'), { status: 500 }); });
        render(<FinancesView />);
        fireEvent.click(await screen.findByTestId('first-run-open'));
        const banner = await screen.findByTestId('first-run-refusal');
        expect(banner).toHaveTextContent('Not finished');
        expect(banner).not.toHaveTextContent('Not set up');
        expect(within(banner).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
        expect(h.toast).toHaveBeenCalledWith('Check the treasury', null, '', expect.objectContaining({ description: expect.stringContaining('opening balance was not recorded') }));
        await waitFor(() => expect(h.finances.refreshFinances as ReturnType<typeof vi.fn>).toHaveBeenCalled());
    });
    it('a second first run (062) says where the opening balance stands, in the server\'s words, with the way to it', async () => {
        h.nav.page = 'treasury';
        h.subset.mockImplementation(async (q: string) => (q === 'finance_position' ? position0() : null));
        const WAITING = 'The treasury is already set up, and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.';
        const cases: Array<{ perms: string[]; opening: string | null; words: string; button: string; page: string | null }> = [
            { perms: ['finance:view', 'finance:manage', 'finance:approve'], opening: 'waiting', words: WAITING, button: 'Open the desk', page: 'desk' },
            { perms: ['finance:view', 'finance:manage'], opening: 'waiting', words: WAITING, button: 'Open the ledger', page: 'ledger' },
            { perms: ['finance:view', 'finance:manage'], opening: 'recorded', words: 'The treasury is already set up, and its opening balance is on the ledger.', button: 'Open the ledger', page: 'ledger' },
            { perms: ['finance:view', 'finance:manage'], opening: 'not_found', words: 'The treasury is already set up, but its opening balance is not on the ledger yet. Look again before recording it as an adjustment.', button: 'Open the ledger', page: 'ledger' },
            { perms: ['finance:view', 'finance:manage'], opening: 'unread', words: 'The treasury is already set up. Its opening balance could not be checked: look at the ledger before recording it.', button: 'Open the ledger', page: 'ledger' },
            { perms: ['finance:view', 'finance:manage'], opening: null, words: 'The treasury is already set up. Add an account in Accounts & rules instead.', button: 'Reload', page: null },
        ];
        for (const c of cases) {
            h.perms = c.perms;
            h.open.mockReset();
            setFinances([]);
            h.rpc.mockImplementation(async () => {
                throw Object.assign(new Error(`${c.words} (ref: 3)`), {
                    status: 409, code: 'TREASURY_OPEN', body: { success: false, message: c.words, code: 'TREASURY_OPEN', ...(c.opening ? { opening: c.opening } : {}), requestId: '3' },
                });
            });
            render(<FinancesView />);
            fireEvent.change(await screen.findByTestId('first-run-amount'), { target: { value: '250000' } });
            fireEvent.click(screen.getByTestId('first-run-open'));
            const banner = await screen.findByTestId('first-run-refusal');
            expect(banner).toHaveTextContent('Already set up');
            expect(banner).toHaveTextContent(c.words);
            expect(banner).not.toHaveTextContent('ref:');
            expect(within(banner).getAllByRole('button').map((b) => b.textContent)).toEqual([c.button]);
            fireEvent.click(within(banner).getByRole('button', { name: c.button }));
            if (c.page) expect(h.open).toHaveBeenCalledWith(c.page, null);
            else expect(h.open).not.toHaveBeenCalled();
            await waitFor(() => expect(h.finances.refreshFinances as ReturnType<typeof vi.fn>).toHaveBeenCalled());
            expect(h.toast).not.toHaveBeenCalledWith('Check the treasury', null, '', expect.anything());
            cleanup();
        }
    });
    it('the first run ticks no step before it is submitted, and has no footer explainer', async () => {
        h.nav.page = 'treasury';
        setFinances([]);
        h.subset.mockImplementation(async (q: string) => (q === 'finance_position' ? position0() : null));
        render(<FinancesView />);
        await screen.findByTestId('first-run-open');
        expect(document.querySelectorAll('[data-step][data-done]')).toHaveLength(0);
        expect(screen.queryByText(/as soon as it opens/)).toBeNull();
    });
});

// =============================================================================
// A member's money is Finances', never the personnel record.
// =============================================================================
const MemberMoneyLink = (await import('../components/views/finances/money/MemberMoneyLink')).default;
const { FINANCE_TABS, canOpenFinancePage, resolveFinancePage, financeLanding } = await import('../components/views/finances/shell/financePages');

describe('My money and one member\'s money in Finances', () => {
    const has = (perms: string[]) => (p: string) => perms.includes(p);
    it('the pages: My money is any non-Client member\'s own, after the Ledger; one member\'s money is an approver\'s record page, no link', () => {
        expect(FINANCE_TABS).toEqual(['treasury', 'ledger', 'money', 'desk', 'accounts']);
        expect(canOpenFinancePage('money', has([]), true)).toBe(true);
        expect(canOpenFinancePage('money', has(['finance:view']), false)).toBe(false);
        expect(canOpenFinancePage('member', has(['finance:view']), true)).toBe(false);
        expect(canOpenFinancePage('member', has(['finance:approve']), true)).toBe(true);
        expect(canOpenFinancePage('member', has(['finance:approve']), false)).toBe(false);
        expect(resolveFinancePage('member', has(['finance:approve']), true, null)).toBe('money');
        expect(resolveFinancePage('member', has(['finance:approve', 'finance:view']), true, null)).toBe('treasury');
        expect(resolveFinancePage('member', has(['finance:approve', 'finance:view']), true, 4)).toBe('member');
        expect(financeLanding(has([]), true)).toBe('money');
        expect(financeLanding(has(['finance:view']), true)).toBe('treasury');
        expect(resolveFinancePage('desk', has([]), true)).toBe('money');
    });
    it('every Finances page sits in the one column, so switching pages never moves it', async () => {
        const { FINANCE_BODY } = await import('../components/views/finances/shell/financePages');
        expect(FINANCE_BODY.split(' ')).toEqual(expect.arrayContaining(['mx-auto', 'w-full', 'max-w-[1480px]']));
        const { readFileSync } = await import('node:fs');
        const pages = ['treasury/TreasuryPage', 'treasury/CommittedPage', 'ledger/LedgerPage', 'money/MoneyPage', 'desk/DeskPage', 'accounts/AccountsPage', 'firstRun/FirstRunPage', 'firstRun/TreasuryStates'];
        for (const f of pages) {
            const src = readFileSync(`components/views/finances/${f}.tsx`, 'utf8');
            expect(src, f).toMatch(/FINANCE_BODY/);
            // No page keeps a width of its own beside the column (a measure for prose, 620 or less, is not a page width).
            expect(src, f).not.toMatch(/max-w-\[1[0-9]{3}px\]/);
        }
    });
    it('a treasury reader sees My money among the module header\'s sections, the one they are in marked current', async () => {
        setFinances([account()]);
        h.nav.page = 'money';
        h.perms = ['finance:view', 'finance:deposit'];
        render(<FinancesView />);
        await screen.findByTestId('money-owed');
        const nav = screen.getByRole('navigation', { name: 'Finances' });
        expect(within(nav).getAllByRole('button').filter((b) => !b.hasAttribute('data-module-section-button')).map((b) => b.textContent?.trim())).toEqual(['Treasury', 'Ledger', 'My money']);
        expect(within(nav).getByRole('button', { name: 'My money' })).toHaveAttribute('aria-current', 'page');
        // Record a deposit lives on My money (it read only finance_my, never the treasury's member read).
        expect(screen.getByTestId('money-record-deposit')).toBeInTheDocument();
        expect(h.subset.mock.calls.some(([q]) => String(q).startsWith('finance_member'))).toBe(false);
    });
    it('an approver on one member\'s money: their read, crumbs naming them, no link row, I\'ve paid it there', async () => {
        setFinances([account()]);
        h.nav.page = 'member'; h.nav.who = 3;
        h.perms = ['finance:view', 'finance:approve'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        render(<FinancesView />);
        await screen.findByTestId('money-owed');
        expect(h.subset).toHaveBeenCalledWith('finance_member&id=3');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Money · Ander Kraus');
        expect(screen.queryByRole('navigation', { name: 'Finances' })).toBeNull();
        expect(screen.getAllByTestId('money-pay')).toHaveLength(1);
        expect(h.replace).not.toHaveBeenCalled();
    });
    it('an approve-only officer (approve does not imply view) still opens one member\'s money: no treasury, no closed page', async () => {
        h.nav.page = 'member'; h.nav.who = 3;
        h.perms = ['finance:approve'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        render(<FinancesView />);
        await screen.findByTestId('money-owed');
        expect(h.subset).toHaveBeenCalledWith('finance_member&id=3');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Money · Ander Kraus');
        expect(screen.queryByTestId('finances-closed')).toBeNull();
        expect(h.replace).not.toHaveBeenCalled();
        const { financeAddressPermissions } = await import('../lib/ledger');
        expect(financeAddressPermissions('member')).toEqual(['finance:approve']);
    });
    it('the member page names the page the officer came from, which takes them back; the chip heads it with Open record', async () => {
        setFinances([account()]);
        h.nav.page = 'desk'; h.nav.who = null;
        h.perms = ['finance:view', 'finance:approve', 'user:view:roster'];
        h.viewer = { id: 1, name: 'Cdr Vale', organizationId: 'org-1', roleId: 2 };
        const { rerender } = render(<FinancesView />);
        h.nav.page = 'member'; h.nav.who = 3;
        rerender(<FinancesView />);
        await screen.findByTestId('money-owed');
        fireEvent.click(screen.getByRole('button', { name: 'The desk' }));
        expect(h.open).toHaveBeenLastCalledWith('desk');
        fireEvent.click(screen.getByTestId('member-money-record'));
        expect(h.viewMember).toHaveBeenCalledWith(3);
        cleanup();
        // Opened from a link (nowhere before it): the crumbs are the module and the page.
        h.perms = ['finance:view', 'finance:approve'];
        render(<FinancesView />);
        await screen.findByTestId('money-owed');
        expect(screen.queryByRole('button', { name: 'The desk' })).toBeNull();
        // Open record only where the viewer may open a member's record (hidden, never greyed).
        expect(screen.queryByTestId('member-money-record')).toBeNull();
    });
    it('a member named in Finances links to their money for finance:approve only (hidden, never greyed); your own name opens My money', () => {
        h.members = [{ id: 3, name: 'Ander Kraus', roleId: 2 }, { id: 4, name: 'Teodor Vance', roleId: 2 }];
        h.perms = ['finance:view'];
        render(<MemberMoneyLink id={4} name="Teodor Vance" />);
        expect(screen.queryByTestId('member-money-link')).toBeNull();
        cleanup();
        h.perms = ['finance:view', 'finance:approve'];
        render(<MemberMoneyLink id={4} name="Teodor Vance" />);
        fireEvent.click(screen.getByTestId('member-money-link'));
        expect(h.open).toHaveBeenCalledWith('member', null, 4);
        // The whole name, so a tag or a title before it never stands alone.
        expect(screen.getByTestId('member-money-link')).toHaveTextContent("Teodor Vance's money");
        cleanup();
        // Someone the roster does not carry (a guest from another org, someone gone): no money page, no link.
        render(<MemberMoneyLink id={99} name="Guest Pilot" />);
        expect(screen.queryByTestId('member-money-link')).toBeNull();
        cleanup();
        render(<MemberMoneyLink id={3} name="Ander Kraus" />);
        fireEvent.click(screen.getByTestId('member-money-link'));
        expect(h.open).toHaveBeenLastCalledWith('money');
        cleanup();
        h.viewer = { ...h.viewer, roleId: 9 };
        render(<MemberMoneyLink id={4} name="Teodor Vance" />);
        expect(screen.queryByTestId('member-money-link')).toBeNull();
    });
});

describe('The way in (nav, address, notices)', () => {
    it('the nav opens Finances for every non-Client member while it is on (My money), never for a Client, never while it is off', async () => {
        const { canOpenView } = await import('../lib/viewGates');
        const gate = (isClient: boolean, perms: string[], enabled = true) => ({ hasPermission: (p: string) => perms.includes(p), isClient, features: { finances: { enabled } }, governmentsEnabled: false }) as unknown as Parameters<typeof canOpenView>[1];
        expect(canOpenView('finances', gate(false, []))).toBe(true);
        expect(canOpenView('finances', gate(true, []))).toBe(false);
        expect(canOpenView('finances', gate(true, ['finance:view']))).toBe(false);
        expect(canOpenView('finances', gate(false, [], false))).toBe(false);
    });
    it('My money and one member\'s money are addresses; who= is an id on the member page only', async () => {
        const { parseAddress, formatAddress } = await import('../lib/addressable');
        expect(parseAddress('?view=finances&page=money')).toEqual({ view: 'finances', financePage: 'money' });
        expect(parseAddress('?view=finances&page=member&who=4')).toEqual({ view: 'finances', financePage: 'member', financeWho: 4 });
        expect(parseAddress('?view=finances&page=member&who=4x')).toEqual({ view: 'finances', financePage: 'member' });
        expect(parseAddress('?view=finances&page=ledger&who=4')).toEqual({ view: 'finances', financePage: 'ledger' });
        expect(formatAddress('/', { view: 'finances', financePage: 'member', financeWho: 4 })).toBe('/?view=finances&page=member&who=4');
        expect(formatAddress('/', { view: 'finances', financePage: 'money', financeWho: 4 })).toBe('/?view=finances&page=money');
    });
    it('a notice about the member\'s own money opens My money, never the personnel record', async () => {
        const { FINANCE_MY_MONEY_LINK, currentNoticeLink } = await import('../lib/ledger');
        expect(FINANCE_MY_MONEY_LINK).toBe('?view=finances&page=money');
        // Nothing else is rewritten.
        for (const type of ['finance_confirmed', 'finance_paid', 'finance_rejected', 'finance_settled']) {
            expect(currentNoticeLink('?view=me', type)).toBe(FINANCE_MY_MONEY_LINK);
        }
        expect(currentNoticeLink('?view=me', 'personnel_rank')).toBe('?view=me');
        expect(currentNoticeLink('?view=finances&page=desk', 'finance_confirmed')).toBe('?view=finances&page=desk');
        expect(currentNoticeLink(null, 'finance_paid')).toBeNull();
    });
});

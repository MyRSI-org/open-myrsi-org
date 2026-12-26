import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { LedgerEntry, TreasuryAccount } from '../types';
import { depositReference } from '../lib/depositReference';
import { parseAddress, formatAddress } from '../lib/addressable';
import { canOpenView } from '../lib/viewGates';
import { needsAPersonTiles } from '../components/views/finances/treasury/needsAPersonTiles';
import { timeBudget } from './helpers/timeBudget';
import { shownAt, utilitiesAt, winning } from './helpers/containerLayout';

// =============================================================================
// The Finances shell, the Treasury, Committed, the Ledger and the claim, by behaviour.
// =============================================================================

const HALO = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    perms: [] as string[],
    usersMeta: undefined as unknown,
    viewer: { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    finances: {} as Record<string, unknown>,
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    nav: { page: 'treasury', entry: null as string | null },
    open: vi.fn(),
    replace: vi.fn(),
    viewOp: vi.fn(),
    toast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    fmt: Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `d(${s})`, time: (s?: string | null) => `t(${s})`, prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.finances }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: (o?: unknown) => h.confirm(o) }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [{ id: HALO, name: 'Halo Sweep' }] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [{ id: 3, name: 'Ander Kraus', roleId: 2 }, { id: 4, name: 'Teodor Vance', roleId: 2, rsiHandle: 'Ghostline' }, { id: 9, name: 'A Client', roleId: 9 }, { id: 12, name: 'Mara Left', roleId: 2, departedAt: '2026-10-01T00:00:00Z' }], usersMeta: h.usersMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ financePage: h.nav.page, financeEntry: h.nav.entry, openFinances: h.open, replaceFinances: h.replace, viewOperationDetails: h.viewOp }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const FinancesView = (await import('../components/views/finances/FinancesView')).default;
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');

let seq = 0;
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => {
    seq += 1;
    return {
        id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq).padStart(12, '0')}`, organizationId: 'org-1', accountId: 1, entryType: 'deposit', amount: 1000, status: 'confirmed',
        memo: null, counterpartyUserId: null, counterpartyText: null, category: null, source: null, sourceId: null, operationUuid: null, relatedInventoryId: null,
        relatedEntryId: null, transferGroupId: null, createdByUserId: 1, approvedByUserId: null, approvedAt: null, notes: null,
        createdAt: '2026-09-14T12:00:00.000Z', updatedAt: '2026-09-14T12:00:00.000Z', ...o,
    };
};
const account: TreasuryAccount = {
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 5_000_000,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const ok = <T,>(data: T) => ({ state: 'ok', data });
const position = (o: Record<string, unknown> = {}) => ({
    held: ok({ total: 9_240_000, accounts: [{ id: 1, name: 'General', type: 'general', gameHandle: 'LYRAR_BANK', balance: 9_240_000, isActive: true }] }),
    committed: ok({ total: 1_580_500, lines: [
        { entryType: 'withdrawal', source: null, operationId: null, operationName: null, operationWithheld: false, operationDeleted: false, entries: 2, total: 487_500, oldest: '2026-09-14T00:00:00Z' },
        { entryType: 'payout', source: 'operation', operationId: null, operationName: null, operationWithheld: true, operationDeleted: false, entries: 11, total: 1_093_000, oldest: '2026-09-13T00:00:00Z' },
    ] }),
    available: ok(7_659_500),
    depositsWaiting: ok({ amount: 1_340_000, entries: 5, oldest: '2026-09-12T00:00:00Z' }),
    whereItWent: ok({ since: '2026-08-16T00:00:00Z', lines: [{ category: 'repairs', moneyIn: 0, moneyOut: 400_000, entries: 2 }, { category: 'op_earnings', moneyIn: 900_000, moneyOut: 0, entries: 1 }] }),
    thirtyDayNet: ok(500_000),
    comb: ok({ weeks: [{ week: '2026-09-07', moneyIn: 0, moneyOut: 0, net: 100, entries: 1 }] }),
    ...o,
});
const my = (o: Record<string, unknown> = {}) => ({
    owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), paidIn: ok({ amount: 0, entries: 0 }),
    waiting: ok({ claims: { amount: 0, entries: 0 }, requests: { amount: 0, entries: 0 }, oldest: null }),
    entries: ok({ rows: [], total: 0, next: null }),
    depositTargets: ok([{ id: 1, name: 'General', type: 'general', gameHandle: 'LYRAR_BANK', referenceSeq: 2 }]),
    confirmers: ok(5), ledgerOpenToMembers: ok(true), referenceSlug: 'lyrar', ...o,
});
let ledgerPage: unknown;
let positionBody: unknown;
let myBody: unknown;

beforeEach(() => {
    h.perms = ['finance:view'];
    h.nav = { page: 'treasury', entry: null };
    h.open.mockReset(); h.replace.mockReset(); h.toast.mockReset();
    h.rpc.mockReset(); h.rpc.mockImplementation(async () => ({}));
    positionBody = position();
    myBody = my();
    ledgerPage = { entries: [entry({ notes: 'Salvage run' })], total: 1482, next: { before: '2026-09-14T12:00:00Z', beforeId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000999' }, partners: [], order: 'created' };
    h.subset.mockReset();
    h.subset.mockImplementation(async (q: string) => {
        if (q === 'finance_position') { if (positionBody instanceof Error) throw positionBody; return positionBody; }
        if (q.startsWith('finance_my')) return myBody;
        if (q.startsWith('finance_ledger_detail')) return null;
        if (q.startsWith('finance_ledger')) { if (ledgerPage instanceof Error) throw ledgerPage; return ledgerPage; }
        return null;
    });
    h.finances = {
        financesOverview: { accounts: [account], totalBalance: 0, pendingDepositsCount: 0, pendingDepositsAmount: 0, pendingWithdrawalsCount: 0, pendingWithdrawalsAmount: 0, thirtyDayNet: 0, recentEntries: [] },
        treasuryAccounts: [account], treasuryLedger: [],
        treasuryPending: { entries: [entry({ status: 'pending' }), entry({ status: 'pending', entryType: 'withdrawal', amount: -5 })], total: 2 },
        treasuryReceivables: { entries: [], total: 0 },
        treasuryReadyOps: { ops: [{ id: HALO, name: 'Halo Sweep', settleReadyAt: '2026-09-13T00:00:00Z', tracksUec: true, totalUec: 1, totalCosts: 0 }], total: 1 },
        refreshFinances: vi.fn(async () => undefined),
    };
});
afterEach(cleanup);

const view = async () => {
    render(<FinancesView />);
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the treasury' })).toBeNull());
};
const pageLinks = () => screen.queryByRole('navigation', { name: 'Finances' });
/** The ledger's live count, on the kit FilterBar; and the pager's Older. */
// The ledger has landed (its footer Pager is drawn); the bar's count line is returned (the order, and "N of M" only while narrowed).
const ledgerCount = () => waitFor(() => { expect(document.querySelector('nav[aria-label="Ledger pages"]')).not.toBeNull(); const el = document.querySelector('[data-filter-count]'); expect(el).not.toBeNull(); return el as HTMLElement; });
const olderButton = () => within(screen.getByRole('navigation', { name: 'Ledger pages' })).getByRole('button', { name: /Older/ });
// The module header's sections (the row's tabs; the phone's section button is not a section).
const tabs = () => { const nav = pageLinks(); return nav ? within(nav).queryAllByRole('button').filter((t) => !t.hasAttribute('data-module-section-button')).map((t) => t.textContent?.replace(/\s*\d+ waiting$/, '')) : []; };
const deskCount = () => within(screen.getAllByRole('button', { name: /^The desk/ })[0]).getByText(/^\d+/, { selector: '[data-section-count]' });

describe('The open statement reviews in Needs a person', () => {
    const REVIEW = { id: 'abcdef01-2345-4678-89ab-cdef01234567', gameHandle: 'LYRAR_BANK', difference: -55_000, filedAt: '2026-09-15T10:00:00Z' };
    const checksWith = (reviews: unknown) => async (q: string) => {
        if (q === 'finance_position') return positionBody;
        if (q === 'finance_checks') return { alts: ok([]), drift: ok({ verdict: 'unchecked', total: 0, checked: 0, lastCheckedAt: null, accounts: [] }), reviews };
        return null;
    };
    const tile = () => document.querySelector('[data-tile="reviews"]') as HTMLElement | null;

    it('a treasurer sees the count and the oldest, and the tile opens it', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        h.subset.mockImplementation(checksWith(ok({ count: 2, items: [REVIEW] })));
        await view();
        await waitFor(() => expect(tile()).not.toBeNull());
        expect(tile()).toHaveTextContent('Statements to review');
        expect(tile()).toHaveTextContent('Oldest · LYRAR_BANK · corrected −55,000');
        fireEvent.click(within(tile() as HTMLElement).getByRole('button'));
        expect(h.open).toHaveBeenCalledWith('treasury', null, null, undefined, REVIEW.id);
    });

    it('finance:approve or finance:view alone: no tile, the same reviews read', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        h.subset.mockImplementation(checksWith(ok({ count: 2, items: [REVIEW] })));
        await view();
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_checks'));
        await act(async () => { await Promise.resolve(); });
        expect(tile()).toBeNull();
    });

    it('none open: no tile; reviews that could not be read say so, never 0', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        h.subset.mockImplementation(checksWith(ok({ count: 0, items: [] })));
        await view();
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_checks'));
        expect(tile()).toBeNull();
        cleanup();
        h.subset.mockImplementation(checksWith({ state: 'unavailable' }));
        await view();
        expect(await screen.findAllByText("Couldn't read the statements to review.")).not.toHaveLength(0);
        expect(tile()).toBeNull();
    });

    it('the tile, pure: only for finance:manage, one review names itself', () => {
        const reviews = { count: 1, items: [REVIEW as never] };
        expect(needsAPersonTiles(null, null, null, { approve: false, manage: false }, 0, reviews).tiles).toEqual([]);
        const { tiles } = needsAPersonTiles(null, null, { ops: [], total: 0 }, { approve: false, manage: true }, 0, reviews);
        expect(tiles.map((t) => [t.key, t.title, t.detail, t.statementId])).toEqual([['reviews', 'Statement to review', 'LYRAR_BANK · corrected −55,000', REVIEW.id]]);
    });
});

describe('the shell: every control on its own permission, hidden never greyed', () => {
    it('finance:view alone: Treasury and Ledger, Export, nothing to record, no rail of owed work', async () => {
        await view();
        expect(tabs()).toEqual(['Treasury', 'Ledger']);
        expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument();
        expect(screen.queryByTestId('record-deposit-open')).toBeNull();
        expect(screen.queryByTestId('request-withdrawal-open')).toBeNull();
        // More holds only Export here, so it is drawn on a phone alone (Export is its own button from md).
        expect(screen.getByRole('button', { name: 'More' })).toHaveClass('md:hidden');
        await screen.findByTestId('available-figure');
        expect(document.querySelector('[data-needs-a-person]')).toBeNull();
        expect(document.querySelectorAll('button[disabled]')).toHaveLength(0);
    });
    it('finance:approve adds The desk with its count, and the desk tiles', async () => {
        h.perms = ['finance:view', 'finance:approve'];
        await view();
        expect(tabs()).toEqual(['Treasury', 'Ledger', 'The desk']);
        expect(deskCount()).toHaveTextContent('2');
        // Amber: the desk's work is the viewer's.
        expect(deskCount()).toHaveAttribute('data-urgent');
        await screen.findByTestId('available-figure');
        const rail = document.querySelectorAll('[data-needs-a-person]')[0] as HTMLElement;
        expect(within(rail).getAllByRole('button').map((b) => b.textContent)).toEqual([
            expect.stringContaining('Deposits to confirm'), expect.stringContaining('Withdrawals to pay'), expect.stringContaining('Payouts to send'),
        ]);
        // A restricted operation keeps its amount and count, never its name.
        expect(rail).toHaveTextContent('A restricted operation');
        expect(rail).not.toHaveTextContent('Operations to settle');
    });
    it('the desk tab\'s badge is the desk\'s own focal count (a ready operation counts for finance:manage)', async () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        await view();
        await screen.findByTestId('available-figure');
        expect(deskCount()).toHaveTextContent(/^3 waiting$/);
    });
    it('finance:manage adds Accounts & rules and the ready-to-settle tile, not the desk', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        await view();
        expect(tabs()).toEqual(['Treasury', 'Ledger', 'Accounts & rules']);
        await screen.findByTestId('available-figure');
        const rail = document.querySelectorAll('[data-needs-a-person]')[0] as HTMLElement;
        expect(rail).toHaveTextContent('Operation to settle');
        expect(rail).not.toHaveTextContent('Deposits to confirm');
        // No desk for this treasurer: the tile opens the operation's debrief, where Settle lives.
        fireEvent.click(within(rail).getByRole('button', { name: /Operation to settle/ }));
        expect(h.viewOp).toHaveBeenCalledWith(expect.objectContaining({ id: HALO }), 'debrief');
        expect(h.open).not.toHaveBeenCalledWith('desk', null);
    });
    it('deposit and withdraw each show only their own control', async () => {
        h.perms = ['finance:view', 'finance:deposit'];
        await view();
        expect(screen.getByTestId('record-deposit-open')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'More' })).toHaveClass('md:hidden');
        expect(screen.queryByTestId('request-withdrawal-open')).toBeNull();
        // On a phone Export is in More, so the actions share the title's line.
        fireEvent.click(screen.getByRole('button', { name: 'More' }));
        const exportItem = await screen.findByTestId('treasury-export-menu');
        expect(exportItem).toHaveClass('md:hidden');
        expect(screen.getByRole('button', { name: /^Export/ })).toHaveClass('max-md:hidden');
        fireEvent.click(exportItem);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:export_csv', expect.objectContaining({ limit: 5000 })));
        cleanup();
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        expect(screen.queryByTestId('record-deposit-open')).toBeNull();
        expect(screen.getByTestId('request-withdrawal-open')).toHaveTextContent('Request a withdrawal');
    });
    it('without finance:view the view says so in words, prints no permission and reads nothing', async () => {
        h.perms = ['finance:deposit'];
        render(<FinancesView />);
        expect(screen.getByText("You can't open the treasury.")).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('finance:');
        expect(pageLinks()).toBeNull();
        expect(h.subset).not.toHaveBeenCalled();
    });
    it('an address naming a page the viewer cannot open lands on the Treasury, correcting the address', async () => {
        h.nav = { page: 'desk', entry: null };
        await view();
        expect(h.replace).toHaveBeenCalledWith('treasury', null);
        expect(document.querySelector('[data-finance-page="treasury"]')).not.toBeNull();
        expect(document.querySelector('[data-finance-page="desk"]')).toBeNull();
    });
    it('a Client never reaches the module, whatever it holds', () => {
        const gate = { hasPermission: () => true, isClient: true, features: { finances: { enabled: true } } } as unknown as Parameters<typeof canOpenView>[1];
        expect(canOpenView('finances', gate)).toBe(false);
        expect(canOpenView('finances', { ...gate, isClient: false } as Parameters<typeof canOpenView>[1])).toBe(true);
    });
    it('first run: a member is told who sets it up; a treasurer gets the way to', async () => {
        h.finances = { ...h.finances, treasuryAccounts: [] };
        positionBody = position({ held: ok({ total: 0, accounts: [] }) });
        await view();
        expect(screen.getByText('A treasurer sets it up.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Open the treasury/ })).toBeNull();
        // A setup screen, not a module page: the module's header with no sections, one h1 (the header's).
        expect(pageLinks()).toBeNull();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Finances']);
        cleanup();
        h.perms = ['finance:view', 'finance:manage'];
        await view();
        expect(screen.getByRole('button', { name: /Open the treasury/ })).toBeInTheDocument();
    });
    it('a bundle that failed is never "not set up": no first run, the treasury says it could not load', async () => {
        // DataContext swallows the bundle's failure: the accounts stay empty while the treasury holds accounts.
        h.perms = ['finance:view', 'finance:manage'];
        h.finances = { ...h.finances, treasuryAccounts: [] };
        await view();
        expect(await screen.findByText("Couldn't read the treasury.")).toBeInTheDocument();
        expect(screen.queryByText('A treasurer sets it up.')).toBeNull();
        expect(screen.queryByRole('button', { name: /Open the treasury/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Export/ })).toBeNull();
        cleanup();
        // The position failed too: still unavailable, never first run.
        positionBody = new Error('down');
        await view();
        expect(await screen.findByText("Couldn't read the treasury.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Open the treasury/ })).toBeNull();
    });
    it('the bar\'s actions reach the touch target on a phone, level with More', async () => {
        h.perms = ['finance:view', 'finance:deposit', 'finance:withdraw_request'];
        await view();
        expect(screen.getByTestId('record-deposit-open').className).toContain('max-md:min-h-11');
        expect(screen.getByRole('button', { name: /^Export/ }).className).toContain('max-md:min-h-11');
    });
    it('Export says it stopped short only when it did', async () => {
        URL.createObjectURL = vi.fn(() => 'blob:x');
        URL.revokeObjectURL = vi.fn();
        h.rpc.mockImplementation(async () => ({ csv: 'a', filename: 'l.csv', truncated: false }));
        await view();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Export/ })); });
        expect(h.toast).toHaveBeenLastCalledWith('Exported', null, '', expect.objectContaining({ description: undefined }));
        h.rpc.mockImplementation(async () => ({ csv: 'a', filename: 'l.csv', truncated: true }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Export/ })); });
        expect(h.toast).toHaveBeenLastCalledWith('Exported', null, '', expect.objectContaining({ description: 'Stopped at 5,000 entries.' }));
    });
});

describe('the Treasury', () => {
    it('draws available = held − committed first, with both beside it', async () => {
        await view();
        expect(await screen.findByTestId('available-figure')).toHaveTextContent('7,659,500');
        const pos = document.querySelector('[data-position]') as HTMLElement;
        expect(pos).toHaveTextContent('Held');
        expect(pos).toHaveTextContent('9,240,000');
        fireEvent.click(within(pos).getByRole('button', { name: /Committed/ }));
        expect(h.open).toHaveBeenCalledWith('committed', null);
    });
    it('a failed read says so and draws no figure, never a zero', async () => {
        positionBody = new Error('down');
        await view();
        expect(await screen.findByText("Couldn't read the position.")).toBeInTheDocument();
        expect(screen.queryByTestId('available-figure')).toBeNull();
        expect(screen.getByText("Couldn't read the thirty-day net.")).toBeInTheDocument();
    });
    it('an unavailable block is unavailable, never a zero; HELD keeps the focal place; the rest still draws', async () => {
        positionBody = position({ available: { state: 'unavailable' }, depositsWaiting: { state: 'unavailable' } });
        h.perms = ['finance:view', 'finance:approve'];
        await view();
        expect(await screen.findByText("Couldn't read what is available.")).toBeInTheDocument();
        expect(screen.getByTestId('held-figure')).toHaveTextContent('9,240,000');
        expect(screen.queryByTestId('available-figure')).toBeNull();
        expect(screen.getAllByText("Couldn't read everything waiting on the desk.").length).toBeGreaterThan(0);
        expect(document.querySelector('[data-where-it-went]')).toHaveTextContent('Repairs');
    });
    it('nothing committed is plain text, never a way into an empty page', async () => {
        positionBody = position({ committed: ok({ total: 0, lines: [] }), available: ok(9_240_000) });
        await view();
        await screen.findByTestId('available-figure');
        const pos = document.querySelector('[data-position]') as HTMLElement;
        expect(within(pos).queryByRole('button', { name: /Committed/ })).toBeNull();
        expect(within(pos).getByTestId('committed-none')).toHaveTextContent('Committed');
    });
    it('the thirty-day comb: a read with no weeks draws no comb and says nothing failed; a failed comb says so', async () => {
        positionBody = position({ comb: ok({ weeks: [] }) });
        await view();
        await waitFor(() => expect(document.querySelector('[data-thirty-day-net]')).not.toBeNull());
        expect(screen.queryByText("Couldn't read the weekly comb.")).toBeNull();
        cleanup();
        positionBody = position({ comb: { state: 'unavailable' } });
        await view();
        expect(await screen.findByText("Couldn't read the weekly comb.")).toBeInTheDocument();
    });
    it('recent entries: a bundle with no overview says it could not load, never "nothing recorded"', async () => {
        h.finances = { ...h.finances, financesOverview: null };
        await view();
        expect(await screen.findByText("Couldn't read the recent entries.")).toBeInTheDocument();
        expect(screen.queryByText(/Nothing recorded yet/)).toBeNull();
    });
    it('a category part is a button: the keyboard opens the ledger filtered to it', async () => {
        await view();
        const part = await screen.findByRole('button', { name: /^Repairs 400,000 aUEC, open in the ledger$/ });
        part.focus();
        expect(document.activeElement).toBe(part);
        fireEvent.click(part);
        expect(h.open).toHaveBeenCalledWith('ledger', null);
    });
    it('the tiles: zero is left out, a failed count is said', () => {
        const p = position({ depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }), committed: ok({ total: 0, lines: [] }) }) as never;
        expect(needsAPersonTiles(p, { entries: [], total: 0 }, null, { approve: true, manage: false }, Date.now())).toEqual({ tiles: [], unavailable: false });
        expect(needsAPersonTiles(p, null, null, { approve: true, manage: false }, Date.now()).unavailable).toBe(true);
    });
});

describe('Committed (1i)', () => {
    it('is a record page: crumbs only, Finances › Committed, Finances going back to the Treasury; no section row', async () => {
        h.nav = { page: 'committed', entry: null };
        await view();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(crumbs).toHaveTextContent('FinancesCommitted');
        expect(within(crumbs).queryByRole('button', { name: 'Treasury' })).toBeNull();
        expect(crumbs.querySelectorAll('li:not([aria-hidden])')).toHaveLength(2);
        expect(pageLinks()).toBeNull();
        expect(document.querySelector('[data-module-header]')).toBeNull();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Committed$/);
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Finances' }));
        expect(h.open.mock.calls.at(-1)?.[0]).toBe('treasury');
    });
    it('the Treasury\'s actions sit in the module header, the section row under them', async () => {
        await view();
        await screen.findByTestId('available-figure');
        const header = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(header.querySelector('[data-module-actions]') as HTMLElement).getByRole('button', { name: /^Export/ })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Finances']);
    });
    it('lists what is promised in words, with the desk for an approver only', async () => {
        h.nav = { page: 'committed', entry: null };
        await view();
        const page = await waitFor(() => { const el = document.querySelector('[data-finance-page="committed"]') as HTMLElement; expect(el).toHaveTextContent('2 withdrawal requests'); return el; });
        expect(page).toHaveTextContent('A restricted operation · 11 payouts owed');
        expect(within(page).getByText('Requested')).toBeInTheDocument();
        expect(within(page).getByText('Owed')).toBeInTheDocument();
        expect(within(page).queryByRole('button', { name: /The desk/ })).toBeNull();
        cleanup();
        h.perms = ['finance:view', 'finance:approve'];
        await view();
        // The page's own two ways to the desk (the bar's link is the module's, not the page's).
        await waitFor(() => expect(within(document.querySelector('[data-finance-page="committed"]') as HTMLElement).getAllByRole('button', { name: /The desk/ }).length).toBe(2));
    });
    it('nothing promised says what is available instead of drawing an empty table', async () => {
        positionBody = position({ committed: ok({ total: 0, lines: [] }), available: ok(9_240_000) });
        h.nav = { page: 'committed', entry: null };
        await view();
        expect(await screen.findByText('Nothing is promised out.')).toBeInTheDocument();
        expect(screen.queryByText(/is available\.$/)).toBeNull();
    });
    it('THE SUM leads the page with AVAILABLE as its figure; no explainer card, no reserve sentence', async () => {
        h.nav = { page: 'committed', entry: null };
        positionBody = position({ held: ok({ total: 9_240_000, accounts: [{ id: 2, name: 'Insurance reserve', type: 'reserve', gameHandle: null, balance: 3_000_000, isActive: true }] }) });
        await view();
        expect(await screen.findByTestId('committed-available')).toHaveTextContent('7,659,500');
        const page = document.querySelector('[data-finance-page="committed"]') as HTMLElement;
        const sections = page.querySelectorAll('section');
        expect(sections[0]).toHaveAttribute('aria-label', 'The sum');
        expect(page).not.toHaveTextContent('Somebody is expecting this money');
        expect(page).not.toHaveTextContent('counts as available');
    });
});

describe('the Ledger (1e)', () => {
    beforeEach(() => { h.nav = { page: 'ledger', entry: null }; });
    it('counts exactly from the server and says the order, each once: the count on the footer, the order on the bar', async () => {
        await view();
        expect((await ledgerCount()).textContent).toBe('newest first');
        // One page of the reader's size (25 by default) is asked for, never the whole ledger.
        expect(h.subset).toHaveBeenCalledWith('finance_ledger&limit=25');
        const pager = screen.getByRole('navigation', { name: 'Ledger pages' });
        expect(pager.querySelector('p')?.textContent).toBe('Page 1 · 1,482 entries');
        expect(within(pager).getByRole('button', { name: /Older/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull();
    });
    it('a failed read says so; an exact zero says nothing matches', async () => {
        ledgerPage = new Error('down');
        await view();
        expect(await screen.findByText("Couldn't read the ledger.")).toBeInTheDocument();
        cleanup();
        ledgerPage = { entries: [], total: 0, next: null, partners: [], order: 'created' };
        h.perms = ['finance:view', 'finance:deposit'];
        await view();
        // An empty org: the next step and who takes it, the alt named; no filter bar over nothing.
        const empty = await screen.findByTestId('ledger-empty');
        // A depositor who cannot confirm is not told it comes to them to confirm.
        expect(empty).toHaveTextContent('Nothing recorded yet. Deposits go to LYRAR_BANK.');
        expect(empty).not.toHaveTextContent('for you to confirm');
        expect(within(empty).getByRole('button', { name: /Record a deposit/ })).toBeInTheDocument();
        expect(document.querySelector('[data-filter-count]')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Type / })).toBeNull();
    });
    it('Older on a stale cursor (409) re-reads the first page instead of resending the same cursor', async () => {
        await view();
        await ledgerCount();
        const firstReads = () => h.subset.mock.calls.filter(([q]) => q === 'finance_ledger&limit=25').length;
        const before = firstReads();
        h.subset.mockImplementation(async (q: string) => {
            if (q.includes('&before=')) throw Object.assign(new Error('stale'), { status: 409 });
            if (q === 'finance_position') return positionBody;
            if (q.startsWith('finance_ledger')) return ledgerPage;
            return null;
        });
        await act(async () => { fireEvent.click(olderButton()); });
        await waitFor(() => expect(firstReads()).toBe(before + 1));
        expect(screen.queryByText("Couldn't read older entries.")).toBeNull();
        // Any other failure says so, with Try again.
        h.subset.mockImplementation(async (q: string) => {
            if (q.includes('&before=')) throw Object.assign(new Error('down'), { status: 500 });
            if (q === 'finance_position') return positionBody;
            if (q.startsWith('finance_ledger')) return ledgerPage;
            return null;
        });
        await act(async () => { fireEvent.click(olderButton()); });
        expect(await screen.findByText("Couldn't read older entries.")).toBeInTheDocument();
    });
    it('an entry named by the address is read once, however often the shell renders', async () => {
        const id = 'aaaaaaaa-aaaa-4aaa-8aaa-00000000abcd';
        h.nav = { page: 'ledger', entry: id };
        let release: (v: unknown) => void = () => undefined;
        h.subset.mockImplementation(async (q: string) => {
            if (q === 'finance_position') return positionBody;
            if (q.startsWith('finance_ledger_detail')) return new Promise((r) => { release = r; });
            if (q.startsWith('finance_ledger')) return ledgerPage;
            return null;
        });
        const { rerender } = render(<FinancesView />);
        await waitFor(() => expect(h.subset.mock.calls.filter(([q]) => q.startsWith('finance_ledger_detail'))).toHaveLength(1));
        rerender(<FinancesView />);
        rerender(<FinancesView />);
        await act(async () => { release(entry({ id, notes: 'Linked one' })); });
        expect(h.subset.mock.calls.filter(([q]) => q.startsWith('finance_ledger_detail'))).toHaveLength(1);
        expect(await screen.findByText('Opened from a link')).toBeInTheDocument();
    });
    it('a filter is sent to the server, never applied to loaded rows', async () => {
        await view();
        await ledgerCount();
        fireEvent.click(screen.getByRole('button', { name: 'Type Any' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Withdrawal' }));
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_ledger&type=withdrawal&limit=25'));
    });
    it('a reversal is one paired line; Reverse is for finance:manage only, inside the row', async () => {
        const original = entry({ status: 'reversed', notes: 'Salvage deposit', amount: 840_000 });
        const correction = entry({ entryType: 'adjustment', amount: -840_000, relatedEntryId: original.id, notes: '[reversal] counted twice', category: 'correction' });
        const plain = entry({ notes: 'Dues', amount: 2000 });
        ledgerPage = { entries: [correction, original, plain], total: 3, next: null, partners: [], order: 'created' };
        await view();
        await screen.findByText('Salvage deposit, reversed');
        expect(document.querySelectorAll('[data-ledger-item="reversal"]')).toHaveLength(1);
        expect(screen.getByText('Counted twice')).toBeInTheDocument();
        // The pair is a band under the row (from WHAT to the chevron), never squeezed inside the title cell.
        const pair = document.querySelector('[data-ledger-pair]') as HTMLElement;
        expect(pair.closest('[data-row-toggle]')).toBeNull();
        expect(pair.parentElement?.parentElement).toBe(document.querySelector('[data-ledger-item="reversal"]'));
        expect(pair.querySelector('.truncate')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^Dues/ }));
        expect(h.open).toHaveBeenCalledWith('ledger', plain.id);
        cleanup();
        h.nav = { page: 'ledger', entry: plain.id };
        await view();
        await screen.findAllByText('Dues');
        expect(screen.queryByRole('button', { name: /^Reverse/ })).toBeNull();
        cleanup();
        h.perms = ['finance:view', 'finance:manage'];
        await view();
        expect(await screen.findByRole('button', { name: 'Reverse: Dues' })).toBeInTheDocument();
    });
    it('a withheld row reads as a restricted operation and offers no Reverse', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        const w = entry({ entryType: 'payout', amount: -100, category: 'payout', source: 'operation', operationWithheld: true });
        ledgerPage = { entries: [w], total: 1, next: null, partners: [], order: 'created' };
        h.nav = { page: 'ledger', entry: w.id };
        await view();
        expect(await screen.findByTestId('ledger-title')).toHaveTextContent('A restricted operation');
        expect(screen.queryByRole('button', { name: /^Reverse/ })).toBeNull();
    });
    it('opened, a row reads as two lines of facts, not a grid of labels', async () => {
        const e = entry({ notes: 'Dues', memo: 'LYRA-3KD7P', createdBy: { id: 3, name: 'Ander Kraus', avatarUrl: '', rsiHandle: '' }, approvedAt: '2026-09-14T13:00:00.000Z', approvedBy: { id: 5, name: 'Cdr Vale', avatarUrl: '', rsiHandle: '' } } as Partial<LedgerEntry>);
        ledgerPage = { entries: [e], total: 1, next: null, partners: [], order: 'created' };
        h.nav = { page: 'ledger', entry: e.id };
        await view();
        const whoWhen = await screen.findByTestId('ledger-who-when');
        expect(whoWhen).toHaveTextContent('Recorded');
        expect(whoWhen).toHaveTextContent('Ander Kraus');
        expect(whoWhen).toHaveTextContent('Confirmed');
        expect(whoWhen).toHaveTextContent('Cdr Vale');
        expect(document.querySelector(`#ledger-row-${e.id} dl`)).toBeNull();
        // The reference: on the row, and selectable in the facts.
        expect(screen.getAllByText('LYRA-3KD7P').some((el) => el.className.includes('select-all'))).toBe(true);
    });
    // Ported from the v15 ledger tab's pins.
    it('no Reverse on a transfer leg, nor on the correction of an op payout; a plain entry keeps it', async () => {
        h.perms = ['finance:view', 'finance:manage'];
        const leg = entry({ entryType: 'transfer', amount: -1500, notes: 'Top up cover', transferGroupId: 'g-9' });
        const correction = entry({ entryType: 'adjustment', amount: 271_818, category: 'correction', relatedEntryId: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000fffff', source: 'operation', sourceId: HALO, operationUuid: HALO, notes: '[reversal] wrong payee' });
        const dep = entry({ notes: 'Dues', amount: 2000 });
        ledgerPage = { entries: [leg, correction, dep], total: 3, next: null, partners: [], order: 'created' };
        for (const [e, reversible] of [[leg, false], [correction, false], [dep, true]] as const) {
            h.nav = { page: 'ledger', entry: e.id };
            await view();
            await waitFor(() => expect(document.querySelector(`#ledger-row-${e.id}`) ?? document.querySelector('[id^="ledger-row-"]')).not.toBeNull());
            if (reversible) expect(screen.getByRole('button', { name: 'Reverse: Dues' })).toBeInTheDocument();
            else expect(screen.queryByRole('button', { name: /^Reverse/ })).toBeNull();
            cleanup();
        }
    });
    it('names an op only from the viewer\'s own list; withheld, purged and unlisted read apart; a hidden settler is never printed', async () => {
        const settler = { id: 50, name: 'Quartermaster Rhee', avatarUrl: '', rsiHandle: '' };
        const withheld = entry({ entryType: 'payout', amount: -271_818, category: 'payout', source: 'operation', operationWithheld: true, createdBy: settler } as Partial<LedgerEntry>);
        const purged = entry({ entryType: 'payout', amount: -100, category: 'payout', source: 'operation', operationUuid: null, counterpartyUserId: 4, counterparty: { id: 4, name: 'Mireille Okonkwo', avatarUrl: '', rsiHandle: '' }, createdBy: settler } as Partial<LedgerEntry>);
        const unlisted = entry({ entryType: 'payout', amount: -200, category: 'payout', source: 'operation', sourceId: '22222222-2222-4222-8222-222222222222', operationUuid: '22222222-2222-4222-8222-222222222222', createdBy: settler } as Partial<LedgerEntry>);
        const named = entry({ entryType: 'payout', amount: -300, category: 'payout', source: 'operation', sourceId: HALO, operationUuid: HALO, createdBy: settler } as Partial<LedgerEntry>);
        const rows = [withheld, purged, unlisted, named];
        // The Treasury's recent entries.
        h.nav = { page: 'treasury', entry: null };
        h.finances = { ...h.finances, treasuryLedger: rows };
        await view();
        const recent = await waitFor(() => { const el = document.querySelector('[data-recent-entries]') as HTMLElement; expect(el).toHaveTextContent('A restricted operation'); return el; });
        expect(recent).toHaveTextContent('An operation that has since been deleted');
        expect(recent).toHaveTextContent('An earlier operation');
        expect(recent).toHaveTextContent('Halo Sweep');
        expect(document.body).not.toHaveTextContent('Rhee');
        cleanup();
        // The Ledger.
        h.nav = { page: 'ledger', entry: null };
        ledgerPage = { entries: rows, total: 4, next: null, partners: [], order: 'created' };
        await view();
        await waitFor(() => expect(screen.getAllByTestId('ledger-title').map((t) => t.textContent)).toEqual([
            'A restricted operation', 'An operation that has since been deleted', 'An earlier operation', 'Halo Sweep',
        ]));
        expect(document.body).not.toHaveTextContent('Rhee');
    });
    it('Export this view carries the view\'s filters', async () => {
        h.rpc.mockImplementation(async () => ({ csv: 'a', filename: 'l.csv' }));
        URL.createObjectURL = vi.fn(() => 'blob:x');
        URL.revokeObjectURL = vi.fn();
        await view();
        await ledgerCount();
        fireEvent.click(screen.getByRole('button', { name: 'Category Any' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Unsorted' }));
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_ledger&category=unsorted&limit=25'));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Export this view/ })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:export_csv', expect.objectContaining({ category: 'unsorted', limit: 5000 }));
    });
});

describe('the claim (1c)', () => {
    const openDeposit = async () => {
        h.perms = ['finance:view', 'finance:deposit'];
        await view();
        fireEvent.click(screen.getByTestId('record-deposit-open'));
        return screen.findByTestId('deposit-amount');
    };
    it('shows the reference the server will mint before the member pays, and sends it as generated', async () => {
        const amount = await openDeposit();
        fireEvent.change(amount, { target: { value: '840000' } });
        const ref = depositReference('lyrar', 3, 1, 840_000, 2);
        expect(await screen.findByTestId('deposit-reference')).toHaveTextContent(ref);
        expect(within(document.querySelector('dialog[open]') as HTMLElement).getByText('LYRAR_BANK')).toBeInTheDocument();
        expect(screen.getByText('5 people can confirm this.')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Op earnings'));
        expect(screen.getByTestId('op-earnings-note')).toBeInTheDocument();
        await act(async () => { fireEvent.submit(document.querySelector('dialog form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenCalledWith('finance:submit_deposit', expect.objectContaining({ accountId: 1, amount: 840_000, reference: 'generated', referenceSeq: 2, category: 'op_earnings' }));
    });
    it('a pending duplicate is refused in the dialog, in the server\'s words', async () => {
        h.rpc.mockImplementation(async () => { const e = new Error("There's already a pending deposit of 840,000 aUEC with reference X. Wait for it to be reviewed, or use your own reference.") as Error & { code?: string }; e.code = 'DEPOSIT_PENDING'; throw e; });
        const amount = await openDeposit();
        fireEvent.change(amount, { target: { value: '840000' } });
        await act(async () => { fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement); });
        const refusal = await screen.findByTestId('deposit-refusal');
        expect(refusal).toHaveTextContent('Already submitted');
        expect(refusal).toHaveTextContent("There's already a pending deposit");
        expect(document.querySelector('dialog[open]')).not.toBeNull();
        // It takes the banner's place, sits with the reference, and offers the way out.
        expect(screen.queryByText(/already made/)).toBeNull();
        expect(refusal.closest('section')).toHaveTextContent('Send it to this account');
        fireEvent.click(within(refusal).getByTestId('deposit-use-own'));
        expect(screen.getByTestId('deposit-own-reference')).toBeInTheDocument();
        expect(screen.queryByTestId('deposit-refusal')).toBeNull();
    });
    it('with no slug to mint from, the member types their own reference, never a guessed one', async () => {
        myBody = my({ referenceSlug: null });
        const amount = await openDeposit();
        fireEvent.change(amount, { target: { value: '840000' } });
        expect(await screen.findByTestId('deposit-own-reference')).toBeInTheDocument();
        expect(screen.queryByTestId('deposit-reference')).toBeNull();
        fireEvent.change(screen.getByTestId('deposit-own-reference'), { target: { value: 'KRAUS-SEPT' } });
        await act(async () => { fireEvent.submit(document.querySelector('dialog form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenCalledWith('finance:submit_deposit', expect.objectContaining({ reference: 'own', memo: 'KRAUS-SEPT' }));
    });
    // On whose behalf is Me by default; Someone else is the searchable member pick (a name or a handle) over the
    // directory less the viewer, a Client by role id and a member who left; the id picked is the one sent.
    it('on whose behalf: Me by default, then a member found by handle, never a Client, a departed member or the viewer', async () => {
        h.usersMeta = { saturated: false };
        const amount = await openDeposit();
        const behalf = screen.getByTestId('deposit-behalf');
        expect(within(behalf).getByRole('radio', { name: 'Me · Ander Kraus' })).toBeChecked();
        expect(within(behalf).queryByTestId('deposit-member')).toBeNull();
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        const pick = within(behalf).getByTestId('deposit-member');
        expect(within(pick).getAllByRole('radio')).toHaveLength(1);
        expect(pick).toHaveTextContent('Teodor Vance');
        expect(pick).not.toHaveTextContent('A Client');
        expect(pick).not.toHaveTextContent('Mara Left');
        expect(pick).not.toHaveTextContent('This list may not include every member.');
        fireEvent.change(within(pick).getByRole('searchbox'), { target: { value: 'ghostl' } });
        fireEvent.click(within(pick).getByRole('radio'));
        fireEvent.change(amount, { target: { value: '840000' } });
        await act(async () => { fireEvent.submit(document.querySelector('dialog form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenCalledWith('finance:submit_deposit', expect.objectContaining({ amount: 840_000, counterpartyUserId: 4 }));
        h.usersMeta = undefined;
    });
    it('a withdrawal on behalf sends the member picked; back to Me sends nobody; a roster that may be cut says so', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        fireEvent.change(await screen.findByTestId('withdrawal-amount'), { target: { value: '95000' } });
        fireEvent.change(screen.getByRole('textbox', { name: /What it is for/ }), { target: { value: 'Medical kit restock' } });
        const behalf = screen.getByTestId('withdrawal-behalf');
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        const pick = within(behalf).getByTestId('withdrawal-member');
        expect(pick).toHaveTextContent('This list may not include every member.');
        fireEvent.change(within(pick).getByRole('searchbox'), { target: { value: 'vance' } });
        fireEvent.click(within(pick).getByRole('radio'));
        await act(async () => { fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenCalledWith('finance:submit_withdrawal', expect.objectContaining({ amount: 95_000, counterpartyUserId: 4 }));
    });
    it('on whose behalf back to Me drops the member picked', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        fireEvent.change(await screen.findByTestId('withdrawal-amount'), { target: { value: '95000' } });
        fireEvent.change(screen.getByRole('textbox', { name: /What it is for/ }), { target: { value: 'Medical kit restock' } });
        const behalf = screen.getByTestId('withdrawal-behalf');
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        fireEvent.click(within(within(behalf).getByTestId('withdrawal-member')).getByRole('radio'));
        fireEvent.click(within(behalf).getByRole('radio', { name: /^Me/ }));
        await act(async () => { fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement); });
        const call = h.rpc.mock.calls.find(([a]) => a === 'finance:submit_withdrawal');
        expect(call?.[1]).toMatchObject({ amount: 95_000 });
        expect((call?.[1] as { counterpartyUserId?: unknown }).counterpartyUserId).toBeUndefined();
    });
    // Someone else with nobody picked is never sent as the member's own: the dialog says so under the pick and sends nothing.
    it('a withdrawal for Someone else with nobody picked is refused under the pick, then sent once a member is picked', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        fireEvent.change(await screen.findByTestId('withdrawal-amount'), { target: { value: '95000' } });
        fireEvent.change(screen.getByRole('textbox', { name: /What it is for/ }), { target: { value: 'Medical kit restock' } });
        const behalf = screen.getByTestId('withdrawal-behalf');
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        expect(within(behalf).queryByTestId('withdrawal-behalf-problem')).toBeNull();
        await act(async () => { fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement); });
        expect(h.rpc.mock.calls.find(([a]) => a === 'finance:submit_withdrawal')).toBeUndefined();
        expect(h.toast).not.toHaveBeenCalled();
        expect(within(behalf).getByTestId('withdrawal-behalf-problem')).toHaveTextContent('Pick who it is for.');
        fireEvent.click(within(within(behalf).getByTestId('withdrawal-member')).getByRole('radio'));
        expect(within(behalf).queryByTestId('withdrawal-behalf-problem')).toBeNull();
        await act(async () => { fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenCalledWith('finance:submit_withdrawal', expect.objectContaining({ amount: 95_000, counterpartyUserId: 4 }));
    });
    it('a deposit for Someone else with nobody picked is refused under the pick; back to Me sends their own', async () => {
        h.perms = ['finance:view', 'finance:deposit'];
        await view();
        fireEvent.click(screen.getByTestId('record-deposit-open'));
        fireEvent.change(await screen.findByTestId('deposit-amount'), { target: { value: '840000' } });
        const behalf = screen.getByTestId('deposit-behalf');
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        await act(async () => { fireEvent.submit(document.querySelector('dialog form') as HTMLFormElement); });
        expect(h.rpc.mock.calls.find(([a]) => a === 'finance:submit_deposit')).toBeUndefined();
        expect(within(behalf).getByTestId('deposit-behalf-problem')).toHaveTextContent('Pick who it is for.');
        fireEvent.click(within(behalf).getByRole('radio', { name: /^Me/ }));
        expect(within(behalf).queryByTestId('deposit-behalf-problem')).toBeNull();
        await act(async () => { fireEvent.submit(document.querySelector('dialog form') as HTMLFormElement); });
        const call = h.rpc.mock.calls.find(([a]) => a === 'finance:submit_deposit');
        expect(call?.[1]).toMatchObject({ amount: 840_000 });
        expect((call?.[1] as { counterpartyUserId?: unknown }).counterpartyUserId).toBeUndefined();
    });
    it('a withdrawal with only Someone else chosen asks before the X discards it', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        h.confirm.mockReset();
        h.confirm.mockImplementation(async () => false);
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        const behalf = await screen.findByTestId('withdrawal-behalf');
        fireEvent.click(within(behalf).getByRole('radio', { name: 'Someone else' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('withdrawal-behalf')).toBeInTheDocument();
        h.confirm.mockImplementation(async () => true);
    });
    it('a withdrawal shows what it leaves available to a treasury reader', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        fireEvent.change(await screen.findByTestId('withdrawal-amount'), { target: { value: '95000' } });
        expect(screen.getByTestId('withdrawal-leaves')).toHaveTextContent(/^Leaves 7,564,500 aUEC.* available.$/);
    });
    it('a withdrawal shows each account\'s balance and warns past the chosen one (v15 parity)', async () => {
        h.perms = ['finance:view', 'finance:withdraw_request'];
        await view();
        await screen.findByTestId('available-figure');
        fireEvent.click(screen.getByTestId('request-withdrawal-open'));
        const amount = await screen.findByTestId('withdrawal-amount');
        expect(screen.getByRole('option', { name: 'General · 5,000,000 aUEC' })).toBeInTheDocument();
        fireEvent.change(amount, { target: { value: '4000000' } });
        expect(screen.queryByTestId('withdrawal-over-account')).toBeNull();
        fireEvent.change(amount, { target: { value: '6000000' } });
        expect(screen.getByTestId('withdrawal-over-account')).toHaveTextContent(/^General holds 5,000,000 aUEC/);
        // Still under AVAILABLE org-wide: the org line stays, the account line warns.
        expect(screen.getByTestId('withdrawal-leaves')).toHaveTextContent(/^Leaves 1,659,500 aUEC/);
    });
});

describe('the address', () => {
    it('names a Finances page and a ledger entry, and nothing else', () => {
        const id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
        expect(parseAddress(`?view=finances&page=ledger&entry=${id}`)).toMatchObject({ view: 'finances', financePage: 'ledger', entry: id });
        expect(parseAddress('?view=finances&page=desk&entry=x')).toMatchObject({ financePage: 'desk' });
        expect(parseAddress('?view=finances&page=desk&entry=x').entry).toBeUndefined();
        expect(parseAddress('?view=finances&page=bogus').financePage).toBeUndefined();
        expect(formatAddress('/', { view: 'finances', financePage: 'treasury' })).toBe('/?view=finances');
        expect(formatAddress('/', { view: 'finances', financePage: 'ledger', entry: id })).toBe(`/?view=finances&page=ledger&entry=${id}`);
        expect(formatAddress('/', { view: 'finances', financePage: 'committed', entry: id })).toBe('/?view=finances&page=committed');
    });
});

describe('Finances on the module header, the ledger on the one filter bar and page footer', () => {
    const pager = () => screen.getByRole('navigation', { name: 'Ledger pages' });
    const ledgerReads = () => h.subset.mock.calls.map(([q]) => String(q)).filter((q) => q.startsWith('finance_ledger') && !q.startsWith('finance_ledger_detail'));
    const sectionIcon = (b: HTMLElement) => (b.querySelector('i')?.className ?? '').split(' ').find((x) => x.startsWith('fa-') && x !== 'fa-solid');

    it('every module page opens with ModuleHeader: Finances as the h1, its sections from FINANCES_NAV with their icons, the desk counted amber', async () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        await view();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Finances']);
        expect(tabs()).toEqual(['Treasury', 'Ledger', 'The desk', 'Accounts & rules']);
        const nav = pageLinks() as HTMLElement;
        const sections = within(nav).getAllByRole('button').filter((b) => !b.hasAttribute('data-module-section-button'));
        expect(sections.map(sectionIcon)).toEqual(['fa-coins', 'fa-book', 'fa-inbox', 'fa-sliders']);
        expect(sections[0]).toHaveAttribute('aria-current', 'page');
        // The phone's one section button names the module and how many sections it holds, then where you are.
        expect(nav.querySelector('[data-module-section-button]')).toHaveTextContent(/Finances · \d+ sections/);
        await screen.findByTestId('available-figure');
        expect(deskCount()).toHaveAttribute('data-urgent');
        fireEvent.click(sections[1]);
        expect(h.open.mock.calls.at(-1)?.[0]).toBe('ledger');
    });

    it('a member with only their own money: My money alone, so no section row; never a greyed section', async () => {
        h.perms = ['finance:deposit'];
        h.nav = { page: 'money', entry: null };
        await view();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Finances']);
        expect(pageLinks()).toBeNull();
        expect(document.querySelectorAll('[aria-disabled="true"], button[disabled]')).toHaveLength(0);
    });

    it('the source keeps it so: no PageBar links anywhere in Finances, the header from lib/moduleNav', async () => {
        const { readFileSync, readdirSync } = await import('node:fs');
        const { join } = await import('node:path');
        const root = join(__dirname, '..', 'components/views/finances');
        const files: string[] = [];
        const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else if (/\.tsx?$/.test(e.name)) files.push(join(d, e.name)); } };
        walk(root);
        for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/PageBarLink|\blinks=\{|linksLabel=/);
        expect(readFileSync(join(root, 'FinancesView.tsx'), 'utf8')).toMatch(/<ModuleHeader\b/);
        expect(readFileSync(join(root, 'shell/financePages.ts'), 'utf8')).toMatch(/FINANCES_NAV/);
        expect(readFileSync(join(root, 'ledger/LedgerFilters.tsx'), 'utf8')).toMatch(/<FilterBar\b/);
        expect(readFileSync(join(root, 'ledger/LedgerPage.tsx'), 'utf8')).toMatch(/useCursorPages/);
        expect(readFileSync(join(root, 'ledger/LedgerPage.tsx'), 'utf8')).not.toMatch(/Load older/);
    }, timeBudget(60_000));

    it('the six ledger filters are the kit FilterBar round menus; a set one has its own clear, and Clear all comes with it', async () => {
        h.nav = { page: 'ledger', entry: null };
        await view();
        await ledgerCount();
        const bar = screen.getByRole('search', { name: 'Filter the ledger' });
        for (const name of ['Account Any', 'Type Any', 'Status Any', 'Month Any', 'Category Any', 'Who Anyone']) {
            expect(within(bar).getByRole('button', { name })).toHaveAttribute('aria-haspopup', 'menu');
        }
        expect(within(bar).queryByRole('button', { name: 'Clear all' })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Type Any' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Withdrawal' }));
        expect(within(bar).getByRole('button', { name: 'Clear Type' })).toBeInTheDocument();
        expect(within(bar).getAllByRole('button', { name: 'Clear all' }).length).toBeGreaterThan(0);
        fireEvent.click(within(bar).getByRole('button', { name: 'Clear Type' }));
        await waitFor(() => expect(ledgerReads().at(-1)).toBe('finance_ledger&limit=25'));
        // Under md the same facets open from one Filters button and the kit sheet.
        expect(within(bar).getByRole('button', { name: /Filters/ })).toHaveAttribute('aria-haspopup', 'dialog');
    });

    it('pages with Older and Newer: Older reads the page after the keyset cursor at the reader size; Newer shows the held page, no read', async () => {
        h.nav = { page: 'ledger', entry: null };
        await view();
        await ledgerCount();
        await act(async () => { fireEvent.click(olderButton()); });
        await waitFor(() => expect(pager()).toHaveTextContent(/^Page 2 ·/));
        expect(ledgerReads().at(-1)).toMatch(/^finance_ledger&before=.+&before_id=aaaaaaaa-aaaa-4aaa-8aaa-000000000999&limit=25$/);
        const n = ledgerReads().length;
        fireEvent.click(within(pager()).getByRole('button', { name: /Newer/ }));
        expect(pager()).toHaveTextContent(/^Page 1 ·/);
        expect(ledgerReads()).toHaveLength(n);
        // The reader's size is the server's page: 50 asks for 50 and starts again at page 1.
        fireEvent.click(within(pager()).getByRole('button', { name: /25 per page/ }));
        fireEvent.click(screen.getByRole('menuitemradio', { name: /50 per page/ }));
        await waitFor(() => expect(ledgerReads().at(-1)).toBe('finance_ledger&limit=50'));
        try { window.localStorage.clear(); } catch { /* storage may be off */ }
    });

    it('realtime stays on page 1: page 1 re-reads in place; a later page holds still and offers New entries, which goes back to page 1', async () => {
        h.nav = { page: 'ledger', entry: null };
        const { rerender } = render(<FinancesView />);
        await ledgerCount();
        const firsts = () => ledgerReads().filter((q) => q === 'finance_ledger&limit=25').length;
        const before = firsts();
        h.finances = { ...h.finances, treasuryLedger: [entry({ notes: 'New one' })] };
        rerender(<FinancesView />);
        await waitFor(() => expect(firsts()).toBe(before + 1));
        expect(screen.queryByRole('status', { name: 'Loading the ledger' })).toBeNull();
        expect(screen.queryByTestId('ledger-new')).toBeNull();
        await act(async () => { fireEvent.click(olderButton()); });
        await waitFor(() => expect(pager()).toHaveTextContent(/^Page 2 ·/));
        const onTwo = firsts();
        h.finances = { ...h.finances, treasuryLedger: [entry({ notes: 'Another' })] };
        rerender(<FinancesView />);
        expect(await screen.findByTestId('ledger-new')).toHaveTextContent('New entries arrived.');
        expect(pager()).toHaveTextContent(/^Page 2 ·/);
        expect(firsts()).toBe(onTwo);
        fireEvent.click(within(screen.getByTestId('ledger-new')).getByRole('button', { name: 'Show them' }));
        await waitFor(() => expect(pager()).toHaveTextContent(/^Page 1 ·/));
        expect(screen.queryByTestId('ledger-new')).toBeNull();
    });

    it('a realtime tick while an Older is out never drops the press: the reader lands on page 2, under New entries', async () => {
        h.nav = { page: 'ledger', entry: null };
        const { rerender } = render(<FinancesView />);
        await ledgerCount();
        const firsts = () => ledgerReads().filter((q) => q === 'finance_ledger&limit=25').length;
        let release: () => void = () => undefined;
        const base = h.subset.getMockImplementation();
        h.subset.mockImplementation(async (q: string) => {
            if (q.includes('&before=')) { await new Promise<void>((r) => { release = r; }); return { ...(ledgerPage as object), next: null }; }
            return base ? base(q) : null;
        });
        await act(async () => { fireEvent.click(olderButton()); });
        const before = firsts();
        h.finances = { ...h.finances, treasuryLedger: [entry({ notes: 'Mid-flight' })] };
        rerender(<FinancesView />);
        await act(async () => { release(); });
        await waitFor(() => expect(pager()).toHaveTextContent(/^Page 2 ·/));
        expect(await screen.findByTestId('ledger-new')).toHaveTextContent('New entries arrived.');
        expect(firsts()).toBe(before);
    });

    it('a 409 on page 1 itself is said, never a loop of reloads (only an Older can carry a stale cursor)', async () => {
        h.nav = { page: 'ledger', entry: null };
        ledgerPage = Object.assign(new Error('conflict'), { status: 409 });
        render(<FinancesView />);
        expect(await screen.findByText("Couldn't read the ledger.")).toBeInTheDocument();
        const n = ledgerReads().length;
        await new Promise((r) => setTimeout(r, 30));
        expect(ledgerReads()).toHaveLength(n);
    });
});

// The Ledger at Finances 1e's density. The register's lines are tighter and its columns as drawn; what the reader
// filters, searches, counts and pages by is exactly as it was.
describe('polish 5b: the Ledger at 1e density', () => {
    beforeEach(() => { h.nav = { page: 'ledger', entry: null }; });

    it('WHEN is the reader\'s own date over their own time, and a reference that only repeats the title is said once', async () => {
        const memoOnly = entry({ memo: 'JR-8F2K-OP14' });
        const noted = entry({ notes: 'Dues', memo: 'LYRA-3KD7P' });
        ledgerPage = { entries: [memoOnly, noted], total: 2, next: null, partners: [], order: 'created' };
        await view();
        await ledgerCount();
        const lines = Array.from(document.querySelectorAll('[data-ledger-item]')) as HTMLElement[];
        expect(lines).toHaveLength(2);
        // The date and the time from the reader's own formatters, one over the other (never one long string over the glyph).
        const when = within(lines[0]).getByTestId('ledger-when');
        expect(Array.from(when.children).map((c) => c.textContent)).toEqual([`d(${memoOnly.createdAt})`, `t(${memoOnly.createdAt})`]);
        // The memo that IS the title is not said again beside it; a memo under a note still is.
        expect(within(lines[0]).getByTestId('ledger-title')).toHaveTextContent('JR-8F2K-OP14');
        expect(within(lines[0]).queryByTestId('ledger-meta')).toBeNull();
        expect(within(lines[1]).getByTestId('ledger-title')).toHaveTextContent('Dues');
        expect(within(lines[1]).getByTestId('ledger-meta')).toHaveTextContent('LYRA-3KD7P');
    });

    it('the reference sits beside its title only while the pair fits, and wraps under it at every width otherwise', async () => {
        ledgerPage = { entries: [entry({ notes: 'Salvage run, Tuesday', memo: 'JR-8F2K-OP14' })], total: 1, next: null, partners: [], order: 'created' };
        await view();
        await ledgerCount();
        const title = screen.getByTestId('ledger-title');
        const meta = screen.getByTestId('ledger-meta');
        const pair = title.parentElement as HTMLElement;
        expect(meta.parentElement).toBe(pair);
        // jsdom draws no layout, so the rule is read off the rendered classes. A one-line pair at any register width
        // (a nowrap variant) with a title that will not shrink starves the reference to 0px from 48rem: review.
        const tokens = (el: HTMLElement) => Array.from(el.classList);
        expect(tokens(pair)).toContain('flex-wrap');
        expect(tokens(pair).filter((c) => c.endsWith('flex-nowrap'))).toEqual([]);
        for (const part of [title, meta]) {
            expect(tokens(part).filter((c) => /(^|:)(flex-none|shrink-0)$/.test(c))).toEqual([]);
            // Alone on its line, each truncates to the line's width rather than overflowing it.
            expect(tokens(part)).toEqual(expect.arrayContaining(['max-w-full', 'truncate']));
        }
    });

    it('keeps the search, the six filters, the order, the count and the Pager exactly', async () => {
        await view();
        const count = await ledgerCount();
        const bar = screen.getByRole('search', { name: 'Filter the ledger' });
        expect(within(bar).getByLabelText('Search reference, memo or member')).toBeInTheDocument();
        for (const name of ['Account Any', 'Type Any', 'Status Any', 'Month Any', 'Category Any', 'Who Anyone']) {
            expect(within(bar).getByRole('button', { name })).toHaveAttribute('aria-haspopup', 'menu');
        }
        expect(count.textContent).toBe('newest first');
        const pager = screen.getByRole('navigation', { name: 'Ledger pages' });
        expect(pager.querySelector('p')?.textContent).toBe('Page 1 · 1,482 entries');
        expect(within(pager).getByRole('button', { name: /Older/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Export this view/ })).toBeInTheDocument();
    });
});

// The page holds a watch on the treasury bundle while it is open, so a signal re-reads it only then.
describe('FinancesView watches the finances bundle while open', () => {
    it('holds the watch while mounted and lets it go when it leaves', async () => {
        const held = new Map<string, number>();
        const watch = vi.fn((subset: string) => {
            held.set(subset, (held.get(subset) ?? 0) + 1);
            return () => { held.set(subset, (held.get(subset) ?? 0) - 1); };
        });
        const heldNow = () => [...held].filter(([, n]) => n > 0).map(([k]) => k).sort();
        const page = render(<SubsetWatchContext value={watch}><FinancesView /></SubsetWatchContext>);
        await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the treasury' })).toBeNull());
        expect(heldNow()).toEqual(['finances']);
        page.unmount();
        expect(heldNow()).toEqual([]);
    });
});

// The Treasury holds together from a phone to a wide screen. Each width is read from the page's own classes
// (tests/helpers/containerLayout).
describe('The Treasury holds together from phone to wide screens, the rail kept', () => {
    // The page's own width (the scroller under the module header): a phone, a 1024 laptop beside the 288 nav, a 1280
    // laptop, a collapsed nav, a 1440 and a 1536 screen, a 1920 and a 2560 screen beside the nav.
    const PAGES = [360, 600, 671, 672, 736, 900, 960, 992, 1023, 1024, 1104, 1151, 1152, 1248, 1479, 1480, 1632, 2272];
    const RAIL_BESIDE = 1024;
    const railPx = (w: number) => (w < RAIL_BESIDE ? 0 : w < 1152 ? 300 : 320);
    const at = (w: number) => ({ widths: { fin: w } });
    const parts = () => {
        const page = document.querySelector('[data-finance-page="treasury"]') as HTMLElement;
        const frame = page.querySelector('[data-finance-frame]') as HTMLElement;
        const main = frame.querySelector(':scope > [data-finance-main]') as HTMLElement;
        const rail = frame.querySelector(':scope > aside[aria-label="Treasury rail"]') as HTMLElement;
        return { page, frame, main, rail, position: main.querySelector(':scope > section[aria-label="Position"]') as HTMLElement };
    };
    beforeEach(() => { h.perms = ['finance:view', 'finance:approve']; });

    it('one column under 64rem; from there the rail beside a fluid main column, 300 wide, 320 from 72rem', async () => {
        await view();
        const { page, frame, main, rail } = parts();
        expect(page).toHaveClass('@container/fin');
        expect([...frame.children]).toEqual([main, rail]);
        for (const w of PAGES) {
            const cols = winning(frame, at(w), /^grid-cols-/);
            expect(cols, `at ${w}px`).toBe(railPx(w) === 0 ? 'grid-cols-1' : `grid-cols-[minmax(0,1fr)_${railPx(w)}px]`);
            expect(shownAt(rail, at(w)), `rail at ${w}px`).toBe(true);
        }
    });

    it('the owed work follows the headline figures under 64rem and heads the rail from 64rem, drawn once at every width', async () => {
        await view();
        // The owed work is its own read: under a loaded run it lands after the treasury's loading line has gone.
        const { band, inRail, main } = await waitFor(() => {
            const { main, rail, position } = parts();
            const band = position.nextElementSibling as HTMLElement;
            const inRail = rail.firstElementChild as HTMLElement;
            expect(band).toHaveAttribute('data-needs-a-person');
            expect(inRail).toHaveAttribute('data-needs-a-person');
            return { band, inRail, main };
        });
        expect(band.parentElement).toBe(main);
        for (const w of PAGES) {
            expect(shownAt(band, at(w)), `band at ${w}px`).toBe(w < RAIL_BESIDE);
            expect(shownAt(inRail, at(w)), `rail tiles at ${w}px`).toBe(w >= RAIL_BESIDE);
        }
    });

    it('the position and the accounts stand side by side only where the main column holds 42rem, never squeezed beside the rail', async () => {
        await view();
        const { frame, position } = parts();
        expect(frame).toHaveClass('max-w-[1480px]');
        for (const w of PAGES) {
            // The main column's width as the page's own split leaves it (not as this test expects it).
            const railNow = /_(\d+)px\]$/.exec(winning(frame, at(w), /^grid-cols-/) ?? '');
            const mainPx = Math.min(w, 1480) - (railNow ? Number(railNow[1]) : 0);
            const side = winning(position, at(w), /^grid-cols-/) !== 'grid-cols-1';
            expect(side, `at ${w}px`).toBe(w >= 672);
            if (side) expect(mainPx, `main column at ${w}px`).toBeGreaterThanOrEqual(672);
        }
    });

    it('the rail\'s two blocks: stacked on a phone, side by side under the entries from 42rem, stacked again beside', async () => {
        await view();
        const { rail } = parts();
        const blocks = rail.querySelector('[data-treasury-rail-blocks]') as HTMLElement;
        expect(blocks.parentElement).toBe(rail);
        for (const w of PAGES) {
            expect(winning(blocks, at(w), /^grid-cols-/), `at ${w}px`).toBe(w >= 672 && w < RAIL_BESIDE ? 'grid-cols-2' : 'grid-cols-1');
        }
    });

    it('past the 1480 cap the frame draws its sides, so the rail closes against the frame; the rail\'s own rule follows its place', async () => {
        await view();
        const { frame, rail } = parts();
        for (const w of PAGES) {
            expect(utilitiesAt(frame, at(w)).includes('border-x'), `sides at ${w}px`).toBe(w >= 1480);
            const own = utilitiesAt(rail, at(w));
            expect(own.includes('border-l'), `left rule at ${w}px`).toBe(w >= RAIL_BESIDE);
            expect(winning(rail, at(w), /^border-t(-0)?$/), `top rule at ${w}px`).toBe(w >= RAIL_BESIDE ? 'border-t-0' : 'border-t');
        }
    });
});

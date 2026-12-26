import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { FinancePosition, LedgerEntry, TreasuryAccount } from '../types';
import type { FinanceShell } from '../components/views/finances/registry/types';
import { buildDeskView } from '../lib/ledgerSourceLine';
import { ageingBuckets, buildDeskModel, firstBusyBand, ifConfirmed, membersTold, payoutGroups } from '../components/views/finances/desk/deskModel';
import { shownAt, utilitiesAt, winning } from './helpers/containerLayout';

// =============================================================================
// The desk by behaviour; the bands follow the work and say how many (never 0 for "could not tell"), each control on its
// own permission (hidden, never greyed), one gesture confirms several rows with each its own call (a refusal leaves the
// rest confirmed and names the refused row), payouts per operation, money awaiting payment, ready to settle opening the
// sheet, and the rail's figures. The v15 desk's cases (deskVerbs words, the decline dialog, the capped page, an
// operation named only from the viewer's own list) are carried over.
// =============================================================================

const OP = '11111111-1111-4111-8111-111111111111';
const HIDDEN_OP = '22222222-2222-4222-8222-222222222222';
const DAY = 86_400_000;

const h = vi.hoisted(() => ({
    perms: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({ applied: true })),
    confirm: vi.fn(async (_o: { title: string; message: string; confirmText?: string }) => true),
    toast: vi.fn(),
    viewOp: vi.fn(),
    openSettle: vi.fn(),
    getOp: vi.fn(async (_id: string): Promise<unknown> => null),
    listed: [] as Array<{ id: string; name: string }>,
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    finances: {} as Record<string, unknown>,
    members: [] as Array<{ id: number; name: string }>,
    fmt: Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `d(${s ?? ''})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: { finances: { enabled: true } } } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.listed }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: h.viewOp, openSettle: h.openSettle }) }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.finances }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: h.members, memberById: new Map(h.members.map((m) => [m.id, m])) }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q), getOperation: (id: string) => h.getOp(id) } }));

const DeskPage = (await import('../components/views/finances/desk/DeskPage')).default;
const { PendingRow } = await import('../components/views/finances/desk/DeskRows');

let seq = 0;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
function entry(over: Partial<LedgerEntry> = {}): LedgerEntry {
    seq += 1;
    return {
        id: `e-${String(seq).padStart(4, '0')}`, organizationId: 'org-1', accountId: 1, entryType: 'deposit', amount: 1000,
        status: 'pending', memo: null, counterpartyUserId: null, counterpartyText: null, category: null, source: null,
        sourceId: null, operationUuid: null, relatedInventoryId: null, relatedEntryId: null, transferGroupId: null,
        createdByUserId: 7, approvedByUserId: null, approvedAt: null, notes: null,
        createdAt: ago(1), updatedAt: ago(1), ...over,
    };
}
const person = (id: number, name: string) => ({ id, name, avatarUrl: '', rsiHandle: '' });
const deposit = (memo: string, amount: number, days: number, who = person(3, 'Ander Kraus')) => entry({
    memo, amount, category: 'op_earnings', notes: 'Salvage run', createdByUserId: who.id, createdBy: who, createdAt: ago(days), updatedAt: ago(days),
});
const payout = (over: Partial<LedgerEntry> = {}) => entry({
    entryType: 'payout', amount: -190_272, category: 'payout', source: 'operation', sourceId: OP, operationUuid: OP,
    counterpartyUserId: 3, counterparty: person(3, 'Ander Kraus'), transferGroupId: 'g-1', createdByUserId: 50, createdBy: person(50, 'Quartermaster Rhee'), ...over,
});
const withdrawal = () => entry({ entryType: 'withdrawal', amount: -95_000, notes: 'Medical kit restock', createdByUserId: 8, createdBy: person(8, 'Cdr Vale'), category: 'kit_supply' });
const account: TreasuryAccount = {
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 9_240_000,
    isActive: true, createdAt: ago(100), updatedAt: ago(100),
};
const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const position = (o: Partial<FinancePosition> = {}): FinancePosition => ({
    held: ok({ total: 9_240_000, accounts: [] }),
    committed: ok({ total: 1_580_500, lines: [
        { entryType: 'withdrawal', source: null, operationId: null, operationName: null, operationWithheld: false, operationDeleted: false, entries: 2, total: 487_500, oldest: ago(1) },
        { entryType: 'payout', source: 'operation', operationId: OP, operationName: 'Halo Sweep', operationWithheld: false, operationDeleted: false, entries: 11, total: 1_093_000, oldest: ago(2) },
    ] }),
    available: ok(7_412_500),
    depositsWaiting: ok({ amount: 1_340_000, entries: 5, oldest: ago(3) }),
    whereItWent: ok({ since: ago(30), lines: [] }),
    thirtyDayNet: ok(0),
    comb: ok({ weeks: [] }),
    ...o,
});

function shell(over: Partial<FinanceShell> = {}): FinanceShell {
    const can = {
        view: true, deposit: false, withdraw: false,
        approve: h.perms.includes('finance:approve'), manage: h.perms.includes('finance:manage'),
    };
    return {
        page: 'desk', entry: null, who: null, search: null, setSearch: vi.fn(), statement: null, openStatement: vi.fn(), open: vi.fn(), replace: vi.fn(), can, accounts: [account],
        position: { read: { status: 'ok', data: position(), refreshing: false }, retry: vi.fn(async () => undefined) },
        refreshKey: 1, refresh: vi.fn(async () => undefined), operationName: (u: string) => (u === OP ? 'Halo Sweep' : null),
        openLedger: vi.fn(), takeLedgerSeed: () => null, ledgerSeedTick: 0, openDeposit: vi.fn(), openWithdraw: vi.fn(),
        ...over,
    };
}

beforeEach(() => {
    h.perms = ['finance:view', 'finance:approve'];
    h.rpc.mockReset(); h.rpc.mockImplementation(async () => ({ applied: true }));
    h.confirm.mockReset(); h.confirm.mockImplementation(async () => true);
    h.toast.mockReset(); h.viewOp.mockReset(); h.openSettle.mockReset();
    h.getOp.mockReset(); h.getOp.mockImplementation(async () => null);
    h.listed = [{ id: OP, name: 'Halo Sweep' }];
    h.subset.mockReset();
    h.subset.mockImplementation(async (q: string) => (q.startsWith('finance_my') ? {
        owedToMe: ok({ amount: 0, entries: 0, latestAt: null }), paidIn: ok({ amount: 0, entries: 0 }),
        waiting: ok({ claims: { amount: 0, entries: 0 }, requests: { amount: 0, entries: 0 }, oldest: null }),
        entries: ok({ rows: [], total: 0, next: null }), depositTargets: null, confirmers: ok(5), ledgerOpenToMembers: ok(true), referenceSlug: null,
    } : null));
    const rows = [deposit('JR-8F2K-OP14', 840_000, 3), deposit('JR-9Q1M-OP14', 612_000, 3, person(4, 'Mireille Okonkwo')), withdrawal()];
    h.finances = {
        treasuryPending: { entries: rows, total: rows.length },
        treasuryLedger: [],
        treasuryReceivables: { entries: [], total: 0 },
        treasuryReadyOps: { ops: [{ id: OP, name: 'Halo Sweep', settleReadyAt: ago(2), tracksUec: true, totalUec: 3_420_000, totalCosts: 430_000 }], total: 1 },
    };
});
afterEach(cleanup);

// The desk's bands are its page tabs: a tab's name is its word, then its count while work waits there.
const bandName = (t: HTMLElement) => [t.children[0]?.textContent, t.querySelector('[data-tab-count]')?.textContent].filter(Boolean).join(' ');
const band = (name: RegExp) => {
    const t = within(screen.getByRole('tablist', { name: 'Desk bands' })).getAllByRole('tab').find((x) => name.test(bandName(x)));
    if (!t) throw new Error(`no band ${name}`);
    return t;
};
const pending = (rows: LedgerEntry[], total = rows.length) => { h.finances.treasuryPending = { entries: rows, total }; };

describe('the filter by member: the server\'s read, never over the page', () => {
    const META = (returned: number, cap = 500) => ({ cap, returned, saturated: returned >= cap, oldestIncludedAt: null });
    const mine = deposit('JR-MIRE', 612_000, 3, person(4, 'Mireille Okonkwo'));
    const forMember = (pendingRows: LedgerEntry[], total = pendingRows.length, over: Record<string, unknown> = {}) => ({
        deskPending: { entries: pendingRows, total }, deskPendingMeta: META(pendingRows.length),
        deskReceivables: { entries: [], total: 0 }, deskReceivablesMeta: META(0, 200), ...over,
    });
    let body: unknown;
    const pick = async (name: string) => {
        fireEvent.click(screen.getByRole('button', { name: /^Who Anyone/ }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name }));
    };
    beforeEach(() => {
        h.members = [{ id: 3, name: 'Ander Kraus' }, { id: 4, name: 'Mireille Okonkwo' }];
        h.finances.treasuryReadyOps = { ops: [{ id: OP, name: 'Halo Sweep', settleReadyAt: ago(2), tracksUec: true, totalUec: 1, totalCosts: 0 }], total: 1 };
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        const my = h.subset.getMockImplementation() as (q: string) => Promise<unknown>;
        h.subset.mockImplementation(async (q: string) => {
            if (!q.startsWith('finance_desk_member')) return my(q);
            if (body instanceof Error) throw body;
            return body;
        });
        body = forMember([mine]);
    });
    afterEach(() => { h.members = []; });

    it('reads the member\'s rows from the server, whatever the page held; the focal count stays what waits on the viewer', async () => {
        // A row the bundle's page does NOT hold (past its window) still lands: this is no filter over the page.
        const beyond = deposit('JR-OLD', 5, 9, person(4, 'Mireille Okonkwo'));
        body = forMember([beyond, mine], 2);
        render(<DeskPage shell={shell()} />);
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
        await pick('Mireille Okonkwo');
        await screen.findByText('JR-OLD');
        expect(h.subset).toHaveBeenCalledWith('finance_desk_member&id=4');
        expect(screen.queryByText('JR-8F2K-OP14')).toBeNull();
        expect(band(/^Deposits 2$/)).toHaveAttribute('aria-selected', 'true');
        expect(band(/^Withdrawals$/)).toBeInTheDocument();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
    });

    it('Ready to settle is per operation: no band under the filter; Clear all brings it and the page back', async () => {
        render(<DeskPage shell={shell()} />);
        expect(band(/^Ready to settle 1$/)).toBeInTheDocument();
        await pick('Mireille Okonkwo');
        await screen.findByText('JR-MIRE');
        expect(screen.queryByRole('tab', { name: /^Ready to settle/ })).toBeNull();
        fireEvent.click(within(screen.getByTestId('desk-filter')).getAllByRole('button', { name: /Clear all/ })[0]);
        await screen.findByText('JR-8F2K-OP14');
        expect(band(/^Ready to settle 1$/)).toBeInTheDocument();
    });

    it('a member with nothing waiting says so by name; a read still landing is a skeleton, a failed one Unavailable, neither "nothing"', async () => {
        body = forMember([]);
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        expect(await screen.findByTestId('desk-band-empty')).toHaveTextContent('No deposits to match for Mireille Okonkwo.');
        cleanup();
        body = new Error('down');
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        expect(await screen.findByText(/Couldn't read|Unavailable/)).toBeInTheDocument();
        expect(screen.queryByTestId('desk-band-empty')).toBeNull();
    });

    it('A cut window says it was cut and counts nothing it cannot vouch for; a meta that did not land is "there may be more"', async () => {
        // 500 of 612: the position's sums are the whole desk's and never stand in for one member's.
        const rows = Array.from({ length: 500 }, (_, i) => deposit(`JR-${i}`, 1, 1, person(4, 'Mireille Okonkwo')));
        body = forMember(rows, 612);
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        expect(await screen.findByTestId('desk-member-partial')).toHaveTextContent(/^Showing the oldest 500 of 612 for Mireille Okonkwo\.$/);
        expect(screen.queryByTestId('desk-capped')).toBeNull();
        expect(within(screen.getByRole('tablist', { name: 'Desk bands' })).getByRole('tab', { name: /^Deposits/ }).querySelector('[data-desk-not-counted]')).not.toBeNull();
        // What the filter cannot count never takes the focal count with it: that is the whole desk's.
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
        cleanup();
        // A meta that does not land says nothing is known, even one claiming it is whole.
        body = forMember([mine], 1, { deskPendingMeta: { saturated: false } });
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        expect(await screen.findByTestId('desk-member-partial')).toHaveTextContent(/^There may be more for Mireille Okonkwo\.$/);
    });

    it('a complete read says nothing of being cut', async () => {
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        await screen.findByText('JR-MIRE');
        expect(screen.queryByTestId('desk-member-partial')).toBeNull();
    });

    it('a new filter starts with nothing ticked, even a row it still shows', async () => {
        // The same row in both reads: a tick kept across the change would still be chosen.
        const shared = (h.finances.treasuryPending as { entries: LedgerEntry[] }).entries[0];
        body = forMember([shared]);
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        expect(screen.getByTestId('desk-confirm-selected')).toBeInTheDocument();
        await pick('Mireille Okonkwo');
        await screen.findAllByText(shared.memo as string);
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith('finance_desk_member&id=4'));
        expect(screen.queryByTestId('desk-confirm-selected')).toBeNull();
    });

    it('while the read lands: a skeleton, none of the whole desk\'s rows or counts under the member\'s name', async () => {
        body = new Promise(() => undefined);
        render(<DeskPage shell={shell()} />);
        expect(band(/^Deposits 2$/)).toBeInTheDocument();
        await pick('Mireille Okonkwo');
        expect(await screen.findByRole('status', { name: 'Loading what waits for Mireille Okonkwo' })).toBeInTheDocument();
        expect(screen.queryByText('JR-8F2K-OP14')).toBeNull();
        expect(band(/^Deposits$/)).toBeInTheDocument();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
    });

    it('a failed read of the bundle\'s page never hides what the member\'s own read found', async () => {
        h.finances.treasuryPending = null;
        render(<DeskPage shell={shell()} />);
        await pick('Mireille Okonkwo');
        expect(await screen.findByText('JR-MIRE')).toBeInTheDocument();
    });

    it('the filter is re-read when the bundle moves', async () => {
        const { rerender } = render(<DeskPage shell={shell({ refreshKey: 1 })} />);
        await pick('Mireille Okonkwo');
        await screen.findByText('JR-MIRE');
        const before = h.subset.mock.calls.filter(([q]) => String(q).startsWith('finance_desk_member')).length;
        rerender(<DeskPage shell={shell({ refreshKey: 2 })} />);
        await waitFor(() => expect(h.subset.mock.calls.filter(([q]) => String(q).startsWith('finance_desk_member')).length).toBeGreaterThan(before));
    });
});

describe('the desk leads with what waits on the viewer, counted', () => {
    it('counts what waits, names the oldest and opens on the first band with work', async () => {
        render(<DeskPage shell={shell()} />);
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('3');
        expect(screen.getByTestId('desk-oldest')).toHaveTextContent(/^Oldest d\(.+\) · 3 days$/);
        expect(band(/^Deposits 2$/)).toHaveAttribute('aria-selected', 'true');
        expect(band(/^Withdrawals 1$/)).toBeInTheDocument();
        expect(band(/^Payouts$/)).toBeInTheDocument();
        expect(band(/^Awaiting payment$/)).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('desk-confirmers')).toHaveTextContent('5 people can confirm'));
    });

    it('Ready to settle is finance:manage\'s: hidden without it, counted with it', () => {
        render(<DeskPage shell={shell()} />);
        expect(screen.queryByRole('tab', { name: /^Ready to settle/ })).toBeNull();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('3');
        cleanup();
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        render(<DeskPage shell={shell()} />);
        expect(band(/^Ready to settle 1$/)).toBeInTheDocument();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
    });

    it('with nothing waiting it says so once and shows the treasury as it stands', async () => {
        pending([]);
        const s = shell();
        render(<DeskPage shell={s} />);
        expect(screen.getByTestId('desk-clear')).toHaveTextContent('Nothing is waiting on you.');
        expect(screen.getByTestId('desk-focal')).toHaveTextContent('9,240,000');
        expect(screen.getByTestId('desk-focal')).toHaveTextContent('7,412,500');
        expect(document.querySelector('[data-desk-rail]')).toBeNull();
        expect(screen.queryByTestId('desk-band-empty')).toBeNull();
        // No strip of zero counts; who can confirm sits under the treasury line, and the next step is the Ledger.
        expect(screen.queryByRole('tablist', { name: 'Desk bands' })).toBeNull();
        await waitFor(() => expect(within(screen.getByTestId('desk-focal')).getByTestId('desk-confirmers')).toHaveTextContent('5 people can confirm'));
        fireEvent.click(screen.getByTestId('desk-to-ledger'));
        expect(s.open).toHaveBeenCalledWith('ledger');
    });

    it('a capped page counts from the position (exact) and says what it shows; no position, no number', () => {
        pending([deposit('JR-1', 10, 2)], 9);
        render(<DeskPage shell={shell()} />);
        expect(band(/^Deposits 5$/)).toBeInTheDocument();
        expect(screen.getByTestId('desk-capped')).toHaveTextContent(/^Showing 1 of 5\.$/);
        cleanup();
        pending([deposit('JR-1', 10, 2)], 9);
        render(<DeskPage shell={shell({ position: { read: { status: 'error' }, retry: vi.fn(async () => undefined) } })} />);
        expect(band(/^Deposits$/)).toBeInTheDocument();
        expect(screen.queryByTestId('desk-waiting')).toBeNull();
        expect(screen.getByText("Couldn't read everything waiting on the desk.")).toBeInTheDocument();
    });
});

describe('one row: asked in the row in its own words, then its own call', () => {
    it('Matched asks in the row in deposit words, never a dialog; Keep it writes nothing; Yes writes and the row leaves with no toast', async () => {
        const d = deposit('JR-8F2K-OP14', 840_000, 3);
        pending([d]);
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('button', { name: /^Matched: Ander Kraus, 840,000 aUEC$/ }));
        const row = document.querySelector(`[data-desk-row="${d.id}"]`) as HTMLElement;
        let ask = within(row).getByRole('group', { name: 'Mark deposit matched?' });
        expect(ask).toHaveTextContent('Reference JR-8F2K-OP14.');
        expect(h.confirm).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(within(ask).getByRole('button', { name: 'Keep it' }));
        expect(within(row).queryByRole('group', { name: 'Mark deposit matched?' })).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: /^Matched:/ }));
        ask = within(row).getByRole('group', { name: 'Mark deposit matched?' });
        await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Yes' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:approve_entry', { entryId: d.id });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.toast).not.toHaveBeenCalled();
        await waitFor(() => expect(row.closest('[aria-hidden="true"]')).not.toBeNull());
    });

    it('I\'ve paid it on a payout asks in payout words; "already processed" when someone else did it', async () => {
        const p = payout();
        pending([p]);
        h.rpc.mockImplementation(async () => ({ applied: false }));
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('button', { name: /^I've paid it: Ander Kraus/ }));
        const ask = screen.getByRole('group', { name: 'Mark payout paid?' });
        expect(ask).toHaveTextContent(`Confirm you have sent ${(190_272).toLocaleString()} aUEC to Ander Kraus in game.`);
        await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Yes' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:approve_entry', { entryId: p.id });
        expect(h.confirm).not.toHaveBeenCalled();
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Already processed', null, '', expect.anything()));
    });

    it('one the member took back first is said as that, with what to do about money already sent; never "someone else"', async () => {
        const p = payout();
        pending([p]);
        h.rpc.mockImplementation(async () => ({ applied: false, withdrawn: true }));
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('button', { name: /^I've paid it: Ander Kraus/ }));
        await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Mark payout paid?' })).getByRole('button', { name: 'Yes' })); });
        await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
        expect(h.toast).toHaveBeenCalledWith('Withdrawn by the member', null, '', { variant: 'warning', description: expect.stringContaining('If you already sent the money, it needs an adjustment on Accounts.') });
    });

    it('a refused Yes stays in the row with the server\'s words, no toast; the row keeps its decisions', async () => {
        const d = deposit('JR-1', 1_000, 1);
        pending([d]);
        h.rpc.mockImplementation(async () => { throw new Error('This entry is locked. (ref: 4)'); });
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('button', { name: /^Matched:/ }));
        await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Mark deposit matched?' })).getByRole('button', { name: 'Yes' })); });
        const row = document.querySelector(`[data-desk-row="${d.id}"]`) as HTMLElement;
        await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent(/^This entry is locked\.$/));
        expect(h.toast).not.toHaveBeenCalled();
        expect(within(row).getByRole('button', { name: /^Matched:/ })).toBeInTheDocument();
    });

    it('A payout the account cannot cover is refused in its row in those words, stays, and the desk reads again', async () => {
        const p = payout();
        pending([p]);
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error("This would take the account below zero, so it can't be approved. (ref: 8)"), { status: 409, code: 'ACCOUNT_BELOW_ZERO' }); });
        const s = shell();
        render(<DeskPage shell={s} />);
        fireEvent.click(screen.getByRole('button', { name: /^I've paid it: Ander Kraus/ }));
        await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Mark payout paid?' })).getByRole('button', { name: 'Yes' })); });
        const row = document.querySelector(`[data-desk-row="${p.id}"]`) as HTMLElement;
        await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent(/^This would take the account below zero, so it can't be approved\.$/));
        expect(h.toast).not.toHaveBeenCalled();
        expect(row.closest('[aria-hidden="true"]')).toBeNull();
        expect(s.refresh).toHaveBeenCalled();
    });

    it('Decline takes a reason in a dialog and rejects; moved to another row it starts empty', async () => {
        const a = payout({ createdAt: ago(3) });
        const b = payout({ createdAt: ago(2), counterpartyUserId: 4, counterparty: person(4, 'Bea Lund') });
        pending([a, b]);
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('button', { name: /^Decline: Ander Kraus/ }));
        let dialog = await screen.findByTestId('desk-decline');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Left before the split' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByTestId('desk-decline')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: /^Decline: Bea Lund/ }));
        dialog = await screen.findByTestId('desk-decline');
        expect(within(dialog).getByRole('textbox')).toHaveValue('');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  Paid in cash  ' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:reject_entry', { entryId: b.id, reason: 'Paid in cash' });
    });
});

describe('several rows: one gesture, one question, each its own call', () => {
    it('one the member took back first is not counted as done, and is named', async () => {
        const rows = [deposit('JR-A', 100, 3), deposit('JR-B', 200, 2)];
        pending(rows);
        h.rpc.mockImplementation(async (_a: string, p?: unknown) => ((p as { entryId: string }).entryId === rows[1].id ? { applied: false, withdrawn: true } : { applied: true }));
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        await act(async () => { fireEvent.click(screen.getByTestId('desk-confirm-selected')); });
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith('1 of 2 matched', null, '', { variant: 'warning', description: expect.stringMatching(/^Withdrawn by the member first: .*JR-B.*Nothing was booked\. If the money did arrive/) }));
    });

    it('a refused row leaves the rest confirmed, is named, and stays selected with its reason', async () => {
        const rows = [deposit('JR-A', 100, 3), deposit('JR-B', 200, 2), deposit('JR-C', 300, 1)];
        pending(rows);
        h.rpc.mockImplementation(async (_a: string, p?: unknown) => {
            if ((p as { entryId: string }).entryId === rows[1].id) throw Object.assign(new Error('That entry is no longer pending. (ref: 7)'), { code: 'X' });
            return { applied: true };
        });
        const s = shell();
        render(<DeskPage shell={s} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        const go = screen.getByTestId('desk-confirm-selected');
        expect(go).toHaveTextContent('Confirm selected · 3');
        await act(async () => { fireEvent.click(go); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Mark 3 deposits matched' });
        expect(h.rpc.mock.calls.map(([a, p]) => [a, (p as { entryId: string }).entryId])).toEqual(rows.map((r) => ['finance:approve_entry', r.id]));
        const [title, , , opts] = h.toast.mock.calls.at(-1) as [string, unknown, string, { description: string }];
        expect(title).toBe('2 of 3 done');
        expect(opts.description).toBe('Not done: JR-B (200 aUEC): That entry is no longer pending.');
        const refusedRow = document.querySelector(`[data-desk-row="${rows[1].id}"]`) as HTMLElement;
        expect(within(refusedRow).getByRole('alert')).toHaveTextContent('That entry is no longer pending.');
        expect(within(refusedRow).getByRole('checkbox')).toBeChecked();
        expect(s.refresh).toHaveBeenCalled();
    });

    it('Withdrawals the account cannot cover are each named and kept with those words, and the desk reads again', async () => {
        const wd = (memo: string, amount: number) => entry({ entryType: 'withdrawal', amount, memo, notes: 'Medical kit restock', createdByUserId: 8, createdBy: person(8, 'Cdr Vale'), category: 'kit_supply' });
        const rows = [wd('WD-A', -95_000), wd('WD-B', -40_000)];
        pending(rows);
        const words = "This would take the account below zero, so it can't be approved.";
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error(`${words} (ref: 9)`), { status: 409, code: 'ACCOUNT_BELOW_ZERO' }); });
        const s = shell();
        render(<DeskPage shell={s} />);
        fireEvent.click(band(/^Withdrawals/));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every withdrawals row' }));
        await act(async () => { fireEvent.click(screen.getByTestId('desk-confirm-selected')); });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        const [title, , , opts] = h.toast.mock.calls.at(-1) as [string, unknown, string, { description: string }];
        expect(title).toBe('0 of 2 done');
        expect(opts.description).toBe(`Not done: WD-A (95,000 aUEC): ${words} WD-B (40,000 aUEC): ${words}`);
        for (const r of rows) {
            const row = document.querySelector(`[data-desk-row="${r.id}"]`) as HTMLElement;
            expect(within(row).getByRole('alert')).toHaveTextContent(words);
            expect(within(row).getByRole('checkbox')).toBeChecked();
        }
        expect(s.refresh).toHaveBeenCalled();
    });

    it('the rail says what confirming the band does: a deposit adds to held and available; a payout leaves available', () => {
        render(<DeskPage shell={shell()} />);
        const ifc = screen.getByTestId('desk-if');
        expect(ifc).toHaveTextContent('If you confirm all 2');
        expect(ifc).toHaveTextContent('Held, 9,240,000 to 10,692,000 aUEC');
        expect(ifc).toHaveTextContent('Available, 7,412,500 to 8,864,500 aUEC');
        expect(screen.getByTestId('desk-check')).toHaveTextContent('Open LYRAR_BANK in game');
        fireEvent.click(band(/^Withdrawals/));
        expect(screen.getByTestId('desk-if')).toHaveTextContent('Available stays 7,412,500 aUEC');
    });

    it('a position that could not be read is said, never drawn as a figure', () => {
        render(<DeskPage shell={shell({ position: { read: { status: 'error' }, retry: vi.fn(async () => undefined) } })} />);
        expect(screen.getByTestId('desk-if')).toHaveTextContent("Couldn't read the treasury's figures.");
    });
});

describe('payouts, one group per operation (1j officer side)', () => {
    it('groups by operation with the people owed and the sum; the settler is never named', () => {
        pending([payout(), payout({ counterpartyUserId: 4, counterparty: person(4, 'Bea Lund') }), payout({ operationUuid: HIDDEN_OP, sourceId: HIDDEN_OP })]);
        render(<DeskPage shell={shell()} />);
        const groups = document.querySelectorAll('[data-payout-group]');
        expect(groups).toHaveLength(2);
        expect(groups[0]).toHaveTextContent('Halo Sweep');
        expect(groups[0]).toHaveTextContent('Owed · 2 people');
        expect(groups[0]).toHaveTextContent('380,544');
        expect(groups[1]).toHaveTextContent('An earlier operation');
        expect(document.body).not.toHaveTextContent('Rhee');
    });

    it('a withheld operation groups as restricted and names no payee the server removed', () => {
        const withheld = payout({ operationWithheld: true, operationUuid: null, counterparty: undefined, counterpartyUserId: null });
        expect(payoutGroups([withheld], null, () => null)[0].name).toBe('A restricted operation');
        render(<PendingRow entry={withheld} accountName="General" selected={false} onSelect={() => undefined} busy={false} leaving={false} onApprove={() => undefined} onReject={() => undefined} now={Date.now()} fmt={{ date: () => 'd' }} ctx={{}} index={0} />);
        expect(document.body).toHaveTextContent('A restricted operation');
        expect(document.body).not.toHaveTextContent(/Rhee|Ander/);
    });

    it('A payout marked paid by hand before settling says so on its row; any other payout row does not', () => {
        const row = (e: LedgerEntry) => <PendingRow entry={e} accountName="General" selected={false} onSelect={() => undefined} busy={false} leaving={false} onApprove={() => undefined} onReject={() => undefined} now={Date.now()} fmt={{ date: () => 'd' }} ctx={{}} index={0} />;
        const { unmount } = render(row(payout({ paidByHand: true })));
        expect(document.body).toHaveTextContent('Paid by hand before settling');
        unmount();
        render(row(payout()));
        expect(document.body).not.toHaveTextContent(/paid by hand/i);
    });
});

describe('awaiting payment and ready to settle', () => {
    const receivable = () => entry({ status: 'receivable', amount: 250_000, category: 'contract', source: 'request', sourceId: 'req:4', notes: 'Escort contract' });

    it('Mark paid writes a claim; Write off is finance:manage\'s and needs a reason', async () => {
        const r = receivable();
        h.finances.treasuryReceivables = { entries: [r], total: 1 };
        render(<DeskPage shell={shell()} />);
        fireEvent.click(band(/^Awaiting payment 1$/));
        expect(screen.queryByRole('button', { name: /^Write off/ })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark paid: Escort contract' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:mark_receivable_paid', { receivableId: r.id });
        cleanup();
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        render(<DeskPage shell={shell()} />);
        fireEvent.click(band(/^Awaiting payment 1$/));
        fireEvent.click(screen.getByRole('button', { name: 'Write off: Escort contract' }));
        const dialog = await screen.findByTestId('desk-decline');
        expect(within(dialog).getByRole('button', { name: 'Write off' })).toBeDisabled();
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Contract cancelled' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Write off' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:withdraw_receivable', { receivableId: r.id, reason: 'Contract cancelled' });
    });

    it('a fine the viewer owes offers no write-off (lib/ownRecord.ts), only Mark paid; an admin has it, and so has anyone else\'s fine', () => {
        const drawn = (perms: string[], over: Partial<LedgerEntry>) => {
            h.perms = ['finance:view', 'finance:approve', 'finance:manage', ...perms];
            h.finances.treasuryReceivables = { entries: [{ ...receivable(), category: 'fine', counterpartyUserId: 5, ...over }], total: 1 };
            render(<DeskPage shell={shell()} />);
            fireEvent.click(band(/^Awaiting payment 1$/));
            const seen = [screen.queryByRole('button', { name: /^Mark paid/ }) !== null, screen.queryByRole('button', { name: /^Write off/ }) !== null];
            cleanup();
            return seen;
        };
        expect(drawn([], {})).toEqual([true, false]);
        expect(drawn(['admin:config:roles'], {})).toEqual([true, true]);
        expect(drawn([], { counterpartyUserId: 6 })).toEqual([true, true]);
        expect(drawn([], { category: 'contract' })).toEqual([true, true]);
    });

    it('a receivable whose claim already waits says so and offers nothing', () => {
        const r = receivable();
        h.finances.treasuryReceivables = { entries: [r], total: 1 };
        pending([deposit('JR-X', 250_000, 1), entry({ relatedEntryId: r.id, amount: 250_000 })]);
        render(<DeskPage shell={shell()} />);
        fireEvent.click(band(/^Awaiting payment 1$/));
        const row = document.querySelector(`[data-desk-receivable="${r.id}"]`) as HTMLElement;
        expect(row).toHaveTextContent('Under Deposits');
        expect(within(row).queryByRole('button')).toBeNull();
    });

    it('Settle on a ready operation opens the operation\'s Settle page, the op as the board lists it (no sheet, no read here)', async () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        pending([]);
        render(<DeskPage shell={shell()} />);
        expect(band(/^Ready to settle 1$/)).toHaveAttribute('aria-selected', 'true');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle Halo Sweep' })); });
        expect(h.openSettle).toHaveBeenCalledWith({ id: OP, name: 'Halo Sweep' });
        expect(h.getOp).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalledWith('finance:preview_settlement', expect.anything());
    });

    it('An op the board does not list is read through its own gate; one that cannot be opened says so and opens nothing', async () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        pending([]);
        h.listed = [];
        h.getOp.mockImplementation(async (id: string) => ({ id, name: 'Halo Sweep', status: 'Concluded' }));
        render(<DeskPage shell={shell()} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle Halo Sweep' })); });
        expect(h.getOp).toHaveBeenCalledWith(OP);
        expect(h.openSettle).toHaveBeenCalledWith(expect.objectContaining({ id: OP }));
        h.openSettle.mockReset();
        h.getOp.mockImplementation(async () => null);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle Halo Sweep' })); });
        expect(h.openSettle).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledWith('That operation could not be opened', null, '', expect.objectContaining({ variant: 'error' }));
    });
});

describe('A ready operation the read marks classified', () => {
    it('carries the mark on its row (the Settle page\'s crumbs: tests/settlePage.test.tsx); an open one carries none', () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        pending([]);
        h.finances.treasuryReadyOps = { ops: [{ id: OP, name: 'Halo Sweep', settleReadyAt: ago(2), tracksUec: true, totalUec: 1, totalCosts: 0, classified: true }], total: 1 };
        render(<DeskPage shell={shell()} />);
        const row = document.querySelector(`[data-desk-ready="${OP}"]`) as HTMLElement;
        expect(within(row).getByText('Halo Sweep')).toHaveAttribute('data-capture', 'classified');
        cleanup();
        h.finances.treasuryReadyOps = { ops: [{ id: OP, name: 'Halo Sweep', settleReadyAt: ago(2), tracksUec: true, totalUec: 1, totalCosts: 0 }], total: 1 };
        render(<DeskPage shell={shell()} />);
        const open = document.querySelector(`[data-desk-ready="${OP}"]`) as HTMLElement;
        expect(within(open).getByText('Halo Sweep')).not.toHaveAttribute('data-capture');
    });
});

describe('the desk model (pure)', () => {
    it('ages, members told and the before/after follow the server\'s rules', () => {
        const now = Date.now();
        expect(ageingBuckets([ago(0.2), ago(2), ago(2.5), ago(9)], now).map((b) => b.count)).toEqual([1, 2, 0, 1]);
        // The confirmer is never told; a sourced payout tells its payee, a hand deposit its writer.
        expect(membersTold([payout(), deposit('A', 1, 1), entry({ createdByUserId: 5 })], 5)).toBe(1);
        expect(ifConfirmed([payout()], position())).toEqual({ heldBefore: 9_240_000, heldAfter: 9_240_000 - 190_272, availableBefore: 7_412_500, availableAfter: 7_412_500 });
        expect(ifConfirmed([payout()], position({ available: { state: 'unavailable' } }))).toBeNull();
    });

    it('a viewer without finance:approve is given no pending entry', () => {
        const m = buildDeskModel(buildDeskView({ entries: [deposit('A', 1, 1)], total: 1 }, []), position(), { entries: [], total: 0 }, null, { approve: false, manage: true });
        expect(m.entries.deposits).toHaveLength(0);
        expect(m.counts.settle).toBeNull();
    });
});

// -----------------------------------------------------------------------------------------------
// Slice 3 review: loading is never drawn as a failure, a capped band says what its projection covers, one press
// runs one batch, a band goes with its permission, one payment is counted once, a write-off drops its count at
// once, a failed pending read says so, a row is drawn as the band it sits in, and hover never waits on the stagger.
// -----------------------------------------------------------------------------------------------
describe('the desk after review', () => {
    const loadingPosition = () => ({ position: { read: { status: 'loading' as const }, retry: vi.fn(async () => undefined) } });

    it('a position still landing draws a skeleton, never "couldn\'t load"', () => {
        pending([deposit('JR-1', 10, 2)], 9);
        render(<DeskPage shell={shell(loadingPosition())} />);
        expect(document.querySelector('[data-fin-unavailable]')).toBeNull();
        expect(within(screen.getByTestId('desk-focal')).getByRole('status', { name: 'Loading the desk' })).toBeInTheDocument();
        expect(within(screen.getByTestId('desk-if')).getByRole('status', { name: "Loading the treasury's figures" })).toBeInTheDocument();
    });

    it('on a capped band the whole-band projection names only the rows shown', () => {
        pending([deposit('JR-1', 10, 2)], 9);
        render(<DeskPage shell={shell()} />);
        expect(screen.getByTestId('desk-if')).toHaveTextContent('If you confirm the 1 shown');
        expect(screen.getByTestId('desk-if')).not.toHaveTextContent('If you confirm all');
    });

    it('a second press while the batch runs runs nothing: one question, one call per row', async () => {
        const rows = [deposit('JR-A', 100, 3), deposit('JR-B', 200, 2)];
        pending(rows);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => { release = r; });
        h.rpc.mockImplementation(async () => { await gate; return { applied: true }; });
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        const go = screen.getByTestId('desk-confirm-selected');
        await act(async () => { fireEvent.click(go); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(screen.getByTestId('desk-confirm-selected')).toBeDisabled();
        await act(async () => { fireEvent.click(screen.getByTestId('desk-confirm-selected')); });
        await act(async () => { release(); });
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith('2 matched', null, '', expect.objectContaining({ description: undefined })));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledTimes(2);
    });

    it('a band chosen with finance:manage goes when the permission goes', () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        const { rerender } = render(<DeskPage shell={shell()} />);
        fireEvent.click(band(/^Ready to settle 1$/));
        expect(band(/^Ready to settle/)).toHaveAttribute('aria-selected', 'true');
        h.perms = ['finance:view', 'finance:approve'];
        rerender(<DeskPage shell={shell()} />);
        expect(screen.queryByRole('tab', { name: /^Ready to settle/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Settle / })).toBeNull();
        expect(band(/^Deposits 2$/)).toHaveAttribute('aria-selected', 'true');
        const none = buildDeskModel(buildDeskView({ entries: [], total: 0 }, []), position(), { entries: [], total: 0 }, null, { approve: true, manage: false });
        expect(firstBusyBand(none, { approve: true, manage: false })).toBe('deposits');
    });

    it('a receivable whose claim waits under Deposits is one payment in the focal count', () => {
        const r = entry({ status: 'receivable', amount: 250_000, category: 'contract', source: 'request', sourceId: 'req:4', notes: 'Escort contract' });
        h.finances.treasuryReceivables = { entries: [r], total: 1 };
        pending([entry({ relatedEntryId: r.id, amount: 250_000 })]);
        render(<DeskPage shell={shell()} />);
        expect(band(/^Deposits 1$/)).toBeInTheDocument();
        expect(band(/^Awaiting payment 1$/)).toBeInTheDocument();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent(/^1$/);
    });

    it('a write-off takes the receivable and its count off at once (no false "Showing x of y")', async () => {
        h.perms = ['finance:view', 'finance:approve', 'finance:manage'];
        pending([]);
        h.finances.treasuryReadyOps = { ops: [], total: 0 };
        const r = entry({ status: 'receivable', amount: 250_000, category: 'contract', source: 'request', sourceId: 'req:4', notes: 'Escort contract' });
        const keep = entry({ status: 'receivable', amount: 5_000, category: 'contract', source: 'request', sourceId: 'req:5', notes: 'Cargo run' });
        h.finances.treasuryReceivables = { entries: [r, keep], total: 2 };
        h.rpc.mockImplementation(async () => ({}));
        render(<DeskPage shell={shell()} />);
        fireEvent.click(band(/^Awaiting payment 2$/));
        fireEvent.click(screen.getByRole('button', { name: 'Write off: Escort contract' }));
        const dialog = await screen.findByTestId('desk-decline');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Contract cancelled' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Write off' })); });
        await waitFor(() => expect(band(/^Awaiting payment 1$/)).toBeInTheDocument());
        expect(screen.queryByTestId('desk-capped')).toBeNull();
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent(/^1$/);
    });

    it('a pending page that failed to read says so with a retry, never "nothing waiting"', () => {
        h.finances.treasuryPending = null;
        render(<DeskPage shell={shell({ position: { read: { status: 'error' }, retry: vi.fn(async () => undefined) } })} />);
        expect(screen.queryByTestId('desk-clear')).toBeNull();
        expect(screen.queryByRole('status', { name: 'Loading the desk' })).toBeNull();
        expect(screen.getByText("Couldn't read the entries waiting on the desk.")).toBeInTheDocument();
    });

    it('a pending positive transfer sits under Deposits and is drawn as money in', () => {
        const t = entry({ entryType: 'transfer', amount: 40_000, memo: 'JR-TX', createdByUserId: 8, createdBy: person(8, 'Cdr Vale') });
        pending([t]);
        render(<DeskPage shell={shell()} />);
        expect(band(/^Deposits 1$/)).toHaveAttribute('aria-selected', 'true');
        const row = document.querySelector(`[data-desk-row="${t.id}"]`) as HTMLElement;
        expect(row).toHaveTextContent('JR-TX');
        expect(row).not.toHaveTextContent('Requested by');
        expect(row.style.transitionDelay).toBe('');
        expect(row.style.getPropertyValue('--sf-stagger')).toBe('0ms');
    });

    it('more work arriving shows the live mark beside the count', () => {
        const { rerender } = render(<DeskPage shell={shell()} />);
        expect(screen.queryByTestId('desk-live')).toBeNull();
        pending([...(h.finances.treasuryPending as { entries: LedgerEntry[] }).entries, deposit('JR-NEW', 5, 0.1)]);
        rerender(<DeskPage shell={shell()} />);
        expect(screen.getByTestId('desk-waiting')).toHaveTextContent('4');
        expect(screen.getByTestId('desk-live')).toHaveTextContent('Live');
    });
});

describe('The bands are the desk\'s page tabs, Confirm selected stays in their header', () => {
    it('one tablist of the bands this viewer may work: the chosen one selected, a waiting count amber, none at zero; the arrows move', () => {
        render(<DeskPage shell={shell()} />);
        const list = screen.getByRole('tablist', { name: 'Desk bands' });
        expect(within(list).getAllByRole('tab').map(bandName)).toEqual(['Deposits 2', 'Withdrawals 1', 'Payouts', 'Awaiting payment']);
        expect(band(/^Deposits/)).toHaveAttribute('aria-selected', 'true');
        expect(band(/^Deposits/).querySelector('[data-tab-count]')).toHaveClass('text-warn');
        // Named with a space and in words, never "Deposits2" with "waiting" carried by the amber alone.
        expect(band(/^Deposits/)).toHaveAccessibleName('Deposits 2 waiting');
        // On a phone the tabs stand two to a row, each on its own rule: never a ragged second line.
        expect(list).toHaveClass('max-md:grid', 'max-md:grid-cols-2');
        fireEvent.keyDown(band(/^Deposits/), { key: 'ArrowRight' });
        expect(band(/^Withdrawals/)).toHaveAttribute('aria-selected', 'true');
        // Not a filter row: no counted pill group, nothing that scrolls sideways.
        const header = document.querySelector('[data-desk-bands]') as HTMLElement;
        expect(header.querySelector('[role="group"]')).toBeNull();
        expect(header.querySelector('[class*="overflow-x"]')).toBeNull();
    });

    it('a band whose count could not be read is marked "not counted", never drawn like an empty band', () => {
        h.finances.treasuryReceivables = null;
        render(<DeskPage shell={shell()} />);
        expect(band(/^Awaiting payment/)).toHaveAccessibleName('Awaiting payment not counted');
        expect(band(/^Awaiting payment/).querySelector('[data-desk-not-counted]')).toHaveAttribute('title', 'Not counted');
        expect(band(/^Payouts/).querySelector('[data-desk-not-counted]')).toBeNull();
    });

    it('a selection\'s Confirm sits in the band header beside the tabs', () => {
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        expect(screen.getByTestId('desk-confirm-selected').closest('[data-desk-bands]')).not.toBeNull();
    });

    it('the source keeps it so: TabStrip for the bands, no CountedFilter', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const src = readFileSync(join(__dirname, '..', 'components/views/finances/desk/DeskPage.tsx'), 'utf8');
        expect(src).toMatch(/<TabStrip\b[^>]*aria-label="Desk bands"/);
        expect(src).not.toMatch(/CountedFilter/);
    });
});

// The desk splits where the Treasury does, its rail kept at every width. Each width is read from the page's own classes
// (tests/helpers/containerLayout).
describe('The desk holds together from phone to wide screens, the rail kept', () => {
    const PAGES = [360, 600, 767, 768, 900, 960, 992, 1023, 1024, 1104, 1151, 1152, 1440, 1479, 1480, 1632, 2272];
    const RAIL_BESIDE = 1024;
    const railPx = (w: number) => (w < RAIL_BESIDE ? 0 : w < 1152 ? 300 : 320);
    const at = (w: number, viewportHeight = 1000) => ({ widths: { fin: w, desk: Math.min(w, 1480) - railPx(w) }, viewportHeight });
    const parts = () => {
        const frame = document.querySelector('[data-finance-page="desk"] [data-finance-frame]') as HTMLElement;
        const main = frame.querySelector(':scope > [data-finance-main]') as HTMLElement;
        const rail = frame.querySelector(':scope > aside[aria-label="Desk rail"]') as HTMLElement | null;
        return { frame, main, rail, blocks: rail?.querySelector(':scope > [data-desk-rail]') as HTMLElement };
    };

    it('the Treasury\'s split: one column under 64rem, the rail beside the bands from there, 300 then 320 wide; the rail after the bands', () => {
        render(<DeskPage shell={shell()} />);
        const { frame, main, rail } = parts();
        expect([...frame.children]).toEqual([main, rail]);
        for (const w of PAGES) {
            expect(winning(frame, at(w), /^grid-cols-/), `at ${w}px`).toBe(railPx(w) === 0 ? 'grid-cols-1' : `grid-cols-[minmax(0,1fr)_${railPx(w)}px]`);
            expect(shownAt(rail as HTMLElement, at(w)), `rail at ${w}px`).toBe(true);
            expect(utilitiesAt(frame, at(w)).includes('border-x'), `sides at ${w}px`).toBe(w >= 1480);
        }
        // Beside the rail the bands keep their wide rows (the row header from a 42rem column).
        const head = (document.querySelector('[data-desk-band]') as HTMLElement).firstElementChild as HTMLElement;
        expect(head).toHaveTextContent('Who & what for');
        for (const w of PAGES.filter((x) => x >= RAIL_BESIDE)) expect(shownAt(head, at(w)), `row header at ${w}px`).toBe(true);
    });

    it('nothing waiting: one column at every width and no rail', () => {
        pending([]);
        h.finances.treasuryReadyOps = { ops: [], total: 0 };
        render(<DeskPage shell={shell()} />);
        expect(screen.getByTestId('desk-clear')).toBeInTheDocument();
        const { frame, rail } = parts();
        expect(rail).toBeNull();
        for (const w of PAGES) expect(winning(frame, at(w), /^grid-cols-/), `at ${w}px`).toBe('grid-cols-1');
    });

    it('the rail\'s blocks in their order: stacked beside the bands and on a phone, one row under the bands from 48rem', () => {
        render(<DeskPage shell={shell()} />);
        const { blocks } = parts();
        expect([...blocks.children].map((s) => s.getAttribute('aria-labelledby'))).toEqual(['desk-check', 'desk-if', 'desk-ageing']);
        for (const w of PAGES) {
            const row = w >= 768 && w < RAIL_BESIDE;
            expect(winning(blocks, at(w), /^(flex|grid)$/), `at ${w}px`).toBe(row ? 'grid' : 'flex');
            if (row) expect(utilitiesAt(blocks, at(w))).toEqual(expect.arrayContaining(['grid-flow-col', 'auto-cols-fr', 'divide-x']));
        }
    });

    it('beside the bands the rail holds its place while they scroll, on a screen tall enough to show it whole', () => {
        render(<DeskPage shell={shell()} />);
        const { blocks } = parts();
        for (const w of PAGES) {
            for (const vh of [700, 799, 800, 1200]) {
                expect(winning(blocks, at(w, vh), /^(static|sticky|relative|fixed|absolute)$/), `at ${w}px by ${vh}px`).toBe(w >= RAIL_BESIDE && vh >= 800 ? 'sticky' : undefined);
            }
        }
        expect(blocks).toHaveClass('top-0');
    });

    it('a selection\'s Held move rides its Confirm exactly where the rail is not beside the bands', () => {
        render(<DeskPage shell={shell()} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select every deposits row' }));
        const moves = screen.getAllByTestId('desk-held-move');
        expect(moves.length).toBeGreaterThan(0);
        for (const w of PAGES) {
            for (const m of moves) expect(shownAt(m, at(w)), `at ${w}px`).toBe(w < RAIL_BESIDE);
        }
        expect(screen.getByTestId('desk-if')).toHaveTextContent('If you confirm 2');
    });
});

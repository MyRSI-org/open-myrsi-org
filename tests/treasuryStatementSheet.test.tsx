import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, render as rtlRender, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } from '../components/shared/ui/surface/memberChipRoster';
import type { FinanceChecks, FinanceCheckAlt, TreasuryStatement } from '../lib/treasuryStatements';
import { correctionFitsNowhere, refusedInWords } from '../components/views/finances/treasury/statementWords';

// =============================================================================
// The statement sheet through the real Finances shell and Treasury.
// =============================================================================

const STATEMENT_ID = 'abcdef01-2345-4678-89ab-cdef01234567';
const h = vi.hoisted(() => ({
    perms: [] as string[],
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    nav: { page: 'treasury', statement: null as string | null },
    open: vi.fn(),
    toast: vi.fn(),
    fmt: Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `d(${s})`, time: (s?: string | null) => `t(${s})`, prefs: {} }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ financePage: h.nav.page, financeEntry: null, financeStatement: h.nav.statement, openFinances: h.open, replaceFinances: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: false }), useJumpTo: () => () => {} }));

const account = { id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 9_240_000, isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const FINANCES = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => FINANCES.value }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const FinancesView = (await import('../components/views/finances/FinancesView')).default;

const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const position = {
    held: ok({ total: 9_240_000, accounts: [{ id: 1, name: 'General', type: 'general', gameHandle: 'LYRAR_BANK', balance: 9_240_000, isActive: true }] }),
    committed: ok({ total: 0, lines: [] }), available: ok(9_240_000), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }),
    whereItWent: ok({ since: '2026-08-16T00:00:00Z', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }),
};
const LAST = { handleKey: 'lyrar_bank', id: STATEMENT_ID, filedAt: '2026-09-12T10:00:00Z', difference: 0, closedAt: null };
const alt = (over: Partial<FinanceCheckAlt> = {}): FinanceCheckAlt => ({
    handle: 'LYRAR_BANK', handleKey: 'lyrar_bank',
    accounts: [{ id: 1, name: 'General', type: 'general', isActive: true, balance: 9_240_000 }],
    ledgerTotal: 9_240_000, waiting: { entries: 0, moneyIn: 0, moneyOut: 0 }, last: LAST, ...over,
});
const row = (over: Partial<TreasuryStatement> = {}): TreasuryStatement => ({
    id: STATEMENT_ID, requestId: 'r', gameHandle: 'LYRAR_BANK', accounts: [{ id: 1, balance: 9_240_000 }], entryCount: 1482, ledgerTotal: 9_240_000, typedTotal: 9_185_000, difference: -55_000,
    reason: 'unrecorded_spend', correctionAccountId: 1, correctionEntryId: 'bbbbbbbb-0000-4000-8000-000000000001', filedBy: 3, filedAt: '2026-09-15T10:00:00Z', closedAt: null, closedBy: null, closeNote: null, ...over,
});
let checksBody: FinanceChecks;
let entriesBody: unknown;
let detailBody: unknown;
const checks = (a: FinanceCheckAlt = alt()): FinanceChecks => ({
    alts: ok([a]),
    drift: ok({ verdict: 'unchecked', total: 1, checked: 0, lastCheckedAt: null, accounts: [] }),
    reviews: ok({ count: 0, items: [] }),
});

beforeEach(() => {
    h.perms = ['finance:view', 'finance:manage'];
    h.nav = { page: 'treasury', statement: null };
    h.open.mockReset(); h.toast.mockReset();
    h.rpc.mockReset(); h.rpc.mockImplementation(async () => ({}));
    checksBody = checks();
    entriesBody = { handleKey: 'lyrar_bank', entries: 1482 };
    detailBody = row();
    h.subset.mockReset();
    h.subset.mockImplementation(async (q: string) => {
        if (q === 'finance_position') return position;
        if (q === 'finance_checks') return checksBody;
        if (q.startsWith('finance_alt_entries')) { if (entriesBody instanceof Error) throw entriesBody; return entriesBody; }
        if (q.startsWith('finance_statement_detail')) { if (detailBody instanceof Error) throw detailBody; return detailBody; }
        return null;
    });
    FINANCES.value = {
        financesOverview: { accounts: [account], totalBalance: 0, pendingDepositsCount: 0, pendingDepositsAmount: 0, pendingWithdrawalsCount: 0, pendingWithdrawalsAmount: 0, thirtyDayNet: 0, recentEntries: [] },
        treasuryAccounts: [account], treasuryLedger: [], treasuryPending: { entries: [], total: 0 }, treasuryReceivables: { entries: [], total: 0 }, treasuryReadyOps: { ops: [], total: 0 },
        refreshFinances: vi.fn(async () => undefined),
    };
});
afterEach(cleanup);

const ROSTER = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[3, { id: 3, name: 'Ander Kraus' }], [4, { id: 4, name: 'Teodor Vance' }]]) } as unknown as typeof EMPTY_MEMBER_CHIP_ROSTER;
const view = async () => {
    render(<MemberChipRosterContext value={ROSTER}><FinancesView /></MemberChipRosterContext>);
    await waitFor(() => expect(document.querySelector('[data-real-account-alt], [data-fin-unavailable]')).not.toBeNull());
};
const openFile = async () => {
    await view();
    fireEvent.click(await screen.findByTestId('file-statement'));
    return screen.findByTestId('statement-sheet');
};
const type = (figure: string) => fireEvent.change(screen.getByTestId('statement-typed'), { target: { value: figure } });
const file = () => fireEvent.click(screen.getByRole('button', { name: 'File the statement' }));
const fileCall = () => h.rpc.mock.calls.filter((c) => c[0] === 'finance:file_statement').map((c) => c[1] as Record<string, unknown>);
const RADIOS = () => screen.queryAllByRole('radio');

describe('on the Treasury, per alt', () => {
    it('a treasurer files; finance:view alone sees the last statement, opens it, and is offered no File', async () => {
        await view();
        expect(screen.getByRole('button', { name: 'File a statement for LYRAR_BANK' })).toBeInTheDocument();
        cleanup();
        h.perms = ['finance:view'];
        await view();
        await waitFor(() => expect(document.querySelector('[data-last-statement]')).not.toBeNull());
        expect(screen.queryByRole('button', { name: /File a statement/ })).toBeNull();
        const line = document.querySelector('[data-last-statement]') as HTMLElement;
        expect(line).toHaveTextContent('Last statement d(2026-09-12T10:00:00Z)');
        expect(line).toHaveTextContent(/Agreed to the\s*aUEC/);
        fireEvent.click(line);
        expect(h.open).toHaveBeenCalledWith('treasury', null, null, undefined, STATEMENT_ID);
    });

    it('its last statement in words: agreed, corrected and signed, or none yet', async () => {
        checksBody = checks(alt({ last: { ...LAST, filedAt: '2026-09-15T10:00:00Z', difference: -55_000, closedAt: '2026-09-16T10:00:00Z' } }));
        await view();
        await waitFor(() => expect(document.querySelector('[data-last-statement]')).toHaveTextContent('Corrected −55,000'));
        cleanup();
        checksBody = checks(alt({ last: null }));
        await view();
        await waitFor(() => expect(document.querySelector('[data-last-statement]')).toHaveTextContent('No statement yet'));
    });

    it('an account naming no alt says so; a checks read that failed says that, never "no statement yet"', async () => {
        FINANCES.value = { ...FINANCES.value, treasuryAccounts: [account, { ...account, id: 2, name: 'Spare', gameHandle: null }] };
        await view();
        expect(within(document.querySelector('[data-real-account]') as HTMLElement).getByText('Not named')).toBeInTheDocument();
        cleanup();
        checksBody = { ...checks(), alts: { state: 'unavailable' } };
        await view();
        const rail = document.querySelector('[data-real-account]') as HTMLElement;
        await within(rail).findByText("Couldn't read the statements.");
        expect(rail).not.toHaveTextContent('No statement yet');
        expect(screen.queryByTestId('file-statement')).toBeNull();
    });
});

describe('filing', () => {
    it('agreeing: no reasons, no picker, no correction sentence; the row alone is filed with the figures the sheet showed', async () => {
        checksBody = checks(alt({ accounts: [{ id: 1, name: 'General', type: 'general', isActive: true, balance: 5_000_000 }, { id: 2, name: 'Reserve', type: 'reserve', isActive: true, balance: 4_240_000 }] }));
        await openFile();
        type('9,240,000');
        expect(screen.getByTestId('statement-unexplained')).toHaveTextContent('Agrees with the ledger');
        expect(RADIOS()).toHaveLength(0);
        expect(screen.queryByTestId('statement-account')).toBeNull();
        expect(screen.queryByTestId('statement-writes')).toBeNull();
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(1));
        const [body] = fileCall();
        expect(body).toMatchObject({ handle: 'LYRAR_BANK', ledgerTotal: 9_240_000, typed: 9_240_000 });
        expect(body).not.toHaveProperty('reason');
        expect(body).not.toHaveProperty('note');
        expect(body).not.toHaveProperty('accountId');
    });

    it('disagreeing: the four reasons and a note; signed three ways with its share; refused locally without a reason; then the word and the note are sent', async () => {
        await openFile();
        type('9185000');
        expect(screen.getByTestId('statement-typed')).toHaveValue('9,185,000');
        const unexplained = screen.getByTestId('statement-unexplained');
        expect(unexplained).toHaveTextContent('−55,000');
        expect(unexplained).toHaveTextContent('OUT');
        expect(unexplained).toHaveTextContent('0.6% of the balance');
        expect(RADIOS().map((r) => r.closest('label')?.textContent)).toEqual([
            'Someone spent from the alt without recording it', 'A deposit was confirmed that never actually arrived', 'A game wipe or patch reset the alt', "We don't know",
        ]);
        expect(screen.getByTestId('statement-writes')).toHaveTextContent(/^Writes one adjustment of .*−55,000 in the correction category, signed and dated, and files the statement\.$/);
        file();
        expect(await screen.findByText('Pick why the alt holds something else.')).toBeInTheDocument();
        expect(fileCall()).toHaveLength(0);
        fireEvent.click(screen.getByRole('radio', { name: "We don't know" }));
        fireEvent.change(screen.getByTestId('statement-note'), { target: { value: ' Fuel for the Halo run ' } });
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(1));
        expect(fileCall()[0]).toMatchObject({ handle: 'LYRAR_BANK', ledgerTotal: 9_240_000, typed: 9_185_000, reason: 'unknown', note: 'Fuel for the Halo run' });
        expect(fileCall()[0]).not.toHaveProperty('accountId');
    });

    it('one active account: no picker, and the server takes it', async () => {
        await openFile();
        type('8000000');
        expect(screen.getByRole('radio', { name: "We don't know" })).toBeInTheDocument();
        expect(screen.queryByTestId('statement-account')).toBeNull();
    });

    it('the permission withdrawn while the sheet is open: the sheet goes (hidden, never greyed)', async () => {
        const tree = () => <MemberChipRosterContext value={ROSTER}><FinancesView /></MemberChipRosterContext>;
        const { rerender } = render(tree());
        fireEvent.click(await screen.findByTestId('file-statement'));
        await screen.findByTestId('statement-sheet');
        h.perms = ['finance:view'];
        rerender(tree());
        await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
    });

    it('a note past its bound is refused, never cut', async () => {
        await openFile();
        type('8000000');
        fireEvent.click(screen.getByRole('radio', { name: "We don't know" }));
        fireEvent.change(screen.getByTestId('statement-note'), { target: { value: 'x'.repeat(600) } });
        file();
        expect(await screen.findByText(/Keep the note to \d+ characters\./)).toBeInTheDocument();
        expect(fileCall()).toHaveLength(0);
    });

    it('the account picker only for an alt with several active accounts, its General first, and the choice is sent', async () => {
        checksBody = checks(alt({ accounts: [
            { id: 2, name: 'Reserve', type: 'reserve', isActive: true, balance: 4_000_000 },
            { id: 1, name: 'General', type: 'general', isActive: true, balance: 5_000_000 },
            { id: 9, name: 'Old', type: 'project', isActive: false, balance: 240_000 },
        ] }));
        await openFile();
        type('8000000');
        const picker = screen.getByTestId('statement-account') as HTMLSelectElement;
        expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['General · 5,000,000', 'Reserve · 4,000,000']);
        fireEvent.click(screen.getByRole('radio', { name: "We don't know" }));
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(1));
        expect(fileCall()[0].accountId).toBe(1);
        cleanup();
        h.rpc.mockClear();
        await openFile();
        type('8000000');
        fireEvent.change(screen.getByTestId('statement-account'), { target: { value: '2' } });
        fireEvent.click(screen.getByRole('radio', { name: "We don't know" }));
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(1));
        expect(fileCall()[0].accountId).toBe(2);
    });

    it('what waits on the desk: the line always; a disagreement refused with no File; an agreeing statement still files', async () => {
        h.perms = ['finance:view', 'finance:manage', 'finance:approve'];
        checksBody = checks(alt({ waiting: { entries: 3, moneyIn: 12_000, moneyOut: 55_000 } }));
        await openFile();
        expect(screen.getByTestId('statement-waiting')).toHaveTextContent(/^3 waiting on the desk:.*\+12,000\/.*−55,000$/);
        type('9185000');
        expect(screen.getByText("Clear what's waiting on the desk first.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'File the statement' })).toBeNull();
        expect(RADIOS()).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: 'Open the desk' }));
        expect(h.open).toHaveBeenCalledWith('desk', null);
        cleanup();
        await openFile();
        type('9,240,000');
        expect(screen.getByRole('button', { name: 'File the statement' })).toBeInTheDocument();
        expect(screen.queryByText("Clear what's waiting on the desk first.")).toBeNull();
    });

    it("the desk's link only for a finance:approve holder", async () => {
        checksBody = checks(alt({ waiting: { entries: 1, moneyIn: 12_000, moneyOut: 0 } }));
        await openFile();
        type('9185000');
        expect(screen.getByText("Clear what's waiting on the desk first.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open the desk' })).toBeNull();
    });

    it("an alt's first statement says what it can't tell; a later one does not", async () => {
        checksBody = checks(alt({ last: null }));
        await openFile();
        expect(screen.getByTestId('statement-first')).toHaveTextContent("First statement for this alt. It checks what the alt holds today; it can't tell what happened before.");
        cleanup();
        checksBody = checks();
        await openFile();
        expect(screen.queryByTestId('statement-first')).toBeNull();
    });

    it('The ledger says: its booked entries, read as the sheet opens; a count that failed says so, never 0', async () => {
        await openFile();
        expect(await screen.findByText('1,482 booked entries')).toBeInTheDocument();
        expect(h.subset).toHaveBeenCalledWith('finance_alt_entries&handle=LYRAR_BANK');
        cleanup();
        entriesBody = new Error('down');
        await openFile();
        expect(await screen.findByText('Entries not counted')).toBeInTheDocument();
    });

    it('a 409 in words, nothing closed: the figures are read again, the new one drawn, and the same request id is filed again', async () => {
        h.rpc.mockImplementationOnce(async () => {
            checksBody = checks(alt({ ledgerTotal: 9_300_000 }));
            throw Object.assign(new Error('The ledger moved since you opened this. Check the figure again. (ref: abc)'), { code: 'STATEMENT_LEDGER_MOVED', status: 409 });
        });
        await openFile();
        type('9,240,000');
        file();
        const refusal = await screen.findByTestId('statement-refusal');
        expect(refusal).toHaveTextContent('The ledger moved since you opened this. Check the figure again.');
        expect(refusal).not.toHaveTextContent('ref:');
        await waitFor(() => expect(screen.getByTestId('statement-ledger')).toHaveTextContent('9,300,000'));
        // The figure the officer typed is now a disagreement with the figure read again.
        expect(screen.getByTestId('statement-unexplained')).toHaveTextContent('−60,000');
        fireEvent.click(screen.getByRole('radio', { name: "We don't know" }));
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(2));
        expect(fileCall()[1].ledgerTotal).toBe(9_300_000);
        expect(fileCall()[1].requestId).toBe(fileCall()[0].requestId);
        expect(h.toast).toHaveBeenCalledTimes(1);
    });

    describe('no answer: a dropped connection or a 5xx says nothing about the commit', () => {
        const NEW_ID = 'abcdef01-2345-4678-89ab-cdef01234568';
        const CALL = async () => {
            await openFile();
            type('9185000');
            fireEvent.click(RADIOS()[0]);
        };

        it.each([
            ['a dropped connection', () => new Error('Failed to fetch')],
            ['a 502', () => Object.assign(new Error('RPC action finance:file_statement failed: HTTP 502'), { status: 502 })],
            ['a 500 after the commit', () => Object.assign(new Error('An internal server error occurred.'), { status: 500 })],
        ])('%s, and the re-read finds the statement: it says it was filed, offers no second File, and Done refreshes', async (_what, failure) => {
            await CALL();
            h.rpc.mockImplementationOnce(async () => {
                checksBody = checks(alt({ ledgerTotal: 9_185_000, last: { ...LAST, id: NEW_ID, filedAt: '2026-09-15T10:00:00Z', difference: -55_000 }, accounts: [{ id: 1, name: 'General', type: 'general', isActive: true, balance: 9_185_000 }] }));
                throw failure();
            });
            file();
            const filed = await screen.findByTestId('statement-filed-after-all');
            expect(filed).toHaveTextContent('Statement filed');
            expect(filed).toHaveTextContent('Corrected −55,000');
            expect(screen.queryByText('Not filed')).toBeNull();
            expect(screen.queryByRole('button', { name: 'File the statement' })).toBeNull();
            expect(screen.queryByTestId('statement-typed')).toBeNull();
            const before = h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length;
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
            await waitFor(() => expect(h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length).toBeGreaterThan(before));
            expect(fileCall()).toHaveLength(1);
        });

        it("an alt's first statement, filed with the answer lost: the same", async () => {
            checksBody = checks(alt({ last: null }));
            await openFile();
            type('9,240,000');
            h.rpc.mockImplementationOnce(async () => {
                checksBody = checks(alt({ last: { ...LAST, id: NEW_ID } }));
                throw new Error('Failed to fetch');
            });
            file();
            expect(await screen.findByTestId('statement-filed-after-all')).toHaveTextContent('Agreed to the aUEC');
        });

        it('the re-read finds nothing new: it says it could not tell, in its own words, and File again sends the same request', async () => {
            await CALL();
            h.rpc.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
            file();
            const told = await screen.findByTestId('statement-no-answer');
            expect(told).toHaveTextContent("Couldn't tell if it was filed");
            expect(screen.queryByText('Not filed')).toBeNull();
            expect(screen.queryByText(/Failed to fetch/)).toBeNull();
            file();
            await waitFor(() => expect(fileCall()).toHaveLength(2));
            expect(fileCall()[1]).toEqual(fileCall()[0]);
            await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
            expect(h.toast).toHaveBeenCalledTimes(1);
        });

        it('the re-read fails too: it still could not tell, and the typing stays', async () => {
            await CALL();
            h.rpc.mockImplementationOnce(async () => {
                h.subset.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
                throw new Error('Failed to fetch');
            });
            file();
            expect(await screen.findByTestId('statement-no-answer')).toBeInTheDocument();
            expect(screen.queryByText('Not filed')).toBeNull();
            expect((screen.getByTestId('statement-typed') as HTMLInputElement).value).toBe('9,185,000');
            expect(screen.getByRole('button', { name: 'File the statement' })).toBeInTheDocument();
        });

        it('nothing is said until the re-read is in, and File answers as soon as it is said', async () => {
            await CALL();
            let release = () => {};
            const reread = vi.fn();
            h.rpc.mockImplementationOnce(async () => {
                const gate = new Promise<void>((r) => { release = r; });
                h.subset.mockImplementationOnce(async () => { reread(); await gate; return checksBody; });
                throw new Error('Failed to fetch');
            });
            file();
            await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
            expect(screen.queryByTestId('statement-no-answer')).toBeNull();
            expect(screen.queryByText('Not filed')).toBeNull();
            release();
            await screen.findByTestId('statement-no-answer');
            file();
            await waitFor(() => expect(fileCall()).toHaveLength(2));
        });

        it('another statement already on the alt when the sheet opened is not read as this filing', async () => {
            await CALL();
            h.rpc.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
            file();
            await screen.findByTestId('statement-no-answer');
            expect(screen.queryByTestId('statement-filed-after-all')).toBeNull();
        });

        describe('another officer\'s statement is never read as this press', () => {
            const OTHER_ID = 'ffffffff-0000-4000-8000-000000000009';
            const OTHERS_DAY = '2026-09-20T10:00:00Z';
            const OTHERS = { ...LAST, id: OTHER_ID, filedAt: OTHERS_DAY, difference: 0 };
            const THE_500 = async () => { throw Object.assign(new Error('An internal server error occurred.'), { status: 500 }); };
            /** The checks signal, landed: the alt's line on the page behind the sheet shows the head it read. */
            const theyFile = async () => {
                checksBody = checks(alt({ last: OTHERS }));
                act(() => { window.dispatchEvent(new Event('app:realtime:finance-checks')); });
                await waitFor(() => expect(document.querySelector('[data-last-statement]')).toHaveTextContent(`d(${OTHERS_DAY})`));
            };
            const stillCouldNotTell = () => {
                expect(screen.getByTestId('statement-no-answer')).toHaveTextContent("Couldn't tell if it was filed");
                expect(screen.queryByTestId('statement-filed-after-all')).toBeNull();
                expect((screen.getByTestId('statement-typed') as HTMLInputElement).value).toBe('9,185,000');
                expect(screen.getByRole('button', { name: 'File the statement' })).toBeInTheDocument();
            };

            it('filed while the sheet was open, and this File wrote nothing: it could not tell, the figure stays, and pressing again sends the same request', async () => {
                await CALL();
                await theyFile();
                h.rpc.mockImplementationOnce(THE_500);
                file();
                await screen.findByTestId('statement-no-answer');
                stillCouldNotTell();
                file();
                await waitFor(() => expect(fileCall()).toHaveLength(2));
                expect(fileCall()[1].requestId).toBe(fileCall()[0].requestId);
                await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
            });

            it('filed while the sheet was open with the same difference as this press: the head at the press is not this filing', async () => {
                await openFile();
                type('9,240,000');
                await theyFile();
                h.rpc.mockImplementationOnce(THE_500);
                file();
                await screen.findByTestId('statement-no-answer');
                expect(screen.queryByTestId('statement-filed-after-all')).toBeNull();
                expect(screen.getByRole('button', { name: 'File the statement' })).toBeInTheDocument();
            });

            it('landing with the failed press, under another difference: it could not tell', async () => {
                await CALL();
                h.rpc.mockImplementationOnce(async () => {
                    checksBody = checks(alt({ last: OTHERS }));
                    throw Object.assign(new Error('An internal server error occurred.'), { status: 500 });
                });
                file();
                await screen.findByTestId('statement-no-answer');
                await waitFor(() => expect(document.querySelector('[data-last-statement]')).toHaveTextContent(`d(${OTHERS_DAY})`));
                stillCouldNotTell();
            });

            it('filed after "could not tell" is up, under another difference: it stays could not tell', async () => {
                await CALL();
                h.rpc.mockImplementationOnce(THE_500);
                file();
                await screen.findByTestId('statement-no-answer');
                await theyFile();
                stillCouldNotTell();
            });

            it('this press filed after another officer had: the new head with its difference is this filing, whatever the head the sheet opened on', async () => {
                await CALL();
                await theyFile();
                h.rpc.mockImplementationOnce(async () => {
                    checksBody = checks(alt({ ledgerTotal: 9_185_000, last: { ...LAST, id: NEW_ID, filedAt: '2026-09-21T10:00:00Z', difference: -55_000 }, accounts: [{ id: 1, name: 'General', type: 'general', isActive: true, balance: 9_185_000 }] }));
                    throw new Error('Failed to fetch');
                });
                file();
                expect(await screen.findByTestId('statement-filed-after-all')).toHaveTextContent('Corrected −55,000');
            });
        });
    });

    describe('a correction no one account can take', () => {
        const FOUR: FinanceCheckAlt['accounts'] = [
            { id: 1, name: 'General', type: 'general', isActive: true, balance: 5_120_000 },
            { id: 2, name: 'Reserve', type: 'reserve', isActive: true, balance: 4_120_000 },
        ];

        it('a game wipe on an alt with several: told before File, with the way through; no File, no reasons, and Enter passes nothing', async () => {
            checksBody = checks(alt({ accounts: FOUR }));
            const sheet = await openFile();
            // A reason already picked for a smaller figure is no way past it.
            type('8,000,000');
            fireEvent.click(RADIOS()[0]);
            type('0');
            const told = screen.getByTestId('statement-fits-nowhere');
            expect(told).toHaveTextContent('Move the money into one account first.');
            expect(screen.queryByRole('button', { name: 'File the statement' })).toBeNull();
            expect(RADIOS()).toHaveLength(0);
            expect(screen.queryByTestId('statement-writes')).toBeNull();
            fireEvent.submit(sheet.matches('form') ? sheet : sheet.querySelector('form') as HTMLFormElement);
            await act(async () => { await Promise.resolve(); });
            expect(fileCall()).toHaveLength(0);
            fireEvent.click(within(told).getByRole('button', { name: 'Open Accounts & rules' }));
            await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
            expect(h.open).toHaveBeenCalledWith('accounts', null);
        });

        it('a figure one account can take: the reasons and File come back, and the line it would leave at exactly zero files', async () => {
            checksBody = checks(alt({ accounts: FOUR }));
            await openFile();
            type('0');
            expect(screen.getByTestId('statement-fits-nowhere')).toBeInTheDocument();
            type('4,120,000');
            expect(screen.queryByTestId('statement-fits-nowhere')).toBeNull();
            fireEvent.click(RADIOS()[0]);
            fireEvent.change(screen.getByTestId('statement-account'), { target: { value: '1' } });
            file();
            await waitFor(() => expect(fileCall()).toHaveLength(1));
            expect(fileCall()[0].typed).toBe(4_120_000);
        });

        it('what waits on the desk is said first', async () => {
            checksBody = checks(alt({ accounts: FOUR, waiting: { entries: 1, moneyIn: 100, moneyOut: 0 } }));
            await openFile();
            type('0');
            expect(screen.getByTestId('statement-desk-first')).toBeInTheDocument();
            expect(screen.queryByTestId('statement-fits-nowhere')).toBeNull();
        });

        it('a pure rule: every active account short, none active is not this, an exact zero fits', () => {
            const accounts = FOUR;
            expect(correctionFitsNowhere(accounts, -9_240_000)).toBe(true);
            expect(correctionFitsNowhere(accounts, -5_120_001)).toBe(true);
            expect(correctionFitsNowhere(accounts, -5_120_000)).toBe(false);
            expect(correctionFitsNowhere(accounts, 0)).toBe(false);
            expect(correctionFitsNowhere([], -1)).toBe(false);
        });
    });

    it('only a 4xx says the server wrote nothing', () => {
        for (const status of [400, 401, 403, 404, 409, 429]) expect(refusedInWords({ status }), String(status)).toBe(true);
        for (const e of [{ status: 302 }, { status: 500 }, { status: 502 }, { status: 503 }, new Error('Failed to fetch'), { status: '409' }, null, undefined]) expect(refusedInWords(e), JSON.stringify(e)).toBe(false);
    });

    it('filed: told once, the sheet gone, the Treasury and the checks read again; a new opening has a new request id', async () => {
        await openFile();
        type('9,240,000');
        const reads = h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length;
        file();
        await waitFor(() => expect(screen.queryByTestId('statement-sheet')).toBeNull());
        expect(h.toast).toHaveBeenCalledWith('Statement filed', null, '', expect.objectContaining({ variant: 'success' }));
        expect(FINANCES.value.refreshFinances).toHaveBeenCalled();
        await waitFor(() => expect(h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length).toBeGreaterThan(reads));
        fireEvent.click(await screen.findByTestId('file-statement'));
        type('9,240,000');
        file();
        await waitFor(() => expect(fileCall()).toHaveLength(2));
        expect(fileCall()[1].requestId).not.toBe(fileCall()[0].requestId);
    });
});

describe('the review state (the review link, statement=)', () => {
    const openReview = async () => {
        h.nav = { page: 'treasury', statement: STATEMENT_ID };
        await view();
        return screen.findByTestId('statement-review');
    };

    it('the figures as they stood, the typed figure\'s signed line with the chip, the reason, the correction one press away', async () => {
        await openReview();
        const typedBy = await screen.findByTestId('statement-typed-by');
        expect(typedBy).toHaveTextContent('Typed by');
        expect(typedBy).toHaveTextContent('Ander Kraus');
        expect(typedBy).toHaveTextContent('d(2026-09-15T10:00:00Z)');
        expect(typedBy.querySelector('[data-member-chip]')).not.toBeNull();
        expect(screen.getByText('1,482 booked entries')).toBeInTheDocument();
        expect(screen.getByTestId('statement-unexplained')).toHaveTextContent('−55,000');
        expect(screen.getByTestId('statement-reason-read')).toHaveTextContent('Someone spent from the alt without recording it');
        fireEvent.click(screen.getByRole('button', { name: /Open the correction/ }));
        expect(h.open).toHaveBeenCalledWith('ledger', 'bbbbbbbb-0000-4000-8000-000000000001');
    });

    it('the "Why" card head wears the accent', async () => {
        await openReview();
        expect(await screen.findByRole('heading', { name: 'Why' })).toHaveClass('text-accent');
    });

    it('a filer gone from the roster reads as a former member, never a lone mark', async () => {
        detailBody = row({ filedBy: 777 });
        await openReview();
        expect(await screen.findByTestId('statement-typed-by')).toHaveTextContent('Typed by a former member');
    });

    it('Close with a note, for finance:manage: an empty note refused locally, then the note sent and the sheet closed', async () => {
        await openReview();
        const close = await screen.findByRole('button', { name: 'Close the review' });
        fireEvent.click(close);
        expect(await screen.findByText('Say what was found.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(screen.getByTestId('statement-close-note'), { target: { value: ' Fuel for the Halo run. ' } });
        fireEvent.click(close);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:close_statement', { statementId: STATEMENT_ID, note: 'Fuel for the Halo run.' }));
        await waitFor(() => expect(h.open).toHaveBeenCalledWith('treasury', null, null, undefined, null));
    });

    it('finance:view alone reads it and is offered no Close and no note', async () => {
        h.perms = ['finance:view'];
        await openReview();
        await screen.findByTestId('statement-typed-by');
        expect(screen.queryByRole('button', { name: 'Close the review' })).toBeNull();
        expect(screen.queryByTestId('statement-close-note')).toBeNull();
    });

    it('a review already closed names who closed it and what they found, and offers no Close; an agreeing statement owes no review', async () => {
        detailBody = row({ closedAt: '2026-09-16T10:00:00Z', closedBy: 4, closeNote: 'Told the crew to log it.' });
        await openReview();
        const closed = await screen.findByTestId('statement-closed');
        expect(closed).toHaveTextContent('Closed by');
        expect(closed).toHaveTextContent('Teodor Vance');
        expect(closed).toHaveTextContent('Told the crew to log it.');
        expect(screen.queryByRole('button', { name: 'Close the review' })).toBeNull();
        cleanup();
        detailBody = row({ difference: 0, typedTotal: 9_240_000, reason: null, correctionAccountId: null, correctionEntryId: null });
        await openReview();
        await screen.findByTestId('statement-typed-by');
        expect(screen.queryByRole('button', { name: 'Close the review' })).toBeNull();
        expect(screen.queryByText('Why')).toBeNull();
    });

    it("the server's refusal stays in its words and the row is read again", async () => {
        h.rpc.mockImplementationOnce(async () => {
            detailBody = row({ closedAt: '2026-09-16T10:00:00Z', closedBy: 4, closeNote: 'Done.' });
            throw Object.assign(new Error('That review is already closed.'), { code: 'STATEMENT_CLOSED', status: 409 });
        });
        await openReview();
        const close = await screen.findByRole('button', { name: 'Close the review' });
        fireEvent.change(screen.getByTestId('statement-close-note'), { target: { value: 'Checked.' } });
        fireEvent.click(close);
        expect(await screen.findByText('That review is already closed.')).toBeInTheDocument();
        expect(await screen.findByTestId('statement-closed')).toHaveTextContent('Done.');
        expect(screen.getByText('Already closed')).toBeInTheDocument();
        expect(screen.queryByText('Not closed')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Close the review' })).toBeNull();
    });

    it('a refusal with the review still open says Not closed', async () => {
        h.rpc.mockImplementationOnce(async () => { throw Object.assign(new Error('Insufficient permissions'), { status: 403 }); });
        await openReview();
        fireEvent.change(await screen.findByTestId('statement-close-note'), { target: { value: 'Checked.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Close the review' }));
        expect(await screen.findByText('Not closed')).toBeInTheDocument();
        expect(screen.getByText('Insufficient permissions')).toBeInTheDocument();
    });

    describe('no answer: a dropped connection or a 5xx says nothing about the commit', () => {
        const press = async () => {
            await openReview();
            fireEvent.change(await screen.findByTestId('statement-close-note'), { target: { value: 'Checked.' } });
            fireEvent.click(screen.getByRole('button', { name: 'Close the review' }));
        };

        it.each([
            ['a dropped connection', () => new Error('Failed to fetch')],
            ['a 502', () => Object.assign(new Error('RPC action finance:close_statement failed: HTTP 502'), { status: 502 })],
        ])('%s, the review reads closed on the re-read: it says closed, never "Not closed", and Done refreshes the Treasury', async (_what, failure) => {
            h.rpc.mockImplementationOnce(async () => {
                detailBody = row({ closedAt: '2026-09-16T10:00:00Z', closedBy: 3, closeNote: 'Checked.' });
                throw failure();
            });
            await press();
            expect(await screen.findByTestId('statement-closed-after-all')).toHaveTextContent('the review is closed');
            expect(screen.queryByText('Not closed')).toBeNull();
            expect(screen.queryByRole('button', { name: 'Close the review' })).toBeNull();
            const before = h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length;
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            await waitFor(() => expect(h.open).toHaveBeenCalledWith('treasury', null, null, undefined, null));
            await waitFor(() => expect(h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length).toBeGreaterThan(before));
        });

        it('nothing is said until the re-read is in, and Close answers as soon as it is said', async () => {
            let release = () => {};
            const reread = vi.fn();
            h.rpc.mockImplementationOnce(async () => {
                const gate = new Promise<void>((r) => { release = r; });
                h.subset.mockImplementationOnce(async () => { reread(); await gate; return detailBody; });
                throw new Error('Failed to fetch');
            });
            await press();
            await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
            expect(screen.queryByTestId('statement-close-no-answer')).toBeNull();
            release();
            await screen.findByTestId('statement-close-no-answer');
            fireEvent.click(screen.getByRole('button', { name: 'Close the review' }));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2));
        });

        it('still open on the re-read: it says it could not tell, shows no raw words, and Close is still there', async () => {
            h.rpc.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
            await press();
            expect(await screen.findByTestId('statement-close-no-answer')).toHaveTextContent("Couldn't tell if it closed");
            expect(screen.queryByText('Not closed')).toBeNull();
            expect(screen.queryByText(/Failed to fetch/)).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Close the review' }));
            await waitFor(() => expect(h.open).toHaveBeenCalledWith('treasury', null, null, undefined, null));
        });
    });

    it('a statement that could not be read says so, with no figure', async () => {
        detailBody = new Error('Not found');
        await openReview();
        expect(await screen.findByText("Couldn't read this statement.")).toBeInTheDocument();
        expect(screen.queryByTestId('statement-unexplained')).toBeNull();
    });
});

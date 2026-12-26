import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { LedgerEntry, TreasuryAccount } from '../types';
import { parseAddress, formatAddress } from '../lib/addressable';

// =============================================================================
// The ledger search on the client: one field leading the Ledger's filter bar, sent a moment after typing stops and
// carried in the address as `q=` (a replace), the export taking it, and the words for an empty or partial answer. The
// server's rules are pinned in tests/ledgerSearch.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: ['finance:view'] as string[],
    search: null as string | null,
    setSearch: vi.fn(),
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    toast: vi.fn(),
    // One object for the whole run: the shell keys its reads on these arrays, so a new one each render would re-read.
    finances: null as unknown as Record<string, unknown>,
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
    useNavigation: () => ({
        financePage: 'ledger', financeEntry: null, financeWho: null, financeSearch: h.search, setFinanceSearch: h.setSearch,
        openFinances: vi.fn(), replaceFinances: vi.fn(), viewOperationDetails: vi.fn(),
    }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const account: TreasuryAccount = {
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 5_000_000,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
h.finances = {
    financesOverview: null, treasuryAccounts: [account], treasuryLedger: [],
    treasuryPending: { entries: [], total: 0 }, treasuryReceivables: { entries: [], total: 0 }, treasuryReadyOps: { ops: [], total: 0 },
    refreshFinances: async () => undefined,
};
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.finances }));

const FinancesView = (await import('../components/views/finances/FinancesView')).default;

const entry = (n: number, memo: string): LedgerEntry => ({
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, organizationId: 'org-1', accountId: 1, entryType: 'deposit', amount: 1000, status: 'confirmed',
    memo, counterpartyUserId: null, counterpartyText: null, category: null, source: null, sourceId: null, operationUuid: null, relatedInventoryId: null,
    relatedEntryId: null, transferGroupId: null, createdByUserId: 1, approvedByUserId: null, approvedAt: null, notes: memo,
    createdAt: '2026-09-14T12:00:00.000Z', updatedAt: '2026-09-14T12:00:00.000Z',
});
const pageOf = (entries: LedgerEntry[], search?: { q: string; partial: boolean; everything: boolean; gaps?: string[] }) => ({ entries, total: entries.length, next: null, partners: [], order: 'created', ...(search ? { search } : {}) });
let answer: (q: string) => unknown;

beforeEach(() => {
    h.perms = ['finance:view'];
    h.search = null;
    h.setSearch.mockReset();
    h.rpc.mockReset();
    h.toast.mockReset();
    answer = (q) => {
        const term = new URLSearchParams(q.replace(/^finance_ledger&?/, '')).get('q');
        return term ? pageOf([entry(2, `XYZ ${term}`)], { q: term, partial: false, everything: false }) : pageOf([entry(1, 'Dues'), entry(2, 'XYZ-12')]);
    };
    h.subset.mockReset();
    h.subset.mockImplementation(async (q: string) => {
        if (q === 'finance_position') return { held: { state: 'unavailable' } };
        if (q.startsWith('finance_ledger_detail')) return null;
        if (q.startsWith('finance_ledger')) return answer(q);
        return null;
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const ledgerReads = () => h.subset.mock.calls.map(([q]) => String(q)).filter((q) => q.startsWith('finance_ledger') && !q.startsWith('finance_ledger_detail'));
const field = () => screen.getByRole('searchbox', { name: 'Search reference, memo or member' });
const open = async () => {
    render(<FinancesView />);
    await waitFor(() => expect(document.querySelector('nav[aria-label="Ledger pages"], [data-testid="ledger-empty"]')).not.toBeNull());
};

describe('the search field', () => {
    it('leads the Ledger\'s filter bar, before every facet', async () => {
        await open();
        const bar = screen.getByRole('search', { name: 'Filter the ledger' });
        const controls = bar.querySelectorAll('input, button');
        expect(controls[0]).toBe(field());
        expect(within(bar).getByRole('button', { name: 'Account Any' })).toBeInTheDocument();
        // Short enough for a phone's field and the kit's 256px; the server's bound stops the typing.
        expect(field()).toHaveAttribute('placeholder', 'Reference, memo or member');
        expect(field()).toHaveAttribute('maxlength', '80');
    });

    it('is sent once typing stops, in the address as a replace, and the page reads with it', async () => {
        await open();
        const searched = () => ledgerReads().filter((q) => q.includes('q='));
        fireEvent.change(field(), { target: { value: 'XYZ' } });
        fireEvent.change(field(), { target: { value: 'XYZ-12' } });
        // Nothing is read while the reader is still typing.
        expect(searched()).toEqual([]);
        await waitFor(() => expect(ledgerReads().at(-1)).toBe('finance_ledger&q=XYZ-12&limit=25'));
        expect(ledgerReads().filter((q) => q.includes('q=XYZ&'))).toEqual([]);
        expect(h.setSearch).toHaveBeenLastCalledWith('XYZ-12');
    });

    it('a search the address holds is the page\'s on arrival', async () => {
        h.search = 'DUES';
        await open();
        expect(field()).toHaveValue('DUES');
        expect(ledgerReads()[0]).toBe('finance_ledger&q=DUES&limit=25');
        expect(h.setSearch).not.toHaveBeenCalled();
    });

    it('past 80 characters it says why and is not sent', async () => {
        await open();
        fireEvent.change(field(), { target: { value: 'x'.repeat(81) } });
        expect(screen.getByRole('alert')).toHaveTextContent('Keep the search to 80 characters.');
        // The refusal is the field's: marked invalid and described by the line that says why.
        expect(field()).toHaveAttribute('aria-invalid', 'true');
        expect(field().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
        await new Promise((r) => setTimeout(r, 400));
        expect(ledgerReads().some((q) => q.includes('q='))).toBe(false);
        expect(h.setSearch).not.toHaveBeenCalled();
    });

    it('Clear all clears the search with the facets, at once', async () => {
        h.search = 'XYZ';
        await open();
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(field()).toHaveValue('');
        expect(h.setSearch).toHaveBeenLastCalledWith(null);
        await waitFor(() => expect(ledgerReads().at(-1)).toBe('finance_ledger&limit=25'));
    });
});

describe('the answer in words', () => {
    it('nothing found names the text, the same words for everyone, and Clear the search keeps the facets', async () => {
        for (const everything of [false, true]) {
            h.search = 'zzz';
            h.perms = everything ? ['finance:view', 'finance:approve'] : ['finance:view'];
            answer = (q) => (q.includes('q=') ? pageOf([], { q: 'zzz', partial: false, everything }) : pageOf([entry(1, 'Dues')]));
            await open();
            const empty = await screen.findByTestId('ledger-empty');
            expect(screen.getByTestId('ledger-search-empty')).toHaveTextContent(/^No entries match “zzz”\.$/);
            expect(empty.textContent).not.toMatch(/—|you can see/);
            fireEvent.click(within(empty).getByRole('button', { name: 'Clear the search' }));
            expect(h.setSearch).toHaveBeenLastCalledWith(null);
            await waitFor(() => expect(ledgerReads().at(-1)).toBe('finance_ledger&limit=25'));
            cleanup();
        }
    });

    it('a partial search says so once, never a confident "nothing"', async () => {
        h.search = 'zzz';
        answer = () => pageOf([], { q: 'zzz', partial: true, everything: false });
        await open();
        expect(await screen.findByTestId('ledger-search-empty')).toHaveTextContent('No entries match “zzz”. Some entries could not be searched.');
        cleanup();
        answer = () => pageOf([entry(5, 'zzz one')], { q: 'zzz', partial: true, everything: false });
        await open();
        expect(screen.getAllByText('Some entries could not be searched.')).toHaveLength(1);
        expect(screen.getByTestId('ledger-search-partial')).toBeInTheDocument();
        // The footer counts what was found, never "N entries" as if it were the whole answer.
        expect(screen.getByRole('navigation', { name: 'Ledger pages' })).toHaveTextContent('1 found');
    });

    it('a partial search names its next step: a longer search, or Try again after a failed read', async () => {
        h.search = 'zz';
        answer = () => pageOf([entry(5, 'zz one')], { q: 'zz', partial: true, everything: false, gaps: ['names'] });
        await open();
        expect(await screen.findByTestId('ledger-search-partial')).toHaveTextContent('Some entries could not be searched. Try a longer search.');
        expect(within(screen.getByTestId('ledger-search-partial')).queryByRole('button', { name: 'Try again' })).toBeNull();
        cleanup();
        answer = () => pageOf([entry(5, 'zz one')], { q: 'zz', partial: true, everything: false, gaps: ['reads'] });
        await open();
        const band = await screen.findByTestId('ledger-search-partial');
        expect(band).toHaveTextContent('Some entries could not be searched just now.');
        const before = ledgerReads().length;
        fireEvent.click(within(band).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(ledgerReads().length).toBeGreaterThan(before));
        expect(ledgerReads().at(-1)).toBe('finance_ledger&q=zz&limit=25');
    });

    it('marks the searched text where a row shows it, and nowhere else', async () => {
        h.search = 'xyz';
        answer = () => pageOf([entry(2, 'XYZ-12 dues')], { q: 'xyz', partial: false, everything: false });
        await open();
        await screen.findAllByTestId('ledger-title');
        const marks = [...document.querySelectorAll('mark[data-search-hit]')].map((m) => m.textContent);
        expect(marks.length).toBeGreaterThan(0);
        expect(new Set(marks)).toEqual(new Set(['XYZ']));
        cleanup();
        h.search = null;
        answer = () => pageOf([entry(2, 'XYZ-12 dues')]);
        await open();
        await screen.findAllByTestId('ledger-title');
        expect(document.querySelectorAll('mark[data-search-hit]')).toHaveLength(0);
    });

    it('with an account and Booked set, says the search is what turned the balance column off', async () => {
        h.search = 'XYZ';
        await open();
        const bar = screen.getByRole('search', { name: 'Filter the ledger' });
        fireEvent.click(within(bar).getByRole('button', { name: 'Account Any' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /General/ }));
        fireEvent.click(within(bar).getByRole('button', { name: /^Status/ }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /Booked/ }));
        expect(await screen.findByTestId('ledger-balance-search-hint')).toHaveTextContent('Clear the search to see the balance after each entry.');
    });
});

describe('"Export this view" takes the search', () => {
    it('the export payload carries it, and a partial file says so', async () => {
        h.search = 'XYZ';
        h.rpc.mockImplementation(async () => ({ csv: 'a\r\n', filename: 'l.csv', truncated: false, partial: true }));
        URL.createObjectURL = vi.fn(() => 'blob:x');
        URL.revokeObjectURL = vi.fn();
        await open();
        await screen.findByRole('button', { name: /Export this view/ });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Export this view/ })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:export_csv', expect.objectContaining({ search: 'XYZ' }));
        expect(h.toast).toHaveBeenCalledWith('Exported', null, '', expect.objectContaining({ description: 'Some entries could not be searched.' }));
    });
});

describe('the address', () => {
    it('carries the search on the ledger page only, as the server would take it', () => {
        const a = parseAddress('?view=finances&page=ledger&q=XYZ%2012');
        expect(a).toMatchObject({ financePage: 'ledger', financeSearch: 'XYZ 12' });
        expect(parseAddress(formatAddress('/', a).replace(/^\//, ''))).toMatchObject({ financePage: 'ledger', financeSearch: 'XYZ 12' });
        expect(parseAddress('?view=finances&page=desk&q=XYZ').financeSearch).toBeUndefined();
        expect(parseAddress(`?view=finances&page=ledger&q=${'x'.repeat(81)}`).financeSearch).toBeUndefined();
        expect(parseAddress('?view=finances&page=ledger&q=%20%20').financeSearch).toBeUndefined();
        expect(formatAddress('/', { view: 'finances', financePage: 'desk', financeSearch: 'XYZ' })).toBe('/?view=finances&page=desk');
        // Every odd character survives the round trip, untouched.
        const odd = 'a,b (c) 50% under_score "q" back\\slash';
        expect(parseAddress(formatAddress('/', { view: 'finances', financePage: 'ledger', financeSearch: odd }).replace(/^\//, '')).financeSearch).toBe(odd);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import type { ContractRow, ShelfRow } from '../lib/marketplaceReads';

// =============================================================================
// Home's Marketplace widget on the v16 reads. The viewer's own live contracts first (`marketplace:contracts { scope:
// 'mine', band: 'live' }`, which needs marketplace:contract); with none, or without the permission, the newest listings on
// their shelf (`marketplace:shelf`). v15's `my_contracts` and `browse` are never asked. A read that fails, or answers
// something that is not the read, says so in one line: never an empty widget for "could not tell". A row opens its contract
// or its listing.
// =============================================================================

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(),
    permissions: [] as string[],
    openMarketplace: vi.fn(),
}));
const fmt = Object.assign((s: string) => `t(${s})`, { time: (s: string) => `t(${s})`, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7 }, hasPermission: (p: string) => h.permissions.includes(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: null }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.openMarketplace, setActiveView: vi.fn() }) }));

import MarketplaceWidget from '../components/views/home/widgets/MarketplaceWidget';

const NOW = Date.parse('2026-10-26T12:00:00Z');
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const contract = (over: Partial<ContractRow> & { id: string; title: string }): ContractRow => ({
    reference: 'MKT-00000001', kind: 'sale', status: 'accepted', rail: { status: 'accepted', stages: { total: 1, delivered: 0, received: 0 } },
    standing: { side: 'buyer', asOrg: false }, counterparty: { kind: 'member', memberId: 3 }, quantity: 1, totalUec: 1500,
    proposedAt: '2026-10-20T10:00:00Z', updatedAt: '2026-10-21T10:00:00Z', ...over,
});
const shelfRow = (over: Partial<ShelfRow> & { id: string; title: string }): ShelfRow => ({
    scope: 'own', kind: 'item', listingType: 'sell', seller: { kind: 'member', memberId: 3 }, quantity: 480, priceUec: 88, priceType: 'per_unit',
    totalUec: 42240, categoryId: null, placeId: null, location: 'Port Olisar', tags: [], backed: 'word', barter: false, expiresAt: null,
    createdAt: '2026-10-24T10:00:00Z', ...over,
});

const answer = (contracts: unknown, shelf: unknown) => {
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'marketplace:contracts') { if (contracts instanceof Error) throw contracts; return contracts; }
        if (action === 'marketplace:shelf') { if (shelf instanceof Error) throw shelf; return shelf; }
        throw new Error(`unexpected ${action}`);
    });
};
const page = <T,>(rows: T[]) => ({ rows, next: null, meta: { cap: 5, returned: rows.length, saturated: false, oldestIncludedAt: null } });
const calls = (action: string) => h.rpcAction.mock.calls.filter(([a]) => a === action);
const rows = () => screen.queryAllByTestId('widget-row');
const v15Reads = () => h.rpcAction.mock.calls.filter(([a]) => a === 'marketplace:my_contracts' || a === 'marketplace:browse');
const oneLine = (container: HTMLElement, text: string) => {
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild?.tagName).toBe('P');
    expect(container.firstElementChild).toHaveTextContent(text);
    expect(rows()).toHaveLength(0);
};

beforeEach(() => {
    h.rpcAction.mockReset();
    h.openMarketplace.mockReset();
    h.permissions = [];
});

describe('Home\'s Marketplace widget reads contracts, then the shelf', () => {
    it('live contracts first: ONE contracts read (mine, live), the side, the total and the stage, the registry\'s words; the shelf never asked', async () => {
        h.permissions = ['marketplace:contract'];
        answer(page([
            contract({ id: UUID(1), title: 'Quantanium run', status: 'in_progress', standing: { side: 'seller', asOrg: false }, totalUec: 250000, rail: { status: 'in_progress', stages: { total: 3, delivered: 1, received: 0 } } }),
            contract({ id: UUID(2), title: 'Titanium', status: 'delivered' }),
        ]), page([shelfRow({ id: UUID(9), title: 'Not asked for' })]));
        // The read is held until the wait has drawn: the kit's skeleton shows only after its delay.
        let land!: () => void;
        const held = new Promise<void>((done) => { land = done; });
        const answered = h.rpcAction.getMockImplementation()!;
        h.rpcAction.mockImplementation(async (action: string, payload: unknown) => { await held; return answered(action, payload); });
        render(<MarketplaceWidget size="S" now={NOW} />);
        expect(await screen.findByRole('status', { name: 'Fetching your contracts' })).toBeInTheDocument();
        expect(rows()).toHaveLength(0);
        land();
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(screen.queryByRole('status', { name: 'Fetching your contracts' })).toBeNull();
        expect(calls('marketplace:contracts')).toEqual([['marketplace:contracts', { scope: 'mine', band: 'live', limit: 5 }]]);
        expect(calls('marketplace:shelf')).toHaveLength(0);
        expect(v15Reads()).toHaveLength(0);
        const [run, ti] = rows();
        expect(run).toHaveTextContent('SELLING · 250,000 AUEC · STAGE 2 OF 3');
        expect(within(run).getByText('In progress')).toBeInTheDocument();
        expect(ti).toHaveTextContent('BUYING · 1,500 AUEC');
        expect(within(ti).getByText('Delivered')).toBeInTheDocument();
        fireEvent.click(run);
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'contract', id: UUID(1) } });
    });

    it('nothing live: then ONE shelf read; a row says what backs it (a record in ok, somebody\'s word quiet) and opens its listing', async () => {
        h.permissions = ['marketplace:contract'];
        answer(page([]), page([
            shelfRow({ id: UUID(3), title: 'Quantanium, refined', backed: 'stock', seller: { kind: 'org', own: true } }),
            shelfRow({ id: UUID(4), title: 'Quantanium', backed: 'word', priceUec: 92, totalUec: 8832, quantity: 96 }),
        ]));
        render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(calls('marketplace:shelf')).toEqual([['marketplace:shelf', { limit: 5 }]]);
        expect(v15Reads()).toHaveLength(0);
        const [stock, word] = rows();
        expect(stock).toHaveTextContent('SELLING · 88 EACH · PORT OLISAR');
        expect(within(stock).getByText('STOCK').className).toMatch(/text-ok/);
        expect(within(word).getByText('HIS WORD').className).not.toMatch(/text-ok/);
        fireEvent.click(word);
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'listing', id: UUID(4) } });
    });

    it('without marketplace:contract: the shelf only, the contracts never asked for', async () => {
        answer(page([contract({ id: UUID(1), title: 'Not readable' })]), page([shelfRow({ id: UUID(5), title: 'Open listing' })]));
        render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(rows()).toHaveLength(1));
        expect(calls('marketplace:contracts')).toHaveLength(0);
        expect(screen.queryByText('Not readable')).toBeNull();
    });

    it('nothing live and nothing listed is ONE line that still says when', async () => {
        h.permissions = ['marketplace:contract'];
        answer(page([]), page([]));
        const { container } = render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(screen.getByText(/Nothing is listed\./)).toBeInTheDocument());
        oneLine(container, 'Nothing is listed.');
        expect(container).toHaveTextContent(/AS OF t\(/);
    });

    it('a failed read, or an answer that is not the read, is ONE line saying so, never a confident empty', async () => {
        h.permissions = ['marketplace:contract'];
        answer(new Error('500'), page([]));
        const first = render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(screen.getByText('Your contracts could not be fetched.')).toBeInTheDocument());
        oneLine(first.container, 'Your contracts could not be fetched.');
        expect(calls('marketplace:shelf')).toHaveLength(0);
        first.unmount();

        h.rpcAction.mockReset();
        answer([], page([]));
        const second = render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(screen.getByText('Your contracts could not be fetched.')).toBeInTheDocument());
        second.unmount();

        h.rpcAction.mockReset();
        answer(page([]), new Error('500'));
        const third = render(<MarketplaceWidget size="S" now={NOW} />);
        await waitFor(() => expect(screen.getByText('The listings could not be fetched.')).toBeInTheDocument());
        oneLine(third.container, 'The listings could not be fetched.');
        expect(screen.queryByText(/Nothing is listed/)).toBeNull();
    });
});

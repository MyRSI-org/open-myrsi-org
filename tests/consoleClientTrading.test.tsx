import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within, waitFor } from '@testing-library/react';

// =============================================================================
// The console client record's Trading record card: the same `marketplace:trader_record` read the Marketplace draws, by the
// client's member id, for a viewer holding marketplace:view while the org runs the Marketplace; the server's relatedness gate
// decides (its ONE 404 draws no card) and its Client rule stands (titles and raters only where the read names them). The dial
// never without its count; cancellations a count; a read that failed is Unavailable with Try again, never an empty record.
// =============================================================================

const h = vi.hoisted(() => ({ perms: new Set<string>(), features: {} as Record<string, unknown>, rpc: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

import ClientTradingCard from '../components/views/admin/console/people/ClientTradingCard';
import type { TraderRecordView } from '../lib/marketplaceReads';

const RECORD: TraderRecordView = {
    trader: { kind: 'member', memberId: 44 } as TraderRecordView['trader'],
    record: { rating: { mean: 4.8, count: 31 }, completed: 31, delivered: { delivered: 30, accepted: 31 }, reply: { medianSeconds: 7200, count: 20 }, cancelled: 2 },
    ratings: [
        { id: 1, stars: 5, feedback: 'Loaded in ten minutes, exactly the tonnage advertised.', raterSide: 'buyer', createdAt: '2026-09-14T00:00:00Z', contractKind: 'item', contractTitle: 'Quantanium', raterMemberId: 12 },
        { id: 2, stars: 4, feedback: null, raterSide: 'seller', createdAt: '2026-09-02T00:00:00Z', contractKind: 'item' },
    ],
    next: null,
};
const notFound = () => Object.assign(new Error('That trader is not available.'), { status: 404 });

beforeEach(() => {
    h.perms = new Set(['marketplace:view', 'admin:user:view']);
    h.features = { marketplace: { enabled: true } };
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:trader_record') return RECORD;
        throw new Error(`unexpected ${action}`);
    });
});

describe("the client record's Trading record card", () => {
    it('reads the client\'s record by their member id and draws it: the count beside the mean, the facts, their words', async () => {
        render(<ClientTradingCard clientId={44} />);
        const card = await screen.findByTestId('client-trading');
        expect(h.rpc).toHaveBeenCalledWith('marketplace:trader_record', { memberId: 44 });
        expect(within(card).getByRole('heading', { name: 'Trading record' }).className).toMatch(/\btext-accent\b/);
        expect(card).toHaveTextContent('31 rated contracts');
        expect(card).toHaveTextContent('96%');
        expect(card).toHaveTextContent('Delivered, 30 of 31');
        expect(card).toHaveTextContent('Cancelled');
        const said = within(screen.getByTestId('client-trading-said')).getAllByRole('listitem');
        expect(said[0]).toHaveTextContent('"Loaded in ten minutes, exactly the tonnage advertised."');
        expect(within(said[0]).getByTestId('member-chip')).toHaveTextContent('member 12');
        expect(said[0]).toHaveTextContent('Quantanium');
        // Where the read names no rater and no title (another org's, or a Client's view), neither is drawn.
        expect(said[1]).toHaveTextContent('A seller');
        expect(within(said[1]).queryByTestId('member-chip')).toBeNull();
    });

    it('is not drawn, and nothing is read, without marketplace:view or while the org does not run the Marketplace', () => {
        h.perms = new Set(['admin:user:view']);
        const { unmount } = render(<ClientTradingCard clientId={44} />);
        expect(screen.queryByTestId('client-trading')).toBeNull();
        unmount();
        h.perms = new Set(['marketplace:view']);
        h.features = { marketplace: { enabled: false } };
        render(<ClientTradingCard clientId={44} />);
        expect(screen.queryByTestId('client-trading')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it("a record the server will not show this viewer (its ONE 404) draws no card; any other failure is Unavailable with Try again", async () => {
        h.rpc.mockRejectedValueOnce(notFound());
        const { unmount } = render(<ClientTradingCard clientId={44} />);
        await waitFor(() => expect(screen.queryByTestId('client-trading')).toBeNull());
        expect(h.rpc).toHaveBeenCalledTimes(1);
        unmount();
        h.rpc.mockRejectedValueOnce(new Error('down'));
        render(<ClientTradingCard clientId={44} />);
        expect(await screen.findByTestId('client-trading-unavailable')).toHaveTextContent("Couldn't read the trading record.");
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(await screen.findByTestId('client-trading-said')).toBeInTheDocument();
    });
});

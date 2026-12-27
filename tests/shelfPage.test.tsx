import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { ShelfCounts, ShelfRow } from '../lib/marketplaceReads';

// =============================================================================
// =============================================================================
// The quick row is who is selling, each pill its exact count from the read; a count is drawn only where the read counted
// that list (no seller count while a type is set, no type count while a seller is, no Pager total while both are); Platform
// is offered while the org trades beyond (or the read finds platform rows). A row: the seller the one way each is shown
// (our org's own as the org mark, a member through MemberChip, a member of another org as the guest label, never a name or
// an id), the price as the unit over the total, what backs it as the one badge. Unavailable in words, never a confident
// empty; "Nothing is listed yet." only on a read that succeeded empty.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    openMarketplace: vi.fn(),
    features: { marketplace: { enabled: true, cross_org_visible: false }, finances: { enabled: true } } as Record<string, unknown>,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.openMarketplace }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: 4 }, hasPermission: () => true }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

import ListingsPage from '../components/views/marketplace/listings/ListingsPage';
import { compactPriceWords } from '../components/views/marketplace/shared/marketWords';
import { NO_SHELF_FILTER, sellerOptions, shelfTotal, typeOptions } from '../components/views/marketplace/listings/shelfModel';

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COUNTS: ShelfCounts = { total: 11, own: 9, org: 3, members: 6, allied: 2, platform: 0, sell: 7, buy: 4, offer: 0, request: 0 };
const row = (over: Partial<ShelfRow> & { id: string; title: string }): ShelfRow => ({
    scope: 'own', kind: 'item', listingType: 'sell', seller: { kind: 'member', memberId: 3 }, quantity: 480, priceUec: 88, priceType: 'per_unit',
    totalUec: 42240, categoryId: null, placeId: null, location: 'Port Olisar', tags: [], backed: 'word', barter: false, expiresAt: null,
    createdAt: '2026-10-24T10:00:00Z', ...over,
});
const page = (rows: ShelfRow[], counts: ShelfCounts = COUNTS) => ({ rows, next: null, counts, meta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null } });
const shelfCalls = () => h.rpc.mock.calls.filter(([a]) => a === 'marketplace:shelf').map(([, p]) => p);
const pills = () => within(screen.getByRole('group', { name: 'Seller' })).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim());

const ROWS = [
    row({ id: UUID(1), title: 'Quantanium, refined', seller: { kind: 'org', own: true }, backed: 'stock' }),
    row({ id: UUID(2), title: 'Quantanium', seller: { kind: 'member', memberId: 3 }, priceUec: 92, totalUec: 8832, quantity: 96 }),
    row({ id: UUID(3), title: 'Salvage recovery', scope: 'allied', kind: 'service', listingType: 'offer', quantity: null, priceType: 'negotiable', priceUec: null, totalUec: null, backed: 'service', seller: { kind: 'guest', label: { handle: 'Raven', orgCode: 'ARDNT' } } }),
];

beforeEach(() => {
    h.rpc.mockReset();
    h.openMarketplace.mockReset();
    h.features = { marketplace: { enabled: true, cross_org_visible: false }, finances: { enabled: true } };
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:get_categories') return [];
        if (action === 'marketplace:shelf') return page(ROWS);
        throw new Error(`unexpected ${action}`);
    });
    try { localStorage.clear(); } catch { /* none */ }
});

const mount = async () => {
    const r = render(<ListingsPage creating={false} onCreatingDone={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('listing-row-title')).toHaveLength(3));
    return r;
};

describe('Listings: the read and its quick row', () => {
    it('asks the shelf for page 1 alone, and draws who is selling with each exact count', async () => {
        await mount();
        expect(shelfCalls()).toEqual([{ limit: 25 }]);
        expect(pills()).toEqual(['All 11', 'Org 3', 'Members 6']);
    });

    it('no seller beyond the org is ever offered, whatever the counts say', () => {
        for (const counts of [COUNTS, { ...COUNTS, allied: 2, platform: 4 }, null]) expect(sellerOptions(counts, NO_SHELF_FILTER).map((o) => o.key)).toEqual(['all', 'org', 'members']);
    });

    it('a seller pill asks the read for that seller (the filter in SQL), and its own count stays', async () => {
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Seller' })).getByRole('button', { name: /Members/ })); });
        await waitFor(() => expect(shelfCalls()).toContainEqual({ limit: 25, seller: 'members' }));
    });

    it('a count only where the read counted that list: seller counts while no type is set, type counts while no seller is, a total only for one of the two', () => {
        expect(sellerOptions(COUNTS, NO_SHELF_FILTER).map((o) => o.count)).toEqual([11, 3, 6]);
        expect(sellerOptions(COUNTS, { ...NO_SHELF_FILTER, type: 'sell' }).every((o) => o.count === null)).toBe(true);
        expect(typeOptions(COUNTS, NO_SHELF_FILTER).map((o) => o.count)).toEqual([7, 4, 0, 0]);
        expect(typeOptions(COUNTS, { ...NO_SHELF_FILTER, seller: 'allied' }).every((o) => o.count === undefined)).toBe(true);
        expect(shelfTotal(COUNTS, NO_SHELF_FILTER)).toBe(11);
        expect(shelfTotal(COUNTS, { ...NO_SHELF_FILTER, seller: 'members' })).toBe(6);
        expect(shelfTotal(COUNTS, { ...NO_SHELF_FILTER, type: 'buy' })).toBe(4);
        expect(shelfTotal(COUNTS, { ...NO_SHELF_FILTER, seller: 'members', type: 'buy' })).toBeNull();
        expect(shelfTotal(null, NO_SHELF_FILTER)).toBeNull();
    });
});

describe('Listings: a row', () => {
    it('the seller the one way each is shown: our org as the org mark, a member through MemberChip, another org\'s member as the guest label', async () => {
        await mount();
        const [org, member, guest] = screen.getAllByRole('row').slice(1);
        expect(org.querySelector('[data-actor="org"]')).toHaveTextContent("Jim's Rescue");
        // The Seller column, and the phone row's own line under the title, where that column is not drawn.
        for (const chip of within(member).getAllByTestId('member-chip')) expect(chip).toHaveTextContent('member 3');
        expect(within(member).getByTestId('listing-row-seller')).toHaveTextContent('member 3');
        expect(within(guest).getByTestId('listing-row-seller')).toHaveTextContent('Raven · ARDNT');
        expect(guest.querySelector('[data-trader="guest"]')).toHaveTextContent('Raven · ARDNT');
        expect(guest.querySelector('[data-testid="member-chip"]')).toBeNull();
    });

    it('the unit price over the total; stock and his word never alike; a service with no quantity says so in words', async () => {
        await mount();
        const prices = screen.getAllByTestId('listing-row-price').map((p) => p.textContent);
        expect(prices).toEqual(['88 each42,240 total', '92 each8,832 total', 'Negotiable']);
        const [org, member, guest] = screen.getAllByRole('row').slice(1);
        const backed = (r: HTMLElement) => Array.from(r.querySelectorAll('[data-backed]')).map((b) => `${b.getAttribute('data-backed')}:${b.getAttribute('data-backed-tone')}`);
        expect(backed(org)).toContain('stock:record');
        expect(backed(member)).toContain('word:word');
        expect(backed(guest)).toContain('service:word');
        expect(guest).toHaveTextContent('Not counted');
    });

    it('a row opens its listing', async () => {
        await mount();
        fireEvent.click(screen.getAllByRole('row')[2]);
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'listing', id: UUID(2) } });
    });
});

describe('Listings: Detailed or Compact', () => {
    const rowsView = () => within(screen.getByRole('radiogroup', { name: 'Row density' }));
    const heads = () => screen.getAllByRole('columnheader').map((c) => c.textContent);

    it('opens on Detailed; Compact draws the same rows on one line each, reads nothing again, and is kept for the next visit', async () => {
        const first = await mount();
        expect(rowsView().getByRole('radio', { name: 'Detailed' })).toBeChecked();
        expect(heads()).toEqual(['Listing', 'Seller', 'Quantity', 'Price', 'Location', 'Source']);
        const reads = shelfCalls().length;
        fireEvent.click(rowsView().getByRole('radio', { name: 'Compact' }));
        expect(heads()).toEqual(['Listing', 'Type', 'Seller', 'Quantity', 'Price', 'Total', 'Location', 'Source']);
        expect(screen.getAllByTestId('listing-row-title').map((t) => t.textContent)).toEqual(ROWS.map((r) => r.title));
        expect(shelfCalls()).toHaveLength(reads);
        first.unmount();
        await mount();
        expect(rowsView().getByRole('radio', { name: 'Compact' })).toBeChecked();
        expect(heads()).toContain('Total');
    });

    it('a compact row still says who sells it and what backs it, the price beside its total, and opens its listing', async () => {
        localStorage.setItem('myrsi.marketplace.rows.v1', 'compact');
        await mount();
        expect(screen.getAllByTestId('listing-row-price').map((p) => p.textContent)).toEqual(['88 each', '92 each', 'Negotiable']);
        expect(screen.getAllByTestId('listing-row-total').map((p) => p.textContent)).toEqual(['42,240', '8,832']);
        const [org, member, guest] = screen.getAllByRole('row').slice(1);
        expect(org.querySelector('[data-backed="stock"]')).not.toBeNull();
        expect(member.querySelector('[data-backed="word"]')).not.toBeNull();
        // The phone's own line carries both, where their columns are not drawn.
        expect(within(guest).getByTestId('listing-row-seller')).toHaveTextContent('Raven · ARDNT');
        expect(within(guest).getByTestId('listing-row-seller').querySelector('[data-backed="service"]')).not.toBeNull();
        expect(within(guest).getByTestId('listing-row-type')).toHaveTextContent('Offered');
        expect(guest).toHaveTextContent('Service offered');
        expect(guest).toHaveTextContent('Not set');
        fireEvent.click(member);
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'listing', id: UUID(2) } });
    });

    it('read ending soon, a compact row says when it ends in Where\'s place', async () => {
        localStorage.setItem('myrsi.marketplace.rows.v1', 'compact');
        await mount();
        fireEvent.click(screen.getByRole('radio', { name: 'Ending soon' }));
        await waitFor(() => expect(heads()).toEqual(['Listing', 'Type', 'Seller', 'Quantity', 'Price', 'Total', 'Ends', 'Source']));
        expect(screen.getAllByRole('row')[1]).toHaveTextContent('No expiry');
    });

    it('a stored word that is neither opens on Detailed', async () => {
        localStorage.setItem('myrsi.marketplace.rows.v1', '{"old":1}');
        await mount();
        expect(rowsView().getByRole('radio', { name: 'Detailed' })).toBeChecked();
    });

    it('the total is said only where the listing names one: never for an hourly price, nor each with no quantity; a guide is a guide', () => {
        expect(compactPriceWords(88, 'per_unit', 42240)).toEqual({ price: '88 each', total: '42,240' });
        expect(compactPriceWords(88, 'per_unit', null)).toEqual({ price: '88 each', total: null });
        expect(compactPriceWords(65000, 'fixed', 65000)).toEqual({ price: '65,000', total: '65,000' });
        expect(compactPriceWords(120, 'hourly', 120)).toEqual({ price: '120 per hour', total: null });
        expect(compactPriceWords(5000, 'negotiable', 5000)).toEqual({ price: 'Negotiable', total: 'Guide 5,000' });
        expect(compactPriceWords(null, 'negotiable', null)).toEqual({ price: 'Negotiable', total: null });
        expect(compactPriceWords(null, 'fixed', null)).toEqual({ price: 'No price set', total: null });
    });
});

describe('Listings: honest states', () => {
    it('a read that fails is Unavailable in words with Try again, never "nothing listed"', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:shelf') throw Object.assign(new Error('down'), { status: 500 });
            return [];
        });
        render(<ListingsPage creating={false} onCreatingDone={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('listings-unavailable')).toHaveTextContent("Couldn't load listings"));
        expect(screen.queryByTestId('listings-empty')).toBeNull();
    });

    it('an answer that is not the read is unavailable too; an empty read that succeeded says nothing is listed', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'marketplace:shelf' ? { rows: [] } : []));
        const first = render(<ListingsPage creating={false} onCreatingDone={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('listings-unavailable')).toBeInTheDocument());
        first.unmount();
        h.rpc.mockImplementation(async (action: string) => (action === 'marketplace:shelf' ? page([], { ...COUNTS, total: 0, own: 0, org: 0, members: 0, allied: 0, sell: 0, buy: 0 }) : []));
        render(<ListingsPage creating={false} onCreatingDone={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('listings-empty')).toHaveTextContent('No listings'));
    });
});

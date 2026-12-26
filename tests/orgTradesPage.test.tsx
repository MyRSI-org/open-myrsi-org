import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { ContractRow, OrgListingRow, OrgOffer, OrgTradesView } from '../lib/marketplaceReads';

// =============================================================================
// Org trades: the org's desk for a member who may act for it, on `marketplace:org_trades`
// =============================================================================
// Three queues as the kit QueueRow, each the server's exact count, Unavailable (never 0) where the counts could not be read;
// a queue opens its band, read alone; the offers OLDEST first as the read gives them, each with how long it waited (the kit
// AgeStain), whom it waits on and what accepting it would claim; the contracts in flight with the rail; the org's listings in
// every state with what each still offers. A row opens its contract or its listing. A read that fails says so in words.

const h = vi.hoisted(() => ({ rpc: vi.fn(), open: vi.fn(), orgMeta: undefined as unknown }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.open }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

import OrgTradesPage from '../components/views/marketplace/org/OrgTradesPage';
import { blocksWords, listingStateOf, remainingWords, rowSaleActs } from '../components/views/marketplace/org/orgTradesModel';

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const meta = { cap: 25, returned: 2, saturated: false, oldestIncludedAt: null };
const contract = (over: Partial<ContractRow>): ContractRow => ({
    id: 'c0000000-0000-4000-8000-000000000001', reference: 'MKT-4F2A91C0', title: 'Quantanium, refined', kind: 'item', status: 'proposed',
    rail: { status: 'proposed', stages: { total: 1, delivered: 0, received: 0 } }, standing: { side: 'seller', asOrg: true },
    counterparty: { kind: 'org', own: false, orgId: 'bbbbbbbb-0000-4000-8000-00000000000b', name: 'Bravo Haulage', code: 'BRV' },
    quantity: 120, totalUec: 10_560, proposedAt: ago(3 * DAY + 60_000), updatedAt: ago(DAY), ...over,
});
const OLDEST: OrgOffer = { ...contract({}), waitingOn: 'us', blocks: { listingId: 'ab000000-0000-4000-8000-000000000001', quantity: 120 } };
const NEWER: OrgOffer = {
    ...contract({ id: 'c0000000-0000-4000-8000-000000000002', reference: 'MKT-77AA0001', title: 'Escort to Hurston', kind: 'service', quantity: null, proposedAt: ago(5 * 3_600_000) }),
    waitingOn: 'them', blocks: { listingId: null, quantity: null },
};
const LIVE = contract({ id: 'c0000000-0000-4000-8000-000000000003', reference: 'MKT-11110003', title: 'Titanium, 2,000', status: 'in_progress', rail: { status: 'in_progress', stages: { total: 3, delivered: 1, received: 0 } } });
const listing = (over: Partial<OrgListingRow>): OrgListingRow => ({
    id: 'ab000000-0000-4000-8000-000000000001', title: 'Quantanium, refined', kind: 'item', listingType: 'sell', status: 'active',
    hidden: false, takenDown: false, quantity: 480, remaining: 120, priceUec: 88, priceType: 'per_unit', totalUec: 42_240,
    backed: 'stock', expiresAt: null, createdAt: ago(DAY), listedBy: 11, ...over,
});
const LISTINGS = [
    listing({}),
    listing({ id: 'ab000000-0000-4000-8000-000000000002', title: 'Free Idris', hidden: true, backed: 'word', listedBy: null }),
    listing({ id: 'ab000000-0000-4000-8000-000000000003', title: 'Salvage by the hour', kind: 'service', listingType: 'offer', quantity: null, remaining: null, takenDown: true, hidden: true, backed: 'service' }),
];
const COUNTS = { state: 'ok' as const, data: { offers: 2, inFlight: 1, listings: 3 } };

let counts: OrgTradesView['counts'] = COUNTS;
beforeEach(() => {
    h.rpc.mockReset();
    h.open.mockReset();
    counts = COUNTS;
    h.rpc.mockImplementation(async (action: string, p: { band?: string }) => {
        if (action !== 'marketplace:org_trades') throw new Error(`unexpected ${action}`);
        if (p.band === 'offers') return { counts, offers: { rows: [OLDEST, NEWER], next: null, meta } };
        if (p.band === 'in_flight') return { counts, inFlight: { rows: [LIVE], next: null, meta } };
        if (p.band === 'listings') return { counts, listings: { rows: LISTINGS, next: null, meta } };
        throw new Error('a band is always named');
    });
});

const bandsAsked = () => h.rpc.mock.calls.map(([, p]) => (p as { band: string }).band);

describe('the queues: exact counts, the oldest offer\'s age, never a 0 for could not tell', () => {
    it('opens on the offers alone: three queues with their counts, the offers oldest first as the read gives them', async () => {
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        expect(bandsAsked()).toEqual(['offers']);
        expect(h.rpc).toHaveBeenCalledWith('marketplace:org_trades', { band: 'offers', limit: 25 });
        const offers = screen.getByTestId('org-queue-offers');
        expect(offers).toHaveTextContent('2');
        expect(offers).toHaveTextContent('Offers waiting');
        expect(offers).toHaveTextContent('Oldest waiting 3d');
        expect(offers).toHaveAttribute('aria-pressed', 'true');
        // The band's head is a card header: the accent.
        expect(screen.getByRole('heading', { name: /Offers waiting/ }).className).toMatch(/\btext-accent\b/);
        expect(screen.getByTestId('org-queue-in_flight')).toHaveTextContent('1');
        expect(screen.getByTestId('org-queue-listings')).toHaveTextContent('3');
        expect(screen.getAllByTestId('org-row-title').map((e) => e.textContent)).toEqual(['Quantanium, refined', 'Escort to Hurston']);
        const waiting = screen.getAllByTestId('org-offer-waiting');
        expect(waiting[0]).toHaveTextContent('Waited 3d · On us to answer');
        expect(waiting[0]).toHaveAttribute('data-age-days', '3');
        expect(waiting[0].querySelector('.sf-stain')).not.toBeNull();
        expect(waiting[1]).toHaveTextContent('Waited 5h · On them to answer');
        expect(screen.getAllByTestId('org-offer-blocks').map((e) => e.textContent)).toEqual(['Claims 120 if accepted', 'A service, no stock claimed']);
        fireEvent.click(screen.getAllByTestId('org-row-title')[0]);
        expect(h.open).toHaveBeenCalledWith(null, { record: { kind: 'contract', id: OLDEST.id } });
    });

    it('counts that could not be read: each queue says Unavailable, no figure, never 0', async () => {
        counts = { state: 'unavailable' };
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        for (const q of ['offers', 'in_flight', 'listings']) {
            const row = screen.getByTestId(`org-queue-${q}`);
            expect(row).toHaveTextContent('Unavailable');
            expect(row).not.toHaveTextContent(/\b0\b/);
        }
    });

    it('a read that fails says so in words with Try again, never a confident empty', async () => {
        h.rpc.mockRejectedValueOnce(new Error('boom'));
        render(<OrgTradesPage />);
        await screen.findByTestId('org-band-offers-unavailable');
        expect(screen.getByTestId('org-band-offers-unavailable')).toHaveTextContent("Couldn't read offers waiting.");
        expect(screen.queryByTestId('org-band-offers-empty')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
    });

    it('a first read that fails leaves no queue a skeleton: each says Unavailable and the other bands still open', async () => {
        h.rpc.mockRejectedValueOnce(new Error('boom'));
        render(<OrgTradesPage />);
        await screen.findByTestId('org-band-offers-unavailable');
        for (const q of ['offers', 'in_flight', 'listings']) {
            const row = await screen.findByTestId(`org-queue-${q}`);
            expect(row).toHaveTextContent('Unavailable');
            expect(row).not.toHaveTextContent(/\b0\b/);
        }
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-in_flight')); });
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(1));
        // The band that answered brings the counts back.
        expect(screen.getByTestId('org-queue-in_flight')).toHaveTextContent('1');
        expect(screen.getByTestId('org-queue-listings')).toHaveTextContent('3');
    });

    it('none waiting is said only on a read that succeeded', async () => {
        h.rpc.mockImplementation(async () => ({ counts: { state: 'ok', data: { offers: 0, inFlight: 0, listings: 0 } }, offers: { rows: [], next: null, meta } }));
        render(<OrgTradesPage />);
        expect(await screen.findByTestId('org-band-offers-empty')).toHaveTextContent('No offers wait on the org.');
    });
});

describe('a queue opens its band, read alone', () => {
    it('Contracts in flight: read with its band only, each with the rail; a row opens its contract', async () => {
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-in_flight')); });
        await waitFor(() => expect(screen.getByTestId('org-band-in_flight')).toBeInTheDocument());
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(1));
        expect(bandsAsked()).toEqual(['offers', 'in_flight']);
        expect(screen.getByTestId('contract-rail')).toHaveAttribute('data-rail-current', 'in_progress');
        fireEvent.click(screen.getByTestId('org-row-title'));
        expect(h.open).toHaveBeenCalledWith(null, { record: { kind: 'contract', id: LIVE.id } });
    });

    it("The org's listings: every state said (on sale, under review, taken down), what each still offers; a row opens its listing", async () => {
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-listings')); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title')).toHaveLength(3));
        expect(screen.getAllByTestId('org-listing-state').map((e) => e.textContent)).toEqual(['On sale', 'Under review', 'Taken down']);
        expect(screen.getAllByTestId('org-listing-left').map((e) => e.textContent)).toEqual(['120 of 480', '120 of 480', 'Not counted']);
        const band = screen.getByTestId('org-band-listings');
        expect(within(band).getAllByTestId('member-chip')[0]).toHaveTextContent('member 11');
        expect(band).toHaveTextContent('A former member');
        fireEvent.click(screen.getAllByTestId('org-listing-title')[1]);
        expect(h.open).toHaveBeenCalledWith(null, { record: { kind: 'listing', id: LISTINGS[1].id } });
    });
});

// A listing's row takes it off sale or puts it back on sale through update_org_listing (back on sale only while the org trades
// as itself); a listing a moderator took down offers neither.
describe('The org listings band, off sale and back', () => {
    const openListings = async () => {
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-listings')); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title')).toHaveLength(3));
    };
    const wire = (rows: OrgListingRow[]) => {
        const sent: Array<[string, unknown]> = [];
        h.rpc.mockImplementation(async (action: string, p: { band?: string }) => {
            if (action === 'marketplace:update_org_listing') { sent.push([action, p]); return undefined; }
            if (p.band === 'offers') return { counts, offers: { rows: [OLDEST, NEWER], next: null, meta } };
            if (p.band === 'listings') return { counts, listings: { rows, next: null, meta } };
            throw new Error(`unexpected ${action}`);
        });
        return sent;
    };

    it('Take off sale on a row on sale sends update_org_listing and the row says Closed; the taken-down row offers nothing', async () => {
        h.orgMeta = undefined;
        const sent = wire(LISTINGS);
        await openListings();
        // Org selling off (no switch read): no row offers Put back on sale; the two on sale offer Take off sale, not the taken-down one.
        expect(screen.getAllByTestId('org-listing-take-off')).toHaveLength(2);
        expect(screen.queryByTestId('org-listing-put-back')).toBeNull();
        await act(async () => { fireEvent.click(screen.getAllByTestId('org-listing-take-off')[0]); });
        const dialog = screen.getByRole('dialog', { name: 'Take this listing off sale?' });
        expect(h.open).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toEqual([['marketplace:update_org_listing', { listingId: LISTINGS[0].id, status: 'closed' }]]);
        await waitFor(() => expect(screen.getAllByTestId('org-listing-state')[0]).toHaveTextContent('Closed'));
    });

    it('a closed row goes back on sale only while the org trades as itself', async () => {
        h.orgMeta = { features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } } };
        const sent = wire([listing({ status: 'closed', expiresAt: '2026-01-01T00:00:00Z' }), LISTINGS[1], LISTINGS[2]]);
        await openListings();
        await act(async () => { fireEvent.click(screen.getByTestId('org-listing-put-back')); });
        const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toHaveLength(1);
        expect(sent[0][1]).toMatchObject({ listingId: LISTINGS[0].id, status: 'active' });
        expect(typeof (sent[0][1] as { expiresAt?: unknown }).expiresAt).toBe('string');
        h.orgMeta = undefined;
        expect(rowSaleActs({ status: 'closed', takenDown: false }, false)).toEqual({ takeOff: false, putBack: false });
        expect(rowSaleActs({ status: 'closed', takenDown: true }, true)).toEqual({ takeOff: false, putBack: false });
        expect(rowSaleActs({ status: 'active', takenDown: true }, true)).toEqual({ takeOff: false, putBack: false });
    });

    it('An act on a later page reads that page again in place, and the row is then drawn as the server has it', async () => {
        h.orgMeta = undefined;
        counts = { state: 'ok', data: { offers: 2, inFlight: 1, listings: 30 } };
        const CURSOR = { createdAt: LISTINGS[2].createdAt, id: LISTINGS[2].id };
        const LATER = listing({ id: 'ab000000-0000-4000-8000-000000000009', title: 'Page two hauler' });
        let laterNow: OrgListingRow = LATER;
        const asked: unknown[] = [];
        h.rpc.mockImplementation(async (action: string, p: { band?: string; after?: unknown }) => {
            if (action === 'marketplace:update_org_listing') {
                // The server's row once the act landed is not what the act alone would draw (the clock expired it meanwhile):
                // only a re-read of this page can say Expired; the override alone says Closed.
                laterNow = { ...LATER, status: 'expired' };
                return undefined;
            }
            if (p.band === 'offers') return { counts, offers: { rows: [OLDEST, NEWER], next: null, meta } };
            if (p.band === 'listings') {
                asked.push(p.after ?? null);
                return p.after
                    ? { counts, listings: { rows: [laterNow], next: null, meta } }
                    : { counts, listings: { rows: LISTINGS, next: CURSOR, meta } };
            }
            throw new Error(`unexpected ${action}`);
        });
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-listings')); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title')).toHaveLength(3));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title').map((n) => n.textContent)).toEqual(['Page two hauler']));
        expect(asked).toEqual([null, CURSOR]);
        await act(async () => { fireEvent.click(screen.getByTestId('org-listing-take-off')); });
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'Take this listing off sale?' })).getByTestId('listing-sale-confirm')); });
        await waitFor(() => expect(asked).toEqual([null, CURSOR, CURSOR]));
        await waitFor(() => expect(screen.getByTestId('org-listing-state')).toHaveTextContent('Expired'));
        expect(screen.getAllByTestId('org-listing-title').map((n) => n.textContent)).toEqual(['Page two hauler']);
        expect(screen.queryByTestId('org-listing-take-off')).toBeNull();
    });

    it('A re-read of that page that fails says so in words, keeps the rows, and Retry reads it again', async () => {
        h.orgMeta = undefined;
        counts = { state: 'ok', data: { offers: 2, inFlight: 1, listings: 30 } };
        const CURSOR = { createdAt: LISTINGS[2].createdAt, id: LISTINGS[2].id };
        const LATER = listing({ id: 'ab000000-0000-4000-8000-000000000009', title: 'Page two hauler' });
        let laterReads = 0;
        let failNext = false;
        h.rpc.mockImplementation(async (action: string, p: { band?: string; after?: unknown }) => {
            if (action === 'marketplace:update_org_listing') { failNext = true; return undefined; }
            if (p.band === 'offers') return { counts, offers: { rows: [OLDEST, NEWER], next: null, meta } };
            if (p.band === 'listings') {
                if (!p.after) return { counts, listings: { rows: LISTINGS, next: CURSOR, meta } };
                laterReads += 1;
                if (failNext) { failNext = false; throw new Error('boom'); }
                return { counts, listings: { rows: [laterReads > 1 ? { ...LATER, status: 'closed' } : LATER], next: null, meta } };
            }
            throw new Error(`unexpected ${action}`);
        });
        render(<OrgTradesPage />);
        await waitFor(() => expect(screen.getAllByTestId('org-row-title')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('org-queue-listings')); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title')).toHaveLength(3));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
        await waitFor(() => expect(screen.getAllByTestId('org-listing-title').map((n) => n.textContent)).toEqual(['Page two hauler']));
        await act(async () => { fireEvent.click(screen.getByTestId('org-listing-take-off')); });
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'Take this listing off sale?' })).getByTestId('listing-sale-confirm')); });
        const said = await screen.findByTestId('org-band-listings-page-unavailable');
        expect(said).toHaveTextContent("Couldn't read this page again.");
        expect(screen.getByTestId('org-listing-state')).toHaveTextContent('Closed');
        await act(async () => { fireEvent.click(within(said).getByRole('button', { name: /try again/i })); });
        await waitFor(() => expect(screen.queryByTestId('org-band-listings-page-unavailable')).toBeNull());
        expect(laterReads).toBe(3);
        expect(screen.getByTestId('org-listing-state')).toHaveTextContent('Closed');
    });
});

describe('the words', () => {
    it('what an offer blocks, what a listing still offers, where it stands', () => {
        expect(blocksWords({ kind: 'item', blocks: { listingId: 'x', quantity: 1200 } })).toBe('Claims 1,200 if accepted');
        expect(blocksWords({ kind: 'item', blocks: { listingId: 'x', quantity: null } })).toBe('No quantity named');
        expect(remainingWords({ kind: 'item', quantity: null, remaining: null })).toBe('Not stated');
        expect(listingStateOf({ status: 'active', hidden: true, takenDown: true }).word).toBe('Taken down');
        expect(listingStateOf({ status: 'paused', hidden: false, takenDown: false }).word).toBe('Paused');
    });
});

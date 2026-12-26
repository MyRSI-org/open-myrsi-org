import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act, cleanup as cleanupPage } from '@testing-library/react';
import React from 'react';
import type { ListingView } from '../lib/marketplaceReads';

// =============================================================================
// =============================================================================
// What backs it is drawn two ways that never look alike: a record (org stock, the armoury) in the ok panel with what is
// available, and somebody's word in a plain panel saying the quantity is what they typed. On hand and held are our own
// org's only: drawn on our own listing, never on another org's, whatever the answer carries. The seller's record never
// draws a mean without its count. Each act hidden where the viewer may not: Make an offer and Ask a question need
// marketplace:contract and a listing on sale that is not their own; the owner of a member listing gets Edit and Delete,
// never Report or an offer. Unseen is the server's ONE 404 in its words; a failed read Unavailable. Make an offer sends
// propose_contract by name, its stages refused in the server's words before anything is sent.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    openMarketplace: vi.fn(),
    perms: new Set<string>(['marketplace:view', 'marketplace:list', 'marketplace:contract']),
    listing: null as unknown,
    toast: vi.fn(),
    features: { marketplace: { enabled: true }, finances: { enabled: true } } as Record<string, unknown>,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.openMarketplace }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
const clientRole = vi.hoisted(() => ({ on: false }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: clientRole.on ? 1 : 4 }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => ({ warehouseStock: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

import ListingPage from '../components/views/marketplace/listings/ListingPage';
import { backingOf, editRowOf, endsHintOf, listingActs } from '../components/views/marketplace/listings/listingModel';
import { offerPayload, offerProblem, offerSideChoices, orgMoneyWay } from '../components/views/marketplace/listings/offerModel';
import { DESCRIPTION_MAX, LOCATION_MAX, TITLE_MAX } from '../components/views/marketplace/listings/listSomethingModel';
import { MARKETPLACE_WORDS } from '../lib/marketplace';

const ID = '00000000-0000-4000-8000-000000000001';
const RECORD = { rating: { mean: 4.8, count: 31 }, completed: 31, delivered: { delivered: 30, accepted: 30 }, reply: { medianSeconds: 7200, count: 30 }, cancelled: 1 };
const view = (over: Partial<ListingView> = {}): ListingView => ({
    id: ID, scope: 'own', status: 'active', takenDown: false, title: 'Quantanium, refined', description: 'Refined and sitting at Olisar.', kind: 'item', listingType: 'sell',
    categoryId: null, placeId: null, location: 'Port Olisar', tags: [], quantity: 480, free: 480, priceUec: 88, priceType: 'per_unit', totalUec: 42240,
    expiresAt: null, createdAt: '2026-10-24T10:00:00Z', backed: 'stock', seller: { kind: 'org', own: true }, sellerRecord: RECORD, recordOpens: true,
    stock: { onHand: 600, held: 120, bay: { id: 3, name: 'Bay 3' } }, build: null, considerations: [], myOffer: null, ownerEdit: null, ...over,
});
const WORD = (over: Partial<ListingView> = {}) => view({ backed: 'word', seller: { kind: 'member', memberId: 3 }, stock: null, quantity: 96, free: 96, ...over });

beforeEach(() => {
    h.rpc.mockReset();
    h.openMarketplace.mockReset();
    h.toast.mockReset();
    h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:contract']);
    h.features = { marketplace: { enabled: true }, finances: { enabled: true } };
    h.listing = view();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:listing') { if (h.listing instanceof Error) throw h.listing; return h.listing; }
        if (action === 'marketplace:propose_contract') return { id: '00000000-0000-4000-8000-0000000000c1' };
        throw new Error(`unexpected ${action}`);
    });
});

const mount = async () => {
    const r = render(<ListingPage id={ID} />);
    await waitFor(() => expect(screen.getByTestId('listing-backing')).toBeInTheDocument());
    return r;
};

describe('backed by stock and his word are never alike', () => {
    it('our own stock listing: the record panel with available, held and on hand (the hatch), the stock badge never his word', async () => {
        await mount();
        const panel = screen.getByTestId('listing-backing');
        expect(panel).toHaveAttribute('data-backing', 'record');
        expect(panel.className).toMatch(/border-ok/);
        expect(screen.getByTestId('listing-free')).toHaveTextContent('480');
        expect(screen.getByTestId('listing-held')).toHaveTextContent('120');
        expect(screen.getByTestId('listing-on-hand')).toHaveTextContent('600');
        expect(panel).toHaveTextContent('Backed by real stock');
        expect(panel).not.toHaveTextContent(/typed/);
        expect(panel.querySelector('.sf-hatch-commit')).not.toBeNull();
    });

    it('somebody\'s word: a plain panel, the quantity they typed, the his-word badge, no record figures', async () => {
        h.listing = WORD();
        await mount();
        const panel = screen.getByTestId('listing-backing');
        expect(panel).toHaveAttribute('data-backing', 'word');
        expect(panel.className).not.toMatch(/border-ok/);
        expect(panel).toHaveTextContent('says they have 96');
        expect(panel).toHaveTextContent('Not linked to any stock record. The quantity is what they typed.');
        expect(panel.querySelector('[data-backed="word"]')).not.toBeNull();
        expect(panel.querySelector('[data-backed="stock"]')).toBeNull();
        expect(screen.queryByTestId('listing-held')).toBeNull();
        expect(screen.queryByTestId('listing-on-hand')).toBeNull();
    });

    it('the model gives the two different shapes for the same quantity', () => {
        expect(backingOf(view()).kind).toBe('record');
        expect(backingOf(WORD()).kind).toBe('word');
        expect(backingOf(view({ backed: 'armoury' }))).toMatchObject({ kind: 'record', source: 'armoury' });
        expect(backingOf(view({ backed: 'service', kind: 'service', listingType: 'offer', stock: null })).kind).toBe('service');
    });
});

describe('on hand and held only for our own org', () => {
    it('another org\'s stock listing: the net free figure only, even were the answer to carry a line', async () => {
        h.listing = view({ scope: 'allied', seller: { kind: 'org', own: false, orgId: 'org-b', name: 'Ardent Salvage', code: 'ARDNT' }, free: 90 });
        await mount();
        expect(screen.getByTestId('listing-free')).toHaveTextContent('90');
        expect(screen.queryByTestId('listing-held')).toBeNull();
        expect(screen.queryByTestId('listing-on-hand')).toBeNull();
        expect(screen.getByTestId('listing-backing').querySelector('.sf-hatch-commit')).toBeNull();
        expect(backingOf(view({ scope: 'platform' }))).toMatchObject({ kind: 'record', line: null });
    });

    it('our own listing to a member the read gives no line: the free figure, and none drawn as 0 when it could not be read', async () => {
        h.listing = view({ stock: null, free: null });
        await mount();
        expect(screen.getByTestId('listing-free')).toHaveTextContent('Not counted');
        expect(screen.queryByTestId('listing-held')).toBeNull();
    });
});

describe('who you are dealing with', () => {
    it('the org as itself; the dial with its count; delivered and the typical reply', async () => {
        await mount();
        const who = screen.getByTestId('listing-who');
        expect(who.querySelector('[data-actor="org"]')).toHaveTextContent("Jim's Rescue");
        expect(who).toHaveTextContent('31 rated contracts');
        expect(screen.getByTestId('listing-delivered')).toHaveTextContent('100%Delivered, 30 of 30');
        expect(screen.getByTestId('listing-reply')).toHaveTextContent('2h');
    });

    it('no ratings is said in words, never a mean', async () => {
        h.listing = WORD({ sellerRecord: { ...RECORD, rating: { mean: null, count: 0 } } });
        await mount();
        expect(screen.getByTestId('listing-who')).toHaveTextContent('No ratings yet');
        expect(screen.getByTestId('listing-who').querySelector('[data-rating="rated"]')).toBeNull();
    });
});

describe('the acts, hidden never greyed', () => {
    it('another\'s listing on sale: Report, Ask a question, Make an offer; never Edit or Delete', async () => {
        h.listing = WORD();
        await mount();
        const acts = screen.getByTestId('listing-acts');
        expect(within(acts).getAllByRole('button').map((b) => b.textContent)).toEqual(['Report', 'Ask a question', 'Make an offer']);
    });

    it('without marketplace:contract: Report only', async () => {
        h.perms = new Set(['marketplace:view']);
        h.listing = WORD();
        await mount();
        expect(within(screen.getByTestId('listing-acts')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Report']);
    });

    it('the owner\'s own member listing: Delete, Take off sale and Edit, never Report or an offer', async () => {
        h.listing = WORD({ seller: { kind: 'member', memberId: 7 } });
        await mount();
        expect(within(screen.getByTestId('listing-acts')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Delete', 'Take off sale', 'Edit']);
        expect(listingActs(WORD({ seller: { kind: 'member', memberId: 7 } }), { id: 7, mayContract: true, mayList: false }).edit).toBe(false);
    });

    it("The owner's Edit opens the edit in the page from the listing read alone (get_listing is retired) and keeps a v15 stock link", async () => {
        const mine = WORD({ seller: { kind: 'member', memberId: 7 }, ownerEdit: { visibility: 'allied', warehouseStockId: 22 } });
        h.listing = mine;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:listing') return h.listing;
            if (action === 'marketplace:get_categories') return [];
            throw new Error(`unexpected ${action}`);
        });
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        await waitFor(() => expect(screen.getByTestId('listing-edit')).toBeInTheDocument());
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('marketplace:get_listing');
        // The form's row: the read's fields, and the two only the owner's block carries, so a save never drops the link.
        expect(editRowOf(mine)).toMatchObject({ id: ID, title: mine.title, quantity: 96, visibility: 'allied', warehouseStockId: 22 });
        // Anyone else's listing (no owner block) opens nothing.
        expect(editRowOf(WORD({ seller: { kind: 'member', memberId: 7 } }))).toBeNull();
    });

    it('The owner without marketplace:list is offered neither Edit nor Delete (delete_listing is mapped to it)', async () => {
        expect(listingActs(WORD({ seller: { kind: 'member', memberId: 7 } }), { id: 7, mayContract: true, mayList: false })).toMatchObject({ edit: false, remove: false });
        h.perms = new Set(['marketplace:view', 'marketplace:contract']);
        h.listing = WORD({ seller: { kind: 'member', memberId: 7 } });
        await mount();
        expect(screen.queryByTestId('listing-acts')).toBeNull();
    });

    it('a listing not on sale takes no offer', () => {
        expect(listingActs(WORD({ status: 'paused' }), { id: 7, mayContract: true, mayList: true }).offer).toBe(false);
    });
});

describe('honest states', () => {
    it('unseen is the ONE 404 in the server\'s words; a failed read is Unavailable', async () => {
        h.listing = Object.assign(new Error('gone'), { status: 404 });
        const first = render(<ListingPage id={ID} />);
        await waitFor(() => expect(screen.getByTestId('listing-gone')).toHaveTextContent('That is no longer available.'));
        first.unmount();
        h.listing = Object.assign(new Error('down'), { status: 500 });
        render(<ListingPage id={ID} />);
        await waitFor(() => expect(screen.getByTestId('listing-unavailable')).toHaveTextContent("Couldn't read this listing."));
    });
});

describe('Make an offer', () => {
    it('sends propose_contract by name: the listing, the quantity, the message; then opens the contract', async () => {
        h.listing = WORD();
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
        fireEvent.change(screen.getByTestId('offer-quantity'), { target: { value: '12' } });
        fireEvent.change(screen.getByTestId('offer-message'), { target: { value: 'Can you load at Olisar?' } });
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 12, message: 'Can you load at Olisar?' }));
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'contract', id: '00000000-0000-4000-8000-0000000000c1' } });
    });

    it('stages that do not add up are refused in the server\'s words, and nothing is sent', () => {
        const l = WORD();
        const draft = { quantity: 10, offeredUec: null, legs: [], split: true, termsNote: '', message: '', stages: [
            { key: 'a', title: 'First', quantity: '4', amount: '352' },
            { key: 'b', title: 'Second', quantity: '4', amount: '352' },
        ] };
        expect(offerProblem(l, draft, false)).toBe('The stages must add up to the quantity and the total.');
        const fixed = { ...draft, stages: [draft.stages[0], { ...draft.stages[1], quantity: '6', amount: '528' }] };
        expect(offerProblem(l, fixed, false)).toBeNull();
        expect(offerPayload(l, fixed, false)).toEqual({ listingId: ID, quantity: 10, stages: [
            { title: 'First', quantity: 4, amountUec: 352 }, { title: 'Second', quantity: 6, amountUec: 528 },
        ] });
        expect(offerProblem(l, { ...draft, split: false, quantity: 97 }, false)).toBe('Only 96 available.');
    });

    it('part-trade only while the org takes it: the aUEC offered and the goods ride the payload then, never otherwise', () => {
        const l = WORD();
        const legs = [{ componentType: 'item' as const, label: 'Medical supplies', quantity: 20, notes: null }];
        const draft = { quantity: 1, offeredUec: 50, legs, split: false, stages: [], termsNote: '', message: '' };
        expect(offerPayload(l, draft, true)).toEqual({ listingId: ID, quantity: 1, offeredPriceUec: 50, considerations: legs });
        expect(offerPayload(l, draft, false)).toEqual({ listingId: ID, quantity: 1 });
    });

    it('Ask a question is the offer form opened on its message, which must be written', async () => {
        h.listing = WORD();
        await mount();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask a question' })); });
        const question = screen.getByTestId('offer-message');
        expect(question).toBeRequired();
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:propose_contract', expect.anything());
        fireEvent.change(question, { target: { value: 'Is it still at Olisar?' } });
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 1, message: 'Is it still at Olisar?', question: true }));
    });

    it('a negotiable listing takes a figure with part-trade off, against its guide for the whole offer; the goods stay hidden', async () => {
        h.listing = WORD({ priceType: 'negotiable', priceUec: 5000, totalUec: 5000 });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
        expect(screen.getByRole('spinbutton', { name: /^aUEC you offer/ })).toBe(screen.getByTestId('offer-uec'));
        expect(screen.getByTestId('offer-uec')).not.toBeRequired();
        expect(screen.getByTestId('make-offer')).toHaveTextContent('Their guide is 5,000 for the whole offer. Leave it empty to offer that.');
        expect(screen.queryByTestId('barter-legs')).toBeNull();
        fireEvent.change(screen.getByTestId('offer-quantity'), { target: { value: '3' } });
        fireEvent.change(screen.getByTestId('offer-uec'), { target: { value: '4200' } });
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 3, offeredPriceUec: 4200 }));
    });

    it('a fixed price with part-trade off takes no figure: the total is said, never typed', async () => {
        h.listing = WORD({ priceType: 'fixed', priceUec: 5000, totalUec: 5000 });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
        expect(screen.queryByTestId('offer-uec')).toBeNull();
        expect(screen.getByTestId('offer-total')).toHaveTextContent('5,000 aUEC');
    });

    it('no guide price: the figure is required for an offer, not for a question', async () => {
        h.listing = WORD({ priceType: 'negotiable', priceUec: null, totalUec: null });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
        expect(screen.getByTestId('offer-uec')).toBeRequired();
        expect(screen.getByTestId('make-offer')).toHaveTextContent('They name no guide price. Name your figure for the whole offer.');
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:propose_contract', expect.anything());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
        await act(async () => { fireEvent.click(screen.getByTestId('listing-ask')); });
        expect(screen.getByTestId('offer-uec')).not.toBeRequired();
        fireEvent.change(screen.getByTestId('offer-message'), { target: { value: 'What would you take?' } });
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 1, message: 'What would you take?', question: true }));
    });

    it('stage amounts left from a figure since cleared are neither judged nor sent: no box shows them', () => {
        const l = WORD({ priceType: 'negotiable', priceUec: null, totalUec: null }) as never;
        const stage = (key: string) => ({ key, title: '', quantity: '1', amount: '500' });
        const draft = { quantity: 2, offeredUec: null, legs: [], split: true, stages: [stage('a'), stage('b')], termsNote: '', message: 'What would you take?', asking: true };
        expect(offerProblem(l, draft, false)).toBeNull();
        expect((offerPayload(l, draft, false).stages as Array<{ amountUec: unknown }>).map((s) => s.amountUec)).toEqual([null, null]);
        expect((offerPayload(l, { ...draft, offeredUec: 1000 }, false).stages as Array<{ amountUec: unknown }>).map((s) => s.amountUec)).toEqual([500, 500]);
    });

    it('the figure said before Send in the server\'s words, its bounds, and the stages split it, not the guide', () => {
        const draft = { quantity: 2, offeredUec: null as number | null, legs: [], split: false, stages: [], termsNote: '', message: '' };
        for (const priceUec of [null, 0]) {
            const bare = WORD({ priceType: 'negotiable', priceUec });
            expect(offerProblem(bare, draft, false)).toBe(MARKETPLACE_WORDS.NAME_YOUR_FIGURE.words);
            expect(offerProblem(bare, draft, true)).toBe(MARKETPLACE_WORDS.NAME_YOUR_FIGURE.words);
            expect(offerProblem(bare, { ...draft, asking: true }, false)).toBeNull();
            expect(offerProblem(bare, { ...draft, offeredUec: 0 }, false)).toBeNull();
            expect(offerProblem(bare, { ...draft, offeredUec: 1.5 }, false)).toBe('Offer a whole number of aUEC.');
        }
        const guided = WORD({ priceType: 'negotiable', priceUec: 1000 });
        expect(offerProblem(guided, draft, false)).toBeNull();
        expect(offerProblem(guided, { ...draft, offeredUec: 1_000_000_000_001 }, false)).toBe('Offer at most 1,000,000,000,000 aUEC.');
        const split = { ...draft, offeredUec: 700, split: true, stages: [{ key: 'a', title: 'A', quantity: '1', amount: '400' }, { key: 'b', title: 'B', quantity: '1', amount: '300' }] };
        expect(offerProblem(guided, split, false)).toBeNull();
        expect(offerProblem(guided, { ...split, offeredUec: null }, false)).toBe('The stages must add up to the quantity and the total.');
        // A fixed price: a figure in the draft is neither judged nor sent.
        expect(offerPayload(WORD({ priceType: 'fixed' }), { ...draft, offeredUec: 1 }, false)).toEqual({ listingId: ID, quantity: 2 });
    });

    it('a Wanted listing: the figure is what the seller asks for', async () => {
        h.listing = WORD({ listingType: 'buy', priceType: 'negotiable', priceUec: 5000, totalUec: 5000 });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
        expect(screen.getByRole('spinbutton', { name: /^aUEC you ask for/ })).toBeInTheDocument();
    });
});

// The page is headed by the listing's title; the seller's Trading record opens by the listing (never a member id), the
// owner's own record as their own; once the viewer's own offer is waiting, a question goes to that offer's conversation
// and the offer is opened, never a second one written.
describe('The title, the seller\'s record and an offer already waiting', () => {
    it('a build\'s note of what the buyer supplies is the seller\'s own words: marked for the picture, like the description', async () => {
        h.listing = view({ backed: 'build', stock: null, build: { leadTimeDays: 3, buildCapacity: 2, buyerSuppliesNote: 'Bring your own hull plating' } });
        await mount();
        expect(screen.getByTestId('listing-backing')).toHaveTextContent('The buyer supplies: Bring your own hull plating');
        expect(screen.getByTestId('listing-buyer-supplies')).toHaveTextContent('Bring your own hull plating');
        expect(screen.getByTestId('listing-buyer-supplies')).toHaveAttribute('data-capture', 'classified');
        expect(screen.getByTestId('listing-description')).toHaveAttribute('data-capture', 'classified');
    });

    it('the title heads the page body, not only the crumb', async () => {
        h.listing = WORD();
        await mount();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Quantanium, refined');
    });

    it('their trading record opens by this listing; the owner\'s link opens their own record', async () => {
        h.listing = WORD();
        const first = await mount();
        fireEvent.click(screen.getByTestId('listing-trader-record'));
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'seller', id: ID } });
        first.unmount();
        h.listing = WORD({ seller: { kind: 'member', memberId: 7 } });
        await mount();
        expect(screen.getByTestId('listing-trader-record')).toHaveTextContent('Your trading record');
        fireEvent.click(screen.getByTestId('listing-trader-record'));
        expect(h.openMarketplace).toHaveBeenCalledWith('record');
    });

    it("the owner's 11-22 answer: another member's record link only when the read says it opens; the owner's own always", async () => {
        h.listing = WORD({ seller: { kind: 'member', memberId: 9 }, recordOpens: false });
        const first = await mount();
        expect(screen.queryByTestId('listing-trader-record')).toBeNull();
        // The summary still reads: only the door that would land on the ONE 404 is gone.
        expect(screen.getByTestId('listing-delivered')).toBeInTheDocument();
        first.unmount();
        h.listing = WORD({ seller: { kind: 'member', memberId: 9 }, recordOpens: true });
        const second = await mount();
        expect(screen.getByTestId('listing-trader-record')).toHaveTextContent('Their trading record');
        second.unmount();
        h.listing = WORD({ seller: { kind: 'member', memberId: 7 }, recordOpens: false });
        await mount();
        expect(screen.getByTestId('listing-trader-record')).toHaveTextContent('Your trading record');
    });

    it('no seller left to stand behind it: no record link', async () => {
        h.listing = WORD({ seller: { kind: 'member', memberId: null }, sellerRecord: null });
        await mount();
        expect(screen.queryByTestId('listing-trader-record')).toBeNull();
    });

    it('an offer of theirs waiting: Ask a question opens that offer, See your offer replaces Make an offer, and nothing is proposed', async () => {
        const C = '00000000-0000-4000-8000-0000000000c9';
        h.listing = WORD({ myOffer: C });
        await mount();
        expect(screen.queryByTestId('listing-make-offer')).toBeNull();
        expect(screen.getByTestId('listing-offer-waiting')).toHaveTextContent('Your offer on this is waiting.');
        await act(async () => { fireEvent.click(screen.getByTestId('listing-ask')); });
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'contract', id: C } });
        expect(screen.queryByTestId('offer-message')).toBeNull();
        fireEvent.click(screen.getByTestId('listing-see-offer'));
        expect(h.openMarketplace).toHaveBeenLastCalledWith(null, { record: { kind: 'contract', id: C } });
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:propose_contract', expect.anything());
    });
});

describe('The page holds its listing drawn for a report picture (lib/support/drawnRelation.ts)', () => {
    it('held as its reader only while the read is on screen: not loading, not unseen; leaving releases it', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        h.listing = Object.assign(new Error('gone'), { status: 404 });
        const unseen = render(<ListingPage id={ID} />);
        await waitFor(() => expect(screen.getByTestId('listing-gone')).toBeTruthy());
        expect(drawnRelationOf('listing', ID)).toBeNull();
        unseen.unmount();
        h.listing = view();
        const seen = render(<ListingPage id={ID} />);
        expect(drawnRelationOf('listing', ID)).toBeNull();
        await waitFor(() => expect(drawnRelationOf('listing', ID)).toEqual({ tie: 'reader', reads: [] }));
        seen.unmount();
        expect(drawnRelationOf('listing', ID)).toBeNull();
    });
});

// The owner's edit is the listing page in edit mode, never a dialog. Each field saves itself and sends its own column alone;
// the listing is read again in place (no loading state) before the field says Saved; a refusal is said under the field in the
// server's words with Try again; no toast.
describe('the listing edit, in the page: each field saves itself', () => {
    const MINE = () => WORD({ seller: { kind: 'member', memberId: 7 }, ownerEdit: { visibility: 'internal', warehouseStockId: null } });
    const makeUpdate = () => vi.fn(async (_payload: unknown): Promise<undefined> => undefined);
    let update: ReturnType<typeof makeUpdate>;
    let reread: (() => Promise<unknown>) | null;
    beforeEach(() => {
        h.listing = MINE();
        update = makeUpdate();
        reread = null;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:listing') return reread ? reread() : h.listing;
            if (action === 'marketplace:get_categories') return [];
            if (action === 'marketplace:update_listing') return update(payload);
            throw new Error(`unexpected ${action}`);
        });
    });
    const openEdit = async () => {
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        return screen.findByTestId('listing-edit');
    };

    it('the kind and direction are words, not toggles; nobody is asked who can see it', async () => {
        const edit = await openEdit();
        expect(within(edit).getByTestId('listing-fixed-kind')).toHaveTextContent('Item · Selling');
        expect(within(edit).queryByRole('radiogroup', { name: 'Direction' })).toBeNull();
        expect(within(edit).queryByText('Visibility')).toBeNull();
    });

    it('a title left sends the title alone, the listing is read again in place, and the field says Saved; no toast', async () => {
        const edit = await openEdit();
        let land: (v: unknown) => void = () => {};
        reread = () => new Promise((r) => { land = r; });
        const title = within(edit).getByRole('textbox', { name: /Title/ });
        fireEvent.change(title, { target: { value: 'Quantanium, polished' } });
        await act(async () => { fireEvent.blur(title); });
        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith({ listingId: ID, title: 'Quantanium, polished' });
        // The read after the write keeps the page (and the field) on screen: no loading state.
        expect(screen.getByTestId('listing-edit')).toBeInTheDocument();
        expect(screen.queryByText(/Loading the listing/)).toBeNull();
        await act(async () => { land({ ...MINE(), title: 'Quantanium, polished' }); });
        await waitFor(() => expect(screen.getByTestId('listing-title')).toHaveTextContent('Quantanium, polished'));
        expect(within(screen.getByTestId('listing-edit')).getByText(/^Saved/)).toBeInTheDocument();
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a price sends on leaving only, its column alone', async () => {
        const edit = await openEdit();
        const price = within(edit).getByRole('textbox', { name: /Price \(aUEC\)/ });
        fireEvent.change(price, { target: { value: '95' } });
        expect(update).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(price); });
        expect(update).toHaveBeenCalledWith({ listingId: ID, priceUec: 95 });
    });

    it("a refusal is said under the field in the server's words with Try again, the typed value kept; no toast", async () => {
        const edit = await openEdit();
        update.mockRejectedValueOnce(new Error('This listing is closed.'));
        const where = within(edit).getByRole('textbox', { name: /Location/ });
        fireEvent.change(where, { target: { value: 'Area18' } });
        await act(async () => { fireEvent.blur(where); });
        const alert = await within(edit).findByRole('alert');
        expect(alert).toHaveTextContent('Not saved. This listing is closed.');
        expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(where).toHaveValue('Area18');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a title under three characters is not sent and says why', async () => {
        const edit = await openEdit();
        const title = within(edit).getByRole('textbox', { name: /Title/ });
        fireEvent.change(title, { target: { value: 'Qu' } });
        await act(async () => { fireEvent.blur(title); });
        expect(update).not.toHaveBeenCalled();
        expect(await within(edit).findByRole('alert')).toHaveTextContent('A title needs at least 3 characters.');
    });


    // Lane 8 review (ui-behaviour 2): each save reads the listing again; only a read newer than the one on the page lands.
    it('two saves close together: the read that answers late never puts the older row back beside Saved', async () => {
        const edit = await openEdit();
        const lands: Array<(v: unknown) => void> = [];
        reread = () => new Promise((r) => { lands.push(r); });
        const title = within(edit).getByRole('textbox', { name: /Title/ });
        fireEvent.change(title, { target: { value: 'Quantanium, polished' } });
        await act(async () => { fireEvent.blur(title); });
        await waitFor(() => expect(lands).toHaveLength(1));
        const price = within(edit).getByRole('textbox', { name: /Price \(aUEC\)/ });
        fireEvent.change(price, { target: { value: '95' } });
        await act(async () => { fireEvent.blur(price); });
        await waitFor(() => expect(lands).toHaveLength(2));
        expect(update.mock.calls.map(([p]) => p)).toEqual([{ listingId: ID, title: 'Quantanium, polished' }, { listingId: ID, priceUec: 95 }]);
        // The read taken after both writes answers first; the one taken after the title alone answers last.
        await act(async () => { lands[1]({ ...MINE(), title: 'Quantanium, polished', priceUec: 95 }); });
        await act(async () => { lands[0]({ ...MINE(), title: 'Quantanium, polished', priceUec: 88 }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        const now = within(screen.getByTestId('listing-edit'));
        expect(now.getByRole('textbox', { name: /Price \(aUEC\)/ })).toHaveValue('95');
        expect(now.getByRole('textbox', { name: /Title/ })).toHaveValue('Quantanium, polished');
        expect(now.getAllByText(/^Saved/)).toHaveLength(2);
    });

});

// Delete says its failure in its dialog. While the delete runs Keep it waits (a dialog shut mid-act would lose the refusal
// that lands after), and a failure of the wire says the generic words, never a false reason.
describe('the delete dialog', () => {
    const OWN = () => WORD({ seller: { kind: 'member', memberId: 7 } });
    const openDelete = async () => {
        h.listing = OWN();
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        return screen.getByRole('dialog', { name: 'Delete this listing?' });
    };

    it('while the delete runs Keep it waits and Esc keeps it, so the refusal that lands is said in it', async () => {
        let land: () => void = () => undefined;
        const gate = new Promise<void>((r) => { land = r; });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:listing') return h.listing;
            if (action === 'marketplace:delete_listing') { await gate; throw new Error('Contracts or reports name this listing, so it stays on record. Take it off sale instead.'); }
            throw new Error(`unexpected ${action}`);
        });
        const dialog = await openDelete();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-confirm')); });
        const keep = within(dialog).getByRole('button', { name: 'Keep it' });
        expect(keep).toBeDisabled();
        await act(async () => { fireEvent.click(keep); });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(dialog).toHaveAttribute('open');
        await act(async () => { land(); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Contracts or reports name this listing, so it stays on record. Take it off sale instead.'));
        expect(dialog).toHaveAttribute('open');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a failure of the wire says the generic words, never that contracts name the listing', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:listing') return h.listing;
            if (action === 'marketplace:delete_listing') throw new Error('Failed to fetch');
            throw new Error(`unexpected ${action}`);
        });
        const dialog = await openDelete();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-confirm')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent("That didn't go through. Try again."));
        expect(within(dialog).getByRole('alert')).not.toHaveTextContent(/name this listing/);
    });
});

// The owner takes their own listing off sale and puts it back on sale, with when it ends, through update_listing; a delete
// refused because contracts or reports name it offers Take off sale in its place.
describe('Off sale and back on sale, by its owner', () => {
    const IN_USE = 'Contracts or reports name this listing, so it stays on record. Take it off sale instead.';
    const OWN = (over: Partial<ListingView> = {}) => WORD({ seller: { kind: 'member', memberId: 7 }, ...over });
    let sent: Array<[string, Record<string, unknown>]>;
    let refuse: Error | null;
    beforeEach(() => {
        sent = [];
        refuse = null;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:listing') return h.listing;
            if (action === 'marketplace:get_categories') return [];
            sent.push([action, payload]);
            if (refuse) throw refuse;
            if (action === 'marketplace:update_listing' || action === 'marketplace:update_org_listing') return undefined;
            if (action === 'marketplace:delete_listing') throw new Error(IN_USE);
            throw new Error(`unexpected ${action}`);
        });
    });
    const reads = () => h.rpc.mock.calls.filter(([a]) => a === 'marketplace:listing').length;

    it('Take off sale sends the status alone through update_listing, then reads the listing again', async () => {
        h.listing = OWN();
        await mount();
        expect(screen.queryByTestId('listing-put-back')).toBeNull();
        fireEvent.click(screen.getByTestId('listing-take-off'));
        const dialog = screen.getByRole('dialog', { name: 'Take this listing off sale?' });
        const before = reads();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toEqual([['marketplace:update_listing', { listingId: ID, status: 'closed' }]]);
        await waitFor(() => expect(reads()).toBe(before + 1));
    });

    it('an expired listing goes back on sale with a fresh end date in the same write (14 days unless picked)', async () => {
        h.listing = OWN({ status: 'expired', expiresAt: '2026-01-01T00:00:00Z' });
        await mount();
        expect(screen.queryByTestId('listing-take-off')).toBeNull();
        fireEvent.click(screen.getByTestId('listing-put-back'));
        const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        const ends = within(dialog).getByTestId('listing-sale-ends') as HTMLSelectElement;
        expect(Array.from(ends.options).map((o) => o.textContent)).toEqual(['No end date', 'In 7 days', 'In 14 days', 'In 30 days']);
        expect(ends.value).toBe('14');
        const t0 = Date.now();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toHaveLength(1);
        const [action, payload] = sent[0];
        expect(action).toBe('marketplace:update_listing');
        expect(payload).toMatchObject({ listingId: ID, status: 'active' });
        const days = (Date.parse(String(payload.expiresAt)) - t0) / 86_400_000;
        expect(days).toBeGreaterThan(13.9);
        expect(days).toBeLessThan(14.1);
    });

    it('No end date sends none; a closed listing whose end date is ahead keeps it unless another is picked', async () => {
        h.listing = OWN({ status: 'closed', expiresAt: null });
        await mount();
        fireEvent.click(screen.getByTestId('listing-put-back'));
        let dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        expect((within(dialog).getByTestId('listing-sale-ends') as HTMLSelectElement).value).toBe('never');
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent[0][1]).toEqual({ listingId: ID, status: 'active', expiresAt: null });
        cleanupPage();

        sent = [];
        h.listing = OWN({ status: 'closed', expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString() });
        await mount();
        fireEvent.click(screen.getByTestId('listing-put-back'));
        dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        expect((within(dialog).getByTestId('listing-sale-ends') as HTMLSelectElement).value).toBe('keep');
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent[0][1]).toEqual({ listingId: ID, status: 'active' });
    });

    it("a refusal is said in the dialog in the server's words, which stays open; no toast", async () => {
        h.listing = OWN({ status: 'closed' });
        refuse = new Error('Listing not found or not editable by you.');
        await mount();
        fireEvent.click(screen.getByTestId('listing-put-back'));
        const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Listing not found or not editable by you.'));
        expect(dialog).toHaveAttribute('open');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('an end date that passed while the page was open is judged at the press: Put back sends a fresh one, never As it is', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const t0 = Date.parse('2026-12-01T12:00:00Z');
            vi.setSystemTime(t0);
            const ends = new Date(t0 + 10 * 60_000).toISOString();
            h.listing = OWN({ status: 'closed', expiresAt: ends });
            await mount();
            vi.setSystemTime(t0 + 30 * 60_000);
            fireEvent.click(screen.getByTestId('listing-put-back'));
            const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
            const sel = within(dialog).getByTestId('listing-sale-ends') as HTMLSelectElement;
            expect(Array.from(sel.options).map((o) => o.value)).not.toContain('keep');
            expect(sel.value).toBe('14');
            await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
            expect(sent).toHaveLength(1);
            const [action, payload] = sent[0];
            expect(action).toBe('marketplace:update_listing');
            expect(payload).toMatchObject({ listingId: ID, status: 'active' });
            expect(Date.parse(String(payload.expiresAt))).toBeGreaterThan(Date.now());
        } finally {
            vi.useRealTimers();
        }
    });

    it('an end date that passes with the dialog open: the server refuses it in words and As it is is no longer offered', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const t0 = Date.parse('2026-12-01T12:00:00Z');
            vi.setSystemTime(t0);
            h.listing = OWN({ status: 'closed', expiresAt: new Date(t0 + 10 * 60_000).toISOString() });
            await mount();
            fireEvent.click(screen.getByTestId('listing-put-back'));
            const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
            const sel = () => within(dialog).getByTestId('listing-sale-ends') as HTMLSelectElement;
            expect(sel().value).toBe('keep');
            vi.setSystemTime(t0 + 30 * 60_000);
            refuse = new Error('This listing\'s end date has passed. Choose when it ends to put it back on sale.');
            await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
            await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose when it ends'));
            expect(Array.from(sel().options).map((o) => o.value)).not.toContain('keep');
            expect(sel().value).toBe('14');
        } finally {
            vi.useRealTimers();
        }
    });

    it('a listing a moderator took down is never offered Put back on sale (the server refuses it)', async () => {
        h.listing = OWN({ status: 'closed', takenDown: true });
        await mount();
        expect(screen.queryByTestId('listing-put-back')).toBeNull();
        expect(screen.queryByTestId('listing-take-off')).toBeNull();
        expect(listingActs(OWN({ status: 'closed', takenDown: true }), { id: 7, mayContract: true, mayList: true })).toMatchObject({ putBack: false, via: 'member' });
        expect(listingActs(OWN({ status: 'closed' }), { id: 7, mayContract: true, mayList: true })).toMatchObject({ putBack: true, via: 'member' });
    });

    it('a delete refused because contracts or reports name it offers Take off sale in its place, which closes it', async () => {
        h.listing = OWN();
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        const dialog = screen.getByRole('dialog', { name: 'Delete this listing?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-confirm')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(IN_USE));
        expect(within(dialog).queryByTestId('listing-delete-confirm')).toBeNull();
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-take-off')); });
        expect(sent.map(([a, p]) => [a, p])).toEqual([
            ['marketplace:delete_listing', { listingId: ID }],
            ['marketplace:update_listing', { listingId: ID, status: 'closed' }],
        ]);
        await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    });

    it('A Take off sale that fails in its place says why and offers Take off sale again, never Delete', async () => {
        h.listing = OWN();
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        const dialog = screen.getByRole('dialog', { name: 'Delete this listing?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-confirm')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(IN_USE));
        refuse = new Error('Your marketplace access is suspended.');
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-take-off')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Your marketplace access is suspended.'));
        expect(within(dialog).getByTestId('listing-delete-take-off')).toBeInTheDocument();
        expect(within(dialog).queryByTestId('listing-delete-confirm')).toBeNull();
        // Opened afresh, the dialog offers Delete again (the refusal is the server's to repeat).
        refuse = null;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        expect(within(screen.getByRole('dialog', { name: 'Delete this listing?' })).getByTestId('listing-delete-confirm')).toBeInTheDocument();
    });

    it('the same refusal on a listing already off sale offers nothing more than Keep it', async () => {
        h.listing = OWN({ status: 'closed' });
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        const dialog = screen.getByRole('dialog', { name: 'Delete this listing?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-delete-confirm')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('It is already off sale.'));
        expect(within(dialog).queryByTestId('listing-delete-take-off')).toBeNull();
        expect(within(dialog).queryByTestId('listing-delete-confirm')).toBeNull();
    });

    it("Ends in the edit on an expired listing sends the end date alone through update_listing, and says it puts the listing back on sale", async () => {
        h.listing = OWN({ ownerEdit: { visibility: 'internal', warehouseStockId: null }, expiresAt: '2026-01-01T00:00:00Z', status: 'expired' });
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        const ends = await screen.findByTestId('listing-edit-ends') as HTMLSelectElement;
        expect(ends.value).toBe('');
        expect(ends).toHaveAccessibleDescription('A new end date puts it back on sale.');
        expect(endsHintOf('expired', false)).toBeNull();
        expect(endsHintOf('closed', true)).toBeNull();
        const t0 = Date.now();
        await act(async () => { fireEvent.change(ends, { target: { value: '30' } }); });
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0][0]).toBe('marketplace:update_listing');
        expect(Object.keys(sent[0][1]).sort()).toEqual(['expiresAt', 'listingId']);
        const days = (Date.parse(String(sent[0][1].expiresAt)) - t0) / 86_400_000;
        expect(days).toBeGreaterThan(29.9);
        expect(days).toBeLessThan(30.1);
    });

    const openEdit = async (over: Partial<ListingView>) => {
        h.listing = OWN({ ownerEdit: { visibility: 'internal', warehouseStockId: null }, ...over });
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        return screen.findByTestId('listing-edit');
    };

    it('the edit takes as much text as List something does (activity-7)', async () => {
        const edit = await openEdit({ description: 'x'.repeat(2500) });
        expect(within(edit).getByRole('textbox', { name: 'Title' })).toHaveAttribute('maxlength', String(TITLE_MAX));
        expect(within(edit).getByRole('textbox', { name: 'Description' })).toHaveAttribute('maxlength', String(DESCRIPTION_MAX));
        expect(within(edit).getByRole('textbox', { name: 'Location' })).toHaveAttribute('maxlength', String(LOCATION_MAX));
    });

    it('a negotiable listing with no price reads empty, never 0, and its guide price can be taken off (activity-7)', async () => {
        const edit = await openEdit({ priceUec: null, priceType: 'negotiable' });
        expect(within(edit).getByRole('textbox', { name: 'Price (aUEC)' })).toHaveValue('');
        cleanupPage();
        const priced = await openEdit({ priceUec: 88, priceType: 'negotiable' });
        const box = within(priced).getByRole('textbox', { name: 'Price (aUEC)' });
        fireEvent.change(box, { target: { value: '' } });
        await act(async () => { fireEvent.blur(box); });
        await waitFor(() => expect(sent).toEqual([['marketplace:update_listing', { listingId: ID, priceUec: null }]]));
    });

    it('any other price kind names a price: an emptied box is said in words and not sent (activity-7)', async () => {
        const edit = await openEdit({ priceUec: 88, priceType: 'fixed' });
        const box = within(edit).getByRole('textbox', { name: 'Price (aUEC)' });
        fireEvent.change(box, { target: { value: '' } });
        await act(async () => { fireEvent.blur(box); });
        expect(within(edit).getByText('Enter a number of 0 or more')).toBeInTheDocument();
        expect(sent).toEqual([]);
    });

    it('nobody but the owner with marketplace:list is offered either', () => {
        expect(listingActs(OWN(), { id: 7, mayContract: true, mayList: false })).toMatchObject({ takeOff: false, putBack: false });
        expect(listingActs(OWN({ status: 'closed' }), { id: 8, mayContract: true, mayList: true })).toMatchObject({ takeOff: false, putBack: false });
        expect(listingActs(OWN({ status: 'draft' }), { id: 7, mayContract: true, mayList: true })).toMatchObject({ takeOff: false, putBack: false });
    });
});

// The org's own listing, edited, taken off sale and put back on sale through update_org_listing by a member who may act for the
// org (marketplace:sell_as_org, never the Client role by id); off sale even while the org is not trading as itself, back on sale
// only while it is. Nobody deletes it here.
describe('The org listing, edited and closed by those who sell for the org', () => {
    const ORG_LISTING = (over: Partial<ListingView> = {}) => view({ placeId: 700, location: 'Port Olisar', expiresAt: null, ...over });
    let sent: Array<[string, Record<string, unknown>]>;
    beforeEach(() => {
        sent = [];
        h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:sell_as_org']);
        h.features = { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } };
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:listing') return h.listing;
            if (action === 'marketplace:get_categories') return [];
            sent.push([action, payload]);
            if (action === 'marketplace:update_org_listing') return undefined;
            throw new Error(`unexpected ${action}`);
        });
    });
    const buttons = () => within(screen.getByTestId('listing-acts')).getAllByRole('button').map((b) => b.textContent);

    it('a holder: Take off sale and Edit (no Delete); the edit saves through update_org_listing, never update_listing', async () => {
        h.listing = ORG_LISTING();
        await mount();
        expect(buttons()).toEqual(['Report', 'Take off sale', 'Edit']);
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        const edit = await screen.findByTestId('listing-edit');
        expect(within(edit).getByTestId('listing-edit-place')).toHaveTextContent('Port Olisar');
        const title = within(edit).getByRole('textbox', { name: /Title/ });
        await act(async () => { fireEvent.change(title, { target: { value: 'Refined quantanium, 400' } }); fireEvent.blur(title); });
        await waitFor(() => expect(sent).toEqual([['marketplace:update_org_listing', { listingId: ID, title: 'Refined quantanium, 400' }]]));
    });

    it('a build to order: its lead time, open builds and what the buyer supplies each save alone (crosscut-2)', async () => {
        h.listing = ORG_LISTING({ backed: 'build', stock: null, build: { leadTimeDays: 3, buildCapacity: 2, buyerSuppliesNote: 'The hull' } });
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        const terms = within(await screen.findByTestId('listing-edit-build'));
        const type = async (name: string, value: string) => {
            const box = terms.getByRole('textbox', { name });
            fireEvent.change(box, { target: { value } });
            await act(async () => { fireEvent.blur(box); });
        };
        await type('Lead time, days', '91');
        expect(terms.getByText('Enter a whole number from 1 to 90')).toBeInTheDocument();
        expect(sent).toEqual([]);
        await type('Lead time, days', '10');
        await type('Open builds at a time', '4');
        await type('The buyer supplies', '');
        await waitFor(() => expect(sent).toEqual([
            ['marketplace:update_org_listing', { listingId: ID, leadTimeDays: 10 }],
            ['marketplace:update_org_listing', { listingId: ID, buildCapacity: 4 }],
            ['marketplace:update_org_listing', { listingId: ID, buyerSuppliesNote: null }],
        ]));
        cleanupPage();
        h.listing = ORG_LISTING();
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        await screen.findByTestId('listing-edit');
        expect(screen.queryByTestId('listing-edit-build')).toBeNull();
    });

    const openOrgEdit = async (over: Partial<ListingView>) => {
        h.listing = ORG_LISTING(over);
        await mount();
        await act(async () => { fireEvent.click(within(screen.getByTestId('listing-acts')).getByRole('button', { name: 'Edit' })); });
        return within(await screen.findByTestId('listing-edit'));
    };
    const reaches = (edit: Awaited<ReturnType<typeof openOrgEdit>>) => within(edit.getByRole('radiogroup', { name: 'Visibility' })).getAllByRole('radio').map((r) => [r.textContent, r.getAttribute('aria-checked')]);




    it('Take off sale sends the status through update_org_listing, even while the org is not trading as itself', async () => {
        h.features = { marketplace: { enabled: true, org_selling: false }, finances: { enabled: true } };
        h.listing = ORG_LISTING();
        await mount();
        fireEvent.click(screen.getByTestId('listing-take-off'));
        const dialog = screen.getByRole('dialog', { name: 'Take this listing off sale?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toEqual([['marketplace:update_org_listing', { listingId: ID, status: 'closed' }]]);
    });

    it('Put back on sale only while the org trades as itself', async () => {
        h.listing = ORG_LISTING({ status: 'closed' });
        await mount();
        fireEvent.click(screen.getByTestId('listing-put-back'));
        const dialog = screen.getByRole('dialog', { name: 'Put this listing back on sale?' });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('listing-sale-confirm')); });
        expect(sent).toEqual([['marketplace:update_org_listing', { listingId: ID, status: 'active', expiresAt: null }]]);
        const holder = { id: 7, mayContract: true, mayList: true, mayActForOrg: true };
        expect(listingActs(ORG_LISTING({ status: 'closed' }), { ...holder, orgSelling: false })).toMatchObject({ putBack: false, edit: true });
        expect(listingActs(ORG_LISTING({ status: 'closed' }), { ...holder, orgSelling: true })).toMatchObject({ putBack: true, via: 'org' });
    });

    it('an org listing a moderator took down is never offered Put back on sale, even while the org trades as itself', async () => {
        h.listing = ORG_LISTING({ status: 'closed', takenDown: true });
        await mount();
        expect(screen.queryByTestId('listing-put-back')).toBeNull();
        const holder = { id: 7, mayContract: true, mayList: true, mayActForOrg: true, orgSelling: true };
        expect(listingActs(ORG_LISTING({ status: 'closed', takenDown: true }), holder)).toMatchObject({ putBack: false, via: 'org' });
    });

    it('hidden from a member without sell_as_org, from the Client role by id, and on another org\'s listing', async () => {
        h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:contract']);
        h.listing = ORG_LISTING();
        await mount();
        expect(buttons()).toEqual(['Report', 'Ask a question', 'Make an offer']);
        cleanupPage();
        h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:sell_as_org']);
        clientRole.on = true;
        await mount();
        expect(screen.queryByTestId('listing-take-off')).toBeNull();
        expect(buttons()).not.toContain('Edit');
        clientRole.on = false;
        const holder = { id: 7, mayContract: true, mayList: true, mayActForOrg: true, orgSelling: true };
        expect(listingActs(view({ scope: 'allied', seller: { kind: 'org', own: false, orgId: 'org-b', name: 'Ardent Salvage', code: 'ARDNT' } }), holder))
            .toMatchObject({ edit: false, takeOff: false, putBack: false, via: null });
    });
});

describe('Who is offering, Me or the org by its name', () => {
    const ORG_ON = () => {
        h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:sell_as_org']);
        h.features = { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } };
    };
    const openOffer = async () => {
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('listing-make-offer')); });
    };
    const orgPick = () => screen.queryByRole('radio', { name: /Jim's Rescue/ });

    it('a seller for the org while it trades as itself chooses the org: asOrg by name, the default account named, no accountId', async () => {
        ORG_ON();
        h.listing = WORD();
        await openOffer();
        expect(screen.getByRole('radio', { name: /Me/ })).toBeChecked();
        fireEvent.click(orgPick() as HTMLElement);
        expect(screen.getByTestId('org-account-default')).toHaveTextContent("Paid from the org's default account");
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 1, asOrg: true }));
    });

    it('a finance:view holder picks the account; it rides the payload by name', async () => {
        ORG_ON();
        h.perms.add('finance:view');
        h.listing = WORD();
        const base = h.rpc.getMockImplementation();
        h.rpc.mockImplementation(async (action: string, p?: unknown) => (action === 'finance:list_accounts'
            ? [{ id: 4, name: 'Trade', isActive: true }, { id: 5, name: 'Logistics', isActive: true }]
            : base?.(action, p)));
        await openOffer();
        fireEvent.click(orgPick() as HTMLElement);
        await waitFor(() => expect(screen.getByTestId('org-account')).toBeInTheDocument());
        fireEvent.change(screen.getByTestId('org-account'), { target: { value: '5' } });
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 1, asOrg: true, accountId: 5 }));
    });

    it('Me sends neither asOrg nor accountId', async () => {
        ORG_ON();
        h.listing = WORD();
        await openOffer();
        await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:propose_contract', { listingId: ID, quantity: 1 }));
    });

    it('hidden without sell_as_org, while the org does not trade as itself, and to a Client', async () => {
        h.listing = WORD();
        await openOffer();
        expect(orgPick()).toBeNull();
        cleanupPage();
        h.perms.add('marketplace:sell_as_org');
        await openOffer();
        expect(orgPick()).toBeNull();
        cleanupPage();
        ORG_ON();
        clientRole.on = true;
        try {
            await openOffer();
            expect(orgPick()).toBeNull();
        } finally {
            clientRole.on = false;
        }
    });

    it("never on our own org's listing (the org can't trade with itself); a Wanted listing names the account it is paid into", async () => {
        const gate = { maySellAsOrg: true, orgSelling: true, isClient: false };
        expect(offerSideChoices(gate, view({ seller: { kind: 'org', own: true } }))).toEqual(['me']);
        expect(offerSideChoices(gate, WORD())).toEqual(['me', 'org']);
        expect(offerSideChoices(gate, view({ seller: { kind: 'org', own: false, orgId: 'org-b', name: 'Ardent Salvage', code: 'ARDNT' } }))).toEqual(['me', 'org']);
        expect(orgMoneyWay(WORD({ listingType: 'sell' }))).toBe('from');
        expect(orgMoneyWay(WORD({ listingType: 'buy' }))).toBe('into');
    });

    it('the refusals the org side can meet are said in the dialog, in their words', async () => {
        ORG_ON();
        h.listing = WORD();
        for (const code of ['NOT_FOR_ORG', 'ORG_SELLING_OFF'] as const) {
            h.rpc.mockImplementation(async (action: string) => {
                if (action === 'marketplace:listing') return h.listing;
                if (action === 'marketplace:propose_contract') throw new Error(MARKETPLACE_WORDS[code].words);
                throw new Error(`unexpected ${action}`);
            });
            await openOffer();
            fireEvent.click(orgPick() as HTMLElement);
            await act(async () => { fireEvent.click(screen.getByTestId('offer-send')); });
            await waitFor(() => expect(screen.getByText(MARKETPLACE_WORDS[code].words)).toBeInTheDocument());
            expect(screen.getByTestId('make-offer')).toBeInTheDocument();
            cleanupPage();
        }
    });
});

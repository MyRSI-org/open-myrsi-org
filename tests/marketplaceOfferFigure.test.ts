import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The aUEC offered: when it is honoured, and what the other side weighs it against
// =============================================================================
// A figure on an offer counts on a negotiable listing, or on any listing while the proposer's org takes part-trade; on any
// other price it is ignored, so a fixed price is never undercut. The price type is the stored listing's, never the payload's.
// A negotiable listing's price is a guide for the whole offer, kept when no figure is named; with no guide an offer names
// one (0 is one), and only a question with its words written goes without. Goods stay behind the part-trade switch. The side
// answering reads the guide beside the figure while the offer waits; nobody else reads it there. The REAL writer, handler and
// contract read run against the row-store fake.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const K7 = await import('./fixtures/marketplaceK7World');
const { installK2Machinery } = await import('./fixtures/marketplaceK2World');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { readContractPage } = await import('../lib/db/marketplace/reads/contractPage');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');

const { ORG_A, ORG_B, A_MEMBER, A_HOLDER_1, A_NAMED_ADMIN, A_CLIENT, B_MEMBER, B_HOLDER } = W;
const { L_ALLIED, L_INTERNAL } = K7;

type Row = Record<string, unknown>;
const contracts = () => h.db.tables.marketplace_contracts as Row[];
const stages = () => (h.db.tables.marketplace_contract_milestones as Row[]).map((s) => [s.quantity, s.amount_uec]);
const listing = (id: string, over: Row) => Object.assign((h.db.tables.marketplace_listings as Row[]).find((l) => l.id === id)!, over);
const barter = (org: string, on: boolean) => {
    const o = (h.db.tables.organizations as Row[]).find((x) => x.id === org)!;
    const features = o.features as Record<string, Row>;
    o.features = { ...features, marketplace: { ...features.marketplace, barter_enabled: on } };
    invalidateFeatureCache(org);
};
/** The offer as the browser sends it, through the handler (so the payload's keys are the real ones). */
const propose = (payload: Row, userId: number = B_MEMBER, organizationId: string = ORG_B) =>
    (marketplaceActions as unknown as Record<string, (p: Row) => Promise<{ id: string }>>)['marketplace:propose_contract']({ listingId: L_ALLIED, quantity: 2, ...payload, userId, organizationId });

beforeEach(() => {
    h.db.reset();
    K7.seedK7World(h.db);
    installK2Machinery(h.db);
    cache.clear();
    for (const o of [ORG_A, ORG_B]) { invalidateFeatureCache(o); invalidateOrgEnforcementCache(o); }
    listing(L_ALLIED, { price_type: 'negotiable', price_uec: 1000 });
});

describe('the figure is honoured on a negotiable listing with part-trade off', () => {
    it('the offered aUEC is the total, and the one stage carries it; goods stay behind the switch', async () => {
        await propose({ offeredPriceUec: 750, considerations: [{ componentType: 'item', label: 'Gold', quantity: 1 }] });
        expect(contracts()).toHaveLength(1);
        expect(contracts()[0]).toMatchObject({ agreed_price_uec: 750, quantity: 2, status: 'proposed' });
        expect(stages()).toEqual([[2, 750]]);
        expect((h.db.tables.marketplace_contract_considerations ?? []) as Row[]).toEqual([]);
    });

    it('left empty (absent or null) the guide stands, for the whole offer and never per unit', async () => {
        await propose({});
        await propose({ offeredPriceUec: null }, B_HOLDER);
        expect(contracts().map((c) => c.agreed_price_uec)).toEqual([1000, 1000]);
    });

    it('the stages split the figure offered, not the guide', async () => {
        const split = (a: number, b: number) => [{ title: 'One', quantity: 1, amountUec: a }, { title: 'Two', quantity: 1, amountUec: b }];
        await expect(propose({ offeredPriceUec: 750, stages: split(500, 500) })).rejects.toMatchObject({ clientCode: 'STAGES_DONT_ADD_UP' });
        expect(contracts()).toEqual([]);
        await propose({ offeredPriceUec: 750, stages: split(400, 350) });
        expect(stages()).toEqual([[1, 400], [1, 350]]);
    });

    it.each([[-1], [1_000_000_000_001], ['750'], [Number.NaN]])('a figure out of bounds or no number (%s) is refused before anything is written', async (offeredPriceUec) => {
        await expect(propose({ offeredPriceUec })).rejects.toThrow(/^Price must be/);
        expect(contracts()).toEqual([]);
    });
});

describe('any other price stands, whatever is sent', () => {
    it.each([['fixed', 1000], ['hourly', 1000], ['per_unit', 2000]])('%s with part-trade off: the figure is ignored, a payload calling it negotiable included', async (price_type, total) => {
        listing(L_ALLIED, { price_type });
        await propose({ offeredPriceUec: 1, priceType: 'negotiable', price_type: 'negotiable', listing: { priceType: 'negotiable' } });
        expect(contracts()[0].agreed_price_uec).toBe(total);
    });

    it("a listing turned fixed while the offer was being written: the fixed price stands", async () => {
        const offer = { offeredPriceUec: 1 };
        listing(L_ALLIED, { price_type: 'fixed' });
        await propose(offer);
        expect(contracts()[0].agreed_price_uec).toBe(1000);
    });

    it("part-trade is the proposer's org's switch: on in the listing's org alone it opens no fixed price", async () => {
        listing(L_ALLIED, { price_type: 'fixed' });
        barter(ORG_A, true);
        await propose({ offeredPriceUec: 1 });
        expect(contracts()[0].agreed_price_uec).toBe(1000);
        barter(ORG_B, true);
        await propose({ offeredPriceUec: 600 }, B_HOLDER);
        expect(contracts()[1].agreed_price_uec).toBe(600);
    });
});

describe('a negotiable listing with no guide price', () => {
    beforeEach(() => { listing(L_ALLIED, { price_uec: null }); });

    it.each([[null], [0]])('an offer naming no figure is refused in words (guide %s), and nothing is written', async (price_uec) => {
        listing(L_ALLIED, { price_uec });
        for (const payload of [{}, { offeredPriceUec: null }, { message: 'Hello' }, { question: true }, { question: true, message: '  ' }, { question: 'yes', message: 'Hello' }]) {
            await expect(propose(payload)).rejects.toMatchObject({
                httpStatus: 400, clientCode: 'NAME_YOUR_FIGURE', message: 'This listing has no guide price. Name your figure in aUEC to make an offer.',
            });
        }
        expect(contracts()).toEqual([]);
        expect(h.db.tables.marketplace_contract_messages).toEqual([]);
    });

    it('part-trade on changes nothing of it: goods alone still name a figure, and 0 is one', async () => {
        barter(ORG_B, true);
        const considerations = [{ componentType: 'item', label: 'Gold', quantity: 1 }];
        await expect(propose({ considerations })).rejects.toMatchObject({ clientCode: 'NAME_YOUR_FIGURE' });
        await propose({ considerations, offeredPriceUec: 0 });
        expect(contracts()[0].agreed_price_uec).toBe(0);
    });

    it.each([[null], [0]])('a question with its words goes without a figure (guide %s): no total is made up, and the message is the first line', async (price_uec) => {
        listing(L_ALLIED, { price_uec });
        await propose({ question: true, message: 'Is it still at Olisar?' });
        expect(contracts()[0]).toMatchObject({ status: 'proposed', agreed_price_uec: null });
        expect(h.db.tables.marketplace_contract_messages).toEqual([expect.objectContaining({ body: 'Is it still at Olisar?', author_id: B_MEMBER })]);
    });
});

describe('the guide beside the figure, for the side that answers', () => {
    it('the listing\'s owner reads it while the offer waits; the proposer, in another org or our own, does not', async () => {
        const { id } = await propose({ offeredPriceUec: 750 });
        const owner = await readContractPage(ORG_A, A_MEMBER, id);
        expect([owner.terms.totalUec, owner.guide]).toEqual([750, { uec: 1000 }]);
        expect(await readContractPage(ORG_B, B_MEMBER, id)).not.toHaveProperty('guide');

        listing(L_INTERNAL, { price_type: 'negotiable', price_uec: 0 });
        const own = await propose({ listingId: L_INTERNAL, offeredPriceUec: 5 }, A_NAMED_ADMIN, ORG_A);
        expect((await readContractPage(ORG_A, A_MEMBER, own.id)).guide).toEqual({ uec: null });
        expect(await readContractPage(ORG_A, A_NAMED_ADMIN, own.id)).not.toHaveProperty('guide');
    });

    it('nobody who is not a party reads it: another member, the Client, another org\'s member get the ONE 404', async () => {
        const { id } = await propose({ offeredPriceUec: 750 });
        for (const [org, user] of [[ORG_A, A_NAMED_ADMIN], [ORG_A, A_HOLDER_1], [ORG_A, A_CLIENT], [ORG_B, B_HOLDER]] as const) {
            await expect(readContractPage(org, user, id)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
    });

    it('a Wanted listing: its owner is the buyer, and reads the guide against what the seller asks', async () => {
        listing(L_ALLIED, { listing_type: 'buy' });
        const { id } = await propose({ offeredPriceUec: 1200 });
        const buyer = await readContractPage(ORG_A, A_MEMBER, id);
        expect([buyer.standing.side, buyer.terms.totalUec, buyer.guide]).toEqual(['buyer', 1200, { uec: 1000 }]);
        expect(await readContractPage(ORG_B, B_MEMBER, id)).not.toHaveProperty('guide');
    });

    it('not on another price, and gone once the offer is answered', async () => {
        const { id } = await propose({ offeredPriceUec: 750 });
        contracts()[0].status = 'accepted';
        expect(await readContractPage(ORG_A, A_MEMBER, id)).not.toHaveProperty('guide');
        contracts()[0].status = 'proposed';
        listing(L_ALLIED, { price_type: 'fixed' });
        expect(await readContractPage(ORG_A, A_MEMBER, id)).not.toHaveProperty('guide');
    });

    it('a guide that could not be read fails the page, never "none set"', async () => {
        const { id } = await propose({ offeredPriceUec: 750 });
        h.db.readErrors.marketplace_listings = () => ({ code: '57014', message: 'timed out' });
        await expect(readContractPage(ORG_A, A_MEMBER, id)).rejects.toThrow(/guide price/);
    });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The trading record
// =============================================================================
// One member's record or one org's, never merged: the org's sales and their ratings never land on the member who acted
// for it, nor a member's on the org. The mean always travels with its count, and is no figure while the count is 0. The
// relatedness gate kept: a record resolves only for a viewer who could meet the trader (ourselves, staff, a listing on
// our shelf, a contract with us); anything else is the ONE 404. A member id names one of ours only; another org's member is
// reached by a listing we can see or a contract we stand on, never by id. Another org's viewer reads the ratings
// anonymised and the trader as the guest label. The ratings come a page at a time. 036's record is stood in by
// marketplaceShelfSql.ts.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const W = await import('./fixtures/marketplaceFakeDb');
const K7 = await import('./fixtures/marketplaceK7World');
const { readTraderRecord } = await import('../lib/db/marketplace/reads/traderRecord');
const { readListing } = await import('../lib/db/marketplace/reads/listing');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_MEMBER, A_HOLDER_1, A_HOLDER_2, A_CLIENT, A_NAMED_MEMBER, B_MEMBER } = W;
const GONE = { clientCode: 'RECORD_GONE', httpStatus: 404 };
const C_IN_A = 'cc000000-0000-4000-8000-000000000001';
const C_ORG_SALE = 'cc000000-0000-4000-8000-000000000002';
const C_ACROSS = 'cc000000-0000-4000-8000-000000000003';

const contract = (id: string, over: Row): Row => ({
    id, seller_id: null, seller_org_id: null, seller_is_org: false, buyer_id: null, buyer_org_id: null, buyer_is_org: false,
    status: 'completed', kind: 'item', title: `Contract ${id.slice(-1)}`, accepted_at: '2026-10-02T00:00:00Z',
    delivered_at: '2026-10-03T00:00:00Z', ...over,
});

beforeEach(() => {
    h.db.reset();
    K7.seedK7World(h.db);
    h.db.tables.marketplace_contracts = [
        // A's member sells to another of A's members.
        contract(C_IN_A, { seller_id: A_MEMBER, seller_org_id: ORG_A, buyer_id: A_HOLDER_2, buyer_org_id: ORG_A, reply_seconds: 600 }),
        // A sells as the org (A_HOLDER_1 acted for it) to B's member.
        contract(C_ORG_SALE, { seller_is_org: true, seller_org_id: ORG_A, buyer_id: B_MEMBER, buyer_org_id: ORG_B }),
        // A's member sells to B's member.
        contract(C_ACROSS, { seller_id: A_MEMBER, seller_org_id: ORG_A, buyer_id: B_MEMBER, buyer_org_id: ORG_B, reply_seconds: 1800 }),
    ];
    h.db.tables.marketplace_ratings = [
        { id: 1, contract_id: C_IN_A, rater_id: A_HOLDER_2, ratee_id: A_MEMBER, ratee_org_id: null, rater_role: 'buyer', stars: 5, feedback: 'Good trade', created_at: '2026-10-04T00:00:00Z' },
        { id: 2, contract_id: C_ORG_SALE, rater_id: B_MEMBER, ratee_id: null, ratee_org_id: ORG_A, rater_role: 'buyer', stars: 2, feedback: 'Late', created_at: '2026-10-05T00:00:00Z' },
        { id: 3, contract_id: C_ACROSS, rater_id: B_MEMBER, ratee_id: A_MEMBER, ratee_org_id: null, rater_role: 'buyer', stars: 3, feedback: 'Fine', created_at: '2026-10-06T00:00:00Z' },
    ];
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const STAFF = { userId: A_HOLDER_1, permissions: ['hr:view', 'marketplace:view'] };
const B_VIEWER = { userId: B_MEMBER, permissions: ['marketplace:view'] };
const A_CUSTOMER = { userId: A_CLIENT, permissions: ['marketplace:view'] };

describe('one member\'s record or one org\'s, never merged', () => {
    it('the member\'s carries their member-side trades and the ratings of them; the org\'s its own; the holder who acted for it none', async () => {
        const member = await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER });
        expect(member.record.rating).toEqual({ mean: 4, count: 2 });
        expect(member.ratings.map((r) => r.id)).toEqual([3, 1]);
        expect(member.record).toMatchObject({ completed: 2, delivered: { delivered: 2, accepted: 2 }, reply: { medianSeconds: 1200, count: 2 }, cancelled: 0 });
        const org = await readTraderRecord(ORG_A, STAFF, { orgId: ORG_A });
        expect(org.record.rating).toEqual({ mean: 2, count: 1 });
        expect(org.ratings.map((r) => r.id)).toEqual([2]);
        expect(org.trader).toEqual({ kind: 'org', own: true });
        const holder = await readTraderRecord(ORG_A, STAFF, { memberId: A_HOLDER_1 });
        expect(holder.record.rating).toEqual({ mean: null, count: 0 });
        expect(holder.record.completed).toBe(0);
        expect(holder.ratings).toEqual([]);
        for (const call of h.db.rpcCalls.filter((c) => c.name === 'marketplace_trader_record')) {
            expect([call.args.p_member, call.args.p_org].filter((v) => v !== null && v !== undefined)).toHaveLength(1);
        }
    });

    it('a mean never travels without its count', async () => {
        for (const ask of [{ memberId: A_MEMBER }, { orgId: ORG_A }, { memberId: A_HOLDER_1 }]) {
            const { rating } = (await readTraderRecord(ORG_A, STAFF, ask)).record;
            expect(Object.keys(rating).sort()).toEqual(['count', 'mean']);
            expect(rating.count === 0 ? rating.mean === null : typeof rating.mean === 'number').toBe(true);
        }
    });
});

describe('the relatedness gate', () => {
    it('in our org: oneself, staff, a member with a listing on our shelf, a member we traded with; nobody else', async () => {
        await expect(readTraderRecord(ORG_A, A_CUSTOMER, { memberId: A_HOLDER_2 })).rejects.toMatchObject(GONE);
        await expect(readTraderRecord(ORG_A, A_CUSTOMER, { memberId: A_CLIENT })).resolves.toBeTruthy();
        await expect(readTraderRecord(ORG_A, STAFF, { memberId: A_HOLDER_2 })).resolves.toBeTruthy();
        await expect(readTraderRecord(ORG_A, A_CUSTOMER, { memberId: A_MEMBER })).resolves.toBeTruthy(); // their listings
        await expect(readTraderRecord(ORG_A, { userId: A_MEMBER, permissions: ['marketplace:view'] }, { memberId: A_HOLDER_2 })).resolves.toBeTruthy(); // C_IN_A
    });

    it('another org\'s member id is the ONE 404 a made-up one gets, even one with a listing that reaches us and a trade with us', async () => {
        // A_MEMBER has L_ALLIED on B's shelf and C_ACROSS with B's member: no id walk ties him to his label.
        const errs = await Promise.all([A_MEMBER, A_HOLDER_2, 999_999].map((memberId) =>
            readTraderRecord(ORG_B, B_VIEWER, { memberId }).then(() => new Error('not refused'), (e: unknown) => e as Error)));
        for (const e of errs) expect(e).toMatchObject(GONE);
        expect(new Set(errs.map((e) => e.message)).size).toBe(1);
    });

    it('another org\'s member by a contract we stand on: their record, after the term drops too; not for a non-party', async () => {
        h.db.tables.alliance_terms[0].state = 'dropped';
        const view = await readTraderRecord(ORG_B, B_VIEWER, { contractId: C_ACROSS });
        expect(view.trader).toEqual({ kind: 'guest', label: { handle: K7.CALLSIGN, orgCode: K7.A_CODE } });
        expect(view.record.rating).toEqual({ mean: 4, count: 2 });
        const org = await readTraderRecord(ORG_B, B_VIEWER, { contractId: C_ORG_SALE });
        expect(org.trader).toMatchObject({ kind: 'org', own: false, orgId: ORG_A });
        for (const ask of [{ contractId: C_IN_A }, { contractId: 'cc000000-0000-4000-8000-0000000000ff' }, { contractId: 'not-a-contract' }]) {
            await expect(readTraderRecord(ORG_B, B_VIEWER, ask)).rejects.toMatchObject(GONE);
        }
        await expect(readTraderRecord(ORG_B, { userId: W.B_HOLDER, permissions: ['marketplace:view'] }, { contractId: C_ACROSS })).rejects.toMatchObject(GONE);
    });

    it('another org: an org listing that has expired reaches nobody', async () => {
        h.db.tables.marketplace_contracts = [];
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).resolves.toBeTruthy(); // L_ORG reaches B
        for (const l of h.db.tables.marketplace_listings) if (l.by_org) l.expires_at = '2026-10-02T00:00:00Z';
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).rejects.toMatchObject(GONE);
    });

    it('another org: only an org-side contract with OUR org relates it, never one with a third org', async () => {
        const ORG_C = 'cc000000-0000-4000-8000-00000000000c';
        h.db.tables.alliance_terms = [];
        change(ORG_A, (o) => { (o.features as { marketplace: Row }).marketplace.cross_org_visible = false; });
        h.db.tables.marketplace_contracts = [
            contract('cc000000-0000-4000-8000-000000000009', { seller_is_org: true, seller_org_id: ORG_A, buyer_id: 99, buyer_org_id: ORG_C }),
            contract('cc000000-0000-4000-8000-00000000000a', { buyer_is_org: true, buyer_org_id: ORG_A, seller_id: 98, seller_org_id: ORG_C }),
        ];
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).rejects.toMatchObject(GONE);
        h.db.tables.marketplace_contracts.push(contract(C_ORG_SALE, { seller_is_org: true, seller_org_id: ORG_A, buyer_id: B_MEMBER, buyer_org_id: ORG_B }));
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).resolves.toBeTruthy();
    });

    it('another org: a listing of its own that reaches us, or a trade with it; an org id walked blind is the ONE 404', async () => {
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).resolves.toBeTruthy();
        h.db.tables.marketplace_contracts = [];
        h.db.tables.alliance_terms = [];
        change(ORG_A, (o) => { (o.features as { marketplace: Row }).marketplace.cross_org_visible = false; });
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: ORG_A })).rejects.toMatchObject(GONE);
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: 'dd000000-0000-4000-8000-00000000000d' })).rejects.toMatchObject(GONE);
        await expect(readTraderRecord(ORG_B, B_VIEWER, { orgId: 'not-an-org' })).rejects.toMatchObject(GONE);
    });

    it('the seller of a listing we can see, and only of one we can see', async () => {
        const view = await readTraderRecord(ORG_B, B_VIEWER, { listingId: K7.L_ALLIED });
        expect(view.trader).toEqual({ kind: 'guest', label: { handle: K7.CALLSIGN, orgCode: K7.A_CODE } });
        await expect(readTraderRecord(ORG_B, B_VIEWER, { listingId: K7.L_INTERNAL })).rejects.toMatchObject(GONE);
    });

    it('in our org: a member\'s listing off our shelf is no storefront, so the gate decides as by their id', async () => {
        const row = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id) as Row;
        row(K7.L_ALLIED).status = 'paused';
        row(K7.L_INTERNAL).status = 'paused'; // A_MEMBER has no listing on our shelf now
        const named = { userId: A_NAMED_MEMBER, permissions: ['marketplace:view'] };
        const byId = await readTraderRecord(ORG_A, named, { memberId: A_MEMBER }).catch((e: Error) => e);
        expect(byId).toMatchObject(GONE);
        const offShelf: Array<(l: Row) => void> = [
            (l) => { l.status = 'draft'; }, (l) => { l.status = 'paused'; }, (l) => { l.status = 'closed'; },
            (l) => { l.review_hidden_at = '2026-10-02T00:00:00Z'; }, (l) => { l.moderation_closed_at = '2026-10-02T00:00:00Z'; },
            // Active but past its expiry: off the shelf too.
            (l) => { l.expires_at = '2026-10-02T00:00:00Z'; },
        ];
        for (const edit of offShelf) {
            Object.assign(row(K7.L_INTERNAL), { status: 'active', review_hidden_at: null, moderation_closed_at: null, expires_at: null });
            edit(row(K7.L_INTERNAL));
            const byListing = await readTraderRecord(ORG_A, named, { listingId: K7.L_INTERNAL }).catch((e: Error) => e);
            expect(byListing).toMatchObject(GONE);
            expect((byListing as Error).message).toBe((byId as Error).message);
            // Oneself, staff and the member they traded with (C_IN_A) still meet them through it, titles and raters ours.
            await expect(readTraderRecord(ORG_A, { userId: A_MEMBER, permissions: ['marketplace:view'] }, { listingId: K7.L_INTERNAL })).resolves.toBeTruthy();
            await expect(readTraderRecord(ORG_A, STAFF, { listingId: K7.L_INTERNAL })).resolves.toBeTruthy();
            const partner = await readTraderRecord(ORG_A, { userId: A_HOLDER_2, permissions: ['marketplace:view'] }, { listingId: K7.L_INTERNAL });
            expect(partner.ratings.find((r) => r.id === 1)).toMatchObject({ contractTitle: 'Contract 1', raterMemberId: A_HOLDER_2 });
        }
        // The org's own listing off the shelf: the org's record is ours to read anyway.
        row(K7.L_STOCK).status = 'paused';
        await expect(readTraderRecord(ORG_A, named, { listingId: K7.L_STOCK })).resolves.toMatchObject({ trader: { kind: 'org', own: true } });
        // Back on our shelf: a storefront again, for anyone in the org.
        Object.assign(row(K7.L_INTERNAL), { status: 'active', review_hidden_at: null, moderation_closed_at: null, expires_at: null });
        await expect(readTraderRecord(ORG_A, named, { listingId: K7.L_INTERNAL })).resolves.toMatchObject({ trader: { kind: 'member', memberId: A_MEMBER } });
    });
});

describe("the owner's 11-22 answer: a listing says whether its seller's record opens, by the record's own gate", () => {
    const row = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id) as Row;
    /** The listing's word and the record's answer for one viewer, side by side. */
    const both = async (org: string, viewer: { userId: number; permissions: string[] }, listingId: string) => {
        const listing = await readListing(org, listingId, viewer);
        const opens = await readTraderRecord(org, viewer, { listingId }).then(() => true, () => false);
        return { says: listing.recordOpens, opens };
    };
    const named = { userId: A_NAMED_MEMBER, permissions: ['marketplace:view'] };

    it("another member's listing off our shelf: no for a member who never met them, yes for oneself, staff and a trading partner", async () => {
        row(K7.L_ALLIED).status = 'paused';
        row(K7.L_INTERNAL).status = 'paused'; // A_MEMBER has no listing on our shelf now
        expect(await both(ORG_A, named, K7.L_INTERNAL)).toEqual({ says: false, opens: false });
        expect(await both(ORG_A, A_CUSTOMER, K7.L_INTERNAL)).toEqual({ says: false, opens: false });
        expect(await both(ORG_A, { userId: A_MEMBER, permissions: ['marketplace:view'] }, K7.L_INTERNAL)).toEqual({ says: true, opens: true });
        expect(await both(ORG_A, STAFF, K7.L_INTERNAL)).toEqual({ says: true, opens: true });
        expect(await both(ORG_A, { userId: A_HOLDER_2, permissions: ['marketplace:view'] }, K7.L_INTERNAL)).toEqual({ says: true, opens: true });
        // Another live listing of theirs on our shelf is a storefront again: the gate opens it, and the listing says so.
        row(K7.L_ALLIED).status = 'active';
        expect(await both(ORG_A, named, K7.L_INTERNAL)).toEqual({ says: true, opens: true });
    });

    it("on a shelf it relates its seller: ours and another org's; the org's own listing off the shelf still opens the org", async () => {
        expect(await both(ORG_A, named, K7.L_INTERNAL)).toEqual({ says: true, opens: true });
        expect(await both(ORG_B, B_VIEWER, K7.L_ALLIED)).toEqual({ says: true, opens: true });
        row(K7.L_STOCK).status = 'paused';
        expect(await both(ORG_A, named, K7.L_STOCK)).toEqual({ says: true, opens: true });
    });

    it('nobody behind it any more: no, and the record is the ONE 404', async () => {
        row(K7.L_INTERNAL).seller_id = null;
        expect(await both(ORG_A, STAFF, K7.L_INTERNAL)).toEqual({ says: false, opens: false });
    });

    it('the staff view permission comes from the dispatcher: without it the same member is told no', async () => {
        row(K7.L_ALLIED).status = 'paused';
        row(K7.L_INTERNAL).status = 'paused';
        expect((await readListing(ORG_A, K7.L_INTERNAL, { userId: A_HOLDER_1, permissions: ['hr:view', 'marketplace:view'] })).recordOpens).toBe(true);
        expect((await readListing(ORG_A, K7.L_INTERNAL, { userId: A_HOLDER_1 })).recordOpens).toBe(false);
        expect((await readListing(ORG_A, K7.L_INTERNAL)).recordOpens).toBe(false);
    });
});

function change(id: string, edit: (o: Row) => void): void {
    edit(h.db.tables.organizations.find((o) => o.id === id) as Row);
    invalidateFeatureCache(id);
    invalidateOrgEnforcementCache(id);
}

describe('another org reads the record anonymised', () => {
    it('no rater, no contract title or id, the trader as the guest label', async () => {
        const view = await readTraderRecord(ORG_B, B_VIEWER, { listingId: K7.L_ALLIED });
        expect(view.trader).toEqual({ kind: 'guest', label: { handle: K7.CALLSIGN, orgCode: K7.A_CODE } });
        for (const r of view.ratings) {
            expect(r).not.toHaveProperty('raterMemberId');
            expect(r).not.toHaveProperty('contractTitle');
        }
        const wire = JSON.stringify(view);
        for (const leak of [C_IN_A, C_ACROSS, 'Contract', 'User ', 'avatar', 'memberId']) expect(wire).not.toContain(leak);
        expect(view.ratings.map((r) => r.contractKind)).toEqual(['item', 'item']);
    });

    it('our own org reads its member\'s ratings with the contract and the raters who are ours', async () => {
        const view = await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER });
        expect(view.trader).toEqual({ kind: 'member', memberId: A_MEMBER });
        expect(view.ratings.find((r) => r.id === 1)).toMatchObject({ raterMemberId: A_HOLDER_2, contractTitle: 'Contract 1' });
        expect(view.ratings.find((r) => r.id === 3)).toMatchObject({ raterMemberId: null }); // B's member is never named
    });
});

describe('the ratings come a page at a time', () => {
    it('newest first, a page and a cursor, to the end', async () => {
        const first = await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER, limit: 1 });
        expect(first.ratings.map((r) => r.id)).toEqual([3]);
        expect(first.next).toBe(3);
        const second = await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER, limit: 1, after: first.next as number });
        expect(second.ratings.map((r) => r.id)).toEqual([1]);
        expect(second.next).toBeNull();
        expect(second.record.rating).toEqual(first.record.rating); // the summary is the whole record on every page
    });
});

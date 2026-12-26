import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The org as a party
// =============================================================================
// An org listing is answered by ANY holder of marketplace:sell_as_org in that org (lib/db/marketplace/sides.ts,
// resolved through userHoldsPermission against the role's grants: never a role name, never a Client by role id,
// never a departed member, never another org's holder, never the member who is the contract's other side). A member
// without the permission gets the ONE 404 a missing record gets, never a 403 that confirms the trade. The org
// selling off refuses a new listing, offer and accept, and never an act on a live contract. Accept re-checks that
// the listing org still trades and the listing still reaches the proposer's org. The REAL writers run against a
// row-store fake (tests/fixtures/marketplaceFakeDb.ts); only the stores are faked.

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
// Stages are delivered through 036's stage function, stood in on the fake.
const { installK2Machinery } = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');

// v15's mark_delivered is retired (400 in words); the seller delivers the next stage through deliver_stage.
const nextStageOf = (cid: string): number => Number((h.db.tables.marketplace_contract_milestones ?? [])
    .filter((m) => m.contract_id === cid && (m.quantity != null || m.amount_uec != null) && !m.delivered_at)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))[0]?.id);
const deliverNext = (cid: string, userId: number, orgId: string) => mkt.deliverContractStage(cid, nextStageOf(cid), userId, orgId);
const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_CLIENT, A_GONE, A_NAMED_MEMBER, B_MEMBER, B_HOLDER, ACCOUNT_A } = W;

const ONE_404 = { clientCode: 'RECORD_GONE', httpStatus: 404, message: 'That is no longer available.' };
const listing = () => h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!;
const contracts = () => h.db.tables.marketplace_contracts;
const acts = () => h.db.tables.marketplace_contract_acts;
const orgOf = (id: string) => h.db.tables.organizations.find((o) => o.id === id)!;
const setFeatures = (id: string, marketplace: Record<string, unknown>) => {
    orgOf(id).features = { marketplace, finances: { enabled: true } };
    invalidateFeatureCache(id);
};

beforeEach(() => {
    h.db.reset();
    W.seedWorld(h.db);
    installK2Machinery(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** B's member offers to buy 3 of A's org listing. */
async function offerFromB(): Promise<string> {
    const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3 }, B_MEMBER, ORG_B);
    return c.id;
}

describe('an offer on an org listing names the org as the side', () => {
    it('the contract: the org sells (no member), its listing account, both names frozen; the proposer\'s act', async () => {
        const id = await offerFromB();
        const k = contracts().find((c) => c.id === id)!;
        expect(k).toMatchObject({
            seller_is_org: true, seller_id: null, seller_org_id: ORG_A, seller_account_id: ACCOUNT_A, seller_org_name: 'Alpha Freight',
            buyer_is_org: false, buyer_id: B_MEMBER, buyer_org_id: ORG_B, buyer_account_id: null, buyer_org_name: 'Bravo Haulage',
            listing_org_id: ORG_A, proposed_by_id: B_MEMBER, status: 'proposed',
        });
        expect(acts()).toEqual([expect.objectContaining({ contract_id: id, organization_id: ORG_B, actor_id: B_MEMBER, side: 'buyer', as_org: false, act: 'proposed' })]);
    });
});

describe('any holder answers an org listing', () => {
    it('both holders see the offer; the second accepts it, for the org, and the act names them', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_2, ORG_A);
        expect(contracts()[0].status).toBe('accepted');
        expect(listing().quantity_claimed).toBe(3);
        expect(acts().at(-1)).toMatchObject({ act: 'accepted', actor_id: A_HOLDER_2, organization_id: ORG_A, side: 'seller', as_org: true });
    });

    it('the first holder can accept it just as well', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        expect(contracts()[0].status).toBe('accepted');
        expect(acts().at(-1)).toMatchObject({ actor_id: A_HOLDER_1, as_org: true });
    });

    it('two holders accepting at once: one wins, the stock is held once', async () => {
        const id = await offerFromB();
        const results = await Promise.allSettled([
            mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A),
            mkt.acceptMarketplaceContract(id, A_HOLDER_2, ORG_A),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(listing().quantity_claimed).toBe(3);
    });

    it('a custom role merely NAMED "Member" that holds the permission answers too (names never decide)', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_NAMED_MEMBER, ORG_A);
        expect(contracts()[0].status).toBe('accepted');
    });

    it('the holders deliver and cancel for the org; the act says so', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        await deliverNext(id, A_HOLDER_2, ORG_A);
        expect(contracts()[0].status).toBe('delivered');
        // The stage function delivers the contract's one stage and records it.
        const stage = h.db.tables.marketplace_contract_milestones.find((m) => m.contract_id === id)!;
        expect(acts().at(-1)).toMatchObject({ act: 'stage_delivered', actor_id: A_HOLDER_2, side: 'seller', as_org: true, stage_id: stage.id });
    });
});

describe('everyone else gets the ONE 404, the same as a contract that does not exist', () => {
    const MISSING = 'ffffffff-0000-4000-8000-0000000000ff';

    it.each([
        ['a member of the org without the permission', A_MEMBER, ORG_A],
        ['a custom role named "Admin" that does not hold it (it holds marketplace:admin)', A_NAMED_ADMIN, ORG_A],
        ['a Client, though a custom grant gives the Client role the permission', A_CLIENT, ORG_A],
        ['a departed holder', A_GONE, ORG_A],
        ['a holder of another org', B_HOLDER, ORG_B],
    ])('%s', async (_label, userId, orgId) => {
        const id = await offerFromB();
        const missing = await mkt.acceptMarketplaceContract(MISSING, userId, orgId).catch((e) => e);
        expect(missing).toMatchObject(ONE_404);
        for (const attempt of [
            () => mkt.acceptMarketplaceContract(id, userId, orgId),
            () => mkt.cancelMarketplaceContract(id, userId, orgId, 'not mine to cancel'),
            () => deliverNext(id, userId, orgId),
        ]) {
            const err = await attempt().catch((e) => e);
            expect(err).toMatchObject(ONE_404);
            expect(err.httpStatus).toBe(missing.httpStatus);
            expect(err.message).toBe(missing.message);
        }
        expect(contracts()[0].status).toBe('proposed');
        expect(listing().quantity_claimed).toBe(0);
    });

    it('the org listing\'s edit is the ONE 404 to a member without the permission, as a missing listing is', async () => {
        const gone = await updateOrgListing(MISSING, { title: 'x' }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e);
        expect(gone).toMatchObject(ONE_404);
        expect(await updateOrgListing(L_ORG, { title: 'x' }, { organizationId: ORG_A, userId: A_MEMBER }).catch((e) => e)).toMatchObject(ONE_404);
        expect(await updateOrgListing(L_ORG, { title: 'x' }, { organizationId: ORG_A, userId: A_CLIENT }).catch((e) => e)).toMatchObject(ONE_404);
        expect(await updateOrgListing(L_ORG, { title: 'x' }, { organizationId: ORG_B, userId: B_HOLDER }).catch((e) => e)).toMatchObject(ONE_404);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        await updateOrgListing(L_ORG, { title: 'Refined quantanium, sealed' }, { organizationId: ORG_A, userId: A_HOLDER_2 });
        expect(listing().title).toBe('Refined quantanium, sealed');
    });

    it('a new org listing without the permission is refused in words (there is nothing to confirm)', async () => {
        const err = await createOrgListing({ kind: 'item', listingType: 'sell', title: 'Ore', quantity: 1 }, { organizationId: ORG_A, userId: A_MEMBER }).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'NOT_FOR_ORG', httpStatus: 403, message: 'Only people who sell for the org can do that.' });
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });


    it('update_org_listing never reaches a member listing: a holder naming one gets the ONE 404, nothing written', async () => {
        const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000c1';
        h.db.tables.marketplace_listings.push(W.orgListingRow({ id: MEMBER_LISTING, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, account_id: null, status: 'closed' }));
        for (const patch of [{ priceUec: 1 }, { title: 'Taken over' }, { status: 'active' as const }, { visibility: 'platform' as const }, { accountId: ACCOUNT_A }]) {
            expect(await updateOrgListing(MEMBER_LISTING, patch, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e)).toMatchObject(ONE_404);
        }
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)).toMatchObject({ price_uec: 100, status: 'closed', account_id: null });
    });
});

describe('the member listing writers never reach the org\'s listing, a moderator\'s included', () => {
    const marketplaceActions = async () => (await import('../api/actions/marketplace')).marketplaceActions as unknown as
        Record<string, (p: Record<string, unknown>) => Promise<unknown>>;
    const before = () => ({ ...listing() });

    it('a moderator (marketplace:admin, no sell_as_org) cannot reopen, reprice, retitle or retarget it, org selling off', async () => {
        setFeatures(ORG_A, { enabled: true, org_selling: false, cross_org_visible: true, default_account_id: ACCOUNT_A });
        listing().status = 'closed';
        const was = before();
        const err = await mkt.updateMarketplaceListing(L_ORG, { status: 'active', priceUec: 1, title: 'Sold off cheap', visibility: 'allied' }, ORG_A, A_NAMED_ADMIN, true).catch((e) => e);
        expect(err).toMatchObject(ONE_404);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(listing()).toEqual(was);
    });

    it('a moderator cannot delete it', async () => {
        expect(await mkt.deleteMarketplaceListing(L_ORG, ORG_A, A_NAMED_ADMIN, true).catch((e) => e)).toMatchObject(ONE_404);
        expect(h.db.written('marketplace_listings', 'delete')).toEqual([]);
        expect(listing()).toBeDefined();
    });

    it('a Client whose role a custom grant gives every marketplace permission: the same ONE 404 on edit and delete', async () => {
        const actions = await marketplaceActions();
        const user = { permissions: ['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:admin', W.SELL] };
        const was = before();
        expect(await actions['marketplace:update_listing']({ listingId: L_ORG, organizationId: ORG_A, userId: A_CLIENT, user, priceUec: 2, title: 'Client set this' }).catch((e) => e))
            .toMatchObject(ONE_404);
        expect(await actions['marketplace:delete_listing']({ listingId: L_ORG, organizationId: ORG_A, userId: A_CLIENT, user }).catch((e) => e))
            .toMatchObject(ONE_404);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(h.db.written('marketplace_listings', 'delete')).toEqual([]);
        expect(listing()).toEqual(was);
    });

    it('The owner\'s end date is a date or none, written as ISO; anything else is refused before a column is written', async () => {
        const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000c3';
        h.db.tables.marketplace_listings.push(W.orgListingRow({ id: MEMBER_LISTING, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, account_id: null, status: 'expired', expires_at: '2026-01-01T00:00:00Z' }));
        const row = () => h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING);
        await expect(mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active', expiresAt: 'next tuesday' }, ORG_A, A_MEMBER, false)).rejects.toThrow('The expiry is not a date.');
        expect(row()?.status).toBe('expired');
        expect(row()?.expires_at).toBe('2026-01-01T00:00:00Z');
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active', expiresAt: '2027-03-01T12:00:00+01:00' }, ORG_A, A_MEMBER, false);
        expect(row()).toMatchObject({ status: 'active', expires_at: '2027-03-01T11:00:00.000Z' });
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { expiresAt: null }, ORG_A, A_MEMBER, false);
        expect(row()?.expires_at).toBeNull();
    });

    it('a moderator still edits and deletes a member\'s listing (v15)', async () => {
        const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000c2';
        h.db.tables.marketplace_listings.push(W.orgListingRow({ id: MEMBER_LISTING, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, account_id: null }));
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { title: 'Moderated title' }, ORG_A, A_NAMED_ADMIN, true);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)?.title).toBe('Moderated title');
        await mkt.deleteMarketplaceListing(MEMBER_LISTING, ORG_A, A_NAMED_ADMIN, true);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)).toBeUndefined();
    });
});

describe('a moderator\'s close holds against the org\'s holders', () => {
    it('a holder\'s update_org_listing { status: active } on a moderator-closed org listing is refused, nothing written', async () => {
        listing().status = 'closed';
        listing().moderation_closed_at = '2026-10-20T00:00:00Z';
        const err = await updateOrgListing(L_ORG, { status: 'active' }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e);
        expect(err).toMatchObject({ message: 'This listing was closed by a moderator and cannot be reopened.' });
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(listing().status).toBe('closed');
        // Edits that do not reopen it still land (the close is the moderator's, the listing the org's).
        await updateOrgListing(L_ORG, { title: 'Refined quantanium, recut' }, { organizationId: ORG_A, userId: A_HOLDER_1 });
        expect(listing()).toMatchObject({ title: 'Refined quantanium, recut', status: 'closed' });
    });
});

// Put back on sale on an end date already past, the clock's next run would expire it again and resolve its offers again:
// either writer refuses it in words, asking for a new end date; an end date still ahead may be kept, and none stands.
describe('back on sale ends ahead or never, by either writer', () => {
    const past = () => new Date(Date.now() - 60 * 60_000).toISOString();
    const ahead = () => new Date(Date.now() + 14 * 86_400_000).toISOString();
    const ENDED = { clientCode: 'LISTING_ENDED', httpStatus: 409, message: 'This listing\'s end date has passed. Choose when it ends to put it back on sale.' };

    it('the owner\'s update_listing: its own past end date, or a past one sent, is refused and nothing written; a fresh one or none stands', async () => {
        const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000c4';
        const ended = past();
        h.db.tables.marketplace_listings.push(W.orgListingRow({ id: MEMBER_LISTING, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, account_id: null, status: 'closed', expires_at: ended }));
        const row = () => h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)!;
        expect(await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active' }, ORG_A, A_MEMBER, false).catch((e) => e)).toMatchObject(ENDED);
        expect(await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active', expiresAt: past() }, ORG_A, A_MEMBER, false).catch((e) => e)).toMatchObject(ENDED);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(row()).toMatchObject({ status: 'closed', expires_at: ended });
        const fresh = ahead();
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active', expiresAt: fresh }, ORG_A, A_MEMBER, false);
        expect(row()).toMatchObject({ status: 'active', expires_at: fresh });
        // Off sale and back keeping an end date still ahead; then on a past one, with none sent instead.
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'closed' }, ORG_A, A_MEMBER, false);
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(row()).toMatchObject({ status: 'active', expires_at: fresh });
        Object.assign(row(), { status: 'closed', expires_at: past() });
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { status: 'active', expiresAt: null }, ORG_A, A_MEMBER, false);
        expect(row()).toMatchObject({ status: 'active', expires_at: null });
    });

    it('the org\'s update_org_listing: the same, for a holder', async () => {
        const ended = past();
        Object.assign(listing(), { status: 'closed', expires_at: ended });
        expect(await updateOrgListing(L_ORG, { status: 'active' }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e)).toMatchObject(ENDED);
        expect(await updateOrgListing(L_ORG, { status: 'active', expiresAt: past() }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e)).toMatchObject(ENDED);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(listing()).toMatchObject({ status: 'closed', expires_at: ended });
        const fresh = ahead();
        await updateOrgListing(L_ORG, { status: 'active', expiresAt: fresh }, { organizationId: ORG_A, userId: A_HOLDER_1 });
        expect(listing()).toMatchObject({ status: 'active', expires_at: fresh });
        Object.assign(listing(), { status: 'closed', expires_at: past() });
        await updateOrgListing(L_ORG, { status: 'active', expiresAt: null }, { organizationId: ORG_A, userId: A_HOLDER_1 });
        expect(listing()).toMatchObject({ status: 'active', expires_at: null });
    });
});

describe('nobody answers for the org on a trade they are a party to', () => {
    it('a holder buying from their own org as a member stands on the buyer side only', async () => {
        const k = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_HOLDER_1, ORG_A);
        // The proposer cannot accept their own offer, holder or not.
        await expect(mkt.acceptMarketplaceContract(k.id, A_HOLDER_1, ORG_A)).rejects.toThrow(/You proposed this contract/);
        await mkt.acceptMarketplaceContract(k.id, A_HOLDER_2, ORG_A);
        // Nor deliver the org's goods to themselves: they are the buyer here.
        await expect(deliverNext(k.id, A_HOLDER_1, ORG_A)).rejects.toThrow(/Only the seller delivers a stage/);
        expect(contracts()[0].status).toBe('accepted');
        await deliverNext(k.id, A_HOLDER_2, ORG_A);
        await mkt.confirmContractReceived(k.id, A_HOLDER_1, ORG_A);
        expect(contracts()[0].status).toBe('completed');
        expect(acts().at(-1)).toMatchObject({ act: 'received', actor_id: A_HOLDER_1, side: 'buyer', as_org: false });
    });
});

describe('org selling off refuses new, and never an act on a live contract', () => {
    const sellingOff = () => setFeatures(ORG_A, { enabled: true, cross_org_visible: true, default_account_id: ACCOUNT_A });

    it('a new org listing: ORG_SELLING_OFF (409), nothing written', async () => {
        sellingOff();
        const err = await createOrgListing({ kind: 'item', listingType: 'sell', title: 'Ore', quantity: 1 }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'ORG_SELLING_OFF', httpStatus: 409, message: 'The org isn\'t trading as itself. An admin turns it on in Modules.' });
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });

    it('Finances off reads org selling off, its flag kept: ORG_SELLING_OFF on a new listing and a new offer', async () => {
        orgOf(ORG_A).features = { marketplace: { enabled: true, org_selling: true, cross_org_visible: true, default_account_id: ACCOUNT_A }, finances: { enabled: false } };
        invalidateFeatureCache(ORG_A);
        const err = await createOrgListing({ kind: 'item', listingType: 'sell', title: 'Ore', quantity: 1 }, { organizationId: ORG_A, userId: A_HOLDER_1 }).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'ORG_SELLING_OFF', httpStatus: 409 });
        await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, A_MEMBER, ORG_A)).rejects.toMatchObject({ clientCode: 'ORG_SELLING_OFF' });
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
        expect(contracts()).toEqual([]);
    });

    it('a new offer: refused in words to the org\'s own member, absent (the ONE 404) to another org', async () => {
        sellingOff();
        await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, A_MEMBER, ORG_A)).rejects.toMatchObject({ clientCode: 'ORG_SELLING_OFF' });
        await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).rejects.toMatchObject(ONE_404);
        expect(contracts()).toEqual([]);
    });

    it('an offer made before it went off cannot be accepted: ORG_SELLING_OFF, nothing held', async () => {
        const id = await offerFromB();
        sellingOff();
        await expect(mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'ORG_SELLING_OFF' });
        expect(contracts()[0].status).toBe('proposed');
        expect(listing().quantity_claimed).toBe(0);
    });

    it('a closed org listing is not put back on sale', async () => {
        listing().status = 'closed';
        sellingOff();
        await expect(updateOrgListing(L_ORG, { status: 'active' }, { organizationId: ORG_A, userId: A_HOLDER_1 })).rejects.toMatchObject({ clientCode: 'ORG_SELLING_OFF' });
        expect(listing().status).toBe('closed');
    });

    it('a live contract runs to the end: deliver, confirm, both ratings, all with selling off', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        sellingOff();
        await deliverNext(id, A_HOLDER_2, ORG_A);
        await mkt.confirmContractReceived(id, B_MEMBER, ORG_B);
        expect(contracts()[0].status).toBe('completed');
        await mkt.rateMarketplaceContract(id, 5, 'Fast', A_HOLDER_1, ORG_A);
        await mkt.rateMarketplaceContract(id, 4, null, B_MEMBER, ORG_B);
        const ratings = h.db.tables.marketplace_ratings;
        // The org side rated the member; the member rated the org, as the org.
        expect(ratings).toEqual([
            expect.objectContaining({ rater_id: A_HOLDER_1, rater_role: 'seller', ratee_id: B_MEMBER, ratee_org_id: null }),
            expect.objectContaining({ rater_id: B_MEMBER, rater_role: 'buyer', ratee_id: null, ratee_org_id: ORG_A }),
        ]);
    });

    it('a live contract can still be cancelled by the org side, with its reason', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        sellingOff();
        await mkt.cancelMarketplaceContract(id, A_HOLDER_2, ORG_A, 'Stock went to the war effort');
        expect(contracts()[0]).toMatchObject({ status: 'cancelled', cancel_reason: 'Stock went to the war effort' });
        expect(listing().quantity_claimed).toBe(0);
        expect(acts().at(-1)).toMatchObject({ act: 'cancelled', actor_id: A_HOLDER_2, as_org: true });
    });
});

describe('an offer on a listing that is not active', () => {
    it('an offer on our own org listing that is not active is refused in words (409), never a bare error; another org gets the ONE 404', async () => {
        for (const status of ['paused', 'closed', 'draft']) {
            listing().status = status;
            const err = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, A_MEMBER, ORG_A).catch((e) => e);
            expect(err, status).toMatchObject({ clientCode: 'LISTING_NOT_OPEN', httpStatus: 409, message: 'This listing isn\'t taking offers right now.' });
            await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B), status).rejects.toMatchObject(ONE_404);
        }
        expect(contracts()).toEqual([]);
    });
});

describe('a cancel frees a sold-out org listing: it reopens only while the org sells as itself (a reopening is refused off)', () => {
    const soldOut = async (): Promise<string> => {
        listing().quantity = 3;
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        expect(listing()).toMatchObject({ status: 'closed', quantity_claimed: 3 });
        return id;
    };

    it('org selling off: the units go back and the listing stays closed', async () => {
        const id = await soldOut();
        setFeatures(ORG_A, { enabled: true, cross_org_visible: true, default_account_id: ACCOUNT_A });
        await mkt.cancelMarketplaceContract(id, A_HOLDER_2, ORG_A, 'Stock went to the war effort');
        expect(contracts()[0].status).toBe('cancelled');
        expect(listing()).toMatchObject({ status: 'closed', quantity_claimed: 0 });
    });

    it('org selling on: the same cancel puts it back on sale', async () => {
        const id = await soldOut();
        await mkt.cancelMarketplaceContract(id, A_HOLDER_2, ORG_A, 'Stock went to the war effort');
        expect(listing()).toMatchObject({ status: 'active', quantity_claimed: 0 });
    });
});

describe('a listing a contract or report names is closed, never deleted', () => {
    const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000b1';
    const seedMemberListing = () => h.db.tables.marketplace_listings.push({ id: MEMBER_LISTING, organization_id: ORG_A, seller_id: A_MEMBER, by_org: false, status: 'active' });
    const LISTING_IN_USE = { clientCode: 'LISTING_IN_USE', httpStatus: 409, message: 'Contracts or reports name this listing, so it stays on record. Take it off sale instead.' };

    it('a contract names it: LISTING_IN_USE, the listing stays', async () => {
        seedMemberListing();
        h.db.tables.marketplace_contracts.push({ id: 'k-old', listing_id: MEMBER_LISTING, listing_org_id: ORG_A, status: 'cancelled' });
        await expect(mkt.deleteMarketplaceListing(MEMBER_LISTING, ORG_A, A_MEMBER, false)).rejects.toMatchObject(LISTING_IN_USE);
        expect(h.db.written('marketplace_listings', 'delete')).toEqual([]);
    });

    it('a report names it: the same', async () => {
        seedMemberListing();
        h.db.tables.marketplace_reports.push({ id: 1, listing_id: MEMBER_LISTING, listing_org_id: ORG_A, status: 'dismissed' });
        await expect(mkt.deleteMarketplaceListing(MEMBER_LISTING, ORG_A, A_MEMBER, false)).rejects.toMatchObject(LISTING_IN_USE);
        expect(h.db.written('marketplace_listings', 'delete')).toEqual([]);
    });

    it('nothing names it: deleted. Someone else\'s: the one 404, as a missing listing, and nothing is said about its use', async () => {
        seedMemberListing();
        h.db.tables.marketplace_contracts.push({ id: 'k-old', listing_id: MEMBER_LISTING, listing_org_id: ORG_A, status: 'cancelled' });
        await expect(mkt.deleteMarketplaceListing(MEMBER_LISTING, ORG_A, A_HOLDER_1, false)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        expect(h.db.written('marketplace_listings', 'delete')).toEqual([]);
        h.db.tables.marketplace_contracts = [];
        await mkt.deleteMarketplaceListing(MEMBER_LISTING, ORG_A, A_MEMBER, false);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)).toBeUndefined();
    });
});

describe('a cancel says why', () => {
    it.each([[undefined], [''], ['   ']])('no reason (%j) is CANCEL_NEEDS_REASON (400), and nothing moves', async (reason) => {
        const id = await offerFromB();
        await expect(mkt.cancelMarketplaceContract(id, B_MEMBER, ORG_B, reason as string | undefined))
            .rejects.toMatchObject({ clientCode: 'CANCEL_NEEDS_REASON', httpStatus: 400, message: 'Say why. The other side reads it on the contract.' });
        expect(contracts()[0].status).toBe('proposed');
    });

    it('a reason is kept to 250 characters', async () => {
        const id = await offerFromB();
        await mkt.cancelMarketplaceContract(id, B_MEMBER, ORG_B, `  ${'x'.repeat(300)}  `);
        expect(contracts()[0].cancel_reason).toBe('x'.repeat(250));
    });
});

describe('accept re-checks the listing org and its reach to the proposer', () => {
    const NO_LONGER_REACHES = { clientCode: 'NO_LONGER_REACHES', httpStatus: 409, message: 'This listing no longer reaches your org, so the offer can\'t be accepted.' };
    const refusedNothingHeld = async (id: string) => {
        await expect(mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A)).rejects.toMatchObject(NO_LONGER_REACHES);
        expect(contracts()[0].status).toBe('proposed');
        expect(listing().quantity_claimed).toBe(0);
    };
    const alliance = (status: string) => {
        h.db.tables.org_alliances = [{ id: 1, org_a_id: ORG_A, org_b_id: ORG_B, status, type: 'Alliance' }];
        h.db.tables.alliance_terms = [{ id: 't-a-b', organization_id: ORG_A, partner_org_id: ORG_B, alliance_id: 1, kind: 'allied_trade', state: 'in_force', inherited: true }];
    };

    it('still live: accepted', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        expect(contracts()[0].status).toBe('accepted');
    });

    it('the listing org stopped trading beyond itself (a platform listing, no alliance)', async () => {
        const id = await offerFromB();
        setFeatures(ORG_A, { enabled: true, org_selling: true, cross_org_visible: false, default_account_id: ACCOUNT_A });
        await refusedNothingHeld(id);
    });

    it('the proposer\'s org stopped trading beyond itself', async () => {
        const id = await offerFromB();
        setFeatures(ORG_B, { enabled: true, cross_org_visible: false });
        await refusedNothingHeld(id);
    });

    it('without Trade beyond, a live alliance still carries a platform listing; an ended one does not', async () => {
        const id = await offerFromB();
        setFeatures(ORG_B, { enabled: true, cross_org_visible: false });
        alliance('Ended');
        await refusedNothingHeld(id);
        alliance('Active');
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        expect(contracts()[0].status).toBe('accepted');
    });

    it('an allied listing whose alliance ended', async () => {
        alliance('Active');
        listing().visibility = 'allied';
        const id = await offerFromB();
        alliance('Ended');
        await refusedNothingHeld(id);
    });

    it('a listing pulled back into its org (internal): not even an ally reaches it', async () => {
        const id = await offerFromB();
        alliance('Active');
        listing().visibility = 'internal';
        await refusedNothingHeld(id);
    });

    it.each([
        ['suspended', (o: Record<string, unknown>) => { o.suspended_at = '2026-10-20T00:00:00Z'; }],
        ['locked (over its tier\'s cap, no grace)', (o: Record<string, unknown>) => { o.pricing_tier = 'small'; o.member_count = 9; }],
        ['switched Marketplace off', (o: Record<string, unknown>) => { o.features = { marketplace: { enabled: false, cross_org_visible: true } }; }],
    ])('the proposer\'s org is %s', async (_label, change) => {
        const id = await offerFromB();
        change(orgOf(ORG_B));
        invalidateFeatureCache(ORG_B);
        invalidateOrgEnforcementCache(ORG_B);
        await refusedNothingHeld(id);
    });

    it('the listing\'s own org is suspended (read for any accept across orgs)', async () => {
        const id = await offerFromB();
        orgOf(ORG_A).suspended_at = '2026-10-20T00:00:00Z';
        invalidateOrgEnforcementCache(ORG_A);
        await refusedNothingHeld(id);
    });

    it('a live contract never re-checks reach: delivered and confirmed after the alliance and Trade beyond are gone', async () => {
        const id = await offerFromB();
        await mkt.acceptMarketplaceContract(id, A_HOLDER_1, ORG_A);
        setFeatures(ORG_A, { enabled: true, org_selling: true, cross_org_visible: false, default_account_id: ACCOUNT_A });
        setFeatures(ORG_B, { enabled: true, cross_org_visible: false });
        await deliverNext(id, A_HOLDER_1, ORG_A);
        await mkt.confirmContractReceived(id, B_MEMBER, ORG_B);
        expect(contracts()[0].status).toBe('completed');
    });
});

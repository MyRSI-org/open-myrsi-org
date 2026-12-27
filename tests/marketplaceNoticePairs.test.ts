// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Every resolve path of the Marketplace's owed work
// =============================================================================
// marketplace_offer, owed in the LISTING's org by its owner side, closes on: the accept (named to the acceptor), either
// side's cancel, the listing closed (its owner, a holder, its last unit reserved), taken down, expired or hidden (the
// clock's and the desk's export), Marketplace or org selling off on either side (the offer withdrawn in fixed words), either
// member gone and the proposer's org deleted. marketplace_confirm, owed in the BUYER's org once every stage is delivered,
// closes on: the confirm (named to the confirmer), either side's cancel, the buyer member gone and the seller's org deleted.
// Every close is scoped to the org the rows live in. The real writers and the real notify()/resolveNotifications run on the
// row-store fake; the push transport is a spy.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { MARKETPLACE_WORDS } = await import('../lib/marketplace');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

// v15's mark_delivered is retired (400 in words); the seller delivers the next stage through deliver_stage.
const nextStageOf = (cid: string): number => Number((h.db.tables.marketplace_contract_milestones ?? [])
    .filter((m) => m.contract_id === cid && (m.quantity != null || m.amount_uec != null) && !m.delivered_at)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))[0]?.id);
const deliverNext = (cid: string, userId: number, orgId: string) => mkt.deliverContractStage(cid, nextStageOf(cid), userId, orgId);
const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { updateOrgFeatures, invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const notices = await import('../lib/db/marketplace/notices');
const { runMarketplaceClock } = await import('../lib/db/marketplace/clock');
const { marketplaceMemberGone, marketplaceOrgGone } = await import('../lib/db/marketplace/gone');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { platformDecideReport } = await import('../lib/db/marketplace/moderation');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_NAMED_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_MEMBER_A, L_ORG_WANT } = K;
const { B_HOLDER_2 } = N;
const OFFER = 'marketplace_offer';
const CONFIRM = 'marketplace_confirm';
const REASON = 'Changed my mind about the run';
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const A_HOLDERS = [A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER];

const rows = (type: string, org: string, cid: string) => N.noticeRows(h.db, { type, org, contractId: cid });
const openIn = (type: string, org: string, cid: string) => N.noticeRows(h.db, { type, org, contractId: cid, open: true }).map((n) => Number(n.user_id)).sort((a, b) => a - b);
const resolvedBy = (type: string, org: string, cid: string) => [...new Set(rows(type, org, cid).map((n) => n.resolved_by ?? null))];
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const stages = (cid: string) => K.stagesOf(h.db, cid);
const resetCaches = () => { for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); } };

/** A decoy owed row on the same subject in the OTHER org: a resolve scoped to the wrong org would close it. */
function decoy(type: string, org: string, cid: string, userId: number): Row {
    const row: Row = { id: `decoy-${type}-${org}`, organization_id: org, user_id: userId, type, kind: 'action', category: 'trade', source: 'marketplace', source_id: cid, title: 't', created_at: new Date().toISOString() };
    h.db.tables.notifications.push(row);
    return row;
}

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    resetCaches();
});

const offerOnOrgListing = async (by: [number, string] = [B_MEMBER, ORG_B], extra: Record<string, unknown> = {}) =>
    (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, ...extra }, by[0], by[1])).id;
const offerOnMemberListing = async (by = A_NAMED_ADMIN, quantity = 2) =>
    (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity }, by, ORG_A)).id;

describe('marketplace_offer: written with the offer, in the listing\'s org, to its owner side', () => {
    it('an org listing: every holder there less the proposer; a member listing: its owner', async () => {
        const cid = await offerOnOrgListing();
        expect(openIn(OFFER, ORG_A, cid)).toEqual(A_HOLDERS);
        expect(rows(OFFER, ORG_A, cid).every((n) => n.kind === 'action' && n.category === 'trade' && n.source === 'marketplace' && n.link === `?view=marketplace&contract=${cid}`)).toBe(true);
        expect(N.noticeRows(h.db, { type: OFFER, org: ORG_B })).toEqual([]);
        const mine = await offerOnMemberListing();
        expect(openIn(OFFER, ORG_A, mine)).toEqual([A_MEMBER]);
    });
});

describe('marketplace_offer: every path that closes it', () => {
    it('the accept closes every holder\'s row, named to the acceptor, in the listing\'s org only', async () => {
        const cid = await offerOnOrgListing();
        const other = decoy(OFFER, ORG_B, cid, B_HOLDER);
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual([`user:${A_HOLDER_1}`]);
        expect(other.resolved_at ?? null).toBeNull();
    });

    it('the owner side\'s cancel closes it, named to the canceller', async () => {
        const cid = await offerOnOrgListing();
        await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual([`user:${A_HOLDER_2}`]);
    });

    it('the proposer\'s cancel from another org closes it in the listing\'s org (system:cancelled), and nowhere else', async () => {
        const cid = await offerOnOrgListing();
        const other = decoy(OFFER, ORG_B, cid, B_HOLDER);
        await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:cancelled']);
        expect(other.resolved_at ?? null).toBeNull();
    });

    it('a holder closes the org listing: its open offers close (system:listing_closed)', async () => {
        const cid = await offerOnOrgListing();
        await updateOrgListing(L_ORG, { status: 'closed' }, { organizationId: ORG_A, userId: A_HOLDER_1, permissions: [] });
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:listing_closed']);
    });

    it('the owner closes a member listing: its offer closes; a non-owner\'s close is the one 404 and closes nothing', async () => {
        const cid = await offerOnMemberListing();
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_HOLDER_2, false)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:listing_closed']);
    });

    it('an accept that reserves the last unit closes the listing: the other offers on it close too', async () => {
        const first = await offerOnMemberListing(A_NAMED_ADMIN, 5);
        const second = await offerOnMemberListing(A_HOLDER_1, 2);
        await mkt.acceptMarketplaceContract(first, A_MEMBER, ORG_A);
        expect(listing(L_MEMBER_A).status).toBe('closed');
        expect(resolvedBy(OFFER, ORG_A, first)).toEqual([`user:${A_MEMBER}`]);
        expect(openIn(OFFER, ORG_A, second)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, second)).toEqual(['system:listing_closed']);
    });

    it('an accept that takes the last unit of a listing an era paused: still paused, and the other offers on it close too', async () => {
        const first = await offerOnMemberListing(A_NAMED_ADMIN, 5);
        const second = await offerOnMemberListing(A_HOLDER_1, 2);
        Object.assign(listing(L_MEMBER_A), { status: 'paused' });
        await mkt.acceptMarketplaceContract(first, A_MEMBER, ORG_A);
        expect(listing(L_MEMBER_A).status).toBe('paused');
        expect(openIn(OFFER, ORG_A, second)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, second)).toEqual(['system:listing_closed']);
    });

    it('an accept that leaves units: the other offers stay owed', async () => {
        const first = await offerOnMemberListing(A_NAMED_ADMIN, 2);
        const second = await offerOnMemberListing(A_HOLDER_1, 2);
        await mkt.acceptMarketplaceContract(first, A_MEMBER, ORG_A);
        expect(openIn(OFFER, ORG_A, second)).toEqual([A_MEMBER]);
    });

    it('the platform takes the listing down: its offers close in the listing\'s org (system:taken_down)', async () => {
        const cid = await offerOnOrgListing();
        h.db.tables.marketplace_reports.push({ id: 41, listing_id: L_ORG, listing_org_id: ORG_A, queue: 'platform', status: 'open', reporter_id: B_MEMBER, reporter_org_id: ORG_B });
        await platformDecideReport({ reportId: 41, action: 'actioned', closeListing: true, words: 'Taken down.' }, 'platform-admin');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:taken_down']);
    });

    it('expired or hidden (the clock\'s and the desk\'s export): every proposed offer on the listing closes, nothing else', async () => {
        const cid = await offerOnOrgListing();
        const mine = await offerOnMemberListing();
        await notices.resolveListingOffers(ORG_A, L_ORG, 'expired');
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:expired']);
        expect(openIn(OFFER, ORG_A, mine)).toEqual([A_MEMBER]);
        await notices.resolveListingOffers(ORG_A, L_MEMBER_A, 'hidden');
        expect(resolvedBy(OFFER, ORG_A, mine)).toEqual(['system:hidden']);
    });

    it('Marketplace turned off on the owner\'s side: the offer is withdrawn in fixed words, its rows close, the proposer is told', async () => {
        const cid = await offerOnOrgListing();
        await updateOrgFeatures({ marketplace: { enabled: false } }, ORG_A, A_NAMED_ADMIN);
        expect(contract(cid)).toMatchObject({ status: 'cancelled', cancel_reason: 'The org stopped trading here.' });
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:withdrawn']);
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, cid)).toEqual([B_MEMBER]);
    });

    it('Marketplace turned off on the proposer\'s side: withdrawn, closed in the listing\'s org; nobody in the switched-off org told', async () => {
        const cid = await offerOnOrgListing();
        await updateOrgFeatures({ marketplace: { enabled: false } }, ORG_B, B_HOLDER);
        expect(contract(cid).status).toBe('cancelled');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(N.noticeRows(h.db, { org: ORG_B })).toEqual([]);
    });

    it('org selling off on the owner\'s side: the org listing\'s offers are withdrawn, a member listing\'s are not', async () => {
        const cid = await offerOnOrgListing();
        const mine = await offerOnMemberListing();
        await updateOrgFeatures({ marketplace: { org_selling: false } }, ORG_A, A_NAMED_ADMIN);
        expect(contract(cid).status).toBe('cancelled');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(contract(mine).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, mine)).toEqual([A_MEMBER]);
    });

    it('org selling off on the proposer\'s side (an offer made for the org): withdrawn, closed in the listing\'s org', async () => {
        const cid = await offerOnOrgListing([B_HOLDER, ORG_B], { asOrg: true });
        expect(openIn(OFFER, ORG_A, cid)).toEqual(A_HOLDERS);
        await updateOrgFeatures({ marketplace: { org_selling: false } }, ORG_B, B_HOLDER_2);
        expect(contract(cid).status).toBe('cancelled');
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:withdrawn']);
        // The proposer acted for B and still holds the permission: they hear it; the admin who switched does not.
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, cid)).toEqual([B_HOLDER]);
    });

    it('Finances off reads org selling off: the org\'s offers are withdrawn too (the flag is kept)', async () => {
        const cid = await offerOnOrgListing();
        await updateOrgFeatures({ finances: { enabled: false } }, ORG_A, A_NAMED_ADMIN);
        expect(contract(cid).status).toBe('cancelled');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
    });

    it('a switch-off never touches a live contract, and its rows', async () => {
        const cid = await offerOnOrgListing();
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await updateOrgFeatures({ marketplace: { enabled: false } }, ORG_A, A_NAMED_ADMIN);
        expect(contract(cid).status).toBe('accepted');
    });

    it('either member gone: the owner member, or the proposer member in another org, closes it (system:gone)', async () => {
        const mine = await offerOnMemberListing();
        await notices.resolveOwedOnMemberGone(ORG_A, A_MEMBER);
        expect(resolvedBy(OFFER, ORG_A, mine)).toEqual(['system:gone']);
        const cid = await offerOnOrgListing();
        await notices.resolveOwedOnMemberGone(ORG_B, B_MEMBER);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:gone']);
    });

    it('a holder gone: only their own copy closes; the other holders still owe it', async () => {
        const cid = await offerOnOrgListing();
        await notices.resolveOwedOnMemberGone(ORG_A, A_HOLDER_2);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_HOLDER_1, A_NAMED_MEMBER]);
    });

    it('the proposer\'s org deleted (the org sweep): its offers stop being owed in the listing\'s org; an offer inside A stands', async () => {
        const cid = await offerOnOrgListing();
        const mine = await offerOnMemberListing();
        await notices.resolveOwedOnOrgDeleted(ORG_B);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:org_deleted']);
        expect(openIn(OFFER, ORG_A, mine)).toEqual([A_MEMBER]);
    });

    it('withdrawOffer (gone.ts and the clock): proposed only, claim-first, once', async () => {
        const cid = await offerOnOrgListing();
        const c = contract(cid) as unknown as Parameters<typeof notices.withdrawOffer>[0];
        expect(await notices.withdrawOffer(c, 'reach_lost')).toBe(true);
        expect(contract(cid).cancel_reason).toBe(notices.OFFER_WITHDRAWN_WORDS.reach_lost);
        expect(await notices.withdrawOffer(c, 'gone')).toBe(false);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
    });
});

describe('marketplace_offer: a close that is undone owes it again (the offer can be accepted again)', () => {
    it('the last unit\'s accept cancelled: the listing reopens and the other offer is owed again, once', async () => {
        const first = await offerOnMemberListing(A_NAMED_ADMIN, 5);
        const second = await offerOnMemberListing(A_HOLDER_1, 5);
        await mkt.acceptMarketplaceContract(first, A_MEMBER, ORG_A);
        expect(openIn(OFFER, ORG_A, second)).toEqual([]);
        await mkt.cancelMarketplaceContract(first, A_MEMBER, ORG_A, REASON);
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(contract(second).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, second)).toEqual([A_MEMBER]);
        expect(rows(OFFER, ORG_B, second)).toEqual([]);
        // Owed again, then answered as any offer is.
        await mkt.acceptMarketplaceContract(second, A_MEMBER, ORG_A);
        expect(openIn(OFFER, ORG_A, second)).toEqual([]);
    });

    it('the owner closes and reopens a member listing: owed again; a save that finds it already on sale writes nothing more', async () => {
        const cid = await offerOnMemberListing();
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(rows(OFFER, ORG_A, cid).length).toBe(2);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
        // Closed by a path that left the offer owed: the reopen finds its open row and writes no second one.
        listing(L_MEMBER_A).status = 'closed';
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(rows(OFFER, ORG_A, cid).length).toBe(2);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
    });

    it('a holder closes and reopens the org listing: every holder owes it again, never the proposer\'s org', async () => {
        const cid = await offerOnOrgListing();
        const actor = { organizationId: ORG_A, userId: A_HOLDER_1, permissions: [] };
        await updateOrgListing(L_ORG, { status: 'closed' }, actor);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        await updateOrgListing(L_ORG, { status: 'active' }, actor);
        expect(openIn(OFFER, ORG_A, cid)).toEqual(A_HOLDERS);
        expect(rows(OFFER, ORG_B, cid)).toEqual([]);
    });
});

/** The org sells three to `buyer` in two stages, accepted by A's first holder. */
async function stagedSale(buyer: [number, string], extra: Record<string, unknown> = {}): Promise<{ cid: string; s1: Row; s2: Row }> {
    const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }], ...extra }, buyer[0], buyer[1])).id;
    await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
    const [s1, s2] = stages(cid);
    return { cid, s1, s2 };
}

async function deliveredSale(buyer: [number, string] = [B_MEMBER, ORG_B], extra: Record<string, unknown> = {}): Promise<string> {
    const { cid, s1, s2 } = await stagedSale(buyer, extra);
    await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
    await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
    expect(contract(cid).status).toBe('delivered');
    return cid;
}

describe('marketplace_confirm: written once every stage is delivered, in the buyer\'s org', () => {
    it('a member buyer: a stage before the last tells them; the last owes them the confirmation', async () => {
        const { cid, s1, s2 } = await stagedSale([B_MEMBER, ORG_B]);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_stage_delivered', ORG_B, cid)).toEqual([B_MEMBER]);
        expect(rows(CONFIRM, ORG_B, cid)).toEqual([]);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([B_MEMBER]);
        expect(N.toldIn(h.db, 'marketplace_stage_delivered', ORG_B, cid)).toEqual([B_MEMBER]);
        expect(rows(CONFIRM, ORG_B, cid)[0]).toMatchObject({ kind: 'action', category: 'trade', source: 'marketplace' });
    });

    it('an org buyer: every holder of the buyer org; the org buying from its own member: its holders, never the seller', async () => {
        const cid = await deliveredSale([B_HOLDER, ORG_B], { asOrg: true });
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
        const own = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(own, A_HOLDER_1, ORG_A);
        await deliverNext(own, A_MEMBER, ORG_A);
        expect(openIn(CONFIRM, ORG_A, own)).toEqual(A_HOLDERS);
    });
});

describe('marketplace_confirm: every path that closes it', () => {
    it('the confirm, named to the confirmer, in the buyer\'s org only', async () => {
        const cid = await deliveredSale();
        const other = decoy(CONFIRM, ORG_A, cid, A_HOLDER_2);
        await mkt.confirmContractReceived(cid, B_MEMBER, ORG_B);
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([]);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual([`user:${B_MEMBER}`]);
        expect(other.resolved_at ?? null).toBeNull();
    });

    it('the buyer\'s cancel, named to them', async () => {
        const cid = await deliveredSale();
        await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual([`user:${B_MEMBER}`]);
    });

    it('the seller\'s cancel from another org: closed in the buyer\'s org (system:cancelled)', async () => {
        const cid = await deliveredSale();
        await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([]);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual(['system:cancelled']);
    });

    it('the buyer member gone (system:gone); the seller member gone leaves it owed', async () => {
        const own = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(own, A_HOLDER_1, ORG_A);
        await deliverNext(own, A_MEMBER, ORG_A);
        await notices.resolveOwedOnMemberGone(ORG_A, A_MEMBER);
        expect(openIn(CONFIRM, ORG_A, own)).toEqual(A_HOLDERS);
        const cid = await deliveredSale();
        await notices.resolveOwedOnMemberGone(ORG_B, B_MEMBER);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual(['system:gone']);
    });

    it('the seller\'s org deleted (the org sweep): closed in the buyer\'s org', async () => {
        const cid = await deliveredSale();
        await notices.resolveOwedOnOrgDeleted(ORG_A);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual(['system:org_deleted']);
    });
});


/** Write an org's features straight to its row (no switch-off withdrawal runs), as another path would leave them. */
function setMarketplace(org: string, patch: Record<string, unknown>): void {
    const row = h.db.tables.organizations.find((o) => o.id === org)!;
    const features = row.features as Record<string, Record<string, unknown>>;
    row.features = { ...features, marketplace: { ...features.marketplace, ...patch } };
    resetCaches();
}

describe('the clock\'s resolve paths', () => {
    it('the listing expired: its open offers close (system:expired), in the listing\'s org', async () => {
        const cid = await offerOnOrgListing();
        const other = decoy(OFFER, ORG_B, cid, B_HOLDER);
        listing(L_ORG).expires_at = new Date(Date.now() - 60_000).toISOString();
        await runMarketplaceClock();
        expect(listing(L_ORG).status).toBe('expired');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:expired']);
        expect(other.resolved_at ?? null).toBeNull();
    });

    it('reach lost: the offer the accept would refuse (NO_LONGER_REACHES) is withdrawn in those words, closed where it lives, the proposer told', async () => {
        const cid = await offerOnOrgListing();
        const inside = await offerOnMemberListing();
        setMarketplace(ORG_B, { cross_org_visible: false });
        await expect(mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'NO_LONGER_REACHES' });
        await runMarketplaceClock();
        expect(contract(cid)).toMatchObject({ status: 'cancelled', cancel_reason: notices.OFFER_WITHDRAWN_WORDS.reach_lost });
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:withdrawn']);
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, cid)).toEqual([B_MEMBER]);
        // An offer inside the org never loses its reach.
        expect(contract(inside).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, inside)).toEqual([A_MEMBER]);
    });

    it('reach kept: an offer the listing still reaches stands, owed', async () => {
        const cid = await offerOnOrgListing();
        await runMarketplaceClock();
        expect(contract(cid).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, cid)).toEqual(A_HOLDERS);
    });

    it('reach lost for an offer made for an org that stopped selling as itself (read off without the switch-off path)', async () => {
        const cid = await offerOnOrgListing([B_HOLDER, ORG_B], { asOrg: true });
        setMarketplace(ORG_B, { org_selling: false });
        await runMarketplaceClock();
        expect(contract(cid)).toMatchObject({ status: 'cancelled', cancel_reason: notices.OFFER_WITHDRAWN_WORDS.reach_lost });
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:withdrawn']);
    });

    it('nothing that could not be read is withdrawn: a tick that cannot read either org\'s switches leaves every cross-org offer standing, owed', async () => {
        listing(L_MEMBER_A).visibility = 'platform';
        const fromB = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, B_MEMBER, ORG_B)).id;
        const forOrg = await offerOnOrgListing([B_HOLDER, ORG_B], { asOrg: true, quantity: 1 });
        // B really did stop trading beyond and selling as itself, but a tick that cannot read the switches waits.
        setMarketplace(ORG_B, { cross_org_visible: false, org_selling: false });
        for (const unread of [ORG_A, ORG_B]) {
            h.db.readErrors.organizations = (cols, eq) => (cols === 'features' && eq.id === unread ? TIMEOUT : null);
            resetCaches();
            await runMarketplaceClock();
            expect([contract(fromB).status, contract(forOrg).status], `${unread} unread`).toEqual(['proposed', 'proposed']);
            expect(openIn(OFFER, ORG_A, fromB)).toEqual([A_MEMBER]);
            expect(openIn(OFFER, ORG_A, forOrg)).toEqual(A_HOLDERS);
            expect(N.noticeRows(h.db, { type: 'marketplace_cancelled' })).toEqual([]);
        }
        // The first tick that reads them judges them.
        h.db.readErrors = {};
        resetCaches();
        await runMarketplaceClock();
        expect([contract(fromB).status, contract(forOrg).status]).toEqual(['cancelled', 'cancelled']);
    });

    it('an offer inside one org never loses reach: the org\'s own offer stands with its selling read off, and with its switches unread', async () => {
        const inside = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1, asOrg: true }, A_HOLDER_1, ORG_A)).id;
        expect(contract(inside)).toMatchObject({ status: 'proposed', buyer_is_org: true, buyer_org_id: ORG_A, listing_org_id: ORG_A });
        setMarketplace(ORG_A, { org_selling: false });
        await runMarketplaceClock();
        expect(contract(inside).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, inside)).toEqual([A_MEMBER]);
        h.db.readErrors.organizations = (cols) => (cols === 'features' ? TIMEOUT : null);
        resetCaches();
        await runMarketplaceClock();
        expect(contract(inside).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, inside)).toEqual([A_MEMBER]);
    });
});

describe('gone\'s and the org sweep\'s resolve paths', () => {
    it('the owner member gone: the offer on their listing is withdrawn ("They left the org."), its row closed, the proposer told, never them', async () => {
        const mine = await offerOnMemberListing();
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(contract(mine)).toMatchObject({ status: 'cancelled', cancel_reason: 'Member left the org.' });
        expect(resolvedBy(OFFER, ORG_A, mine)).toEqual(['system:withdrawn']);
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_A, mine)).toEqual([A_NAMED_ADMIN]);
    });

    it('a holder gone: their own copy closes (system:gone), the other holders still owe it', async () => {
        const cid = await offerOnOrgListing();
        await marketplaceMemberGone(ORG_A, A_HOLDER_2);
        expect(contract(cid).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_HOLDER_1, A_NAMED_MEMBER]);
        expect(rows(OFFER, ORG_A, cid).find((n) => n.user_id === A_HOLDER_2)?.resolved_by).toBe('system:gone');
    });

    it('the buyer member gone: the confirmation they owed closes (system:gone); the contract stands', async () => {
        const cid = await deliveredSale();
        await marketplaceMemberGone(ORG_B, B_MEMBER);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual(['system:gone']);
        expect(contract(cid).status).toBe('delivered');
    });

    it('the org sweep: the departing org\'s offer is withdrawn and closed in the listing\'s org; a confirmation owed on its sale closes (system:org_deleted)', async () => {
        const cid = await offerOnOrgListing([B_HOLDER, ORG_B]);
        const sold = await deliveredSale();
        await marketplaceOrgGone(ORG_B);
        expect(contract(cid).status).toBe('cancelled');
        expect(resolvedBy(OFFER, ORG_A, cid)).toEqual(['system:withdrawn']);
        expect(contract(sold).status).toBe('delivered');
        await marketplaceOrgGone(ORG_A);
        expect(resolvedBy(CONFIRM, ORG_B, sold)).toEqual(['system:org_deleted']);
    });
});

// ── marketplace_report, owed by the listing org's desk (lib/db/marketplace/moderation.ts) ──────────────────────

const R = await import('./fixtures/marketplaceReportWorld');
const mod = await import('../lib/db/marketplace/moderation');
const REPORT = 'marketplace_report';
const DESK = { organizationId: ORG_A, userId: N.A_DESK };
const owedReport = (id: number, org = ORG_A) => R.owing(h.db, org, id);
const reportResolvedBy = (id: number) => [...new Set(R.reportRows(h.db, { type: REPORT, org: ORG_A, reportId: id }).map((n) => n.resolved_by ?? null))];
const reportOwn = async (reporter = A_HOLDER_1, listingId = L_MEMBER_A) =>
    (await mod.reportListing({ listingId, reasonCategory: 'scam', details: 'Not as listed' }, { organizationId: ORG_A, userId: reporter })).reportId;

describe('marketplace_report: written with a report on the org\'s own desk, in the listing\'s org', () => {
    beforeEach(() => { R.installReportTable(h.db); });

    it('owed by the desk less the reporter: action, work, bell only', async () => {
        const id = await reportOwn();
        expect(owedReport(id)).toEqual([N.A_DESK]);
        const [row] = R.reportRows(h.db, { type: REPORT, org: ORG_A, reportId: id });
        expect(row).toMatchObject({ kind: 'action', category: 'work', source: 'marketplace', source_id: `report:${id}`, link: '?view=marketplace&page=reports' });
        // The desk member reporting it themselves owes nothing for it.
        const own = await reportOwn(N.A_DESK);
        expect(owedReport(own)).toEqual([]);
    });
});

describe('marketplace_report: every path that closes it', () => {
    beforeEach(() => { R.installReportTable(h.db); });

    it('the decision closes it, named to the decider, in the listing\'s org only; the reporter is told', async () => {
        const id = await reportOwn();
        const other = decoy(REPORT, ORG_B, `report:${id}`, B_HOLDER);
        await mod.decideReport({ reportId: id, decision: 'take_down', words: 'Taken down.' }, DESK);
        expect(owedReport(id)).toEqual([]);
        expect(reportResolvedBy(id)).toEqual([`user:${N.A_DESK}`]);
        expect(other.resolved_at ?? null).toBeNull();
        expect(N.toldIn(h.db, 'marketplace_report_decided', ORG_A, `report:${id}`)).toEqual([A_HOLDER_1]);
    });


    it('the listing closed as gone (its owner left): closed (system:gone); the report stays on the desk to decide', async () => {
        const id = await reportOwn();
        const onOrgListing = await reportOwn(A_MEMBER, L_ORG);
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(listing(L_MEMBER_A).gone_closed_at).toBeTruthy();
        expect(owedReport(id)).toEqual([]);
        expect(reportResolvedBy(id)).toEqual(['system:gone']);
        // The org's own listing did not close: its report stays owed.
        expect(owedReport(onOrgListing)).toEqual([N.A_DESK]);
        expect(R.report(h.db, id).status).toBe('open');
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: 'Its owner left; nothing to do.' }, DESK);
        expect(R.report(h.db, id).status).toBe('dismissed');
    });

    it('a desk holder gone: only their own copy closes; the rest of the desk still owes it', async () => {
        R.grant(h.db, 105, 'marketplace:admin');
        const id = await reportOwn(A_MEMBER);
        expect(owedReport(id)).toEqual([A_HOLDER_1, A_HOLDER_2, N.A_DESK]);
        await marketplaceMemberGone(ORG_A, A_HOLDER_2);
        expect(owedReport(id)).toEqual([A_HOLDER_1, N.A_DESK]);
        expect(R.reportRows(h.db, { type: REPORT, org: ORG_A, reportId: id }).find((n) => n.user_id === A_HOLDER_2)?.resolved_by).toBe('system:gone');
    });

    it('the listing is never deleted while the report waits (LISTING_IN_USE), so no delete leaves its row open', async () => {
        const id = await reportOwn();
        await expect(mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_A, A_MEMBER, false)).rejects.toMatchObject({ clientCode: 'LISTING_IN_USE' });
        expect(owedReport(id)).toEqual([N.A_DESK]);
    });

    it('the org deleted: every row lives in the listing\'s org with its report, so the cascade takes both; no other org holds one', async () => {
        await reportOwn();
        await reportOwn(A_MEMBER, L_ORG);
        await mod.reportListing({ listingId: L_ORG, reasonCategory: 'scam' }, { organizationId: ORG_B, userId: B_MEMBER });
        const rows = N.noticeRows(h.db, { type: REPORT });
        expect(rows.length).toBeGreaterThan(0);
        for (const n of rows) {
            const r = R.report(h.db, Number(String(n.source_id).replace('report:', '')));
            expect(n.organization_id).toBe(r.listing_org_id);
        }
        await marketplaceOrgGone(ORG_B);
        expect(N.noticeRows(h.db, { type: REPORT, open: true }).length).toBe(rows.length);
    });

    it('no switch closes it: Marketplace off leaves it owed, and the desk still decides it', async () => {
        const id = await reportOwn();
        await updateOrgFeatures({ marketplace: { enabled: false } }, ORG_A, A_NAMED_ADMIN);
        expect(owedReport(id)).toEqual([N.A_DESK]);
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: 'Fine as it is.' }, DESK);
        expect(owedReport(id)).toEqual([]);
    });
});

// A member edits or deletes only their own listing (a moderator any member listing of the org). A peer's is refused with
// the same one 404 as a missing listing and another org's, before anything is read, written or said about it.
describe('a member listing: a peer\'s edit or delete is the one 404, as a missing listing\'s', () => {
    const MISSING_LISTING = 'ab000000-0000-4000-8000-0000000000ff';
    const answer = (p: Promise<unknown>) => p.then(() => 'ok' as const, (e: { message?: string; httpStatus?: number; clientCode?: string }) => ({ status: e.httpStatus, code: e.clientCode, words: e.message }));

    it('a non-owner, another org and a missing id get the same answer; nothing is written or signalled; the owner still edits and deletes', async () => {
        resetRealtimeCapture();
        const before = JSON.stringify(listing(L_MEMBER_A));
        const peerEdit = await answer(mkt.updateMarketplaceListing(L_MEMBER_A, { title: 'Mine now' }, ORG_A, A_HOLDER_2, false));
        expect(peerEdit).toEqual({ status: 404, code: 'RECORD_GONE', words: MARKETPLACE_WORDS.RECORD_GONE.words });
        expect(await answer(mkt.updateMarketplaceListing(MISSING_LISTING, { title: 'Mine now' }, ORG_A, A_HOLDER_2, false))).toEqual(peerEdit);
        expect(await answer(mkt.updateMarketplaceListing(L_MEMBER_A, { title: 'Mine now' }, ORG_B, B_MEMBER, false))).toEqual(peerEdit);
        expect(await answer(mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_A, A_HOLDER_2, false))).toEqual(peerEdit);
        expect(await answer(mkt.deleteMarketplaceListing(MISSING_LISTING, ORG_A, A_HOLDER_2, false))).toEqual(peerEdit);
        expect(await answer(mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_B, B_MEMBER, false))).toEqual(peerEdit);
        expect(JSON.stringify(listing(L_MEMBER_A))).toBe(before);
        expect(capturedRealtimeSignals()).toEqual([]);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { title: 'Spare scrap, sorted' }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).title).toBe('Spare scrap, sorted');
        await mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_A, A_MEMBER, false);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === L_MEMBER_A)).toBeUndefined();
    });
});

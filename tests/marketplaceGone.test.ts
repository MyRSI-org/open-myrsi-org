// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// A member gone (lib/db/marketplace/gone.ts marketplaceMemberGone)
// =============================================================================
// When a member leaves (departure, deletion, a permanent ban, the move to the Client role: the wires are
// tests/marketplaceGoneWires.test.ts's), their own listings close, every open offer they are a member side of is
// withdrawn ("They left the org."; the other side told, never them) and every owed row about them resolves. An offer a
// holder made for the org stands (the org is the side), and a contract in progress stands for the other side to finish
// or cancel. Scoped to their org; every step runs even when one fails, the failure thrown at the end. The real writers,
// notify() and resolveNotifications run on the row-store fake.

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
const { marketplaceMemberGone } = await import('../lib/db/marketplace/gone');
const notices = await import('../lib/db/marketplace/notices');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_NAMED_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_MEMBER_A } = K;
const OFFER = 'marketplace_offer';
const CONFIRM = 'marketplace_confirm';
const LEFT = 'Member left the org.';

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const openIn = (type: string, org: string, cid: string) => N.noticeRows(h.db, { type, org, contractId: cid, open: true }).map((n) => Number(n.user_id)).sort((a, b) => a - b);
const memberListing = (id: string, over: Row): Row => ({ ...listing(L_MEMBER_A), id, ...over });

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe('their listings', () => {
    it('every member listing of theirs still open closes; another member\'s, the org\'s they listed and another org\'s stand', async () => {
        h.db.tables.marketplace_listings.push(
            memberListing('ab000000-0000-4000-8000-0000000000a1', { status: 'paused' }),
            memberListing('ab000000-0000-4000-8000-0000000000a2', { status: 'draft' }),
            memberListing('ab000000-0000-4000-8000-0000000000a3', { status: 'expired' }),
            memberListing('ab000000-0000-4000-8000-0000000000a4', { seller_id: A_NAMED_ADMIN }),
            memberListing('ab000000-0000-4000-8000-0000000000a5', { organization_id: ORG_B }),
        );
        listing(L_ORG).listed_by_id = A_MEMBER;
        const r = await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(r.listingsClosed).toBe(4);
        const status = (id: string) => listing(id).status;
        expect([status(L_MEMBER_A), status('ab000000-0000-4000-8000-0000000000a1'), status('ab000000-0000-4000-8000-0000000000a2')]).toEqual(['closed', 'closed', 'closed']);
        // An expired one is closed as gone too (stamped), so nobody but its owner renews it.
        expect(listing('ab000000-0000-4000-8000-0000000000a3')).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
        expect(status('ab000000-0000-4000-8000-0000000000a4')).toBe('active');
        expect(status('ab000000-0000-4000-8000-0000000000a5')).toBe('active');
        expect(status(L_ORG)).toBe('active');
    });
});

describe('their open offers', () => {
    it('the offer on their listing and the offer they made are withdrawn in fixed words; the other side told, never them', async () => {
        const onTheirs = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        const theirOwn = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A)).id;
        const r = await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(r.offersWithdrawn).toBe(2);
        for (const cid of [onTheirs, theirOwn]) expect(contract(cid)).toMatchObject({ status: 'cancelled', cancel_reason: LEFT });
        expect(openIn(OFFER, ORG_A, onTheirs)).toEqual([]);
        expect(openIn(OFFER, ORG_A, theirOwn)).toEqual([]);
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_A, onTheirs)).toEqual([A_NAMED_ADMIN]);
        expect(N.noticeRows(h.db, { org: ORG_A }).filter((n) => n.user_id === A_MEMBER && n.type === 'marketplace_cancelled')).toEqual([]);
        // No act is recorded: no member acted for a side.
        expect(h.db.tables.marketplace_contract_acts.filter((a) => a.contract_id === onTheirs && a.act === 'cancelled')).toEqual([]);
    });

    it('a member of another org on their listing is told in their own org', async () => {
        listing(L_MEMBER_A).visibility = 'platform';
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(contract(cid).status).toBe('cancelled');
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, cid)).toEqual([B_MEMBER]);
    });

    it('an offer a holder made for the org stands when that holder leaves; the org still answers it', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, asOrg: true }, B_HOLDER, ORG_B)).id;
        await marketplaceMemberGone(ORG_B, B_HOLDER);
        expect(contract(cid).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER]);
    });

    it('a contract in progress stands for the other side to finish or cancel', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(contract(cid).status).toBe('accepted');
        expect(contract(cid).cancel_reason ?? null).toBeNull();
    });

    it('another org\'s member with the same id is never touched (scoped to their org)', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await marketplaceMemberGone(ORG_A, B_MEMBER);
        expect(contract(cid).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER]);
    });
});

describe('every owed row about them', () => {
    it('their own copy of an org\'s offer closes (system:gone), the other holders keep theirs; the confirmation they owe closes', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await marketplaceMemberGone(ORG_A, A_HOLDER_2);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_HOLDER_1, A_NAMED_MEMBER]);
        const sale = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2, stages: [{ quantity: 2, amountUec: 200 }] }, A_NAMED_ADMIN, ORG_A)).id;
        await mkt.acceptMarketplaceContract(sale, A_HOLDER_1, ORG_A);
        const [s] = K.stagesOf(h.db, sale);
        await mkt.deliverContractStage(sale, s.id, A_HOLDER_1, ORG_A);
        expect(openIn(CONFIRM, ORG_A, sale)).toEqual([A_NAMED_ADMIN]);
        await marketplaceMemberGone(ORG_A, A_NAMED_ADMIN);
        expect(openIn(CONFIRM, ORG_A, sale)).toEqual([]);
        expect(contract(sale).status).toBe('delivered');
    });
});

describe('fail closed, and best-effort to the end', () => {
    it('no org or no member id throws before anything is read', async () => {
        await expect(marketplaceMemberGone('', A_MEMBER)).rejects.toThrow(/organizationId is required/);
        await expect(marketplaceMemberGone(ORG_A, 0)).rejects.toThrow(/member id/);
        expect(h.db.writes).toEqual([]);
    });

    it('a step that fails does not stop the others: the listings unwritable, the offers are still withdrawn; then it throws', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        const client = h.db.client as { from: (t: string) => unknown };
        const realFrom = client.from;
        client.from = (t: string) => {
            const b = realFrom(t) as Record<string, (...a: unknown[]) => unknown>;
            if (t !== 'marketplace_listings') return b;
            const failing: Record<string, unknown> = {};
            for (const k of ['update', 'eq', 'in', 'is', 'select']) failing[k] = () => failing;
            failing.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve({ data: null, error: { code: 'XX000' } }));
            return failing;
        };
        try {
            await expect(marketplaceMemberGone(ORG_A, A_MEMBER)).rejects.toThrow(/1 step\(s\) failed/);
        } finally {
            client.from = realFrom;
        }
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(contract(cid).status).toBe('cancelled');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
    });
});

// ── A listing closed because its owner left is never put back on sale by a release ─────────────────

const user = (id: number) => h.db.tables.users.find((u) => u.id === id)!;
const reseed = () => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
};
/** The whole listing (5 units) accepted: its last accept closes it (sold out), not gone. */
const soldOut = async (): Promise<string> => {
    const all = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 5 }, A_NAMED_ADMIN, ORG_A)).id;
    await mkt.acceptMarketplaceContract(all, A_MEMBER, ORG_A);
    expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', quantity_claimed: 5 });
    return all;
};

describe('a listing gone closed is never reopened by a release (037 gone_closed_at)', () => {
    it('the owner moved to the Client role: gone stamps it; their live contract cancelled gives the units back and it stays closed, offered to nobody', async () => {
        const live = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        await mkt.acceptMarketplaceContract(live, A_MEMBER, ORG_A);
        user(A_MEMBER).role_id = 101;
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
        await mkt.cancelMarketplaceContract(live, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', quantity_claimed: 0 });
        await expect(mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).rejects.toThrow();
        expect(N.noticeRows(h.db, { type: OFFER, open: true }).map((n) => Number(n.user_id))).not.toContain(A_MEMBER);
    });

    it('a sold-out listing of theirs is stamped too: its last accept cancelled after they left, it stays closed', async () => {
        const all = await soldOut();
        user(A_MEMBER).deleted_at = '2026-10-24T00:00:00Z';
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        expect(listing(L_MEMBER_A).gone_closed_at).toEqual(expect.any(String));
        await mkt.cancelMarketplaceContract(all, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', quantity_claimed: 0 });
    });

    it("gone stamping it between the release's read and its write: the reopen's own write refuses, and it stays closed", async () => {
        const all = await soldOut();
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => { listing(L_MEMBER_A).gone_closed_at = new Date().toISOString(); } };
        await mkt.cancelMarketplaceContract(all, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', quantity_claimed: 0 });
    });

    it('past its expiry a release leaves it closed; before it, the release reopens it (the control)', async () => {
        for (const [ahead, status] of [[-60_000, 'closed'], [3_600_000, 'active']] as const) {
            reseed();
            const all = await soldOut();
            listing(L_MEMBER_A).expires_at = new Date(Date.now() + ahead).toISOString();
            await mkt.cancelMarketplaceContract(all, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
            expect(listing(L_MEMBER_A), `expiry ${ahead}`).toMatchObject({ status, quantity_claimed: 0 });
        }
    });

    it("a moderator's reopen is refused in words whichever way the owner left; it stays closed and a new offer is owed to nobody gone", async () => {
        const ways: Array<[string, () => void]> = [
            ['moved to the Client role', () => { user(A_MEMBER).role_id = 101; }],
            ['departed (the Client role and departed_at)', () => { user(A_MEMBER).role_id = 101; user(A_MEMBER).departed_at = '2026-10-24T00:00:00Z'; }],
            ['deleted', () => { user(A_MEMBER).deleted_at = '2026-10-24T00:00:00Z'; }],
            ['permanently banned', () => { h.db.tables.organization_bans.push({ id: 2, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, expires_at: null }); }],
        ];
        for (const [name, leave] of ways) {
            reseed();
            leave();
            await marketplaceMemberGone(ORG_A, A_MEMBER);
            expect(listing(L_MEMBER_A), name).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
            await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_HOLDER_1, true), name)
                .rejects.toMatchObject({ clientCode: 'CLOSED_AS_GONE', httpStatus: 409 });
            expect(listing(L_MEMBER_A), name).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
            await expect(mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A), name).rejects.toThrow();
            expect(N.noticeRows(h.db, { type: OFFER, open: true }).map((n) => Number(n.user_id)), name).not.toContain(A_MEMBER);
        }
    });

    it("only the owner's own reopening as a live member clears the stamp; on the Client role theirs is refused too", async () => {
        user(A_MEMBER).role_id = 101;
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false))
            .rejects.toMatchObject({ clientCode: 'CLOSED_AS_GONE' });
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
        user(A_MEMBER).role_id = 102;
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'active', gone_closed_at: null });
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
    });

    it('a listing never closed as gone reopens by a moderator as before, its offers owed to the live owner (the control)', async () => {
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_HOLDER_1, true);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'active' });
        expect(listing(L_MEMBER_A).gone_closed_at ?? null).toBeNull();
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
    });
});

describe('a new offer is owed only to a live owner (notices.ts oweOffer through memberOwnerLive)', () => {
    it('an owner on the Client role or deleted before gone ran, or an active listing still stamped as gone: the offer stands, owed to nobody', async () => {
        const cases: Array<[string, () => void]> = [
            ['on the Client role', () => { user(A_MEMBER).role_id = 101; }],
            ['deleted', () => { user(A_MEMBER).deleted_at = '2026-10-24T00:00:00Z'; }],
            ['an active listing stamped gone, the owner live', () => { listing(L_MEMBER_A).gone_closed_at = '2026-10-24T00:00:00Z'; }],
        ];
        for (const [name, make] of cases) {
            reseed();
            make();
            const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
            expect(contract(cid).status, name).toBe('proposed');
            expect(N.noticeRows(h.db, { type: OFFER, contractId: cid, open: true }), name).toEqual([]);
        }
    });

    it('The owner and a moderator reopen as before, and a new offer is owed to the live owner', async () => {
        h.db.readErrors.marketplace_listings = (cols) => (cols.includes('gone_closed_at') ? { code: '42703', message: 'column marketplace_listings.gone_closed_at does not exist' } : null);
        for (const [by, moderates] of [[A_MEMBER, false], [A_HOLDER_1, true]] as const) {
            await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
            await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, by, moderates);
            expect(listing(L_MEMBER_A).status, `reopened by ${by}`).toBe('active');
        }
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
    });
});

describe("a reopened listing's offers are owed again only to a live owner (notices.ts oweListingOffersAgain)", () => {
    /** An offer on the member listing, owed to its owner, then closed as a close closes it. */
    const closedOffer = async (): Promise<string> => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
        await notices.resolveListingOffers(ORG_A, L_MEMBER_A, 'listing_closed');
        expect(openIn(OFFER, ORG_A, cid)).toEqual([]);
        return cid;
    };

    it('the control: a live owner is owed the offer again', async () => {
        const cid = await closedOffer();
        expect(await notices.oweListingOffersAgain(ORG_A, L_MEMBER_A)).toBe(1);
        expect(openIn(OFFER, ORG_A, cid)).toEqual([A_MEMBER]);
    });

    it('an owner on the Client role, departed or no longer in the org, or a listing closed as gone: owed to nobody', async () => {
        const cases: Array<[string, () => void]> = [
            ['on the Client role', () => { user(A_MEMBER).role_id = 101; }],
            ['departed', () => { user(A_MEMBER).deleted_at = '2026-10-24T00:00:00Z'; }],
            ['in another org', () => { user(A_MEMBER).organization_id = ORG_B; }],
            ['closed as gone, the owner live', () => { listing(L_MEMBER_A).gone_closed_at = '2026-10-24T00:00:00Z'; }],
        ];
        for (const [name, make] of cases) {
            reseed();
            const cid = await closedOffer();
            make();
            expect(await notices.oweListingOffersAgain(ORG_A, L_MEMBER_A), name).toBe(0);
            expect(N.noticeRows(h.db, { type: OFFER, contractId: cid, open: true }), name).toEqual([]);
        }
    });
});

// ── An expired listing, a ban, a contract in progress after gone, a reopen racing gone ──────────────────

const leaveWays: Array<[string, () => void]> = [
    ['moved to the Client role', () => { user(A_MEMBER).role_id = 101; }],
    ['departed (the Client role and departed_at)', () => { user(A_MEMBER).role_id = 101; user(A_MEMBER).departed_at = '2026-01-01T00:00:00Z'; }],
    ['permanently banned', () => { h.db.tables.organization_bans.push({ id: 9, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, expires_at: null }); }],
];
const rowsTo = (uid: number) => N.noticeRows(h.db, {}).filter((n) => Number(n.user_id) === uid).length;

describe('an expired listing of a gone owner is stamped; a moderator never renews it', () => {
    it('whichever way the owner left: gone stamps it, a renew is refused in words, it stays closed and nobody is owed an offer', async () => {
        for (const [name, leave] of leaveWays) {
            reseed();
            listing(L_MEMBER_A).status = 'expired';
            listing(L_MEMBER_A).expires_at = new Date(Date.now() - 60_000).toISOString();
            leave();
            await marketplaceMemberGone(ORG_A, A_MEMBER);
            expect(listing(L_MEMBER_A), name).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
            const renew = { status: 'active', expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
            await expect(mkt.updateMarketplaceListing(L_MEMBER_A, renew, ORG_A, A_HOLDER_1, true), name)
                .rejects.toMatchObject({ clientCode: 'CLOSED_AS_GONE', httpStatus: 409 });
            expect(listing(L_MEMBER_A), name).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
            await expect(mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A), name).rejects.toThrow();
            expect(N.noticeRows(h.db, { type: OFFER, open: true }).map((n) => Number(n.user_id)), name).not.toContain(A_MEMBER);
        }
    });

    it('an owner with an active ban is not live: a new offer on their listing, or one owed again, is owed to nobody', async () => {
        for (const expires of [null, new Date(Date.now() + 86_400_000).toISOString()]) {
            reseed();
            h.db.tables.organization_bans.push({ id: 9, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, expires_at: expires });
            expect(await notices.isLiveMember(ORG_A, A_MEMBER), `ban ${expires}`).toBe(false);
            const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
            expect(N.noticeRows(h.db, { type: OFFER, contractId: cid, open: true }), `ban ${expires}`).toEqual([]);
            expect(await notices.oweListingOffersAgain(ORG_A, L_MEMBER_A), `ban ${expires}`).toBe(0);
        }
        reseed();
        h.db.tables.organization_bans.push({ id: 9, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: '2026-10-01T00:00:00Z', expires_at: null });
        expect(await notices.isLiveMember(ORG_A, A_MEMBER), 'a lifted ban (the control)').toBe(true);
    });
});

describe('a contract in progress after gone: nobody banned is owed or told; the confirmation never re-owed to a side gone closed', () => {
    /** A_MEMBER buys from the org listing; the org accepts. */
    const buying = async (): Promise<string> => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        return cid;
    };
    const deliverAll = async (cid: string) => { for (const s of K.stagesOf(h.db, cid)) await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A); };

    it('the seller delivers every stage: no confirmation to a banned or departed buyer; a buyer moved to the Client role stays a party and owes it (the reading)', async () => {
        const owes: Record<string, boolean> = { 'moved to the Client role': true, 'departed (the Client role and departed_at)': false, 'permanently banned': false };
        for (const [name, leave] of leaveWays) {
            reseed();
            const cid = await buying();
            leave();
            await marketplaceMemberGone(ORG_A, A_MEMBER);
            const before = rowsTo(A_MEMBER);
            await deliverAll(cid);
            expect(contract(cid).status, name).toBe('delivered');
            expect(openIn(CONFIRM, ORG_A, cid), name).toEqual(owes[name] ? [A_MEMBER] : []);
            if (!owes[name]) expect(rowsTo(A_MEMBER), name).toBe(before);
        }
    });

    it('a member who departed and then bought as a Client is owed the confirmation like any Client (the control)', async () => {
        user(A_MEMBER).role_id = 101;
        user(A_MEMBER).departed_at = '2026-01-01T00:00:00Z';
        const cid = await buying();
        contract(cid).created_at = new Date().toISOString();
        await deliverAll(cid);
        expect(openIn(CONFIRM, ORG_A, cid)).toEqual([A_MEMBER]);
    });

    it("the seller's cancel tells a banned buyer nothing; the buyer's cancel tells a banned seller nothing", async () => {
        const ban = () => { h.db.tables.organization_bans.push({ id: 9, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, expires_at: null }); };
        const asBuyer = await buying();
        ban();
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        let before = rowsTo(A_MEMBER);
        await mkt.cancelMarketplaceContract(asBuyer, A_HOLDER_1, ORG_A, 'Changed my mind');
        expect(contract(asBuyer).status).toBe('cancelled');
        expect(rowsTo(A_MEMBER)).toBe(before);

        reseed();
        const asSeller = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        await mkt.acceptMarketplaceContract(asSeller, A_MEMBER, ORG_A);
        ban();
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        before = rowsTo(A_MEMBER);
        await mkt.cancelMarketplaceContract(asSeller, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
        expect(contract(asSeller).status).toBe('cancelled');
        expect(rowsTo(A_MEMBER)).toBe(before);
    });

    it('a Client or departed party is still told of a cancel (a Client may be a party: the reading)', async () => {
        for (const [name, leave] of leaveWays.slice(0, 2)) {
            reseed();
            const cid = await buying();
            leave();
            await marketplaceMemberGone(ORG_A, A_MEMBER);
            await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'Changed my mind');
            expect(N.noticeRows(h.db, { type: 'marketplace_cancelled', contractId: cid }).map((n) => Number(n.user_id)), name).toEqual([A_MEMBER]);
        }
    });
});

describe("a reopen racing gone never leaves a gone owner's listing on sale unstamped", () => {
    it('gone stamps an already stamped listing again', async () => {
        user(A_MEMBER).role_id = 101;
        listing(L_MEMBER_A).status = 'closed';
        listing(L_MEMBER_A).gone_closed_at = '2026-01-01T00:00:00.000Z';
        expect((await marketplaceMemberGone(ORG_A, A_MEMBER)).listingsClosed).toBe(1);
        expect(listing(L_MEMBER_A).status).toBe('closed');
        expect(listing(L_MEMBER_A).gone_closed_at).not.toBe('2026-01-01T00:00:00.000Z');
    });

    it("the owner's own reopen, moved to the Client role again between its live check and its write: refused in words, it stays closed and stamped", async () => {
        user(A_MEMBER).role_id = 101;
        await marketplaceMemberGone(ORG_A, A_MEMBER);
        listing(L_MEMBER_A).gone_closed_at = '2026-01-01T00:00:00.000Z';
        user(A_MEMBER).role_id = 102;
        // In the window: an admin moves them to the Client role again, and gone's listing update stamps it again.
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => {
            user(A_MEMBER).role_id = 101;
            Object.assign(listing(L_MEMBER_A), { status: 'closed', gone_closed_at: '2026-01-02T00:00:00.000Z' });
        } };
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false))
            .rejects.toMatchObject({ clientCode: 'LISTING_CHANGED', httpStatus: 409 });
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', gone_closed_at: '2026-01-02T00:00:00.000Z' });
    });

    it("a moderator's reopen of a listing its owner closed, gone stamping it in the window: refused in words, it stays closed and stamped", async () => {
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => {
            user(A_MEMBER).role_id = 101;
            listing(L_MEMBER_A).gone_closed_at = '2026-01-02T00:00:00.000Z';
        } };
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_HOLDER_1, true))
            .rejects.toMatchObject({ clientCode: 'LISTING_CHANGED' });
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', gone_closed_at: '2026-01-02T00:00:00.000Z' });
    });
});

// @vitest-environment node
// The Marketplace never reaches a member with an active ban, a temporary one included, and gives back what it held from them
// once the ban ends; a member listing whose owner left with no gone stamp (they left before v16, which closed nothing) is
// never put back on sale by anyone else.
//   1. The clock's expiry warning: never to a member owner with an active ban (notices.ts tellListingExpiring).
//   2. A ban ended (lifted, or run out at expires_at): the clock owes again the offers still proposed on their active
//      listings and the confirmation of a contract delivered to them as the member buyer, once (oweAgainAfterBan).
//   3. No stamp, the owner gone (isGoneMember): a moderator's reopen or renew is refused (CLOSED_AS_GONE) and a release
//      never reopens it; a temporary ban is not gone, and the Client role's own reopen stands.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb, on: [] as string[], every: [] as string[] }));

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
vi.mock('../lib/db/sweeps/orgGate', () => {
    const listModuleOrgs = async (key: string | null) => (key === 'marketplace' ? [...h.on] : key === null ? [...h.every] : []);
    // The clock reads both of its lists in one go (perf 16.0.6): each exactly listModuleOrgs(key)'s.
    return { listModuleOrgs, listModuleOrgSets: async (keys: Array<string | null>) => Promise.all(keys.map((k) => listModuleOrgs(k))) };
});
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: Array<Record<string, unknown>>) => ({ written: lines.length, dropped: 0, lost: 0 }),
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { runMarketplaceClock, BAN_ENDED_WINDOW_MS } = await import('../lib/db/marketplace/clock');
const { isGoneMember } = await import('../lib/db/marketplace/notices');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, A_NAMED_ADMIN } = W;
const { L_MEMBER_A } = K;
const OFFER = 'marketplace_offer';
const CONFIRM = 'marketplace_confirm';
const EXPIRING = 'marketplace_expiring';
const HOUR = 3_600_000;

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const user = (id: number) => h.db.tables.users.find((u) => u.id === id)!;
const contract = (id: string) => h.db.tables.marketplace_contracts.find((c) => c.id === id)!;
const rowsTo = (uid: number, f: { type?: string; contractId?: string; open?: boolean } = {}) =>
    N.noticeRows(h.db, f).filter((n) => Number(n.user_id) === uid).map((n) => String(n.type));
const stagesOf = (cid: string) => (h.db.tables.marketplace_contract_milestones ?? []).filter((s) => s.contract_id === cid).sort((a, b) => Number(a.id) - Number(b.id));
const ban = (b: { id: number; expires_at: string | null; lifted_at?: string | null }) =>
    h.db.tables.organization_bans.push({ organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, ...b });
const tempBan = () => ban({ id: 9, expires_at: new Date(Date.now() + 7 * 24 * HOUR).toISOString() });
const banRow = (id: number) => h.db.tables.organization_bans.find((b) => b.id === id)!;
const lift = (id = 9, at = new Date().toISOString()) => { banRow(id).lifted_at = at; };

const reseed = () => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    h.on = [ORG_A]; h.every = [ORG_A];
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
};
beforeEach(reseed);

describe('1. the expiry warning never reaches a member owner with an active ban', () => {
    const arm = () => {
        const l = listing(L_MEMBER_A);
        l.status = 'active'; l.expiry_warned_at = null; l.expires_at = new Date(Date.now() + 12 * HOUR).toISOString();
    };

    it('an owner with no ban is warned (the control)', async () => {
        arm();
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: EXPIRING })).toEqual([EXPIRING]);
    });

    it('an owner under a temporary ban is told nothing', async () => {
        arm(); tempBan();
        const r = await runMarketplaceClock();
        expect(r.warned).toBe(1);
        expect(rowsTo(A_MEMBER, { type: EXPIRING })).toEqual([]);
    });
});

describe('2. owed work that waited through a temporary ban is owed again once it ends', () => {
    const offerDuringBan = async (): Promise<string> => {
        tempBan();
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid })).toEqual([]);
        return cid;
    };

    it('lifted: the offer proposed on their listing during the ban is owed to them by the next tick, and only once', async () => {
        const cid = await offerDuringBan();
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid }), 'still banned: nothing').toEqual([]);
        lift();
        const r = await runMarketplaceClock();
        expect(r.owedAgain).toBe(1);
        expect(contract(cid).status).toBe('proposed');
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid, open: true })).toEqual([OFFER]);
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid }), 'never owed twice').toEqual([OFFER]);
    });

    it('run out at its expires_at (no act marks it): owed the same way', async () => {
        const cid = await offerDuringBan();
        banRow(9).expires_at = new Date(Date.now() - 60_000).toISOString();
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid, open: true })).toEqual([OFFER]);
    });

    it('a ban that ended more than a day ago is not looked at again', async () => {
        const cid = await offerDuringBan();
        lift(9, new Date(Date.now() - BAN_ENDED_WINDOW_MS - HOUR).toISOString());
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid })).toEqual([]);
    });

    it('lifted only because a new ban superseded it: still nothing', async () => {
        const cid = await offerDuringBan();
        lift();
        ban({ id: 10, expires_at: null });
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid })).toEqual([]);
    });

    it('the confirmation of a contract delivered to them as the member buyer during the ban is owed after the lift', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        tempBan();
        for (const s of stagesOf(cid)) await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('delivered');
        expect(rowsTo(A_MEMBER, { type: CONFIRM, contractId: cid })).toEqual([]);
        lift();
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: CONFIRM, contractId: cid, open: true })).toEqual([CONFIRM]);
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: CONFIRM, contractId: cid }), 'never owed twice').toEqual([CONFIRM]);
    });
});

describe('3. a member listing whose owner left with no gone stamp (before v16) is never put back on sale by anyone else', () => {
    const ways: Array<[string, () => void]> = [
        ['moved to the Client role', () => { user(A_MEMBER).role_id = 101; }],
        ['deleted', () => { user(A_MEMBER).deleted_at = '2026-01-01T00:00:00Z'; }],
        ['permanently banned', () => { ban({ id: 2, expires_at: null }); }],
    ];
    for (const [name, left] of ways) {
        for (const status of ['closed', 'expired']) {
            it(`${name}, listing ${status}: a moderator's reopen or renew is refused in words and writes nothing`, async () => {
                const l = listing(L_MEMBER_A);
                l.status = status; l.gone_closed_at = null;
                if (status === 'expired') l.expires_at = new Date(Date.now() - 60_000).toISOString();
                left();
                expect(await isGoneMember(ORG_A, A_MEMBER)).toBe(true);
                await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active', expiresAt: new Date(Date.now() + 24 * HOUR).toISOString() }, ORG_A, A_HOLDER_1, true))
                    .rejects.toMatchObject({ clientCode: 'CLOSED_AS_GONE', httpStatus: 409 });
                expect(listing(L_MEMBER_A).status).toBe(status);
            });
        }
    }

    it('a temporary ban is not gone: the moderator reopens it, and its offers are owed once the ban ends', async () => {
        listing(L_MEMBER_A).status = 'closed';
        tempBan();
        expect(await isGoneMember(ORG_A, A_MEMBER)).toBe(false);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_HOLDER_1, true);
        expect(listing(L_MEMBER_A).status).toBe('active');
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid })).toEqual([]);
        lift();
        await runMarketplaceClock();
        expect(rowsTo(A_MEMBER, { type: OFFER, contractId: cid, open: true })).toEqual([OFFER]);
    });

    it("the Client role's own reopen stands (the row keeps no mark of a move there)", async () => {
        listing(L_MEMBER_A).status = 'closed';
        user(A_MEMBER).role_id = 101;
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).status).toBe('active');
    });

    it('a release never reopens it: the sold-out listing stays closed with its units freed; with the owner live it reopens (the control)', async () => {
        for (const [gone, status] of [[true, 'closed'], [false, 'active']] as const) {
            reseed();
            const all = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 5 }, A_NAMED_ADMIN, ORG_A)).id;
            await mkt.acceptMarketplaceContract(all, A_MEMBER, ORG_A);
            expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', quantity_claimed: 5 });
            if (gone) user(A_MEMBER).role_id = 101;
            await mkt.cancelMarketplaceContract(all, A_NAMED_ADMIN, ORG_A, 'Changed my mind');
            expect(listing(L_MEMBER_A), `gone ${gone}`).toMatchObject({ status, quantity_claimed: 0 });
            expect(listing(L_MEMBER_A).gone_closed_at ?? null, 'nothing stamped').toBeNull();
        }
    });
});

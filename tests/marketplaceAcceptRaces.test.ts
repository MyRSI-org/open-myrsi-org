// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// The real acceptMarketplaceContract, with a gate on one accept's marketplace_accept_line (the time between its reservation and
// its lock), so a second writer really lands in that window. A refused accept that found the listing live gives its units back,
// and when a fill had closed the listing (its own reservation or another's) it goes back on sale and its offers are owed again. A
// close with room left in the listing is someone's hand and stays.
const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN } = W;
const { L_MEMBER_A } = K;
const STOCK = K.STOCK_A;
const OFFER = 'marketplace_offer';
const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const user = (id: number) => h.db.tables.users.find((u) => u.id === id)!;
const openIn = (cid: string) => N.noticeRows(h.db, { type: OFFER, org: ORG_A, contractId: cid, open: true }).map((n) => Number(n.user_id));
const figure = (onHand: number, reserved = 0) => { h.db.tables.v_warehouse_stock_with_qty = [{ id: STOCK, organization_id: ORG_A, quantity_on_hand: onHand, quantity_reserved: reserved, location: { name: 'Hangar 3' } }]; };

/** Hold the first marketplace_accept_line of a contract until opened. */
function gateAccept(cid: string) {
    const client = h.db.client as { rpc: (name: string, args: Record<string, unknown>) => Promise<unknown> };
    const real = client.rpc;
    let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
    let hit!: () => void; const reached = new Promise<void>((r) => { hit = r; });
    let seen = 0;
    client.rpc = async (name, args) => {
        if (name === 'marketplace_accept_line' && args.p_contract === cid && seen++ === 0) { hit(); await gate; }
        return real(name, args);
    };
    return { open, reached, restore: () => { client.rpc = real; } };
}
const propose = async (by: number, quantity: number) => (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity }, by, ORG_A)).id;
const accept = (cid: string) => mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
const refusal = (cid: string) => accept(cid).catch((e: unknown) => e);

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
    if (!(h.db.tables.warehouse_stock ?? []).some((s) => s.id === STOCK)) (h.db.tables.warehouse_stock ??= []).push({ id: STOCK, organization_id: ORG_A });
    Object.assign(listing(L_ORG), { warehouse_stock_id: STOCK, quantity: 10, quantity_claimed: 0, price_uec: 100, price_type: 'per_unit', visibility: 'internal', status: 'active' });
    figure(100);
});

describe('another accept filled the listing while this one was in flight', () => {
    it('A 6 and B 4 of 10; B closes it and is accepted; A is cancelled mid-way: back on sale with 6 free, the third offer owed again', async () => {
        const a = await propose(A_MEMBER, 6);
        const b = await propose(A_NAMED_ADMIN, 4);
        const third = await propose(A_HOLDER_2, 1);
        expect(openIn(third)).toContain(A_HOLDER_1);
        const g = gateAccept(a);
        const acceptA = refusal(a);
        await g.reached;
        expect(listing(L_ORG).quantity_claimed).toBe(6);
        await accept(b);
        expect(listing(L_ORG).status).toBe('closed');
        expect(openIn(third)).toEqual([]);
        await mkt.cancelMarketplaceContract(a, A_HOLDER_1, ORG_A, 'Not this one');
        g.open();
        expect(await acceptA).toBeInstanceOf(Error);
        g.restore();
        expect(contract(a).status).toBe('cancelled');
        expect(contract(b).status).toBe('accepted');
        expect(listing(L_ORG).quantity_claimed).toBe(4);
        expect(listing(L_ORG).status).toBe('active');
        expect(openIn(third)).toContain(A_HOLDER_1);
        // Neither the cancelled offer nor the accepted one is owed by it.
        expect(openIn(a)).toEqual([]);
        expect(openIn(b)).toEqual([]);
    });
    it('the same refused at the line, NOT_SPARE: back on sale, and A\'s own offer, still proposed, owed again', async () => {
        const a = await propose(A_MEMBER, 6);
        const b = await propose(A_NAMED_ADMIN, 4);
        figure(4);
        const g = gateAccept(a);
        const acceptA = refusal(a);
        await g.reached;
        await accept(b);
        expect(openIn(a)).toEqual([]);
        g.open();
        expect(await acceptA).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        g.restore();
        expect(contract(a).status).toBe('proposed');
        expect(listing(L_ORG).quantity_claimed).toBe(4);
        expect(listing(L_ORG).status).toBe('active');
        expect(openIn(a)).toContain(A_HOLDER_1);
    });
    it('the one that closed it is the one refused, after the other was accepted and closed the offers: they are owed again', async () => {
        const a = await propose(A_MEMBER, 5);
        const b = await propose(A_NAMED_ADMIN, 5);
        const third = await propose(A_HOLDER_2, 1);
        const ga = gateAccept(a);
        const acceptA = refusal(a);
        await ga.reached;
        const gb = gateAccept(b);
        const acceptB = refusal(b);
        await gb.reached;
        expect(listing(L_ORG).status).toBe('closed');
        ga.open();
        expect(await acceptA).toBeUndefined();
        expect(openIn(third)).toEqual([]);
        figure(5, 5);
        gb.open();
        expect(await acceptB).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        gb.restore(); ga.restore();
        expect(listing(L_ORG).status).toBe('active');
        expect(listing(L_ORG).quantity_claimed).toBe(5);
        expect(openIn(third)).toContain(A_HOLDER_1);
        expect(openIn(b)).toContain(A_HOLDER_1);
    });
    it('three together, two refused: the first refused reopens it, the second finds it live and leaves it', async () => {
        const a = await propose(A_MEMBER, 3);
        const b = await propose(A_NAMED_ADMIN, 3);
        const c = await propose(A_HOLDER_2, 4);
        const ga = gateAccept(a);
        const acceptA = refusal(a);
        await ga.reached;
        const gb = gateAccept(b);
        const acceptB = refusal(b);
        await gb.reached;
        await accept(c);
        expect(listing(L_ORG).status).toBe('closed');
        figure(4, 4);
        ga.open();
        expect(await acceptA).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('active');
        expect(listing(L_ORG).quantity_claimed).toBe(7);
        gb.open();
        expect(await acceptB).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        gb.restore(); ga.restore();
        expect(listing(L_ORG).status).toBe('active');
        expect(listing(L_ORG).quantity_claimed).toBe(4);
    });
});

describe('a double click on Accept for half a listing', () => {
    it('5 of 10: the second click closes it and lands first; the first is refused: back on sale with 5 free, the other offer owed again', async () => {
        const a = await propose(A_MEMBER, 5);
        const other = await propose(A_NAMED_ADMIN, 2);
        const g = gateAccept(a);
        const click1 = refusal(a);
        await g.reached;
        await accept(a);
        expect(openIn(other)).toEqual([]);
        g.open();
        expect(await click1).toBeInstanceOf(Error);
        g.restore();
        expect(contract(a).status).toBe('accepted');
        expect(listing(L_ORG).quantity_claimed).toBe(5);
        expect(listing(L_ORG).status).toBe('active');
        expect(openIn(other)).toContain(A_HOLDER_1);
        expect(openIn(a)).toEqual([]);
    });
});

describe('a rollback changes nothing else', () => {
    it('the reservation filled the listing, refused: no offer stopped being owed, and none is owed twice', async () => {
        const a = await propose(A_MEMBER, 10);
        const other = await propose(A_NAMED_ADMIN, 2);
        const before = { a: openIn(a), other: openIn(other) };
        expect(before.other).toContain(A_HOLDER_1);
        figure(1);
        expect(await refusal(a)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('active');
        expect({ a: openIn(a), other: openIn(other) }).toEqual(before);
    });
    it('the owner closes it while a partial accept is in flight: refused; there is room in it, so the close stands and owes nothing', async () => {
        const a = await propose(A_MEMBER, 6);
        const other = await propose(A_NAMED_ADMIN, 2);
        const g = gateAccept(a);
        const acceptA = refusal(a);
        await g.reached;
        await updateOrgListing(L_ORG, { status: 'closed' }, { organizationId: ORG_A, userId: A_HOLDER_2, permissions: [] });
        expect(listing(L_ORG).status).toBe('closed');
        figure(1);
        g.open();
        expect(await acceptA).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        g.restore();
        expect(listing(L_ORG).status).toBe('closed');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
        expect(openIn(other)).toEqual([]);
    });
    it('an era pauses it while a partial accept is in flight: refused; it stays paused', async () => {
        const a = await propose(A_MEMBER, 6);
        const g = gateAccept(a);
        const acceptA = refusal(a);
        await g.reached;
        Object.assign(listing(L_ORG), { status: 'paused' });
        figure(0);
        g.open();
        expect(await acceptA).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        g.restore();
        expect(listing(L_ORG).status).toBe('paused');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
});

describe('a member listing the rollback would reopen', () => {
    const memberOffer = async () => {
        Object.assign(listing(L_MEMBER_A), { quantity: 2, quantity_claimed: 0, status: 'active' });
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 2 }, A_NAMED_ADMIN, ORG_A)).id;
        expect(openIn(cid)).toEqual([A_MEMBER]);
        return cid;
    };
    const cancelledMidWay = (cid: string, also: () => void = () => undefined) => {
        h.db.beforeUpdate = { table: 'marketplace_contracts', run: () => { Object.assign(contract(cid), { status: 'cancelled' }); also(); } };
    };
    it('the control: the owner live, it goes back on sale', async () => {
        const cid = await memberOffer();
        cancelledMidWay(cid);
        expect(await mkt.acceptMarketplaceContract(cid, A_MEMBER, ORG_A).catch((e: unknown) => e)).toBeInstanceOf(Error);
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(listing(L_MEMBER_A).quantity_claimed).toBe(0);
    });
    it('the owner left in the window, no gone stamp yet: the units back, never on sale', async () => {
        const cid = await memberOffer();
        cancelledMidWay(cid, () => { user(A_MEMBER).deleted_at = '2026-11-05T00:00:00Z'; });
        expect(await mkt.acceptMarketplaceContract(cid, A_MEMBER, ORG_A).catch((e: unknown) => e)).toBeInstanceOf(Error);
        expect(listing(L_MEMBER_A).status).toBe('closed');
        expect(listing(L_MEMBER_A).quantity_claimed).toBe(0);
    });
});

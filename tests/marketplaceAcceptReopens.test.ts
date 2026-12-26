import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// 045 moved the spare check after the reservation, so an ordinary NOT_SPARE now runs the accept's compensation, and an accept
// never asks the listing's status. A refused accept never puts back on sale a listing it did not find live, and a reservation
// closes only a live listing. Two accepts together: tests/marketplaceAcceptRaces.test.ts.
const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined }));
const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER } = W;
const STOCK = K.STOCK_A;
const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const figure = (onHand: number, reserved = 0) => { h.db.tables.v_warehouse_stock_with_qty = [{ id: STOCK, organization_id: ORG_A, quantity_on_hand: onHand, quantity_reserved: reserved, location: { name: 'Hangar 3' } }]; };
async function offer(quantity: number, listingQty: number): Promise<string> {
    Object.assign(listing(L_ORG), { warehouse_stock_id: STOCK, quantity: listingQty, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
    return (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity }, A_MEMBER, ORG_A)).id;
}
const refused = (cid: string) => mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
beforeEach(() => { h.db.reset(); K.seedK2World(h.db); K.installK2Machinery(h.db); for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); } });

describe('a refused accept leaves the listing as it found it', () => {
    it('an era paused the listing and wiped the line: the seller accepts the whole-listing offer still proposed; refused; the listing stays paused', async () => {
        figure(10);
        const cid = await offer(10, 10);
        // logistics_start_era: the line wiped, the listing paused; the proposal stays proposed.
        figure(0);
        Object.assign(listing(L_ORG), { status: 'paused' });
        const e = await refused(cid);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(contract(cid).status).toBe('proposed');
        expect(listing(L_ORG).status).toBe('paused');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('the owner closed the listing, an offer still proposed: refused; the listing stays closed', async () => {
        figure(10);
        const cid = await offer(4, 10);
        figure(1);
        Object.assign(listing(L_ORG), { status: 'closed' });
        const e = await refused(cid);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('closed');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('the owner closed the listing, a whole-listing offer still proposed: refused; full for a moment, it stays closed', async () => {
        figure(10);
        const cid = await offer(10, 10);
        figure(0);
        Object.assign(listing(L_ORG), { status: 'closed' });
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('closed');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('the clock expired the listing, a whole-listing offer still proposed: refused; it stays expired, never closed', async () => {
        figure(10);
        const cid = await offer(10, 10);
        figure(0);
        Object.assign(listing(L_ORG), { status: 'expired' });
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('expired');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('a live listing the reservation filled: refused; it was closed by that reservation, so it goes back on sale', async () => {
        figure(10);
        const cid = await offer(10, 10);
        figure(1);
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(contract(cid).status).toBe('proposed');
        expect(listing(L_ORG).status).toBe('active');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('a live listing the reservation did not fill: refused; still live, the units back', async () => {
        figure(10);
        const cid = await offer(4, 10);
        figure(1);
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('active');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('an era landing between the reservation\'s read and its write: the close loses, so the rollback has nothing to reopen', async () => {
        figure(10);
        const cid = await offer(10, 10);
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => { Object.assign(listing(L_ORG), { status: 'paused' }); figure(0); } };
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('paused');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
    it('a moderator taking the listing down between the reservation and the refusal: the rollback does not undo that', async () => {
        figure(10);
        const cid = await offer(10, 10);
        figure(1);
        h.db.beforeUpdate = { table: 'marketplace_contracts', run: () => { Object.assign(listing(L_ORG), { moderation_closed_at: new Date().toISOString() }); } };
        expect(await refused(cid)).toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listing(L_ORG).status).toBe('closed');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
});

describe('an accept that goes through', () => {
    it('a live listing it fills closes', async () => {
        figure(10);
        const cid = await offer(10, 10);
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('accepted');
        expect(listing(L_ORG).status).toBe('closed');
    });
    it('a paused listing it fills stays paused, and a cancel of that accept does not put it on sale without the checks', async () => {
        figure(10);
        const cid = await offer(10, 10);
        Object.assign(listing(L_ORG), { status: 'paused' });
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('accepted');
        expect(listing(L_ORG).status).toBe('paused');
        expect(listing(L_ORG).quantity_claimed).toBe(10);
        await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'Changed my mind about the run');
        expect(listing(L_ORG).status).toBe('paused');
        expect(listing(L_ORG).quantity_claimed).toBe(0);
    });
});

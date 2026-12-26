import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// 045 (decision 6): the warehouse's twin of marketplaceArmoury's accept. A contract naming a line moves under the line's lock
// =============================================================================
// acceptMarketplaceContract's transition is marketplace_accept_line for a line-linked contract and transitionContract for every
// other. NOT_SPARE answers BELOW_LEVEL's sentence, the reservation handed back. The fake's stand-in follows it guard for guard
// (tests/fixtures/marketplaceFakeDb.ts) so the writer around it runs here.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined,
    sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined,
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');
const { visibleListing, netFreeOf } = await import('../lib/db/marketplace/reads/listing');
/** The listing page's free figure (reads/listing.ts readListing's `free`), read as the page reads it. */
const pageFree = async (id: string) => netFreeOf((await visibleListing(ORG_A, id)).row);
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER } = W;
const STOCK = K.STOCK_A;
const WANT = K.L_ORG_WANT;

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const figure = (onHand: number, reserved = 0) => {
    h.db.tables.v_warehouse_stock_with_qty = [{ id: STOCK, organization_id: ORG_A, quantity_on_hand: onHand, quantity_reserved: reserved, location: { name: 'Hangar 3' } }];
};
const acceptCalls = () => h.db.rpcCalls.filter((c) => c.name === 'marketplace_accept_line');

async function stockOffer(quantity: number, id = L_ORG): Promise<string> {
    Object.assign(listing(id), { warehouse_stock_id: STOCK, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
    return (await mkt.proposeMarketplaceContract({ listingId: id, quantity }, A_MEMBER, ORG_A)).id;
}

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    K.installK2Machinery(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe('a sale from a stock line', () => {
    it('goes through the function: the listing\'s org, the line and the quantity from the contract, the server\'s stamps; the line snapshotted', async () => {
        figure(10);
        const cid = await stockOffer(4);
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(acceptCalls()).toEqual([{ name: 'marketplace_accept_line', args: {
            p_org: ORG_A, p_contract: cid, p_kind: 'stock', p_line: STOCK, p_qty: 4,
            p_stamps: { accepted_at: expect.any(String), updated_at: expect.any(String) },
        } }]);
        expect(contract(cid)).toMatchObject({ status: 'accepted', warehouse_stock_id: STOCK });
        expect(listing(L_ORG).quantity_claimed).toBe(4);
    });

    it('past what the line can spare: BELOW_LEVEL\'s sentence naming the place and the most; the contract stays proposed, the reservation goes back', async () => {
        // Offered while the line spared it; held since, before the accept.
        figure(10);
        const cid = await stockOffer(4);
        figure(10, 8);
        const e = await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 2, place: 'Hangar 3' } });
        expect((e as Error).message).toBe('The stock at Hangar 3 can list at most 2: the rest is held for open requests.');
        expect(contract(cid).status).toBe('proposed');
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });

    it('two accepts of one line: the second reads the figure after the first\'s commit, so it is refused, never oversold', async () => {
        figure(5);
        const first = await stockOffer(4);
        await mkt.acceptMarketplaceContract(first, A_HOLDER_1, ORG_A);
        expect(contract(first).status).toBe('accepted');
        figure(5, 4);
        Object.assign(listing(L_ORG), { quantity_claimed: 0, status: 'active' });
        // The other accept commits inside this one's window: only a figure read after the lock sees it.
        figure(5);
        const second = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 4 }, W.A_NAMED_ADMIN, ORG_A)).id;
        h.db.beforeUpdate = { table: 'marketplace_contracts', run: () => figure(5, 4) };
        const e = await mkt.acceptMarketplaceContract(second, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 1 } });
        expect(contract(second).status).toBe('proposed');
    });

    it('the place could not be read: still refused, in words, with the most', async () => {
        figure(10);
        const cid = await stockOffer(4);
        figure(1);
        h.db.readErrors.v_warehouse_stock_with_qty = (cols) => (cols.includes('location') ? { code: '57014', message: 'timeout' } : null);
        const e = await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 1, place: 'that place' } });
        expect(contract(cid).status).toBe('proposed');
    });
});

describe('the function\'s other answers, each in the words the writer already had', () => {
    const refuseWith = (message: string, details: string | null = null) => {
        h.db.rpcHandlers.marketplace_accept_line = () => ({ data: null, error: { code: 'P0001', message, details } });
    };

    it.each(['CONTRACT_NOT_PROPOSED', 'CONTRACT_CHANGED', 'CONTRACT_NOT_FOUND'])('%s reads the CAS\'s sentence; the reservation goes back', async (word) => {
        figure(10);
        const cid = await stockOffer(2);
        refuseWith(word);
        await expect(mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A)).rejects.toThrow('This contract changed while you were working on it. Refresh and try again.');
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });

    it.each(['CROSS_TENANT_STOCK', 'NOT_THE_LISTING_ORG'])('%s is the cross-org denial', async (word) => {
        figure(10);
        const cid = await stockOffer(2);
        refuseWith(word);
        const e = await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
    });

    it('a fault throws opaque, never the database\'s words, and the reservation goes back', async () => {
        figure(10);
        const cid = await stockOffer(2);
        h.db.rpcHandlers.marketplace_accept_line = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
        const e = await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x as Error);
        expect((e as Error).message).toBe('Failed to accept the contract');
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });
});

describe('Propose and the listing page judge one free figure', () => {
    const contractsOn = (id: string) => (h.db.tables.marketplace_contracts ?? []).filter((c) => c.listing_id === id);

    it('a sale over a stock line: the page says the line spares 2 of 10; an offer of 3 is refused in words, nothing written; 2 is taken', async () => {
        figure(10, 8);
        Object.assign(listing(L_ORG), { warehouse_stock_id: STOCK, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        expect((await pageFree(L_ORG))).toBe(2);
        const e = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3 }, A_MEMBER, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: 'Only 2 unit(s) remaining.', httpStatus: 409, clientCode: 'NOT_ENOUGH_FREE' });
        expect(contractsOn(L_ORG)).toEqual([]);
        const ok = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A);
        expect(contract(ok.id).status).toBe('proposed');
    });

    it('a listing with no line: what it still offers, the same on the page and at propose', async () => {
        Object.assign(listing(L_ORG), { warehouse_stock_id: null, qm_inventory_id: null, quantity: 10, quantity_claimed: 7, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        expect((await pageFree(L_ORG))).toBe(3);
        await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 4 }, A_MEMBER, ORG_A)).rejects.toMatchObject({ message: 'Only 3 unit(s) remaining.', httpStatus: 409 });
        expect(contractsOn(L_ORG)).toEqual([]);
    });

    it('the line behind it gone: the page cannot say what it spares, and propose refuses in words, nothing written', async () => {
        h.db.tables.v_warehouse_stock_with_qty = [];
        Object.assign(listing(L_ORG), { warehouse_stock_id: STOCK, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        expect((await pageFree(L_ORG))).toBeNull();
        await expect(mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, A_MEMBER, ORG_A)).rejects.toMatchObject({ message: mkt.FREE_UNKNOWN_WORDS, httpStatus: 409 });
        expect(contractsOn(L_ORG)).toEqual([]);
    });
});

describe('A line-linked accept asks the Warehouse switch first', () => {
    const warehouseOff = () => {
        const a = h.db.tables.organizations.find((o) => o.id === ORG_A) as { features: Record<string, unknown> };
        a.features = { ...a.features, warehouse: { enabled: false } };
        invalidateFeatureCache(ORG_A);
    };

    it('a sale from a stock line, Warehouse switched off after the offer: refused in words, still proposed, nothing reserved or snapshotted', async () => {
        figure(10);
        const cid = await stockOffer(4);
        warehouseOff();
        const e = await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'WAREHOUSE_OFF', httpStatus: 409 });
        expect(acceptCalls()).toEqual([]);
        expect(contract(cid).status).toBe('proposed');
        expect(contract(cid).warehouse_stock_id ?? null).toBeNull();
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });

    it("a wanted listing's bay is a stock line too: refused the same way", async () => {
        figure(0);
        const c = await mkt.proposeMarketplaceContract({ listingId: WANT, quantity: 2 }, A_MEMBER, ORG_A);
        warehouseOff();
        await expect(mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'WAREHOUSE_OFF' });
        expect(contract(c.id).status).toBe('proposed');
    });

    it('a listing with no line is not asked: it is accepted with Warehouse off', async () => {
        Object.assign(listing(L_ORG), { warehouse_stock_id: null, qm_inventory_id: null, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A);
        warehouseOff();
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        expect(contract(c.id).status).toBe('accepted');
    });
});

describe('only a line-linked contract', () => {
    it('a wanted listing\'s bay names a line and goes through the function, with no figure to spare', async () => {
        figure(0);
        const c = await mkt.proposeMarketplaceContract({ listingId: WANT, quantity: 2 }, A_MEMBER, ORG_A);
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        expect(acceptCalls().map((x) => x.args.p_kind)).toEqual(['stock']);
        expect(contract(c.id)).toMatchObject({ status: 'accepted', warehouse_stock_id: STOCK });
    });

    it('a listing with no line keeps the CAS: the function is never called', async () => {
        Object.assign(listing(L_ORG), { warehouse_stock_id: null, qm_inventory_id: null, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, A_MEMBER, ORG_A);
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        expect(acceptCalls()).toEqual([]);
        expect(contract(c.id).status).toBe('accepted');
    });
});

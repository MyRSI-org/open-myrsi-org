import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Org stock is sold by the org
// =============================================================================
// A member listing never gains a stock link (LINK_NEEDS_ORG, 409, in words), whatever its seller holds; an old link
// stands, can be re-sent unchanged with any other edit, and can be dropped, and once dropped is never added back. The
// org lists its stock itself (lib/db/marketplace/orgListings.ts), and that link keeps the warehouse gate: the stock in
// the org (a foreign id refused as cross-org before the permission is asked), warehouse:manage from the dispatcher's
// resolved set, Warehouse on. Armoury lines and builds are not sources yet.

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
const mkt = await import('../lib/db/marketplace');
const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { SecurityDenial } = await import('../lib/errors');
const { invalidateFeatureCache } = await import('../lib/db/common');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, ACCOUNT_A } = W;
const STOCK = 42;
const OTHER_STOCK = 43;
const FOREIGN_STOCK = 44;
const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000a1';
const LINK_NEEDS_ORG = { clientCode: 'LINK_NEEDS_ORG', httpStatus: 409, message: 'Org stock can only be sold by the org. Set the seller to the org.' };
const holder = (permissions: string[] = ['marketplace:sell_as_org', 'warehouse:manage']) => ({ organizationId: ORG_A, userId: A_HOLDER_1, permissions });
const memberListing = () => h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)!;
const orgListing = () => h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!;

beforeEach(() => {
    h.db.reset();
    W.seedWorld(h.db, {
        aFeatures: { marketplace: { enabled: true, org_selling: true, default_account_id: ACCOUNT_A }, finances: { enabled: true }, warehouse: { enabled: true } },
    });
    invalidateFeatureCache(ORG_A);
    h.db.tables.warehouse_stock = [
        { id: STOCK, organization_id: ORG_A, location_id: 1 },
        { id: OTHER_STOCK, organization_id: ORG_A, location_id: 1 },
        { id: FOREIGN_STOCK, organization_id: ORG_B, location_id: 9 },
    ];
    h.db.tables.quartermaster_locations = [{ id: 1, organization_id: ORG_A, name: 'Hangar 3', archived_at: null }];
    h.db.tables.v_warehouse_stock_with_qty = [
        { id: STOCK, organization_id: ORG_A, quantity_on_hand: 1000, quantity_reserved: 0, min_level: null },
        { id: OTHER_STOCK, organization_id: ORG_A, quantity_on_hand: 1000, quantity_reserved: 0, min_level: null },
    ];
    h.db.tables.marketplace_listings.push({
        id: MEMBER_LISTING, organization_id: ORG_A, seller_id: A_MEMBER, by_org: false, listed_by_id: A_MEMBER, kind: 'item',
        listing_type: 'sell', title: 'Cargo', quantity: 5, quantity_claimed: 0, status: 'active', warehouse_stock_id: STOCK,
    });
});

const memberInput = (over: Record<string, unknown> = {}) => ({
    kind: 'item' as const, listingType: 'sell' as const, categoryId: null, title: 'Cargo', quantity: 5, visibility: 'internal' as const, ...over,
});

describe('a member listing: a new link is refused, an old one stands and unlinks', () => {
    it('a new member listing with a stock link: LINK_NEEDS_ORG, nothing written', async () => {
        await expect(mkt.createMarketplaceListing(memberInput({ warehouseStockId: OTHER_STOCK }), A_MEMBER, ORG_A)).rejects.toMatchObject(LINK_NEEDS_ORG);
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });

    it('the old link re-sent with a price change stands', async () => {
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { priceUec: 90, warehouseStockId: STOCK }, ORG_A, A_MEMBER, false);
        expect(memberListing()).toMatchObject({ price_uec: 90, warehouse_stock_id: STOCK });
    });

    it('a different link is refused, nothing written', async () => {
        await expect(mkt.updateMarketplaceListing(MEMBER_LISTING, { priceUec: 90, warehouseStockId: OTHER_STOCK }, ORG_A, A_MEMBER, false))
            .rejects.toMatchObject(LINK_NEEDS_ORG);
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(memberListing().warehouse_stock_id).toBe(STOCK);
    });

    it('it unlinks, and is never linked again', async () => {
        await mkt.updateMarketplaceListing(MEMBER_LISTING, { warehouseStockId: null }, ORG_A, A_MEMBER, false);
        expect(memberListing().warehouse_stock_id).toBeNull();
        await expect(mkt.updateMarketplaceListing(MEMBER_LISTING, { warehouseStockId: STOCK }, ORG_A, A_MEMBER, false)).rejects.toMatchObject(LINK_NEEDS_ORG);
        expect(memberListing().warehouse_stock_id).toBeNull();
    });
});

describe('the org links its own stock, under the warehouse gate', () => {
    const orgInput = (over: Record<string, unknown> = {}) => ({ ...memberInput(), warehouseStockId: OTHER_STOCK, ...over });

    it('a holder with warehouse:manage lists the org\'s stock', async () => {
        await createOrgListing(orgInput(), holder());
        expect(h.db.written('marketplace_listings', 'insert')[0]).toMatchObject({ by_org: true, warehouse_stock_id: OTHER_STOCK, account_id: ACCOUNT_A });
    });

    it('without warehouse:manage: refused (SecurityDenial), nothing written', async () => {
        const err = await createOrgListing(orgInput(), holder(['marketplace:sell_as_org', 'warehouse:view', 'warehouse:request'])).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toMatch(/warehouse:manage/);
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });

    it('another org\'s stock is refused as cross-org, before the permission is asked', async () => {
        for (const perms of [['marketplace:sell_as_org', 'warehouse:manage'], ['marketplace:sell_as_org']]) {
            const err = await createOrgListing(orgInput({ warehouseStockId: FOREIGN_STOCK }), holder(perms)).catch((e) => e);
            expect(err).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });

    it('a service never links stock; an armoury line and a build are checked as does (marketplaceArmoury, marketplaceWorkshop)', async () => {
        await expect(createOrgListing(orgInput({ kind: 'service', quantity: null }), holder())).rejects.toThrow('Only an item listing sells or buys stock.');
        await expect(createOrgListing({ ...memberInput(), qmInventoryId: 3 }, holder())).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        await expect(createOrgListing({ ...memberInput(), blueprintId: 3 }, holder())).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(h.db.written('marketplace_listings', 'insert')).toEqual([]);
    });

    it('editing: a new link needs warehouse:manage; the same link and an unlink never do', async () => {
        orgListing().warehouse_stock_id = STOCK;
        const noManage = holder(['marketplace:sell_as_org']);
        await expect(updateOrgListing(L_ORG, { warehouseStockId: OTHER_STOCK }, noManage)).rejects.toThrow(/warehouse:manage/);
        expect(orgListing().warehouse_stock_id).toBe(STOCK);
        await updateOrgListing(L_ORG, { title: 'Sealed', warehouseStockId: STOCK }, noManage);
        expect(orgListing()).toMatchObject({ title: 'Sealed', warehouse_stock_id: STOCK });
        await updateOrgListing(L_ORG, { warehouseStockId: null }, noManage);
        expect(orgListing().warehouse_stock_id).toBeNull();
        await updateOrgListing(L_ORG, { warehouseStockId: OTHER_STOCK }, holder());
        expect(orgListing().warehouse_stock_id).toBe(OTHER_STOCK);
    });
});

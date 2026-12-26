import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// A listing's owner is the session's, never the payload's
// =============================================================================
// 036 gives a listing three owner columns: by_org (the org is the seller), seller_id (the member, null on an org
// listing) and listed_by_id (who listed it). None is ever read from a payload: an org listing is by_org with no
// seller and the acting member as its lister; a member listing is the acting member's own on both. Every other column
// comes from an explicit allowlist, on create and on edit, for both kinds; a hostile payload naming the owner
// columns, another org, the claimed count, the moderation stamps or the status writes none of them.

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
const { invalidateFeatureCache } = await import('../lib/db/common');
const { SUPPLY_QUANTITY_MAX } = await import('../lib/logistics/rules');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, ACCOUNT_A, ACCOUNT_B } = W;

/** Every key a client might try to set that is the server's alone. */
const HOSTILE = {
    by_org: false, byOrg: false, seller_id: 99, sellerId: 99, listed_by_id: 99, listedById: 99,
    organization_id: ORG_B, organizationId: ORG_B, quantity_claimed: 999, quantityClaimed: 999,
    moderation_closed_at: null, review_hidden_at: null, expiry_warned_at: '2026-01-01T00:00:00Z', created_at: '2020-01-01T00:00:00Z',
    id: 'ab000000-0000-4000-8000-0000000000ee', account_id: ACCOUNT_B, platform_location_id: 1,
};

const ORG_CREATE_COLUMNS = [
    'organization_id', 'seller_id', 'by_org', 'listed_by_id', 'account_id', 'kind', 'listing_type', 'category_id', 'title',
    'description', 'quantity', 'quantity_claimed', 'price_uec', 'price_type', 'location', 'platform_location_id', 'tags',
    'visibility', 'status', 'expires_at', 'warehouse_stock_id',
    'qm_inventory_id', // The armoury line, checked in ./sources.ts
    'blueprint_id', 'lead_time_days', 'build_capacity', 'buyer_supplies_note', // The workshop, checked in ./sources.ts
];
const EDITABLE = [
    'title', 'description', 'category_id', 'quantity', 'price_uec', 'price_type', 'platform_location_id', 'tags', 'visibility',
    'expires_at', 'status', 'account_id', 'warehouse_stock_id', 'updated_at',
    'qm_inventory_id',
    'blueprint_id', 'lead_time_days', 'build_capacity', 'buyer_supplies_note',
];
const MEMBER_EDITABLE = [
    'title', 'description', 'category_id', 'quantity', 'price_uec', 'price_type', 'location', 'tags', 'visibility',
    'expires_at', 'status', 'warehouse_stock_id', 'updated_at',
];
const OWNER_COLUMNS = ['by_org', 'seller_id', 'listed_by_id', 'organization_id', 'quantity_claimed', 'moderation_closed_at', 'review_hidden_at', 'expiry_warned_at', 'id', 'created_at'];

beforeEach(() => {
    h.db.reset();
    W.seedWorld(h.db);
    invalidateFeatureCache(ORG_A);
});

const input = { kind: 'item', listingType: 'sell', categoryId: null, title: 'Ore', quantity: 4, priceUec: 50, visibility: 'internal' };

describe('a listing\'s quantity is a whole number within the bound, whoever sells and however it is written', () => {
    const BAD = [SUPPLY_QUANTITY_MAX + 1, 2_147_483_647, 1.5];
    const actor = { organizationId: ORG_A, userId: A_HOLDER_2 };

    it('past it is refused in words with nothing written: a member\'s and the org\'s, created and edited', async () => {
        const { id: mine } = await mkt.createMarketplaceListing({ ...input } as never, A_MEMBER, ORG_A);
        const writes = () => h.db.written('marketplace_listings', 'insert').length + h.db.written('marketplace_listings', 'update').length;
        const before = writes();
        for (const quantity of BAD) {
            for (const run of [
                () => mkt.createMarketplaceListing({ ...input, quantity } as never, A_MEMBER, ORG_A),
                () => mkt.updateMarketplaceListing(mine, { quantity }, ORG_A, A_MEMBER, false),
                () => createOrgListing({ ...input, quantity, accountId: ACCOUNT_A } as never, actor),
                () => updateOrgListing(L_ORG, { quantity } as never, actor),
            ]) await expect(run(), String(quantity)).rejects.toThrow(/quantity/i);
        }
        expect(writes()).toBe(before);
        await mkt.updateMarketplaceListing(mine, { quantity: SUPPLY_QUANTITY_MAX }, ORG_A, A_MEMBER, false);
        expect(writes()).toBe(before + 1);
    });
});

describe('an org listing: by_org, seller_id and listed_by_id are built from the session', () => {
    it('create: the org is the seller, no member is, the acting holder listed it, in the holder\'s own org', async () => {
        await createOrgListing({ ...input, ...HOSTILE, accountId: ACCOUNT_A, placeId: 700 } as never, { organizationId: ORG_A, userId: A_HOLDER_2 });
        const [row] = h.db.written('marketplace_listings', 'insert');
        expect(row).toMatchObject({
            organization_id: ORG_A, by_org: true, seller_id: null, listed_by_id: A_HOLDER_2, account_id: ACCOUNT_A,
            platform_location_id: 700, quantity_claimed: 0, status: 'active',
        });
        expect(Object.keys(row).sort()).toEqual([...ORG_CREATE_COLUMNS].sort());
    });

    it('edit: a hostile patch writes only the editable columns, never an owner column', async () => {
        await updateOrgListing(L_ORG, { title: 'Sealed', ...HOSTILE } as never, { organizationId: ORG_A, userId: A_HOLDER_1 });
        const [patch] = h.db.written('marketplace_listings', 'update');
        expect(patch.title).toBe('Sealed');
        for (const key of Object.keys(patch)) expect(EDITABLE, `${key} is not an editable column`).toContain(key);
        for (const key of OWNER_COLUMNS) expect(patch, `${key} came from the payload`).not.toHaveProperty(key);
        const row = h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!;
        expect(row).toMatchObject({ organization_id: ORG_A, by_org: true, seller_id: null, listed_by_id: A_HOLDER_1, account_id: ACCOUNT_A, quantity_claimed: 0 });
    });

    it('edit: the account the patch names is checked in the org (another org\'s is refused, nothing written)', async () => {
        await expect(updateOrgListing(L_ORG, { accountId: ACCOUNT_B }, { organizationId: ORG_A, userId: A_HOLDER_1 }))
            .rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
    });
});

describe('a member listing: the acting member is its seller and its lister, never the org', () => {
    it('create: by_org false, seller and lister the member, no account, whatever the payload says', async () => {
        await mkt.createMarketplaceListing({ ...input, ...HOSTILE, by_org: true, byOrg: true, accountId: ACCOUNT_A } as never, A_MEMBER, ORG_A);
        const [row] = h.db.written('marketplace_listings', 'insert');
        expect(row).toMatchObject({ organization_id: ORG_A, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, quantity_claimed: 0, status: 'active' });
        expect(row).not.toHaveProperty('account_id');
        expect(row).not.toHaveProperty('platform_location_id');
    });

    it('edit: a hostile patch writes no owner column', async () => {
        h.db.tables.marketplace_listings.push({ id: 'm-1', organization_id: ORG_A, seller_id: A_MEMBER, by_org: false, listed_by_id: A_MEMBER, status: 'active' });
        await mkt.updateMarketplaceListing('m-1', { title: 'Renamed', ...HOSTILE, byOrg: true, by_org: true } as never, ORG_A, A_MEMBER, false);
        const [patch] = h.db.written('marketplace_listings', 'update');
        for (const key of Object.keys(patch)) expect(MEMBER_EDITABLE, `${key} is not an editable column`).toContain(key);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === 'm-1')).toMatchObject({ by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER });
    });
});

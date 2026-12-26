import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The shelf's lock and the dispatcher's lock are one rule over one source
// =============================================================================
// 036's shelf drops a foreign row whose org is locked by lib/db/organizations.ts's cap rule over member_count and
// over_cap_grace_until, with the tier caps the server hands it (p_caps, getTierCapsStrict). The listing read and every
// accept ask getOrgEnforcement instead. For every state of the listing org, the shelf shows its listing exactly when
// getOrgEnforcement says it is not locked, and the listing read answers the same: a tier the caps do not name (an
// inactive one) is off the shelf as getOrgEnforcement refuses it. Here the caps the reader builds are held to the rule
// (tests/fixtures/marketplaceShelfSql.ts mirrors the predicate).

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
const { readShelf } = await import('../lib/db/marketplace/reads/shelf');
const { readListing } = await import('../lib/db/marketplace/reads/listing');
const { getOrgEnforcement, invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { invalidateFeatureCache } = await import('../lib/db/common');

const { ORG_A, ORG_B, L_ORG } = W;
const DAY = 86_400_000;

beforeEach(() => {
    h.db.reset();
    K7.seedK7World(h.db);
    h.db.tables.alliance_terms = []; // the platform route alone
    h.db.tables.pricing_tiers.push(
        { tier_name: 'squadron', is_active: true, min_members: 6, max_members: 50 },
        { tier_name: 'retired', is_active: false, min_members: 0, max_members: 1000 },
    );
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const states: Array<[string, Row]> = [
    ['an uncapped tier, any count', { pricing_tier: 'free', member_count: 5000 }],
    ['under its cap', { pricing_tier: 'small', member_count: 4 }],
    ['at its cap', { pricing_tier: 'small', member_count: 5 }],
    ['one over its cap, no grace', { pricing_tier: 'small', member_count: 6 }],
    ['over its cap inside its grace', { pricing_tier: 'small', member_count: 9, over_cap_grace_until: new Date(Date.now() + 3 * DAY).toISOString() }],
    ['over its cap, its grace run out', { pricing_tier: 'small', member_count: 9, over_cap_grace_until: new Date(Date.now() - DAY).toISOString() }],
    ['a tier whose cap is above its minimum, under it', { pricing_tier: 'squadron', member_count: 20 }],
    ['a tier whose cap is above its minimum, over it', { pricing_tier: 'squadron', member_count: 51 }],
];

// 045 re-made the shelf's three functions with the same signatures: the keys the reader has always sent read further in SQL, and
// a page asked for with no sort is the newest-first page it always was.
describe('045: the reader with the shelf re-made', () => {
    beforeEach(() => {
        Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!, { status: 'active', visibility: 'internal', category_id: 12, tags: ['salvage'], expires_at: null });
        h.db.tables.marketplace_categories = [{ id: 10, parent_id: null }, { id: 12, parent_id: 10 }];
    });
    const shelfIds = async (query: Record<string, unknown>) => (await readShelf(ORG_A, query)).rows.map((r: { id: string }) => r.id);

    it('a category asks the old key and reads its subtree; a search asks the old key and reads a tag', async () => {
        expect(await shelfIds({ categoryId: 10 })).toContain(L_ORG);
        expect(h.db.rpcCalls.find((c) => c.name === 'marketplace_shelf_page')?.args.p_filters).toEqual({ category: 10 });
        expect(await shelfIds({ categoryId: 12 })).toContain(L_ORG);
        expect(await shelfIds({ categoryId: 99 })).not.toContain(L_ORG);
        expect(await shelfIds({ q: 'SALVAGE' })).toContain(L_ORG);
        expect(await shelfIds({ q: 'no such thing' })).not.toContain(L_ORG);
    });

    // The review's probe, on the mirror.
    it('a search reads the platform\'s commodity name, never an org\'s own catalogue name, on a foreign row or its own', async () => {
        Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!, { visibility: 'platform', warehouse_stock_id: 901, title: 'Surplus crate', tags: [] });
        h.db.tables.warehouse_platform_commodities = [{ id: 7001, name: 'Agricium' }];
        h.db.tables.warehouse_catalog = [{ id: 1, organization_id: ORG_A, name: 'Seized from Vance, case 12', platform_commodity_id: 7001 }];
        h.db.tables.warehouse_stock = [{ id: 901, organization_id: ORG_A, catalog_id: 1 }];
        const foreign = async (q: string) => (await readShelf(ORG_B, { q })).rows.map((r: { id: string }) => r.id);
        expect(await foreign('Agricium')).toContain(L_ORG);
        expect(await shelfIds({ q: 'Agricium' })).toContain(L_ORG);
        for (const probe of ['Seized', 'Vance', 'case 1']) {
            expect(await foreign(probe)).not.toContain(L_ORG);
            expect(await shelfIds({ q: probe })).not.toContain(L_ORG);
        }
    });

    it('with no sort asked, the page and its cursor are the newest-first keyset the reader has always read', async () => {
        const page = await readShelf(ORG_A, { limit: 1 });
        const call = h.db.rpcCalls.find((c) => c.name === 'marketplace_shelf_page');
        expect(call?.args.p_filters).not.toHaveProperty('sort');
        expect(call?.args.p_filters).not.toHaveProperty('barter');
        expect(page.next).not.toBeNull();
        expect(Object.keys(page.next as object).sort()).toEqual(['createdAt', 'id']);
    });
});

describe('the shelf\'s lock is getOrgEnforcement\'s', () => {
    it.each(states)('the listing org %s', async (_label, state) => {
        Object.assign(h.db.tables.organizations.find((o) => o.id === ORG_A) as Row, state);
        invalidateOrgEnforcementCache(ORG_A);
        const { locked } = await getOrgEnforcement(ORG_A);
        const onShelf = (await readShelf(ORG_B, {})).rows.some((r) => r.id === L_ORG);
        expect(onShelf).toBe(!locked);
        if (locked) await expect(readListing(ORG_B, L_ORG)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        else expect((await readListing(ORG_B, L_ORG)).id).toBe(L_ORG);
    });

    it('a tier no longer offered: getOrgEnforcement refuses it, and the shelf leaves the org out', async () => {
        Object.assign(h.db.tables.organizations.find((o) => o.id === ORG_A) as Row, { pricing_tier: 'retired', member_count: 3 });
        invalidateOrgEnforcementCache(ORG_A);
        await expect(getOrgEnforcement(ORG_A)).rejects.toThrow();
        expect((await readShelf(ORG_B, {})).rows.some((r) => r.id === L_ORG)).toBe(false);
        await expect(readListing(ORG_B, L_ORG)).rejects.toThrow();
    });

    it('the caps handed to the SQL are every offered tier\'s cap, read fresh, and a failed read is no shelf', async () => {
        await readShelf(ORG_B, {});
        const call = h.db.rpcCalls.find((c) => c.name === 'marketplace_shelf_page');
        expect(call?.args.p_caps).toEqual({ free: null, small: 5, squadron: 50 });
        h.db.readErrors.pricing_tiers = () => ({ code: '57014', message: 'canceling statement due to statement timeout' });
        await expect(readShelf(ORG_B, {})).rejects.toThrow();
    });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Marketplace barter / mixed-consideration security guards
// =============================================================================
// Regression-locks the design red-team's confirmed findings + the Rule-2/Rule-5
// guards for the aUEC + item/commodity consideration feature:
//   - BOLA: a barter leg may pin a PLATFORM-GLOBAL catalog row only; an org-custom
//     / foreign qm_catalog row is rejected (assertPlatformCatalogRef).
//   - REPLACE BOLA: updateMarketplaceListing's consideration replace requires a
//     confirmed-ownership assert (never the silent-no-op UPDATE).
//   - Mass-assignment: legs are rebuilt from an allowlist (no client id/parent-key).
//   - Bounds: leg cap, quantity bounds, negative/over-max price all reject.
//   - Feature gate: barter payloads are ignored when barter is disabled.
//   - Freeze: propose snapshots the proposer's legs onto the contract.
//
// Behaviour-true supabase stub (mirrors tests/handoffWriteSideGuards.test.ts) —
// inserts land in a queryable store so post-insert re-reads resolve.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: {} as Record<string, Array<Record<string, unknown>>>,
    };
    // Inject a DB failure on the INSERT for the named table(s) — lets tests exercise
    // the compensating-rollback / insert-before-delete paths (red-team: those were
    // previously unverifiable, giving false confidence about atomicity).
    const errorOnInsert = new Set<string>();

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;

        const matched = () =>
            (state.rows[table] || []).filter(r => preds.every(([c, v]) => String(r[c]) === String(v)));

        const settle = (): { data: Array<Record<string, unknown>>; error: unknown } => {
            if (verb === 'insert') {
                if (errorOnInsert.has(table)) return { data: [], error: { message: 'injected insert failure' } };
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (state.rows[table] || []).length;
                const out = arr.map((p, i) => ({ id: `gen-${table}-${base + i + 1}`, ...p }));
                state.rows[table] = (state.rows[table] || []).concat(out);
                (state.inserted[table] = state.inserted[table] || []).push(...arr);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'delete') {
                const keep = (state.rows[table] || []).filter(r => !preds.every(([c, v]) => String(r[c]) === String(v)));
                state.rows[table] = keep;
                return { data: [], error: null };
            }
            return { data: matched(), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            or: () => builder, in: () => builder, is: () => builder, ilike: () => builder,
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub, errorOnInsert };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));

import {
    createMarketplaceListing,
    updateMarketplaceListing,
    proposeMarketplaceContract,
} from '../lib/db/marketplace';

// Distinct orgs with STABLE features (hasFeature caches per org).
const ORG_ON = '11111111-1111-4111-8111-111111111111';   // barter enabled
const ORG_OFF = '22222222-2222-4222-8222-222222222222';  // barter disabled
const SELLER = 7;
const BUYER = 3;
const L1 = 'a1000000-0000-4000-8000-000000000001'; // a listing id is a UUID (the listing read refuses any other shape as the ONE 404)

const listingInput = (over: Record<string, unknown> = {}) => ({
    kind: 'item' as const, listingType: 'sell' as const, categoryId: null,
    title: 'Quantum Drive', quantity: 1, priceUec: 1000, priceType: 'fixed' as const,
    visibility: 'internal' as const, ...over,
});

beforeEach(() => {
    h.state.rows = {};
    h.state.inserted = {};
    h.errorOnInsert.clear();
    h.state.rows.organizations = [
        { id: ORG_ON, features: { marketplace: { enabled: true, barter_enabled: true } } },
        { id: ORG_OFF, features: { marketplace: { enabled: true } } },
    ];
    // Platform-global catalog row (org null) vs org-custom row (org set).
    h.state.rows.quartermaster_catalog = [
        { id: 100, organization_id: null },        // platform — allowed
        { id: 200, organization_id: ORG_OFF },     // foreign org-custom — must be rejected
        { id: 300, organization_id: ORG_ON },      // own org-custom — still rejected (platform-only)
    ];
    h.state.rows.warehouse_platform_commodities = [{ id: 50 }];
    h.state.rows.marketplace_listings = [];
    h.state.rows.marketplace_contracts = [];
});

describe('barter BOLA — catalog legs must be platform-global', () => {
    it('rejects an item leg pinned to a FOREIGN org-custom qm_catalog row', async () => {
        await expect(createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'item', label: 'X', quantity: 1, qmCatalogId: 200 }] }),
            SELLER, ORG_ON,
        )).rejects.toThrow(/game catalogue/i);
        expect(h.state.inserted.marketplace_listing_considerations || []).toHaveLength(0);
    });

    it('rejects an item leg pinned to the caller\'s OWN org-custom row (platform-only)', async () => {
        await expect(createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'item', label: 'X', quantity: 1, qmCatalogId: 300 }] }),
            SELLER, ORG_ON,
        )).rejects.toThrow(/game catalogue/i);
    });

    it('rejects a commodity leg pinned to a nonexistent commodity id', async () => {
        await expect(createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'commodity', label: 'X', quantity: 1, commodityId: 9999 }] }),
            SELLER, ORG_ON,
        )).rejects.toThrow(/commodity/i);
    });

    it('accepts a platform qm_catalog leg + a free-text leg', async () => {
        await createMarketplaceListing(
            listingInput({ considerations: [
                { componentType: 'item', label: 'Ares Ion', quantity: 2, qmCatalogId: 100 },
                { componentType: 'commodity', label: 'Titanium', quantity: 500 },
            ] }),
            SELLER, ORG_ON,
        );
        const legs = h.state.inserted.marketplace_listing_considerations || [];
        expect(legs).toHaveLength(2);
        expect(legs[0].qm_catalog_id).toBe(100);
        expect(legs[1].commodity_id).toBeNull();
    });
});

describe('barter mass-assignment + bounds', () => {
    it('rebuilds each leg from an allowlist (drops client id / parent-key / injected sort_order)', async () => {
        await createMarketplaceListing(
            listingInput({ considerations: [{
                componentType: 'item', label: '  Ares Ion  ', quantity: 2, notes: 'clean',
                // hostile extras — must NOT survive:
                id: 'evil', listing_id: 'evil-listing', sort_order: 999, commodityId: 50,
            } as never] }),
            SELLER, ORG_ON,
        );
        const leg = (h.state.inserted.marketplace_listing_considerations || [])[0];
        expect(Object.keys(leg).sort()).toEqual(
            ['commodity_id', 'component_type', 'label', 'listing_id', 'notes', 'qm_catalog_id', 'quantity', 'sort_order'].sort(),
        );
        expect(leg.id).toBeUndefined();
        expect(leg.listing_id).not.toBe('evil-listing'); // server-set to the real listing id
        expect(leg.sort_order).toBe(0);                  // index, not the injected 999
        expect(leg.label).toBe('Ares Ion');              // trimmed
        expect(leg.commodity_id).toBeNull();             // item kind → commodity FK nulled
    });

    it('rejects more than 10 legs', async () => {
        const many = Array.from({ length: 11 }, (_, i) => ({ componentType: 'item' as const, label: `L${i}`, quantity: 1 }));
        await expect(createMarketplaceListing(listingInput({ considerations: many }), SELLER, ORG_ON))
            .rejects.toThrow(/at most 10/i);
    });

    it('rejects a leg with quantity 0 or negative', async () => {
        await expect(createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'item', label: 'X', quantity: 0 }] }), SELLER, ORG_ON,
        )).rejects.toThrow(/quantity/i);
    });

    it('rejects a negative price', async () => {
        await expect(createMarketplaceListing(listingInput({ priceUec: -5 }), SELLER, ORG_ON))
            .rejects.toThrow(/between 0 and/i);
    });

    it('rejects an over-ceiling price (JS-precision overflow guard)', async () => {
        await expect(createMarketplaceListing(listingInput({ priceUec: 9_000_000_000_000_000 }), SELLER, ORG_ON))
            .rejects.toThrow(/between 0 and/i);
    });
});

describe('barter feature gate', () => {
    it('ignores consideration payloads when barter is disabled', async () => {
        await createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'item', label: 'X', quantity: 1 }] }),
            SELLER, ORG_OFF,
        );
        expect(h.state.inserted.marketplace_listing_considerations || []).toHaveLength(0);
    });
});

describe('listing-consideration REPLACE BOLA (red-team HIGH)', () => {
    beforeEach(() => {
        h.state.rows.marketplace_listings = [
            { id: L1, organization_id: ORG_ON, seller_id: SELLER, by_org: false, status: 'active' },
        ];
    });

    it('a non-owner cannot wipe/rewrite the listing bundle (the one 404 before anything is read, no child write)', async () => {
        await expect(updateMarketplaceListing(
            L1,
            { considerations: [{ componentType: 'item', label: 'HIJACK', quantity: 1 }] },
            ORG_ON, /* callerUserId (not the owner) */ 999, /* canModerate */ false,
        )).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        expect(h.state.inserted.marketplace_listing_considerations || []).toHaveLength(0);
    });

    it('the owner CAN replace their own listing bundle', async () => {
        await updateMarketplaceListing(
            L1,
            { considerations: [{ componentType: 'item', label: 'Ares Ion', quantity: 3, qmCatalogId: 100 }] },
            ORG_ON, SELLER, false,
        );
        const legs = h.state.inserted.marketplace_listing_considerations || [];
        expect(legs).toHaveLength(1);
        expect(legs[0].qm_catalog_id).toBe(100);
    });
});

describe('propose freezes the proposer bundle onto the contract', () => {
    beforeEach(() => {
        h.state.rows.marketplace_listings = [{
            id: L1, organization_id: ORG_ON, seller_id: SELLER, kind: 'item', listing_type: 'sell',
            title: 'Quantum Drive', quantity: 5, quantity_claimed: 0, price_uec: 1000, price_type: 'fixed',
            visibility: 'internal', status: 'active', warehouse_stock_id: null,
            created_at: '2026-07-01T00:00:00Z', updated_at: '2026-07-01T00:00:00Z',
            seller: null, category: null, organization: null, considerations: [],
        }];
    });

    it('snapshots the proposer legs + uses the offered aUEC', async () => {
        await proposeMarketplaceContract(
            { listingId: L1, quantity: 2, considerations: [{ componentType: 'commodity', label: 'Gold', quantity: 10 }], offeredPriceUec: 750 },
            BUYER, ORG_ON,
        );
        const contract = (h.state.inserted.marketplace_contracts || [])[0];
        expect(contract.agreed_price_uec).toBe(750);           // proposer-offered, validated
        const legs = h.state.inserted.marketplace_contract_considerations || [];
        expect(legs).toHaveLength(1);
        expect(legs[0].label).toBe('Gold');
    });

    it("names the listing's own org as the contract's listing org (036: the org pair onto the listing; a CHECK refuses a listing without it)", async () => {
        await proposeMarketplaceContract({ listingId: L1, quantity: 1 }, BUYER, ORG_ON);
        const contract = (h.state.inserted.marketplace_contracts || [])[0];
        expect(contract.listing_id).toBe(L1);
        expect(contract.listing_org_id).toBe(ORG_ON);
        expect(contract.listing_org_id).toBe(contract.seller_org_id);   // a sell listing's owner is the seller side
    });

    it('ignores barter payloads on propose when barter is disabled', async () => {
        h.state.rows.marketplace_listings[0].organization_id = ORG_OFF;
        await proposeMarketplaceContract(
            { listingId: L1, quantity: 1, considerations: [{ componentType: 'commodity', label: 'Gold', quantity: 10 }], offeredPriceUec: 1 },
            BUYER, ORG_OFF,
        );
        expect(h.state.inserted.marketplace_contract_considerations || []).toHaveLength(0);
        const contract = (h.state.inserted.marketplace_contracts || [])[0];
        expect(contract.agreed_price_uec).toBe(1000);          // listing-derived, not the offered 1
    });
});

describe('barter insert-failure rollback (atomicity)', () => {
    it('createMarketplaceListing rolls back the listing when the consideration insert fails', async () => {
        h.errorOnInsert.add('marketplace_listing_considerations');
        await expect(createMarketplaceListing(
            listingInput({ considerations: [{ componentType: 'item', label: 'X', quantity: 1 }] }),
            SELLER, ORG_ON,
        )).rejects.toThrow();
        // The just-created listing must NOT survive — the compensating delete ran.
        expect(h.state.rows.marketplace_listings || []).toHaveLength(0);
    });

    it('updateMarketplaceListing preserves the prior bundle when the new insert fails (insert-before-delete)', async () => {
        h.state.rows.marketplace_listings = [{ id: L1, organization_id: ORG_ON, seller_id: SELLER, by_org: false, status: 'active' }];
        h.state.rows.marketplace_listing_considerations = [
            { id: 'old1', listing_id: L1, component_type: 'item', label: 'OLD-A', qm_catalog_id: null, commodity_id: null, quantity: 1, notes: null, sort_order: 0 },
            { id: 'old2', listing_id: L1, component_type: 'commodity', label: 'OLD-B', qm_catalog_id: null, commodity_id: null, quantity: 2, notes: null, sort_order: 1 },
        ];
        h.errorOnInsert.add('marketplace_listing_considerations');
        await expect(updateMarketplaceListing(
            L1, { considerations: [{ componentType: 'item', label: 'NEW', quantity: 5 }] }, ORG_ON, SELLER, false,
        )).rejects.toThrow();
        // The old bundle is intact — the id-scoped delete never ran (insert threw first).
        const legs = h.state.rows.marketplace_listing_considerations || [];
        expect(legs.map(l => l.label).sort()).toEqual(['OLD-A', 'OLD-B']);
    });

    it('propose rolls back the pending contract when the barter leg insert fails', async () => {
        h.state.rows.marketplace_listings = [{
            id: L1, organization_id: ORG_ON, seller_id: SELLER, kind: 'item', listing_type: 'sell',
            title: 'Quantum Drive', quantity: 5, quantity_claimed: 0, price_uec: 1000, price_type: 'fixed',
            visibility: 'internal', status: 'active', warehouse_stock_id: null,
            created_at: '2026-07-01T00:00:00Z', updated_at: '2026-07-01T00:00:00Z',
            seller: null, category: null, organization: null, considerations: [],
        }];
        h.errorOnInsert.add('marketplace_contract_considerations');
        await expect(proposeMarketplaceContract(
            { listingId: L1, quantity: 1, considerations: [{ componentType: 'commodity', label: 'Gold', quantity: 10 }] },
            BUYER, ORG_ON,
        )).rejects.toThrow();
        // The just-created 'proposed' contract must NOT survive the failed leg insert.
        expect(h.state.rows.marketplace_contracts || []).toHaveLength(0);
    });
});

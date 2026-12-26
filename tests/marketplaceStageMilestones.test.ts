import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// What v15's still-live writers do on a 036 database
// =============================================================================
// 1. Since 036 every live contract carries a STAGE: a marketplace_contract_milestones row with a quantity or an amount
//    ("The whole trade", backfilled once). A stage is delivered through the stage functions and never ticked. v15's
//    milestone writers listed it as a plain milestone, so either party could DELETE it while the contract was accepted
//    (which released the seller's hold, and left the contract with nothing to deliver), and the tick tripped 036's
//    stage_shape CHECK. They now reach plain milestones only.
// 2. v15's report writer named no listing org. After 036 a listing report must (CHECK, and the org pair onto the listing),
//    or the listing org's delete is refused for ever by the report's NO ACTION key. It now writes the listing's org and
//    the queue its reporter's scope names.
// The fake applies every eq/in/is filter it is given, so a writer that drops the stage filter reaches the stage here.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;
        let returning = false;
        const matched = () => (h.rows[table] ?? []).filter((r) => filters.every((f) => f(r)));
        const settle = (): { data: unknown; error: null } => {
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const out = arr.map((p, i) => ({ id: `gen-${table}-${(h.rows[table] ?? []).length + i + 1}`, ...p }));
                h.rows[table] = (h.rows[table] ?? []).concat(out);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach((r) => Object.assign(r, payload));
                return { data: returning ? rows.map((r) => ({ ...r })) : null, error: null };
            }
            if (verb === 'delete') {
                const doomed = new Set(matched());
                h.rows[table] = (h.rows[table] ?? []).filter((r) => !doomed.has(r));
                return { data: returning ? [...doomed].map((r) => ({ ...r })) : null, error: null };
            }
            return { data: matched().map((r) => ({ ...r })), error: null };
        };
        const b: Record<string, unknown> = {
            select: () => { if (verb !== 'select') returning = true; return b; },
            insert: (p: unknown) => { verb = 'insert'; payload = p; return b; },
            update: (p: unknown) => { verb = 'update'; payload = p; return b; },
            delete: () => { verb = 'delete'; return b; },
            eq: (c: string, v: unknown) => { filters.push((r) => String(r[c]) === String(v)); return b; },
            in: (c: string, vs: unknown[]) => { filters.push((r) => vs.map(String).includes(String(r[c]))); return b; },
            is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
            or: () => b, order: () => b, limit: () => b,
            single: async () => { const { data, error } = settle(); return { data: (data as unknown[] | null)?.[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: (data as unknown[] | null)?.[0] ?? null, error }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return b;
    };
    return {
        supabase: {
            from: (t: string) => makeBuilder(t),
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
            removeChannel: () => undefined,
        },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
    };
});
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, broadcastToOrg: () => undefined, hasFeature: async () => true, isModuleOn: async () => true };
});
// A listing report resolves its listing the listing read's way (reads/listing.ts visibleListing;
// marketplaceCrossOrgReads). Here it hands back the seeded row, so these tests keep to what the writer names.
vi.mock('../lib/db/marketplace/reads/listing.js', () => ({
    visibleListing: async (org: string, id: string) => {
        const row = (h.rows.marketplace_listings ?? []).find((l) => l.id === id);
        if (!row) throw new Error('gone');
        return { row, scope: row.organization_id === org ? 'own' : 'platform' };
    },
}));

// v15's get_milestones is retired (the contract page reads the plain milestones); the writers stay.
const { toggleContractMilestone, deleteContractMilestone, createMarketplaceReport } = await import('../lib/db/marketplace');

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SELLER = 12;      // A's
const BUYER = 21;       // B's
const K1 = 'contract-1';
const K2 = 'contract-2';      // between two of A's members
const C = 'cccccccc-0000-4000-8000-00000000000c';
const STAGE = 1;
const PLAIN = 2;

const milestones = () => h.rows.marketplace_contract_milestones;

beforeEach(() => {
    h.rows = {
        marketplace_contracts: [{
            id: K1, listing_id: 'listing-1', listing_org_id: A, kind: 'item', quantity: 4, status: 'accepted',
            seller_id: SELLER, seller_org_id: A, buyer_id: BUYER, buyer_org_id: B, proposed_by_id: BUYER,
        }, {
            id: K2, listing_id: 'listing-1', listing_org_id: A, kind: 'item', quantity: 1, status: 'accepted',
            seller_id: SELLER, seller_org_id: A, buyer_id: 13, buyer_org_id: A, proposed_by_id: 13,
        }],
        marketplace_contract_milestones: [
            { id: STAGE, contract_id: K1, title: 'The whole trade', sort_order: 1, quantity: 4, amount_uec: 400, completed_at: null, completed_by_id: null },
            { id: PLAIN, contract_id: K1, title: 'Meet at the pad', sort_order: 0, quantity: null, amount_uec: null, completed_at: null, completed_by_id: null },
        ],
        marketplace_listings: [
            { id: 'listing-1', organization_id: A, seller_id: SELLER, kind: 'item', listing_type: 'sell', title: 'Ore', visibility: 'platform', status: 'active' },
        ],
        marketplace_reports: [],
    };
});

describe("v15's milestone writers reach plain milestones only, never a stage", () => {
    // A stage is refused in words, STAGES_ARE_DELIVERED (409), not "not found".
    const STAGES_ARE_DELIVERED = { clientCode: 'STAGES_ARE_DELIVERED', httpStatus: 409, message: 'Stages are delivered, not ticked.' };

    it('the buyer cannot delete the stage: refused, and the stage (the hold) stays', async () => {
        await expect(deleteContractMilestone(STAGE, K1, BUYER, B)).rejects.toMatchObject(STAGES_ARE_DELIVERED);
        await expect(deleteContractMilestone(STAGE, K1, SELLER, A)).rejects.toMatchObject(STAGES_ARE_DELIVERED);
        expect(milestones().map((m) => m.id).sort()).toEqual([STAGE, PLAIN]);
    });

    it('a milestone of another contract is still not found', async () => {
        await expect(deleteContractMilestone(PLAIN, K2, SELLER, A)).rejects.toThrow('Milestone not found on this contract.');
        await expect(toggleContractMilestone(PLAIN, K2, SELLER, A)).rejects.toThrow('Milestone not found on this contract.');
        expect(milestones().map((m) => m.id).sort()).toEqual([STAGE, PLAIN]);
    });

    it('a plain milestone still deletes', async () => {
        await deleteContractMilestone(PLAIN, K1, BUYER, B);
        expect(milestones().map((m) => m.id)).toEqual([STAGE]);
    });

    it('the seller cannot tick the stage: refused, nothing written, the contract still accepted', async () => {
        await expect(toggleContractMilestone(STAGE, K1, SELLER, A)).rejects.toMatchObject(STAGES_ARE_DELIVERED);
        expect(milestones().find((m) => m.id === STAGE)?.completed_at).toBeNull();
        expect(h.rows.marketplace_contracts[0].status).toBe('accepted');
    });

    it('a plain milestone still ticks', async () => {
        await toggleContractMilestone(PLAIN, K1, SELLER, A);
        expect(milestones().find((m) => m.id === PLAIN)?.completed_by_id).toBe(SELLER);
        expect(milestones().find((m) => m.id === STAGE)?.completed_at).toBeNull();
    });
});

describe("v15's report writer names the listing's org and the queue", () => {

    it("our own member reporting our listing: the listing org named, the org's desk", async () => {
        await createMarketplaceReport({ listingId: 'listing-1', reasonCategory: 'spam' }, 13, A);
        expect(h.rows.marketplace_reports[0]).toMatchObject({ listing_id: 'listing-1', listing_org_id: A, queue: 'org', reporter_org_id: A });
    });
});

// 3. A contract report (no listing) names its contract's listing org, as 036's backfill gives the reports before it (its
//    party guard refuses any other org there), and goes to that org's desk only when both sides are in it: the backfill
//    and the writer read one rule. A reporter whose org is not a side is refused before anything is written.
describe("v15's report writer on a contract: the contract's listing org, and the org's desk only inside one org", () => {


    it("our member reporting a trade between two of our members: the org's desk", async () => {
        await createMarketplaceReport({ contractId: K2, reasonCategory: 'other' }, 13, A);
        expect(h.rows.marketplace_reports[0]).toMatchObject({ contract_id: K2, listing_org_id: A, queue: 'org', reporter_org_id: A });
    });

    it('a member of an org that is neither side: refused, nothing written', async () => {
        await expect(createMarketplaceReport({ contractId: K1, reasonCategory: 'scam' }, 31, C)).rejects.toThrow('Contract not found or not visible to you.');
        await expect(createMarketplaceReport({ contractId: 'contract-404', reasonCategory: 'scam' }, 13, A)).rejects.toThrow('Contract not found or not visible to you.');
        expect(h.rows.marketplace_reports).toHaveLength(0);
    });
});

// 4. v15's platform review (no words, a fixed sentence) is gone: the platform decides in its own words, required
//    (lib/db/marketplace/moderation.ts platformDecideReport).

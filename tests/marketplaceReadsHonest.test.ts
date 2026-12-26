import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The Marketplace's party reads are honest
// =============================================================================
//   - A count that could not be read is `unavailable`, never 0, and the rows beside it still read.
//   - A count, when read, is exact: a head count over the same scope as the rows, one per band.
//   - A meta is listMetaOf's, on the same query as the rows (the scope and the band are both SQL), and a keyset walks the
//     whole list without a gap or a repeat. An oldest-first band claims no recency stamp.
//   - A stage's money that could not be read is `unavailable`, never a state guessed at; the page still reads.
// The REAL readers against the row store.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const C = await import('./fixtures/marketplaceContractWorld');
const { readContracts } = await import('../lib/db/marketplace/reads/contracts');
const { readContractPage } = await import('../lib/db/marketplace/reads/contractPage');
const { readOrgTrades } = await import('../lib/db/marketplace/reads/orgTrades');
const { listMetaOf } = await import('../lib/listMeta');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_HOLDER_1, A_MEMBER } = W;
const boom = { code: 'XX000', message: 'the database is down' };
/** A head count selects the id alone; the rows select the read's column list. */
const failCounts = (table: string): void => { h.db.readErrors[table] = (cols) => (cols === 'id' ? boom : null); };

beforeEach(() => {
    h.db.reset();
    C.seedContractWorld(h.db);
    h.db.honourOrder = true;
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe('contracts: exact counts, or unavailable; never 0', () => {
    it('each band counted exactly over the scope, every row in exactly one band', async () => {
        const page = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org' });
        expect(page.counts).toEqual({ state: 'ok', data: { offered: 2, live: 4, completed: 0, cancelled: 0 } });
        const mine = await readContracts(ORG_A, A_MEMBER, { scope: 'mine' });
        expect(mine.counts).toEqual({ state: 'ok', data: { offered: 0, live: 1, completed: 1, cancelled: 0 } });
    });

    it('a count that could not be read is unavailable, and the rows still read', async () => {
        failCounts('marketplace_contracts');
        const page = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org' });
        expect(page.counts).toEqual({ state: 'unavailable' });
        expect(page.rows).toHaveLength(6);
    });

    it('the rows that could not be read throw: never a confident empty', async () => {
        h.db.readErrors.marketplace_contracts = (cols) => (cols !== 'id' ? boom : null);
        await expect(readContracts(ORG_A, A_HOLDER_1, { scope: 'org' })).rejects.toThrow();
    });
});

describe('contracts: the meta is listMetaOf\'s and the keyset is whole', () => {
    it('a full window and a short one, built from the rows on the wire', async () => {
        const all = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org' });
        expect(all.meta).toEqual(listMetaOf(all.rows, 50, (r) => r.proposedAt));
        expect(all.meta).toEqual({ cap: 50, returned: 6, saturated: false, oldestIncludedAt: '2026-10-02T00:00:00Z' });
        expect(all.next).toBeNull();
        const seen: string[] = [];
        let after: { proposedAt: string; id: string } | undefined;
        for (let i = 0; i < 4; i++) {
            const page = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org', after, limit: 2 });
            seen.push(...page.rows.map((r) => r.id));
            if (page.rows.length === 2) expect(page.meta).toEqual({ cap: 2, returned: 2, saturated: true, oldestIncludedAt: page.rows[1].proposedAt });
            if (!page.next) break;
            after = page.next;
        }
        expect(seen).toEqual(all.rows.map((r) => r.id));
    });

    it('a band is filtered in SQL: only its statuses come back', async () => {
        const live = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org', band: 'live' });
        expect(live.rows.map((r) => r.status).sort()).toEqual(['accepted', 'delivered', 'delivered', 'in_progress']);
        expect(live.meta.returned).toBe(4);
        expect(live.band).toBe('live');
    });

    it('each row carries the rail from its own stages', async () => {
        const rows = (await readContracts(ORG_A, A_HOLDER_1, { scope: 'org' })).rows;
        expect(rows.find((r) => r.id === C.C_X)?.rail).toEqual({ status: 'in_progress', stages: { total: 2, delivered: 1, received: 0 } });
        expect(rows.find((r) => r.id === C.C_OO)?.rail.stages).toEqual({ total: 1, delivered: 1, received: 1 });
        expect(rows.find((r) => r.id === C.C_OFFER)?.rail.stages).toEqual({ total: 0, delivered: 0, received: 0 });
    });
});

describe('org trades: the bands, honest', () => {
    it('offers oldest first, each with whom it waits on and what it blocks; the counts exact', async () => {
        const view = await readOrgTrades(ORG_A, A_HOLDER_1);
        expect(view.offers?.rows.map((o) => [o.id, o.waitingOn, o.blocks])).toEqual([
            [C.C_OFFER, 'us', { listingId: W.L_ORG, quantity: 4 }],
            [C.C_OUR_OFFER, 'them', { listingId: null, quantity: 3 }],
        ]);
        // Oldest first claims no recency stamp.
        expect(view.offers?.meta).toEqual({ cap: 50, returned: 2, saturated: false, oldestIncludedAt: null });
        expect(view.inFlight?.rows.map((r) => r.id)).toEqual([C.C_CLIENT, C.C_OO, C.C_IN, C.C_X]);
        expect(view.inFlight?.meta).toEqual(listMetaOf(view.inFlight?.rows ?? [], 50, (r) => r.proposedAt));
        expect(view.listings?.rows.map((l) => l.id)).toEqual([W.L_ORG, 'ab000000-0000-4000-8000-000000000074', 'ab000000-0000-4000-8000-000000000073'].sort((a, b) => {
            const at = (id: string) => String(h.db.tables.marketplace_listings.find((l) => l.id === id)?.created_at);
            return at(b).localeCompare(at(a));
        }));
        expect(view.listings?.meta).toEqual(listMetaOf(view.listings?.rows ?? [], 50, (r) => r.createdAt));
        expect(view.counts).toEqual({ state: 'ok', data: { listings: 3, offers: 2, inFlight: 4 } });
    });

    it('a count that could not be read is unavailable, the bands still read', async () => {
        failCounts('marketplace_listings');
        const view = await readOrgTrades(ORG_A, A_HOLDER_1);
        expect(view.counts).toEqual({ state: 'unavailable' });
        expect(view.listings?.rows).toHaveLength(3);
    });

    it('one band pages from where it left off', async () => {
        const first = await readOrgTrades(ORG_A, A_HOLDER_1, { band: 'offers', limit: 1 });
        expect(first.listings).toBeUndefined();
        expect(first.inFlight).toBeUndefined();
        expect(first.offers?.rows.map((r) => r.id)).toEqual([C.C_OFFER]);
        const next = await readOrgTrades(ORG_A, A_HOLDER_1, { band: 'offers', after: first.offers?.next ?? undefined });
        expect(next.offers?.rows.map((r) => r.id)).toEqual([C.C_OUR_OFFER]);
        expect(next.offers?.next).toBeNull();
    });

    it('refused in words to a member who does not sell for the org, and to the Client role by id', async () => {
        for (const user of [A_MEMBER, W.A_CLIENT]) {
            await expect(readOrgTrades(ORG_A, user)).rejects.toMatchObject({ clientCode: 'NOT_FOR_ORG', httpStatus: 403 });
        }
    });
});

describe('a stage\'s money that could not be read', () => {
    it('is unavailable, never a guessed state, and the rest of the page reads', async () => {
        h.db.readErrors.treasury_ledger_entries = () => boom;
        const page = await readContractPage(ORG_A, A_HOLDER_1, C.C_X);
        expect(page.stages.map((s) => s.money)).toEqual([{ state: 'unavailable' }, { state: 'not_yet' }]);
        expect(page.thread.messages).toHaveLength(2);
    });

    it('our switches unread: a stage with no line is unavailable, never "not written" or "Finances off"', async () => {
        h.db.tables.treasury_ledger_entries = [];
        h.db.readErrors.organizations = (cols) => (cols === 'features' ? boom : null);
        const page = await readContractPage(ORG_A, A_HOLDER_1, C.C_X);
        expect(page.stages[0].money).toEqual({ state: 'unavailable' });
    });
});

describe('a build held by the seller\'s Blueprints, honest', () => {
    const buildWith = (blueprints: boolean): void => {
        (h.db.tables.marketplace_contracts.find((c) => c.id === C.C_X) as Record<string, unknown>).blueprint_id = 77;
        const a = h.db.tables.organizations.find((o) => o.id === ORG_A) as { features: Record<string, unknown> };
        a.features = { ...a.features, logistics: { enabled: true }, blueprints: { enabled: blueprints } };
        invalidateFeatureCache(ORG_A);
    };

    // C_X: A (the org) sells to B_MEMBER across orgs. The seller side (A's holder) is told; the buyer never.
    it('on: nothing holds it; off: BUILDS_OFF in its words, to the seller side', async () => {
        buildWith(true);
        expect((await readContractPage(ORG_A, A_HOLDER_1, C.C_X)).deliveryBlocked).toBeNull();
        buildWith(false);
        expect((await readContractPage(ORG_A, A_HOLDER_1, C.C_X)).deliveryBlocked).toMatchObject({ code: 'BUILDS_OFF' });
    });

    it('the buyer in another org is never told the seller\'s switch, off or unread', async () => {
        buildWith(false);
        expect((await readContractPage(ORG_B, W.B_MEMBER, C.C_X)).deliveryBlocked).toBeNull();
        h.db.readErrors.organizations = (cols, eq) => (cols.includes('features') && eq.id === ORG_A ? boom : null);
        expect((await readContractPage(ORG_B, W.B_MEMBER, C.C_X)).deliveryBlocked).toBeNull();
    });

    it('the seller\'s switches unread: unavailable to the seller side, never "builds are off"', async () => {
        buildWith(true);
        h.db.readErrors.organizations = (cols, eq) => (cols.includes('features') && eq.id === ORG_A ? boom : null);
        expect((await readContractPage(ORG_A, A_HOLDER_1, C.C_X)).deliveryBlocked).toEqual({ code: 'unavailable' });
    });
});

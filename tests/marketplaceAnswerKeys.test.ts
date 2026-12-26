import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// What a marketplace act answers, and what it reads to get there
// =============================================================================
// An offer answers the new contract's id and nothing else: its re-read through the contract select handed the proposing
// org the other side's member id, name, avatar and RSI handle. A listing created as Me or as the org answers its id alone:
// the dialog reads only `id`. Each drops one statement and adds none. The party check every contract act runs, and the
// build's handover, read the contract's scalar columns alone: no member embed, no considerations, the same statements. The
// REAL writers run against the row-store fake (tests/fixtures/marketplaceFakeDb.ts); every statement sent is counted at
// its `then`. The counter is this file's own: the writers need that fake's rpc and insert machinery, which
// tests/helpers/fakePostgrest.ts does not have, and the fake keeps no log of reads; statementWaves.ts holds statements at
// their `then` for waves but counts none. Each figure is pinned in two states, each set up in its own test: cold (every
// module cache empty) and warm (one run first fills them). "was" is the same test against 56f7ccb.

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
const K7 = await import('./fixtures/marketplaceK7World');
const { installK2Machinery } = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');
const { createOrgListing } = await import('../lib/db/marketplace/orgListings');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');

/** Every statement the writers send: its table (or rpc name) and the columns its select named. */
interface Sent { table: string; cols: string }
const sent: Sent[] = [];

type Builder = Record<string, unknown>;
/** One chain is one statement, however often its answer is awaited (`single()` hands back a promise of its own). */
function counted(b: Builder, table: string, cols: { v: string; sent: boolean }): Builder {
    return new Proxy(b, {
        get(target, prop) {
            const v = target[prop as string];
            if (prop === 'then') {
                return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) => {
                    if (!cols.sent) sent.push({ table, cols: cols.v });
                    cols.sent = true;
                    return (v as (f: typeof onF, r?: typeof onR) => Promise<unknown>).call(target, onF, onR);
                };
            }
            if (typeof v !== 'function') return v;
            return (...args: unknown[]) => {
                if (prop === 'select' && typeof args[0] === 'string') cols.v = args[0];
                const r = (v as (...x: unknown[]) => unknown).apply(target, args);
                return r && typeof r === 'object' ? counted(r as Builder, table, cols) : r;
            };
        },
    });
}

type Client = { from: (t: string) => unknown; rpc: (n: string, a?: unknown) => Promise<unknown> };
let original: Pick<Client, 'from' | 'rpc'> | null = null;

/** A fresh world, the same ids: the module caches are left as they are. */
function seedWorld(): void {
    h.db.reset();
    K7.seedK7World(h.db);
    installK2Machinery(h.db);
}

beforeEach(() => {
    seedWorld();
    // Every test starts with every module cache cold (features, enforcement, the system roles and the rest), so a count holds
    // alone and in any order.
    cache.clear();
    for (const o of [W.ORG_A, W.ORG_B]) { invalidateFeatureCache(o); invalidateOrgEnforcementCache(o); }
    // reset() keeps the client, so the counter wraps the fake's own `from` and `rpc` once per test, never a wrapper.
    const client = h.db.client as Client;
    original ??= { from: client.from, rpc: client.rpc };
    const { from, rpc } = original;
    client.from = (t: string) => counted(from(t) as Builder, t, { v: '', sent: false });
    client.rpc = (n: string, a?: unknown) => { sent.push({ table: `rpc:${n}`, cols: '' }); return rpc(n, a); };
    sent.length = 0;
});

/** The act's warm cost: one run fills every module cache, the world is seeded afresh, and only the second run is counted. */
async function warm<T>(act: () => Promise<T>): Promise<T> {
    await act();
    seedWorld();
    sent.length = 0;
    return act();
}

const MEMBER_EMBED = /users!|seller:|buyer:|avatar_url|rsi_handle|considerations/;

describe('an offer answers its id alone', () => {
    it("another org's member listing: org B's proposer hears the id, never org A's member", async () => {
        const seller = h.db.tables.users.find((u) => u.id === W.A_MEMBER)!;
        seller.avatar_url = 'https://cdn.discordapp.com/avatars/1/abc.png';
        seller.rsi_handle = 'RavenRSI';
        const made = await mkt.proposeMarketplaceContract({ listingId: K7.L_ALLIED }, W.B_MEMBER, W.ORG_B);
        expect(Object.keys(made)).toEqual(['id']);
        expect(made.id).toBe(h.db.tables.marketplace_contracts.at(-1)!.id);
        const words = JSON.stringify(made);
        for (const leak of [String(W.A_MEMBER), W.ORG_A, 'RavenRSI', 'avatars', seller.name as string]) expect(words).not.toContain(leak);
        // No statement after the write reads the contract back with a member embed.
        expect(sent.filter((s) => s.table === 'marketplace_contracts' && MEMBER_EMBED.test(s.cols))).toEqual([]);
    });

    const offer = () => mkt.proposeMarketplaceContract({ listingId: K7.L_ALLIED }, W.B_MEMBER, W.ORG_B);

    it('the offer sends one statement fewer, cold: 27, was 28 (the re-read is gone)', async () => {
        await offer();
        expect(sent.length).toBe(27);
    });

    it('the offer sends one statement fewer, warm: 21, was 22 (the re-read is gone)', async () => {
        const made = await warm(offer);
        expect(made).toEqual({ id: h.db.tables.marketplace_contracts.at(-1)!.id });
        expect(sent.length).toBe(21);
    });
});

describe('a new listing answers its id alone', () => {
    const input = { kind: 'item' as const, listingType: 'sell' as const, categoryId: null, title: 'Spare hull plates', quantity: 2, visibility: 'internal' as const };

    const asMe = () => mkt.createMarketplaceListing(input, W.A_MEMBER, W.ORG_A);
    const asOrg = () => createOrgListing({ kind: 'item', listingType: 'sell', title: 'Ore', quantity: 1, priceUec: 10 },
        { organizationId: W.ORG_A, userId: W.A_HOLDER_1, permissions: [W.SELL] });

    it.each([
        ['cold', 2, 3, asMe],
        ['warm', 1, 2, () => warm(asMe)],
    ] as const)('as Me: the id of the row it wrote, in one statement fewer, %s: %i, was %i', async (_state, n, _was, run) => {
        const made = await run();
        expect(made).toEqual({ id: expect.any(String) });
        expect(h.db.tables.marketplace_listings.find((l) => l.id === made.id)).toMatchObject({ title: 'Spare hull plates', seller_id: W.A_MEMBER });
        expect(sent.filter((s) => s.table === 'marketplace_listings' && s.cols !== 'id')).toEqual([]);
        expect(sent.length).toBe(n);
    });

    it.each([
        ['cold', 6, 7, asOrg],
        ['warm', 4, 5, () => warm(asOrg)],
    ] as const)('as the org: the id of the row it wrote, in one statement fewer, %s: %i, was %i', async (_state, n, _was, run) => {
        const made = await run();
        expect(made).toEqual({ id: expect.any(String) });
        expect(h.db.tables.marketplace_listings.find((l) => l.id === made.id)).toMatchObject({ title: 'Ore', by_org: true });
        expect(sent.filter((s) => s.table === 'marketplace_listings' && s.cols !== 'id')).toEqual([]);
        expect(sent.length).toBe(n);
    });
});

describe("a contract act's party check reads the scalar columns alone", () => {
    it('cancel: the same statements, 9, was 9, none of them embedding a member or the considerations', async () => {
        const made = await mkt.proposeMarketplaceContract({ listingId: K7.L_ALLIED }, W.B_MEMBER, W.ORG_B);
        sent.length = 0;
        await mkt.cancelMarketplaceContract(made.id, W.B_MEMBER, W.ORG_B, 'Changed my mind');
        expect(h.db.tables.marketplace_contracts.find((c) => c.id === made.id)?.status).toBe('cancelled');
        const reads = sent.filter((s) => s.table === 'marketplace_contracts' && s.cols.includes('seller_id'));
        expect(reads.length).toBeGreaterThan(0);
        for (const r of reads) expect(r.cols).not.toMatch(MEMBER_EMBED);
        expect(sent.length).toBe(9);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// 16.0.6 perf: federation_pull lists the feeds across orgs first, and a pull's record carries its cursor
// =============================================================================
// Every eligible org cost two reads every 15 minutes (its blocked sources, then its feeds), feeds or not. Now ONE listing
// per chunk of 100 orgs (listPullableFeeds: id, org and last_pull_at of every feed holding a credential, keyset by id to an
// EMPTY page) names the orgs with a feed, and only those read their blocked sources (still strict) and pull. A listing that
// fails (any page) pulls nothing for its chunk and marks the run broken, as a failed per-org feed read did. The listing and
// the claim apply ONE predicate (PULLABLE_FEED). The claim returns the feed as the sync reads it, and the cursor the sync
// answers rides in the claim-guarded record: one write, never one over a newer run's.

const h = vi.hoisted(() => ({ store: null as unknown as RowStore }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const {
    runFederationPull, listPullableFeeds, pullOrder, _resetFederationPullCursor, PULLABLE_FEED, PULL_FEED_LIST_PAGE, PULL_FEEDS_PER_ORG,
} = await import('../lib/db/sweeps/federation');

const ORG_ID = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const A = ORG_ID(1);
const B = ORG_ID(2);
const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const feedId = (org: string, n: number) => `${org.slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const org = (id: string): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
});
const feed = (id: string, organization: string, over: Row = {}): Row => ({
    id, organization_id: organization, api_key: 'enc:partner-key', partner_organization_id: null, pull_claimed_at: null, last_pull_at: null,
    last_pull_outcome: null, last_synced_at: null, label: 'Partner', url: 'https://partner.myrsi.org', ...over,
});

function seed(orgs: string[], feeds: Row[] = []) {
    h.store = makeRowStore({
        organizations: orgs.map(org),
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_source_tiers: [],
        trusted_intel_feeds: feeds,
        sweep_actions: [],
    });
}
const okPull = () => {
    const calls: Array<[string, string]> = [];
    return { calls, pull: async (o: string, f: string) => { calls.push([o, f]); return { outcome: 'ok' as const }; } };
};
/** Requests per table of the run (the org gate's own reads aside). */
const perTable = () => {
    const out: Record<string, number> = {};
    for (const c of h.store.calls) {
        if (c.table === 'organizations' || c.table === 'pricing_tiers') continue;
        const k = `${c.verb} ${c.table}`;
        out[k] = (out[k] ?? 0) + 1;
    }
    return out;
};

let clock = NOW;
beforeEach(() => {
    _resetFederationPullCursor();
    clock = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    return () => { vi.restoreAllMocks(); };
});

describe('an idle tick: one listing per chunk of orgs, no per-org read', () => {
    it('150 eligible orgs with no feed: 2 listings (two chunks of at most 100), nothing else (before: 300, a block read and a feed read each)', async () => {
        const orgs = Array.from({ length: 150 }, (_, i) => ORG_ID(i + 1));
        seed(orgs);
        const p = okPull();
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(out).toMatchObject({ orgs: 150, claimed: 0, broken: false });
        expect(perTable()).toEqual({ 'select trusted_intel_feeds': 2 });
        const asked = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds')
            .map((c) => c.preds.find((q) => q.col === 'organization_id' && q.op === 'in')!.val as string[]);
        expect(asked.map((a) => a.length)).toEqual([100, 50]);
        expect(asked.flat().sort()).toEqual([...orgs].sort());
    });

    it('an org whose only feed is retired (blank key) is not in the block read and is never claimed', async () => {
        seed([A, B], [feed(feedId(A, 1), A, { api_key: '' }), feed(feedId(B, 1), B)]);
        const p = okPull();
        await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls).toEqual([[B, feedId(B, 1)]]);
        // 16.0.6 perf: one block read per chunk of pulling orgs, naming only the orgs with a feed to pull.
        const blockReads = h.store.calls.filter((c) => c.table === 'intel_source_tiers');
        expect(blockReads.map((c) => c.preds.find((q) => q.col === 'organization_id')?.val)).toEqual([[B]]);
    });

    it('a busy org: its block read, its claims and its records, and no feed read of its own (before: one more, the per-org feed read)', async () => {
        seed([A, B], [feed(feedId(A, 1), A), feed(feedId(A, 2), A)]);
        await runFederationPull(NOW, { pull: okPull().pull });
        expect(perTable()).toEqual({
            'select trusted_intel_feeds': 1, // the listing: one page holding as many feeds as its exact count (before, then the EMPTY page)
            'select intel_source_tiers': 1, // the chunk's blocked sources: A's alone (B has no feed: not asked)
            'update trusted_intel_feeds': 4, // two claims, two records
        });
    });
});

describe('the listing is keyset to an EMPTY page, matched back to its orgs', () => {
    it(`more than one page (${PULL_FEED_LIST_PAGE}) of feeds: every org's feeds are pulled`, async () => {
        const many = [A, B, ORG_ID(3)].flatMap((o) => Array.from({ length: PULL_FEEDS_PER_ORG }, (_, i) => feed(feedId(o, i + 1), o)));
        seed([A, B, ORG_ID(3)], many);
        const listing = await listPullableFeeds([A, B, ORG_ID(3)]);
        expect([...listing.values()].map((l) => l.length)).toEqual([PULL_FEEDS_PER_ORG, PULL_FEEDS_PER_ORG, PULL_FEEDS_PER_ORG]);
        const pages = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds' && c.verb === 'select');
        expect(pages).toHaveLength(Math.ceil(many.length / PULL_FEED_LIST_PAGE) + 1);
        for (const c of pages) expect(c.limit).toBe(PULL_FEED_LIST_PAGE);
    });

    it('a row of an org outside the chunk is never taken as one of ours', async () => {
        seed([A, B], [feed(feedId(B, 1), B)]);
        expect(await listPullableFeeds([A])).toEqual(new Map());
    });

    it('an org\'s feeds in pull order: never pulled first, then the oldest pull, then by id', () => {
        const f = (id: string, last: string | null) => ({ id, organization_id: A, last_pull_at: last });
        const sorted = [f('c', at(NOW - 1000)), f('b', null), f('a', at(NOW - 5000)), f('d', null), f('e', at(NOW - 1000))].sort(pullOrder);
        expect(sorted.map((x) => x.id)).toEqual(['b', 'd', 'a', 'c', 'e']);
    });
});

describe('a listing that fails pulls nothing for its chunk and marks the run broken (never "no feeds")', () => {
    it('the first page fails: nothing claimed or pulled for that chunk; the other chunk is pulled', async () => {
        const orgs = Array.from({ length: 101 }, (_, i) => ORG_ID(i + 1));
        const last = orgs[100];
        seed(orgs, [feed(feedId(A, 1), A), feed(feedId(last, 1), last)]);
        let listings = 0;
        h.store.fail = (c) => (c.table === 'trusted_intel_feeds' && c.verb === 'select' && ++listings === 1 ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const p = okPull();
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(out.broken).toBe(true);
        expect(p.calls).toEqual([[last, feedId(last, 1)]]);
        expect(h.store.tables.trusted_intel_feeds.find((r) => r.id === feedId(A, 1))!.pull_claimed_at).toBeNull();
        expect(h.store.calls.filter((c) => c.table === 'intel_source_tiers').map((c) => c.preds.find((q) => q.col === 'organization_id')?.val)).toEqual([[last]]);
    });

    it('a later page fails: what the first page named is not pulled either', async () => {
        const many = Array.from({ length: PULL_FEEDS_PER_ORG }, (_, i) => feed(feedId(A, i + 1), A))
            .concat(Array.from({ length: PULL_FEEDS_PER_ORG }, (_, i) => feed(feedId(B, i + 1), B))
                .concat(Array.from({ length: PULL_FEEDS_PER_ORG }, (_, i) => feed(feedId(ORG_ID(3), i + 1), ORG_ID(3)))));
        seed([A, B, ORG_ID(3)], many);
        let listings = 0;
        h.store.fail = (c) => (c.table === 'trusted_intel_feeds' && c.verb === 'select' && ++listings === 2 ? { code: '08006', message: 'connection failure' } : null);
        const p = okPull();
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(out.broken).toBe(true);
        expect(p.calls).toEqual([]);
        expect(h.store.writes()).toEqual([]);
    });
});

describe('the listing and the claim apply ONE predicate', () => {
    it('both carry PULLABLE_FEED; a feed is listed exactly when it can be claimed', async () => {
        const keys: Array<string | null> = ['enc:partner-key', '', 'plain-legacy-key'];
        seed([A], keys.map((k, i) => feed(feedId(A, i + 1), A, { api_key: k })));
        const listed = new Set(((await listPullableFeeds([A])).get(A) ?? []).map((f) => f.id));
        const p = okPull();
        await runFederationPull(NOW, { pull: p.pull });
        expect(new Set(p.calls.map(([, f]) => f))).toEqual(listed);
        expect(listed.size).toBe(2);
        const listing = h.store.calls.find((c) => c.table === 'trusted_intel_feeds' && c.verb === 'select')!;
        const claim = h.store.calls.find((c) => c.table === 'trusted_intel_feeds' && c.verb === 'update')!;
        const rule = { op: 'neq', col: PULLABLE_FEED.column, val: PULLABLE_FEED.blank };
        expect(listing.preds).toContainEqual(rule);
        expect(claim.preds).toContainEqual(rule);
    });
});

describe('The claim hands the feed to the sync; the cursor rides in the claim-guarded record', () => {
    it('the pull is handed the row its claim returned (the sync\'s columns, its key among them)', async () => {
        seed([A], [feed(feedId(A, 1), A)]);
        const handed: unknown[] = [];
        await runFederationPull(NOW, { pull: async (_o, _f, opts) => { handed.push(opts.feed); return { outcome: 'ok' as const }; } });
        expect(handed).toEqual([expect.objectContaining({ id: feedId(A, 1), organization_id: A, api_key: 'enc:partner-key', url: 'https://partner.myrsi.org', last_synced_at: null })]);
    });

    it('a cursor answered is written in the ONE record write, scoped by the claim\'s stamp; none answered, the cursor stays', async () => {
        const cursor = at(NOW - 5_000);
        seed([A], [feed(feedId(A, 1), A), feed(feedId(A, 2), A, { last_synced_at: at(NOW - 86_400_000) })]);
        await runFederationPull(NOW, { pull: async (_o, f) => (f === feedId(A, 1) ? { outcome: 'ok' as const, cursor } : { outcome: 'failed' as const }) });
        const rows = h.store.tables.trusted_intel_feeds;
        expect(rows.find((r) => r.id === feedId(A, 1))).toMatchObject({ last_synced_at: cursor, last_pull_outcome: 'ok' });
        expect(rows.find((r) => r.id === feedId(A, 2))).toMatchObject({ last_synced_at: at(NOW - 86_400_000), last_pull_outcome: 'failed' });
        const records = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds' && c.verb === 'update' && c.rows?.[0]?.last_pull_outcome !== undefined);
        expect(records).toHaveLength(2);
        for (const r of records) expect(r.preds).toContainEqual({ op: 'eq', col: 'pull_claimed_at', val: at(NOW) });
        // No write sets the cursor outside the record.
        expect(h.store.writes().filter((c) => c.rows?.[0]?.last_synced_at !== undefined && c.rows?.[0]?.last_pull_outcome === undefined)).toEqual([]);
    });

    it('a run whose claim lapsed and was taken writes no cursor over the newer run (its import is offered again, a duplicate then)', async () => {
        seed([A], [feed(feedId(A, 1), A)]);
        const mine = at(NOW - 1_000);
        const theirs = at(NOW + 15 * 60_000 - 1_000);
        await runFederationPull(NOW, {
            pull: async () => {
                clock = NOW + 15 * 60_000;
                await runFederationPull(clock, { pull: async () => ({ outcome: 'ok' as const, cursor: theirs }) });
                return { outcome: 'ok' as const, cursor: mine };
            },
        });
        expect(h.store.tables.trusted_intel_feeds[0]).toMatchObject({ last_synced_at: theirs, pull_claimed_at: at(NOW + 15 * 60_000) });
    });
});

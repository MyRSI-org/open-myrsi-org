// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// One org's slow feeds never take the whole federation_pull run
// =============================================================================
// The run walked the orgs in id order, one at a time, each pulling up to 200 feeds with no time of its own, and stopped
// claiming 60 s before its lease ran out. About 26 outside feeds answering a byte every 14 s held the whole run, every tick,
// so no org whose id sorted after starved. Now PULL_ORG_CONCURRENCY orgs are pulled at once, each with its share of the time
// left (orgShareMs), the run starts where the last one in this process stopped, and an org's longest unpulled feeds go first.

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
const { runFederationPull, orgShareMs, _resetFederationPullCursor, PULL_ORG_CONCURRENCY, PULL_ORG_MIN_SECONDS, PULL_FETCH_BUDGET } = await import('../lib/db/sweeps/federation');
const { FEED_FETCH_BUDGET } = await import('../lib/db/intel');

const ORG_ID = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const A = ORG_ID(1);
const B = ORG_ID(2);
const C = ORG_ID(3);
const D = ORG_ID(4);
const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const feedId = (org: string, n: number) => `${org.slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const org = (id: string): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
});
const feed = (id: string, organization: string, over: Row = {}): Row => ({
    id, organization_id: organization, api_key: 'enc:partner-key', partner_organization_id: null, pull_claimed_at: null, last_pull_at: null, last_pull_outcome: null, ...over,
});
const feedsOf = (organization: string, n: number) => Array.from({ length: n }, (_, i) => feed(feedId(organization, i + 1), organization));

function seed(orgs: string[], feeds: Row[]) {
    h.store = makeRowStore({
        organizations: orgs.map(org),
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_source_tiers: [],
        trusted_intel_feeds: feeds,
        sweep_actions: [],
    });
}

let clock = NOW;
beforeEach(() => {
    _resetFederationPullCursor();
    clock = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    return () => { vi.restoreAllMocks(); };
});

/** A pull that takes `ms` of the clock for the feeds `slow` names, and none for the rest. */
function timedPull(slow: (org: string) => boolean, ms: number) {
    const calls: Array<[string, string]> = [];
    const pull = async (o: string, f: string) => {
        calls.push([o, f]);
        await Promise.resolve();
        if (slow(o)) clock += ms;
        return { outcome: 'failed' as const };
    };
    return { calls, pull };
}

describe('one org\'s slow feeds take its share of the run, never the run', () => {
    it('an org whose id sorts after one with 30 feeds that each take 30 s is still pulled the same tick', async () => {
        seed([A, B], [...feedsOf(A, 30), feed(feedId(B, 1), B)]);
        const p = timedPull((o) => o === A, 30_000);
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls).toContainEqual([B, feedId(B, 1)]);
        expect(out.deferred).toBeGreaterThan(0); // A's slow feeds past its share wait for the next tick
    });

    it(`with more slow orgs than lanes (${PULL_ORG_CONCURRENCY}), every org is still reached`, async () => {
        seed([A, B, C, D], [...feedsOf(A, 40), ...feedsOf(B, 40), ...feedsOf(C, 40), feed(feedId(D, 1), D)]);
        const p = timedPull((o) => o !== D, 30_000);
        await runFederationPull(NOW, { pull: p.pull });
        for (const o of [A, B, C, D]) expect(p.calls.some(([c]) => c === o)).toBe(true);
    });

    it(`an org's share is the time left times the lanes over the orgs left, never under ${PULL_ORG_MIN_SECONDS} s`, () => {
        expect(orgShareMs(780_000, 1)).toBe(780_000 * PULL_ORG_CONCURRENCY);
        expect(orgShareMs(780_000, 10)).toBe(Math.floor(780_000 * PULL_ORG_CONCURRENCY / 10));
        expect(orgShareMs(780_000, 10_000)).toBe(PULL_ORG_MIN_SECONDS * 1000);
        expect(orgShareMs(-5, 3)).toBe(PULL_ORG_MIN_SECONDS * 1000);
    });
});

describe('the next run starts where this one stopped', () => {
    it('an org the run had no time to reach goes first in the next tick', async () => {
        seed([A, B, C, D], [feed(feedId(A, 1), A), feed(feedId(B, 1), B), feed(feedId(C, 1), C), feed(feedId(D, 1), D)]);
        // A one-second window; each pull takes two: the three lanes' first orgs claim, the fourth finds the run's time spent.
        const p1 = timedPull(() => true, 2_000);
        const first = await runFederationPull(NOW, { pull: p1.pull, holdSeconds: 61 });
        expect(p1.calls.map(([o]) => o).sort()).toEqual([A, B, C]);
        expect(first.deferred).toBe(1);
        // Fifteen minutes on, every claim has lapsed: the run starts at D, so D is pulled whatever the window.
        clock = NOW + 15 * 60_000;
        const p2 = timedPull(() => true, 2_000);
        await runFederationPull(clock, { pull: p2.pull, holdSeconds: 61 });
        expect(p2.calls[0]).toEqual([D, feedId(D, 1)]);
    });
});

describe('within an org, the longest unpulled feed goes first', () => {
    it('a feed never pulled, then the oldest pull, then the newest', async () => {
        const [f1, f2, f3] = [feedId(A, 1), feedId(A, 2), feedId(A, 3)];
        seed([A], [feed(f1, A, { last_pull_at: at(NOW - 15 * 60_000) }), feed(f2, A, { last_pull_at: at(NOW - 30 * 60_000) }), feed(f3, A)]);
        const p = timedPull(() => false, 0);
        await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls.map(([, f]) => f)).toEqual([f3, f2, f1]);
    });
});

describe('an outside feed is fetched on a shorter budget in the scheduled pull', () => {
    it('than an officer\'s Sync', () => {
        expect(PULL_FETCH_BUDGET.totalMs).toBeLessThan(FEED_FETCH_BUDGET.totalMs);
        expect(PULL_FETCH_BUDGET.idleMs).toBeLessThanOrEqual(FEED_FETCH_BUDGET.idleMs);
    });
});

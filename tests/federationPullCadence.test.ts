// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// 16.0.6 perf: federation_pull every 30 minutes, not 15
// =============================================================================
// Each pull is what it was (the claim, the agreement, kill-switch, module, revocation and Avoid reads on the partner's side,
// the record); there are half as many. Partner intel comes in up to 30 minutes after it is written. Proved over one hour of
// ticks at the registered schedule: an idle hour's requests and a busy hour's pulls halve, and every feed is still pulled at
// every tick (its ten-minute claim has lapsed by the next).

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
const { runFederationPull, _resetFederationPullCursor } = await import('../lib/db/sweeps/federation');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { _resetSharedReads } = await import('../lib/sharedRead');
const { invalidatePricingTiers } = await import('../lib/cache');

const ORG_ID = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const HOUR0 = Date.parse('2026-12-15T12:00:00.000Z');
const feedId = (org: string, n: number) => `${org.slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = (id: string): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
});
const feed = (id: string, organization: string): Row => ({
    id, organization_id: organization, api_key: 'enc:partner-key', partner_organization_id: null, pull_claimed_at: null, last_pull_at: null,
    last_pull_outcome: null, last_synced_at: null, label: 'Partner', url: 'https://partner.myrsi.org',
});

/** The minutes of an hour a `*\/N * * * *` expression fires at. */
function tickMinutes(schedule: string): number[] {
    const m = /^\*\/(\d+) \* \* \* \*$/.exec(schedule);
    if (!m) throw new Error(`not a */N schedule: ${schedule}`);
    const every = Number(m[1]);
    return Array.from({ length: 60 / every }, (_, i) => i * every);
}

let clock = HOUR0;
beforeEach(() => {
    _resetFederationPullCursor();
    clock = HOUR0;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    return () => { vi.restoreAllMocks(); };
});

async function hourOf(schedule: string, orgs: string[], feeds: Row[]) {
    // Each hour measured is a process of its own: nothing the org gate shares or holds (its facts, the price ladder) carries over.
    _resetSharedReads();
    invalidatePricingTiers();
    h.store = makeRowStore({
        organizations: orgs.map(org),
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_source_tiers: [],
        trusted_intel_feeds: feeds,
        sweep_actions: [],
    });
    const pulls: string[] = [];
    for (const minute of tickMinutes(schedule)) {
        clock = HOUR0 + minute * 60_000;
        await runFederationPull(clock, { pull: async (_o, f) => { pulls.push(f); return { outcome: 'ok' as const }; } });
    }
    return { requests: h.store.calls.length, pulls };
}

describe('one hour of federation_pull', () => {
    it('is scheduled at :00 and :30', () => {
        expect(tickMinutes(CRON_JOBS.federation_pull.schedule)).toEqual([0, 30]);
    });

    it('idle (Intelligence on, no feed): half the requests of the 15-minute cadence', async () => {
        const orgs = Array.from({ length: 5 }, (_, i) => ORG_ID(i + 1));
        const before = await hourOf('*/15 * * * *', orgs, []);
        const after = await hourOf(CRON_JOBS.federation_pull.schedule, orgs, []);
        expect(before.requests).toBeGreaterThan(0);
        expect(after.requests * 2).toBe(before.requests);
    });

    it('with feeds: each feed pulled at every tick, twice an hour where it was four times; requests halve with it', async () => {
        const orgs = [ORG_ID(1), ORG_ID(2)];
        const feeds = [feed(feedId(orgs[0], 1), orgs[0]), feed(feedId(orgs[0], 2), orgs[0]), feed(feedId(orgs[1], 1), orgs[1])];
        const before = await hourOf('*/15 * * * *', orgs, feeds.map((f) => ({ ...f })));
        const after = await hourOf(CRON_JOBS.federation_pull.schedule, orgs, feeds.map((f) => ({ ...f })));
        expect(before.pulls).toHaveLength(12);
        expect(after.pulls).toHaveLength(6);
        for (const f of feeds) expect(after.pulls.filter((p) => p === f.id)).toHaveLength(2);
        expect(after.requests * 2).toBe(before.requests);
    });
});

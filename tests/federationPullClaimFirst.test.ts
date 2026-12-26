// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The scheduled pull is claim-first and gated
// =============================================================================
// withCronLease FAILS OPEN, so two replicas can run federation_pull at once. Each feed is claimed by one conditional
// UPDATE on pull_claimed_at, scoped by organization_id AND id, and only the run that won it pulls (the extracted
// syncTrustedFeed, injected here) and records last_pull_at and its outcome. A claim younger than ten minutes holds; an
// older one is free again. Only orgs with Intelligence on, not suspended or locked, are pulled; a feed blocked by its tier
// (its own, or its partner's) never is; an unreadable org listing or block list pulls nothing.

const h = vi.hoisted(() => ({ store: null as unknown as RowStore, syncCalls: [] as unknown[][] }));

// The real sync, when no pull is injected, is seen by its arguments only.
vi.mock('../lib/db/intel', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/intel')>()),
    syncTrustedFeed: async (...args: unknown[]) => { h.syncCalls.push(args); return { reports: 0, warrants: 0, bulletins: 0, feedResults: [], outcome: 'ok' }; },
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const { runFederationPull, PULL_CLAIM_MINUTES, PULL_DEADLINE_MARGIN_SECONDS, PULL_FETCH_BUDGET } = await import('../lib/db/sweeps/federation');

const ORG = '11111111-1111-4111-8111-111111111111';
const OFF = '22222222-2222-4222-8222-222222222222';
const SUSPENDED = '33333333-3333-4333-8333-333333333333';
const PARTNER = '44444444-4444-4444-8444-444444444444';
const F1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const F2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const F_BLOCKED = 'aaaaaaaa-0000-4000-8000-000000000003';
const F_PARTNER_BLOCKED = 'aaaaaaaa-0000-4000-8000-000000000004';
const F_OFF = 'aaaaaaaa-0000-4000-8000-000000000005';
const F_SUSP = 'aaaaaaaa-0000-4000-8000-000000000006';
const NOW = Date.parse('2026-10-23T12:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();

const org = (id: string, over: Row = {}): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free', ...over,
});
const feed = (id: string, organization: string, over: Row = {}): Row => ({
    id, organization_id: organization, api_key: 'enc:partner-key', partner_organization_id: null, pull_claimed_at: null, last_pull_at: null, last_pull_outcome: null, ...over,
});

function seed(over: Partial<Record<string, Row[]>> = {}) {
    h.store = makeRowStore({
        organizations: [org(ORG), org(OFF, { features: { intel: { enabled: false } } }), org(SUSPENDED, { suspended_at: at(NOW - 1000) })],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_source_tiers: [],
        trusted_intel_feeds: [feed(F1, ORG), feed(F2, ORG), feed(F_OFF, OFF), feed(F_SUSP, SUSPENDED)],
        sweep_actions: [],
        ...over,
    });
}

/** A fake pull: records each call (org, feed) and answers the outcome the test set for that feed. */
function pulls(outcomes: Record<string, 'ok' | 'failed' | 'refused' | 'held'> = {}) {
    const calls: Array<[string, string]> = [];
    const pull = async (o: string, f: string) => {
        calls.push([o, f]);
        await Promise.resolve();
        return { outcome: outcomes[f] ?? 'ok' };
    };
    return { calls, pull };
}
const feedRow = (id: string) => h.store.tables.trusted_intel_feeds.find((f) => f.id === id)!;

// The claim is stamped with the wall clock at the claim (not the tick's start), so the clock is pinned to the tick.
let clock = NOW;
beforeEach(() => {
    seed();
    clock = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    return () => { vi.restoreAllMocks(); };
});

describe('two replicas, one tick: each feed is pulled once', () => {
    it('both runs race every feed; each is pulled by exactly one, and only the winner records it', async () => {
        const p = pulls();
        const [a, b] = await Promise.all([runFederationPull(NOW, { pull: p.pull }), runFederationPull(NOW, { pull: p.pull })]);
        expect(p.calls.map(([, f]) => f).sort()).toEqual([F1, F2]);
        expect(a.claimed + b.claimed).toBe(2);
        expect(feedRow(F1)).toMatchObject({ pull_claimed_at: at(NOW), last_pull_at: at(NOW), last_pull_outcome: 'ok' });
        const records = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds' && c.verb === 'update' && c.rows?.[0]?.last_pull_outcome !== undefined);
        expect(records).toHaveLength(2);
    });

    it('every claim and record is scoped by organization_id AND id, and the claim tests the stamp', async () => {
        await runFederationPull(NOW, { pull: pulls().pull });
        const writes = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds' && c.verb === 'update');
        expect(writes.length).toBe(4);
        for (const w of writes) {
            expect(w.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }, { op: 'eq', col: 'id', val: expect.any(String) }]));
        }
        const claims = writes.filter((w) => w.rows?.[0]?.pull_claimed_at !== undefined);
        expect(claims).toHaveLength(2);
        for (const c of claims) expect(c.ors[0]).toMatch(/^pull_claimed_at\.is\.null,pull_claimed_at\.lt\./);
    });

    it(`a claim younger than ${PULL_CLAIM_MINUTES} minutes holds; an older one is taken again`, async () => {
        feedRow(F1).pull_claimed_at = at(NOW - 5 * 60_000);
        feedRow(F2).pull_claimed_at = at(NOW - 11 * 60_000);
        const p = pulls();
        await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls).toEqual([[ORG, F2]]);
        expect(feedRow(F1).pull_claimed_at).toBe(at(NOW - 5 * 60_000));
        expect(feedRow(F1).last_pull_at).toBeNull();
    });

    it('the outcome is recorded as the pull ended (ok, failed, refused); a throwing pull is `failed`', async () => {
        h.store.tables.trusted_intel_feeds.push(feed('aaaaaaaa-0000-4000-8000-000000000007', ORG));
        const p = pulls({ [F1]: 'refused', [F2]: 'failed' });
        const pull = async (o: string, f: string) => {
            if (f === 'aaaaaaaa-0000-4000-8000-000000000007') throw new Error('boom');
            return p.pull(o, f);
        };
        const out = await runFederationPull(NOW, { pull });
        expect(feedRow(F1).last_pull_outcome).toBe('refused');
        expect(feedRow(F2).last_pull_outcome).toBe('failed');
        expect(feedRow('aaaaaaaa-0000-4000-8000-000000000007').last_pull_outcome).toBe('failed');
        expect(out).toMatchObject({ refused: 1, failed: 2, ok: 0 });
        // One count line for the pulls that failed, never an id; the refused pull is on its feed and nowhere in the log.
        expect(h.store.tables.sweep_actions).toEqual([expect.objectContaining({
            organization_id: ORG, job: 'federation_pull', subject: 'trusted_intel_feeds', record_id: null, outcome: 'failed', count: 2,
        })]);
    });

    it('a refused pull (the partner saying no) is recorded on its feed and never logged', async () => {
        const p = pulls({ [F1]: 'refused', [F2]: 'refused' });
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(out).toMatchObject({ refused: 2, failed: 0, ok: 0 });
        expect(feedRow(F1).last_pull_outcome).toBe('refused');
        expect(feedRow(F2).last_pull_outcome).toBe('refused');
        expect(h.store.tables.sweep_actions).toEqual([]);
    });

    // A pull a caveat rule held back (a code with no marker of ours) is the org's to act on, not a fault.
    it('a pull held back by a caveat rule is counted apart, recorded on its feed as failed (035 holds three words) and never logged', async () => {
        const p = pulls({ [F1]: 'held', [F2]: 'failed' });
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(out).toMatchObject({ held: 1, failed: 1, refused: 0, ok: 0 });
        expect(feedRow(F1).last_pull_outcome).toBe('failed');
        expect(h.store.tables.sweep_actions).toEqual([expect.objectContaining({ outcome: 'failed', count: 1 })]);
    });
});

describe('a feed claimed late in a run', () => {
    it('is stamped as it is claimed, so the next tick does not take it while this run is still pulling it', async () => {
        const inFlight = new Set<string>();
        const overlaps: string[] = [];
        const nextTick = async (_o: string, f: string) => {
            if (inFlight.has(f)) overlaps.push(f);
            return { outcome: 'ok' as const };
        };
        const thisTick = async (_o: string, f: string) => {
            inFlight.add(f);
            if (f === F1) clock = NOW + 12 * 60_000;             // the first pull took 12 minutes
            if (f === F2) {
                clock = NOW + 15 * 60_000;
                await runFederationPull(NOW + 15 * 60_000, { pull: nextTick });
            }
            inFlight.delete(f);
            return { outcome: 'ok' as const };
        };
        await runFederationPull(NOW, { pull: thisTick });
        expect(overlaps).toEqual([]);
        expect(feedRow(F2).pull_claimed_at).toBe(at(NOW + 12 * 60_000));
    });
});

describe('a pull longer than ten minutes', () => {
    const lapseMs = PULL_CLAIM_MINUTES * 60_000;

    it(`each pull is handed a deadline ${PULL_DEADLINE_MARGIN_SECONDS} s before its own claim lapses`, async () => {
        const deadlines: Array<[string, number]> = [];
        const pull = async (_o: string, f: string, opts: { deadlineMs: number }) => {
            deadlines.push([f, opts.deadlineMs]);
            if (f === F1) clock = NOW + 3 * 60_000;
            return { outcome: 'ok' as const };
        };
        await runFederationPull(NOW, { pull });
        expect(deadlines).toEqual([
            [F1, NOW + lapseMs - PULL_DEADLINE_MARGIN_SECONDS * 1000],
            [F2, NOW + 3 * 60_000 + lapseMs - PULL_DEADLINE_MARGIN_SECONDS * 1000],
        ]);
        for (const [f, d] of deadlines) expect(d).toBeLessThan(Date.parse(String(feedRow(f).pull_claimed_at)) + lapseMs);
    });

    it('with no pull injected, the real sync is handed that deadline', async () => {
        h.syncCalls = [];
        await runFederationPull(NOW);
        // And the scheduled pull's own, shorter, fetch budget for an outside feed. 16.0.6 perf: handed the row its claim
        // returned (the sync reads no feed again) and asked for the cursor, which the claim-guarded record writes.
        const handed = (f: string) => ({
            deadlineMs: NOW + lapseMs - PULL_DEADLINE_MARGIN_SECONDS * 1000, fetch: PULL_FETCH_BUDGET, cursorToCaller: true,
            feed: expect.objectContaining({ id: f, organization_id: ORG, api_key: 'enc:partner-key' }),
            // 16.0.6 perf: and the facts its chunk shares (federationFacts.ts).
            facts: expect.objectContaining({ idleWindow: expect.any(Function), noSealedCopy: expect.any(Function) }),
        });
        expect(h.syncCalls).toEqual([[ORG, F1, handed(F1)], [ORG, F2, handed(F2)]]);
    });

    it('Claimed at T+3 and still running at T+15, is taken by the T+15 tick; the lapsed run records nothing over it', async () => {
        let run2: unknown = null;
        let pastItsDeadline = false;
        const nextTick = async () => ({ outcome: 'ok' as const });
        const thisTick = async (_o: string, f: string, opts: { deadlineMs: number }) => {
            if (f === F1) clock = NOW + 3 * 60_000;
            if (f === F2) {
                clock = NOW + 15 * 60_000;                         // one round trip hung past the margin: still running at T+15
                pastItsDeadline = clock >= opts.deadlineMs;        // a real sync imports nothing more by now
                run2 = await runFederationPull(NOW + 15 * 60_000, { pull: nextTick });
            }
            return { outcome: 'failed' as const };                 // run 1's long pull ends badly, after run 2 recorded
        };
        const run1 = await runFederationPull(NOW, { pull: thisTick });
        expect(pastItsDeadline).toBe(true);
        // Both claims had lapsed by T+15, so run 2 takes both feeds and records both.
        expect(run2).toMatchObject({ claimed: 2, ok: 2, lapsed: 0 });
        // Run 2's record stands: never moved back to run 1's tick, never overwritten with run 1's outcome.
        expect(feedRow(F2)).toMatchObject({ pull_claimed_at: at(NOW + 15 * 60_000), last_pull_at: at(NOW + 15 * 60_000), last_pull_outcome: 'ok' });
        expect(run1).toMatchObject({ claimed: 2, failed: 2, lapsed: 1 });
        const records = h.store.calls.filter((c) => c.table === 'trusted_intel_feeds' && c.verb === 'update' && c.rows?.[0]?.last_pull_outcome === 'failed');
        expect(records.map((c) => c.preds.find((p) => p.col === 'id')?.val)).toEqual([F1, F2]);
        expect(feedRow(F1)).toMatchObject({ last_pull_at: at(NOW + 15 * 60_000), last_pull_outcome: 'ok' });
    });
});

describe('the gates', () => {
    it('an org with Intelligence off, or suspended, is never pulled', async () => {
        const p = pulls();
        await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls.map(([o]) => o)).not.toContain(OFF);
        expect(p.calls.map(([o]) => o)).not.toContain(SUSPENDED);
        expect(feedRow(F_OFF).pull_claimed_at).toBeNull();
        expect(feedRow(F_SUSP).pull_claimed_at).toBeNull();
    });

    it('a feed blocked by its own tier, or by its partner\'s, is never claimed', async () => {
        seed({
            trusted_intel_feeds: [feed(F1, ORG), feed(F_BLOCKED, ORG), feed(F_PARTNER_BLOCKED, ORG, { partner_organization_id: PARTNER })],
            intel_source_tiers: [
                { id: 't1', organization_id: ORG, feed_id: F_BLOCKED, partner_organization_id: null, tier: 'blocked' },
                { id: 't2', organization_id: ORG, feed_id: null, partner_organization_id: PARTNER, tier: 'blocked' },
                // Another org's block names nothing of ours.
                { id: 't3', organization_id: OFF, feed_id: F1, partner_organization_id: null, tier: 'blocked' },
            ],
        });
        const p = pulls();
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls).toEqual([[ORG, F1]]);
        expect(out.blocked).toBe(2);
        expect(feedRow(F_BLOCKED).pull_claimed_at).toBeNull();
        expect(feedRow(F_PARTNER_BLOCKED).pull_claimed_at).toBeNull();
    });

    it('a feed with no credential (an ended alliance’s, kept for its intel’s source) is never claimed, pulled or logged as failed', async () => {
        const F_RETIRED = 'aaaaaaaa-0000-4000-8000-000000000008';
        seed({ trusted_intel_feeds: [feed(F1, ORG), feed(F_RETIRED, ORG, { api_key: '' })] });
        const p = pulls({ [F_RETIRED]: 'refused' });
        const out = await runFederationPull(NOW, { pull: p.pull });
        expect(p.calls).toEqual([[ORG, F1]]);
        expect(out.failed).toBe(0);
        expect(out.refused).toBe(0);
        expect(feedRow(F_RETIRED).pull_claimed_at).toBeNull();
        expect(feedRow(F_RETIRED).last_pull_outcome).toBeNull();
        expect(h.store.tables.sweep_actions.filter((r) => r.outcome === 'failed')).toEqual([]);
    });

    it('an unreadable org listing pulls nothing; an unreadable block list pulls nothing for that org', async () => {
        const p = pulls();
        h.store.fail = (c) => (c.table === 'organizations' ? { code: '08006', message: 'connection failure' } : null);
        expect((await runFederationPull(NOW, { pull: p.pull })).broken).toBe(true);
        h.store.fail = (c) => (c.table === 'intel_source_tiers' ? { code: '08006', message: 'connection failure' } : null);
        expect((await runFederationPull(NOW, { pull: p.pull })).broken).toBe(true);
        expect(p.calls).toEqual([]);
        expect(h.store.writes().filter((c) => c.table === 'trusted_intel_feeds')).toEqual([]);
    });

    it('a run out of time claims nothing more: the rest wait for the next tick, counted', async () => {
        const p = pulls();
        const out = await runFederationPull(NOW, { pull: p.pull, holdSeconds: 0 });
        expect(p.calls).toEqual([]);
        expect(out.deferred).toBe(2);
        expect(feedRow(F1).pull_claimed_at).toBeNull();
    });
});

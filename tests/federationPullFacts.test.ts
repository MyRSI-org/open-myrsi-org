// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// 16.0.6 perf: the scheduled pull's chunk facts say "idle" only when they can, and otherwise nothing
// =============================================================================
// lib/db/sweeps/federationFacts.ts. Each answer is a promise about one pull or "cannot say" (the pull's full path):
//   - idleWindow: a null cursor, a partner no feed of the chunk names, a cursor older than the probe's, one past the
//     probe's instant, a failed or full probe, all "cannot say"; a probe older than 60 s is read again.
//   - noSealedCopy: a failed or full probe, or an org outside the chunk, sends the take-back;
//   - readBlockedSourcesFor: each org's answer equal to readBlockedSources(org); failed or full, the run reads each org alone.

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
const { FederationRunFacts, FACT_READ_ROWS, FEED_FACTS_MAX_AGE_MS } = await import('../lib/db/sweeps/federationFacts');
const { readBlockedSources, readBlockedSourcesFor, BLOCKED_SET_READ_CAP } = await import('../lib/db/intel/reads/common');
const { runFederationPull, _resetFederationPullCursor } = await import('../lib/db/sweeps/federation');

const id = (n: number, p = '00000000') => `${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SRC = id(1, '11111111');
const SRC2 = id(2, '11111111');
const ORG = id(1, '22222222');
const ORG2 = id(2, '22222222');
const OUTSIDE = id(3, '22222222');
const NOW = Date.parse('2026-12-16T08:00:00.000Z');
const CURSOR = '2026-12-01T00:00:00.000Z';
const iso = (ms: number) => new Date(ms).toISOString();

let clock = NOW;
beforeEach(() => {
    clock = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    h.store = makeRowStore({ intel_reports: [], warrants: [], intel_bulletins: [], intel_source_tiers: [], trusted_intel_feeds: [] });
    _resetFederationPullCursor();
});
afterEach(() => { vi.restoreAllMocks(); });

const facts = (feeds: Array<{ org: string; partner: string | null; cursor: string | null; id?: string }>) => {
    const listed = new Map<string, Array<{ id: string; organization_id: string; partner_organization_id: string | null; last_synced_at: string | null }>>();
    feeds.forEach((f, i) => {
        const list = listed.get(f.org) ?? [];
        list.push({ id: f.id ?? id(100 + i, 'ffffffff'), organization_id: f.org, partner_organization_id: f.partner, last_synced_at: f.cursor });
        listed.set(f.org, list);
    });
    return new FederationRunFacts([...listed.keys()], listed);
};
const probes = () => h.store.calls.filter((c) => c.columns === 'organization_id');
const report = (org: string, createdAt: string): Row => ({
    id: `r-${org}-${createdAt}`, organization_id: org, created_at: createdAt, source_feed_id: null, created_by_id: 7, record_kind: 'report',
    review_state: 'accepted', request_id: null, classification_level: 0,
});

describe('idleWindow', () => {
    it('nothing newer: the instant the probes were taken; asked again, no second probe', async () => {
        const f = facts([{ org: ORG, partner: SRC, cursor: CURSOR }]).forOrg(ORG)!.pull;
        expect(await f.idleWindow(SRC, CURSOR)).toBe(iso(NOW));
        expect(await f.idleWindow(SRC, CURSOR)).toBe(iso(NOW));
        expect(probes()).toHaveLength(3);
    });

    it('a record newer than the cursor: cannot say; one at or before it: idle', async () => {
        h.store.tables.intel_reports.push(report(SRC, '2026-12-02T00:00:00.000Z'), report(SRC2, CURSOR));
        const f = facts([{ org: ORG, partner: SRC, cursor: CURSOR }, { org: ORG, partner: SRC2, cursor: CURSOR }]).forOrg(ORG)!.pull;
        expect(await f.idleWindow(SRC, CURSOR)).toBeNull();
        expect(await f.idleWindow(SRC2, CURSOR)).toBe(iso(NOW));
    });

    it('a partner is probed from the OLDEST cursor of the chunk\'s feeds naming it; a pull from an older cursor cannot be vouched for', async () => {
        const f = facts([{ org: ORG, partner: SRC, cursor: CURSOR }, { org: ORG2, partner: SRC, cursor: '2026-12-05T00:00:00.000Z' }]);
        expect(await f.forOrg(ORG2)!.pull.idleWindow(SRC, '2026-12-05T00:00:00.000Z')).toBe(iso(NOW));
        expect(probes()[0].ors).toContain(`and(organization_id.eq."${SRC}",created_at.gt."${CURSOR}")`);
        expect(await f.forOrg(ORG)!.pull.idleWindow(SRC, '2026-11-30T00:00:00.000Z')).toBeNull();
    });

    it('a null cursor (never pulled), a partner no feed names, a cursor past the probe\'s instant: cannot say', async () => {
        const f = facts([{ org: ORG, partner: SRC, cursor: null }, { org: ORG, partner: SRC2, cursor: CURSOR }]).forOrg(ORG)!.pull;
        expect(await f.idleWindow(SRC, CURSOR)).toBeNull();
        expect(await f.idleWindow(SRC, undefined)).toBeNull();
        expect(await f.idleWindow(id(9, '11111111'), CURSOR)).toBeNull();
        expect(await f.idleWindow(SRC2, iso(NOW + 1))).toBeNull();
    });

    it('a failed probe, or a full one, cannot say', async () => {
        h.store.fail = (c) => (c.table === 'warrants' ? { code: '57014', message: 'timeout' } : null);
        expect(await facts([{ org: ORG, partner: SRC, cursor: CURSOR }]).forOrg(ORG)!.pull.idleWindow(SRC, CURSOR)).toBeNull();
        h.store.fail = () => null;
        h.store.tables.intel_bulletins = Array.from({ length: FACT_READ_ROWS }, (_, i) => ({
            id: `b-${i}`, organization_id: SRC2, created_at: '2026-12-02T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
            source_bulletin_id: null, source_organization_name: null, shared_with_allies: true,
        }));
        // The full answer names only SRC2, yet SRC (in the same probe) is not called idle.
        expect(await facts([{ org: ORG, partner: SRC, cursor: CURSOR }, { org: ORG, partner: SRC2, cursor: CURSOR }]).forOrg(ORG)!.pull.idleWindow(SRC, CURSOR)).toBeNull();
    });

    it(`older than ${FEED_FACTS_MAX_AGE_MS / 1000} s, the probes are taken again (the new instant), never used stale`, async () => {
        const f = facts([{ org: ORG, partner: SRC, cursor: CURSOR }]).forOrg(ORG)!.pull;
        expect(await f.idleWindow(SRC, CURSOR)).toBe(iso(NOW));
        clock = NOW + FEED_FACTS_MAX_AGE_MS;
        expect(await f.idleWindow(SRC, CURSOR)).toBe(iso(NOW));
        clock = NOW + FEED_FACTS_MAX_AGE_MS + 1;
        h.store.tables.intel_reports.push(report(SRC, '2026-12-02T00:00:00.000Z'));
        expect(await f.idleWindow(SRC, CURSOR)).toBeNull();
        expect(probes()).toHaveLength(6);
    });
});

describe('noSealedCopy', () => {
    const feedId = id(1, 'ffffffff');
    it('none probed: true; one of this feed\'s: false; a failed or full probe, or an org outside the chunk: false', async () => {
        h.store.tables.intel_reports.push({ id: 's1', organization_id: ORG, source_feed_id: feedId, classification_level: 2147483647 });
        const f = facts([{ org: ORG, partner: SRC, cursor: CURSOR, id: feedId }]).forOrg(ORG)!.pull;
        expect(await f.noSealedCopy({ id: feedId, organization_id: ORG }, 'intel_reports')).toBe(false);
        expect(await f.noSealedCopy({ id: feedId, organization_id: ORG }, 'intel_bulletins')).toBe(true);
        expect(await f.noSealedCopy({ id: feedId, organization_id: OUTSIDE }, 'intel_bulletins')).toBe(false);
        h.store.fail = (c) => (c.table === 'intel_bulletins' ? { code: '57014', message: 'timeout' } : null);
        expect(await facts([{ org: ORG, partner: SRC, cursor: CURSOR, id: feedId }]).forOrg(ORG)!.pull.noSealedCopy({ id: feedId, organization_id: ORG }, 'intel_bulletins')).toBe(false);
        h.store.fail = () => null;
        h.store.tables.intel_bulletins = Array.from({ length: FACT_READ_ROWS }, (_, i) => ({ id: `s-${i}`, organization_id: ORG, source_feed_id: 'other', classification_level: 2147483647 }));
        expect(await facts([{ org: ORG, partner: SRC, cursor: CURSOR, id: feedId }]).forOrg(ORG)!.pull.noSealedCopy({ id: feedId, organization_id: ORG }, 'intel_bulletins')).toBe(false);
    });
});

describe('blocked sources once per chunk', () => {
    const tier = (n: number, org: string, over: Row): Row => ({ id: id(n, 'eeeeeeee'), organization_id: org, tier: 'blocked', feed_id: null, partner_organization_id: null, ...over });
    const feed = (n: number, org: string, partner: string | null, over: Row = {}): Row => ({
        id: id(n, 'ffffffff'), organization_id: org, partner_organization_id: partner, api_key: 'enc:k', pull_claimed_at: null, last_pull_at: null, last_synced_at: CURSOR, ...over,
    });
    beforeEach(() => {
        h.store.tables.trusted_intel_feeds = [feed(1, ORG, SRC), feed(2, ORG, SRC2), feed(3, ORG2, SRC), feed(4, ORG2, SRC2), feed(5, ORG2, null)];
        h.store.tables.intel_source_tiers = [
            tier(1, ORG, { partner_organization_id: SRC }), // ORG blocks SRC: its feed 1, never ORG2's feed 3
            tier(2, ORG2, { feed_id: id(5, 'ffffffff') }),
            tier(3, ORG2, { tier: 'trusted', partner_organization_id: SRC2 }),
        ];
    });

    it('each org\'s answer is readBlockedSources(org)\'s', async () => {
        const set = await readBlockedSourcesFor([ORG, ORG2, OUTSIDE]);
        for (const o of [ORG, ORG2, OUTSIDE]) expect(set.get(o)).toEqual(await readBlockedSources(o));
        expect(set.get(ORG)!.feedIds).toEqual([id(1, 'ffffffff')]);
        expect(set.get(ORG2)!.feedIds).toEqual([id(5, 'ffffffff')]);
    });

    it('a full or failed set read throws (never a partial set)', async () => {
        h.store.tables.intel_source_tiers = Array.from({ length: BLOCKED_SET_READ_CAP }, (_, i) => tier(i + 10, ORG, { feed_id: id(900, 'ffffffff') }));
        await expect(readBlockedSourcesFor([ORG])).rejects.toThrow(/more than the read can hold/);
        h.store.fail = (c) => (c.table === 'intel_source_tiers' ? { code: '57014', message: 'timeout' } : null);
        await expect(readBlockedSourcesFor([ORG])).rejects.toThrow(/blocked sources/);
    });

    it('in the run: one read for the chunk; when it fails, each org reads its own and its blocked feeds are still left out', async () => {
        h.store.tables.organizations = [ORG, ORG2].map((o) => ({ id: o, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free' }));
        h.store.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
        h.store.tables.sweep_actions = [];
        const pulled: string[] = [];
        const pull = async (_o: string, f: string) => { pulled.push(f); return { outcome: 'ok' as const }; };
        await runFederationPull(NOW, { pull });
        expect(pulled.sort()).toEqual([id(2, 'ffffffff'), id(3, 'ffffffff'), id(4, 'ffffffff')]);
        expect(h.store.calls.filter((c) => c.table === 'intel_source_tiers')).toHaveLength(1);

        // The set read fails once: each org's own strict read, the same feeds left out.
        for (const f of h.store.tables.trusted_intel_feeds) f.pull_claimed_at = null;
        h.store.calls.length = 0;
        pulled.length = 0;
        _resetFederationPullCursor();
        let first = true;
        h.store.fail = (c) => {
            if (c.table === 'intel_source_tiers' && first) { first = false; return { code: '57014', message: 'timeout' }; }
            return null;
        };
        const out = await runFederationPull(NOW, { pull });
        expect(out.broken).toBe(false);
        expect(pulled.sort()).toEqual([id(2, 'ffffffff'), id(3, 'ffffffff'), id(4, 'ffffffff')]);
        const reads = h.store.calls.filter((c) => c.table === 'intel_source_tiers').map((c) => c.preds.find((p) => p.col === 'organization_id'));
        expect(reads.map((p) => p?.op)).toEqual(['in', 'eq', 'eq']);
    });
});

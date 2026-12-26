import { describe, it, expect, beforeEach } from 'vitest';
import {
    serveFeed, FEED_ROW_CAP, FEED_MAX_PULLS_PER_KEY, _resetFeedKeyLimit,
    type FeedGateClient, type RawFeedData,
} from '../lib/db/feedGate';
import type { FeedScope } from '../lib/db/feedScope';
import { makeRowStore } from './fixtures/upliftRowStore';

// =============================================================================
// =============================================================================
// Two entry points reach feed data. The HTTP handler applied a per-key throttle, the
// org kill switch, truncation detection, and an ALLOWLIST REBUILD of `_meta` down to
// three fields — the reason at its call site being that the withheld-volume counts
// "would tell a key-holding ally exactly how much intel it is NOT cleared to see".
//
// syncTrustedFeeds' same-platform branch resolves by direct DB query, precisely so it
// does NOT go through that handler, and it passed `_meta: feedData._meta` through
// WHOLESALE. So the count leak the HTTP path refuses reached the same audience by the
// other door, and no throttle bounded the source-side cost of the platform's most
// expensive read.
//
// These tests are on the SHARED function, which is the point: there is now one
// definition of what a feed response contains, so the next field added to the
// source-side `_meta` cannot leak by that route.

const ORG = 'org-1';

/**
 * A FeedGateClient whose org lookup returns the given subscription status. The scope's reads answer a MANUAL key (its
 * row, no alliance on it, no pair naming it), so these cases are the manual path.
 */
function clientWithStatus(status: string | null, onOrgLookup: () => void = () => undefined): FeedGateClient {
    const table = (t: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ['eq', 'in', 'is', 'or', 'order', 'limit']) q[m] = () => q;
        q.maybeSingle = async () => {
            if (t === 'organizations') { onOrgLookup(); return { data: status === null ? null : { subscription_status: status }, error: null }; }
            if (t === 'api_keys') return { data: { id: 'k', organization_id: ORG, alliance_id: null }, error: null };
            return { data: null, error: null };
        };
        q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej);
        return { select: () => q, upsert: async () => ({ error: null }) };
    };
    return { from: table } as unknown as FeedGateClient;
}

const okClient = clientWithStatus('active');

/** Source-side feed data, including the withheld-volume counts that must not travel. */
function rawFeed(over: Partial<RawFeedData> = {}): RawFeedData {
    return {
        reports: [{ id: 'r1' }],
        warrants: [],
        bulletins: [],
        _meta: {
            maxShareableLevel: 2,
            totalReportsBeforeFilter: 900,
            reportsExcludedByClearance: 400,
            reportsExcludedByMarker: 499,
            totalBulletinsBeforeFilter: 3,
        },
        ...over,
    };
}

const feed = (data: RawFeedData = rawFeed()) => ({
    client: okClient,
    getFeedData: async () => data,
});

let keyN = 0;
/** A fresh key id per case, so the shared limiter bucket does not bleed between them. */
const nextKey = () => `k${++keyN}`;

beforeEach(() => { _resetFeedKeyLimit(); });

describe('the wire _meta is an allowlist rebuild, not a pass-through', () => {
    it('carries exactly maxShareableLevel, truncated and rowCap', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, feed());
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(Object.keys(out.payload._meta).sort()).toEqual(['maxShareableLevel', 'rowCap', 'truncated']);
    });

    it('withholds the counts that say how much intel the ally is NOT cleared to see', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, feed());
        if (!out.ok) throw new Error('expected ok');
        const wire = JSON.stringify(out.payload);
        for (const leak of ['totalReportsBeforeFilter', 'reportsExcludedByClearance', 'reportsExcludedByMarker', 'totalBulletinsBeforeFilter']) {
            expect(wire, `${leak} reached the wire`).not.toContain(leak);
        }
        // …and the numbers themselves, in case a field is ever renamed.
        expect(wire).not.toContain('900');
        expect(wire).not.toContain('499');
    });

    it('an UNKNOWN source-side field cannot leak by being added upstream', async () => {
        // The property that makes this a rebuild rather than a denylist: a field
        // nobody has thought of yet is excluded by construction.
        const out = await serveFeed(nextKey(), ORG, undefined, feed(rawFeed({
            _meta: { maxShareableLevel: 1, someFutureCount: 12345 } as RawFeedData['_meta'],
        })));
        if (!out.ok) throw new Error('expected ok');
        expect(JSON.stringify(out.payload)).not.toContain('someFutureCount');
        expect(JSON.stringify(out.payload)).not.toContain('12345');
    });

    it('still passes the caller\'s own clearance cap through — it is about THEM', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, feed());
        if (!out.ok) throw new Error('expected ok');
        expect(out.payload._meta.maxShareableLevel).toBe(2);
    });
});

describe('truncation is reported as a boolean, not as volumes', () => {
    it('flags saturation of the report collection', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, feed(rawFeed({
            _meta: { maxShareableLevel: 1, totalReportsBeforeFilter: FEED_ROW_CAP },
        })));
        if (!out.ok) throw new Error('expected ok');
        expect(out.payload._meta.truncated).toBe(true);
        expect(out.payload._meta.rowCap).toBe(FEED_ROW_CAP);
    });

    it('flags saturation of the WARRANT collection, which has no pre-filter count', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, feed(rawFeed({
            warrants: Array.from({ length: FEED_ROW_CAP }, (_, i) => ({ id: i })),
            _meta: { maxShareableLevel: 1 },
        })));
        if (!out.ok) throw new Error('expected ok');
        expect(out.payload._meta.truncated).toBe(true);
    });

    it('does not flag an ordinary window', async () => {
        // The default fixture deliberately carries a LARGE totalReportsBeforeFilter,
        // which is itself a saturation signal — so this case needs its own small one.
        const out = await serveFeed(nextKey(), ORG, undefined, feed(rawFeed({
            _meta: { maxShareableLevel: 2, totalReportsBeforeFilter: 3, totalBulletinsBeforeFilter: 0 },
        })));
        if (!out.ok) throw new Error('expected ok');
        expect(out.payload._meta.truncated).toBe(false);
    });

    it('calls onTruncated so the source side can alert on it', async () => {
        const seen: unknown[] = [];
        await serveFeed(nextKey(), ORG, undefined, {
            ...feed(rawFeed({ _meta: { maxShareableLevel: 1, totalReportsBeforeFilter: FEED_ROW_CAP } })),
            onTruncated: info => seen.push(info),
        });
        expect(seen).toEqual([{ organizationId: ORG, rowCap: FEED_ROW_CAP }]);
    });
});

describe('the per-key throttle covers BOTH entry points', () => {
    it('admits up to the cap and then refuses', async () => {
        const key = nextKey();
        for (let i = 0; i < FEED_MAX_PULLS_PER_KEY; i++) {
            expect((await serveFeed(key, ORG, undefined, feed())).ok, `pull ${i} should be admitted`).toBe(true);
        }
        const out = await serveFeed(key, ORG, undefined, feed());
        expect(out.ok).toBe(false);
        if (out.ok) return;
        expect(out.reason).toBe('rate_limited');
    });

    it('throttles BEFORE the org lookup and the feed read — a refused pull costs nothing', async () => {
        // The ordering is the whole point of a throttle on the most expensive read on
        // the platform. If it ran after, the cost it exists to bound would already
        // have been paid.
        const key = nextKey();
        let orgLookups = 0;
        let feedReads = 0;
        const counting = {
            client: clientWithStatus('active', () => { orgLookups++; }),
            getFeedData: async () => { feedReads++; return rawFeed(); },
        };
        for (let i = 0; i < FEED_MAX_PULLS_PER_KEY; i++) await serveFeed(key, ORG, undefined, counting);
        const before = { orgLookups, feedReads };
        await serveFeed(key, ORG, undefined, counting);
        expect({ orgLookups, feedReads }).toEqual(before);
    });

    it('buckets per KEY, so one partner cannot throttle another', async () => {
        const a = nextKey();
        for (let i = 0; i < FEED_MAX_PULLS_PER_KEY; i++) await serveFeed(a, ORG, undefined, feed());
        expect((await serveFeed(a, ORG, undefined, feed())).ok).toBe(false);
        expect((await serveFeed(nextKey(), ORG, undefined, feed())).ok).toBe(true);
    });
});

describe('the org kill switch applies to both entry points', () => {
    it('BLOCKS a suspended org', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, {
            client: clientWithStatus('suspended'), getFeedData: async () => rawFeed(),
        });
        expect(out).toEqual({ ok: false, reason: 'blocked' });
    });

    it('BLOCKS a deleted org', async () => {
        const out = await serveFeed(nextKey(), ORG, undefined, {
            client: clientWithStatus('deleted'), getFeedData: async () => rawFeed(),
        });
        expect(out).toEqual({ ok: false, reason: 'blocked' });
    });

    it('fails CLOSED on a key row with no organization_id', async () => {
        const out = await serveFeed(nextKey(), undefined, undefined, feed());
        expect(out).toEqual({ ok: false, reason: 'blocked' });
    });

    it('reads no feed data when the org is blocked', async () => {
        let reads = 0;
        await serveFeed(nextKey(), ORG, undefined, {
            client: clientWithStatus('suspended'),
            getFeedData: async () => { reads++; return rawFeed(); },
        });
        expect(reads).toBe(0);
    });
});

// =============================================================================
// =============================================================================
// An alliance key (api_keys.alliance_id, or named by a pair's credential column) serves only under its org's live
// agreement; none, unsigned or withdrawn is `no_agreement` before the feed is read. Its pull is ledgered after the response
// is built; a ledger that cannot be written, a reader that returned no lines, or a scope that cannot be read serves NOTHING.
describe('the scope and the ledger on the serve path', () => {
    const US = 'aaaaaaaa-0000-4000-8000-000000000001';
    const THEM = 'bbbbbbbb-0000-4000-8000-000000000002';
    const KEY = 'kkkkkkkk-0000-4000-8000-0000000000a1';
    const PAIR = 'pppppppp-0000-4000-8000-0000000000p1';
    const world = (state: string | null, over: { stamped?: boolean } = {}) => makeRowStore({
        organizations: [{ id: US, subscription_status: 'active' }],
        api_keys: [{ id: KEY, organization_id: US, alliance_id: over.stamped === false ? null : PAIR }],
        org_alliances: [{ id: PAIR, org_a_id: US, org_b_id: THEM, status: 'Active', type: 'Alliance', org_a_api_key_id: KEY, org_b_api_key_id: 'their-key' }],
        alliance_sharing: state === null ? [] : [{
            id: 'sh-1', organization_id: US, alliance_id: PAIR, partner_org_id: THEM, state,
            send_advisories: true, send_reports: true, send_bulletins: false, send_places: false, report_words: ['hostile', 'watch'], ceiling: 0,
        }],
    });
    const lines = [{ kind: 'report' as const, recordId: 'r1', level: 0, outcome: 'sent' as const, reason: null }];
    const served = (store: ReturnType<typeof makeRowStore>, data: RawFeedData) => {
        let reads = 0;
        return {
            reads: () => reads,
            deps: { client: store.client as unknown as FeedGateClient, getFeedData: async (_s: string | undefined, _o: string, scope: FeedScope) => { reads++; expect(scope.kind).toBe('alliance'); return data; } },
        };
    };

    it.each([['none', null], ['unsigned', 'unsigned'], ['withdrawn', 'withdrawn']])('an agreement %s serves nothing and reads no feed data', async (_l, state) => {
        const store = world(state);
        const s = served(store, rawFeed({ ledger: lines }));
        expect(await serveFeed(KEY, US, undefined, s.deps)).toEqual({ ok: false, reason: 'no_agreement' });
        expect(s.reads()).toBe(0);
        expect(store.tables.alliance_share_ledger ?? []).toEqual([]);
    });

    it('a live agreement serves, and its lines are written AFTER the feed was read, once per outcome', async () => {
        const store = world('live');
        const s = served(store, rawFeed({ ledger: lines }));
        const out = await serveFeed(KEY, US, undefined, s.deps);
        expect(out.ok).toBe(true);
        const order = store.calls.map((c) => `${c.verb}:${c.table}`);
        expect(order.indexOf('upsert:alliance_share_ledger')).toBeGreaterThan(order.indexOf('select:alliance_sharing'));
        expect(store.tables.alliance_share_ledger).toEqual([expect.objectContaining({
            organization_id: US, partner_org_id: THEM, alliance_id: PAIR, api_key_id: KEY, record_kind: 'report', record_id: 'r1', outcome: 'sent', reason: null,
        })]);
    });

    it('a ledger that cannot be written serves NOTHING (the pull fails closed)', async () => {
        const store = world('live');
        store.fail = (c) => (c.table === 'alliance_share_ledger' ? { code: '57014', message: 'canceling statement' } : null);
        expect(await serveFeed(KEY, US, undefined, served(store, rawFeed({ ledger: lines })).deps)).toEqual({ ok: false, reason: 'unavailable' });
    });

    it('a reader that returned no ledger lines for an alliance key serves NOTHING', async () => {
        const store = world('live');
        expect(await serveFeed(KEY, US, undefined, served(store, rawFeed()).deps)).toEqual({ ok: false, reason: 'unavailable' });
    });

    it('a key named only by a credential column is an alliance key (unsigned: nothing); a scope read failure is unavailable, never manual', async () => {
        const store = world('unsigned', { stamped: false });
        expect(await serveFeed(KEY, US, undefined, served(store, rawFeed({ ledger: lines })).deps)).toEqual({ ok: false, reason: 'no_agreement' });
        _resetFeedKeyLimit();
        const broken = world('live');
        broken.fail = (c) => (c.table === 'org_alliances' ? { code: '08006', message: 'connection failure' } : null);
        const s = served(broken, rawFeed({ ledger: lines }));
        expect(await serveFeed(KEY, US, undefined, s.deps)).toEqual({ ok: false, reason: 'unavailable' });
        expect(s.reads()).toBe(0);
    });
});

// =============================================================================
// The 16.0.6 review: the module switch is the boundary on the feed's door too. Intelligence switched off serves nothing on
// any key, before the scope or the feed is read; an alliance key also serves nothing while Alliances is off, whatever its
// agreement. A module never switched (absent, both default-on) serves as before.
describe('a switched-off module serves nothing', () => {
    const US = 'aaaaaaaa-0000-4000-8000-000000000001';
    const THEM = 'bbbbbbbb-0000-4000-8000-000000000002';
    const KEY = 'kkkkkkkk-0000-4000-8000-0000000000a1';
    const MANUAL = 'kkkkkkkk-0000-4000-8000-0000000000m1';
    const PAIR = 'pppppppp-0000-4000-8000-0000000000p1';
    const world = (features: Record<string, unknown> | undefined) => makeRowStore({
        organizations: [{ id: US, subscription_status: 'active', ...(features === undefined ? {} : { features }) }],
        api_keys: [{ id: KEY, organization_id: US, alliance_id: PAIR }, { id: MANUAL, organization_id: US, alliance_id: null }],
        org_alliances: [{ id: PAIR, org_a_id: US, org_b_id: THEM, status: 'Active', type: 'Alliance', org_a_api_key_id: KEY, org_b_api_key_id: 'their-key' }],
        alliance_sharing: [{
            id: 'sh-1', organization_id: US, alliance_id: PAIR, partner_org_id: THEM, state: 'live',
            send_advisories: true, send_reports: true, send_bulletins: false, send_places: false, report_words: ['hostile'], ceiling: 0,
        }],
    });
    const lines = [{ kind: 'report' as const, recordId: 'r1', level: 0, outcome: 'sent' as const, reason: null }];
    const deps = (store: ReturnType<typeof makeRowStore>) => {
        let reads = 0;
        return {
            reads: () => reads,
            deps: { client: store.client as unknown as FeedGateClient, getFeedData: async () => { reads++; return rawFeed({ ledger: lines }); } },
        };
    };

    it('Intelligence off: a manual key and an alliance key serve nothing, and no scope, feed or ledger is read', async () => {
        for (const key of [MANUAL, KEY]) {
            const store = world({ intel: { enabled: false } });
            const s = deps(store);
            expect(await serveFeed(key, US, undefined, s.deps)).toEqual({ ok: false, reason: 'module_off', module: 'intel' });
            expect(s.reads()).toBe(0);
            expect(store.calls.filter((c) => c.table !== 'organizations')).toEqual([]);
        }
    });

    it('Alliances off: an alliance key serves nothing under a live agreement; a manual key still serves', async () => {
        const store = world({ alliances: { enabled: false } });
        const s = deps(store);
        expect(await serveFeed(KEY, US, undefined, s.deps)).toEqual({ ok: false, reason: 'module_off', module: 'alliances' });
        expect(s.reads()).toBe(0);
        expect(store.tables.alliance_share_ledger ?? []).toEqual([]);
        expect((await serveFeed(MANUAL, US, undefined, deps(world({ alliances: { enabled: false } })).deps)).ok).toBe(true);
    });

    it('both switches on, or never set (default-on): both keys serve', async () => {
        for (const features of [undefined, {}, { intel: { enabled: true }, alliances: { enabled: true } }]) {
            _resetFeedKeyLimit();
            expect((await serveFeed(MANUAL, US, undefined, deps(world(features)).deps)).ok).toBe(true);
            expect((await serveFeed(KEY, US, undefined, deps(world(features)).deps)).ok).toBe(true);
        }
    });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// An officer's Sync (intel:sync_feeds) is bounded. It read every feed of the org with no limit, pulled them one by one with no
// lock and no time of its own, any number of Syncs ran at once, an org could add any number of feeds, and an outside feed's 5 MB
// answer was parsed whole (5 MB of empty objects is about 100 MB of heap). Now: one Sync per org at a time (the second refused
// in words), at most TRUSTED_FEEDS_PER_ORG_MAX feeds added and read, a Sync starts no feed past FEED_SYNC_BUDGET_MS, an answer's
// shape is bounded before it is parsed, and every outside fetch waits for a place among those in flight (lib/feedFetchGate.ts).
// The REAL syncTrustedFeeds and addTrustedFeed over the fake store.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDb,
    answer: null as null | ((url: string) => Promise<{ status: number; body: string }>),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    const client = h.db.client as { from: (t: string) => Record<string, unknown> };
    const from = client.from.bind(client);
    return {
        supabase: { ...client, from: (t: string) => { const q = from(t); q.ilike = (col: string, v: string) => (q.eq as (c: string, x: unknown) => unknown)(col, v); return q; } },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    safeShardFetch: vi.fn(async (url: string) => (h.answer ? h.answer(url) : { status: 200, body: '{}' })),
}));
vi.mock('../lib/crypto.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), decryptSecret: (v: string) => v, encryptSecret: (v: string) => v,
}));

const intel = await import('../lib/db/intel');
const system = await import('../lib/db/system');
const ssrf = await import('../lib/ssrfGuard');
const { feedJsonWithinBounds, FEED_JSON_ELEMENTS_MAX, FEED_JSON_DEPTH_MAX, FEED_IMPORT_LIST_CAP, TRUSTED_FEEDS_PER_ORG_MAX, FEED_LIMIT_WORDS, FEED_FETCH_FAILURE_WORDS } = await import('../lib/intelFeedImport');
const { createSlotGate, feedFetchGate, FEED_FETCH_SLOTS, FEED_FETCH_PER_ORG } = await import('../lib/feedFetchGate');
const { RenderableDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-13T10:00:00.000Z');
const feedId = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const feedRow = (n: number, org = ORG, over: Row = {}): Row => ({
    id: feedId(n), organization_id: org, label: `Feed ${n}`, url: `https://partner${n}.example.com/feed`, api_key: 'enc:partner', last_synced_at: null,
    created_at: '2026-01-01T00:00:00Z', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, partner_organization_id: null, ...over,
});
type SyncOut = { feedResults: Array<{ label: string; status: string; message: string }> };
const sync = async (org = ORG) => await intel.syncTrustedFeeds(1, false, org) as SyncOut;

/** A promise the test settles by hand. */
function gate<T>() {
    let open!: (v: T) => void;
    const p = new Promise<T>((r) => { open = r; });
    return { p, open };
}

beforeEach(() => {
    h.db.reset();
    h.answer = null;
    vi.mocked(ssrf.safeShardFetch).mockClear();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('an answer\'s shape is bounded before it is parsed', () => {
    it('5 MB of empty objects (about 100 MB once parsed) is past the bound', () => {
        const body = `{"reports":[${Array.from({ length: 1_600_000 }, () => '{}').join(',')}]}`;
        expect(body.length).toBeGreaterThan(4_000_000);
        expect(feedJsonWithinBounds(body)).toBe(false);
    });

    it(`a full pull (${FEED_IMPORT_LIST_CAP} records of each list, tags and all) is well inside it`, () => {
        const rec = (i: number) => ({ id: `r${i}`, target_id: 'T', subject_type: 'Person', threat_level: 'Low', tags: ['a', 'b', 'c', 'd', 'e'], summary: 'x'.repeat(200), created_at: '2026-12-01T00:00:00Z', classification_level: 0 });
        const list = Array.from({ length: FEED_IMPORT_LIST_CAP }, (_, i) => rec(i));
        const body = JSON.stringify({ countReports: 1000, reports: list, warrants: list, bulletins: list, _meta: { truncated: false, rowCap: 500 } });
        expect(feedJsonWithinBounds(body)).toBe(true);
    });

    it('braces and commas inside a string, escaped quotes included, are never counted', () => {
        const words = `"${'{[,'.repeat(FEED_JSON_ELEMENTS_MAX)}\\"{[,"`;
        expect(feedJsonWithinBounds(`{"summary":${words}}`)).toBe(true);
        expect(feedJsonWithinBounds(`[${'1,'.repeat(FEED_JSON_ELEMENTS_MAX)}1]`)).toBe(false);
    });

    it(`nesting deeper than ${FEED_JSON_DEPTH_MAX} is past it`, () => {
        expect(feedJsonWithinBounds('['.repeat(FEED_JSON_DEPTH_MAX) + ']'.repeat(FEED_JSON_DEPTH_MAX))).toBe(true);
        expect(feedJsonWithinBounds('['.repeat(FEED_JSON_DEPTH_MAX + 1) + ']'.repeat(FEED_JSON_DEPTH_MAX + 1))).toBe(false);
    });

    it('a Sync refuses such an answer in words and never parses it', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        h.answer = async () => ({ status: 200, body: `[${Array.from({ length: 300_000 }, () => '{}').join(',')}]` });
        const parse = vi.spyOn(JSON, 'parse');
        const out = await sync();
        expect(out.feedResults).toContainEqual({ label: 'Feed 1', status: 'error', message: intel.FEED_TOO_LARGE_WORDS });
        expect(parse).not.toHaveBeenCalled();
        expect(h.db.tables.trusted_intel_feeds[0].last_synced_at).toBeNull();
    });
});

describe('one Sync per org at a time', () => {
    it('a second Sync while the first runs is refused in words (409); another org\'s is not; once it ends, a Sync runs again', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1), feedRow(2, OTHER)];
        const held = gate<{ status: number; body: string }>();
        h.answer = (url) => (url.includes('partner1.') ? held.p : Promise.resolve({ status: 200, body: '{}' }));
        const first = sync();
        await vi.waitFor(() => expect(ssrf.safeShardFetch).toHaveBeenCalledTimes(1));
        const second = await sync().catch((e: unknown) => e);
        expect(second).toBeInstanceOf(RenderableDenial);
        expect((second as InstanceType<typeof RenderableDenial>).message).toBe(intel.FEED_SYNC_RUNNING_WORDS);
        expect((second as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
        await expect(sync(OTHER)).resolves.toBeTruthy();
        held.open({ status: 200, body: '{}' });
        await first;
        h.answer = null;
        await expect(sync()).resolves.toBeTruthy();
    });

    it('a Sync whose feed list could not be read frees the org for the next', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        h.db.failNext.push({ table: 'trusted_intel_feeds', verb: 'select', error: { code: '08006', message: 'connection failure' } });
        expect((await sync()).feedResults[0].message).toBe('Failed to query feed list.');
        await sync();
        expect(ssrf.safeShardFetch).toHaveBeenCalledTimes(1);
    });
});

describe(`at most ${TRUSTED_FEEDS_PER_ORG_MAX} feeds an org`, () => {
    it('the Sync reads at most one past the cap, live feeds only, the longest unsynced first', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        await sync();
        const read = h.db.calls.find((c) => c.table === 'trusted_intel_feeds' && c.verb === 'select')!;
        expect(read.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }, { op: 'neq', col: 'api_key', val: '' }]));
    });

    it('a feed never synced goes first, then the longest unsynced', async () => {
        h.db.tables.trusted_intel_feeds = [
            feedRow(1, ORG, { last_synced_at: '2026-12-13T09:00:00.000Z' }), feedRow(2, ORG, { last_synced_at: '2026-12-12T09:00:00.000Z' }), feedRow(3),
        ];
        await sync();
        expect(vi.mocked(ssrf.safeShardFetch).mock.calls.map(([url]) => String(url).match(/partner(\d)/)![1])).toEqual(['3', '2', '1']);
    });

    it(`a Sync of an org holding more takes ${TRUSTED_FEEDS_PER_ORG_MAX} and says so`, async () => {
        h.db.tables.trusted_intel_feeds = Array.from({ length: TRUSTED_FEEDS_PER_ORG_MAX + 3 }, (_, i) => feedRow(i + 1));
        const out = await sync();
        expect(ssrf.safeShardFetch).toHaveBeenCalledTimes(TRUSTED_FEEDS_PER_ORG_MAX);
        expect(out.feedResults.some((l) => l.label === 'System' && l.status === 'warning' && l.message.includes(`more than ${TRUSTED_FEEDS_PER_ORG_MAX} feeds`))).toBe(true);
    });

    it('an add past the cap is refused in words (409) and nothing is added; a retired feed (blank key) is not counted', async () => {
        h.db.tables.trusted_intel_feeds = [
            ...Array.from({ length: TRUSTED_FEEDS_PER_ORG_MAX - 1 }, (_, i) => feedRow(i + 1)),
            feedRow(9_000, ORG, { api_key: '' }),
            feedRow(9_001, OTHER),
        ];
        await system.addTrustedFeed('Last one', 'https://partner-last.example.com/feed', 'key', ORG);
        expect(h.db.tables.trusted_intel_feeds.filter((f) => f.organization_id === ORG && f.api_key !== '')).toHaveLength(TRUSTED_FEEDS_PER_ORG_MAX);
        const err = await system.addTrustedFeed('One too many', 'https://partner-more.example.com/feed', 'key', ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as InstanceType<typeof RenderableDenial>).message).toBe(FEED_LIMIT_WORDS);
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
        expect(h.db.tables.trusted_intel_feeds.some((f) => f.label === 'One too many')).toBe(false);
        // Another org's count is its own.
        await system.addTrustedFeed('Theirs', 'https://partner-theirs.example.com/feed', 'key', OTHER);
    });

    it('an add whose count cannot be read adds nothing', async () => {
        h.db.failNext.push({ table: 'trusted_intel_feeds', verb: 'select', error: { code: '08006', message: 'connection failure' } });
        await expect(system.addTrustedFeed('X', 'https://partner-x.example.com/feed', 'key', ORG)).rejects.toThrow('The feed was not added. Try again.');
        expect(h.db.calls.some((c) => c.table === 'trusted_intel_feeds' && c.verb === 'insert')).toBe(false);
    });
});

describe('a Sync has a wall-clock budget', () => {
    it(`no feed is started past ${intel.FEED_SYNC_BUDGET_MS / 1000} s, and the Sync says how many it did not reach`, async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: NOW });
        try {
            h.db.tables.trusted_intel_feeds = Array.from({ length: 6 }, (_, i) => feedRow(i + 1));
            // Each fetch takes 50 s: three are started (0, 50, 100 s), the rest wait for the next Sync.
            h.answer = async () => { vi.setSystemTime(Date.now() + 50_000); return { status: 200, body: '{}' }; };
            const out = await sync();
            expect(ssrf.safeShardFetch).toHaveBeenCalledTimes(3);
            expect(out.feedResults).toContainEqual({ label: 'System', status: 'warning', message: intel.feedSyncUnreachedWords(3) });
        } finally {
            vi.useRealTimers();
        }
    });

    it('each outside fetch is held inside the budget and the Sync\'s time left', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        await sync();
        const opts = vi.mocked(ssrf.safeShardFetch).mock.calls[0][1]!;
        expect(opts.deadlineMs).toBeLessThanOrEqual(intel.FEED_FETCH_BUDGET.totalMs);
        expect(opts.timeoutMs).toBeLessThanOrEqual(intel.FEED_FETCH_BUDGET.idleMs);
        expect(opts.maxBytes).toBe(intel.FEED_FETCH_MAX_BYTES);
    });
});

describe(`at most ${FEED_FETCH_SLOTS} outside fetches in flight in the process`, () => {
    it('a place is handed on as one is released; a wait past its time gives up', async () => {
        const g = createSlotGate(2);
        const r1 = await g.acquire(Date.now() + 1000, 'a');
        const r2 = await g.acquire(Date.now() + 1000, 'a');
        expect(g.inUse()).toBe(2);
        expect(await g.acquire(Date.now() - 1, 'a')).toBeNull();
        const third = g.acquire(Date.now() + 60_000, 'a');
        r1!();
        r1!(); // a second release of one place changes nothing
        const r3 = await third;
        expect(r3).not.toBeNull();
        expect(g.inUse()).toBe(2);
        expect(await g.acquire(Date.now() + 20, 'a')).toBeNull();
        r2!();
        r3!();
        expect(g.inUse()).toBe(0);
    });

    it('one org holds at most its share: another org\'s fetch takes a free place at once, and a freed place passes over the org at its share', async () => {
        const g = createSlotGate(4, 2);
        const a1 = await g.acquire(Date.now() + 1000, 'org-a');
        const a2 = await g.acquire(Date.now() + 1000, 'org-a');
        expect(g.heldBy('org-a')).toBe(2);
        // Org A queues many more; none is admitted while it holds its share, though places are free.
        const aQueued = Array.from({ length: 50 }, () => g.acquire(Date.now() + 60_000, 'org-a'));
        expect(g.inUse()).toBe(2);
        const b1 = await g.acquire(Date.now() + 1000, 'org-b');
        const b2 = await g.acquire(Date.now() + 1000, 'org-b');
        expect(b1).not.toBeNull();
        expect(b2).not.toBeNull();
        expect(g.inUse()).toBe(4);
        // Org C waits; B frees a place: it goes to C, never to the 50 of A queued first.
        const c1 = g.acquire(Date.now() + 60_000, 'org-c');
        b1!();
        expect(await c1).not.toBeNull();
        expect(g.heldBy('org-a')).toBe(2);
        expect(g.heldBy('org-c')).toBe(1);
        // A frees one of its own: the first of A's queue takes it.
        a1!();
        const firstA = await aQueued[0];
        expect(firstA).not.toBeNull();
        expect(g.heldBy('org-a')).toBe(2);
        expect(g.inUse()).toBe(4);
        firstA!(); a2!(); b2!();
        const rest = await Promise.all(aQueued.slice(1, 3));
        expect(rest.every(Boolean)).toBe(true);
        expect(g.heldBy('org-a')).toBe(2);
        for (const r of rest) r!();
        expect(g.heldBy('org-a')).toBe(2); // the queue moves on two at a time
        expect(FEED_FETCH_PER_ORG).toBeLessThan(FEED_FETCH_SLOTS);
    });

    it('a Sync whose org holds its share fails that feed in words, while another org\'s Sync still fetches', async () => {
        const OTHER = '22222222-2222-4222-8222-222222222222';
        h.db.tables.trusted_intel_feeds = [feedRow(1), feedRow(2, OTHER)];
        const held = await Promise.all(Array.from({ length: FEED_FETCH_PER_ORG }, () => feedFetchGate.acquire(Date.now() + 1000, ORG)));
        try {
            const out = await intel.syncTrustedFeed(ORG, feedId(1), { deadlineMs: Date.now() + 30, fetch: { idleMs: 10, totalMs: 20 } });
            expect(out.feedResults).toContainEqual({ label: 'Feed 1', status: 'error', message: intel.FEED_FETCH_BUSY_WORDS });
            expect(ssrf.safeShardFetch).not.toHaveBeenCalled();
            expect(feedFetchGate.inUse()).toBe(FEED_FETCH_PER_ORG);
            await intel.syncTrustedFeed(OTHER, feedId(2), { deadlineMs: Date.now() + 1000 });
            expect(ssrf.safeShardFetch).toHaveBeenCalledTimes(1);
            expect(vi.mocked(ssrf.safeShardFetch).mock.calls[0][0]).toMatch(/^https:\/\/partner2\.example\.com\/feed/);
        } finally {
            for (const r of held) r!();
        }
        expect(feedFetchGate.inUse()).toBe(0);
    });

    it('a feed whose fetch finds no place before its time is `failed` in words, and nothing is fetched', async () => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        const held = await Promise.all(Array.from({ length: FEED_FETCH_SLOTS }, (_, i) => feedFetchGate.acquire(Date.now() + 1000, `other-org-${i}`)));
        try {
            const out = await intel.syncTrustedFeed(ORG, feedId(1), { deadlineMs: Date.now() + 30, fetch: { idleMs: 10, totalMs: 20 } });
            expect(out.outcome).toBe('failed');
            expect(out.feedResults).toContainEqual({ label: 'Feed 1', status: 'error', message: intel.FEED_FETCH_BUSY_WORDS });
            expect(ssrf.safeShardFetch).not.toHaveBeenCalled();
        } finally {
            for (const r of held) r!();
        }
        expect(feedFetchGate.inUse()).toBe(0);
    });
});

describe('a fetch that fails says so in fixed words, never in the error\'s own', () => {
    const errno = (message: string, code: string) => Object.assign(new Error(message), { code });
    const cases: Array<[string, Error, string, string[]]> = [
        ['a name that does not resolve', errno('getaddrinfo ENOTFOUND secret.internal.example', 'ENOTFOUND'), FEED_FETCH_FAILURE_WORDS.unreachable, ['secret.internal.example', 'ENOTFOUND']],
        ['a name that resolves to a private address', new Error('SSRF: host resolves to a private/reserved address.'), FEED_FETCH_FAILURE_WORDS.unreachable, ['SSRF', 'private']],
        ['a closed port', errno('connect ECONNREFUSED 203.0.113.9:8443', 'ECONNREFUSED'), FEED_FETCH_FAILURE_WORDS.unreachable, ['203.0.113.9', '8443', 'ECONNREFUSED']],
        ['a certificate for other names', errno("Hostname/IP does not match certificate's altnames: Host: partner1.example.com. is not in the cert's altnames: DNS:hidden.example.net", 'ERR_TLS_CERT_ALTNAME_INVALID'), FEED_FETCH_FAILURE_WORDS.unreachable, ['hidden.example.net', 'altnames']],
        ['a redirect', new Error('Shard returned a redirect. Refusing to follow.'), FEED_FETCH_FAILURE_WORDS.redirect, ['Shard']],
        ['an answer past the byte cap', new Error('Shard response exceeded size limit.'), FEED_FETCH_FAILURE_WORDS.tooLarge, ['Shard']],
        ['a timeout', new Error('Shard request timed out.'), FEED_FETCH_FAILURE_WORDS.timedOut, ['Shard']],
        ['an address our rules refuse', new Error('Shard URL host is not a public address.'), FEED_FETCH_FAILURE_WORDS.address, ['Shard']],
        ['something that is not an Error', 'raw string from somewhere' as unknown as Error, FEED_FETCH_FAILURE_WORDS.unreachable, ['raw string']],
    ];
    it.each(cases)('%s: one fixed line, nothing of the message', async (_label, err, words, absent) => {
        h.db.tables.trusted_intel_feeds = [feedRow(1)];
        h.answer = async () => { throw err; };
        const out = await sync();
        const line = out.feedResults.find((r) => r.label === 'Feed 1');
        expect(line).toEqual({ label: 'Feed 1', status: 'error', message: words });
        for (const bit of absent) expect(line!.message).not.toContain(bit);
        expect(Object.values(FEED_FETCH_FAILURE_WORDS)).toContain(line!.message);
        expect(h.db.tables.trusted_intel_feeds[0].last_synced_at).toBeNull();
    });
});

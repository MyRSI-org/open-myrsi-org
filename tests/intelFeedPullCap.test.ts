import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// A partner's intelligence feed pull takes at most 1,000 records of each list. A pull cut there keeps its place: the cursor moves
// to the instant it took every list up to, so the next pull carries on from the last record taken (nothing skipped, nothing taken
// offered again), and the feed's line says the pull was partial. The REAL syncTrustedFeeds over the fake store; the partner (an
// off-platform feed) answers what was written after the `since` it is asked for, as the source does.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, partner: null as ((url: string) => unknown) | null }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    const client = h.db.client as { from: (t: string) => Record<string, unknown> };
    const from = client.from.bind(client);
    return {
        // The fake has no ILIKE: the duplicate read's target filter is matched exactly (intelFeedImportFields does the same).
        supabase: { ...client, from: (t: string) => { const q = from(t); q.ilike = (col: string, v: string) => (q.eq as (c: string, x: unknown) => unknown)(col, v); return q; } },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    safeShardFetch: vi.fn(async (url: string) => ({ status: 200, body: JSON.stringify(h.partner?.(url) ?? {}) })),
}));
vi.mock('../lib/crypto.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), decryptSecret: (v: string) => v, encryptSecret: (v: string) => v,
}));

const intel = await import('../lib/db/intel');
const { cutFeedLists, FEED_IMPORT_LIST_CAP } = await import('../lib/intelFeedImport');

const ORG = '11111111-1111-4111-8111-111111111111';
const FEED = 'f0000000-0000-4000-8000-000000000003';
const NOW = Date.parse('2026-11-24T10:00:00.000Z');
const T0 = Date.parse('2026-10-01T00:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The partner's records: 1,203 reports a second apart, and 20 bulletins, one every 100 s. */
const REPORTS = Array.from({ length: 1203 }, (_, i) => ({ id: uuid(i), target_id: `Target ${i}`, summary: `Seen at ${i}`, subject_type: 'Person', classification_level: 0, created_at: at(i) }));
const BULLETINS = Array.from({ length: 20 }, (_, i) => ({ id: uuid(5_000 + i), title: `Bulletin ${i}`, body: `Body ${i}`, threat_level: 'Low', classification_level: 0, created_at: at(i * 100), expires_at: '2027-01-01T00:00:00.000Z' }));

/** What the source sends for a `since`: every record written after it (an off-platform partner with no cap of its own). */
function partnerAfter(url: string) {
    const since = new URL(url).searchParams.get('since');
    const after = <T extends { created_at: string }>(rows: T[]) => (since ? rows.filter((r) => Date.parse(r.created_at) > Date.parse(since)) : rows);
    return { reports: after(REPORTS), bulletins: after(BULLETINS) };
}

const inserted = (table: string): Row[] => h.db.calls.filter((c) => c.verb === 'insert' && c.table === table).flatMap((c) => c.inserted ?? []);
const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
const pull = async () => await intel.syncTrustedFeeds(undefined, false, ORG) as { feedResults: { status: string; message: string }[] };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    h.db.reset();
    h.partner = partnerAfter;
    h.db.tables.trusted_intel_feeds = [{
        id: FEED, organization_id: ORG, label: 'Hawks feed', url: 'https://example.com/hawks', api_key: 'enc:partner', last_synced_at: null,
        created_at: '2026-01-01T00:00:00Z', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, partner_organization_id: null,
    }];
});
afterEach(() => { vi.useRealTimers(); });

describe('A pull takes at most 1,000 records a list and carries on from there', () => {
    it('the first pull takes the oldest 1,000 reports and the bulletins up to the same instant, the cursor at that instant, and says partial', async () => {
        const out = await pull();
        expect(FEED_IMPORT_LIST_CAP).toBe(1000);
        expect(inserted('intel_reports').map((r) => r.target_id)).toEqual(REPORTS.slice(0, 1000).map((r) => r.target_id));
        // Bulletins written up to the 1,000th report's instant (999 s): 0..900 s; the one at 1,000 s waits.
        expect(inserted('intel_bulletins').map((b) => b.title)).toEqual(BULLETINS.slice(0, 10).map((b) => b.title));
        expect(cursor()).toBe(at(999));
        const line = out.feedResults.find((l) => l.message.startsWith('Partial:'));
        expect(line).toMatchObject({ status: 'warning', message: expect.stringContaining(intel.FEED_PARTIAL_WORDS) });
    });

    it('the next pull carries on from the last record taken: the rest comes in, nothing again, and the cursor moves on to now', async () => {
        await pull();
        h.db.calls.length = 0;
        const out = await pull();
        expect(inserted('intel_reports').map((r) => r.target_id)).toEqual(REPORTS.slice(1000).map((r) => r.target_id));
        expect(inserted('intel_bulletins').map((b) => b.title)).toEqual(BULLETINS.slice(10).map((b) => b.title));
        expect(out.feedResults.some((l) => l.message.startsWith('Partial:'))).toBe(false);
        expect(out.feedResults.some((l) => /duplicate/.test(l.message))).toBe(false);
        expect(cursor()).toBe(new Date(NOW).toISOString());
        // Every record once, none skipped.
        expect(h.db.tables.intel_reports.filter((r) => r.source_feed_id === FEED)).toHaveLength(REPORTS.length);
        expect(h.db.tables.intel_bulletins.filter((r) => r.source_feed_id === FEED)).toHaveLength(BULLETINS.length);
    });

    it('at 1,000 or fewer a pull takes everything and the cursor moves to now, as before', async () => {
        h.partner = () => ({ reports: REPORTS.slice(0, 1000), bulletins: BULLETINS });
        const out = await pull();
        expect(inserted('intel_reports')).toHaveLength(1000);
        expect(inserted('intel_bulletins')).toHaveLength(20);
        expect(cursor()).toBe(new Date(NOW).toISOString());
        expect(out.feedResults.some((l) => l.message.startsWith('Partial:'))).toBe(false);
    });
});

describe('Where a long list is cut (cutFeedLists)', () => {
    const rows = (times: number[]) => times.map((s, i) => ({ id: i, created_at: at(s) }));

    it('never parts the records of one instant: the cut ends before an instant the cap would split', () => {
        // Three records at 2 s straddle a cap of 4: the cut takes 0 s and 1 s only.
        const cut = cutFeedLists({ reports: rows([0, 1, 2, 2, 2, 3]), warrants: [], bulletins: [] }, 4);
        expect(cut.reports.map((r) => r.id)).toEqual([0, 1]);
        expect(cut.cutAt).toBe(at(1));
    });

    it('an instant that alone fills the cap is taken whole; a record with no readable time waits', () => {
        const cut = cutFeedLists({ reports: [...rows([5, 5, 5, 5, 5, 6]), { id: 'x', created_at: 'not a time' }], warrants: [], bulletins: [] }, 4);
        expect(cut.reports.map((r) => r.id)).toEqual([0, 1, 2, 3, 4]);
        expect(cut.cutAt).toBe(at(5));
    });

    it('a long list with no readable time takes the cap and gives no cut: the cursor stays', async () => {
        const cut = cutFeedLists({ reports: Array.from({ length: 6 }, (_, i) => ({ id: i })), warrants: [], bulletins: [] }, 4);
        expect([cut.reports.length, cut.capped, cut.cutAt]).toEqual([4, true, null]);
        h.partner = () => ({ reports: REPORTS.slice(0, 1001).map((r) => ({ ...r, created_at: undefined })) });
        const out = await pull();
        expect(inserted('intel_reports')).toHaveLength(1000);
        expect(cursor()).toBeNull();
        expect(out.feedResults.some((l) => l.message.startsWith('Partial:'))).toBe(true);
    });
});

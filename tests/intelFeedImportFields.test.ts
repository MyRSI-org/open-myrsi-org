import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

// =============================================================================
// A partner's advisory was inserted as it was sent (handle, reason, action, reward, status, dates), and a report's tags, threat level,
// subject type and dates with it. A feed is another server's JSON: here it is hostile, and what lands is what a local writer would
// have stored, or nothing. The REAL syncTrustedFeeds over the fake store; the wire is stubbed.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDb, fetchBody: '', partner: null as ((url: string) => unknown) | null, urls: [] as string[], ilikes: [] as unknown[][],
    /** Runs as a write is built on a table, before it is sent: another pull of this feed acting in between. */
    onWrite: null as ((table: string, verb: 'insert' | 'update' | 'delete', arg?: unknown) => void) | null,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    const client = h.db.client as { from: (t: string) => Record<string, unknown> };
    const from = client.from.bind(client);
    return {
        supabase: {
            ...client,
            from: (t: string) => {
                const q = from(t);
                q.ilike = (col: string, v: string) => { h.ilikes.push([t, col, v]); return (q.eq as (c: string, x: unknown) => unknown)(col, v); };
                for (const verb of ['insert', 'update', 'delete'] as const) {
                    const write = q[verb] as (arg?: unknown) => unknown;
                    q[verb] = (arg?: unknown) => { h.onWrite?.(t, verb, arg); return write(arg); };
                }
                return q;
            },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), safeShardFetch: vi.fn(async (url: string) => {
        h.urls.push(url);
        return { status: 200, body: h.partner ? JSON.stringify(h.partner(url)) : h.fetchBody };
    }),
}));
vi.mock('../lib/crypto.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), decryptSecret: (v: string) => v, encryptSecret: (v: string) => v,
}));

const intel = await import('../lib/db/intel');
const { feedInstantOf, feedLevelOf, feedTagsOf, feedExternalIdOf } = await import('../lib/intelFeedImport');

const ORG = '11111111-1111-4111-8111-111111111111';
const FEED = 'f0000000-0000-4000-8000-000000000003';
const WID = '99999999-9999-4999-8999-999999999999';
const NOW = Date.parse('2026-11-24T10:00:00.000Z');
const inserted = (table: string): Row[] => h.db.calls.filter((c) => c.verb === 'insert' && c.table === table).flatMap((c) => c.inserted ?? []);
const pull = async (body: Record<string, unknown>) => {
    h.fetchBody = JSON.stringify(body);
    return await intel.syncTrustedFeeds(1, true, ORG) as { feedResults: { status: string; message: string }[] };
};
const lines = (r: { feedResults: { message: string }[] }) => r.feedResults.map((l) => l.message).join(' | ');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    h.db.reset();
    h.ilikes = [];
    h.urls = [];
    h.partner = null;
    h.onWrite = null;
    h.db.tables.trusted_intel_feeds = [{
        id: FEED, organization_id: ORG, label: 'Hawks feed', url: 'https://example.com/hawks', api_key: 'enc:partner', last_synced_at: null,
        created_at: '2026-01-01T00:00:00Z', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, partner_organization_id: null,
    }];
});
afterEach(() => { vi.useRealTimers(); });

const ADVISORY = { id: WID, target_rsi_handle: 'Kestrel', reason: 'Fired on a hauler', action: 'High Caution', uec_reward: 5000, status: 'Standing', created_at: '2026-11-01T00:00:00Z' };
const BIG = 'x'.repeat(60_000);

describe("a partner's advisory", () => {
    it('a well-formed one lands as it was sent, and nothing it names beside those fields does', async () => {
        await pull({ warrants: [{ ...ADVISORY, organization_id: 'other-org', issued_by: 99, claimed_by: 99, notes: 'n', classification_level: 5, subject_id: 'x', severity: 'extreme', closed_at: 'x' }] });
        expect(inserted('warrants')).toEqual([expect.objectContaining({
            target_rsi_handle: 'Kestrel', reason: 'Fired on a hauler', action: 'High Caution', uec_reward: 5000, status: 'Standing',
            created_at: '2026-11-01T00:00:00.000Z', external_id: WID, source_feed_id: FEED, issued_by: 1, organization_id: ORG,
        })]);
        for (const k of ['claimed_by', 'notes', 'subject_id', 'severity', 'closed_at']) expect(inserted('warrants')[0]?.[k] ?? null, k).toBeNull();
    });

    it('markup and control characters are stripped, text is bounded, one line stays one line', async () => {
        await pull({ warrants: [{ ...ADVISORY, target_rsi_handle: `<b>Kes</b>\ntrel\u0000${BIG}`, reason: `<img src=x onerror=alert(1)>Shot\u0007 first\n${BIG}` }] });
        const [w] = inserted('warrants');
        expect(String(w.target_rsi_handle)).toHaveLength(200);
        expect(String(w.target_rsi_handle).startsWith('Kes trel')).toBe(true);
        expect(String(w.reason)).toHaveLength(2000);
        expect(String(w.reason).startsWith('Shot first\n')).toBe(true);
        // What goes into the duplicate filter is the cleaned, bounded handle, never the raw one; no reason goes into a filter at all.
        for (const [, , v] of h.ilikes.filter((i) => i[0] === 'warrants')) expect(String(v).length).toBeLessThanOrEqual(400);
        const reasonFilters = h.db.calls.filter((c) => c.table === 'warrants' && JSON.stringify((c as unknown as { filters?: unknown }).filters ?? []).includes('Shot first'));
        expect(reasonFilters).toEqual([]);
    });

    it.each([
        ['action', 'Kill on sight', 'Caution'], ['action', null, 'Caution'], ['action', { a: 1 }, 'Caution'], ['action', '__proto__', 'Caution'],
        ['status', 'Root', 'Active'], ['status', 7, 'Active'], ['status', 'active', 'Active'],
        ['uec_reward', -5, 0], ['uec_reward', '1000', 0], ['uec_reward', 1e300, 1_000_000_000_000], ['uec_reward', 10.9, 10], ['uec_reward', null, 0],
        ['external_id', 'remote-w1', null], ['external_id', { a: 1 }, null],
        ['created_at', 'not a date', '2026-11-24T10:00:00.000Z'], ['created_at', '2999-01-01T00:00:00Z', '2026-11-24T10:00:00.000Z'],
        ['created_at', '0001-01-01T00:00:00Z', '2026-11-24T10:00:00.000Z'], ['created_at', 1700000000, '2026-11-24T10:00:00.000Z'], ['created_at', `2026-11-01${' '.repeat(100)}`, '2026-11-24T10:00:00.000Z'],
    ])('%s sent as %j lands as %j', async (field, sent, stored) => {
        await pull({ warrants: [{ ...ADVISORY, [field === 'external_id' ? 'id' : field]: sent }] });
        expect(inserted('warrants')).toHaveLength(1);
        expect(inserted('warrants')[0][field] ?? null).toEqual(stored);
    });

    it('with no subject or no reason left once cleaned, nothing lands; a row that is no object stops nothing after it', async () => {
        await pull({ warrants: [{ ...ADVISORY, target_rsi_handle: '<b></b>' }, { ...ADVISORY, reason: '\u0000' }, { ...ADVISORY, target_rsi_handle: ['a'] }, null, 'x', 7, ADVISORY] });
        expect(inserted('warrants').map((w) => w.target_rsi_handle)).toEqual(['Kestrel']);
    });

    it('the same advisory twice is one: by its own id, and by its words against one stored raw before the rule', async () => {
        h.db.tables.warrants = [{ id: 'w-raw', organization_id: ORG, target_rsi_handle: 'Kestrel', reason: '<b>Fired</b>  on a hauler', external_id: null, source_feed_id: null }];
        const r = await pull({ warrants: [{ ...ADVISORY, id: undefined }] });
        expect(inserted('warrants')).toEqual([]);
        expect(lines(r)).toContain('1 duplicate warrant(s) skipped');

        h.db.tables.warrants = [{ id: 'w-2', organization_id: ORG, target_rsi_handle: 'Kestrel', reason: 'Reworded here', external_id: WID, source_feed_id: FEED }];
        await pull({ warrants: [ADVISORY] });
        expect(inserted('warrants')).toEqual([]);
    });
});

describe('an advisory that could not be checked, and one the database refuses', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const OTHER = { ...ADVISORY, id: '88888888-8888-4888-8888-888888888888', target_rsi_handle: 'Hawk' };
    const stored = () => (h.db.tables.warrants ?? []).map((w) => w.target_rsi_handle);
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const refuse = (verb: 'select' | 'insert', code: string) => h.db.failNext.push({ table: 'warrants', verb, error: { code, message: 'refused' } });
    // A pull not forced, from a partner that answers only what is newer than the instant it is asked from, as a real one does.
    const next = async () => await intel.syncTrustedFeeds(1, false, ORG) as { totalWarrants: number; feedResults: { status: string; message: string }[] };
    const failedLine = (r: { feedResults: { status: string; message: string }[] }) => r.feedResults.find((l) => l.message.includes('1 warrant(s) failed to import'));
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.warrants = [];
        h.partner = (url) => ({ warrants: [ADVISORY, OTHER].filter((w) => w.created_at > (new URL(url).searchParams.get('since') ?? '')) });
    });

    it('a duplicate read that failed: it does not come in, the cursor stays, and the next pull takes it, once', async () => {
        refuse('select', '57014');
        const first = await next();
        expect(stored()).toEqual(['Hawk']);
        expect(first.totalWarrants).toBe(1);
        expect(failedLine(first)).toMatchObject({ status: 'warning' });
        expect(failedLine(first)?.message).toContain('1 new warrant(s)');
        expect(lines(first)).toContain('could not be checked against ours');
        expect(cursor()).toBe(CURSOR);

        const second = await next();
        expect(h.urls.map((u) => new URL(u).searchParams.get('since'))).toEqual([CURSOR, CURSOR]);
        expect(stored()).toEqual(['Hawk', 'Kestrel']);
        expect(lines(second)).toContain('1 new warrant(s), 1 duplicate warrant(s) skipped');
        expect(lines(second)).not.toContain('could not be checked');
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });

    it('when nothing at all could be checked, nothing lands, nothing is counted as new, and one feed\'s pull says it failed', async () => {
        refuse('select', '57014');
        refuse('select', '57014');
        const first = await next();
        expect(stored()).toEqual([]);
        expect(first.totalWarrants).toBe(0);
        expect(lines(first)).toContain('2 warrant(s) failed to import');
        expect(lines(first)).not.toContain('new warrant(s)');
        expect(cursor()).toBe(CURSOR);

        refuse('select', '57014');
        expect((await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 })).outcome).toBe('failed');
        expect((await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 })).outcome).toBe('ok');
        expect(stored().sort()).toEqual(['Hawk', 'Kestrel']);
    });

    it('an insert the database refuses is failed, never new, and never holds the cursor', async () => {
        refuse('insert', '23514');
        const first = await next();
        expect(stored()).toEqual(['Hawk']);
        expect(first.totalWarrants).toBe(1);
        expect(failedLine(first)).toMatchObject({ status: 'warning' });
        expect(failedLine(first)?.message).toContain('1 new warrant(s)');
        expect(lines(first)).not.toContain('could not be checked');
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');

        const second = await next();
        expect(new URL(h.urls[1]).searchParams.get('since')).toBe('2026-11-24T10:00:00.000Z');
        expect(second.totalWarrants).toBe(0);
        expect(stored()).toEqual(['Hawk']);
    });
});

const REPORT = { id: 'remote-1', target_id: 'Kestrel', summary: 'Seen at Yela', threat_level: 'High', subject_type: 'Person', classification_level: 0, tags: ['pirate'], created_at: '2026-11-01T00:00:00Z' };

describe('a record retracted because its caveats could not be carried holds the cursor', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const CAVEATED = { ...REPORT, limiting_markers: ['NOFORN'] };
    const BULLETIN = { title: 'Pirates at Yela', body: 'Stay clear', classification_level: 0, limiting_markers: ['NOFORN'], created_at: '2026-11-01T00:00:00Z' };
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.security_limiting_markers = [{ id: 7, organization_id: ORG, code: 'NOFORN' }];
        // A partner that answers only what is newer than the instant it is asked from, as a real one does.
        h.partner = (url) => (CAVEATED.created_at > (new URL(url).searchParams.get('since') ?? '') ? { reports: [CAVEATED], bulletins: [BULLETIN] } : {});
    });

    it('a report and a bulletin retracted on a failed marker read: the cursor stays, the pull failed, and the next pull imports them', async () => {
        h.db.failNext.push({ table: 'security_limiting_markers', verb: 'select', error: { code: '57014', message: 'refused' } });
        h.db.failNext.push({ table: 'security_limiting_markers', verb: 'select', error: { code: '57014', message: 'refused' } });
        const first = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(first.outcome).toBe('failed');
        expect(h.db.tables.intel_reports ?? []).toEqual([]);
        expect(h.db.tables.intel_bulletins ?? []).toEqual([]);
        expect(cursor()).toBe(CURSOR);
        expect(first.feedResults.map((l) => l.message).join(' | ')).toContain('caveats could not be carried');
        expect(first.feedResults.map((l) => l.message)).not.toContain(intel.FEED_TAKEN_BACK_WORDS);

        const second = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(h.urls.map((u) => new URL(u).searchParams.get('since'))).toEqual([CURSOR, CURSOR]);
        expect(second.outcome).toBe('ok');
        expect((h.db.tables.intel_reports ?? []).map((r) => r.external_id)).toEqual(['remote-1']);
        expect((h.db.tables.intel_bulletins ?? []).map((b) => b.title)).toEqual(['Pirates at Yela']);
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });
});

// A retraction whose delete fails leaves the copy sealed; it is said in its own words, the cursor holds, and the next pull takes
// the sealed copy back and imports the record once, with its caveats.
describe('a retraction whose delete failed', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const SEALED = 2147483647;
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const CAVEATED = { ...REPORT, limiting_markers: ['NOFORN'] };
    const BULLETIN = { title: 'Pirates at Yela', body: 'Stay clear', classification_level: 0, limiting_markers: ['NOFORN'], created_at: '2026-11-01T00:00:00Z' };
    const fail = (table: string, verb: 'select' | 'insert' | 'delete') => h.db.failNext.push({ table, verb, error: { code: '57014', message: 'zq7 canceling statement' } });
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.security_limiting_markers = [{ id: 7, organization_id: ORG, code: 'NOFORN' }];
        h.partner = (url) => (CAVEATED.created_at > (new URL(url).searchParams.get('since') ?? '') ? { reports: [CAVEATED], bulletins: [BULLETIN] } : {});
    });

    it('the copy stays sealed and is said so, the cursor holds, and the next pull takes it back and imports the record once with its markers', async () => {
        fail('intel_report_limiting_markers', 'insert');
        fail('intel_bulletin_limiting_markers', 'insert');
        // The retraction's delete fails (the pull's own take-back of earlier copies, before it, answers).
        h.onWrite = (t, verb) => { if (verb === 'insert' && (t === 'intel_reports' || t === 'intel_bulletins')) fail(t, 'delete'); };
        const first = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(first.outcome).toBe('failed');
        expect((h.db.tables.intel_reports ?? []).map((r) => r.classification_level)).toEqual([SEALED]);
        expect((h.db.tables.intel_bulletins ?? []).map((b) => b.classification_level)).toEqual([SEALED]);
        const said = first.feedResults.map((l) => l.message).join(' | ');
        expect(said).toContain('its copy could not be taken back. It stays sealed and out of sight, and the next pull takes it back and tries again.');
        expect(said).not.toContain('so it did not come in');
        expect(said).not.toContain('zq7');
        expect(cursor()).toBe(CURSOR);

        h.onWrite = null;
        const second = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(h.urls.map((u) => new URL(u).searchParams.get('since'))).toEqual([CURSOR, CURSOR]);
        expect(second.outcome).toBe('ok');
        const reports = h.db.tables.intel_reports ?? [];
        expect(reports.map((r) => [r.external_id, r.classification_level])).toEqual([['remote-1', 0]]);
        expect((h.db.tables.intel_report_limiting_markers ?? []).map((l) => [l.report_id, l.marker_id])).toEqual([[reports[0].id, 7]]);
        const bulletins = h.db.tables.intel_bulletins ?? [];
        expect(bulletins.map((b) => [b.title, b.classification_level])).toEqual([['Pirates at Yela', 0]]);
        expect((h.db.tables.intel_bulletin_limiting_markers ?? []).map((l) => [l.bulletin_id, l.marker_id])).toEqual([[bulletins[0].id, 7]]);
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });

    it('a take-back that fails on the next pull (its first step and the record\'s own) skips the record and holds the cursor again', async () => {
        h.db.tables.intel_reports = [{ id: 'sealed-1', organization_id: ORG, target_id: 'Kestrel', summary: 'Seen at Yela', external_id: 'remote-1', source_feed_id: FEED, classification_level: SEALED }];
        h.partner = () => ({ reports: [CAVEATED] });
        fail('intel_reports', 'delete');
        fail('intel_reports', 'delete');
        const r = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(r.outcome).toBe('failed');
        expect((h.db.tables.intel_reports ?? []).map((x) => x.id)).toEqual(['sealed-1']);
        expect(cursor()).toBe(CURSOR);
    });

    it('an unsealed copy, or a sealed one that is not this feed\'s, is a duplicate and is never taken back', async () => {
        h.db.tables.intel_reports = [
            { id: 'open-1', organization_id: ORG, target_id: 'Kestrel', summary: 'Seen at Yela', external_id: 'remote-1', source_feed_id: FEED, classification_level: 0 },
            { id: 'local-1', organization_id: ORG, target_id: 'Kestrel', summary: 'Seen at Yela', external_id: 'x', source_feed_id: null, classification_level: SEALED },
        ];
        h.partner = () => ({ reports: [CAVEATED] });
        await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect((h.db.tables.intel_reports ?? []).map((x) => x.id)).toEqual(['open-1', 'local-1']);
    });
});

// Two pulls of one feed at once. A copy this pull wrote sealed that the other pull took back before the unseal: the unseal
// answers no row, so the record is not counted, the cursor stays and the retraction is said; the next pull imports it.
describe('a sealed copy taken back by another pull before its unseal', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const SEALED = 2147483647;
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const CAVEATED = { ...REPORT, limiting_markers: ['NOFORN'] };
    const BULLETIN = { title: 'Pirates at Yela', body: 'Stay clear', classification_level: 0, limiting_markers: ['NOFORN'], created_at: '2026-11-01T00:00:00Z' };
    const RETRACTED = 'A record\'s caveats could not be carried, so it did not come in. The next pull tries it again.';
    /** The other pull's take-back: this feed's sealed copies are gone as this pull's unseal is sent. */
    const takenBackOn = (table: string) => {
        h.onWrite = (t, verb, arg) => {
            if (t === table && verb === 'update' && (arg as Row).classification_level !== SEALED) {
                h.db.tables[t] = (h.db.tables[t] ?? []).filter((r) => r.classification_level !== SEALED);
            }
        };
    };
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.security_limiting_markers = [{ id: 7, organization_id: ORG, code: 'NOFORN' }];
        resetRealtimeCapture();
    });

    it.each([
        ['a report', 'intel_reports', { reports: [CAVEATED] }, 'reports', 'new report'],
        ['a bulletin', 'intel_bulletins', { bulletins: [BULLETIN] }, 'bulletins', 'new bulletin'],
    ] as const)('%s: not counted, the cursor held, said as taken back (never as caveats not carried); the next pull imports it once', async (_n, table, offered, tally, newWords) => {
        h.partner = () => offered;
        takenBackOn(table);
        const first = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(first.outcome).toBe('failed');
        expect(first[tally]).toBe(0);
        expect(h.db.tables[table] ?? []).toEqual([]);
        expect(cursor()).toBe(CURSOR);
        const said = first.feedResults.map((l) => l.message);
        // Its own reason, not the caveats line (they were carried).
        expect(said).toContain(intel.FEED_TAKEN_BACK_WORDS);
        expect(said).not.toContain(RETRACTED);
        expect(said.join(' | ')).not.toContain(newWords);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'bulletin_update' || s.event === 'intel_update')).toEqual([]);

        h.onWrite = null;
        const second = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(second.outcome).toBe('ok');
        expect(second[tally]).toBe(1);
        expect((h.db.tables[table] ?? []).map((r) => r.classification_level)).toEqual([0]);
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });

    it('an unseal that lands: counted, unsealed, the cursor moves (as before)', async () => {
        h.partner = () => ({ reports: [CAVEATED], bulletins: [BULLETIN] });
        const r = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(r.outcome).toBe('ok');
        expect([r.reports, r.bulletins]).toEqual([1, 1]);
        expect((h.db.tables.intel_reports ?? []).map((x) => x.classification_level)).toEqual([0]);
        expect((h.db.tables.intel_bulletins ?? []).map((x) => x.classification_level)).toEqual([0]);
        expect(r.feedResults.map((l) => l.message)).not.toContain(RETRACTED);
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });
});

// Every copy this feed left sealed is taken back as a pull starts, before any record is read, so one whose record is skipped or
// no longer offered does not stay sealed for good; a take-back that fails holds the cursor and is said.
describe('copies an earlier pull left sealed', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const SEALED = 2147483647;
    const OTHER_FEED = 'f0000000-0000-4000-8000-000000000009';
    const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
    const SEALED_WORDS = 'A record\'s caveats could not be carried and its copy could not be taken back. It stays sealed and out of sight, and the next pull takes it back and tries again.';
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const report = (id: string, over: Row): Row => ({ id, organization_id: ORG, target_id: 'Kestrel', summary: 'Seen at Yela', external_id: 'remote-1', source_feed_id: FEED, classification_level: SEALED, ...over });
    const bulletin = (id: string, over: Row): Row => ({ id, organization_id: ORG, title: 'Pirates at Yela', body: 'Stay clear', source_feed_id: FEED, classification_level: SEALED, ...over });
    /** Never touched: an unsealed row of this feed, a local sealed row, another feed's sealed row, another org's. */
    const KEPT_REPORTS = [report('open-r', { classification_level: 0 }), report('local-r', { source_feed_id: null }), report('other-feed-r', { source_feed_id: OTHER_FEED }), report('other-org-r', { organization_id: OTHER_ORG })];
    const KEPT_BULLETINS = [bulletin('open-b', { classification_level: 0 }), bulletin('local-b', { source_feed_id: null }), bulletin('other-org-b', { organization_id: OTHER_ORG })];
    const ids = (table: string) => (h.db.tables[table] ?? []).map((r) => r.id);
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.intel_reports = [report('sealed-r', {}), ...KEPT_REPORTS.map((r) => ({ ...r }))];
        h.db.tables.intel_bulletins = [bulletin('sealed-b', {}), ...KEPT_BULLETINS.map((b) => ({ ...b }))];
    });

    it.each([
        ['no longer offered', {}],
        ['offered above the feed\'s ceiling', { reports: [{ ...REPORT, classification_level: 9 }], bulletins: [{ title: 'Pirates at Yela', body: 'Stay clear', classification_level: 9 }] }],
        ['offered unreadable', { reports: [{ ...REPORT, subject_type: 'Ship' }], bulletins: [{ title: 'Pirates at Yela', body: 'Stay clear', classification_level: 'secret' }] }],
    ])('%s: the sealed copies are gone after the pull, and nothing else is touched', async (_n, offered) => {
        h.partner = () => offered;
        const r = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(ids('intel_reports')).toEqual(KEPT_REPORTS.map((x) => x.id));
        expect(ids('intel_bulletins')).toEqual(KEPT_BULLETINS.map((x) => x.id));
        expect(r.feedResults.map((l) => l.message)).not.toContain(SEALED_WORDS);
    });

    it('a take-back that fails: the copy stays, the cursor is held, the pull failed, and the line says so', async () => {
        h.partner = () => ({});
        h.db.failNext.push({ table: 'intel_reports', verb: 'delete', error: { code: '57014', message: 'zq7 canceling statement' } });
        const r = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(r.outcome).toBe('failed');
        expect(ids('intel_reports')).toContain('sealed-r');
        expect(ids('intel_bulletins')).not.toContain('sealed-b');
        expect(cursor()).toBe(CURSOR);
        expect(r.feedResults.map((l) => l.message)).toContain(SEALED_WORDS);
        expect(JSON.stringify(r)).not.toContain('zq7');

        const next = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(next.outcome).toBe('ok');
        expect(ids('intel_reports')).toEqual(KEPT_REPORTS.map((x) => x.id));
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });
});

// A failed duplicate read is not "none"; the record does not come in (a bulletin is not announced again), the cursor stays, the
// pull says so, and the next pull imports it once.
describe('a report or bulletin whose duplicate read failed', () => {
    const CURSOR = '2026-10-01T00:00:00.000Z';
    const cursor = () => h.db.tables.trusted_intel_feeds[0].last_synced_at;
    const WORDS = 'Some records could not be checked against ours and did not come in. They come in on the next pull.';
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = CURSOR;
        h.db.tables.intel_reports = [];
        h.db.tables.intel_bulletins = [];
        resetRealtimeCapture();
    });
    const bulletinSignals = () => capturedRealtimeSignals().filter((s) => s.event === 'bulletin_update');

    it.each([
        ['the report read by its id', { reports: [REPORT] }, 'intel_reports'],
        ['the report read by its words', { reports: [{ ...REPORT, id: undefined }] }, 'intel_reports'],
        ['the bulletin read by its title', { bulletins: [{ title: 'Pirates at Yela', body: 'Stay clear', created_at: '2026-11-01T00:00:00Z' }] }, 'intel_bulletins'],
    ])('%s', async (_n, offered, table) => {
        h.partner = (url) => ('2026-11-01T00:00:00Z' > (new URL(url).searchParams.get('since') ?? '') ? offered : {});
        h.db.failNext.push({ table, verb: 'select', error: { code: '57014', message: 'zq7 canceling statement' } });
        const first = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(first.outcome).toBe('failed');
        expect(h.db.tables[table] ?? []).toEqual([]);
        expect(bulletinSignals()).toEqual([]);
        expect(cursor()).toBe(CURSOR);
        expect(first.feedResults.find((l) => l.message === WORDS)).toMatchObject({ status: 'warning' });

        const second = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(second.outcome).toBe('ok');
        expect(h.db.tables[table] ?? []).toHaveLength(1);
        expect(second.feedResults.map((l) => l.message)).not.toContain(WORDS);
        expect(bulletinSignals()).toHaveLength(table === 'intel_bulletins' ? 1 : 0);
        expect(cursor()).toBe('2026-11-24T10:00:00.000Z');
    });
});

describe('an advisory already stored is found by its own id and feed first', () => {
    it('stored under a raw handle with the same id and feed, it is not imported again', async () => {
        h.db.tables.warrants = [{ id: 'w-raw', organization_id: ORG, target_rsi_handle: '<b>KESTREL</b> (old)', reason: 'Something else', external_id: WID, source_feed_id: FEED }];
        const r = await pull({ warrants: [ADVISORY] });
        expect(inserted('warrants')).toEqual([]);
        expect(lines(r)).toContain('1 duplicate warrant(s) skipped');
    });

    it('the same id from another feed is not this copy', async () => {
        h.db.tables.warrants = [{ id: 'w-other', organization_id: ORG, target_rsi_handle: 'Someone', reason: 'Something else', external_id: WID, source_feed_id: 'f0000000-0000-4000-8000-000000000009' }];
        await pull({ warrants: [ADVISORY] });
        expect(inserted('warrants')).toHaveLength(1);
    });

    it('a failing id read imports nothing and holds the cursor', async () => {
        h.db.tables.trusted_intel_feeds[0].last_synced_at = '2026-10-01T00:00:00.000Z';
        h.db.tables.warrants = [];
        h.db.failNext.push({ table: 'warrants', verb: 'select', error: { code: '57014', message: 'refused' } });
        const r = await intel.syncTrustedFeed(ORG, FEED, { adminId: 1 });
        expect(inserted('warrants')).toEqual([]);
        expect(r.outcome).toBe('failed');
        expect(h.db.tables.trusted_intel_feeds[0].last_synced_at).toBe('2026-10-01T00:00:00.000Z');
    });
});

describe("a partner's report: its own raw fields", () => {
    it('a well-formed one lands as it was sent', async () => {
        await pull({ reports: [REPORT] });
        expect(inserted('intel_reports')).toEqual([expect.objectContaining({
            target_id: 'Kestrel', subject_type: 'Person', threat_level: 'High', tags: ['pirate'], summary: 'Seen at Yela',
            created_at: '2026-11-01T00:00:00.000Z', external_id: 'remote-1', classification_level: 0, origin: 'ext',
        })]);
    });

    it.each([
        ['threat_level', 'Apocalyptic', 'None'], ['threat_level', undefined, 'None'], ['threat_level', { a: 1 }, 'None'],
        ['tags', 'pirate', []], ['tags', [1, null, { a: 1 }, '  ', '<b>pirate</b>', 'pirate', 'a\nb'], ['pirate', 'a b']], ['tags', ['x'.repeat(500)], ['x'.repeat(50)]],
        ['created_at', '2999-01-01T00:00:00Z', '2026-11-24T10:00:00.000Z'], ['created_at', 'x', '2026-11-24T10:00:00.000Z'],
        ['id', 'y'.repeat(5000), null], ['id', { a: 1 }, null], ['id', 42, '42'],
    ])('%s sent as %j lands as %j', async (field, sent, stored) => {
        await pull({ reports: [{ ...REPORT, [field]: sent }] });
        expect(inserted('intel_reports')).toHaveLength(1);
        expect(inserted('intel_reports')[0][field === 'id' ? 'external_id' : field] ?? null).toEqual(stored);
    });

    it('25 tags at most', () => {
        expect(feedTagsOf(Array.from({ length: 4000 }, (_, i) => `t${i}`))).toHaveLength(25);
    });

    it.each([
        ['a level nobody can read', { classification_level: 'secret' }], ['a negative level', { classification_level: -1 }], ['half a level', { classification_level: 1.5 }],
        ['a list for a level', { classification_level: [0] }], ['true for a level', { classification_level: true }],
        ['an unknown subject type', { subject_type: 'Ship' }], ['no subject type', { subject_type: null }],
        ['no subject once cleaned', { target_id: '<i></i>' }], ['no words once cleaned', { summary: '\u0000<b></b>' }],
    ])('%s: the report does not come in, and the pull says one failed', async (_n, over) => {
        const r = await pull({ reports: [{ ...REPORT, ...over }, { ...REPORT, id: 'remote-2', summary: 'Second' }] });
        expect(inserted('intel_reports').map((x) => x.summary)).toEqual(['Second']);
        expect(lines(r)).toContain('1 report(s) failed to import');
    });
});

describe("a partner's bulletin: its own raw fields", () => {
    it('an unknown severity is Medium, a broken date is now, and a level nobody can read does not come in', async () => {
        await pull({ bulletins: [
            { title: 'A', body: 'b', threat_level: BIG, created_at: 'never' }, { title: 'B', body: 'b', threat_level: 'hostile', created_at: '2026-11-01T00:00:00Z' },
            { title: 'C', body: 'b', classification_level: 'secret' }, { title: 'D', body: 'b', classification_level: -1 },
        ] });
        expect(inserted('intel_bulletins').map((b) => [b.title, b.threat_level, b.created_at])).toEqual([
            ['A', 'Medium', '2026-11-24T10:00:00.000Z'], ['B', 'hostile', '2026-11-01T00:00:00.000Z'],
        ]);
    });

    it('a title or body that cleans to nothing is neither inserted nor announced, and the pull says it was skipped', async () => {
        resetRealtimeCapture();
        const r = await pull({ bulletins: [{ title: '<b></b>', body: 'Pirates at Yela' }, { title: 'Pirates at Yela', body: '<i> </i><br>' }, { title: '\u0000', body: 'x' }] });
        expect(inserted('intel_bulletins')).toEqual([]);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'bulletin_update')).toEqual([]);
        expect(lines(r)).toContain('3 empty bulletin(s) skipped');

        resetRealtimeCapture();
        await pull({ bulletins: [{ title: '<b>Pirates</b> at Yela', body: 'Two <i>Cutlasses</i>' }] });
        expect(inserted('intel_bulletins').map((b) => [b.title, b.body])).toEqual([['Pirates at Yela', 'Two Cutlasses']]);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'bulletin_update')).toHaveLength(1);
    });
});

describe('the shapes', () => {
    it('a level: none is 0, whole and not negative is itself (the ceiling decides it), anything else is nothing', () => {
        expect([undefined, null, 0, 3, '3', 9].map(feedLevelOf)).toEqual([0, 0, 0, 3, 3, 9]);
        for (const bad of ['', 'x', '-1', '1.5', -1, 1.5, NaN, Infinity, [], {}, true, '1e3']) expect(feedLevelOf(bad), JSON.stringify(bad)).toBeNull();
    });
    it('an instant and an id', () => {
        expect(feedInstantOf('2026-11-01', NOW)).toBe('2026-11-01T00:00:00.000Z');
        expect(feedInstantOf(undefined, NOW)).toBe('2026-11-24T10:00:00.000Z');
        expect([feedExternalIdOf(' a\nb '), feedExternalIdOf(''), feedExternalIdOf('z'.repeat(101)), feedExternalIdOf(null)]).toEqual(['a b', null, null, null]);
    });
});

describe('a partner sending back the words of a record already here', () => {
    const REPORT = { id: WID, target_id: 'Kestrel', subject_type: 'Person', threat_level: 'Low', summary: 'Seen at Lorville', classification_level: 0, created_at: '2026-11-01T00:00:00Z' };
    const held = (over: Row): Row => ({
        id: 'r-1', organization_id: ORG, target_id: 'Kestrel', summary: 'Seen at Lorville', external_id: null, source_feed_id: null, external_author: null,
        classification_level: 0, origin: 'ext', created_by_id: null, source_organization_id: null, ...over,
    });
    it.each([
        ['a member\'s own', { origin: 'local', created_by_id: 7 }],
        ['a member\'s own from before v16', { origin: 'v15', created_by_id: 7 }],
        ['our own, its member gone since', { origin: 'local' }],
        ['one another org shared with us', { source_organization_id: '22222222-2222-4222-8222-222222222222' }],
        ['one another feed brought', { source_feed_id: 'f0000000-0000-4000-8000-000000000009' }],
    ])('%s keeps its source: it is a duplicate, and nothing on it changes', async (_what, over) => {
        const row = held(over);
        h.db.tables.intel_reports = [structuredClone(row)];
        const r = await pull({ reports: [REPORT] });
        expect(h.db.tables.intel_reports).toEqual([row]);
        expect(lines(r)).toContain('duplicate');
        expect(lines(r)).not.toContain('linked');
    });
    it('an imported copy that names no source takes this one', async () => {
        h.db.tables.intel_reports = [held({})];
        const r = await pull({ reports: [REPORT] });
        expect(h.db.tables.intel_reports).toEqual([held({ external_id: WID, source_feed_id: FEED, external_author: 'Hawks feed' })]);
        expect(lines(r)).toContain('1 existing report(s) linked');
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Migration 024 holds a bulletin's window to 0.10080 minutes (CHECK intel_bulletins_duration_window). Every
// CURRENT writer of intel_bulletins.duration_minutes stays inside it.
//   - the raise (lib/db/intelBulletins.ts) refuses a window outside it in words (tests/intelBulletinWrites.test.ts);
//   - the partner-feed import clamps a partner's window into 1 minute to 7 days (never the indefinite 0; a missing,
//     zero or broken one is v15's 24 hours);
//   - an ally copy carries its source's window, which the two above already hold.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, fetchBody: '' }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrfGuard.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    return { ...real, safeShardFetch: vi.fn(async () => ({ status: 200, body: h.fetchBody })) };
});
vi.mock('../lib/crypto.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    return { ...real, decryptSecret: (v: string) => v, encryptSecret: (v: string) => v };
});

const intel = await import('../lib/db/intel');
const { isBulletinWindow, feedBulletinWindowOf, feedBulletinExpiryOf, BULLETIN_WINDOW_MAX_MINUTES, BULLETIN_WINDOW_REFUSED } = await import('../lib/intelVocab');

const ORG = '11111111-1111-4111-8111-111111111111';
const inserted = (): Row[] => h.db.calls.filter((c) => c.verb === 'insert' && c.table === 'intel_bulletins').flatMap((c) => c.inserted ?? []);

beforeEach(() => { h.db.reset(); });

describe('the window rule', () => {
    it('0 to 10080 whole minutes is a window; anything else is not', () => {
        expect(BULLETIN_WINDOW_MAX_MINUTES).toBe(10080);
        expect([0, 1, 15, 240, 10080].every(isBulletinWindow)).toBe(true);
        expect([-1, 10081, 99999, 1.5, Number.NaN, '60', null, undefined].some(isBulletinWindow)).toBe(false);
    });
    it('a partner\'s window is clamped into 1 to 10080, a missing or zero one is 24 hours', () => {
        expect([feedBulletinWindowOf(99999), feedBulletinWindowOf(10081), feedBulletinWindowOf(-5)]).toEqual([10080, 10080, 1440]);
        expect([feedBulletinWindowOf(0), feedBulletinWindowOf(undefined), feedBulletinWindowOf('x'), feedBulletinWindowOf(null)]).toEqual([1440, 1440, 1440, 1440]);
        expect([feedBulletinWindowOf(30), feedBulletinWindowOf('120'), feedBulletinWindowOf(0.4)]).toEqual([30, 120, 1]);
    });
    it('a partner\'s expiry never runs past now + its window (a pinned v15 bulletin is not pinned here)', () => {
        const now = Date.parse('2026-10-13T12:00:00Z');
        expect(feedBulletinExpiryOf('9999-12-31T23:59:59Z', 1440, now)).toBe('2026-10-14T12:00:00.000Z');
        expect(feedBulletinExpiryOf('2026-10-13T13:00:00Z', 1440, now)).toBe('2026-10-13T13:00:00.000Z');
        expect([feedBulletinExpiryOf(undefined, 120, now), feedBulletinExpiryOf('soon', 120, now), feedBulletinExpiryOf(42, 120, now)])
            .toEqual(['2026-10-13T14:00:00.000Z', '2026-10-13T14:00:00.000Z', '2026-10-13T14:00:00.000Z']);
    });
});

describe('the partner-feed import clamps a partner\'s window', () => {
    it('writes every imported bulletin inside 1..10080', async () => {
        h.db.tables.trusted_intel_feeds = [{
            id: 'f0000000-0000-4000-8000-000000000002', organization_id: ORG, label: 'Outside feed', url: 'https://example.com/feed',
            api_key: 'enc:partner', last_synced_at: null, created_at: '2026-01-01T00:00:00Z', sync_reports: false, sync_warrants: false,
            sync_bulletins: true, inbound_max_clearance: 5,
        }];
        h.fetchBody = JSON.stringify({
            reports: [], warrants: [],
            bulletins: [
                { title: 'Too long', body: 'b', duration_minutes: 99999, expires_at: '2026-12-01T00:00:00Z' },
                { title: 'Indefinite there', body: 'b', duration_minutes: 0, expires_at: '9999-12-31T23:59:59Z' },
                { title: 'Negative', body: 'b', duration_minutes: -30 },
                { title: 'Ordinary', body: 'b', duration_minutes: 120 },
            ],
        });
        await intel.syncTrustedFeeds(1, true, ORG);
        const windows = Object.fromEntries(inserted().map((r) => [r.title, r.duration_minutes]));
        expect(windows).toEqual({ 'Too long': 10080, 'Indefinite there': 1440, Negative: 1440, Ordinary: 120 });
        // Every expiry inside now + its window: the pinned one ends in 24 hours, never in 9999.
        const after = Date.now();
        for (const r of inserted()) {
            expect(Date.parse(String(r.expires_at)), String(r.title)).toBeLessThanOrEqual(after + Number(r.duration_minutes) * 60_000);
        }
        expect(Date.parse(String(inserted().find((r) => r.title === 'Indefinite there')?.expires_at))).toBeLessThan(Date.parse('2030-01-01T00:00:00Z'));
    });
});

// The feed's live "new bulletin" word makes every intel:view socket toast, so a sync says it only when it brought an
// UNRESTRICTED bulletin (level 0, no caveat carried); a classified or caveated arrival is a plain list refresh (a member is
// never told that something they cannot read exists).
describe('a partner\'s classified bulletin arrives on the list alone', () => {
    const feed = {
        id: 'f0000000-0000-4000-8000-000000000003', organization_id: ORG, label: 'Outside feed', url: 'https://example.com/feed',
        api_key: 'enc:partner', last_synced_at: null, created_at: '2026-01-01T00:00:00Z', sync_reports: false, sync_warrants: false,
        sync_bulletins: true, inbound_max_clearance: 5,
    };
    const updates = () => h.db.emits.filter((e) => e.event === 'bulletin_update').map((e) => e.payload);

    it('only classified or caveated arrivals: a refresh with no toast word; an unrestricted one: the toast word', async () => {
        h.db.tables.trusted_intel_feeds = [feed];
        h.db.tables.security_limiting_markers = [{ id: 7, organization_id: ORG, code: 'NOFORN', name: 'NOFORN', sync_restricted: false }];
        h.fetchBody = JSON.stringify({
            reports: [], warrants: [],
            bulletins: [
                { title: 'Classified', body: 'b', duration_minutes: 60, classification_level: 2 },
                { title: 'Caveated', body: 'b', duration_minutes: 60, limiting_markers: ['NOFORN'] },
            ],
        });
        await intel.syncTrustedFeeds(1, true, ORG);
        expect(inserted().map((r) => r.title).sort()).toEqual(['Caveated', 'Classified']);
        expect(updates()).toEqual([{}]);

        h.fetchBody = JSON.stringify({ reports: [], warrants: [], bulletins: [{ title: 'Open', body: 'b', duration_minutes: 60 }] });
        await intel.syncTrustedFeeds(1, true, ORG);
        expect(updates()).toEqual([{}, { kind: 'raised' }]); // broadcastToOrg shapes the writer's word (lib/intelRealtime.ts)
    });
});

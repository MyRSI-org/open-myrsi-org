import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// What a feed import writes, so the reads can tell a partner's item from the org's own.
//
//   - A report a feed imports is a partner's, `origin: 'ext'`. 024 defaults the column to 'local' (our own), and every
//     blocked-source rule, the Index's SQL and the assessment's own-versus-foreign split key on 'ext': written as local,
//     a blocked feed's report was shown to everyone and counted as one of our members' reports.
//   - A bulletin a feed imports names no source org. intel_bulletins.source_organization_id is a key onto organizations,
//     and 024 keeps a feed's partner as a plain id on purpose (a feed keeps naming a partner that has left the platform):
//     copied there, every bulletin from a departed partner's feed failed to insert and the partner's org could not be
//     deleted. The import carries its feed's label, which is what the read keys a block on (bulletinsBlockedTree, proved
//     in tests/intelReadsReview.test.ts).
//   - Sec 7 (the SQL half, latent): 024's intel_index_page passes an advisory its issuer reads whatever its level, and the
//     import names the syncing member as the issuer. That is latent only while the import writes an advisory at level 0
//     with no caveats, which this pins: an import that carried a level or a caveat would need the follow-up migration first.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, fetchBody: '' }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    // The import matches a handle with ilike (escaped, so exact here); the places fake models eq, which is the same answer
    // for these exact-case inputs.
    const client = h.db.client as { from: (t: string) => Record<string, unknown> };
    const from = client.from.bind(client);
    return {
        supabase: {
            ...client,
            from: (t: string) => {
                const q = from(t);
                q.ilike = (col: string, v: string) => (q.eq as (c: string, x: unknown) => unknown)(col, v);
                return q;
            },
        },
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

const ORG = '11111111-1111-4111-8111-111111111111';
const PARTNER = '22222222-2222-4222-8222-222222222222';
const inserted = (table: string): Row[] => h.db.calls.filter((c) => c.verb === 'insert' && c.table === table).flatMap((c) => c.inserted ?? []);
const feed = (partner: string | null): Row => ({
    id: 'f0000000-0000-4000-8000-000000000003', organization_id: ORG, label: 'Hawks feed', url: 'https://example.com/hawks',
    api_key: 'enc:partner', last_synced_at: null, created_at: '2026-01-01T00:00:00Z', sync_reports: true, sync_warrants: true,
    sync_bulletins: true, inbound_max_clearance: 5, partner_organization_id: partner,
});

beforeEach(() => {
    h.db.reset();
    h.fetchBody = JSON.stringify({
        reports: [{ id: 'remote-1', target_id: 'Kestrel', summary: 'Seen at Yela', threat_level: 'High', subject_type: 'Person', classification_level: 0 }],
        warrants: [{ id: 'remote-w1', target_rsi_handle: 'Kestrel', reason: 'Fired on a hauler', action: 'High Caution', status: 'Active', classification_level: 5, limiting_markers: ['NOFORN'] }],
        bulletins: [{ title: 'Pirates at Yela', body: 'b', duration_minutes: 120 }],
    });
});

describe('a feed import writes a partner\'s items as a partner\'s', () => {
    it('A report is written ext (from the feed, no author)', async () => {
        h.db.tables.trusted_intel_feeds = [feed(null)];
        await intel.syncTrustedFeeds(1, true, ORG);
        expect(inserted('intel_reports').map((r) => [r.summary, r.origin, r.source_feed_id, r.created_by_id])).toEqual([['Seen at Yela', 'ext', 'f0000000-0000-4000-8000-000000000003', null]]);
    });

    it('A bulletin from a feed that names a partner org names no source org; it carries the feed\'s label', async () => {
        h.db.tables.trusted_intel_feeds = [feed(PARTNER)];
        await intel.syncTrustedFeeds(1, true, ORG);
        expect(inserted('intel_bulletins').map((r) => [r.title, r.source_organization_id ?? null, r.source_organization_name, r.created_by_id ?? null]))
            .toEqual([['Pirates at Yela', null, 'Hawks feed', null]]);
    });

    it('Sec 7: an advisory lands at level 0 with no caveats, whatever the partner sent', async () => {
        h.db.tables.trusted_intel_feeds = [feed(null)];
        await intel.syncTrustedFeeds(1, true, ORG);
        const advisories = inserted('warrants');
        expect(advisories.map((w) => [w.reason, w.classification_level ?? 0, w.issued_by])).toEqual([['Fired on a hauler', 0, 1]]);
        expect(inserted('warrant_limiting_markers')).toEqual([]);
    });
});

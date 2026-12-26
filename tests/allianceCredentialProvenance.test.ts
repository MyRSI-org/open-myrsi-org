// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The console's provenance: which alliance a key was minted for, which feeds a feed
// =============================================================================
// credentialProvenance (lib/db/alliances/provenance.ts) places a key by its stamp or by OUR side's credential column
// (the feed scope's own rule), and a feed by our side's feed column; only pairs our org is a party to count; the partner
// is named by its org's name only, a partner that left by none. Strict: a failed read throws, so the list is never drawn
// with a key it could not place shown as a manual one. listApiKeys and readFeeds carry it.

const h = vi.hoisted(() => ({ store: null as unknown as RowStore }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const { credentialProvenance } = await import('../lib/db/alliances/provenance');
const { listApiKeys } = await import('../lib/db/system');
const { readFeeds } = await import('../lib/db/intel/reads/sources');

const US = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const STRANGER = '44444444-4444-4444-8444-444444444444';
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AL = id(100);
const AL_GONE = id(101);
const AL_FOREIGN = id(102);
const K_STAMPED = id(1);
const K_COLUMN = id(2);
const K_MANUAL = id(3);
const K_THEIR_COLUMN = id(4);
const F_OURS = id(11);
const F_MANUAL = id(12);
const F_GONE = id(13);

const pair = (pid: string, a: string, b: string, over: Row = {}): Row => ({
    id: pid, org_a_id: a, org_b_id: b, org_a_api_key_id: null, org_b_api_key_id: null, org_a_feed_id: null, org_b_feed_id: null, ...over,
});

beforeEach(() => {
    h.store = makeRowStore({
        org_alliances: [
            pair(AL, US, THEM, { org_a_api_key_id: K_COLUMN, org_a_feed_id: F_OURS }),
            // Our side is org B here; their (A) column naming one of our keys is not ours to claim.
            pair(AL_GONE, GONE, US, { org_a_api_key_id: K_THEIR_COLUMN, org_b_feed_id: F_GONE }),
            pair(AL_FOREIGN, THEM, STRANGER, { org_a_api_key_id: K_MANUAL }),
        ],
        organizations: [{ id: US, name: 'Crimson Wing' }, { id: THEM, name: 'Azure Lantern' }, { id: STRANGER, name: 'Stranger' }],
        api_keys: [
            { id: K_STAMPED, organization_id: US, label: 'Alliance: Azure', created_at: '2026-10-02', last_used_at: null, revoked_at: null, alliance_id: AL },
            { id: K_COLUMN, organization_id: US, label: 'Alliance: Azure (v15)', created_at: '2026-10-01', last_used_at: null, revoked_at: null, alliance_id: null },
            { id: K_MANUAL, organization_id: US, label: 'By hand', created_at: '2026-09-01', last_used_at: null, revoked_at: null, alliance_id: null },
            { id: K_THEIR_COLUMN, organization_id: US, label: 'Odd', created_at: '2026-08-01', last_used_at: null, revoked_at: null, alliance_id: null },
            { id: id(9), organization_id: THEM, label: 'Theirs', created_at: '2026-10-03', last_used_at: null, revoked_at: null, alliance_id: AL },
        ],
        trusted_intel_feeds: [
            { id: F_OURS, organization_id: US, label: 'Alliance: Azure', url: 'https://azure.myrsi.org/api/query?target=feed', api_key: 'enc:k', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, last_synced_at: null, partner_organization_id: null, created_at: '2026-10-01' },
            { id: F_MANUAL, organization_id: US, label: 'Red Wake', url: 'https://feed.redwake.example', api_key: 'enc:k', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, last_synced_at: null, partner_organization_id: null, created_at: '2026-10-02' },
            { id: F_GONE, organization_id: US, label: 'Alliance: Gone', url: 'https://gone.myrsi.org/api/query?target=feed', api_key: 'enc:k', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, last_synced_at: null, partner_organization_id: null, created_at: '2026-10-03' },
        ],
    });
});

describe('which alliance a key or a feed belongs to', () => {
    it('a key by its stamp or our side\'s column; a manual key, or one only the OTHER side\'s column names, by none', async () => {
        const keys = await listApiKeys(US);
        const by = Object.fromEntries(keys.map((k) => [k.id, k.alliance]));
        expect(by[K_STAMPED]).toEqual({ allianceId: AL, partnerName: 'Azure Lantern' });
        expect(by[K_COLUMN]).toEqual({ allianceId: AL, partnerName: 'Azure Lantern' });
        expect(by[K_MANUAL]).toBeNull();
        expect(by[K_THEIR_COLUMN]).toBeNull();
        expect(keys.map((k) => k.id)).not.toContain(id(9));
    });

    it('a feed by our side\'s feed column, the partner by name, a partner that left by none; a manual feed by none', async () => {
        const { rows } = await readFeeds(US);
        const by = Object.fromEntries(rows.map((f) => [f.id, f.alliance]));
        expect(by[F_OURS]).toEqual({ allianceId: AL, partnerName: 'Azure Lantern' });
        expect(by[F_GONE]).toEqual({ allianceId: AL_GONE, partnerName: null });
        expect(by[F_MANUAL]).toBeNull();
    });

    it('a pair our org is not a party to never names our credential, whatever it holds', async () => {
        const out = await credentialProvenance(US, { keys: [{ id: K_MANUAL, allianceId: AL_FOREIGN }] });
        expect(out.keys.size).toBe(0);
    });

    it('only the partner\'s NAME is read of another org', async () => {
        await listApiKeys(US);
        // Its Branding copy, else the account name or address (lib/db/orgShownName.ts).
        const orgReads = h.store.calls.filter((c) => c.table === 'organizations');
        expect(orgReads.length).toBeGreaterThan(0);
        expect(orgReads.every((c) => c.columns === 'id, name, slug')).toBe(true);
        const copyReads = h.store.calls.filter((c) => c.table === 'org_directory_profiles');
        expect(copyReads.every((c) => c.columns === 'organization_id, display_name')).toBe(true);
    });

    it('strict: a failed read throws, so the list is never drawn with a key it could not place', async () => {
        h.store.fail = (c) => (c.table === 'org_alliances' ? { code: '08006', message: 'connection failure' } : null);
        await expect(listApiKeys(US)).rejects.toThrow();
        await expect(readFeeds(US)).rejects.toThrow();
    });
});

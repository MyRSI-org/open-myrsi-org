// What came from one partner is never given to another, whatever is left to say where it came from.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

const h = vi.hoisted(() => ({ store: null as unknown as RowStore }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
import { makeRowStore } from './fixtures/upliftRowStore';
import { intelFor } from '../lib/link/share';
import { THE_ORG_ID } from '../lib/installation';
import type { CallingPartner } from '../lib/link/partners';

const partner = { id: 'b0000000-0000-4000-8000-0000000000b1', outboundMaxClearance: 5, channels: { reports: true, warrants: true, bulletins: true } } as unknown as CallingPartner;
const at = '2949-01-01T00:00:00.000Z';
const report = (id: string, more: Row = {}): Row => ({ id, organization_id: THE_ORG_ID, created_at: at, accepted_at: at, target_id: id, subject_id: null, subject_type: 'Organization', threat_level: 'High', tags: [], summary: 's', affiliated_org: null, classification_level: 0, source_feed_id: null, created_by_id: null, record_kind: 'report', review_state: 'accepted', request_id: null, external_id: null, origin: 'local', ...more });
const advisory = (id: string, more: Row = {}): Row => ({ id, organization_id: THE_ORG_ID, created_at: at, target_rsi_handle: id, reason: 'r', action: 'Caution', uec_reward: 0, status: 'Active', source_feed_id: null, closed_at: null, classification_level: 0, severity: null, external_id: null, source_label: null, ...more });

beforeEach(() => {
    h.store = makeRowStore({
        settings: [{ organization_id: THE_ORG_ID, key: 'intelSharingConfig', value: { maxShareableClearance: 5 } }],
        security_limiting_markers: [], intel_report_limiting_markers: [], intel_bulletin_limiting_markers: [], warrant_limiting_markers: [], intel_subjects: [], users: [], roles: [], intel_bulletins: [],
        intel_reports: [report('ours', { created_by_id: 7 }), report('from-a-source', { source_feed_id: 'f' }), report('from-one-that-went', { external_id: 'x' }), report('from-one-with-no-ids', { origin: 'ext' })],
        warrants: [advisory('ours'), advisory('from-a-source', { source_feed_id: 'f' }), advisory('from-one-that-went', { external_id: 'e0000000-0000-4000-8000-0000000000e1' }), advisory('from-one-15-named', { source_label: 'Ally' })],
    });
});

describe('what a partner is given', () => {
    it('is ours alone, and not what an earlier partner sent, though its source is gone', async () => {
        const out = await intelFor(partner);
        expect(out.reports.map((r) => r.id)).toEqual(['ours']);
        expect(out.warrants.map((r) => r.id)).toEqual(['ours']);
    });
});

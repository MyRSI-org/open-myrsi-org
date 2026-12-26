import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// Each read here runs over the PostgREST-shaped fake that EVALUATES the query (the clearance filter, the anti-join,
// logic trees), so a row withheld in SQL is proved absent from the answer, never assumed.
//
//   - a decision record is the request board's and a blocked source's record is nobody's, in the search (the
//     review's 3). The v15 dossier (getDossier) went with no caller, the AI read's own feed holding its decision
//     rule (intelAiRead).
// "So long as the data is never spilled or sent to the browser when a user doesn't have access or clearance."
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});

import { searchIntelReports } from '../lib/db/intel';
import { makeIntelReadsFake, subject, record, user, ORG, type Row } from './fixtures/intelReadsFake';

const S = '5ab1ec70-0000-4000-8000-00000000e001';
const FEED = 'feed0000-0000-4000-8000-00000000e001';
const BLOCKED_FEED = { id: 'f1e1e1e1-0000-4000-8000-00000000e001', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'blocked' };

function install(extra: Record<string, Row[]> = {}) {
    const f = makeIntelReadsFake({
        intel_subjects: [subject({ id: S, handle: 'Kestrel' })],
        intel_reports: [],
        intel_report_limiting_markers: [],
        warrants: [],
        warrant_limiting_markers: [],
        warrant_notes: [],
        intel_source_tiers: [],
        trusted_intel_feeds: [{ id: FEED, organization_id: ORG, partner_organization_id: null, label: 'Partner feed' }],
        users: [user(99), user(5)],
        service_requests: [],
        security_limiting_markers: [],
        ...extra,
    });
    h.fake = f.client;
    return f;
}

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const viewer = (permissions: string[], level = 0, markers: number[] = []): Viewer =>
    ({ id: 5, permissions, clearanceLevel: { level }, limitingMarkers: markers.map((id) => ({ id })) });
const MEMBER = viewer(['intel:view', 'alliance:view', 'warrant:view']);
const MANAGER = viewer(['intel:view', 'intel:manage', 'warrant:view']);
const BOARD = viewer(['intel:view', 'warrant:view', 'request:dispatch']);

const reports = () => ({
    intel_reports: [
        record(S, { target_id: 'Kestrel', summary: 'Kestrel PUBLIC-REPORT', threat_level: 'High', created_by_id: 99, created_at: '2026-10-05T10:00:00.000Z' }),
        record(S, { target_id: 'Kestrel', summary: 'Kestrel DECISION-RECORD', record_kind: 'decision', threat_level: 'High', created_by_id: 99, created_at: '2026-10-06T10:00:00.000Z' }),
        record(S, { target_id: 'Kestrel', summary: 'Kestrel BLOCKED-PARTNER-REPORT', origin: 'ext', source_feed_id: FEED, threat_level: 'Critical', created_by_id: null, created_at: '2026-10-07T10:00:00.000Z' }),
    ],
    intel_source_tiers: [BLOCKED_FEED],
});
const summaries = (rows: Array<{ summary: string }>) => rows.map((r) => r.summary.replace('Kestrel ', '')).sort();

describe('a decision record is the board\'s and a blocked source\'s record is nobody\'s, on every v15 read', () => {
    it('the search', async () => {
        install(reports());
        expect(summaries((await searchIntelReports('Kestrel', undefined, ORG, MEMBER)).reports)).toEqual(['PUBLIC-REPORT']);
        expect(summaries((await searchIntelReports('Kestrel', undefined, ORG, BOARD)).reports)).toEqual(['DECISION-RECORD', 'PUBLIC-REPORT']);
        expect(summaries((await searchIntelReports('Kestrel', undefined, ORG, MANAGER)).reports)).toEqual(['PUBLIC-REPORT']);
    });
});

// ── Verify round ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('a blocked feed\'s report the import wrote as local is still hidden on every v15 read', () => {
    // As the import wrote it before this round: no origin (024's default, local), from the feed, no author.
    const asImported = () => ({
        intel_reports: [
            record(S, { target_id: 'Kestrel', summary: 'Kestrel PUBLIC-REPORT', threat_level: 'High', created_by_id: 99, created_at: '2026-10-05T10:00:00.000Z' }),
            record(S, { target_id: 'Kestrel', summary: 'Kestrel IMPORTED-AS-LOCAL', origin: 'local', source_feed_id: FEED, threat_level: 'Critical', created_by_id: null, created_at: '2026-10-07T10:00:00.000Z' }),
            record(S, { target_id: 'Kestrel', summary: 'Kestrel OURS-LINKED', origin: 'local', source_feed_id: FEED, threat_level: 'Low', created_by_id: 99, created_at: '2026-10-06T10:00:00.000Z' }),
        ],
        intel_source_tiers: [BLOCKED_FEED],
    });
    const want = ['OURS-LINKED', 'PUBLIC-REPORT'];
    it('the search, intel:manage included', async () => {
        install(asImported());
        expect(summaries((await searchIntelReports('Kestrel', undefined, ORG, MANAGER)).reports)).toEqual(want);
        install(asImported());
        expect(summaries((await searchIntelReports('Kestrel', undefined, ORG, MEMBER)).reports)).toEqual(want);
    });
});

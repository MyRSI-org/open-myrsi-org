// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// "Received in 30 days" is what the reader clears, through Intelligence's OWN reader
// =============================================================================
// The partner record and the sharing page count their feed's records in 30 days with `countClearedRecords` scoped to our
// feeds from them (`sourceFeedIds`, `createdSince`), accepted, decisions out, the blocked sources' tree. This runs that
// REAL reader over the PostgREST-shaped fake (tests/fixtures/intelReadsFake.ts: the legs, the marker anti-join, the logic
// trees): a record above the reader, under a marker they do not hold, rejected, unverified, a decision, older than the
// window, from another feed, from a blocked feed or another org's is never counted. The alliance readers' own gate (null
// for a reader who does not read Intelligence) is tests/allianceReadsRecords and tests/allianceReadsInbox.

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

import { countClearedRecords } from '../lib/db/intel/reads/records';
import { readBlockedSources } from '../lib/db/intel/reads/common';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, record, ORG, OTHER_ORG } from './fixtures/intelReadsFake';

const FEED = 'feed0000-0000-4000-8000-0000000000f1';
const FEED_TWO = 'feed0000-0000-4000-8000-0000000000f2';
const BLOCKED = 'feed0000-0000-4000-8000-0000000000fb';
const ELSEWHERE = 'feed0000-0000-4000-8000-0000000000fe';
const SINCE = '2026-09-26T12:00:00.000Z';
const RECENT = '2026-10-20T10:00:00.000Z';

const ext = (feed: string, over: Record<string, unknown> = {}) =>
    record(null as unknown as string, { origin: 'ext', source_feed_id: feed, created_by_id: null, created_at: RECENT, review_state: 'accepted', ...over });

function install() {
    const rows = [
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a01' }),
        ext(FEED_TWO, { id: '4ec04d00-0000-4000-8000-000000000a02' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a03', classification_level: 5 }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a04' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a05', review_state: 'rejected' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a06', review_state: 'unverified' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a07', record_kind: 'decision' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a08', created_at: '2026-09-01T10:00:00.000Z' }),
        ext(ELSEWHERE, { id: '4ec04d00-0000-4000-8000-000000000a09' }),
        ext(BLOCKED, { id: '4ec04d00-0000-4000-8000-000000000a0a' }),
        ext(FEED, { id: '4ec04d00-0000-4000-8000-000000000a0b', organization_id: OTHER_ORG }),
    ];
    const f = makeIntelReadsFake({
        intel_subjects: [],
        intel_reports: rows,
        // a04 sits under marker 42.
        intel_report_limiting_markers: [{ report_id: '4ec04d00-0000-4000-8000-000000000a04', marker_id: 42 }],
        warrants: [], warrant_limiting_markers: [], intel_standings: [],
        intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-0000000000fb', organization_id: ORG, partner_organization_id: null, feed_id: BLOCKED, tier: 'blocked' }],
        trusted_intel_feeds: [FEED, FEED_TWO, BLOCKED, ELSEWHERE].map((id) => ({ id, organization_id: ORG, partner_organization_id: null, label: 'Partner' })),
        users: [], intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [],
        intel_standing_changes: [], intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [], platform_locations: [],
    });
    h.fake = f.client;
}

const reader = (level: number, markers: number[] = []) =>
    intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level }, limitingMarkers: markers.map((id) => ({ id })) });
const SCOPE = { sourceFeedIds: [FEED, FEED_TWO, BLOCKED], createdSince: SINCE, states: ['accepted'], noDecisions: true } as const;

describe('received in 30 days, at the reader\'s clearance (the real reader)', () => {
    it('a reader at level 0 with no markers clears only the open, accepted, recent records of our feeds from them', async () => {
        install();
        const blocked = await readBlockedSources(ORG);
        expect(await countClearedRecords(ORG, reader(0), blocked, SCOPE)).toBe(2);
    });

    it('the level and the marker each open their record; nothing else ever counts', async () => {
        install();
        const blocked = await readBlockedSources(ORG);
        expect(await countClearedRecords(ORG, reader(5), blocked, SCOPE)).toBe(3);
        expect(await countClearedRecords(ORG, reader(0, [42]), blocked, SCOPE)).toBe(3);
        expect(await countClearedRecords(ORG, reader(9, [42]), blocked, SCOPE)).toBe(4);
    });

    it('without the window or the feed list the count widens: each scope field is applied', async () => {
        install();
        const blocked = await readBlockedSources(ORG);
        expect(await countClearedRecords(ORG, reader(9, [42]), blocked, { ...SCOPE, createdSince: undefined })).toBe(5);
        expect(await countClearedRecords(ORG, reader(9, [42]), blocked, { ...SCOPE, sourceFeedIds: [...SCOPE.sourceFeedIds, ELSEWHERE] })).toBe(5);
    });
});

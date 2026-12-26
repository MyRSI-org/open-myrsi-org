import { describe, it, expect, vi, beforeEach } from 'vitest';

// Phase 1.1 (CRITICAL) + 1.6 — server-side intel clearance/marker filtering.
//
// Before this fix, the v15 report reads (the search is the one still called) returned EVERY report (full
// above-clearance + above-marker bodies) to anyone holding intel:view; only the
// React client filtered. That content was directly extractable from the raw
// /api/services network response. These tests prove the SERVER now drops:
//   - reports above the viewer's clearance level, and
//   - reports carrying a limiting marker the viewer does not hold (AND-all-markers),
// The v15 dossier's slice gates (reports, affiliates, operations, warrants, the cached summary) went with getDossier, which had no
// caller; some fixture rows below still carry its tables, unread.
//
// The mock supabase echoes fixture rows back through the real safeFetch/mapper
// path, so the assertions exercise the actual filter (viewerCanSeeReport) — not a
// reimplementation. The clearance leg is enforced both in SQL (.or(), a no-op in
// the mock) and in the post-fetch JS filter, so the mock catches the clearance
// drop via the JS leg, and catches the marker drop (which is JS-only).

// --- Shared mock state + fixtures, hoisted so the vi.mock factory can see them ---
// (vi.mock is hoisted to the top of the module, so anything it references must be
// created inside vi.hoisted, not as a plain top-level const.)
const h = vi.hoisted(() => {
    // Fixture report rows (raw DB shape consumed by toHydratedIntelReport).
    // classification_level + the embedded intel_report_limiting_markers join are
    // the fields the server filter reads.
    const ALL_REPORTS = [
        {
            id: '11111111-1111-1111-1111-111111111111',
            target_id: 'TargetGuy',
            subject_type: 'Person',
            threat_level: 'Low',
            tags: [],
            summary: 'PUBLIC-UNCLASSIFIED-BODY',
            evidence_urls: [],
            external_author: null,
            affiliated_org: null,
            created_at: '2026-06-05T10:00:00Z',
            classification_level: 0,
            createdBy: { id: 99, name: 'Author', avatar_url: null, role_id: 2 },
            intel_report_limiting_markers: [],
        },
        {
            id: '22222222-2222-2222-2222-222222222222',
            target_id: 'TargetGuy',
            subject_type: 'Person',
            threat_level: 'High',
            tags: [],
            summary: 'TOP-SECRET-LEVEL-5-BODY',
            evidence_urls: [],
            external_author: null,
            affiliated_org: null,
            created_at: '2026-06-05T09:00:00Z',
            classification_level: 5, // above a level-1 viewer
            createdBy: { id: 99, name: 'Author', avatar_url: null, role_id: 2 },
            intel_report_limiting_markers: [],
        },
        {
            id: '33333333-3333-3333-3333-333333333333',
            target_id: 'TargetGuy',
            subject_type: 'Person',
            threat_level: 'Medium',
            tags: [],
            summary: 'MARKER-RESTRICTED-BODY',
            evidence_urls: [],
            external_author: null,
            affiliated_org: null,
            created_at: '2026-06-05T08:00:00Z',
            classification_level: 0, // clearance OK, but gated by marker #7
            createdBy: { id: 99, name: 'Author', avatar_url: null, role_id: 2 },
            intel_report_limiting_markers: [
                { marker: { id: 7, name: 'NOFORN', code: 'NF', description: '', sync_restricted: false } },
            ],
        },
    ];

    // Fixture operation rows for the getDossier operations-slice gate (Phase 1
    // cross-domain leak fix). Raw DB shape: the dossier ops query selects
    // owner_id / clearance_level / the limiting-marker embed as gate fields plus
    // the client-facing id/name/status/type/description/created_at.
    const ALL_OPS = [
        {
            id: 'aaaaaaaa-0000-0000-0000-000000000001',
            name: 'PUBLIC-OP',
            status: 'Active',
            type: 'Combat',
            description: 'PUBLIC-OP-DESCRIPTION',
            created_at: '2026-06-05T10:00:00Z',
            owner_id: 99,
            clearance_level: 0,
            limiting_markers: [] as Array<{ marker?: { id: number } | null }>,
        },
        {
            id: 'aaaaaaaa-0000-0000-0000-000000000002',
            name: 'CLASSIFIED-OP',
            status: 'Active',
            type: 'Combat',
            description: 'CLASSIFIED-OP-DESCRIPTION',
            created_at: '2026-06-05T09:00:00Z',
            owner_id: 99,
            clearance_level: 5, // above a level-1 viewer
            limiting_markers: [] as Array<{ marker?: { id: number } | null }>,
        },
        {
            id: 'aaaaaaaa-0000-0000-0000-000000000003',
            name: 'MARKED-OP',
            status: 'Active',
            type: 'Combat',
            description: 'MARKED-OP-DESCRIPTION',
            created_at: '2026-06-05T08:00:00Z',
            owner_id: 99,
            clearance_level: 0, // clearance OK, gated by marker #7
            limiting_markers: [{ marker: { id: 7 } }],
        },
    ];

    // Fixture warrant rows for the getDossier warrant-slice perm gate. Raw DB
    // shape (WARRANT_BASE + the issuedBy/claimedBy/feed embeds): free-text
    // reason/notes plus the issuing + claiming staff identity — the content that
    // api/query.ts gates behind 'warrant:view' on every other read path.
    const ALL_WARRANTS = [
        {
            id: 'cccccccc-0000-0000-0000-000000000001',
            created_at: '2026-06-05T10:00:00Z',
            target_rsi_handle: 'TargetGuy',
            reason: 'WARRANT-REASON-FREE-TEXT',
            action: 'Detain',
            uec_reward: 5000,
            status: 'Active',
            issued_by: 99,
            claimed_by: null,
            notes: 'WARRANT-NOTES-FREE-TEXT',
            source_feed_id: null,
            external_id: null,
            issuedBy: { id: 99, name: 'IssuingStaffer', avatar_url: null, role_id: 2 },
            claimedBy: null,
            feed: null,
        },
        {
            id: 'cccccccc-0000-0000-0000-000000000002',
            created_at: '2026-06-05T09:00:00Z',
            target_rsi_handle: 'TargetGuy',
            reason: 'SECOND-WARRANT-REASON',
            action: 'Kill',
            uec_reward: 25000,
            status: 'Claimed',
            issued_by: 99,
            claimed_by: 77,
            notes: 'SECOND-WARRANT-NOTES',
            source_feed_id: null,
            external_id: null,
            issuedBy: { id: 99, name: 'IssuingStaffer', avatar_url: null, role_id: 2 },
            claimedBy: { id: 77, name: 'ClaimingStaffer', avatar_url: null, role_id: 2 },
            feed: null,
        },
    ];

    const state = {
        authorClearanceLevel: null as number | null, // users → clearance_level.level
        // Markers the bulletin author actually HOLDS. An intel:create member could
        // file into a compartment they are not in.
        authorHeldMarkerIds: [] as number[],
        // Every table whose query was ACTUALLY executed (awaited), in order. A
        // builder that getDossier constructs but never awaits must NOT appear —
        // that is how the warrant-slice tests assert minimal hydration.
        queriedTables: [] as string[],
        capturedBulletinInsert: null as Record<string, unknown> | null,
        // The cached AI dossier summary present in dossier_summaries. Default ON so
        // getDossier's summary-gate is exercised; null = no row stored.
        dossierSummary: null as string | null,
        // getDossier target user id. null → no matching user (the existing report
        // tests' behavior: opsQuery short-circuits to []). Set to a number to make
        // the participation-derived operations query run against ALL_OPS.
        targetUserId: null as number | null,
        // Settings returned for the discord intel-channel lookup in
        // notifyDiscordIntelBulletin. null → no channel configured (notify is a
        // no-op). Set to a channel id to exercise the Discord egress embed.
        discordIntelChannelId: null as string | null,
        // Captured create_bulletin egress args (Phase 1 notification leak fix).
        capturedPush: null as { title?: string; body?: string } | null,
        capturedDiscordEmbed: null as { title?: string; description?: string } | null,
        // getDossier subject-type probe result.
        dossierSubjectType: 'Person' as string,
        orgMemberRows: [] as Array<Record<string, unknown>>,
        personAffiliateRows: [] as Array<Record<string, unknown>>,
    };

    // Minimal chainable + thenable Supabase stub. Routes a read by table name and
    // (for intel_reports, which is queried with three different SELECT strings) by
    // the select string. Writes capture the inserted row and echo it back so
    // createIntelBulletin's `.select().single()` resolves.
    function makeBuilder(table: string) {
        let selectStr = '';
        let isInsert = false;
        let insertPayload: Record<string, unknown> | null = null;
        let inIds: unknown[] | null = null;

        const resolveData = (): { data: unknown; error: null } => {
            // Executed-query recorder. resolveData only runs when the caller
            // awaits/`.single()`s the builder, so a query that is BUILT and then
            // discarded (the fixed warrant slice) leaves no trace here.
            state.queriedTables.push(table);

            if (isInsert) {
                if (table === 'intel_bulletins') {
                    state.capturedBulletinInsert = insertPayload;
                    return {
                        data: {
                            id: 'bbbb1111-bbbb-1111-bbbb-111111111111',
                            organization_id: insertPayload?.organization_id,
                            title: insertPayload?.title,
                            body: insertPayload?.body,
                            threat_level: insertPayload?.threat_level,
                            location: insertPayload?.location ?? null,
                            duration_minutes: insertPayload?.duration_minutes,
                            expires_at: insertPayload?.expires_at,
                            classification_level: insertPayload?.classification_level,
                            created_by_id: insertPayload?.created_by_id,
                            created_at: '2026-06-05T12:00:00Z',
                            shared_with_allies: insertPayload?.shared_with_allies ?? false,
                            source_organization_id: null,
                            source_bulletin_id: null,
                            source_organization_name: null,
                        },
                        error: null,
                    };
                }
                return { data: null, error: null };
            }

            if (table === 'users') {
                // createIntelBulletin author clearance lookup.
                //
                // The old shape is kept so nothing else in this file has to change.
                if (selectStr.includes('clearance_level_id')) {
                    return state.authorClearanceLevel === null
                        ? { data: { id: 42, role_id: 1, clearance_level_id: null }, error: null }
                        : { data: { id: 42, role_id: 1, clearance_level_id: 900 }, error: null };
                }
                if (selectStr.includes('clearance_level')) {
                    return state.authorClearanceLevel === null
                        ? { data: null, error: null }
                        : { data: { clearance_level: { level: state.authorClearanceLevel } }, error: null };
                }
                // getDossier targetUser lookup (select('id')). Default null (no
                // matching user → ops query short-circuits, preserving the existing
                // report-filter tests); the ops-slice tests set state.targetUserId.
                return state.targetUserId === null
                    ? { data: null, error: null }
                    : { data: { id: state.targetUserId }, error: null };
            }

            // getActorClearance's two follow-up reads.
            if (table === 'security_clearances') {
                return state.authorClearanceLevel === null
                    ? { data: null, error: null }
                    : { data: { level: state.authorClearanceLevel }, error: null };
            }
            if (table === 'user_limiting_markers') {
                return { data: state.authorHeldMarkerIds.map(id => ({ marker_id: id })), error: null };
            }

            if (table === 'operations') {
                // getDossier participation-derived operations slice (Phase 1 leak fix).
                return { data: ALL_OPS, error: null };
            }

            if (table === 'settings') {
                // notifyDiscordIntelBulletin reads discordConfig/brandingConfig.
                if (state.discordIntelChannelId === null) return { data: [], error: null };
                return {
                    data: [
                        { key: 'discordConfig', value: { intelChannelId: state.discordIntelChannelId } },
                        { key: 'brandingConfig', value: { name: 'TestOrg', iconUrl: '' } },
                    ],
                    error: null,
                };
            }

            if (table === 'intel_reports') {
                // Routing note: the affiliate-source queries now ALSO embed
                // intel_report_limiting_markers (the marker gate), so the full
                // report SELECT is discriminated by its createdBy embed instead.
                if (selectStr.includes('createdBy')) {
                    // The full report SELECT — the path under test.
                    return { data: ALL_REPORTS, error: null };
                }
                if (selectStr.includes('subject_type')) {
                    // getDossier latest-report subject-type probe.
                    return { data: { subject_type: state.dossierSubjectType }, error: null };
                }
                if (selectStr.includes('affiliated_org')) {
                    // getDossier person-branch primary query (affiliates + orgSet).
                    return { data: state.personAffiliateRows, error: null };
                }
                if (selectStr.includes('target_id')) {
                    // getDossier org-branch members query (affiliates).
                    return { data: state.orgMemberRows, error: null };
                }
                return { data: [], error: null };
            }

            if (table === 'security_limiting_markers') {
                // createIntelBulletin/createIntelReport marker org-validation: echo the
                // requested ids back as valid (all markers used here are in-org).
                return { data: (inIds || []).map((id) => ({ id })), error: null };
            }

            if (table === 'warrants') {
                // getDossier warrant slice. This branch did NOT exist before the
                // warrant:view gate was tested; 'warrants' fell through to the
                // empty-array default below, so the dossier's warrants slice was []
                // whether or not the gate ran. With real rows here, an ungated
                // getDossier returns them and the gate tests bite.
                return { data: ALL_WARRANTS, error: null };
            }

            // service_requests / dossier_summaries etc.
            if (table === 'dossier_summaries') {
                // A cached AI summary EXISTS in the table. getDossier must gate the
                // READ: only manage/admin viewers receive it (it is derived over the
                // full, above-clearance dossier). Toggle via state.dossierSummary.
                return state.dossierSummary === null
                    ? { data: null, error: null }
                    : { data: { summary: state.dossierSummary, generated_at: '2026-06-05T11:00:00Z' }, error: null };
            }
            return { data: [], error: null };
        };

        const b: Record<string, unknown> = {};
        const chain = () => b;
        for (const m of ['eq', 'or', 'ilike', 'order', 'limit', 'gt', 'lt', 'lte', 'gte', 'in', 'contains', 'is', 'not']) {
            b[m] = chain;
        }
        b.select = (arg?: string) => { if (typeof arg === 'string') selectStr = arg; return b; };
        b.in = (col: string, vals: unknown[]) => { if (col === 'id') inIds = vals; return b; };
        b.insert = (payload: Record<string, unknown>) => { isInsert = true; insertPayload = payload; return b; };
        b.update = () => b;
        b.delete = () => b;
        b.single = () => Promise.resolve(resolveData());
        b.maybeSingle = () => Promise.resolve(resolveData());
        // Thenable so `await query` (e.g. via safeFetch) resolves to { data, error }.
        b.then = (onF: (v: { data: unknown; error: null }) => unknown, onR?: (e: unknown) => unknown) =>
            Promise.resolve(resolveData()).then(onF, onR);
        return b;
    }

    // Every other case keeps this file's echo stub.
    const v16 = { client: null as null | { from: (t: string) => unknown; rpc: (fn: string, args: Record<string, unknown>) => unknown } };
    const fakeSupabase = {
        from: (table: string) => (v16.client ? v16.client.from(table) : makeBuilder(table)),
        rpc: (fn: string, args: Record<string, unknown>) => {
            if (!v16.client) throw new Error('no v16 fake installed');
            return v16.client.rpc(fn, args);
        },
    };

    // Captures for the create_bulletin handler egress test. These stand in for the
    // staff push fan-out and the Discord channel post so the test can read exactly
    // what title/body each path was asked to send.
    const sendPushToStaff = (payload: { title?: string; body?: string }) => {
        state.capturedPush = { title: payload?.title, body: payload?.body };
        return undefined;
    };
    const sendDiscordChannelMessage = (_channelId: string, message: { embeds?: Array<{ title?: string; description?: string }> }) => {
        const embed = message?.embeds?.[0];
        state.capturedDiscordEmbed = { title: embed?.title, description: embed?.description };
        return Promise.resolve(undefined);
    };

    return { state, fakeSupabase, sendPushToStaff, sendDiscordChannelMessage, v16 };
});

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: h.fakeSupabase,
        // No-op the realtime emit (createIntelBulletin/broadcasts) — irrelevant here.
        broadcastToOrg: () => undefined,
    };
});

// Push fan-out + Discord post are the two egress sinks under test in Fix 2 —
// capture (not network) so the test can assert the title/body each received.
vi.mock('../lib/push', () => ({
    sendPushToStaff: (payload: { title?: string; body?: string }) => h.sendPushToStaff(payload),
    // create_bulletin now fans out by the `intel:view` read permission, not the staff
    // roles. Same capture — this file pins the title/body egress, and
    // tests/actionSiteNotices.test.ts pins the audience.
    sendPushToPermission: (_permission: string, payload: { title?: string; body?: string }) => h.sendPushToStaff(payload),
    sendPushToUsers: () => undefined,
    sendPushToAll: () => undefined,
}));
vi.mock('../lib/discord', () => ({
    sendDiscordChannelMessage: (channelId: string, message: { embeds?: Array<{ title?: string; description?: string }> }) => h.sendDiscordChannelMessage(channelId, message),
}));

const state = h.state;

import {
    searchIntelReports,
} from '../lib/db/intel';
import { readIntelIndex } from '../lib/db/intel/reads/index';
import { readSubjectFile } from '../lib/db/intel/reads/subject';
import { readSubjectRecordsPage } from '../lib/db/intel/reads/records';
import { intelReaderOf, intelBypasses } from '../lib/intelReader';
import { serveFeed, _resetFeedKeyLimit, type FeedGateClient } from '../lib/db/feedGate';
import {
    makeIntelReadsFake, subject as subj, record as rec, advisory as adv, standing as stand, user as usr, ORG as ORG16, NOW,
} from './fixtures/intelReadsFake';

const ORG = 'org-1';

// A low-clearance intel:view viewer: level 1, holds NO markers.
const lowViewer = {
    id: 5,
    permissions: ['intel:view'],
    clearanceLevel: { level: 1 },
    limitingMarkers: [] as Array<{ id: number }>,
};

// Same viewer but holding marker #7 → should now see the marker-restricted report
// (clearance still blocks the level-5 one).
const markerViewer = {
    id: 5,
    permissions: ['intel:view'],
    clearanceLevel: { level: 1 },
    limitingMarkers: [{ id: 7 }],
};

const manageViewer = {
    id: 6,
    permissions: ['intel:view', 'intel:manage'],
    clearanceLevel: { level: 0 },
    limitingMarkers: [] as Array<{ id: number }>,
};

const adminViewer = {
    id: 7,
    permissions: ['admin:access'],
    clearanceLevel: null,
    limitingMarkers: [] as Array<{ id: number }>,
};

// The two entry-point perms that reach getDossier (intel:get_dossier and
// alliance:get_dossier) — NEITHER of which entitles the holder to warrants.
const allianceViewer = {
    id: 8,
    permissions: ['alliance:view'],
    clearanceLevel: { level: 1 },
    limitingMarkers: [] as Array<{ id: number }>,
};

// The only viewer entitled to the dossier's warrant slice.
const warrantViewer = {
    id: 9,
    permissions: ['intel:view', 'warrant:view'],
    clearanceLevel: { level: 1 },
    limitingMarkers: [] as Array<{ id: number }>,
};

beforeEach(() => {
    state.authorClearanceLevel = null;
    state.authorHeldMarkerIds = [];
    state.queriedTables = [];
    state.capturedBulletinInsert = null;
    // A cached summary exists by default so the summary-gate tests have something
    // to (not) leak; the report-filter tests are unaffected by its presence.
    state.dossierSummary = 'AI-SUMMARY-SPANS-ALL-CLEARANCES';
    // Default: no dossier target user (ops query short-circuits to []) and no
    // discord intel channel — the ops-slice + egress tests opt in explicitly.
    state.targetUserId = null;
    state.discordIntelChannelId = null;
    state.capturedPush = null;
    state.capturedDiscordEmbed = null;
    state.dossierSubjectType = 'Person';
    state.orgMemberRows = [];
    state.personAffiliateRows = [];
    h.v16.client = null;
});

// The sibling report-reader (Phase 1.1 residual fix) previously
// returned EVERY report body to any intel:view member (no clearance pre-filter,
// no post-fetch marker gate). The mock echoes ALL_REPORTS through the real
// safeFetch/mapper path, so the clearance leg is caught by the post-fetch JS
// filter (viewerCanSeeReport) and the marker leg is JS-only. Load-bearing: remove
// `.or(clearanceOrFilter(viewer))` + the `.filter(r => viewerCanSeeReport(...))`
// from a reader and its low-viewer test goes RED (the classified/marker bodies
// reappear); re-applying both restores GREEN.

// searchIntelReports returns IntelSearchResult and applies the marker rule IN the query (an
// anti-join, proven in tests/intelSearchHonest.test.ts against a PostgREST-shaped fake). This mock
// no-ops .not()/.is() like it no-ops .or(), so these four cases now prove the post-query JS gate —
// the defence in depth that still holds if the SQL gate ever does not.
describe('searchIntelReports — server-side clearance + marker filtering', () => {
    it('drops above-clearance and unheld-marker reports for a low intel:view viewer', async () => {
        const { reports } = await searchIntelReports('TargetGuy', undefined, ORG, lowViewer);
        const ids = reports.map(r => r.id);
        const bodies = reports.map(r => r.summary);
        expect(ids).toEqual(['11111111-1111-1111-1111-111111111111']);
        expect(bodies).not.toContain('TOP-SECRET-LEVEL-5-BODY');
        expect(bodies).not.toContain('MARKER-RESTRICTED-BODY');
    });

    it('returns the marker-restricted report once the viewer holds the marker', async () => {
        const { reports } = await searchIntelReports('TargetGuy', undefined, ORG, markerViewer);
        const ids = reports.map(r => r.id);
        expect(ids).toContain('33333333-3333-3333-3333-333333333333');
        expect(ids).not.toContain('22222222-2222-2222-2222-222222222222');
    });

    it('intel:manage viewer bypasses the gate and receives the full set', async () => {
        const { reports } = await searchIntelReports('TargetGuy', undefined, ORG, manageViewer);
        expect(reports.map(r => r.id).sort()).toEqual([
            '11111111-1111-1111-1111-111111111111',
            '22222222-2222-2222-2222-222222222222',
            '33333333-3333-3333-3333-333333333333',
        ]);
    });

    it('fails closed (level 0, no markers) when no viewer is supplied', async () => {
        const { reports } = await searchIntelReports('TargetGuy', undefined, ORG);
        expect(reports.map(r => r.id)).toEqual(['11111111-1111-1111-1111-111111111111']);
    });
});

// =============================================================================
// Fix 2 (Phase 1 notification egress leak) moved with the bulletin writer: intel:create_bulletin is
// lib/db/intelBulletins.ts raiseBulletin, its words lib/db/intelNotices.ts (an unrestricted bulletin carries its own
// title and opening text; a classified or caveated one stays generic on the bell, push and Discord). The same three cases
// are proved there, by behaviour: tests/intelBulletinWrites.test.ts.
// =============================================================================

// =============================================================================
// "So long as the data is never spilled or sent to the browser when a user doesn't have access or clearance"). Rows above
// the reader are dropped and only "N subjects above your clearance" (a count) is sent; a withheld record is a hatched row
// carrying kind, level, date, a reason word and a generic grantor and
//       NOTHING else, plus "N records above your clearance"; (3) search, the request rail, recent records and the cached summary drop withheld
//       rows with NO count; (4) never on the bell, push, Discord, exports or the federation feed; (5) admin:access NO LONGER bypasses the read
//       gates, only intel:manage does, on the server and its client mirror. The old assertions above stand where they are still true; the
//       three that pinned an admin:access bypass are turned round.
// =============================================================================

const NONE_FILTERS = { q: null, words: null, kind: null, tag: null, advisory: null, decaying: null, source: null, place: null };
const low16 = intelReaderOf(lowViewer);

function install16(tables: Record<string, Array<Record<string, unknown>>>) {
    const f = makeIntelReadsFake({ intel_source_tiers: [], trusted_intel_feeds: [], ...tables });
    h.v16.client = f.client;
    return f;
}

describe('The Index drops rows above the reader and sends only a count', () => {
    const INDEX_ROW = {
        id: '5ab1ec70-0000-4000-8000-000000000001', kind: 'person', handle: 'PublicPilot', word: 'watch', rank: 3,
        confidence: 'single_source', clearsAll: false, records: 1, lastAt: '2026-10-01T10:00:00.123456+00:00', openAdvisory: false,
        nextStepAt: '2026-11-30T00:00:00+00:00',
    };
    const FIGURES = { hostile: 0, underWatch: 1, goingStale: 0, total: 1, awaiting: 0, oldestAwaitingAt: null, filedWeek: 0, filedWeekMembers: 0, filedWeekSources: 0 };

    it('lists only what the SQL listed, says "N above" as a bare count, and never a confidence or step the row withholds', async () => {
        const f = install16({ intel_reports: [] });
        f.state.rpc.intel_index_page = () => ({ data: { rows: [INDEX_ROW], next: null, counts: { watch: 1 }, figures: FIGURES, above: 3 }, error: null });
        const page = await readIntelIndex(ORG16, low16, { filters: NONE_FILTERS, limit: 25, after: null });
        expect(page.intelIndex.map((r) => r.handle)).toEqual(['PublicPilot']);
        expect(page.intelIndexAbove).toBe(3);
        // A row the reader does not clear carries no confidence and no next step, even when the answer had them.
        expect(page.intelIndex[0].confidence).toBeNull();
        expect(page.intelIndex[0].nextStepAt).toBeNull();
        // The page is these six keys: nothing names, lists or describes the subjects above the reader.
        expect(Object.keys(page).sort()).toEqual(['intelIndex', 'intelIndexAbove', 'intelIndexCounts', 'intelIndexFigures', 'intelIndexMeta', 'intelIndexNext']);
        expect(Object.keys(page.intelIndexMeta).sort()).toEqual(['cap', 'oldestIncludedAt', 'returned', 'saturated']);
    });

    it('the SQL is asked as the reader: their level, their markers, their id; admin:access gets no bypass, intel:manage does', async () => {
        const f = install16({ intel_reports: [] });
        f.state.rpc.intel_index_page = () => ({ data: { rows: [], next: null, counts: {}, figures: FIGURES, above: 0 }, error: null });
        await readIntelIndex(ORG16, intelReaderOf(adminViewer), { filters: NONE_FILTERS, limit: 25, after: null });
        await readIntelIndex(ORG16, intelReaderOf(manageViewer), { filters: NONE_FILTERS, limit: 25, after: null });
        expect(f.state.rpcCalls.map((c) => [c.args.p_bypass, c.args.p_level, c.args.p_viewer])).toEqual([[false, 0, 7], [true, 0, 6]]);
    });
});

describe('A withheld record on the dossier is a hatched row and a count, nothing else', () => {
    const S = '5ab1ec70-0000-4000-8000-0000000000a1';
    const ID = {
        pub: '4ec04d00-0000-4000-8000-0000000000b1', secret: '4ec04d00-0000-4000-8000-0000000000b2',
        caveat: '4ec04d00-0000-4000-8000-0000000000b3', ownSecret: '4ec04d00-0000-4000-8000-0000000000b4',
        decision: '4ec04d00-0000-4000-8000-0000000000b5', adv: 'ad715000-0000-4000-8000-0000000000c1',
    };
    const tables = () => ({
        intel_subjects: [subj({ id: S, handle: 'TargetGuy' })],
        intel_reports: [
            rec(S, { id: ID.pub, summary: 'PUBLIC-BODY', created_by_id: 99 }),
            rec(S, { id: ID.secret, summary: 'TOP-SECRET-LEVEL-5-BODY', classification_level: 5, created_by_id: 99, created_at: '2026-10-05T10:00:00.000Z' }),
            rec(S, { id: ID.caveat, summary: 'MARKER-RESTRICTED-BODY', created_by_id: 99, created_at: '2026-10-04T10:00:00.000Z' }),
            rec(S, { id: ID.ownSecret, summary: 'MY-OWN-SECRET-FILING', classification_level: 5, created_by_id: 5 }),
            rec(S, { id: ID.decision, summary: 'BOARD-DECISION', record_kind: 'decision', classification_level: 5, created_by_id: 99 }),
        ],
        intel_report_limiting_markers: [{ report_id: ID.caveat, marker_id: 7 }],
        warrants: [adv(S, { id: ID.adv, reason: 'ADVISORY-REASON-LEVEL-3', classification_level: 3, issued_by: 99, created_at: '2026-10-03T10:00:00.000Z' })],
        warrant_limiting_markers: [],
        intel_standings: [stand(S)],
        users: [usr(5), usr(99)],
        intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [],
        intel_standing_changes: [], intel_ai_reads: [], security_limiting_markers: [], platform_locations: [],
    });

    it('the file carries the reader\'s records, "N above" and hatched rows of five fields; no withheld id, text or author', async () => {
        install16(tables());
        const file = await readSubjectFile(ORG16, low16, S, NOW);
        expect(file).not.toBeNull();
        // The public record and the reader's OWN level-5 filing (theirs to read); the board's decision record is not theirs.
        expect(file?.records).toBe(2);
        // The level-5 record, the caveated one and the level-3 advisory: three above (never the decision record).
        expect(file?.above).toBe(3);
        expect(file?.withheld).toHaveLength(3);
        for (const row of file?.withheld ?? []) expect(Object.keys(row).sort()).toEqual(['at', 'grantor', 'kind', 'level', 'reason']);
        expect(file?.withheld.map((r) => [r.kind, r.level, r.reason, r.grantor])).toEqual([
            ['report', 5, 'clearance', 'intel_officer'],
            ['report', 0, 'caveat', 'intel_officer'],
            ['advisory', 3, 'clearance', 'intel_officer'],
        ]);
        const wire = JSON.stringify(file);
        for (const leak of ['TOP-SECRET-LEVEL-5-BODY', 'MARKER-RESTRICTED-BODY', 'ADVISORY-REASON-LEVEL-3', 'BOARD-DECISION', ID.secret, ID.caveat, ID.adv, ID.decision]) {
            expect(wire, leak).not.toContain(leak);
        }
    });

    it('intel:manage reads every level: nothing above, no hatched row', async () => {
        install16(tables());
        const file = await readSubjectFile(ORG16, intelReaderOf(manageViewer), S, NOW);
        expect(file?.above).toBe(0);
        expect(file?.withheld).toEqual([]);
    });

    it('admin:access no longer bypasses: it is a level-0 reader here (its own filings none), four above', async () => {
        install16(tables());
        const file = await readSubjectFile(ORG16, intelReaderOf(adminViewer), S, NOW);
        expect(file?.records).toBe(1);
        expect(file?.above).toBe(4);
        expect(JSON.stringify(file)).not.toContain('MY-OWN-SECRET-FILING');
    });

    it('the chronology (records page) carries the cleared rows and a meta of four keys: no count of what it left out', async () => {
        install16(tables());
        const page = await readSubjectRecordsPage(ORG16, low16, S, { before: null, limit: 25 });
        expect(page.rows.map((r) => r.id).sort()).toEqual([ID.pub, ID.ownSecret].sort());
        expect(Object.keys(page.meta).sort()).toEqual(['cap', 'oldestIncludedAt', 'returned', 'saturated']);
        expect(page.meta.returned).toBe(2);
    });
});

describe('Search and the cached summary drop withheld rows with NO count', () => {
    it('search: the reader\'s matches only, and the result has no withheld, hidden or total count', async () => {
        const res = await searchIntelReports('TargetGuy', undefined, ORG, lowViewer);
        expect(Object.keys(res).sort()).toEqual(['cap', 'oldestIncludedAt', 'queryUsed', 'reports', 'truncated']);
        expect(JSON.stringify(res)).not.toContain('TOP-SECRET-LEVEL-5-BODY');
    });

    it('the cached AI read: absent (null, no count) for a reader who does not clear what it used; there for one who does', async () => {
        const S = '5ab1ec70-0000-4000-8000-0000000000e1';
        const base = {
            intel_subjects: [subj({ id: S })],
            intel_reports: [rec(S, { created_by_id: 99 })], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
            intel_standings: [], users: [usr(99)], intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [],
            intel_task_takers: [], intel_watch: [], intel_standing_changes: [], security_limiting_markers: [], platform_locations: [],
            intel_ai_reads: [{ id: 'a1a1a1a1-0000-4000-8000-000000000001', organization_id: ORG16, subject_id: S, generated_by: 6, used_max_level: 5,
                used_markers: [], summary: 'AI-READ-OVER-LEVEL-5', model: 'm', generated_at: '2026-10-10T00:00:00.000Z' }],
        };
        install16(base);
        const low = await readSubjectFile(ORG16, low16, S, NOW);
        expect(low?.aiRead).toBeNull();
        expect(JSON.stringify(low)).not.toContain('AI-READ-OVER-LEVEL-5');
        install16(base);
        const cleared = await readSubjectFile(ORG16, intelReaderOf({ ...lowViewer, clearanceLevel: { level: 5 } }), S, NOW);
        expect(cleared?.aiRead?.summary).toBe('AI-READ-OVER-LEVEL-5');
    });
});

describe('Never on exports or the federation feed', () => {

    it('the federation feed\'s wire meta is three fields: no count of what a partner is not cleared for', async () => {
        _resetFeedKeyLimit();
        // The scope reads a manual key (its row, no alliance on it, no pair naming it).
        const q: Record<string, unknown> = {};
        for (const m of ['eq', 'in', 'is', 'or', 'order', 'limit']) q[m] = () => q;
        q.maybeSingle = async () => ({ data: { subscription_status: 'active', suspended_at: null, id: 'key-1', organization_id: ORG16, alliance_id: null }, error: null });
        q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
        const client = { from: () => ({ select: () => q, upsert: async () => ({ error: null }) }) } as unknown as FeedGateClient;
        const out = await serveFeed('key-1', ORG16, undefined, {
            client,
            getFeedData: async () => ({ reports: [], warrants: [], bulletins: [], _meta: { maxShareableLevel: 1, totalReportsBeforeFilter: 9, withheld: 8, above: 3 } }),
        });
        expect(out.ok).toBe(true);
        if (out.ok) expect(Object.keys(out.payload._meta).sort()).toEqual(['maxShareableLevel', 'rowCap', 'truncated']);
    });
});

describe('admin:access no longer bypasses; intel:manage alone does (the server and its client mirror)', () => {
    it('the one reader rule: intel:manage bypasses, admin:access and intel:verify do not', () => {
        expect(intelReaderOf({ permissions: ['intel:manage'] }).bypass).toBe(true);
        expect(intelReaderOf({ permissions: ['admin:access', 'intel:view'] }).bypass).toBe(false);
        expect(intelReaderOf({ permissions: ['intel:verify', 'intel:view'] }).bypass).toBe(false);
        expect(intelBypasses(['admin:access'])).toBe(false);
    });

    it('the v15 reads still called take the same rule (canBypassClearance): an admin with no clearance reads public only', async () => {
        const res = await searchIntelReports('TargetGuy', undefined, ORG, adminViewer);
        expect(res.reports.map((r) => r.id)).toEqual(['11111111-1111-1111-1111-111111111111']);
    });
});



import { HydratedIntelligenceReport, IntelThreatLevel, type IntelSearchResult } from '../../types.js';
import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles } from './common.js';
import { ApiKeyLookupFailed } from '../errors.js';
import { assertWroteRow } from './recordGone.js';
import { feedBulletinWindowOf, feedBulletinExpiryOf } from '../intelVocab.js';
import { cutFeedLists, feedFetchFailureWords, FEED_FETCH_FAILURE_WORDS, feedAdvisoryOf, feedBulletinThreatOf, feedExternalIdOf, feedInstantOf, feedJsonWithinBounds, feedLevelOf, feedSubjectTypeOf, feedTagsOf, feedThreatLevelOf, sameFeedReason, FEED_IMPORT_LIST_CAP, TRUSTED_FEEDS_PER_ORG_MAX } from '../intelFeedImport.js';
import { feedFetchGate } from '../feedFetchGate.js';
import { bypassesIntelClearance } from '../intelAccess.js';
import { serveFeed, MODULE_OFF_FEED_WORDS, type FeedGateClient, type RawFeedData } from './feedGate.js';
import { NO_SHARING_AGREEMENT_WORDS, bulletinPerson, decideRecord, readLiveAgreement, reportsNamingOurPeople, type FeedClient, type FeedGateFacts, type FeedScope } from './feedScope.js';
import { requireUuid, escapeLikePattern, sanitizeOrSearchTerm } from '../pgrest.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { toHydratedWarrant, toHydratedIntelReport, toIntelBulletin } from './mappers.js';
import { verifyApiKey, getPublicFeedData, getIntelSharingConfig } from './system.js';
import { applyMarkerGate, unheldMarkerEmbed, type MarkerGate } from './markerGate.js';
import { decryptSecret, encryptSecret } from '../crypto.js';
import { log as baseLog } from '../log.js';
import { madeHere } from '../bulletinIds.js';
import { isSamePlatformFeedHost } from '../linkUrl.js';
import { safeShardFetch } from '../ssrfGuard.js';
import type { Tables } from './rows.js';
import { readBlockedSources, recordsBlockedTree } from './intel/reads/common.js';
import { noticePulledNamesOurPeople, type PulledRecord } from './intelNotices.js';
import { appendShareLedger, type LedgerClient } from './alliances/ledger.js';
import { intelBoardReader } from '../intelReader.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { INTEL_BULK_MAX, TAGS_MAX, tagsOf } from './intelRecords.js';
import { intelRefusal, uuidOf } from './intelCommon.js';
import { cleanDisplayName } from '../displayName.js';
export { toHydratedWarrant, toHydratedIntelReport, toIntelBulletin };

/** Max limiting-marker codes honoured from a single remote feed row. */
const FEED_MARKER_CODE_CAP = 25;

/**
 * Partner-supplied marker codes, validated and capped.
 *
 * The bulletin import path did this inline and the REPORT import path passed
 * `r.limiting_markers` — typed only as `string[]?`, and coming off the wire from
 * another org's server — straight into `.in('code', …)` with no element check and no
 * cap. Every element is serialised into the PostgREST request URL, so a hostile
 * partner controlled the length of a request we make about ourselves. Shared as one
 * helper so the two import paths cannot drift again, which is how they came to differ.
 *
 * Returns [] for anything that is not an array, so the caller's branch head does not
 * need its own Array.isArray check.
 */
export function feedMarkerCodes(raw: unknown): string[] {
    return Array.isArray(raw)
        ? raw.filter((c): c is string => typeof c === 'string' && c.length > 0 && c.length <= 64)
            .slice(0, FEED_MARKER_CODE_CAP)
        : [];
}

/**
 * An ally's caveat travels with its record and is honoured. Did the partner send its caveat codes WHOLE: every element a
 * well-formed code and no more than we carry (FEED_MARKER_CODE_CAP)? A code we cannot carry is a caveat we cannot honour, so a
 * record that is not whole is held back like one with an unmatched code.
 */
export function feedCaveatsWhole(raw: unknown): boolean {
    if (raw === undefined || raw === null) return true;
    if (!Array.isArray(raw)) return false;
    return raw.length <= FEED_MARKER_CODE_CAP && raw.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 64);
}

/**
 * A copy is unsealed only when EVERY caveat code it carries matches a marker of ours (`ours`; this org's markers, read by code). A
 * partial match is no match: the copy is held back (retracted, the cursor kept) until our intelligence managers add a marker with
 * that code, then the partner offers it again. The one rule for every caveat import.
 */
export function caveatsAllMatched(codes: readonly string[], ours: ReadonlyArray<{ code?: unknown }>): boolean {
    const held = new Set(ours.map((m) => (typeof m.code === 'string' ? m.code : '')).filter((c) => c !== ''));
    return codes.every((c) => held.has(c));
}

/** The words a sync answers when a partner's record was held back for a caveat we have no marker for. */
export const FEED_CAVEAT_HELD_WORDS = (n: number): string => `${n} record(s) held back: a caveat with no matching marker here (add a marker with that code, then sync again)`;

/**
 * A feed import that will carry caveats is written SEALED (level int4 max, as every local filing with caveats is) until
 * they are on, then unsealed to the partner's level; a failed lookup, link or unseal retracts the row. So no reader at its
 * level ever reads it without its caveats, and a retract that itself fails leaves it sealed, never open.
 */
export const FEED_IMPORT_SEALED_LEVEL = 2147483647;

type IntelReportRow = Parameters<typeof toHydratedIntelReport>[0];

// Explicit column lists (no wildcard selects). Limiting markers ship only the
// fields the frontend LimitingMarker type uses. Report/warrant/bulletin embeds
// are passed through their mappers (toHydratedIntelReport/Warrant, toIntelBulletin).
const MARKER_COLS = 'id, name, code, description, sync_restricted';
const INTEL_REPORT_BASE = 'id, target_id, subject_type, threat_level, tags, summary, evidence_urls, external_author, affiliated_org, created_at, classification_level';
const BULLETIN_BASE = 'id, organization_id, title, body, threat_level, location, duration_minutes, expires_at, classification_level, created_by_id, created_at, shared_with_allies, source_organization_id, source_bulletin_id, source_organization_name';

const log = baseLog.child({ module: 'db.intel' });

// Postgres `integer` (int4) ceiling — the largest value classification_level can
// hold (the column is `integer NOT NULL DEFAULT 0`). Used as the clearance
// sentinel on the intel:manage BYPASS path: a
// `classification_level.lte.${INT4_MAX}` predicate provably matches every row the
// column can store, with NULLs covered by the paired `classification_level.is.null`
// term — i.e. "see everything".
//
// DO NOT use Number.MAX_SAFE_INTEGER (9007199254740991) here. That value is
// interpolated verbatim into a PostgREST `.or()` filter STRING and overflows int4,
// which Postgres rejects with SQLSTATE 22003 ("value out of range for type
// integer"). The failure aborts the entire intel read for every privileged viewer
// (intel:manage) — the regression this constant fixes. The non-bypass path
// already produces a small in-range level, so only the bypass sentinel was broken.
const INT4_MAX = 2147483647; // 2^31 - 1

function broadcastIntelUpdate(organizationId?: string) {
    broadcastToOrg(organizationId, 'intel_update', {});
}

// --- INTEL REPORTS ---

const INTEL_REPORT_SELECT = `${INTEL_REPORT_BASE}, createdBy:users!intel_reports_created_by_id_fkey(id, name, avatar_url, role_id), feed:trusted_intel_feeds(label), intel_report_limiting_markers(marker:security_limiting_markers(${MARKER_COLS}))`;

/** intel:search's window. */
export const INTEL_SEARCH_CAP = 50;

/**
 * The SQL half of viewerCanSeeReport's marker leg: a PostgREST anti-join.
 *
 * `unheld:intel_report_limiting_markers(marker_id)` is a SECOND, aliased embed of the report's
 * marker links. `unheld.marker_id=not.in.(<held>)` filters that embed down to the links to markers
 * the viewer does NOT hold, and `unheld=is.null` keeps a report only when the filtered embed is
 * EMPTY: it carries no marker outside the held set (AND-all, as the JS gate). With nothing held
 * there is no not.in leg, so every link is unheld and every marked report drops. The alias filter
 * scopes only the aliased embed: the plain `intel_report_limiting_markers(…)` embed in
 * INTEL_REPORT_SELECT still lists every marker on a kept report.
 *
 * WHY IN THE QUERY: a cap applied before the marker drop counts, cuts and cursors on rows the
 * viewer may not see — "6 results, more exist" proves compartmented matches, and a cursor built
 * from a hidden row ships its id. With the gate in SQL the window IS the viewer's visible set. No
 * author leg, unlike viewerCanSeeReport: the same fail-closed narrowing the clearance pre-filter
 * already applies (an author's own above-clearance report is not returned either).
 * viewerCanSeeReport still runs after the query as defence in depth; SQL is the stricter of the
 * two, so the JS gate dropping a row means this gate did not hold (the tripwire logs).
 */
const UNHELD_MARKER_EMBED = unheldMarkerEmbed('intel_report_limiting_markers');

/**
 * What every v15 report read here leaves out, whoever reads (the v16 readers' rule, lib/db/intel/reads/**): a blocked
 * source's records and advisories (hidden from everyone, intel:manage too) and, off the request board, decision records.
 * STRICT: a failed read of the blocked sources throws, never "none".
 */
interface V15RecordScope { readonly hideDecisions: boolean; readonly blocked: string | null }
const orInner = (tree: string | null): string | null => (tree && tree.startsWith('or(') && tree.endsWith(')') ? tree.slice(3, -1) : tree);
async function v15RecordScope(organizationId: string, viewer?: IntelViewerCtx): Promise<V15RecordScope> {
    const blocked = await readBlockedSources(organizationId);
    return {
        hideDecisions: !intelBoardReader(viewer?.permissions),
        blocked: orInner(recordsBlockedTree(blocked)),
    };
}
interface V15Scopable<Q> { not(column: string, operator: string, value: unknown): Q; or(filters: string): Q }
/** Apply the scope to a report query (PostgREST ANDs separate `.or()` params, as the clearance pre-filter relies on). */
function scopeV15Records<Q extends V15Scopable<Q>>(query: Q, s: V15RecordScope): Q {
    const kept = s.hideDecisions ? query.not('record_kind', 'eq', 'decision') : query;
    return s.blocked ? kept.or(s.blocked) : kept;
}

/** Bypass viewers (intel:manage, exactly as canBypassClearance) get no gate. Held ids
 *  are interpolated into the filter string, so only safe integers survive; anything else is
 *  dropped, which can only make the gate stricter. */
function markerGateFor(viewer?: IntelViewerCtx): MarkerGate {
    if (canBypassClearance(viewer)) return { bypass: true };
    const held = (viewer?.limitingMarkers || [])
        .map((m) => m?.id)
        .filter((id): id is number => Number.isSafeInteger(id));
    return { bypass: false, held: [...new Set(held)] };
}

/** The select with the anti-join embed added when the gate applies. The `unheld` key never reaches
 *  the wire: toHydratedIntelReport is an explicit field-by-field arrow. */
function selectWithMarkerGate(select: string, gate: MarkerGate): string {
    return gate.bypass ? select : `${select}, ${UNHELD_MARKER_EMBED}`;
}

// Apply it to a query whose select came from selectWithMarkerGate with the SAME gate (PostgREST
// refuses a filter on an embed the select does not carry).

// Viewer context for server-side intel clearance gating. Only intel:manage BYPASSES clearance;
// everyone else, an admin included, reads at their own clearance. Exported for lib/db.ts's
// request-detail reader (the shape is db.getUserById → toUser either way).
export type IntelViewerCtx = { id?: number; clearanceLevel?: { level?: number | null } | null; limitingMarkers?: Array<{ id: number }> | null; permissions?: string[] | null };
// intel:manage alone (lib/intelAccess.ts); admin:access, a seeded Dispatcher default, reads at its clearance.
function canBypassClearance(viewer?: IntelViewerCtx): boolean {
    return bypassesIntelClearance(viewer?.permissions);
}

// A list that matched no record of this org (another org's ids, gone ids) is the one 404 and signals nothing; otherwise
// the answer names the records written, which are this org's alone.
export async function bulkUpdateIntelAffiliation(reportIds: string[], affiliatedOrg: string, organizationId?: string): Promise<{ ids: string[] }> {
    if (!organizationId) throw new Error('bulkUpdateIntelAffiliation: organizationId is required');
    // A list of the wrong shape is refused in words before any write (never handed to PostgREST to fail).
    const ids: unknown = reportIds;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id.length > 0)) {
        throw new BadRequest('Choose the records to set the affiliation on.');
    }
    if (ids.length > INTEL_BULK_MAX) throw new BadRequest(`Choose ${INTEL_BULK_MAX} at most at a time.`);
    // An org's name as it is shown (cleanDisplayName), refused in words when it is no text or longer than the record's own edit takes.
    const raw: unknown = affiliatedOrg;
    if (typeof raw !== 'string') throw new BadRequest('An affiliation is the name of an organisation.');
    if (raw.trim().length > 200) throw new BadRequest('An affiliation is 200 characters at most.');
    const affiliation = cleanDisplayName(raw.trim().replace(/^@/, ''), 200) || null;

    const { data: wrote, error = null } = await supabase.from('intel_reports').update({ affiliated_org: affiliation })
        .in('id', reportIds)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Bulk update failed' });
    assertWroteRow(wrote, organizationId, { reportCount: Array.isArray(reportIds) ? reportIds.length : null });
    await broadcastIntelUpdate(organizationId);
    return { ids: (wrote ?? []).map((r) => r.id) };
}

// The tags merged into each named record of this org in one statement; the answer names the records the database changed,
// so a record gone meanwhile is never counted. None of this org's: the one 404, no signal. Refused (the rows may have
// changed, so the signal still goes).
//
// The editor's rules hold here too, before the database is asked: the records a list of record ids (uuids), 1 to
// INTEL_BULK_MAX; the tags through the editor's tagsOf (each a string, trimmed, deduplicated, TAG_MAX characters at most,
// TAGS_MAX at most). A record the merge would take past TAGS_MAX is the database's refusal (071's bulk_add_intel_tags:
// P0001 'intel_tags_full', the whole call refused), answered in words.
export const BULK_TAG_WORDS = Object.freeze({
    records: 'Choose the records to tag.',
    tags: 'Name the tags to add.',
    tagText: 'Tags must be text.',
    full: `A record carries ${TAGS_MAX} tags at most. Remove some before adding more.`,
});

export async function bulkAddIntelTags(reportIds: unknown, tags: unknown, organizationId?: string): Promise<{ ids: string[] }> {
    if (!organizationId) throw new Error('bulkAddIntelTags: organizationId is required');
    if (!Array.isArray(reportIds) || reportIds.length === 0) throw intelRefusal(BULK_TAG_WORDS.records, 'BAD_IDS', 400);
    if (reportIds.length > INTEL_BULK_MAX) throw intelRefusal(`Choose ${INTEL_BULK_MAX} at most at a time.`, 'TOO_MANY', 400);
    const ids = [...new Set(reportIds.map((id) => uuidOf(id, BULK_TAG_WORDS.records, 'BAD_IDS')))];
    if (!Array.isArray(tags) || tags.length === 0) throw intelRefusal(BULK_TAG_WORDS.tags, 'BAD_TAGS', 400);
    if (tags.some((t) => typeof t !== 'string')) throw intelRefusal(BULK_TAG_WORDS.tagText, 'BAD_TAGS', 400);
    const toAdd = tagsOf(tags);
    if (toAdd.length === 0) throw intelRefusal(BULK_TAG_WORDS.tags, 'BAD_TAGS', 400);

    const { data, error } = await supabase.rpc('bulk_add_intel_tags', {
        p_report_ids: ids,
        p_tags: toAdd,
        p_org_id: organizationId,
    });
    const e = error as { code?: unknown; message?: unknown } | null;
    if (e && e.code === 'P0001' && e.message === 'intel_tags_full') throw intelRefusal(BULK_TAG_WORDS.full, 'TAGS_FULL', 409);
    handleSupabaseError({ error, message: 'Failed to add intel tags' });
    if (!Array.isArray(data)) {
        await broadcastIntelUpdate(organizationId);
        throw new Error('bulkAddIntelTags: the database answered no list of the records it changed (migration 066)');
    }
    const wrote = (data as unknown[]).filter((id): id is string => typeof id === 'string');
    assertWroteRow(wrote, organizationId, { reportCount: ids.length });
    await broadcastIntelUpdate(organizationId);
    return { ids: wrote };
}

/**
 * The read-path filters of intel:search. They run in the query, before the cap, so a
 * "Critical only" search is not the Critical subset of the newest 50 matches. The handler
 * validates both; `.eq` / `.gt` parameterise the values either way.
 */
export interface IntelSearchOptions {
    threatLevel?: IntelThreatLevel;
    classifiedOnly?: boolean;
    /**
     * Reports on a subject alone, before the cap, since a report on no subject has no record to open and would
     * otherwise take a place before the cut.
     */
    onSubject?: boolean;
}

/**
 * intel:search's gate, the one query both its search and the recents' re-check read through: this org's reports within the
 * viewer's clearance (intel:manage bypasses), their limiting markers held (the anti-join), a blocked source's records and,
 * off the board, decision records out, all in SQL. `narrow` adds the search's disjunction or the ids; `cap` bounds the rows
 * (each caller its own). Synchronous on purpose: a builder is a thenable, so one handed back from an async function would run
 * as soon as it was awaited.
 */
interface ReportNarrowable<Q> { or(filters: string): Q; in(column: string, values: readonly string[]): Q; ilike(column: string, pattern: string): Q }

/** The subject a report is on now, as an inner embed: a filter on its handle keeps only the reports it matches. */
const REPORT_ON_SUBJECT = 'subject:intel_subjects!intel_reports_subject_fkey!inner(handle)';

function gatedIntelReports(
    organizationId: string, viewer: IntelViewerCtx | undefined, scope: V15RecordScope,
    narrow: <Q extends ReportNarrowable<Q>>(q: Q) => Q,
    cap: number,
    columns: string = INTEL_REPORT_SELECT,
) {
    const gate = markerGateFor(viewer);
    let q = narrow(supabase.from('intel_reports')
        .select(selectWithMarkerGate(columns, gate))
        .eq('organization_id', organizationId)
        // Clearance pre-filter (Phase 1.1). PostgREST ANDs separate .or() calls, so this
        // composes with the search disjunction. intel:manage bypass.
        .or(clearanceOrFilter(viewer))
        .limit(cap));
    q = applyMarkerGate(q, gate);
    // A blocked source's records and, off the board, decision records, before the cap.
    return scopeV15Records(q, scope);
}

/**
 * These reports as intel:search would give them to this viewer (the same gate, then the same JS belt), on a subject only (a
 * report on none has no record to open), for the recents' re-check. One the viewer may not read, another org's or none at
 * all is simply absent. A failure throws with its code alone.
 */
export async function readIntelReportsById(organizationId: string, viewer: IntelViewerCtx | undefined, ids: readonly string[]): Promise<HydratedIntelligenceReport[]> {
    if (!organizationId) throw new Error('readIntelReportsById: organizationId is required');
    const wanted = [...new Set(ids.filter((id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)).map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return [];
    const q = gatedIntelReports(organizationId, viewer, await v15RecordScope(organizationId, viewer), (r) => r.in('id', wanted), wanted.length);
    const { data, error } = await q.not('subject_id', 'is', null)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
    if (error) {
        log.error('intel report re-check failed', { organizationId, code: error.code });
        throw new Error('Intel report re-check failed');
    }
    const fetched = ((data || []) as unknown as IntelReportRow[]).map(toHydratedIntelReport);
    return fetched.filter((r) => viewerCanSeeReport(r, viewer));
}

/**
 * intel:search: the newest matches this viewer may read, at most INTEL_SEARCH_CAP, and
 * whether a further readable match exists.
 *
 * Clearance and limiting markers are both applied IN the query (clearanceOrFilter + applyMarkerGate), so `truncated`, the cut
 * and `oldestIncludedAt` are facts about the viewer's visible set and say nothing about reports they may not see. No withheld,
 * hidden or total count of any kind. A match is the handle it was filed under, the summary, a tag, or the handle of the
 * subject it is ON now (an officer may have moved it): two reads under the one gate, one after the other, each the newest cap
 * + 1, so the newest of both together are the newest matches and the cut is proved as one read proves it. No list of subjects
 * is read first: one would count subjects this viewer may not see. `queryUsed` is the term actually searched after the
 * allowlist: '' means nothing was searched, and no query is issued. A database error THROWS: an empty result is only ever a
 * real answer. The term is never logged.
 */
export async function searchIntelReports(
    query: string,
    subjectType: string | undefined,
    organizationId: string | undefined,
    viewer?: IntelViewerCtx,
    opts: IntelSearchOptions = {},
): Promise<IntelSearchResult> {
    if (!organizationId) throw new Error('searchIntelReports: organizationId is required');

    // Strict allowlist (lib/pgrest.ts): alphanumerics, space, underscore, hyphen. The term is
    // interpolated into a raw PostgREST .or() string, so anything else could inject extra OR
    // conditions (e.g. `}},target_id.eq.<victim>`). What survives is echoed as `queryUsed`.
    const queryUsed = sanitizeOrSearchTerm(typeof query === 'string' ? query : '');
    if (!queryUsed) {
        return { reports: [], truncated: false, cap: INTEL_SEARCH_CAP, oldestIncludedAt: null, queryUsed: '' };
    }

    const scope = await v15RecordScope(organizationId, viewer);
    const read = async (narrow: <Q extends ReportNarrowable<Q>>(r: Q) => Q, columns?: string): Promise<IntelReportRow[]> => {
        let q = gatedIntelReports(organizationId, viewer, scope, narrow, INTEL_SEARCH_CAP + 1, columns);
        if (subjectType) q = q.eq('subject_type', subjectType);
        if (opts.threatLevel) q = q.eq('threat_level', opts.threatLevel);
        if (opts.classifiedOnly === true) q = q.gt('classification_level', 0);
        if (opts.onSubject === true) q = q.not('subject_id', 'is', null);
        const { data, error } = await q
            .order('created_at', { ascending: false })
            .order('id', { ascending: false });
        if (error) {
            // The code only: a PostgREST message can quote the filter, and the filter holds the term.
            log.error('intel search failed', { organizationId, code: error.code });
            throw new Error('Intel search failed');
        }
        return (data || []) as unknown as IntelReportRow[];
    };
    const asFiled = await read((r) => r.or(`target_id.ilike.%${queryUsed}%,summary.ilike.%${queryUsed}%,tags.cs.{${queryUsed}}`));
    const asNamed = await read((r) => r.ilike('subject.handle', `%${queryUsed}%`), `${INTEL_REPORT_SELECT}, ${REPORT_ON_SUBJECT}`);
    const newest = (a: string | null, b: string | null): number => ((a ?? '') < (b ?? '') ? 1 : (a ?? '') > (b ?? '') ? -1 : 0);
    const matched = [...new Map([...asFiled, ...asNamed].map((r) => [r.id, r])).values()]
        .sort((a, b) => newest(a.created_at, b.created_at) || newest(a.id, b.id));

    // Defence in depth over what SQL returned (fail-closed when no viewer: level 0, no markers).
    // SQL is the stricter gate, so a drop here means the anti-join did not hold. Everything below
    // is computed from the rows that pass, so even then nothing hidden is counted or dated.
    const fetched = matched.map(toHydratedIntelReport);
    const visible = fetched.filter((r) => viewerCanSeeReport(r, viewer));
    if (visible.length !== fetched.length) {
        log.error('intel search: the SQL marker gate returned reports viewerCanSeeReport refused', {
            organizationId, dropped: fetched.length - visible.length,
        });
    }
    const reports = visible.slice(0, INTEL_SEARCH_CAP);
    return {
        reports,
        truncated: visible.length > INTEL_SEARCH_CAP,
        cap: INTEL_SEARCH_CAP,
        oldestIncludedAt: reports.length > 0 ? reports[reports.length - 1].createdAt : null,
        queryUsed,
    };
}

/**
 * The subject each report is on, for `search:global`'s link (a report opens on its subject's record). Only for ids the
 * caller already read through searchIntelReports for this viewer, in this org. With the subject's handle now, which the hit
 * is named by: a report keeps the handle it was filed under when an officer moves it to the right subject. A report with no
 * subject is absent. A failure throws with its code alone.
 */
export async function reportSubjects(organizationId: string, reportIds: readonly string[]): Promise<Map<string, { id: string; handle: string | null }>> {
    if (!organizationId) throw new Error('reportSubjects: organizationId is required');
    const out = new Map<string, { id: string; handle: string | null }>();
    const ids = [...new Set(reportIds)].filter((id) => typeof id === 'string' && id !== '');
    if (ids.length === 0) return out;
    const { data, error } = await supabase.from('intel_reports').select('id, subject_id, subject:intel_subjects!intel_reports_subject_fkey(handle)')
        .eq('organization_id', organizationId)
        .in('id', ids)
        .limit(ids.length);
    if (error) {
        log.error('report subjects read failed', { organizationId, code: error.code });
        throw new Error('Report subjects read failed');
    }
    for (const r of (data ?? []) as unknown as Array<{ id: string; subject_id: string | null; subject?: { handle: string } | null }>) {
        if (typeof r.subject_id === 'string' && r.subject_id !== '') out.set(r.id, { id: r.subject_id.toLowerCase(), handle: r.subject?.handle ?? null });
    }
    return out;
}

const normalizeString = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

// Loose shape of a remote/local trusted-feed sync payload. Fields are best-effort
// — feeds come from external servers, so everything is optional and validated
// at the point of use before being persisted.
/**
 * The `_meta` a feed response is allowed to carry — exactly what serveFeed builds.
 *
 * Narrowed from the source-side shape.
 */
interface FeedSyncMeta {
    maxShareableLevel?: number;
    truncated?: boolean;
    rowCap?: number;
}
interface FeedReportItem {
    id?: string;
    target_id?: string;
    summary?: string;
    subject_type?: string;
    threat_level?: string;
    tags?: string[];
    affiliated_org?: string;
    created_at?: string;
    classification_level?: number;
    limiting_markers?: string[];
}
interface FeedWarrantItem {
    id?: string;
    target_rsi_handle?: string;
    reason?: string;
    action?: string;
    uec_reward?: number;
    status?: string;
    created_at?: string;
    issued_at?: string;
}
interface FeedBulletinItem {
    title?: string;
    body?: string;
    threat_level?: string;
    location?: string | null;
    expires_at?: string;
    duration_minutes?: number;
    classification_level?: number;
    created_at?: string;
    // getPublicFeedData enriches every bulletin with its non-restricted marker CODES,
    // exactly as it does for reports. The import copies them across so the row does not
    // land here unlabelled — see the marker block in the bulletin loop.
    limiting_markers?: string[];
}
interface FeedSyncData {
    countReports?: number;
    countWarrants?: number;
    countBulletins?: number;
    reports?: FeedReportItem[];
    warrants?: FeedWarrantItem[];
    bulletins?: FeedBulletinItem[];
    _meta?: FeedSyncMeta;
}

/**
 * The columns one feed's sync reads (the key's ciphertext among them: it never leaves the server). The scheduled pull's claim
 * returns exactly these (lib/db/sweeps/federation.ts), so the feed it won is handed to the sync unread again.
 */
export const FEED_SYNC_COLS = 'id, organization_id, label, url, api_key, last_synced_at, created_at, sync_reports, sync_warrants, sync_bulletins, inbound_max_clearance, partner_organization_id';
export type FeedSyncRow = Pick<Tables<'trusted_intel_feeds'>, 'id' | 'organization_id' | 'label' | 'url' | 'api_key' | 'last_synced_at' | 'created_at'
    | 'sync_reports' | 'sync_warrants' | 'sync_bulletins' | 'inbound_max_clearance' | 'partner_organization_id'>;
export interface FeedSyncLine { label: string; status: 'success' | 'error' | 'warning' | 'info'; message: string }
/** How one pull ended: trusted_intel_feeds.last_pull_outcome's words (035's CHECK), and `held` (a caveat rule held records back;
 *  the scheduled pull records it on the feed as `failed`, the CHECK holding three words, and never logs it). */
export type FeedPullOutcome = 'ok' | 'failed' | 'refused' | 'held';
/**
 * One feed's sync: what it brought in, its lines for the console, and how the pull ended. `cursor` only when the caller asked
 * to write the cursor itself (`cursorToCaller`): the instant `last_synced_at` moves to; absent, the cursor stays.
 */
export interface FeedSyncOutcome { reports: number; warrants: number; bulletins: number; feedResults: FeedSyncLine[]; outcome: FeedPullOutcome; cursor?: string }

/**
 * What the scheduled pull read for a chunk of feeds before pulling them, so an idle pull costs no read of the partner's lists
 * and no take-back. Each answer is a promise about THIS pull or nothing.
 *   - `idleWindow(org, since)`: the instant the probes were taken (before they ran) when none of the three lists the serve
 *     reads holds a record of `org` newer than `since` (the probes apply getPublicFeedData's own filters, from a cursor no
 *     later than `since`); null when they cannot say (not covered, a failed or full probe, a null cursor, a cursor past the
 *     probe, or older than the facts' age): then the lists are read.
 *   - `noSealedCopy(feed, table)`: true only when the probe of the chunk's sealed copies saw none of this feed's; false (the
 *     take-back runs) otherwise.
 * Asked only inside serveFeed's getFeedData, after the key, the org, the module, the scope and the throttle have passed, so a
 * pull's outcome is decided exactly as before.
 */
export interface FeedPullFacts {
    /** The serve's gate facts (the source org's row, its agreement, its reading), at most 60 s old. */
    readonly gate: FeedGateFacts;
    idleWindow(organizationId: string, since: string | undefined): Promise<string | null>;
    noSealedCopy(feed: Pick<FeedSyncRow, 'id' | 'organization_id'>, table: 'intel_reports' | 'intel_bulletins'): Promise<boolean>;
}

/** An idle window as getPublicFeedData would answer it: nothing, and for an alliance key no ledger line (none to write). */
function idleFeedWindow(scope: FeedScope): RawFeedData {
    return {
        reports: [], warrants: [], bulletins: [], _meta: { totalReportsBeforeFilter: 0, totalBulletinsBeforeFilter: 0 },
        ...(scope.kind === 'alliance' ? { ledger: [] } : {}),
    };
}

/**
 * ONE feed's sync (the scheduled pull's unit, lib/db/sweeps/federation.ts). The feed is read by `organization_id` AND `id`
 * (fail closed: no org, nothing read). A feed that is not there is `failed` with its line. Warrants are taken only with an
 * `adminId` (an officer's Sync), as syncTrustedFeeds always has. With `deadlineMs` (the scheduled pull's, before its claim
 * lapses) nothing is imported past it: the pull stops, keeps its cursor and is `failed`. `feed`: the row the scheduled
 * pull's claim returned (FEED_SYNC_COLS), used instead of a read when it is this org's and this id's. `cursorToCaller`: the
 * cursor is not written here but answered (`cursor`), for the caller's own write (the scheduled pull writes it in its
 * claim-guarded record).
 */
export async function syncTrustedFeed(
    organizationId: string,
    feedId: string,
    opts: { adminId?: number; force?: boolean; deadlineMs?: number; fetch?: FeedFetchBudget; feed?: FeedSyncRow; cursorToCaller?: boolean; facts?: FeedPullFacts } = {},
): Promise<FeedSyncOutcome> {
    if (!organizationId) throw new Error('syncTrustedFeed: organizationId is required');
    if (!feedId) throw new Error('syncTrustedFeed: feedId is required');
    const handed = opts.feed;
    if (handed && handed.id === feedId && handed.organization_id === organizationId) {
        return syncOneFeed(handed, opts.adminId, opts.force, opts.deadlineMs, opts.fetch, opts.cursorToCaller === true, opts.facts);
    }
    const { data, error } = await supabase.from('trusted_intel_feeds').select(FEED_SYNC_COLS)
        .eq('organization_id', organizationId).eq('id', feedId).maybeSingle();
    if (error || !data) {
        if (error) log.error('failed to read one trusted feed', { organizationId, code: error.code });
        return { reports: 0, warrants: 0, bulletins: 0, outcome: 'failed', feedResults: [{
            label: 'System', status: 'error', message: error ? 'Failed to read the feed.' : 'That feed is no longer configured.',
        }] };
    }
    return syncOneFeed(data as unknown as FeedSyncRow, opts.adminId, opts.force, opts.deadlineMs, opts.fetch, opts.cursorToCaller === true, opts.facts);
}

/** How long one outside feed's fetch may take: `idleMs` quiet on the line, `totalMs` in all (its wait for a place included). */
export interface FeedFetchBudget { idleMs: number; totalMs: number }
/** An officer's Sync: 15 s quiet, 30 s in all (safeShardFetch's own deadline, twice the quiet). */
export const FEED_FETCH_BUDGET: FeedFetchBudget = { idleMs: 15_000, totalMs: 30_000 };
/** The most bytes an outside feed's answer may hold (a full pull of long reports fits; its parse is bounded apart). */
export const FEED_FETCH_MAX_BYTES = 5_000_000;
/** An officer's Sync, all its feeds: past this no feed is started, and the one in flight imports nothing more. */
export const FEED_SYNC_BUDGET_MS = 120_000;

/** A Sync asked while this org's last one is still running (one at a time per org, in this process). */
export const FEED_SYNC_RUNNING_WORDS = 'A sync of these feeds is already running. Try again once it has finished.';
/** A feed's answer past feedJsonWithinBounds: refused before it is parsed. */
export const FEED_TOO_LARGE_WORDS = 'The feed answered more than one pull can take, so nothing was imported. Ask the partner to send less at a time.';
/** No place came free among the outside fetches in flight (FEED_FETCH_SLOTS) before the pull's deadline. */
export const FEED_FETCH_BUSY_WORDS = 'Too many feeds are being fetched at once. The next pull tries again.';
/** A Sync that ran out of time before it reached every feed. */
export const feedSyncUnreachedWords = (n: number): string =>
    `This sync ran out of time before ${n === 1 ? 'one feed' : `${n} feeds`}. Sync again to carry on.`;

/** The orgs whose Sync is running in this process (single-flight per org). */
const syncingOrgs = new Set<string>();

export async function syncTrustedFeeds(adminId?: number, force?: boolean, organizationId?: string) {
    // Fail CLOSED. This was the last `if (organizationId)`-with-no-else in the
    // file: without an org it loaded EVERY tenant's feed rows — including the
    // api_key ciphertext — and then drove writes keyed only by row id
    // (last_synced_at, api_key, intel_reports) plus broadcasts into other
    // tenants' realtime channels.
    if (!organizationId) throw new Error('syncTrustedFeeds: organizationId is required');
    // One Sync per org at a time. A second, asked while the first runs, is refused in words (never queued behind it).
    if (syncingOrgs.has(organizationId)) throw intelRefusal(FEED_SYNC_RUNNING_WORDS, 'FEED_SYNC_RUNNING', 409, { organizationId });
    syncingOrgs.add(organizationId);
    try {
        return await syncOrgFeeds(adminId, force, organizationId, Date.now() + FEED_SYNC_BUDGET_MS);
    } finally {
        syncingOrgs.delete(organizationId);
    }
}

/** An officer's Sync of every feed of the org, the longest unsynced first, nothing started past `stopAtMs`. */
async function syncOrgFeeds(adminId: number | undefined, force: boolean | undefined, organizationId: string, stopAtMs: number) {
    // A retired feed (blank key: deleted while its intel was on file, or an ended alliance's) is never synced, filtered in SQL as
    // the pull's is. At most TRUSTED_FEEDS_PER_ORG_MAX are read (one past, to say so).
    const { data: feedRows, error: feedError } = await supabase
        .from('trusted_intel_feeds')
        .select(FEED_SYNC_COLS)
        .eq('organization_id', organizationId)
        .neq('api_key', '')
        .order('last_synced_at', { ascending: true, nullsFirst: true })
        .order('id', { ascending: true })
        .limit(TRUSTED_FEEDS_PER_ORG_MAX + 1);
    const feeds = ((feedRows ?? []) as unknown as FeedSyncRow[]).filter((f) => f.api_key !== '');

    if (feedError) {
        log.error('failed to query trusted feed list', { organizationId, code: feedError.code ?? null });
        return { totalReports: 0, totalWarrants: 0, totalBulletins: 0, feedResults: [{
            label: 'System', status: 'error' as const,
            message: 'Failed to query feed list.'
        }]};
    }

    if (feeds.length === 0) {
        return { totalReports: 0, totalWarrants: 0, totalBulletins: 0, feedResults: [{
            label: 'System', status: 'warning' as const,
            message: 'No trusted feeds configured. Add feeds in the External Intelligence Sources section.'
        }]};
    }

    let totalReports = 0;
    let totalWarrants = 0;
    let totalBulletins = 0;
    const feedResults: FeedSyncLine[] = [];
    if (feeds.length > TRUSTED_FEEDS_PER_ORG_MAX) {
        feeds.length = TRUSTED_FEEDS_PER_ORG_MAX;
        feedResults.push({ label: 'System', status: 'warning', message: `This organization holds more than ${TRUSTED_FEEDS_PER_ORG_MAX} feeds; a sync takes ${TRUSTED_FEEDS_PER_ORG_MAX} of them.` });
    }
    let unreached = 0;
    for (const feed of feeds) {
        if (Date.now() >= stopAtMs) { unreached += 1; continue; }
        const one = await syncOneFeed(feed, adminId, force, stopAtMs, FEED_FETCH_BUDGET);
        totalReports += one.reports;
        totalWarrants += one.warrants;
        totalBulletins += one.bulletins;
        feedResults.push(...one.feedResults);
    }
    if (unreached > 0) feedResults.push({ label: 'System', status: 'warning', message: feedSyncUnreachedWords(unreached) });
    return { totalReports, totalWarrants, totalBulletins, feedResults };
}

/** A pull that brought nothing in: its one line and how it ended. */
const feedStopped = (feed: FeedSyncRow, outcome: 'failed' | 'refused', status: FeedSyncLine['status'], message: string): FeedSyncOutcome =>
    ({ reports: 0, warrants: 0, bulletins: 0, feedResults: [{ label: feed.label, status, message }], outcome });

/** A pull's deadline, if it has one: `passed()` before each record; once passed it stays passed (`stopped`). */
function deadlineWatch(deadlineMs: number | undefined): { passed(): boolean; readonly stopped: boolean } {
    let stopped = false;
    return {
        passed() {
            if (!stopped && deadlineMs !== undefined && Date.now() >= deadlineMs) stopped = true;
            return stopped;
        },
        get stopped() { return stopped; },
    };
}

type SealedCopyRow = { source_feed_id?: string | null; classification_level?: number | null };

/** A row this feed wrote SEALED (FEED_IMPORT_SEALED_LEVEL) and never unsealed: its retraction failed, so it is no import. */
function sealedCopyOf(feed: Pick<FeedSyncRow, 'id'>, row: SealedCopyRow): boolean {
    return row.source_feed_id === feed.id && row.classification_level === FEED_IMPORT_SEALED_LEVEL;
}

/**
 * Takes back copies this feed left sealed before the record comes in again: org-scoped, this feed's, still at the sealed level
 * (never an unsealed row). Without `ids`, every such copy. Answers whether the delete answered; the log carries the code only.
 */
async function takeBackSealedCopies(feed: Pick<FeedSyncRow, 'id' | 'organization_id'>, table: 'intel_reports' | 'intel_bulletins', ids?: string[]): Promise<boolean> {
    if (!feed.organization_id) throw new Error('takeBackSealedCopies: organizationId is required');
    let q = supabase.from(table).delete()
        .eq('organization_id', feed.organization_id)
        .eq('source_feed_id', feed.id)
        .eq('classification_level', FEED_IMPORT_SEALED_LEVEL);
    if (ids) q = q.in('id', ids);
    const { error } = await q;
    if (error) log.error('feed import: a sealed copy could not be taken back', { feedId: feed.id, table, code: error.code ?? null });
    return !error;
}

/** A same-platform partner's records that could not be read: the officer's Sync line, never the read's own words. */
export const FEED_PARTNER_UNREAD_WORDS = 'The partner\'s records could not be read. The next pull tries again.';
/** The partner's key could not be checked: `failed`, never the refusal a revoked key is. */
export const FEED_KEY_UNCHECKED_WORDS = 'The partner\'s key could not be checked. The next pull tries again.';
/** A pull that took part of a list over FEED_IMPORT_LIST_CAP leads its line with these words. */
export const FEED_PARTIAL_WORDS = `Partial: this pull took up to ${FEED_IMPORT_LIST_CAP.toLocaleString('en-GB')} records a list; the rest comes in on the next pull.`;
/** Another pull of this feed took a copy back while this one ran: not a caveat failure; the cursor is held. */
export const FEED_TAKEN_BACK_WORDS = 'Another pull of this feed took a record back while this one ran. The next pull brings it in.';

/**
 * A caught failure as a log line may carry it: its code, and an Error's name; never its message, which may be a database's
 * or another service's words.
 */
function failureOf(e: unknown): { code: string | null; name?: string } {
    const raw = e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
    const code = typeof raw === 'string' ? raw : null;
    return e instanceof Error ? { code, name: e.name } : { code };
}

/** What came in with an ally's records: `held` counts the records a caveat of theirs kept out. */
export interface PartnerImport extends FeedSyncOutcome { held: number; /** Who were told that a record names one of our members. */ told: number }
/**
 * What a self-hosted ally's server sent, imported as an outside feed's records are. The caller fetched it and keeps the cursor. An
 * advisory names no issuer: nobody here wrote it. The number a bulletin is stored under is made from the ally's own (bulletinId), so that
 * it can be ended when the ally ends it. A record is known by its number; by its words only against a copy without one, and then it is
 * told of (alreadyHere). `tells` false: nobody is told that a record names our member.
 */
export async function importPartnerAnswer(feed: FeedSyncRow, data: { reports: unknown[]; warrants: unknown[]; bulletins: unknown[] }, readFrom: string, deadlineMs: number, bulletinId: (theirs: unknown) => string | undefined, alreadyHere: (kind: 'reports' | 'warrants' | 'bulletins', theirs: unknown) => void, tells = true): Promise<PartnerImport> {
    if (!feed.organization_id) throw new Error('importPartnerAnswer: organizationId is required');
    const given = { data: data as unknown as FeedSyncData, readFrom, held: 0, told: 0, tells, bulletinId, alreadyHere };
    const out = await syncOneFeed(feed, undefined, false, deadlineMs, FEED_FETCH_BUDGET, true, undefined, given);
    return { ...out, held: given.held, told: given.told };
}

/** Whether a copy with the same words may stand for a partner's record: one with no number, of this partner or of nobody, or this very number of nobody's. */
const mayStandFor = (feed: Pick<FeedSyncRow, 'id'>, copy: { external_id: string | null; source_feed_id: string | null }, id: string | null): boolean =>
    copy.external_id === null ? copy.source_feed_id === null || copy.source_feed_id === feed.id : copy.source_feed_id === null && copy.external_id === id;

/**
 * One feed, pulled and imported (the body syncTrustedFeeds ran per feed, extracted for the scheduled pull). Never throws: an
 * unexpected failure is the feed's error line and `failed`. `refused` is the partner saying no (a revoked or unknown key, a
 * blocked org, no sharing agreement, an HTTP 401 or 403); `failed` is everything else that brought nothing in. With `deadlineMs`,
 * no record is imported once the clock reaches it: the pull stops there, does NOT advance `last_synced_at` (the partner offers the
 * rest again and what came in is a duplicate then), and is `failed` with its line. An advisory that could not be checked against
 * ours (its duplicate read failed) holds the cursor the same way. `held`: the cursor stayed only because a caveat rule held
 * records back (a code with no marker of ours, or codes not sent whole); our intelligence managers act on it by adding the marker,
 * so it is not a failure. The cursor a pull moves to (uncut) is the instant just BEFORE the partner's records were read: a record
 * written while the pull ran is offered again by the next pull (a duplicate then), never skipped. With `cursorToCaller` it is
 * answered, not written.
 */
async function syncOneFeed(
    feed: FeedSyncRow,
    adminId: number | undefined,
    force: boolean | undefined,
    deadlineMs?: number,
    fetchBudget: FeedFetchBudget = FEED_FETCH_BUDGET,
    cursorToCaller = false,
    facts?: FeedPullFacts,
    given?: { data: FeedSyncData; readFrom: string; held: number; told: number; tells: boolean; bulletinId: (theirs: unknown) => string | undefined; alreadyHere: (kind: 'reports' | 'warrants' | 'bulletins', theirs: unknown) => void },
): Promise<FeedSyncOutcome> {
    const feedResults: FeedSyncLine[] = [];
    const tally = { reports: 0, warrants: 0, bulletins: 0 };
    // The scheduled pull's deadline (lib/db/sweeps/federation.ts): checked before each record, so the import never runs
    // past the claim it was given.
    const deadline = deadlineWatch(deadlineMs);
    // The reports this pull brought in, for the quiet alert when one names our member (after the import).
    const pulled: PulledRecord[] = [];
    // An advisory's duplicate read failed: it did not come in, so the cursor may not pass it.
    let advisoryUnchecked = false;
    // A report or bulletin was retracted (its caveats could not be carried): the source offers it again only from a cursor that
    // stayed, so the cursor may not pass it either.
    let retracted = false;
    // One of those retractions was for a fault (a marker lookup, link or unseal that failed), not a caveat rule. A pull held back
    // only by a caveat rule (a code with no marker here, or codes not sent whole) is `held`: the org's to act on, never `failed`.
    let retractedByFault = false;
    // A report's or bulletin's duplicate read failed: it did not come in, and the cursor may not pass it (as an advisory's).
    let recordUnchecked = false;
    // A sealed copy could not be taken back (its retraction's delete failed, or the next pull's take-back did): it stays sealed and
    // out of sight, and the cursor may not pass it, so the next pull takes it back and imports the record.
    let sealedHeld = false;
    // A report's or bulletin's sealed copy was taken back by another pull of this feed before its unseal: it did not come in, and
    // the cursor may not pass it; the next pull brings it in.
    let takenBack = false;
    // A list over the cap had no instant to cut at, so the cursor stays (set once the lists are read).
    let cutHeld: boolean | undefined;
    // The instant the partner's records are read from (set again just before that read): an uncut pull's cursor (step 7).
    let readFrom = new Date().toISOString();
    // The cursor the caller writes (cursorToCaller), set at step 7 when it moves.
    let cursorOut: string | undefined;
    {
        const feedLog: string[] = [];
        try {
            let data: FeedSyncData;
            if (given) {
                data = given.data;
                readFrom = given.readFrom;
            } else {
                // Partner key is encrypted at rest (addTrustedFeed). decryptSecret passes
                // legacy plaintext through; a decrypt failure (wrong key) is caught
                // per-feed by this try so one bad feed can't abort the whole sync.
                const feedApiKey = feed.api_key ? decryptSecret(feed.api_key) : feed.api_key;
                // Opportunistic at-rest backfill: mirror verifyApiKey's "migrate on first
                // use". Legacy rows hold plaintext; re-store encrypted once a key exists.
                // No standalone migration script needed — feeds backfill on next sync.
                // The write goes only onto the key as read (065 trusted_intel_feed_key_replace_if_unchanged, the plaintext compared in
                // the database, never in a filter), as the rotation's does: an officer's key saved since the read is kept, never
                // reverted to the old one encrypted.
                if (feed.api_key && !String(feed.api_key).startsWith('enc:')) {
                    const encrypted = encryptSecret(feedApiKey);
                    if (encrypted.startsWith('enc:')) {
                        try {
                            const wrote = await supabase.rpc('trusted_intel_feed_key_replace_if_unchanged', {
                                p_org: feed.organization_id, p_feed: feed.id, p_expected: String(feed.api_key), p_next: encrypted,
                            });
                            if (!wrote.error && wrote.data === true) feedLog.push('Migrated partner key to encrypted-at-rest storage.');
                        } catch { /* non-fatal — sync proceeds with the in-memory key */ }
                    }
                }

                // 1. Build feed URL
                let url = feed.url.replace(/\/$/, '');
                const isQueryFeed = url.includes('/api/query?target=feed');
                if (!isQueryFeed && !url.endsWith('/api/intel/feed')) {
                    url += '/api/intel/feed';
                }

                if (!force && feed.last_synced_at) {
                    url += `${isQueryFeed ? '&' : '?'}since=${encodeURIComponent(feed.last_synced_at)}`;
                }

                // 2. Determine if this is a local (same-platform) feed or external
                //    Local feeds on *.myrsi.org can be resolved directly via DB query,
                //    bypassing HTTP which can fail in containerized deployments (DNS/TLS loopback issues).
                // Hostname-based (not substring) so an external URL can't pose as same-platform.
                const isLocalPlatformFeed = isSamePlatformFeedHost(url);

                if (isLocalPlatformFeed) {
                    feedLog.push(`Local platform feed detected · resolving via direct DB query`);
                    try {
                        // Verify the API key and get the source org. A lookup that could not be done is `failed` in its own
                        // words, never the refusal a revoked or unknown key is.
                        let keyData: Awaited<ReturnType<typeof verifyApiKey>>;
                        try {
                            keyData = await verifyApiKey(feedApiKey, 'feed');
                        } catch (keyErr) {
                            if (!(keyErr instanceof ApiKeyLookupFailed)) throw keyErr;
                            log.warn('feed import: the partner key could not be checked', { feedId: feed.id });
                            return feedStopped(feed, 'failed', 'error', FEED_KEY_UNCHECKED_WORDS);
                        }
                        if (!keyData) {
                            return feedStopped(feed, 'refused', 'error', 'API key verification failed. The key may have been revoked or is invalid.');
                        }

                        // ONE SERVE PATH, shared with the HTTP handler.
                        //
                        // This branch resolves feed data by direct DB query — deliberately,
                        // to survive container DNS/TLS loopback problems — and therefore
                        // reached NONE of the controls that live on the HTTP handler. Three
                        // of them mattered:
                        //
                        //   * the org kill switch, so a suspended org stopped serving the
                        //     outside world while continuing to federate to its allies on
                        //     the same platform, which is the exact case it was written for;
                        //   * the per-KEY throttle, so nothing bounded the source-side
                        //     cost of the platform's most expensive read.
                        //   * the `_meta` allowlist rebuild. The diagnostic that
                        //     printed those numbers into feedLog is deleted with it:
                        //     the partner admin reads that log.
                        //
                        // 'unavailable' (a transient read failure) is a SKIP, not a block: a
                        // database blip must not look like a suspension and tear down a
                        // federation relationship. Nothing here advances last_synced_at.
                        //
                        // Cast: the generic SupabaseClient makes TS attempt an excessively
                        // deep structural comparison against FeedGateClient (TS2589). The shape
                        // is checked at the api/query.ts call site, which compiles without it.
                        const since = (!force && feed.last_synced_at) ? feed.last_synced_at : undefined;
                        // The verified key row (its alliance stamp with it), so the scope does not read the key again; revocation,
                        // expiry and scopes were read on this pull by verifyApiKey.
                        const out = await serveFeed(keyData, keyData.organization_id, since, {
                            client: supabase as unknown as FeedGateClient,
                            // 16.0.6 perf: the scheduled pull's gate facts (none on an officer's Sync).
                            ...(facts ? { facts: facts.gate } : {}),
                            getFeedData: async (s2, org, scope) => {
                                // 16.0.6 perf: the scheduled pull's probes said nothing in any list is newer than this cursor:
                                // an empty window, the cursor moving to the instant the probes were taken (before they ran),
                                // so a record written since is offered by the next pull. Asked here, after every gate.
                                const idleAt = facts ? await facts.idleWindow(org, s2) : null;
                                if (idleAt !== null) {
                                    readFrom = idleAt;
                                    return idleFeedWindow(scope);
                                }
                                readFrom = new Date().toISOString();
                                return getPublicFeedData(s2, org, scope);
                            },
                            // THE SOURCE-SIDE ALARM, and this is the branch that actually
                            // runs it in production. lib/linkUrl.ts routes every
                            // *.myrsi.org feed URL down here, and lib/db/alliances.ts
                            // provisions alliance feeds with exactly those URLs — so the
                            // HTTP handler in api/query.ts (which did pass this hook) is
                            // used only by off-platform partners, and the one caller that
                            // runs for same-platform allies did not. The warning that
                            // saturation happened — the whole reason onTruncated exists —
                            // never fired for the normal case.
                            onTruncated: ({ organizationId: srcOrg, rowCap }) => log.warn(
                                'feed response truncated at the row cap — older rows in this window were dropped; a partner that advances its cursor on this response will skip them permanently',
                                { organizationId: srcOrg, rowCap },
                            ),
                        });
                        if (!out.ok) {
                            return feedStopped(feed,
                                // The partner saying no (a blocked org, no live agreement) is `refused`; a blip or the
                                // throttle is `failed` (the next pull may succeed).
                                out.reason === 'blocked' || out.reason === 'no_agreement' || out.reason === 'module_off' ? 'refused' : 'failed',
                                // rate_limited is a WARNING, not an error: the partner is
                                // fine, we simply pulled too often, and the next run will
                                // succeed. Surfaced rather than logged quietly so an admin
                                // watching a feed that never advances can see why.
                                out.reason === 'rate_limited' ? 'warning' : 'error',
                                out.reason === 'blocked' ? 'This feed is not active.'
                                    : out.reason === 'unavailable' ? 'Feed temporarily unavailable.'
                                        // The partner's agreement with us is not live (none, unsigned, withdrawn).
                                        : out.reason === 'no_agreement' ? NO_SHARING_AGREEMENT_WORDS
                                            // The partner switched off the module this feed shares under.
                                            : out.reason === 'module_off' ? MODULE_OFF_FEED_WORDS
                                            : 'Too many feed pulls for this partner key; skipped this run.',
                            );
                        }
                        data = out.payload as unknown as FeedSyncData;
                        feedLog.push(`Direct query returned: ${data.countReports} reports, ${data.countWarrants} warrants, ${data.countBulletins} bulletins`);
                    } catch (localErr) {
                        // Our words and the code: the read's own message may be the database's. The cursor stays.
                        log.error('feed import: the partner\'s records could not be read', { feedId: feed.id, ...failureOf(localErr) });
                        return feedStopped(feed, 'failed', 'error', FEED_PARTNER_UNREAD_WORDS);
                    }
                } else {
                    // External feed — SSRF-safe HTTPS fetch (DNS-pinned, no redirects).
                    feedLog.push(`Fetching external feed: ${url}`);

                    // A string check is NOT enough when WE fetch the URL: a public hostname can resolve to — or 302-redirect to —
                    // loopback/private/cloud-metadata space, and the origin holds the service-role key. safeShardFetch re-validates
                    // the URL, resolves+PINS a public address (anti-rebind), refuses 3xx, and bounds time + size. allowAnyHttpsPort:
                    // partner feeds (unlike Star Comms shards) may run on a non-443 https port — DNS pinning, not the port, is the
                    // load-bearing guard. Local *.myrsi.org feeds never reach this branch (resolved via direct DB query above). A
                    // place among the outside fetches in flight (feedFetchGate), waited for no longer than this fetch's own time, and
                    // the whole fetch inside `fetchBudget` and the pull's deadline; the answer's shape bounded before it is parsed
                    // (feedJsonWithinBounds), so an answer built to swell in the heap is refused unparsed.
                    const fetchUntil = Math.min(Date.now() + fetchBudget.totalMs, deadlineMs ?? Number.POSITIVE_INFINITY);
                    const release = await feedFetchGate.acquire(fetchUntil, feed.organization_id);
                    if (!release) return feedStopped(feed, 'failed', 'error', FEED_FETCH_BUSY_WORDS);
                    try {
                        const leftMs = fetchUntil - Date.now();
                        if (leftMs <= 0) return feedStopped(feed, 'failed', 'error', FEED_FETCH_FAILURE_WORDS.timedOut);
                        let resp: { status: number; body: string };
                        try {
                            readFrom = new Date().toISOString();
                            resp = await safeShardFetch(url, {
                                method: 'GET',
                                headers: { 'x-api-key': feedApiKey },
                                timeoutMs: Math.min(fetchBudget.idleMs, leftMs),
                                deadlineMs: leftMs,
                                maxBytes: FEED_FETCH_MAX_BYTES,
                                allowAnyHttpsPort: true,
                            });
                        } catch (fetchErr) {
                            // One fixed line, never the error's message nor the upstream body: a Node, DNS or TLS message names
                            // hosts, addresses, ports and certificate names as the platform sees them, and remote bytes once turned
                            // a blind SSRF into a read primitive. The log carries the code alone.
                            log.warn('feed import: an outside feed could not be fetched', { feedId: feed.id, ...failureOf(fetchErr) });
                            return feedStopped(feed, 'failed', 'error', feedFetchFailureWords(fetchErr));
                        }

                        if (resp.status < 200 || resp.status >= 300) {
                            // The status only, never the body. 401 and 403 are the partner refusing our key.
                            return feedStopped(feed, resp.status === 401 || resp.status === 403 ? 'refused' : 'failed', 'error', `Feed returned HTTP ${resp.status}.`);
                        }

                        if (!feedJsonWithinBounds(resp.body)) {
                            log.warn('feed import: an outside feed answered past the parse bound; nothing imported', { feedId: feed.id, bytes: resp.body.length });
                            return feedStopped(feed, 'failed', 'error', FEED_TOO_LARGE_WORDS);
                        }
                        try {
                            data = JSON.parse(resp.body);
                        } catch {
                            return feedStopped(feed, 'failed', 'error', 'Feed did not return valid JSON. Verify the URL points at the feed API endpoint.');
                        }
                    } finally {
                        release();
                    }
                }
            }

            const remoteReportCount = data.countReports ?? (data.reports?.length || 0);
            const remoteWarrantCount = data.countWarrants ?? (data.warrants?.length || 0);
            const remoteBulletinCount = data.countBulletins ?? (data.bulletins?.length || 0);
            feedLog.push(`Remote returned: ${remoteReportCount} reports, ${remoteWarrantCount} warrants, ${remoteBulletinCount} bulletins`);

            // 3b. Every copy this feed left sealed (a retraction whose delete failed) is taken back before any record is read
            //     : the partner may not offer that record again, or offer it skipped (above the ceiling, unreadable, other
            //     words), and a copy taken back only by the record's own duplicate read would then stay sealed for good. One
            //     that cannot be taken back holds the cursor (`sealedHeld`) and is said. 16.0.6 perf: the scheduled pull's
            //     probe of its chunk's sealed copies saw none of this feed's in a table: its DELETE is not sent. Any doubt
            //     (no probe, a failed or full one) sends it.
            for (const table of ['intel_reports', 'intel_bulletins'] as const) {
                if (facts && await facts.noSealedCopy(feed, table)) continue;
                if (!(await takeBackSealedCopies(feed, table))) sealedHeld = true;
            }

            // 3c. At most FEED_IMPORT_LIST_CAP records of each list this pull takes. Past it, every
            //     list is taken up to one instant and the cursor carries on from there (step 7), so nothing is skipped and nothing
            //     taken is offered again; the feed's line says the pull was partial (step 8).
            const cut = cutFeedLists({
                reports: Array.isArray(data.reports) && feed.sync_reports !== false ? data.reports : [],
                warrants: Array.isArray(data.warrants) && (adminId || given) && feed.sync_warrants !== false ? data.warrants : [],
                bulletins: Array.isArray(data.bulletins) && feed.sync_bulletins !== false ? data.bulletins : [],
            });
            if (cut.capped) data = { ...data, reports: cut.reports, warrants: cut.warrants, bulletins: cut.bulletins };
            cutHeld = cut.capped && cut.cutAt === null;

            let feedNewReports = 0;
            let feedDuplicateReports = 0;
            let feedLinkedReports = 0;
            let feedNewWarrants = 0;
            let feedDuplicateWarrants = 0;
            let feedNewBulletins = 0;
            // Imported bulletins at level 0 with no caveat carried: only these announce themselves to every intel:view
            // socket (lib/db/intelCommon.ts bulletinUnrestricted); a classified one arrives on the list alone.
            let feedNewOpenBulletins = 0;
            // A partner's bulletin with no title or no body left once cleaned: never inserted, never announced.
            let feedEmptyBulletins = 0;
            let feedReportErrors = 0;
            let feedWarrantErrors = 0;
            // Records held back because a caveat they carry matches no marker of ours (or was not sent whole).
            let feedCaveatHeld = 0;

            // 4. Process reports
            if (data.reports && Array.isArray(data.reports) && feed.sync_reports !== false) {
                for (const r of data.reports) {
                    if (deadline.passed()) break;
                    try {
                        if (!r.target_id || !r.summary) continue;
                        const maxClearance = feed.inbound_max_clearance ?? 5;
                        // Every field is the partner's word for it (lib/intelFeedImport.ts): a level or a subject type that
                        // cannot be read is a record that does not come in.
                        const reportLevel = feedLevelOf(r.classification_level);
                        const subjectType = feedSubjectTypeOf(r.subject_type);
                        const safeTarget = stripHtmlSingleLine(r.target_id, 200);
                        const safeSummary = stripHtml(r.summary, 8000);
                        if (reportLevel === null || subjectType === null || safeTarget === '' || safeSummary === '') {
                            feedReportErrors++;
                            continue;
                        }
                        if (reportLevel > maxClearance) continue;
                        const externalId = feedExternalIdOf(r.id);
                        const normalizedSummary = normalizeString(safeSummary);

                        // Check if already imported from this feed (by external_id + source_feed_id). A failed read is not
                        // "none": the record does not come in and the cursor stays. A copy still sealed is not an import: it is
                        // taken back first. A list (no unique key holds one per id), so two stored copies are still "exists",
                        // never a failed read.
                        const { data: sameExternal, error: externalErr } = externalId === null ? { data: [], error: null } : await supabase.from('intel_reports')
                            .select('id, source_feed_id, classification_level')
                            .eq('external_id', externalId)
                            .eq('source_feed_id', feed.id)
                            .eq('organization_id', feed.organization_id)
                            .limit(20);
                        if (externalErr) {
                            recordUnchecked = true;
                            feedReportErrors++;
                            log.error('report duplicate read failed', { feedId: feed.id, code: externalErr.code ?? null });
                            continue;
                        }
                        const sealedExternal = (sameExternal ?? []).filter((m) => sealedCopyOf(feed, m)).map((m) => m.id);
                        if (sealedExternal.length > 0 && !(await takeBackSealedCopies(feed, 'intel_reports', sealedExternal))) {
                            sealedHeld = true;
                            feedReportErrors++;
                            continue;
                        }
                        if ((sameExternal ?? []).some((m) => !sealedCopyOf(feed, m))) {
                            feedDuplicateReports++;
                            continue;
                        }

                        // Check for content match within THIS org only.
                        // ESCAPED + CAPPED: target_id here is supplied by a PARTNER
                        // org's feed, i.e. untrusted external input. A '%' widened
                        // the dedupe candidate set from "reports about this target"
                        // to "every report in the org", letting a hostile feed claim
                        // an unrelated local report (stamping external_id /
                        // source_feed_id onto it) and forcing a full scan per
                        // inbound row.
                        const { data: internalMatches, error: internalErr } = await supabase.from('intel_reports')
                            .select('id, summary, external_id, source_feed_id, classification_level, origin, created_by_id, source_organization_id')
                            .ilike('target_id', escapeLikePattern(safeTarget))
                            .eq('organization_id', feed.organization_id)
                            .limit(200);
                        if (internalErr) {
                            recordUnchecked = true;
                            feedReportErrors++;
                            log.error('report duplicate read failed', { feedId: feed.id, code: internalErr.code ?? null });
                            continue;
                        }

                        const sameWords = (internalMatches || []).filter((m) => normalizeString(m.summary) === normalizedSummary);
                        const sealedCopies = sameWords.filter((m) => sealedCopyOf(feed, m)).map((m) => m.id);
                        if (sealedCopies.length > 0 && !(await takeBackSealedCopies(feed, 'intel_reports', sealedCopies))) {
                            sealedHeld = true;
                            feedReportErrors++;
                            continue;
                        }
                        const existingInternal = sameWords.find((m) => !sealedCopyOf(feed, m) && (!given || mayStandFor(feed, m, externalId)));

                        if (existingInternal) {
                            // Link an imported copy that names no source yet. A record of ours (a member's, or one whose
                            // member has gone: its origin says so) and one shared by another org keep the source they have:
                            // a partner sending our own words back never puts its name on them.
                            if (!existingInternal.external_id && existingInternal.origin === 'ext' && existingInternal.created_by_id === null
                                && existingInternal.source_feed_id === null && existingInternal.source_organization_id === null) {
                                await supabase.from('intel_reports').update({
                                    external_id: externalId,
                                    source_feed_id: feed.id,
                                    external_author: feed.label
                                }).eq('id', existingInternal.id).eq('organization_id', feed.organization_id);
                                feedLinkedReports++;
                            } else {
                                given?.alreadyHere('reports', r.id);
                                feedDuplicateReports++;
                            }
                        } else {
                            // Insert new report. Its caveat codes are validated and capped exactly as the bulletin path
                            // below does: the array is partner-supplied and every element lands in a PostgREST `in.(…)`
                            // query string. With any, it is written sealed (FEED_IMPORT_SEALED_LEVEL).
                            const reportMarkerCodes = feedMarkerCodes(r.limiting_markers);
                            if (!feedCaveatsWhole(r.limiting_markers)) {
                                // A caveat we cannot carry is one we cannot honour. Not written; the cursor stays.
                                feedCaveatHeld++;
                                retracted = true;
                                log.warn('report held back: its caveats were not sent whole', { feedId: feed.id });
                                continue;
                            }
                            const { data: inserted, error: insertErr } = await supabase.from('intel_reports').insert({
                                // Remote-feed content is untrusted — sanitize exactly as
                                // the local createIntelReport path does (stored-content parity).
                                target_id: safeTarget,
                                subject_type: subjectType,
                                threat_level: feedThreatLevelOf(r.threat_level),
                                tags: feedTagsOf(r.tags),
                                summary: safeSummary,
                                affiliated_org: stripHtmlSingleLine(r.affiliated_org, 200) || null,
                                created_at: feedInstantOf(r.created_at, Date.now()),
                                source_feed_id: feed.id,
                                external_id: externalId,
                                external_author: feed.label,
                                created_by_id: null,
                                // A partner's record. 024 defaults origin to 'local' (our own), and every blocked-source rule
                                // and the assessment's own-versus-foreign split key on 'ext'.
                                origin: 'ext',
                                classification_level: reportMarkerCodes.length > 0 ? FEED_IMPORT_SEALED_LEVEL : reportLevel,
                                organization_id: feed.organization_id
                            }).select('id').single();

                            if (insertErr) {
                                feedReportErrors++;
                                log.error('report insert failed', { feedId: feed.id, code: insertErr.code ?? null });
                                continue;
                            }

                            // Attach limiting markers from the source feed (match by code), then unseal.
                            let carriedMarkerIds: number[] = [];
                            if (inserted && reportMarkerCodes.length > 0) {
                                // Org-scoped, so a code this org has not defined resolves to
                                // nothing — a hostile feed cannot attach another tenant's
                                // marker definitions (no cross-org BOLA).
                                const { data: localMarkers, error: markerErr } = await supabase.from('security_limiting_markers')
                                    .select('id, code')
                                    .eq('organization_id', feed.organization_id)
                                    .in('code', reportMarkerCodes);

                                // The failure's code only, never the database's message (it reaches the log below).
                                let failure: string | null = markerErr ? (markerErr.code ?? 'error') : null;
                                // Every carried code must match a marker of ours, or the copy is retracted (out of sight, the
                                // cursor kept) and the sync says why.
                                if (!failure && !caveatsAllMatched(reportMarkerCodes, localMarkers ?? [])) {
                                    failure = 'unmatched_caveat';
                                    feedCaveatHeld++;
                                }
                                if (!failure && localMarkers && localMarkers.length > 0) {
                                    const { error: linkErr } = await supabase.from('intel_report_limiting_markers').insert(
                                        localMarkers.map((m) => ({ report_id: inserted.id, marker_id: m.id }))
                                    );
                                    if (linkErr) failure = linkErr.code ?? 'error';
                                    else carriedMarkerIds = localMarkers.map((m) => m.id);
                                }
                                if (!failure) {
                                    // Its answer is read: no row is the copy taken back meanwhile (another pull of this feed beside
                                    // this one), a failure as a refused unseal is: not counted, the cursor held.
                                    const { data: unsealed, error: unsealErr } = await supabase.from('intel_reports')
                                        .update({ classification_level: reportLevel })
                                        .eq('id', inserted.id)
                                        .eq('organization_id', feed.organization_id)
                                        .select('id');
                                    if (unsealErr) failure = unsealErr.code ?? 'error';
                                    else if (((unsealed ?? []) as unknown[]).length === 0) failure = 'taken_back';
                                }

                                if (failure) {
                                    // RETRACT THE ROW. The previous version of this block said
                                    // "Do NOT leave the report unlabelled" and then did exactly
                                    // that: it logged, fell through, and counted the import — so
                                    // a report whose source marked it as compartmented was stored
                                    // with NO markers at all. classification_level still gated by
                                    // clearance, but the compartment restriction was silently
                                    // dropped, which is the half markers exist for.
                                    //
                                    // Deleting the just-inserted row is the only honest option:
                                    // the source re-offers it on the next sync because a retraction
                                    // holds the cursor (`retracted`, step 7) and the pull is failed,
                                    // whereas an unmarked copy persists and is never corrected.
                                    // The same holds when the caveat links or the unseal fail.
                                    // A retraction whose delete fails leaves the copy sealed (out of sight): counted apart, and the
                                    // next pull takes it back before it imports the record (takeBackSealedCopies).
                                    log.error('report marker import failed — retracting the unlabelled row', {
                                        feedId: feed.id, code: failure,
                                    });
                                    const { error: retractErr } = await supabase.from('intel_reports')
                                        .delete()
                                        .eq('id', inserted.id)
                                        .eq('organization_id', feed.organization_id);
                                    if (retractErr) {
                                        sealedHeld = true;
                                        log.error('report retraction failed: the copy stays sealed', { feedId: feed.id, code: retractErr.code ?? null });
                                    } else {
                                        // A copy another pull took back meanwhile is its own reason, not a caveat failure.
                                        if (failure === 'taken_back') takenBack = true; else retracted = true;
                                        // A retraction for anything but a caveat rule (a lookup, link or unseal that failed) fails the pull.
                                        if (failure !== 'taken_back' && failure !== 'unmatched_caveat') retractedByFault = true;
                                    }
                                    if (failure !== 'unmatched_caveat') feedReportErrors++;
                                    continue;
                                }
                            }

                            feedNewReports++;
                            tally.reports++;
                            if (inserted) {
                                pulled.push({
                                    id: inserted.id, target_id: safeTarget, subject_type: subjectType,
                                    level: reportLevel, markers: carriedMarkerIds,
                                });
                            }
                        }
                    } catch (reportErr) {
                        feedReportErrors++;
                        log.error('error processing report from feed', { feedId: feed.id, ...failureOf(reportErr) });
                    }
                }
            }

            // 5. Process warrants (scoped to this org)
            if (data.warrants && Array.isArray(data.warrants) && (adminId || given) && feed.sync_warrants !== false) {
                for (const w of data.warrants) {
                    if (deadline.passed()) break;
                    try {
                        // Remote content, as a local writer would have stored it: text stripped and bounded, the action and
                        // status in their enums, a real date, the partner's id only when it is one.
                        const advisory = feedAdvisoryOf(w, Date.now());
                        if (!advisory) continue;

                        // By the partner's own id and this feed first, whatever handle the copy was stored under; only when that
                        // finds nothing, by subject and words, compared here: a reason is too long for a filter, and a stored one may
                        // be from before it was cleaned. A read that failed imports nothing, never a second copy, and holds the
                        // cursor (step 7), so the next pull offers the advisory again.
                        let existing = false;
                        if (advisory.external_id !== null) {
                            const sameId = await supabase.from('warrants')
                                .select('id')
                                .eq('organization_id', feed.organization_id)
                                .eq('source_feed_id', feed.id)
                                .eq('external_id', advisory.external_id)
                                .limit(1);
                            if (sameId.error) {
                                advisoryUnchecked = true;
                                feedWarrantErrors++;
                                log.error('advisory duplicate read failed', { feedId: feed.id, code: sameId.error.code ?? null });
                                continue;
                            }
                            existing = (sameId.data ?? []).length > 0;
                        }
                        if (!existing) {
                            const sameHandle = await supabase.from('warrants')
                                .select('id, reason, external_id, source_feed_id')
                                .ilike('target_rsi_handle', escapeLikePattern(advisory.target_rsi_handle))
                                .eq('organization_id', feed.organization_id)
                                .order('id')
                                .limit(200);
                            if (sameHandle.error) {
                                advisoryUnchecked = true;
                                feedWarrantErrors++;
                                log.error('advisory duplicate read failed', { feedId: feed.id, code: sameHandle.error.code ?? null });
                                continue;
                            }
                            existing = (sameHandle.data ?? []).some((m) => (advisory.external_id !== null && m.external_id === advisory.external_id && m.source_feed_id === feed.id)
                                || ((!given || mayStandFor(feed, m, advisory.external_id)) && sameFeedReason(m.reason, advisory.reason)));
                            if (existing) given?.alreadyHere('warrants', (w as { id?: unknown }).id);
                        }

                        if (!existing) {
                            const { error: advisoryErr } = await supabase.from('warrants').insert({
                                ...advisory,
                                source_feed_id: feed.id,
                                issued_by: adminId ?? null,
                                organization_id: feed.organization_id
                            });
                            if (advisoryErr) {
                                // Never holds the cursor: a row the database refuses would be offered again for ever.
                                feedWarrantErrors++;
                                log.error('advisory insert failed', { feedId: feed.id, code: advisoryErr.code ?? null });
                                continue;
                            }
                            feedNewWarrants++;
                            tally.warrants++;
                        } else {
                            feedDuplicateWarrants++;
                        }
                    } catch (warrantErr) {
                        feedWarrantErrors++;
                        log.error('error processing warrant from feed', { feedId: feed.id, ...failureOf(warrantErr) });
                    }
                }
            }

            // 6. Process bulletins
            if (data.bulletins && Array.isArray(data.bulletins) && feed.sync_bulletins !== false) {
                for (const b of data.bulletins) {
                    if (deadline.passed()) break;
                    try {
                        if (!b.title || !b.body) continue;

                        // INBOUND CLEARANCE CEILING. feed.inbound_max_clearance was
                        // applied to reports and to nothing else, while the External
                        // Feeds card presents ONE "Max Inbound Clearance" selector on
                        // the same row as three per-channel sync toggles — so an admin
                        // setting it to Level 0 reasonably believed no classified
                        // partner material would enter their org, and the partner's
                        // Level 5 bulletins arrived anyway.
                        //
                        // Warrants carry no classification_level column at all, so
                        // reports and bulletins are the only two channels the ceiling
                        // can govern; this closes the second of the two.
                        // Same shape as the reports ceiling twelve blocks above,
                        // deliberately — including the `?? 5` default, so the two
                        // channels cannot drift apart again.
                        const maxClearance = feed.inbound_max_clearance ?? 5;
                        const bulletinLevel = feedLevelOf(b.classification_level);
                        if (bulletinLevel === null || bulletinLevel > maxClearance) continue;

                        // Remote-feed content is untrusted — sanitize exactly as the
                        // local createIntelBulletin path does. Strip the title once so
                        // the dedup check and the insert agree on the stored value.
                        const safeTitle = stripHtmlSingleLine(b.title, 200);
                        const safeBody = stripHtml(b.body, 8000);
                        if (!safeTitle || !safeBody) { feedEmptyBulletins++; continue; }
                        // Check for existing bulletin by title match within org. A failed read is not "none": the bulletin
                        // does not come in (nor is it announced again) and the cursor stays. A copy this feed left sealed is
                        // taken back first. A list, so two stored under one title are still "exists".
                        const { data: sameTitle, error: sameTitleErr } = await supabase.from('intel_bulletins')
                            .select('id, source_feed_id, source_organization_name, classification_level')
                            .eq('title', safeTitle)
                            .eq('organization_id', feed.organization_id)
                            .limit(20);
                        if (sameTitleErr) {
                            recordUnchecked = true;
                            log.error('bulletin duplicate read failed', { feedId: feed.id, code: sameTitleErr.code ?? null });
                            continue;
                        }
                        const sealedBulletins = (sameTitle ?? []).filter((m) => sealedCopyOf(feed, m)).map((b) => b.id);
                        if (sealedBulletins.length > 0 && !(await takeBackSealedCopies(feed, 'intel_bulletins', sealedBulletins))) {
                            sealedHeld = true;
                            continue;
                        }
                        // A partner's with a number is known by it (the insert says if it is here): by its title only against a received copy without one
                        const numbered = given?.bulletinId((b as { id?: unknown }).id) !== undefined;
                        const existingBulletin = (sameTitle ?? []).some((m) => !sealedCopyOf(feed, m)
                            && (!numbered || (m.source_organization_name !== null && !madeHere(m.id) && (m.source_feed_id === null || m.source_feed_id === feed.id))));
                        if (existingBulletin) given?.alreadyHere('bulletins', (b as { id?: unknown }).id);

                        if (!existingBulletin) {
                            // Migration 024 holds the window to 0..10080 (CHECK intel_bulletins_duration_window): a partner's
                            // window is clamped into 1 minute to 7 days, never the indefinite 0, and its expiry never runs past
                            // now + that window (a v15 partner sends no window and pins a bulletin with a far expiry).
                            const durationMinutes = feedBulletinWindowOf(b.duration_minutes);
                            const expiresAt = feedBulletinExpiryOf(b.expires_at, durationMinutes, Date.now());
                            // CAPPED: the code array is remote JSON from a partner org, i.e. attacker-controlled if that
                            // partner is hostile, and .in() serialises every element into the request URL. Take only the
                            // first FEED_MARKER_CODE_CAP well-formed string codes. With any, it is written sealed.
                            const codes = feedMarkerCodes(b.limiting_markers);
                            if (!feedCaveatsWhole(b.limiting_markers)) {
                                feedCaveatHeld++;
                                retracted = true;
                                log.warn('bulletin held back: its caveats were not sent whole', { feedId: feed.id });
                                continue;
                            }
                            const { data: insertedBulletin, error: bulletinInsertErr } = await supabase.from('intel_bulletins').insert({
                                ...(given ? { id: given.bulletinId((b as { id?: unknown }).id) } : {}),
                                title: safeTitle,
                                body: safeBody,
                                threat_level: feedBulletinThreatOf(b.threat_level),
                                location: stripHtmlSingleLine(b.location, 200) || null,
                                duration_minutes: durationMinutes,
                                expires_at: expiresAt,
                                classification_level: codes.length > 0 ? FEED_IMPORT_SEALED_LEVEL : bulletinLevel,
                                created_at: feedInstantOf(b.created_at, Date.now()),
                                // PROVENANCE STAMP — marks this row as RECEIVED, not authored here.
                                // getPublicFeedData excludes stamped rows, so org B cannot re-export
                                // org A's bulletin onward to org C, a party A never shared with.
                                // Without it the existing `.is('source_bulletin_id', null)` guard was
                                // inert for feed imports: source_bulletin_id FKs a LOCAL bulletin id,
                                // and the remote id is not one, so it could never be populated here.
                                source_organization_name: feed.label,
                                // 026: the feed itself, which the blocked-source filter reads (the label only where it is unset).
                                source_feed_id: feed.id,
                                organization_id: feed.organization_id
                            }).select('id').single();

                            // The partner changed its title: the copy we have stays
                            if (given && bulletinInsertErr?.code === '23505') continue;
                            if (bulletinInsertErr) {
                                log.error('bulletin insert failed', { feedId: feed.id, code: bulletinInsertErr.code ?? null });
                                continue;
                            }

                            let carriedMarkers = 0;
                            // Carry the source's limiting markers across by code, mirroring the
                            // report path above. An imported bulletin used to land with NO markers
                            // at all, so a code the importing org has configured sync_restricted
                            // could never match it — the exclusion had nothing to key on.
                            if (insertedBulletin && codes.length > 0) {
                                // The lookup is org-scoped, so a code that does not exist in THIS
                                // org resolves to nothing — a hostile feed cannot attach a marker
                                // the importing org has not defined itself (no cross-org BOLA).
                                const { data: localMarkers, error: markerErr } = await supabase.from('security_limiting_markers')
                                    .select('id, code')
                                    .eq('organization_id', feed.organization_id)
                                    .in('code', codes);

                                let failure: string | null = markerErr ? (markerErr.code ?? 'error') : null;
                                // As the report's (one rule, caveatsAllMatched).
                                if (!failure && !caveatsAllMatched(codes, localMarkers ?? [])) {
                                    failure = 'unmatched_caveat';
                                    feedCaveatHeld++;
                                }
                                if (!failure && localMarkers && localMarkers.length > 0) {
                                    const { error: linkErr } = await supabase.from('intel_bulletin_limiting_markers').insert(
                                        localMarkers.map((m) => ({ bulletin_id: insertedBulletin.id, marker_id: m.id }))
                                    );
                                    if (linkErr) failure = linkErr.code ?? 'error';
                                    else carriedMarkers = localMarkers.length;
                                }
                                if (!failure) {
                                    // No row is the copy taken back meanwhile, as the report's.
                                    const { data: unsealed, error: unsealErr } = await supabase.from('intel_bulletins')
                                        .update({ classification_level: bulletinLevel })
                                        .eq('id', insertedBulletin.id)
                                        .eq('organization_id', feed.organization_id)
                                        .select('id');
                                    if (unsealErr) failure = unsealErr.code ?? 'error';
                                    else if (((unsealed ?? []) as unknown[]).length === 0) failure = 'taken_back';
                                }

                                if (failure) {
                                    // RETRACT THE ROW, for the reason the report path above gives.
                                    // This comment already said "Log and move on without counting
                                    // it" — and then counted it, leaving an unmarked copy of
                                    // compartmented content in place permanently.
                                    log.error('bulletin marker import failed — retracting the unlabelled row', {
                                        feedId: feed.id, code: failure,
                                    });
                                    const { error: retractErr } = await supabase.from('intel_bulletins')
                                        .delete()
                                        .eq('id', insertedBulletin.id)
                                        .eq('organization_id', feed.organization_id);
                                    if (retractErr) {
                                        sealedHeld = true;
                                        log.error('bulletin retraction failed: the copy stays sealed', { feedId: feed.id, code: retractErr.code ?? null });
                                    } else {
                                        if (failure === 'taken_back') takenBack = true; else retracted = true;
                                        if (failure !== 'taken_back' && failure !== 'unmatched_caveat') retractedByFault = true;
                                    }
                                    continue;
                                }
                            }

                            feedNewBulletins++;
                            if (bulletinLevel === 0 && carriedMarkers === 0) feedNewOpenBulletins++;
                            tally.bulletins++;
                        }
                    } catch (bulletinErr) {
                        log.error('error processing bulletin from feed', { feedId: feed.id, ...failureOf(bulletinErr) });
                    }
                }
            }

            // 7. Update last_synced_at, unless the pull stopped at its deadline, an advisory could not be checked or a record was
            //    retracted (or left sealed), or a report's or bulletin's duplicate read failed: the cursor stays where it was, so
            //    the rest is offered again (never skipped). A cut pull carries on from its cut, not from now; one that could not
            //    be cut stays where it was.
            const cursorHeld = deadline.stopped || advisoryUnchecked || retracted || takenBack || recordUnchecked || sealedHeld || cutHeld;
            //    An uncut pull carries on from the instant just before the partner's records were read (`readFrom`), never from
            //    the end of the import: a record written while the pull ran is offered again, never skipped. With
            //    cursorToCaller the instant is answered for the caller's own (claim-guarded) write.
            if (!cursorHeld) {
                const next = cut.cutAt ?? readFrom;
                if (cursorToCaller) cursorOut = next;
                else {
                    await supabase.from('trusted_intel_feeds').update({ last_synced_at: next })
                        .eq('id', feed.id).eq('organization_id', feed.organization_id);
                }
            }

            if (given) given.held = feedCaveatHeld;

            // 8. Build result summary for this feed
            // First, push diagnostic log entries
            for (const logEntry of feedLog) {
                feedResults.push({ label: feed.label, status: 'info', message: logEntry });
            }
            if (deadline.stopped) {
                feedResults.push({ label: feed.label, status: 'warning', message: 'The pull ran out of time and stopped. The rest comes in on the next pull.' });
            }
            if (advisoryUnchecked) {
                feedResults.push({ label: feed.label, status: 'warning', message: 'An advisory could not be checked against ours and did not come in. The next pull tries it again.' });
            }
            if (retracted) {
                feedResults.push({ label: feed.label, status: 'warning', message: 'A record\'s caveats could not be carried, so it did not come in. The next pull tries it again.' });
            }
            if (takenBack) {
                feedResults.push({ label: feed.label, status: 'warning', message: FEED_TAKEN_BACK_WORDS });
            }
            if (sealedHeld) {
                feedResults.push({ label: feed.label, status: 'warning', message: 'A record\'s caveats could not be carried and its copy could not be taken back. It stays sealed and out of sight, and the next pull takes it back and tries again.' });
            }
            if (recordUnchecked) {
                feedResults.push({ label: feed.label, status: 'warning', message: 'Some records could not be checked against ours and did not come in. They come in on the next pull.' });
            }

            // TRUNCATION, not withheld volume. Those numbers tell a key-holding ally
            // exactly how much intel it is NOT cleared to see, which is precisely what
            // the HTTP path's allowlist rebuild exists to withhold, and they are no
            // longer on the wire at all.
            //
            // What IS worth telling the importing admin is that the source saturated
            // its row cap: on saturation the rows that fall off are the OLDEST in the
            // window, and this sync advances its cursor past them, so they are never
            // requested again. That is data loss and it should be visible.
            if (data._meta?.truncated === true) {
                feedResults.push({
                    label: feed.label, status: 'warning',
                    message: 'Source feed saturated its row cap. Older rows in this window were dropped and will not be re-offered.',
                });
            }

            const parts: string[] = [];
            if (remoteReportCount === 0 && remoteWarrantCount === 0 && remoteBulletinCount === 0) {
                parts.push('Remote feed returned 0 records (check their Outbound Sharing Policy)');
            } else {
                if (feedNewReports > 0) parts.push(`${feedNewReports} new report(s)`);
                if (feedNewWarrants > 0) parts.push(`${feedNewWarrants} new warrant(s)`);
                if (feedNewBulletins > 0) parts.push(`${feedNewBulletins} new bulletin(s)`);
                if (feedDuplicateReports > 0) parts.push(`${feedDuplicateReports} duplicate report(s) skipped`);
                if (feedLinkedReports > 0) parts.push(`${feedLinkedReports} existing report(s) linked`);
                if (feedDuplicateWarrants > 0) parts.push(`${feedDuplicateWarrants} duplicate warrant(s) skipped`);
                if (feedEmptyBulletins > 0) parts.push(`${feedEmptyBulletins} empty bulletin(s) skipped`);
                if (feedReportErrors > 0) parts.push(`${feedReportErrors} report(s) failed to import`);
                if (feedWarrantErrors > 0) parts.push(`${feedWarrantErrors} warrant(s) failed to import`);
                if (feedCaveatHeld > 0) parts.push(FEED_CAVEAT_HELD_WORDS(feedCaveatHeld));
                if (parts.length === 0) parts.push('All records already exist locally');
            }

            const hasNew = feedNewReports > 0 || feedNewWarrants > 0 || feedNewBulletins > 0;
            feedResults.push({
                label: feed.label,
                status: cut.capped || feedReportErrors > 0 || feedWarrantErrors > 0 || feedCaveatHeld > 0 ? 'warning' : hasNew ? 'success' : 'info',
                // A cut pull's line says it was partial.
                message: cut.capped ? `${FEED_PARTIAL_WORDS} ${parts.join(', ')}` : parts.join(', '),
            });

            // Realtime: feed-synced inserts previously emitted NOTHING, so other
            // clients never saw imported intel/warrants until a manual refetch.
            // Signal once per feed, id-LESS (imports are batched + admin-triggered)
            // → clients fall back to a full gated subset refetch.
            if (feedNewReports > 0) await broadcastIntelUpdate(feed.organization_id);
            if (feedNewBulletins > 0) await broadcastBulletinUpdate(feed.organization_id, feedNewOpenBulletins > 0 ? { type: 'new_bulletin' } : {});
            if (feedNewWarrants > 0) await broadcastToOrg(feed.organization_id, 'intel_update', {});

            // A record this pull brought in that names our live member tells the intel:manage holders who clear it,
            // generic, never the record's words. Best-effort: it never fails the pull.
            if (pulled.length > 0 && given?.tells !== false) {
                const told = await noticePulledNamesOurPeople(feed.organization_id, pulled);
                if (given) given.told = told;
            }

        } catch (err) {
            log.error('error syncing feed', { feedId: feed.id, ...failureOf(err) });
            feedResults.push({
                label: feed.label, status: 'error',
                message: 'Unexpected error during feed sync.'
            });
            return { ...tally, feedResults, outcome: 'failed' };
        }
    }

    // A pull whose cursor stayed did not finish: `failed`, whatever it brought in (counted in the tally). A cut pull whose
    // cursor moved to its cut is `ok`: the rest comes in on the next pull. One held back by a caveat rule alone is `held`.
    const failedPull = deadline.stopped || advisoryUnchecked || retractedByFault || takenBack || recordUnchecked || sealedHeld || cutHeld === true;
    const outcome: FeedPullOutcome = failedPull ? 'failed' : retracted ? 'held' : 'ok';
    return cursorOut !== undefined ? { ...tally, feedResults, outcome, cursor: cursorOut } : { ...tally, feedResults, outcome };
}

// --- INTEL BULLETINS ---

function broadcastBulletinUpdate(organizationId?: string, eventData?: Record<string, unknown>) {
    broadcastToOrg(organizationId, 'bulletin_update', eventData || {});
}

// The clearance scalar SQL pre-filter:
// scope a report query to classification_level NULL or <= the viewer's level so
// above-clearance bodies never leave the DB. intel:manage bypass via
// INT4_MAX (the int4 column ceiling — see the INT4_MAX note; do NOT substitute
// Number.MAX_SAFE_INTEGER, it overflows int4). This is the clearance leg only. The per-report
// marker rule CAN be expressed in PostgREST — as an anti-join on an aliased embed (see
// applyMarkerGate; intel:search uses it) — and every other report read here still
// enforces it post-fetch with viewerCanSeeReport. Returns a PostgREST `.or()` filter string.
function clearanceOrFilter(viewer?: IntelViewerCtx): string {
    const lvl = canBypassClearance(viewer)
        ? INT4_MAX
        : Math.max(0, Math.floor(Number(viewer?.clearanceLevel?.level) || 0));
    return `classification_level.is.null,classification_level.lte.${lvl}`;
}

// The single-report clearance+marker gate, a POST-FETCH filter on the v15 report reads (intel:search, the by-id read and
// the content report) so above-clearance / unmet-marker report bodies never reach the browser. Rule: intel:manage bypass;
// the report's own author always sees it; classification_level <= viewer level; and EVERY limiting marker on the report
// is held by the viewer (AND-all). Fail-closed: absent viewer = level 0, no markers. Operates on the mapped
// HydratedIntelligenceReport (classificationLevel, limitingMarkers[].id, createdBy.id).
function viewerCanSeeReport(r: HydratedIntelligenceReport, viewer?: IntelViewerCtx): boolean {
    if (canBypassClearance(viewer)) return true; // intel:manage sees all
    const userLevel = Math.max(0, Math.floor(Number(viewer?.clearanceLevel?.level) || 0));
    const userMarkers = new Set<number>((viewer?.limitingMarkers || []).map(m => m.id));
    const viewerId = viewer?.id;
    // Author bypass — client reads createdBy?.id (mapper sets no createdById on
    // reports), with a defensive fall-through to a createdById if ever present.
    const authorId = r.createdBy?.id ?? (r as { createdById?: number }).createdById;
    if (viewerId && authorId === viewerId) return true; // creator always sees own
    if ((r.classificationLevel ?? 0) > userLevel) return false;
    const lm = r.limitingMarkers;
    if (lm && lm.length > 0) return lm.every((m) => userMarkers.has(m.id));
    return true;
}

/** Allies one bulletin share reads (an org with more Active alliances than this shares with the first, logged). */
const ALLY_SHARE_CAP = 500;
type ShareBulletinRow = Pick<Tables<'intel_bulletins'>, 'id' | 'organization_id' | 'title' | 'body' | 'threat_level' | 'location'
    | 'duration_minutes' | 'expires_at' | 'classification_level' | 'subject_id' | 'subject_kind' | 'subject_handle'>;

/**
 * Copy one of our bulletins, raised with "Share with allies", to our allies; any other goes to nobody. Per partner we hold an Active Alliance with, OUR
 * agreement with them decides it (lib/db/feedScope.ts decideRecord, the feed's own rules): no live agreement is `unsigned`; bulletins off is `kind_off`;
 * any caveat is `caveat` (the copy is written without our markers, so a caveated bulletin is never copied); above the LOWER of the agreement's ceiling and
 * the org's is `ceiling`; places off sends the copy with its location cut (`places_stripped`); a bulletin about our live member or Client is never copied
 * (a failed read of it shares nothing). EVERY partner's outcome is ledgered (sent, or withheld with its reason), once per outcome and reason. A copy whose
 * ledger line cannot be written is taken back (never a share the ledger does not know); a partner whose agreement cannot be read is skipped (logged), never
 * sent on a guess. Never throws (the bulletin is raised; its caller logs).
 */
export async function shareBulletinWithAllies(bulletinId: string, sourceOrgId: string) {
    if (!sourceOrgId) throw new Error('shareBulletinWithAllies: sourceOrgId is required');
    const srcOrgId = requireUuid(sourceOrgId, 'sourceOrgId');
    // 1. The bulletin, scoped to the source org so a caller can only federate ITS OWN bulletins to ITS allies — a bare
    //    by-id fetch would let an attacker-supplied bulletinId share another org's intel out through the caller's alliances.
    const { data: found, error: fetchErr } = await supabase.from('intel_bulletins')
        .select('id, organization_id, title, body, threat_level, location, duration_minutes, expires_at, classification_level, subject_id, subject_kind, subject_handle')
        .eq('id', bulletinId)
        .eq('organization_id', srcOrgId)
        .eq('shared_with_allies', true)
        .maybeSingle();
    const bulletin = found as ShareBulletinRow | null;
    if (fetchErr || !bulletin) {
        log.error('ally share: failed to fetch bulletin', { bulletinId, code: fetchErr?.code ?? null });
        return;
    }
    // Its caveats (the link table has no org of its own: guarded by the bulletin's org-scoped read above). A failed read
    // shares nothing.
    const { data: caveatRows, error: caveatErr } = await supabase.from('intel_bulletin_limiting_markers')
        .select('marker_id').eq('bulletin_id', bulletin.id).limit(1);
    if (caveatErr) {
        log.error('ally share: the bulletin\'s caveats could not be read; nothing shared', { bulletinId, code: caveatErr.code });
        return;
    }
    const caveated = ((caveatRows ?? []) as unknown[]).length > 0;
    const level = Math.max(0, Math.floor(Number(bulletin.classification_level) || 0));

    // 2. The org's own ceiling (fail-safe 0 when it cannot be read: nothing above level 0 leaves).
    const sharingConfig = await getIntelSharingConfig(srcOrgId);
    const rawCeiling = (sharingConfig as { maxShareableClearance?: unknown } | null)?.maxShareableClearance;
    const orgCeiling = typeof rawCeiling === 'number' && Number.isSafeInteger(rawCeiling) && rawCeiling >= 0 ? rawCeiling : 0;

    // 3. Every Active Alliance this org is a party to.
    const { data: pairRows, error: pairErr } = await supabase.from('org_alliances')
        .select('id, org_a_id, org_b_id')
        .or(`org_a_id.eq.${srcOrgId},org_b_id.eq.${srcOrgId}`)
        .eq('status', 'Active')
        .eq('type', 'Alliance')
        .order('id', { ascending: true })
        .limit(ALLY_SHARE_CAP);
    if (pairErr) {
        log.error('ally share: the alliances could not be read; nothing shared', { bulletinId, code: pairErr.code });
        return;
    }
    const pairs = (pairRows ?? []) as Array<{ id: string; org_a_id: string; org_b_id: string }>;
    if (pairs.length === 0) return;
    if (pairs.length >= ALLY_SHARE_CAP) log.warn('ally share: more alliances than one share reads; the first are decided', { organizationId: srcOrgId });

    const { data: profile } = await supabase.from('org_directory_profiles')
        .select('display_name')
        .eq('organization_id', srcOrgId)
        .maybeSingle();
    const sourceOrgName = (profile as { display_name?: string | null } | null)?.display_name || 'Allied Org';
    const feedClient = supabase as unknown as FeedClient;
    const ledgerClient = supabase as unknown as LedgerClient;
    // A bulletin about our live member or Client never leaves (the feed's rule, every partner withheld with its line).
    let ourPerson: 'member' | 'client' | null;
    try {
        ourPerson = (await reportsNamingOurPeople(feedClient, srcOrgId, [bulletinPerson(bulletin)], async () => {
            const id = (await getSystemRoles(srcOrgId))?.client?.id;
            return typeof id === 'number' ? id : null;
        })).get(bulletin.id) ?? null;
    } catch (err) {
        log.error('ally share: whether the bulletin names our people could not be read; nothing shared', { bulletinId, ...failureOf(err) });
        return;
    }

    let sent = 0;
    for (const pair of pairs) {
        const allyOrgId = pair.org_a_id === srcOrgId ? pair.org_b_id : pair.org_b_id === srcOrgId ? pair.org_a_id : null;
        if (!allyOrgId || allyOrgId === srcOrgId) continue;
        const pull = { organizationId: srcOrgId, partnerOrgId: allyOrgId, allianceId: pair.id, keyId: null };
        try {
            const agreement = await readLiveAgreement(feedClient, srcOrgId, pair.id, allyOrgId);
            const decision = agreement
                ? decideRecord({ kind: 'bulletin', level, caveat: caveated, hasPlace: !!bulletin.location, ourPerson },
                    { kind: 'alliance', keyId: '', allianceId: pair.id, partnerOrgId: allyOrgId, agreement }, orgCeiling)
                : { outcome: 'withheld' as const, reason: 'unsigned' as const };
            if (decision.outcome === 'withheld') {
                await appendShareLedger(ledgerClient, pull, [{ kind: 'bulletin', recordId: bulletin.id, level, outcome: 'withheld', reason: decision.reason }]);
                continue;
            }

            // The line BEFORE the copy (serveFeed's order): a failed write throws and nothing is copied; a copy that then
            // fails to insert leaves the ledger over-recording, the safe direction. Once per outcome, so a copy already
            // there (shared before, or left by a write that failed after it) gets its line here too, and never twice.
            await appendShareLedger(ledgerClient, pull, [{ kind: 'bulletin', recordId: bulletin.id, level, outcome: 'sent', reason: decision.reason }]);

            // Deduplicate: a copy already in that org for this bulletin (shared before) is not written again.
            const { data: existing, error: existErr } = await supabase.from('intel_bulletins')
                .select('id')
                .eq('organization_id', allyOrgId)
                .eq('source_bulletin_id', bulletin.id)
                .limit(1);
            if (existErr) throw new Error('the ally\'s copies could not be read');
            if (((existing ?? []) as unknown[]).length > 0) continue;

            // .select('id') so the ally-org emit below can carry the ally COPY's
            // id (each org's clients patch their own org-scoped row by id).
            const { data: allyCopy, error: insertErr } = await supabase.from('intel_bulletins').insert({
                organization_id: allyOrgId,
                title: bulletin.title,
                body: bulletin.body,
                threat_level: bulletin.threat_level,
                location: decision.reason === 'places_stripped' ? null : bulletin.location,
                duration_minutes: bulletin.duration_minutes,
                expires_at: bulletin.expires_at,
                classification_level: bulletin.classification_level,
                created_by_id: null,
                shared_with_allies: false,
                source_organization_id: srcOrgId,
                source_bulletin_id: bulletin.id,
                source_organization_name: sourceOrgName
            }).select('id').single();

            if (insertErr || !allyCopy) {
                log.error('ally share: failed to share bulletin to org', { bulletinId, allyOrgId, code: insertErr?.code ?? null });
                continue;
            }
            const copyId = (allyCopy as { id: string }).id;
            sent++;

            // Broadcast to the ally org so their UI updates in real-time. No paired
            // intel_update (bulletins don't feed report aggregates). A copy carries no
            // caveat (a caveated bulletin is never shared), so only a level-0 one
            // announces itself to every intel:view socket there.
            broadcastBulletinUpdate(allyOrgId, level === 0
                ? { type: 'new_bulletin', bulletinId: copyId }
                : { bulletinId: copyId });
        } catch (err) {
            log.error('ally share: error sharing to org', { bulletinId, allyOrgId, ...failureOf(err) });
        }
    }

    log.info('ally share: bulletin decided for allied orgs', { bulletinId, alliedOrgCount: pairs.length, sent });
}


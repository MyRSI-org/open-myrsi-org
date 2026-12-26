// advisories. Read on intel:view with the switch on, under the SAME clearance and caveat gate as a record: the reader's
// legs, the anti-join on warrant_limiting_markers. Their own issues are theirs to read. A partner's (imported) advisory is
// credited to its feed, never to the member who synced it, and a blocked source's is hidden. Open is lib/intelVocab.ts
// isAdvisoryOpen, decided IN SQL for a state filter (so a page and its meta rest on the database's answer) and read again
// per row for the `open` flag.
import { supabase } from '../../common.js';
import { listMetaOf } from '../../../listMeta.js';
import { containsForOr } from '../../../pgrest.js';
import { clearsOwned, levelOf, type IntelReader } from '../../../intelReader.js';
import { advisorySeverityOf, isAdvisoryOpen, type IntelAdvisorySeverity } from '../../../intelVocab.js';
import {
    encodeKeyset,
    type IntelAdvisoryNote, type IntelAdvisoryNotes, type IntelAdvisoryRow, type IntelAdvisoryState, type IntelKeyset,
    type IntelSubjectRef, type IntelWithheldRow,
} from '../../../intelReads.js';
import type { ListMeta } from '../../../../types.js';
import { rowsOrThrow, wordTrees } from '../../search/text.js';
import {
    ADVISORIES, advisoriesBlockedTree, beforeTree, clearedLegs, countOf, IntelReadError, legSelect, markerIdsOf,
    markersNamed, mergeNewestFirst, narrowToLeg, readBlockedSources, readFeedLabels, readMarkers, readPeople, requireOrg,
    rowsOf, withheldLegs, narrowToWithheld, applyTrees, selectFrom, quotedInstant, log,
    type BlockedSources, type PgQuery, type WithheldLeg,
} from './common.js';

export const ADVISORY_COLS = 'id, subject_id, target_rsi_handle, severity, action, instruction, reason, status, notes, classification_level, '
    + 'closed_at, closed_by, closed_reason, review_due_at, issued_by, source_feed_id, source_label, created_at, '
    + 'warrant_limiting_markers(marker_id)';

/** The second aliased embed of the caveats, filtered only by the open rule's caveat test (never by the reader). */
const CAVEATS_EMBED = 'caveats:warrant_limiting_markers(marker_id)';

export interface AdvisoryRowRaw {
    id: string; subject_id: string | null; target_rsi_handle: string; severity: string | null; action: string;
    instruction: string | null; reason: string; status: string; notes: string | null; classification_level: number | null;
    closed_at: string | null; closed_by: number | null; closed_reason: string | null; review_due_at: string | null;
    issued_by: number | null; source_feed_id: string | null; source_label: string | null; created_at: string;
    warrant_limiting_markers?: unknown;
}

export const ADVISORIES_PAGE_MAX = 100;

const OPEN_STATUS = 'status.in.(Active,Standing)';
/** isAdvisoryOpen's "held from v15, or a status v15 read as live" without its caveat test (which needs the embed). */
const OPEN_WITHOUT_CAVEAT = `or(${OPEN_STATUS},severity.eq.notice,classification_level.gt.0)`;
const NOT_OPEN_WITHOUT_CAVEAT = 'and(status.not.in.(Active,Standing),or(severity.is.null,severity.neq.notice),classification_level.lte.0)';

/** The state as SQL variants (each a set of trees and, maybe, the caveat test): their union is exactly the state. */
interface Variant { trees: string[]; caveat: 'has' | 'none' | null }
export function stateVariants(state: IntelAdvisoryState): Variant[] {
    if (state === 'all') return [{ trees: [], caveat: null }];
    if (state === 'open') {
        return [
            { trees: ['closed_at.is.null', OPEN_WITHOUT_CAVEAT], caveat: null },
            { trees: ['closed_at.is.null', NOT_OPEN_WITHOUT_CAVEAT], caveat: 'has' },
        ];
    }
    return [
        { trees: ['closed_at.not.is.null'], caveat: null },
        { trees: ['closed_at.is.null', NOT_OPEN_WITHOUT_CAVEAT], caveat: 'none' },
    ];
}

export interface AdvisoryScope {
    subjectId?: string;
    /** Any of these subjects (one `in` list; the caller chunks it). */
    subjectIds?: readonly string[];
    state: IntelAdvisoryState;
    search?: string | null;
    /** Only our own (not imported) advisories whose review fell due at or before this instant. */
    reviewDueBy?: string;
}

const scopedTrees = (b: BlockedSources, s: AdvisoryScope, before: IntelKeyset | null): string[] => {
    const trees: string[] = [];
    const blocked = advisoriesBlockedTree(b);
    if (blocked) trees.push(blocked);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    if (s.search) trees.push(`target_rsi_handle.imatch.${containsForOr(s.search)}`);
    if (s.reviewDueBy) trees.push(`and(source_feed_id.is.null,review_due_at.lte.${quotedInstant(s.reviewDueBy)})`);
    if (before) trees.push(beforeTree('created_at', before));
    return trees;
};

function baseQuery(organizationId: string, cols: string, s: AdvisoryScope, v: Variant, head = false): PgQuery {
    const select = v.caveat ? `${cols}, ${CAVEATS_EMBED}` : cols;
    let q = (head ? selectFrom('warrants', select, true) : selectFrom('warrants', select))
        .eq('organization_id', organizationId);
    if (s.subjectId !== undefined) q = q.eq('subject_id', s.subjectId);
    if (s.subjectIds !== undefined) q = q.in('subject_id', [...s.subjectIds]);
    if (v.caveat === 'has') q = q.not('caveats', 'is', null);
    if (v.caveat === 'none') q = q.is('caveats', null);
    return q;
}

/** A page of the advisories this reader clears, newest first, the legs and the state's variants merged. */
export async function readAdvisoryRows(
    organizationId: string, reader: IntelReader, blocked: BlockedSources, s: AdvisoryScope & { before: IntelKeyset | null; limit: number },
): Promise<{ rows: AdvisoryRowRaw[]; next: string | null }> {
    requireOrg(organizationId, 'readAdvisoryRows');
    const limit = Math.min(Math.max(Math.trunc(s.limit) || 1, 1), ADVISORIES_PAGE_MAX);
    const reads: Array<Promise<AdvisoryRowRaw[]>> = [];
    for (const v of stateVariants(s.state)) {
        for (const leg of clearedLegs(reader)) {
            reads.push((async () => {
                const q = baseQuery(organizationId, legSelect(ADVISORY_COLS, leg, ADVISORIES), s, v);
                return rowsOf<AdvisoryRowRaw>(await narrowToLeg(q, leg, ADVISORIES, reader, [...scopedTrees(blocked, s, s.before), ...v.trees])
                    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1), 'the advisories');
            })());
        }
    }
    const merged = mergeNewestFirst(await Promise.all(reads), (r) => r.created_at, (r) => r.id, limit + 1);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    return { rows: page, next: merged.length > limit && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null };
}

/** Exact count of the advisories in a scope this reader clears. */
export async function countClearedAdvisories(organizationId: string, reader: IntelReader, blocked: BlockedSources, s: AdvisoryScope): Promise<number> {
    requireOrg(organizationId, 'countClearedAdvisories');
    let n = 0;
    for (const v of stateVariants(s.state)) {
        for (const leg of clearedLegs(reader)) {
            const q = baseQuery(organizationId, legSelect('id', leg, ADVISORIES), s, v, true);
            n += countOf(await narrowToLeg(q, leg, ADVISORIES, reader, [...scopedTrees(blocked, s, null), ...v.trees]), 'the advisories you can read');
        }
    }
    return n;
}

/** Exact count of every advisory in a scope (blocked sources out), cleared or not. */
export async function countAllAdvisories(organizationId: string, blocked: BlockedSources, s: AdvisoryScope): Promise<number> {
    requireOrg(organizationId, 'countAllAdvisories');
    let n = 0;
    for (const v of stateVariants(s.state)) {
        const q = baseQuery(organizationId, 'id', s, v, true);
        n += countOf(await applyTrees(q, [...scopedTrees(blocked, s, null), ...v.trees]), 'the advisories on file');
    }
    return n;
}

/** The newest advisories on a subject this reader does not clear, as hatched rows (no id, no handle, no text). */
export async function readWithheldAdvisories(organizationId: string, reader: IntelReader, blocked: BlockedSources, subjectId: string, take: number): Promise<Array<IntelWithheldRow & { _id: string }>> {
    requireOrg(organizationId, 'readWithheldAdvisories');
    const legs = await Promise.all(withheldLegs(reader).map(async (leg: WithheldLeg) => {
        const q = selectFrom('warrants', legSelect('id, classification_level, created_at', 'own', ADVISORIES, 'unheld'))
            .eq('organization_id', organizationId).eq('subject_id', subjectId);
        const blockedTree = advisoriesBlockedTree(blocked);
        const rows = rowsOf<{ id: string; classification_level: number | null; created_at: string }>(
            await narrowToWithheld(q, leg, ADVISORIES, reader, blockedTree ? [blockedTree] : [])
                .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(take), 'the advisories above your clearance');
        return rows.map((r) => ({ ...r, reason: leg === 'above' ? 'clearance' as const : 'caveat' as const }));
    }));
    return mergeNewestFirst(legs, (r) => r.created_at, (r) => r.id, take).map((r) => ({
        _id: r.id, kind: 'advisory' as const, level: levelOf(r.classification_level), at: r.created_at, reason: r.reason, grantor: 'intel_officer' as const,
    }));
}

/** The cleared rows, hydrated (subjects, people, markers, feed labels by their own scoped reads). */
export async function hydrateAdvisories(organizationId: string, reader: IntelReader, rows: readonly AdvisoryRowRaw[]): Promise<IntelAdvisoryRow[]> {
    requireOrg(organizationId, 'hydrateAdvisories');
    if (rows.length === 0) return [];
    const subjectIds = [...new Set(rows.map((r) => r.subject_id).filter((v): v is string => typeof v === 'string'))];
    const [people, markers, feeds, subjects] = await Promise.all([
        readPeople(organizationId, rows.flatMap((r) => [r.issued_by, r.closed_by])),
        readMarkers(organizationId, rows.flatMap((r) => markerIdsOf(r.warrant_limiting_markers))),
        readFeedLabels(organizationId, rows.map((r) => r.source_feed_id)),
        readSubjectRefs(organizationId, subjectIds),
    ]);
    return rows.map((r): IntelAdvisoryRow => {
        const ids = markerIdsOf(r.warrant_limiting_markers);
        // An imported advisory is nobody's own (its issuer is whoever synced the feed): the legs' rule (common.ts ADVISORIES).
        const foreign = r.source_feed_id !== null;
        const ownerId = foreign ? null : r.issued_by;
        if (!clearsOwned(reader, { level: r.classification_level, markers: ids, ownerId })) throw new IntelReadError('an advisory the reader does not clear');
        const severity = advisorySeverityOf({ severity: r.severity as IntelAdvisorySeverity | null, action: r.action });
        const level = levelOf(r.classification_level);
        return {
            id: r.id,
            subject: r.subject_id ? subjects.get(r.subject_id) ?? null : null,
            handle: r.target_rsi_handle,
            severity,
            instruction: r.instruction,
            reason: r.reason,
            note: typeof r.notes === 'string' && r.notes.trim() !== '' ? r.notes : null,
            open: isAdvisoryOpen({ closedAt: r.closed_at, severity: r.severity as IntelAdvisorySeverity | null, status: r.status, level, caveated: ids.length > 0 }),
            level,
            markers: markersNamed(ids, markers),
            foreign,
            issuedBy: foreign || r.issued_by === null ? null : people.get(r.issued_by) ?? null,
            sourceLabel: foreign ? (r.source_label ?? feeds.get(r.source_feed_id as string) ?? null) : null,
            createdAt: r.created_at,
            reviewDueAt: r.review_due_at,
            closedAt: r.closed_at,
            closedReason: r.closed_reason,
            closedBy: r.closed_by === null ? null : people.get(r.closed_by) ?? null,
            own: reader.id !== null && ownerId === reader.id,
        };
    });
}

/** The org's subjects these ids name, as refs. */
export async function readSubjectRefs(organizationId: string, ids: readonly string[]): Promise<Map<string, IntelSubjectRef>> {
    requireOrg(organizationId, 'readSubjectRefs');
    const out = new Map<string, IntelSubjectRef>();
    if (ids.length === 0) return out;
    const rows = rowsOf<{ id: string; kind: string; handle: string }>(await supabase.from('intel_subjects')
        .select('id, kind, handle')
        .eq('organization_id', organizationId)
        .in('id', [...ids])
        .order('id', { ascending: true })
        .limit(ids.length), 'the subjects named');
    for (const r of rows) out.set(r.id, { id: r.id, kind: r.kind === 'org' ? 'org' : 'person', handle: r.handle });
    return out;
}

/**
 * The advisories in a scope this reader clears, counted exactly (the list header, 1g "5 open"): the page's legs and state
 * variants in SQL. Null when it could not be counted.
 */
export async function readAdvisoriesCount(organizationId: string, reader: IntelReader, s: AdvisoryScope): Promise<number | null> {
    requireOrg(organizationId, 'readAdvisoriesCount');
    try {
        return await countClearedAdvisories(organizationId, reader, await readBlockedSources(organizationId), s);
    } catch (err) {
        log.warn('advisory count unavailable', { organizationId, err });
        return null;
    }
}

/** `intel_advisories`: one page for this reader, with its meta on the same rows. */
export async function readAdvisoriesPage(
    organizationId: string, reader: IntelReader, s: AdvisoryScope & { before: IntelKeyset | null; limit: number },
): Promise<{ rows: IntelAdvisoryRow[]; meta: ListMeta; next: string | null }> {
    const blocked = await readBlockedSources(organizationId);
    const { rows, next } = await readAdvisoryRows(organizationId, reader, blocked, s);
    const hydrated = await hydrateAdvisories(organizationId, reader, rows);
    return { rows: hydrated, meta: listMetaOf(hydrated, Math.min(s.limit, ADVISORIES_PAGE_MAX), (r) => r.createdAt), next };
}

const NOTES_CAP = 200;

/**
 * `intel_advisory_notes?id=`: an advisory's field notes, for a reader who clears it (else null: ONE 404). The v15 notes
 * field leads the thread as the carried note, read from its column.
 */
export async function readAdvisoryNotes(organizationId: string, reader: IntelReader, id: string): Promise<IntelAdvisoryNotes | null> {
    requireOrg(organizationId, 'readAdvisoryNotes');
    const blocked = await readBlockedSources(organizationId);
    const legs = await Promise.all(clearedLegs(reader).map(async (leg) => {
        const q = selectFrom('warrants', legSelect('id, notes, issued_by, classification_level', leg, ADVISORIES)).eq('organization_id', organizationId).eq('id', id);
        const blockedTree = advisoriesBlockedTree(blocked);
        return rowsOf<{ id: string; notes: string | null }>(await narrowToLeg(q, leg, ADVISORIES, reader, blockedTree ? [blockedTree] : []).limit(1), 'the advisory');
    }));
    const advisory = legs.flat()[0];
    if (!advisory) return null;
    // warrant_notes has no organization_id of its own: it is guarded through its parent, just read in this org.
    const rows = rowsOf<{ id: number; content: string; created_at: string; author_id: number | null }>(await supabase.from('warrant_notes')
        .select('id, content, created_at, author_id')
        .eq('warrant_id', advisory.id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(NOTES_CAP), 'the advisory notes');
    const people = await readPeople(organizationId, rows.map((r) => r.author_id));
    const notes = rows.map((r): IntelAdvisoryNote => ({ id: r.id, content: r.content, createdAt: r.created_at, author: r.author_id === null ? null : people.get(r.author_id) ?? null }));
    const carried = typeof advisory.notes === 'string' && advisory.notes.trim() !== '' ? advisory.notes : null;
    return { carriedNote: carried, notes, notesMeta: listMetaOf(notes, NOTES_CAP) };
}

// ── The search's leg (lib/db/search/kinds/advisory.ts) ──────────────────────────────────────────────────────

/** What a search matches on an advisory: what the Advisories list's own search matches, the handle its row leads with. */
export const ADVISORY_SEARCH_COLUMNS: readonly string[] = Object.freeze(['target_rsi_handle']);

/** A searched advisory: its row and the subject it is on (the record it opens). */
export interface AdvisorySearchRow { row: AdvisoryRowRaw; subject: IntelSubjectRef }

/**
 * `search:global`'s advisories: the Advisories list's own legs and state (`open`, or every state by id for the re-check),
 * on a subject only (an advisory on none has no record to open; out in SQL, before the cut), every word in the handle in
 * SQL, the reader's clearance and caveats in each leg. ONE statement at a time (the list reads its legs and the state's
 * variants at once, four statements, past the search's pool): each leg and variant in turn, merged newest first and cut at
 * `take`; then the subjects named. The list's own clearance belt holds every row. Throws with a code alone (the term never
 * in an error): lib/db/search/text.ts rowsOrThrow.
 */
export async function searchAdvisoryRows(
    organizationId: string, reader: IntelReader, q: { words: readonly string[]; take: number } | { ids: readonly string[] },
): Promise<AdvisorySearchRow[]> {
    requireOrg(organizationId, 'searchAdvisoryRows');
    const byId = 'ids' in q;
    const take = byId ? q.ids.length : Math.min(Math.max(Math.trunc(q.take) || 1, 1), ADVISORIES_PAGE_MAX + 1);
    if (take === 0) return [];
    const blocked = await readBlockedSources(organizationId);
    const scope: AdvisoryScope = { state: byId ? 'all' : 'open' };
    const reads: AdvisoryRowRaw[][] = [];
    for (const v of stateVariants(scope.state)) {
        for (const leg of clearedLegs(reader)) {
            let base = baseQuery(organizationId, legSelect(ADVISORY_COLS, leg, ADVISORIES), scope, v).not('subject_id', 'is', null);
            if (byId) base = base.in('id', [...q.ids]);
            const trees = [...scopedTrees(blocked, scope, null), ...v.trees, ...(byId ? [] : wordTrees(ADVISORY_SEARCH_COLUMNS, q.words))];
            reads.push(rowsOrThrow<AdvisoryRowRaw>(await narrowToLeg(base, leg, ADVISORIES, reader, trees)
                .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(take), 'the advisories searched'));
        }
    }
    const rows = mergeNewestFirst(reads, (r) => r.created_at, (r) => r.id, take);
    const subjects = await readSubjectRefs(organizationId, [...new Set(rows.map((r) => r.subject_id).filter((v): v is string => typeof v === 'string'))]);
    const out: AdvisorySearchRow[] = [];
    for (const r of rows) {
        // The list's own belt: a row its reader does not clear is never handed out.
        const ownerId = r.source_feed_id !== null ? null : r.issued_by;
        if (!clearsOwned(reader, { level: r.classification_level, markers: markerIdsOf(r.warrant_limiting_markers), ownerId })) throw new IntelReadError('an advisory the reader does not clear');
        const subject = r.subject_id ? subjects.get(r.subject_id) : undefined;
        if (subject) out.push({ row: r, subject });
    }
    return out;
}

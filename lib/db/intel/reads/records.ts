// The records (intel_reports): a subject's chronology, one record, the review queue and its count. Every read is the
// reader's legs (./common.ts): the gate is in SQL before the cap. Decision records reach a board reader alone. Withheld
// records are read only for the dossier, and leave only as hatched rows (kind, level, date, reason, grantor).
import { supabase } from '../../common.js';
import { listMetaOf } from '../../../listMeta.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { clearsDraws, clearsOwned, levelOf, type IntelReader } from '../../../intelReader.js';
import type { IntelRecordKind, IntelRecordOrigin, IntelReviewState, IntelSureness } from '../../../intelVocab.js';
import {
    encodeKeyset, INTEL_MY_QUESTIONS_MAX, INTEL_QUEUE_PAGE,
    type IntelKeyset, type IntelMyQuestion, type IntelMyReport, type IntelRecordQuestion, type IntelRecordRow, type IntelWithheldRow,
} from '../../../intelReads.js';
import type { ListMeta } from '../../../../types.js';
import { atPace, type ReadPace } from '../../readPace.js';
import {
    afterTree, applyTrees, beforeTree, clearedLegs, countOf, IntelReadError, legSelect, markerIdsOf, markersNamed, mergeNewestFirst,
    mergeOldestFirst, narrowToLeg, narrowToWithheld, placeOf, readBlockedSources, readFeedLabels, readMarkers,
    readPeople, readPlaces, RECORDS, recordsBlockedTree, requireOrg, rowsOf, withheldLegs,
    selectFrom, log,
    type BlockedSources, type LegKind, type PgQuery, type WithheldLeg,
} from './common.js';

export const RECORD_COLS = 'id, subject_id, record_kind, origin, review_state, sureness, classification_level, summary, tags, '
    + 'evidence_urls, platform_location_id, place_text, occurred_at, created_at, created_by_id, source_feed_id, external_author, '
    + 'accepted_at, accepted_by, rejected_at, rejected_reason, withdrawn_at, weightless, carried_threat, affiliated_org, task_id, request_id, '
    + 'bulletin_id, ends_at, intel_report_limiting_markers(marker_id)';

export interface RecordRowRaw {
    id: string; subject_id: string | null; record_kind: string; origin: string; review_state: string; sureness: string | null;
    classification_level: number | null; summary: string; tags: string[] | null; evidence_urls: string[] | null;
    platform_location_id: number | null; place_text: string | null; occurred_at: string | null; created_at: string;
    created_by_id: number | null; source_feed_id: string | null; external_author: string | null;
    accepted_at: string | null; accepted_by: number | null; rejected_at: string | null; rejected_reason: string | null;
    withdrawn_at: string | null; weightless: boolean; carried_threat: string | null; affiliated_org: string | null; task_id: string | null;
    request_id: string | null; bulletin_id: string | null; ends_at: string | null;
    intel_report_limiting_markers?: unknown;
}

/** The origins of the org's own records: filed in v16, or before it (024 marks every pre-v16 report not a feed import `v15`). */
export const OWN_ORIGINS = Object.freeze(['local', 'v15'] as const);

/** One page holds at most this many records. */
export const RECORDS_PAGE_MAX = 100;
/** The dossier shows at most this many hatched rows (the count above them is exact). */
export const WITHHELD_ROWS_MAX = 50;

export interface RecordScope {
    subjectId?: string;
    /** Any of these subjects (one `in` list; the caller chunks it). */
    subjectIds?: readonly string[];
    /** Only records of this origin (`ext`: a partner's, from a feed). */
    origin?: string;
    /** Only the org's own records: filed here (`local`) or before v16 (`v15`), and naming no feed and no partner org. */
    own?: boolean;
    /** Only records these feeds imported (one `in` list; the caller bounds it). */
    sourceFeedIds?: readonly string[];
    /** Only records created at or after this instant. */
    createdSince?: string;
    /** Only these review states (the queue's `unverified`). */
    states?: readonly string[];
    /** Leave decision records out whoever reads (the listing counts, the queue). Off the board they are always out. */
    noDecisions?: boolean;
}

function scoped(query: PgQuery, organizationId: string, reader: IntelReader, s: RecordScope): PgQuery {
    let q = query.eq('organization_id', organizationId);
    if (s.subjectId !== undefined) q = q.eq('subject_id', s.subjectId);
    if (s.subjectIds !== undefined) q = q.in('subject_id', [...s.subjectIds]);
    if (s.origin !== undefined) q = q.eq('origin', s.origin);
    if (s.own) q = q.in('origin', [...OWN_ORIGINS]).is('source_feed_id', null).is('source_organization_id', null);
    if (s.sourceFeedIds !== undefined) q = q.in('source_feed_id', [...s.sourceFeedIds]);
    if (s.createdSince !== undefined) q = q.gte('created_at', s.createdSince);
    if (s.noDecisions || !reader.board) q = q.neq('record_kind', 'decision');
    if (s.states && s.states.length > 0) q = q.in('review_state', s.states);
    return q;
}

const blockedTrees = (b: BlockedSources): string[] => {
    const t = recordsBlockedTree(b);
    return t ? [t] : [];
};

/**
 * Exact count of the records this reader clears in a scope (the legs summed; each leg disjoint). The legs are asked
 * together (one round trip; a failed leg fails the count as before, the other leg then spent), or one after the other at
 * a search's pace.
 */
export async function countClearedRecords(organizationId: string, reader: IntelReader, blocked: BlockedSources, s: RecordScope, pace?: ReadPace): Promise<number> {
    requireOrg(organizationId, 'countClearedRecords');
    const counts = await atPace(pace, clearedLegs(reader).map((leg) => async () => {
        const base = scoped(selectFrom('intel_reports', legSelect('id', leg, RECORDS), true), organizationId, reader, s);
        return countOf(await narrowToLeg(base, leg, RECORDS, reader, blockedTrees(blocked)), 'the records you can read');
    }));
    return counts.reduce((a, b) => a + b, 0);
}

/** The most answers one page of tasks counts per leg; over it the page's answer lines are not drawn (never a short count). */
export const TASK_ANSWERS_CAP = 500;

/**
 * Per task on a page, the reports filed against it that THIS reader clears (the records' own legs, in SQL before the cap;
 * decision records never), split into the ones in (waiting or accepted) and the rejected. A withdrawn filing is neither.
 * Null when it could not be read or a leg ran past TASK_ANSWERS_CAP: the card then says nothing about answers, and the page
 * still loads.
 */
export async function readTaskAnswers(
    organizationId: string, reader: IntelReader, taskIds: readonly string[],
): Promise<Map<string, { in: number; rejected: number }> | null> {
    requireOrg(organizationId, 'readTaskAnswers');
    if (taskIds.length === 0) return new Map();
    try {
        const blocked = await readBlockedSources(organizationId);
        const legs = await Promise.all(clearedLegs(reader).map(async (leg) => {
            const base = scoped(selectFrom('intel_reports', legSelect('id, task_id, review_state', leg, RECORDS)), organizationId, reader, { noDecisions: true })
                .in('task_id', [...taskIds])
                .in('review_state', ['unverified', 'accepted', 'rejected']);
            return rowsOf<{ id: string; task_id: string | null; review_state: string }>(await narrowToLeg(base, leg, RECORDS, reader, blockedTrees(blocked))
                .order('id', { ascending: true }).limit(TASK_ANSWERS_CAP + 1), 'the answers to the tasks');
        }));
        if (legs.some((l) => l.length > TASK_ANSWERS_CAP)) return null;
        const out = new Map<string, { in: number; rejected: number }>();
        for (const r of legs.flat()) {
            if (!r.task_id) continue;
            const n = out.get(r.task_id) ?? { in: 0, rejected: 0 };
            if (r.review_state === 'rejected') n.rejected += 1; else n.in += 1;
            out.set(r.task_id, n);
        }
        return out;
    } catch (err) {
        log.warn('task answers unavailable', { organizationId, err });
        return null;
    }
}

/** Exact count of every record in a scope, cleared or not (blocked sources out): the withheld are this less the cleared. */
export async function countAllRecords(organizationId: string, reader: IntelReader, blocked: BlockedSources, s: RecordScope): Promise<number> {
    requireOrg(organizationId, 'countAllRecords');
    const base = scoped(selectFrom('intel_reports', 'id', true), organizationId, reader, s);
    return countOf(await applyTrees(base, blockedTrees(blocked)), 'the records on file');
}

/**
 * A page of the records this reader clears, newest first by (created_at, id), the legs merged. `before` is the last
 * page's cursor. Returns the raw rows (hydrate with hydrateRecords) and the next cursor from a CLEARED row only.
 */
export async function readClearedRecordRows(
    organizationId: string, reader: IntelReader, blocked: BlockedSources, s: RecordScope & { before: IntelKeyset | null; limit: number },
): Promise<{ rows: RecordRowRaw[]; next: string | null }> {
    requireOrg(organizationId, 'readClearedRecordRows');
    const limit = Math.min(Math.max(Math.trunc(s.limit) || 1, 1), RECORDS_PAGE_MAX);
    const trees = blockedTrees(blocked);
    if (s.before) trees.push(beforeTree('created_at', s.before));
    const legs = await Promise.all(clearedLegs(reader).map(async (leg) => {
        const base = scoped(selectFrom('intel_reports', legSelect(RECORD_COLS, leg, RECORDS)), organizationId, reader, s);
        return rowsOf<RecordRowRaw>(await narrowToLeg(base, leg, RECORDS, reader, trees)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1), 'the records');
    }));
    const merged = mergeNewestFirst(legs, (r) => r.created_at, (r) => r.id, limit + 1);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    return { rows: page, next: merged.length > limit && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null };
}

interface WithheldRaw { id: string; record_kind: string; classification_level: number | null; created_at: string }

/** The newest records this reader does NOT clear, as hatched rows (no id leaves). Never for intel:manage. */
export async function readWithheldRecords(organizationId: string, reader: IntelReader, blocked: BlockedSources, subjectId: string, take: number): Promise<Array<IntelWithheldRow & { _id: string }>> {
    requireOrg(organizationId, 'readWithheldRecords');
    const legs = await Promise.all(withheldLegs(reader).map(async (leg: WithheldLeg) => {
        const base = scoped(selectFrom('intel_reports', legSelect('id, record_kind, classification_level, created_at', 'own', RECORDS, 'unheld')), organizationId, reader, { subjectId, noDecisions: true });
        const rows = rowsOf<WithheldRaw>(await narrowToWithheld(base, leg, RECORDS, reader, blockedTrees(blocked))
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(take), 'the records above your clearance');
        return rows.map((r) => ({ ...r, reason: leg === 'above' ? 'clearance' as const : 'caveat' as const }));
    }));
    return mergeNewestFirst(legs, (r) => r.created_at, (r) => r.id, take).map((r) => ({
        _id: r.id,
        kind: r.record_kind as IntelRecordKind,
        level: levelOf(r.classification_level),
        at: r.created_at,
        reason: r.reason,
        grantor: 'intel_officer' as const,
    }));
}

/** The cleared rows, hydrated: people, markers, places and feed labels by their own scoped reads. */
export async function hydrateRecords(organizationId: string, reader: IntelReader, rows: readonly RecordRowRaw[]): Promise<IntelRecordRow[]> {
    requireOrg(organizationId, 'hydrateRecords');
    if (rows.length === 0) return [];
    const markerIds = rows.flatMap((r) => markerIdsOf(r.intel_report_limiting_markers));
    const [people, markers, places, feeds] = await Promise.all([
        readPeople(organizationId, rows.flatMap((r) => [r.created_by_id, r.accepted_by])),
        readMarkers(organizationId, markerIds),
        readPlaces(rows.map((r) => r.platform_location_id)),
        readFeedLabels(organizationId, rows.map((r) => r.source_feed_id)),
    ]);
    return rows.map((r): IntelRecordRow => {
        // Belt over the SQL: a row the reader does not clear never leaves here (the legs should never have read it).
        const ids = markerIdsOf(r.intel_report_limiting_markers);
        if (!clearsOwned(reader, { level: r.classification_level, markers: ids, ownerId: r.created_by_id })) {
            throw new IntelReadError('a record the reader does not clear');
        }
        if (r.record_kind === 'decision' && !reader.board) throw new IntelReadError('a decision record off the board');
        const ext = r.origin === 'ext';
        return {
            id: r.id,
            subjectId: r.subject_id,
            kind: r.record_kind as IntelRecordKind,
            origin: r.origin as IntelRecordOrigin,
            state: r.review_state as IntelReviewState,
            sureness: (r.sureness ?? null) as IntelSureness | null,
            level: levelOf(r.classification_level),
            markers: markersNamed(ids, markers),
            summary: r.summary,
            tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
            evidenceUrls: Array.isArray(r.evidence_urls) ? r.evidence_urls.filter((t): t is string => typeof t === 'string') : [],
            place: placeOf(r.platform_location_id, r.place_text, places),
            occurredAt: r.occurred_at,
            createdAt: r.created_at,
            filer: ext || r.created_by_id === null ? null : people.get(r.created_by_id) ?? null,
            sourceLabel: r.source_feed_id ? feeds.get(r.source_feed_id) ?? null : (ext ? r.external_author ?? null : null),
            own: reader.id !== null && r.created_by_id === reader.id,
            acceptedAt: r.accepted_at,
            acceptedBy: r.accepted_by === null ? null : people.get(r.accepted_by) ?? null,
            acceptedByFiler: r.accepted_at !== null && r.accepted_by !== null && r.accepted_by === r.created_by_id,
            rejectedAt: r.rejected_at,
            rejectedReason: r.rejected_reason,
            withdrawnAt: r.withdrawn_at,
            weightless: r.weightless === true,
            carriedThreat: r.carried_threat,
            affiliatedOrg: typeof r.affiliated_org === 'string' && r.affiliated_org.trim() !== '' ? r.affiliated_org.trim() : null,
            taskId: r.task_id,
            requestId: reader.board ? r.request_id : null,
            bulletinId: r.bulletin_id,
            endsAt: r.ends_at,
        };
    });
}

/** `intel_subject_records`: one page of a subject's chronology this reader clears. */
export async function readSubjectRecordsPage(
    organizationId: string, reader: IntelReader, subjectId: string, page: { before: IntelKeyset | null; limit: number },
): Promise<{ rows: IntelRecordRow[]; meta: ListMeta; next: string | null }> {
    const blocked = await readBlockedSources(organizationId);
    const { rows, next } = await readClearedRecordRows(organizationId, reader, blocked, { subjectId, before: page.before, limit: page.limit });
    const hydrated = await hydrateRecords(organizationId, reader, rows);
    return { rows: hydrated, meta: listMetaOf(hydrated, Math.min(page.limit, RECORDS_PAGE_MAX), (r) => r.createdAt), next };
}

export type RecordQuestion = IntelRecordQuestion;

/**
 * `intel_record?id=`: one record this reader clears, or null (ONE 404 for missing, another org's, not cleared, a blocked
 * source's, a decision record off the board). Its questions go to its filer and to verifiers.
 */
export async function readRecord(organizationId: string, reader: IntelReader, permissions: readonly string[], id: string): Promise<{ record: IntelRecordRow; questions: RecordQuestion[] | null } | null> {
    requireOrg(organizationId, 'readRecord');
    const blocked = await readBlockedSources(organizationId);
    const legs = await Promise.all(clearedLegs(reader).map(async (leg) => {
        const base = scoped(selectFrom('intel_reports', legSelect(RECORD_COLS, leg, RECORDS)), organizationId, reader, {}).eq('id', id);
        return rowsOf<RecordRowRaw>(await narrowToLeg(base, leg, RECORDS, reader, blockedTrees(blocked)).limit(1), 'the record');
    }));
    const raw = legs.flat()[0];
    if (!raw) return null;
    const [record] = await hydrateRecords(organizationId, reader, [raw]);
    const mayAsk = record.own || permissionSatisfied(permissions, 'intel:verify') || reader.bypass;
    if (!mayAsk) return { record, questions: null };
    const qs = rowsOf<{ id: number; question: string; asked_at: string; asked_by: number | null; answer: string | null; answered_at: string | null }>(
        await supabase.from('intel_report_questions')
            .select('id, question, asked_at, asked_by, answer, answered_at')
            .eq('organization_id', organizationId)
            .eq('report_id', id)
            .order('asked_at', { ascending: true })
            .limit(100), 'the questions on the record');
    const people = await readPeople(organizationId, qs.map((q) => q.asked_by));
    return {
        record,
        questions: qs.map((q) => ({
            id: q.id, question: q.question, askedAt: q.asked_at,
            askedBy: q.asked_by === null ? null : people.get(q.asked_by) ?? null,
            answer: q.answer, answeredAt: q.answered_at,
        })),
    };
}

interface MyQuestionRaw { id: number; question: string; asked_at: string; asked_by: number | null; report: MyQuestionReportRaw | null }
interface MyQuestionReportRaw { id: string; summary: string; created_at: string; classification_level: number | null; intel_report_limiting_markers?: unknown }

/**
 * `intel_my_questions` (intel:create): the officers' questions still unanswered on the reader's OWN unverified records,
 * oldest first, for the filer who may file but opens no file (intel:create without intel:view): the Intelligence filer
 * page, where the owed row's link lands. Own records only (the own leg: a filer always reads what they filed; and
 * answerQuestion's rule, only the filer answers), a decision record never, both rows held to the org. `cut` when more
 * wait than INTEL_MY_QUESTIONS_MAX (the page says so, never a short list passed off as all). A report an officer raised
 * above the reader's clearance, or put under a caveat they do not hold, keeps its question, its text not sent.
 */
export async function readMyWaitingQuestions(organizationId: string, reader: IntelReader): Promise<{ questions: IntelMyQuestion[]; cut: boolean }> {
    requireOrg(organizationId, 'readMyWaitingQuestions');
    if (reader.id === null) return { questions: [], cut: false };
    const rows = rowsOf<MyQuestionRaw>(
        await selectFrom('intel_report_questions', 'id, question, asked_at, asked_by, report:intel_reports!intel_report_questions_report_id_fkey!inner(id, summary, created_at, classification_level, intel_report_limiting_markers(marker_id))')
            .eq('organization_id', organizationId)
            .is('answered_at', null)
            .eq('report.organization_id', organizationId)
            .eq('report.created_by_id', reader.id)
            .eq('report.review_state', 'unverified')
            .neq('report.record_kind', 'decision')
            .order('asked_at', { ascending: true }).order('id', { ascending: true })
            .limit(INTEL_MY_QUESTIONS_MAX + 1), 'the questions on your reports');
    const page = rows.slice(0, INTEL_MY_QUESTIONS_MAX)
        .filter((q): q is MyQuestionRaw & { report: NonNullable<MyQuestionRaw['report']> } => q.report !== null);
    const people = await readPeople(organizationId, page.map((q) => q.asked_by));
    return {
        questions: page.map((q) => ({
            id: q.id, question: q.question, askedAt: q.asked_at,
            askedBy: q.asked_by === null ? null : people.get(q.asked_by) ?? null,
            answer: null, answeredAt: null,
            report: {
                id: q.report.id,
                summary: clearsDraws(reader, { level: q.report.classification_level, markers: markerIdsOf(q.report.intel_report_limiting_markers) }) ? q.report.summary : null,
                filedAt: q.report.created_at,
            },
        })),
        cut: rows.length > INTEL_MY_QUESTIONS_MAX,
    };
}

/** What `intel_my_reports` reads. Never the summary: an officer may have edited it since, and nothing on the row says so. */
const MY_REPORT_COLS = 'id, record_kind, review_state, target_id, created_at, rejected_reason';

interface MyReportRaw { id: string; record_kind: string; review_state: string; target_id: string; created_at: string; rejected_reason: string | null }

/**
 * `intel_my_reports` (intel:create): a page of the reports and sightings the reader filed themselves, newest first, for the
 * filer who opens no file. Their own rows alone, of our origins, never a decision or bulletin record, a partner's or anyone
 * else's: the kind, when, the handle they filed it under, what came of it and, on a rejected one, the reason (written for
 * the filer). Never the report's text, which an officer may have edited since. The page rests on whose row it is, so its cap
 * and cursor hold.
 */
export async function readMyReportsPage(
    organizationId: string, reader: IntelReader, page: { before: IntelKeyset | null; limit: number },
): Promise<{ rows: IntelMyReport[]; meta: ListMeta; next: string | null }> {
    requireOrg(organizationId, 'readMyReportsPage');
    const limit = Math.min(Math.max(Math.trunc(page.limit) || 1, 1), RECORDS_PAGE_MAX);
    const at = (r: IntelMyReport): string => r.filedAt;
    if (reader.id === null) return { rows: [], meta: listMetaOf<IntelMyReport>([], limit, at), next: null };
    const own = selectFrom('intel_reports', MY_REPORT_COLS)
        .eq('organization_id', organizationId)
        .eq('created_by_id', reader.id)
        .in('origin', [...OWN_ORIGINS])
        .in('record_kind', ['report', 'encounter']);
    const raw = rowsOf<MyReportRaw>(await applyTrees(own, page.before ? [beforeTree('created_at', page.before)] : [])
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1), 'your reports');
    const rows = raw.slice(0, limit).map((r): IntelMyReport => ({
        id: r.id,
        kind: r.record_kind === 'encounter' ? 'encounter' : 'report',
        filedAt: r.created_at,
        state: r.review_state as IntelReviewState,
        handle: r.target_id,
        reason: r.review_state === 'rejected' ? r.rejected_reason : null,
    }));
    const last = rows[rows.length - 1];
    return { rows, meta: listMetaOf(rows, limit, at), next: raw.length > limit && last ? encodeKeyset({ at: last.filedAt, id: last.id }) : null };
}

// ── The review queue (intel:verify): unverified records the verifier clears, oldest first, fifty a page ─────────────

/** `intel_queue`: a page of what waits, oldest first; `after` is the last page's cursor. */
export async function readQueuePage(organizationId: string, reader: IntelReader, after: IntelKeyset | null): Promise<{ rows: IntelRecordRow[]; meta: ListMeta; next: string | null }> {
    requireOrg(organizationId, 'readQueuePage');
    const blocked = await readBlockedSources(organizationId);
    const limit = INTEL_QUEUE_PAGE;
    const trees = blockedTrees(blocked);
    if (after) trees.push(afterTree('created_at', after));
    const s: RecordScope = { states: ['unverified'], noDecisions: true };
    const legs = await Promise.all(clearedLegs(reader).map(async (leg: LegKind) => {
        const base = scoped(selectFrom('intel_reports', legSelect(RECORD_COLS, leg, RECORDS)), organizationId, reader, s);
        return rowsOf<RecordRowRaw>(await narrowToLeg(base, leg, RECORDS, reader, trees)
            .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(limit + 1), 'the review queue');
    }));
    const merged = mergeOldestFirst(legs, (r) => r.created_at, (r) => r.id, limit + 1);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    const rows = await hydrateRecords(organizationId, reader, page);
    return {
        rows,
        meta: listMetaOf(rows, limit),
        next: merged.length > limit && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null,
    };
}

/** `intel_queue_count`: how many wait for this verifier, exactly; null ("Not counted") when it could not be read. */
export async function readQueueCount(organizationId: string, reader: IntelReader): Promise<number | null> {
    try {
        const blocked = await readBlockedSources(organizationId);
        return await countClearedRecords(organizationId, reader, blocked, { states: ['unverified'], noDecisions: true });
    } catch (err) {
        log.warn('review queue count unavailable', { organizationId, err });
        return null;
    }
}

/**
 * Intelligence: records on a subject's dossier. Filing, the encounter gesture, review, the filer's own edit and
 * withdrawal, the officer's edit and delete, and the override.
 *
 * While a record is UNVERIFIED its `classification_level` IS the filer's suggestion (never above their own clearance:
 * assertCanClassify), and its caveats are any the stale screen sent, so every read gate applies to it unchanged. Acceptance
 * sets the real level and caveats, higher or lower, within the OFFICER's own ceiling (assertCanClassify again). A verifier
 * may accept a report they filed: the record then carries accepted_by = created_by_id, which is how the reads say "Accepted
 * by its filer".
 *
 * A classification change (an edit of the level or caveats, an acceptance) is ONE database call (026
 * intel_report_reclassify: the row locked, a compare-and-set on what this request judged, the caveats and the row written
 * together); a filing with caveats is written sealed (above every level) until its caveats are on it. Unverified, rejected, withdrawn, decision and bulletin records weigh nothing and recompute nothing;
 * an acceptance, a reclassification or a delete of an accepted record recomputes its subject (the store, CAS).
 */

import { supabase, placedClientRoleId } from './common.js';
import { assertCanClassify, assertCanReclassify, normalizeClassificationLevel } from './actorClearance.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { canReadRequestBoard } from './requestScope.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { assertNoAdvisoryAboutActor, readableAdvisories } from './intelAdvisories.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import {
    intelRefusal, intelGone, textOf, lineOf, uuidOf, instantOf, markersInOrg, placeKeyOf, readSourceTiers, sourceOf, log, dropAiReads,
    dropAiReadsAfterWrite, broadcastSubject, type SourceTiers,
} from './intelCommon.js';
import { findOrCreateSubject, handleOf, subjectInOrg, subjectKindOf, subjectTypeOf, readableSubject, type IntelSubjectRef } from './intelSubjects.js';
import { recomputeSubject, previewSubject } from './intelStandingStore.js';
import {
    noticeQuestionAsked, noticeReviewed, noticeReopened, noticeTaskAnswered, resolveQuestionsOf, resolveQuestion, resolveAdvisoryReview,
    questionIdsOf, resolveQuestions, noticeReportFiled, resolveReportOwed, retargetReportOwed, retargetQuestionsOwed, relinkFilerNotices, noticeQuestionAnswered,
} from './intelNotices.js';
import {
    INTEL_SUMMARY_MAX, INTEL_PLACE_TEXT_MAX, INTEL_AFFILIATION_MAX, INTEL_REASON_MAX, INTEL_QUESTION_MAX, INTEL_ANSWER_MAX, INTEL_SURENESS, INTEL_WORDS,
    type IntelSureness, type IntelWord, type IntelSubjectKind,
} from '../intelVocab.js';
import { bypassesIntelClearance, readerClears, readsIntelBoard, type IntelReader } from '../intelAccess.js';
import { boardWord, type IntelStandingRow } from '../intelStanding.js';

/** The acting member, as the dispatcher resolved them (payload.user): their id is forced, never the client's. */
export interface IntelActor extends IntelReader {
    readonly id: number;
    /** The member's role (the request board's rule refuses the system Client ROLE ID). */
    readonly roleId?: number | null;
}

/** A record written sealed sits above every level until its caveats are on it (Postgres int4's ceiling). */
const SEALED_LEVEL = 2147483647;
/** A bulk tool's list, at most this many (PostgREST's in() and one request). */
export const INTEL_BULK_MAX = 200;

type MarkerEmbed = { marker_id: number }[] | null;
interface RecordRow {
    id: string;
    subject_id: string | null;
    record_kind: string;
    review_state: string;
    origin: string;
    created_by_id: number | null;
    classification_level: number | null;
    source_feed_id: string | null;
    source_organization_id: string | null;
    task_id: string | null;
    target_id: string;
    intel_report_limiting_markers: MarkerEmbed;
}
const RECORD_COLS = 'id, subject_id, record_kind, review_state, origin, created_by_id, classification_level, source_feed_id, source_organization_id, task_id, target_id, intel_report_limiting_markers(marker_id)';
const markersOf = (m: MarkerEmbed): number[] => [...new Set((m ?? []).map((x) => x.marker_id))].sort((a, b) => a - b);

const bypasses = (actor: IntelReader): boolean => bypassesIntelClearance(actor.permissions);

/**
 * Can this actor read this record? Not a blocked source's, a decision record only for a board reader, and cleared by
 * level and caveats (or their own, or intel:manage).
 */
function recordReadable(row: RecordRow, markers: readonly number[], actor: IntelActor, tiers: SourceTiers | null): boolean {
    if (row.record_kind === 'decision' && !readsIntelBoard(actor.permissions)) return false;
    if (row.origin === 'ext' && tiers && sourceOf(tiers, { sourceOrganizationId: row.source_organization_id, sourceFeedId: row.source_feed_id }).tier === 'blocked') return false;
    return readerClears(actor, { level: row.classification_level, markers, ownerId: row.created_by_id });
}

const isPartnerRow = (r: RecordRow): boolean => r.origin === 'ext' && !!(r.source_feed_id || r.source_organization_id);

/** The record, when this actor can read it (recordReadable); else its ONE 404. */
async function readableRecord(organizationId: string, rawId: unknown, actor: IntelActor): Promise<RecordRow & { markers: number[] }> {
    const [one] = await readableRecords(organizationId, [rawId], actor);
    return one;
}

/** A record's id once this actor can read it, or the ONE 404: what a door outside this module asks before it acts on one. */
export async function recordReadableBy(organizationId: string, rawId: unknown, actor: IntelActor): Promise<string> {
    return (await readableRecord(organizationId, rawId, actor)).id;
}

/** Several records, each readable by this actor, or the ONE 404 (nothing is acted on when any one is not). */
async function readableRecords(organizationId: string, rawIds: readonly unknown[], actor: IntelActor): Promise<Array<RecordRow & { markers: number[] }>> {
    if (!organizationId) throw new Error('readableRecords: organizationId is required');
    const ids = [...new Set(rawIds.map((x) => uuidOf(x, 'That record is no longer available.', 'RECORD_GONE')))];
    if (ids.length === 0) return [];
    if (ids.length > INTEL_BULK_MAX) throw intelRefusal(`Choose ${INTEL_BULK_MAX} at most at a time.`, 'TOO_MANY', 400);
    const { data, error } = await supabase.from('intel_reports').select(RECORD_COLS).eq('organization_id', organizationId).in('id', ids)
        .order('id', { ascending: true }).limit(INTEL_BULK_MAX);
    if (error) throw error;
    const rows = (data ?? []) as unknown as RecordRow[];
    if (rows.length !== ids.length) throw intelGone('record', { organizationId });
    const tiers = rows.some(isPartnerRow) ? await readSourceTiers(organizationId) : null;
    return rows.map((row) => {
        const markers = markersOf(row.intel_report_limiting_markers);
        if (!recordReadable(row, markers, actor, tiers)) throw intelGone('record', { organizationId });
        return { ...row, markers };
    });
}

/** A filing's caveats, written while the new record is still sealed above every level (fileRecord). */
async function addMarkers(reportId: string, add: readonly number[]): Promise<void> {
    if (add.length === 0) return;
    const { error } = await supabase.from('intel_report_limiting_markers')
        .upsert(add.map((marker_id) => ({ report_id: reportId, marker_id })), { onConflict: 'report_id,marker_id', ignoreDuplicates: true });
    if (error) throw error;
}

// ── A classification change is ONE database call (026 intel_report_reclassify) ──────────────────
//
// A level and its caveats live in two tables, and PostgREST gives no transaction across them, so a change of a record's
// classification (the filer's edit of its suggestion or caveats, an officer's edit, an acceptance) is one call to the
// database function: it locks the row, compares the state, the level and the caveat set THIS write judged with what
// stands now, and only then adds and removes the caveats and writes the row, all or nothing. A crossing write therefore
// lands wholly before it (this one is a 409 in words, nothing of it written) or wholly after it; nothing is put back
// after the fact. The permission and ceiling checks stay here, before the call.

const MOVED_WORDS = 'This report changed while you were saving it. Look again.';
const CAVEAT_WORDS = 'One or more caveats are not valid for this organisation.';

/** The columns a classification change may write beside the level and the caveats (the function's allowlist). */
type ReclassifyFields = Partial<Record<
    'summary' | 'sureness' | 'platform_location_id' | 'place_text' | 'occurred_at' | 'tags' | 'evidence_urls' | 'affiliated_org'
    | 'suggested_level' | 'subject_id' | 'subject_type', unknown>>;

/** The subject a record is on now; `known` when it cannot be read (logged: the write it follows has committed) or is gone. */
async function subjectNow(organizationId: string, reportId: string, known: string | null): Promise<string | null> {
    const { data, error } = await supabase.from('intel_reports').select('subject_id').eq('id', reportId).eq('organization_id', organizationId).maybeSingle();
    if (error) log.warn('intel: the subject a changed record is on could not be read', { organizationId, err: error });
    return error || !data ? known : (data as { subject_id: string | null }).subject_id;
}

/** The subject an acceptance landed on, as a screen names it; null when it cannot be read (logged: the acceptance has committed). */
async function subjectNamed(organizationId: string, subjectId: string): Promise<IntelSubjectRef | null> {
    try {
        const { id, kind, handle } = await subjectInOrg(organizationId, subjectId);
        return { id, kind, handle };
    } catch (err) {
        log.warn('intel: the subject of an accepted record could not be read', { organizationId, err });
        return null;
    }
}

/** Work out again every subject an accepted record weighed on across a write: the one read before it and the one it is on now. */
async function recomputeBoth(organizationId: string, subjectIds: ReadonlyArray<string | null>, cause: Parameters<typeof recomputeSubject>[2]): Promise<void> {
    for (const s of new Set(subjectIds)) if (s) await recomputeSubject(organizationId, s, cause);
}

/**
 * Change a record's classification as judged from `rec` (its state, level and caveats as this request read them), in one
 * transaction. Each refusal of the function is answered in words: the judgement moved (409 REPORT_MOVED), it was decided
 * meanwhile (409 in the caller's `decided` words), it is gone (the ONE 404), a caveat not this org's (a SecurityDenial).
 * Answers the subject the record is on once it is written.
 */
async function reclassifyReport(
    organizationId: string,
    rec: RecordRow & { markers: number[] },
    c: { mode: 'author' | 'officer' | 'accept'; level: number; markers: readonly number[]; fields: ReclassifyFields; actorId?: number; now?: string; decided: { words: string; code: string } },
): Promise<string | null> {
    // A read the AI wrote from this record as it was no longer covers it: its subject's reads go BEFORE the change, so a drop
    // that fails writes nothing (a retry still reaches it), and again after it for a read stored in between (that one logs a
    // failure: the change has committed, and the act's owed rows, notices and recompute must still run). A record that leaves
    // its subject (an acceptance setting the kind) leaves that subject's reads describing a record no longer on it.
    const before = new Set(rec.markers);
    const after = new Set(c.markers);
    const leaves = typeof c.fields.subject_id === 'string' && c.fields.subject_id !== rec.subject_id;
    const moved = leaves || c.level !== (rec.classification_level ?? 0) || before.size !== after.size || [...after].some((m) => !before.has(m));
    if (moved) await dropAiReads(organizationId, [rec.subject_id]);
    const { error } = await supabase.rpc('intel_report_reclassify', {
        p_org: organizationId,
        p_report: rec.id,
        p_mode: c.mode,
        p_seen_state: rec.review_state,
        p_seen_level: rec.classification_level ?? 0,
        p_seen_markers: [...rec.markers],
        p_level: c.level,
        p_markers: [...new Set(c.markers)],
        p_fields: c.fields as never,
        ...(c.actorId === undefined ? {} : { p_actor: c.actorId }),
        ...(c.now === undefined ? {} : { p_now: c.now }),
    });
    if (!error) {
        // The function compares no subject, so a move (moveReport) can land between this request's read and its write: the
        // subject the record stands on now is read again, and it is the one whose word this change moved.
        const on = await subjectNow(organizationId, rec.id, leaves ? c.fields.subject_id as string : rec.subject_id);
        if (moved) await dropAiReadsAfterWrite(organizationId, [rec.subject_id, on]);
        return on;
    }
    const word = (error as { code?: string }).code === 'P0001' ? (error as { message?: string }).message : null;
    if (word === 'report_moved') throw intelRefusal(MOVED_WORDS, 'REPORT_MOVED', 409);
    if (word === 'report_decided') throw intelRefusal(c.decided.words, c.decided.code, 409);
    if (word === 'report_gone') throw intelGone('record', { organizationId });
    if (word === 'marker_not_in_org') {
        throw new SecurityDenial(CAVEAT_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, field: 'markerId' } });
    }
    throw error;
}

// ── Filing and the encounter ────────────────────────────────────────────────

export interface FilePayload {
    subjectId?: unknown;
    handle?: unknown;
    /** v15's create window sent `targetId` (the stale-tab alias). */
    targetId?: unknown;
    subjectKind?: unknown;
    subjectType?: unknown;
    what?: unknown;
    summary?: unknown;
    placeKey?: unknown;
    placeText?: unknown;
    occurredAt?: unknown;
    sureness?: unknown;
    /** The org the record puts its person in, by name (Associates match it to that org's file). */
    affiliatedOrg?: unknown;
    suggestedLevel?: unknown;
    classificationLevel?: unknown;
    markerIds?: unknown;
    taskId?: unknown;
    requestId?: unknown;
}

const WHAT_WORDS = { missing: 'Say what happened.', tooLong: `What happened is ${INTEL_SUMMARY_MAX} characters at most.`, code: 'BAD_WHAT' };
const PLACE_WORDS = { missing: '', tooLong: `A place is ${INTEL_PLACE_TEXT_MAX} characters at most.`, code: 'BAD_PLACE' };
const FUTURE_SLACK_MS = 5 * 60_000;
const ORG_IN_ORG_WORDS = 'Only a person can be affiliated with an org.';

/** The org a record puts its person in, as its own file would spell it (`handleOf`'s cleaning, one leading "@" aside, so the two match); null: none. */
const affiliationOf = (raw: unknown): string | null =>
    lineOf(typeof raw === 'string' ? raw.trim().replace(/^@/, '') : raw, INTEL_AFFILIATION_MAX, { missing: '', tooLong: `An affiliation is ${INTEL_AFFILIATION_MAX} characters at most.`, code: 'BAD_AFFILIATION' }, false);

function surenessOf(raw: unknown, required: boolean): IntelSureness | null {
    if (raw === undefined || raw === null || raw === '') {
        if (required) throw intelRefusal('Say how sure you are: first hand, second hand or rumour.', 'BAD_SURENESS', 400);
        return null;
    }
    if (typeof raw === 'string' && (INTEL_SURENESS as readonly string[]).includes(raw)) return raw as IntelSureness;
    throw intelRefusal('Say how sure you are: first hand, second hand or rumour.', 'BAD_SURENESS', 400);
}

/** A request named as a record's context: this org's, and one the filer can read (the board, its client or its lead). */
async function requestContext(organizationId: string, raw: unknown, actor: IntelActor): Promise<string | null> {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 64) throw intelRefusal('That request is not available.', 'REQUEST_GONE', 400);
    const { data, error } = await supabase.from('service_requests').select('id, client_id, lead_responder_id')
        .eq('id', raw).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as { id: string; client_id: number | null; lead_responder_id: number | null } | null;
    const board = row ? canReadRequestBoard({ id: actor.id, roleId: actor.roleId ?? null, permissions: actor.permissions ? [...actor.permissions] : null }, await placedClientRoleId(organizationId)) : false;
    if (!row || !(board || row.client_id === actor.id || row.lead_responder_id === actor.id)) {
        throw new RenderableDenial('That request is not available.', { auditEvent: 'intel.write.not_available', outcome: 'refused', clientCode: 'REQUEST_GONE', httpStatus: 404, fields: { organizationId } });
    }
    return row.id;
}

/** A task named as the question a record answers: this org's, open, and one the filer clears; with its level, where an answer starts. */
async function taskContext(organizationId: string, raw: unknown, actor: IntelActor): Promise<{ id: string; level: number } | null> {
    if (raw === undefined || raw === null || raw === '') return null;
    const id = uuidOf(raw, 'That task is no longer available.', 'TASK_GONE');
    const { data, error } = await supabase.from('intel_collection_tasks').select('id, classification_level, closed_at')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as { id: string; classification_level: number; closed_at: string | null } | null;
    if (!row || !readerClears(actor, { level: row.classification_level, markers: [] })) throw intelGone('task', { organizationId });
    if (row.closed_at !== null) throw intelRefusal('That task is closed.', 'TASK_CLOSED', 409);
    return { id: row.id, level: normalizeClassificationLevel(row.classification_level) };
}

/** A level the filer sent, or null for none (absent, empty or no number): only then does an answer take its task's. */
const levelSent = (raw: unknown): number | null =>
    (raw === undefined || raw === null || raw === '' || !Number.isFinite(Number(raw)) ? null : normalizeClassificationLevel(raw));

/**
 * File a report or log an encounter. Lands UNVERIFIED at its suggested level, weighs nothing until an officer accepts it, recomputes nothing (a subject new to the file gets
 * its first row, so it never reads "not checked" for long). An answer to a task that names no level starts at the task's own, so a classified question is never answered to
 * everyone by default; a level the filer sent stands, 0 included. The stale-tab alias (`intel:create_report`) keeps its caveats through the same ceiling; its threat, tags and
 * evidence are ignored.
 */
export async function fileRecord(
    organizationId: string,
    actor: IntelActor,
    p: FilePayload,
    opts: { kind: 'report' | 'encounter'; alias?: boolean },
): Promise<{ id: string; subjectId: string }> {
    if (!organizationId) throw new Error('fileRecord: organizationId is required');
    const encounter = opts.kind === 'encounter';
    const what = encounter
        ? (textOf(p.what ?? p.summary, INTEL_SUMMARY_MAX, WHAT_WORDS, false) ?? 'Sighting logged.')
        : (textOf(p.what ?? p.summary, INTEL_SUMMARY_MAX, WHAT_WORDS) as string);
    const sureness = encounter ? 'first_hand' : surenessOf(p.sureness, !opts.alias);
    const task = await taskContext(organizationId, p.taskId, actor);
    const level = levelSent(p.suggestedLevel ?? p.classificationLevel) ?? task?.level ?? 0;
    const markerIds = await markersInOrg(organizationId, p.markerIds, 'fileRecord');
    await assertCanClassify(actor.id, organizationId, { level, markerIds }, { bypass: bypasses(actor), fnName: 'fileRecord' });
    const placeKey = await placeKeyOf(p.placeKey);
    const placeText = placeKey === null ? lineOf(p.placeText, INTEL_PLACE_TEXT_MAX, PLACE_WORDS, false) : null;
    const occurredAt = instantOf(p.occurredAt, 'That time is not a time.', 'BAD_TIME');
    if (occurredAt !== null && Date.parse(occurredAt) > Date.now() + FUTURE_SLACK_MS) throw intelRefusal('That time has not happened yet.', 'BAD_TIME', 400);
    const affiliation = affiliationOf(p.affiliatedOrg);
    const requestId = await requestContext(organizationId, p.requestId, actor);

    let subject: IntelSubjectRef;
    if (p.subjectId !== undefined && p.subjectId !== null && p.subjectId !== '') {
        // A subject picked from the file: one this filer can see something on (else its ONE 404, no oracle).
        subject = await readableSubject(organizationId, p.subjectId, actor);
    } else {
        const kind = subjectKindOf(p.subjectKind ?? p.subjectType);
        // Refused before the file could be made.
        if (affiliation !== null && kind === 'org' && !opts.alias) throw intelRefusal(ORG_IN_ORG_WORDS, 'BAD_AFFILIATION', 400);
        subject = await findOrCreateSubject(organizationId, kind, p.handle ?? p.targetId);
    }
    if (affiliation !== null && subject.kind === 'org' && !opts.alias) throw intelRefusal(ORG_IN_ORG_WORDS, 'BAD_AFFILIATION', 400);

    const sealed = markerIds.length > 0;
    const { data, error } = await supabase.from('intel_reports').insert({
        organization_id: organizationId,
        subject_id: subject.id,
        target_id: subject.handle,
        subject_type: subjectTypeOf(subject.kind),
        threat_level: 'None',
        summary: what,
        created_by_id: actor.id,
        classification_level: sealed ? SEALED_LEVEL : level,
        suggested_level: level,
        record_kind: opts.kind,
        origin: 'local',
        review_state: 'unverified',
        sureness,
        platform_location_id: placeKey,
        place_text: placeText,
        occurred_at: occurredAt,
        affiliated_org: subject.kind === 'person' ? affiliation : null,
        task_id: task?.id ?? null,
        request_id: requestId,
        tags: [],
    }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    if (sealed) {
        try {
            await addMarkers(id, markerIds);
            const { error: unseal } = await supabase.from('intel_reports').update({ classification_level: level }).eq('id', id).eq('organization_id', organizationId);
            if (unseal) throw unseal;
        } catch (err) {
            // Never leave a half-written record: a sealed row nobody can read but intel:manage is removed.
            await supabase.from('intel_reports').delete().eq('id', id).eq('organization_id', organizationId);
            throw err;
        }
    }
    await sightingSeen(organizationId, subject.id);
    // The open files and queues read it now: the first standing's recompute has said so, or this does.
    if (!(await ensureStanding(organizationId, subject.id))) broadcastSubject(organizationId, subject.id);
    // Owed work for the verifiers who clear it (never told of a filing they cannot read).
    await noticeReportFiled(organizationId, { reportId: id, filerId: actor.id, level, markers: markerIds, kind: opts.kind });
    return { id, subjectId: subject.id };
}

/** A new sighting on a subject: its running bulletins' unanswered renewals start again (two with no sighting). */
async function sightingSeen(organizationId: string, subjectId: string): Promise<void> {
    const { error } = await supabase.from('intel_bulletins').update({ renewals_unsighted: 0 })
        .eq('organization_id', organizationId).eq('subject_id', subjectId).is('filed_at', null).gt('renewals_unsighted', 0);
    if (error) log.warn('intel: a sighting did not reset its bulletins', { organizationId, err: error });
}

/** A subject with no row yet gets its first (an unverified record changes no word: this is the "not checked" gap only); answers whether it wrote one, which signals. */
async function ensureStanding(organizationId: string, subjectId: string): Promise<boolean> {
    const { data, error } = await supabase.from('intel_standings').select('subject_id').eq('subject_id', subjectId).eq('organization_id', organizationId).maybeSingle();
    if (error) { log.warn('intel: the standing row could not be read', { organizationId, err: error }); return false; }
    if (data) return false;
    return (await recomputeSubject(organizationId, subjectId, { cause: 'record' })).status === 'written';
}

// ── The filer's own edit and withdrawal; the officer's edit and delete ───────────────────────────

export interface UpdatePayload {
    what?: unknown;
    summary?: unknown;
    placeKey?: unknown;
    placeText?: unknown;
    occurredAt?: unknown;
    sureness?: unknown;
    suggestedLevel?: unknown;
    classificationLevel?: unknown;
    markerIds?: unknown;
    tags?: unknown;
    evidenceUrls?: unknown;
    affiliatedOrg?: unknown;
}

export const TAG_MAX = 50;
export const TAGS_MAX = 25;
const EVIDENCE_MAX = 20;

/** An officer's tags: each one line of TAG_MAX at most, TAGS_MAX at most; refused past either, never cut. */
export function tagsOf(raw: unknown): string[] {
    if (raw === null) return [];
    if (!Array.isArray(raw)) throw intelRefusal('Tags are a list.', 'BAD_TAGS', 400);
    const tags = [...new Set(raw.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean))];
    if (tags.length > TAGS_MAX) throw intelRefusal(`A record carries ${TAGS_MAX} tags at most.`, 'BAD_TAGS', 400);
    if (tags.some((t) => [...t].length > TAG_MAX)) throw intelRefusal(`A tag is ${TAG_MAX} characters at most.`, 'BAD_TAGS', 400);
    return tags;
}

/** An officer's evidence links: each a public web address, EVIDENCE_MAX at most; anything else is refused, never dropped. */
function evidenceOf(raw: unknown): string[] {
    if (raw === null) return [];
    if (!Array.isArray(raw)) throw intelRefusal('Evidence links are a list.', 'BAD_EVIDENCE', 400);
    if (raw.length > EVIDENCE_MAX) throw intelRefusal(`A record carries ${EVIDENCE_MAX} evidence links at most.`, 'BAD_EVIDENCE', 400);
    return raw.map((x) => {
        const url = sanitizePublicLinkUrl(x);
        if (!url) throw intelRefusal('One of those evidence links is not a web address.', 'BAD_EVIDENCE', 400);
        return url;
    });
}

/**
 * The author while the record is unverified (its four fields, the affiliation and the suggestion, within their own ceiling),
 * or intel:manage at any time. An accepted record an officer reclassifies recomputes its subject. Anything else is refused
 * in words.
 */
export async function updateReport(organizationId: string, actor: IntelActor, rawId: unknown, u: UpdatePayload): Promise<{ id: string }> {
    const rec = await readableRecord(organizationId, rawId, actor);
    const manage = bypasses(actor);
    const author = rec.created_by_id === actor.id && rec.review_state === 'unverified';
    if (!manage && !author) {
        throw intelRefusal(rec.created_by_id === actor.id ? 'This report was already reviewed: it can no longer be edited.' : 'Only its filer can edit this report.', 'REPORT_LOCKED', 403);
    }
    if (rec.record_kind !== 'report' && rec.record_kind !== 'encounter') throw intelRefusal('This record cannot be edited.', 'REPORT_LOCKED', 403);
    const patch: Record<string, unknown> = {};
    if (u.what !== undefined || u.summary !== undefined) patch.summary = textOf(u.what ?? u.summary, INTEL_SUMMARY_MAX, WHAT_WORDS);
    if (u.sureness !== undefined) patch.sureness = surenessOf(u.sureness, true);
    if (u.placeKey !== undefined) {
        patch.platform_location_id = await placeKeyOf(u.placeKey);
        if (patch.platform_location_id !== null) patch.place_text = null;
    }
    if (u.placeText !== undefined && patch.platform_location_id == null) patch.place_text = lineOf(u.placeText, INTEL_PLACE_TEXT_MAX, PLACE_WORDS, false);
    if (u.occurredAt !== undefined) {
        const t = instantOf(u.occurredAt, 'That time is not a time.', 'BAD_TIME');
        if (t !== null && Date.parse(t) > Date.now() + FUTURE_SLACK_MS) throw intelRefusal('That time has not happened yet.', 'BAD_TIME', 400);
        patch.occurred_at = t;
    }
    if (u.affiliatedOrg !== undefined) {
        patch.affiliated_org = affiliationOf(u.affiliatedOrg);
        // Only a person is put in an org, as at filing; one an older record holds can still be cleared.
        if (patch.affiliated_org !== null && rec.subject_id && (await subjectInOrg(organizationId, rec.subject_id))?.kind === 'org') throw intelRefusal(ORG_IN_ORG_WORDS, 'BAD_AFFILIATION', 400);
    }
    if (manage) {
        if (u.tags !== undefined) patch.tags = tagsOf(u.tags);
        if (u.evidenceUrls !== undefined) patch.evidence_urls = evidenceOf(u.evidenceUrls);
    }
    const levelAsked = u.suggestedLevel ?? u.classificationLevel;
    const level = levelAsked === undefined ? null : normalizeClassificationLevel(levelAsked);
    const markers = u.markerIds === undefined ? null : await markersInOrg(organizationId, u.markerIds, 'updateReport');
    const judged = level !== null || markers !== null;
    const nextLevel = level ?? rec.classification_level ?? 0;
    const nextMarkers = markers ?? rec.markers;
    if (judged) {
        // Changing it needs the editor to clear what it is NOW (a filer never lowers what an officer raised).
        await assertCanReclassify(actor.id, organizationId, { level: rec.classification_level, markerIds: rec.markers }, { level: nextLevel, markerIds: nextMarkers }, { bypass: manage, fnName: 'updateReport' });
        await assertCanClassify(actor.id, organizationId, { level: nextLevel, markerIds: nextMarkers }, { bypass: manage, fnName: 'updateReport' });
        if (level !== null && rec.review_state === 'unverified') patch.suggested_level = level;
    }
    const moved = (markers !== null && (markers.some((m) => !rec.markers.includes(m)) || rec.markers.some((m) => !markers.includes(m))))
        || (level !== null && level !== rec.classification_level);
    const decided = { words: 'This report was already reviewed: it can no longer be edited.', code: 'REPORT_LOCKED' };
    // The subject it is on once written: a move that crossed this edit is followed (moveReport).
    let on = rec.subject_id;
    if (judged) {
        // The classification was judged: ONE call writes it, the caveats and the other fields, only while the state, level
        // and caveats read here still stand (the author's edit only while the record is unverified).
        on = await reclassifyReport(organizationId, rec, { mode: manage ? 'officer' : 'author', level: nextLevel, markers: nextMarkers, fields: patch, decided });
    } else {
        // The author's edit always goes through the guarded write (an empty one is a no-op write of its state).
        if (!manage && Object.keys(patch).length === 0) patch.review_state = 'unverified';
        if (Object.keys(patch).length > 0) {
            let q = supabase.from('intel_reports').update(patch).eq('id', rec.id).eq('organization_id', organizationId);
            // The author's edit holds only while it is still unverified (a review that landed first wins).
            if (!manage) q = q.eq('review_state', 'unverified');
            const { data, error } = await q.select('id, subject_id');
            if (error) throw error;
            on = ((data ?? []) as Array<{ subject_id: string | null }>)[0]?.subject_id ?? on;
            if ((data ?? []).length === 0) throw manage ? intelGone('record', { organizationId }) : intelRefusal(decided.words, decided.code, 409);
        }
    }
    if (rec.review_state === 'accepted' && on) {
        await recomputeBoth(organizationId, [rec.subject_id, on], { cause: 'record', by: actor.id });
    } else {
        broadcastSubject(organizationId, on);
    }
    // A report waiting for review that now reads differently is owed by the verifiers who clear it NOW.
    if (rec.review_state === 'unverified' && moved) {
        await retargetReportOwed(organizationId, { reportId: rec.id, filerId: rec.created_by_id, level: level ?? rec.classification_level ?? 0, markers: markers ?? rec.markers, kind: rec.record_kind === 'encounter' ? 'encounter' : 'report' });
    }
    return { id: rec.id };
}

/** The filer takes back their own unverified report. It stays on the dossier as WITHDRAWN; it weighed nothing. */
export async function withdrawReport(organizationId: string, actor: IntelActor, rawId: unknown): Promise<{ id: string }> {
    const rec = await readableRecord(organizationId, rawId, actor);
    if (rec.created_by_id !== actor.id) throw intelRefusal('Only its filer can withdraw this report.', 'NOT_FILER', 403);
    const { data, error } = await supabase.from('intel_reports').update({ review_state: 'withdrawn', withdrawn_at: new Date().toISOString() })
        .eq('id', rec.id).eq('organization_id', organizationId).eq('review_state', 'unverified').select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('This report was already reviewed: it can no longer be withdrawn.', 'REPORT_DECIDED', 409);
    await resolveReportOwed(organizationId, rec.id, actor.id);
    await resolveQuestionsOf(organizationId, [rec.id], { by: 'user', userId: actor.id });
    broadcastSubject(organizationId, rec.subject_id);
    return { id: rec.id };
}

/** intel:manage deletes a record (audited by the action). An accepted one recomputes its subject; its questions close. */
export async function deleteReport(organizationId: string, actor: IntelActor, rawId: unknown): Promise<{ id: string; subjectId: string | null }> {
    const rec = await readableRecord(organizationId, rawId, actor);
    // Its questions are read first: the delete cascades them away, and their owed rows must still close.
    const questions = await questionIdsOf(organizationId, [rec.id]);
    // Its subject's AI reads go before the delete (a drop that fails deletes nothing) and after it (one stored in between;
    // a failure there is logged, so the owed rows still close and the handler's audit still runs).
    await dropAiReads(organizationId, [rec.subject_id]);
    const { data, error } = await supabase.from('intel_reports').delete().eq('id', rec.id).eq('organization_id', organizationId).select('id, review_state, subject_id');
    if (error) throw error;
    const gone = ((data ?? []) as Array<{ id: string; review_state: string | null; subject_id: string | null }>)[0];
    if (!gone) throw intelGone('record', { organizationId });
    await dropAiReadsAfterWrite(organizationId, [rec.subject_id, gone.subject_id]);
    // A record that waited for review is owed by nobody now. Judged on the row as it was DELETED, not as it was read: a
    // reopen that landed in between made a decided record wait again and wrote its owed row (a review that landed in
    // between closed its own).
    if (gone.review_state === 'unverified') await resolveReportOwed(organizationId, rec.id, actor.id);
    await resolveQuestions(organizationId, questions, { by: 'user', userId: actor.id });
    if ((rec.review_state === 'accepted' || gone.review_state === 'accepted') && gone.subject_id) await recomputeBoth(organizationId, [rec.subject_id, gone.subject_id], { cause: 'record', by: actor.id });
    else broadcastSubject(organizationId, gone.subject_id);
    return { id: rec.id, subjectId: gone.subject_id };
}

const idList = (raw: unknown, what: string): string[] => {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw intelRefusal(`${what} are a list.`, 'BAD_LIST', 400);
    if (raw.length > INTEL_BULK_MAX) throw intelRefusal(`Choose ${INTEL_BULK_MAX} at most at a time.`, 'TOO_MANY', 400);
    return [...new Set(raw.map((x) => uuidOf(x, 'One of those is no longer available.', 'ITEM_GONE')))];
};

/**
 * The Index's bulk delete (intel:manage): records, and advisories among them. An advisory row also needs `warrant:manage`
 * (through the ladder) and is judged by deleteAdvisory's own read rule (readableAdvisories: intel:view, the actor reads it,
 * never a blocked source's); any refused row refuses the WHOLE call in words, with nothing deleted. Touched subjects
 * recompute.
 */
export async function bulkDelete(organizationId: string, actor: IntelActor, p: { reportIds?: unknown; advisoryIds?: unknown }): Promise<{ reports: number; advisories: number }> {
    if (!organizationId) throw new Error('bulkDelete: organizationId is required');
    const reportIds = idList(p.reportIds, 'Records');
    const advisoryIds = idList(p.advisoryIds, 'Advisories');
    if (reportIds.length + advisoryIds.length === 0) throw intelRefusal('Choose something to delete.', 'NOTHING_CHOSEN', 400);
    if (reportIds.length + advisoryIds.length > INTEL_BULK_MAX) throw intelRefusal(`Choose ${INTEL_BULK_MAX} at most at a time.`, 'TOO_MANY', 400);
    // Every row is read and judged BEFORE anything is deleted.
    const records = await readableRecords(organizationId, reportIds, actor);
    let advisories: Array<{ id: string; subject_id: string | null }> = [];
    if (advisoryIds.length > 0) {
        if (!permissionSatisfied(actor.permissions as string[] | null | undefined, 'warrant:manage')) {
            throw intelRefusal('Deleting an advisory needs the permission to amend and rescind advisories. Nothing was deleted.', 'ADVISORY_MANAGE_REQUIRED', 403);
        }
        const rows = await readableAdvisories(organizationId, advisoryIds, actor, { gone: 'bulk' });
        await assertNoAdvisoryAboutActor(organizationId, actor, rows);
        advisories = rows.map((r) => ({ id: r.id, subject_id: r.subject_id }));
    }
    let goneStates = new Map<string, string | null>();
    let goneFrom = new Map<string, string | null>();
    if (records.length > 0) {
        const questions = await questionIdsOf(organizationId, records.map((r) => r.id));
        await dropAiReads(organizationId, records.map((r) => r.subject_id));
        const { data: deleted, error } = await supabase.from('intel_reports').delete().eq('organization_id', organizationId).in('id', records.map((r) => r.id)).select('id, review_state, subject_id');
        if (error) throw error;
        // Judged on each row as it was deleted (a reopen in between made a decided one wait again), as deleteReport is.
        const rows = (deleted ?? []) as Array<{ id: string; review_state: string | null; subject_id: string | null }>;
        goneStates = new Map(rows.map((d) => [d.id, d.review_state]));
        goneFrom = new Map(rows.map((d) => [d.id, d.subject_id]));
        await dropAiReadsAfterWrite(organizationId, [...records.map((r) => r.subject_id), ...goneFrom.values()]);
        for (const [id, state] of goneStates) if (state === 'unverified') await resolveReportOwed(organizationId, id, actor.id);
        await resolveQuestions(organizationId, questions, { by: 'user', userId: actor.id });
    }
    let goneAdvisories = new Set<string>();
    if (advisories.length > 0) {
        const { data: deleted, error } = await supabase.from('warrants').delete().eq('organization_id', organizationId).in('id', advisories.map((a) => a.id)).select('id');
        if (error) throw error;
        goneAdvisories = new Set(((deleted ?? []) as Array<{ id: string }>).map((d) => String(d.id)));
        for (const a of advisories) if (goneAdvisories.has(String(a.id))) await resolveAdvisoryReview(organizationId, a.id, actor.id);
    }
    const touched = new Set<string>();
    for (const r of records) {
        if (r.review_state !== 'accepted' && goneStates.get(r.id) !== 'accepted') continue;
        for (const s of [r.subject_id, goneFrom.get(r.id)]) if (s) touched.add(s);
    }
    for (const a of advisories) if (a.subject_id) touched.add(a.subject_id);
    for (const s of touched) await recomputeSubject(organizationId, s, { cause: 'record', by: actor.id });
    if (touched.size === 0 && goneStates.size + goneAdvisories.size > 0) broadcastSubject(organizationId, null);
    // The records and advisories deleted, not those read (one deleted by another between the read and the delete is not ours).
    return { reports: goneStates.size, advisories: goneAdvisories.size };
}

// ── Review ─────────────────────────────────────────────────────────────────

/** The level and caveats an acceptance asks for, within the officer's ceiling (assertCanClassify: the ceiling). */
async function acceptanceOf(organizationId: string, actor: IntelActor, rec: RecordRow & { markers: number[] }, p: { level?: unknown; markerIds?: unknown }) {
    const level = normalizeClassificationLevel(p.level ?? rec.classification_level);
    const markers = p.markerIds === undefined ? rec.markers : await markersInOrg(organizationId, p.markerIds, 'acceptReport');
    // An acceptance that changes the classification needs the officer to clear what it is NOW (a filer-verifier reads
    // their own report by authorship, never by clearance), and the target within their ceiling.
    await assertCanReclassify(actor.id, organizationId, { level: rec.classification_level, markerIds: rec.markers }, { level, markerIds: markers }, { bypass: bypasses(actor), fnName: 'acceptReport' });
    await assertCanClassify(actor.id, organizationId, { level, markerIds: markers }, { bypass: bypasses(actor), fnName: 'acceptReport' });
    return { level, markers };
}

/** What the preview may say to this reader of a computed row: the word always; the rest only if they clear the row. */
function shownFor(actor: IntelActor, row: IntelStandingRow) {
    const board = readsIntelBoard(actor.permissions);
    const clears = readerClears(actor, { level: row.maxLevel, markers: row.markers });
    return {
        word: boardWord(row.word, board),
        confidence: clears ? row.confidence : null,
        pattern: clears ? row.lines.some((l) => l.kind === 'pattern') : null,
    };
}

/**
 * "Accepting this will": the word now and after, as THIS officer is allowed to see them (the confidence and a tripped
 * pattern only when they clear every line the row draws on). Writes nothing.
 */
export async function previewAccept(organizationId: string, actor: IntelActor, p: { reportId?: unknown; level?: unknown; markerIds?: unknown }) {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    if (rec.review_state !== 'unverified') throw intelRefusal('This report was already reviewed.', 'REPORT_DECIDED', 409);
    if (!rec.subject_id) throw intelGone('record', { organizationId });
    const { level, markers } = await acceptanceOf(organizationId, actor, rec, p);
    const now = new Date().toISOString();
    const preview = await previewSubject(organizationId, rec.subject_id, (input, ids) => ({
        ...input,
        records: input.records.map((r, i) => (ids[i] === rec.id ? { ...r, state: 'accepted', acceptedAt: now, level, markers } : r)),
    }), now);
    if (!preview) throw intelGone('record', { organizationId });
    const before = shownFor(actor, preview.before);
    const after = shownFor(actor, preview.after);
    return {
        before,
        after,
        patternTripped: before.pattern === null || after.pattern === null ? null : (!before.pattern && after.pattern),
        acceptedByFiler: rec.created_by_id === actor.id,
    };
}

/** A decision is about the subject the officer's screen showed; a tab from before it was sent names none. */
function assertStillOn(subjectId: string | null, shown: unknown): void {
    if (shown !== undefined && shown !== subjectId) throw intelRefusal('This report changed while you were reviewing it. Look again.', 'REPORT_MOVED', 409);
}

/**
 * Accept (intel:verify): a compare-and-set on `unverified`, at a level and caveats within the officer's ceiling, and the
 * subject's kind when the officer sets it (a new name defaulted to a person). Closes an answered task, resolves the
 * report's questions, tells the filer, recomputes. The subject the officer's screen showed (`fromSubjectId`; a tab from
 * before it was sent says none) must be the one the report is on: a report moved meanwhile is a 409, never accepted onto a
 * subject nobody reviewed it for. Answers the subject it landed on by name, so a bulletin raised from it names that one.
 */
export async function acceptReport(
    organizationId: string,
    actor: IntelActor,
    p: { reportId?: unknown; fromSubjectId?: unknown; level?: unknown; markerIds?: unknown; subjectKind?: unknown },
): Promise<{ id: string; subjectId: string; subject: IntelSubjectRef | null; acceptedByFiler: boolean }> {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    if (rec.review_state !== 'unverified') throw intelRefusal('This report was already reviewed.', 'REPORT_DECIDED', 409);
    if (rec.record_kind !== 'report' && rec.record_kind !== 'encounter') throw intelRefusal('This record is not reviewed.', 'REPORT_DECIDED', 409);
    assertStillOn(rec.subject_id, p.fromSubjectId);
    const { level, markers } = await acceptanceOf(organizationId, actor, rec, p);

    // The subject's kind (the accept panel's choice): the record moves to the subject of that kind and handle.
    let toSubject = rec.subject_id;
    let kind: IntelSubjectKind | null = null;
    if (p.subjectKind !== undefined && p.subjectKind !== null && p.subjectKind !== '') {
        kind = subjectKindOf(p.subjectKind);
        const current = rec.subject_id ? await subjectInOrg(organizationId, rec.subject_id) : null;
        if (!current || current.kind !== kind) toSubject = (await findOrCreateSubject(organizationId, kind, current?.handle ?? rec.target_id)).id;
    }
    if (!toSubject) toSubject = (await findOrCreateSubject(organizationId, 'person', rec.target_id)).id;

    // An acceptance judges the classification: ONE call accepts it at its level and caveats, only while the state, level
    // and caveats read here still stand.
    const decided = { words: 'This report was already reviewed.', code: 'REPORT_DECIDED' };
    const now = new Date().toISOString();
    // The subject is written only when the acceptance changes it: one an officer moved the report to meanwhile is kept.
    const subjectId = await reclassifyReport(organizationId, rec, {
        mode: 'accept', level, markers, actorId: actor.id, now, decided,
        fields: { ...(toSubject === rec.subject_id ? {} : { subject_id: toSubject }), ...(kind ? { subject_type: subjectTypeOf(kind) } : {}), ...(kind === 'org' ? { affiliated_org: null } : {}) },
    }) ?? toSubject;
    await resolveReportOwed(organizationId, rec.id, actor.id);

    if (rec.task_id) {
        const { data: closed, error: closeErr } = await supabase.from('intel_collection_tasks')
            .update({ closed_at: now, closed_by: actor.id, closed_reason: 'answered' })
            .eq('id', rec.task_id).eq('organization_id', organizationId).is('closed_at', null).select('id, posted_by');
        if (closeErr) log.warn('intel: an answered task did not close', { organizationId, err: closeErr });
        const task = (closed ?? [])[0] as { id: string; posted_by: number | null } | undefined;
        if (task) await noticeTaskAnswered(organizationId, { posterId: task.posted_by, actorId: actor.id });
    }
    await resolveQuestionsOf(organizationId, [rec.id], { by: 'user', userId: actor.id });
    await noticeReviewed(organizationId, { filerId: rec.created_by_id, accepted: true, subjectId, actorId: actor.id });
    await recomputeSubject(organizationId, subjectId, { cause: 'accept', by: actor.id, draws: { maxLevel: level, markers } });
    if (rec.subject_id && rec.subject_id !== subjectId) await recomputeSubject(organizationId, rec.subject_id, { cause: 'record', by: actor.id });
    return { id: rec.id, subjectId, subject: await subjectNamed(organizationId, subjectId), acceptedByFiler: rec.created_by_id === actor.id };
}

/** Reject (intel:verify) with a reason the filer reads on the record. It stays on the dossier as REJECTED. */
export async function rejectReport(organizationId: string, actor: IntelActor, p: { reportId?: unknown; fromSubjectId?: unknown; reason?: unknown }): Promise<{ id: string }> {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    assertStillOn(rec.subject_id, p.fromSubjectId);
    const reason = lineOf(p.reason, INTEL_REASON_MAX, { missing: 'Give the filer a reason.', tooLong: `A reason is ${INTEL_REASON_MAX} characters at most.`, code: 'BAD_REASON' }) as string;
    const { data, error } = await supabase.from('intel_reports')
        .update({ review_state: 'rejected', rejected_at: new Date().toISOString(), rejected_by: actor.id, rejected_reason: reason })
        .eq('id', rec.id).eq('organization_id', organizationId).eq('review_state', 'unverified').select('id, subject_id');
    if (error) throw error;
    // The subject read back: a move that landed after this request's read took the report with it.
    const rejected = ((data ?? []) as Array<{ id: string; subject_id: string | null }>)[0];
    if (!rejected) throw intelRefusal('This report was already reviewed.', 'REPORT_DECIDED', 409);
    await resolveReportOwed(organizationId, rec.id, actor.id);
    await resolveQuestionsOf(organizationId, [rec.id], { by: 'user', userId: actor.id });
    await noticeReviewed(organizationId, { filerId: rec.created_by_id, accepted: false, subjectId: rejected.subject_id, actorId: actor.id });
    broadcastSubject(organizationId, rejected.subject_id);
    return { id: rec.id };
}

/**
 * Reopen a decided report: an accepted or rejected report goes back to UNVERIFIED in ONE compare-and-set on the state this request read, its accepted_* and rejected_* cleared, so a crossing decision, delete or second
 * reopen lands wholly before it (this one is a 409 in words) or after it. An accepted one weighed: its subject is worked out again. The subject's AI reads go before the write and again after it, as the reclassify path
 * does (a read drew on the record as it was). For our own records, the verifiers who clear it owe its review again through the filing path (noticeReportFiled), whose resolve paths (accept, reject, withdraw, delete) close
 * it as before. A partner's record (origin ext) owes nothing, as its import did not: it waits in the queue as an import does, and a later block of its source (which makes it no one's to decide) can strand no owed row.
 * Its filer is told in generic words. A task its acceptance closed stays closed: its poster may reopen it. A withdrawn report is its filer's own act and stays withdrawn.
 */
export async function reopenReport(organizationId: string, actor: IntelActor, p: { reportId?: unknown }): Promise<{ id: string; subjectId: string | null }> {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    if (rec.record_kind !== 'report' && rec.record_kind !== 'encounter') throw intelRefusal('This record is not reviewed, so it cannot be reopened.', 'NOT_REVIEWED', 409);
    if (rec.review_state === 'unverified') throw intelRefusal('This report is already waiting for review.', 'REPORT_OPEN', 409);
    if (rec.review_state !== 'accepted' && rec.review_state !== 'rejected') throw intelRefusal('A withdrawn report stays withdrawn.', 'REPORT_WITHDRAWN', 409);
    await dropAiReads(organizationId, [rec.subject_id]);
    const { data, error } = await supabase.from('intel_reports')
        .update({ review_state: 'unverified', accepted_at: null, accepted_by: null, rejected_at: null, rejected_by: null, rejected_reason: null })
        .eq('id', rec.id).eq('organization_id', organizationId).eq('review_state', rec.review_state).select('id, subject_id');
    if (error) throw error;
    const reopened = ((data ?? []) as Array<{ id: string; subject_id: string | null }>)[0];
    if (!reopened) throw intelRefusal('This report changed while you were reopening it. Look again.', 'REPORT_MOVED', 409);
    const on = reopened.subject_id;
    await dropAiReadsAfterWrite(organizationId, [rec.subject_id, on]);
    if (rec.origin !== 'ext') {
        // Who owes the review is judged on the level and caveats as they stand once it waits again, read AFTER the claim: an
        // intel:manage reclassify of the decided record can land between this request's read and its claim (a verifier the
        // change put it above is never asked; one it brought in is). A later one sees it waiting and moves the row itself
        // (retargetReportOwed). Gone in between: the delete closed it, so nobody is asked. The claim has committed, so a read
        // that fails is logged as a failed notice is (the queue still lists the report) and the rest still runs.
        const { data: now, error: nowErr } = await supabase.from('intel_reports')
            .select('classification_level, intel_report_limiting_markers(marker_id)')
            .eq('id', rec.id).eq('organization_id', organizationId).maybeSingle();
        if (nowErr) log.warn('intel: a reopened report could not be read for its reviewers', { organizationId, err: nowErr });
        const stands = nowErr ? null : now as { classification_level: number | null; intel_report_limiting_markers: MarkerEmbed } | null;
        if (stands) await noticeReportFiled(organizationId, { reportId: rec.id, filerId: rec.created_by_id, level: stands.classification_level ?? 0, markers: markersOf(stands.intel_report_limiting_markers), kind: rec.record_kind === 'encounter' ? 'encounter' : 'report' });
    }
    await noticeReopened(organizationId, { filerId: rec.created_by_id, subjectId: on, actorId: actor.id });
    if (rec.review_state === 'accepted' && on) await recomputeBoth(organizationId, [rec.subject_id, on], { cause: 'record', by: actor.id });
    else broadcastSubject(organizationId, on);
    return { id: rec.id, subjectId: on };
}

/**
 * Move one report to the right subject (intel:verify): a waiting or accepted report or encounter filed under the wrong
 * handle, onto a file this officer can read or a handle typed (found or made as a filing does). The officer must clear the
 * report as an acceptance does, never read it only as its filer. ONE guarded write: the subject, state and level this
 * request read must still stand, and the subject the officer's screen showed (`fromSubjectId`) must be the one it is on, so
 * two crossing moves never both land. `target_id` stays the handle as filed: the filer's own list reads it, and nobody is
 * told of the move (a filer who opens no file never learns the new subject). As an acceptance that changes the kind does, a
 * record on an org loses its affiliation and both subjects' AI reads and words are worked out again; the review and the
 * questions stay owed (retargetQuestionsOwed: a filer who opens files finds the question where the report now is), and what
 * that filer was already told of a decision opens where the report now is (relinkFilerNotices).
 */
export async function moveReport(
    organizationId: string,
    actor: IntelActor,
    p: { reportId?: unknown; fromSubjectId?: unknown; subjectId?: unknown; handle?: unknown; subjectKind?: unknown },
): Promise<{ id: string; fromSubjectId: string | null; subjectId: string }> {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    if ((rec.record_kind !== 'report' && rec.record_kind !== 'encounter') || (rec.review_state !== 'unverified' && rec.review_state !== 'accepted')) {
        throw intelRefusal('Only a report that is waiting or accepted can be moved.', 'NOT_MOVABLE', 409);
    }
    if (!readerClears(actor, { level: rec.classification_level, markers: rec.markers })) {
        throw intelRefusal('You can read this report because you filed it. An officer cleared for it has to move it.', 'NOT_CLEARED', 403);
    }
    const crossed = () => intelRefusal('This report changed while you were moving it. Look again.', 'REPORT_MOVED', 409);
    if ((p.fromSubjectId ?? null) !== rec.subject_id) throw crossed();
    const from = rec.subject_id ? await subjectInOrg(organizationId, rec.subject_id) : null;
    const same = () => intelRefusal('This report is already on that file.', 'SAME_SUBJECT', 409);
    let to: IntelSubjectRef;
    if (p.subjectId !== undefined && p.subjectId !== null && p.subjectId !== '') {
        to = await readableSubject(organizationId, p.subjectId, actor);
    } else {
        const kind = subjectKindOf(p.subjectKind ?? from?.kind);
        // Judged before the file could be made, or the one it is on respelled.
        const typed = handleOf(typeof p.handle === 'string' ? p.handle.trim().replace(/^@/, '') : p.handle);
        if (from && from.kind === kind && from.handle.trim().toLowerCase() === typed.toLowerCase()) throw same();
        to = await findOrCreateSubject(organizationId, kind, typed);
    }
    if (to.id === rec.subject_id) throw same();

    await dropAiReads(organizationId, [rec.subject_id]);
    let q = supabase.from('intel_reports')
        .update({ subject_id: to.id, subject_type: subjectTypeOf(to.kind), ...(to.kind === 'org' ? { affiliated_org: null } : {}) })
        .eq('id', rec.id).eq('organization_id', organizationId).eq('review_state', rec.review_state);
    q = rec.subject_id === null ? q.is('subject_id', null) : q.eq('subject_id', rec.subject_id);
    q = rec.classification_level === null ? q.is('classification_level', null) : q.eq('classification_level', rec.classification_level);
    const { data, error } = await q.select('id, intel_report_limiting_markers(marker_id)');
    if (error) throw error;
    const moved = ((data ?? []) as unknown as Array<{ intel_report_limiting_markers: MarkerEmbed }>)[0];
    if (!moved) throw crossed();
    await dropAiReadsAfterWrite(organizationId, [rec.subject_id]);

    if (rec.review_state === 'accepted') {
        // What moves on either file is said only to who clears this report, its caveats as read and as written.
        const markers = [...new Set([...rec.markers, ...markersOf(moved.intel_report_limiting_markers)])];
        await recomputeBoth(organizationId, [rec.subject_id, to.id], { cause: 'record', by: actor.id, draws: { maxLevel: rec.classification_level ?? 0, markers } });
    } else {
        if (rec.created_by_id !== null) await retargetQuestionsOwed(organizationId, { reportId: rec.id, filerId: rec.created_by_id, subjectId: to.id });
        // One signal: it names no subject, so a reader of either file reads again.
        if (!(await ensureStanding(organizationId, to.id))) broadcastSubject(organizationId, to.id);
    }
    if (rec.created_by_id !== null && rec.subject_id) await relinkFilerNotices(organizationId, { filerId: rec.created_by_id, from: rec.subject_id, to: to.id });
    return { id: rec.id, fromSubjectId: rec.subject_id, subjectId: to.id };
}

/** Ask the filer a question (intel:verify) while the report waits: owed work for the filer until answered or decided. */
export async function askReport(organizationId: string, actor: IntelActor, p: { reportId?: unknown; question?: unknown }): Promise<{ id: number }> {
    const rec = await readableRecord(organizationId, p.reportId, actor);
    if (rec.review_state !== 'unverified') throw intelRefusal('This report was already reviewed.', 'REPORT_DECIDED', 409);
    if (rec.created_by_id === null) throw intelRefusal('Its filer is no longer a member: accept or reject it instead.', 'NO_FILER', 409);
    const question = textOf(p.question, INTEL_QUESTION_MAX, { missing: 'Write the question.', tooLong: `A question is ${INTEL_QUESTION_MAX} characters at most.`, code: 'BAD_QUESTION' }) as string;
    const { data, error } = await supabase.from('intel_report_questions')
        .insert({ organization_id: organizationId, report_id: rec.id, asked_by: actor.id, question }).select('id').single();
    if (error) throw error;
    const id = (data as { id: number }).id;
    await noticeQuestionAsked(organizationId, { filerId: rec.created_by_id, questionId: id, subjectId: rec.subject_id, actorId: actor.id });
    // Read again once the filer's row exists: a move that crossed this ask may have looked for its open questions before
    // this one was there, so the question is asked again where the report now is (a later move finds both and does it itself).
    const on = await subjectNow(organizationId, rec.id, rec.subject_id);
    if (on && on !== rec.subject_id) await retargetQuestionsOwed(organizationId, { reportId: rec.id, filerId: rec.created_by_id, subjectId: on });
    // Another officer with this report open sees that it was asked.
    broadcastSubject(organizationId, on);
    return { id };
}

/** The filer answers a question on their own report (intel:create). Resolves their owed row quietly; the officer who asked is told. */
export async function answerQuestion(organizationId: string, actor: IntelActor, p: { questionId?: unknown; answer?: unknown }): Promise<{ id: number }> {
    if (!organizationId) throw new Error('answerQuestion: organizationId is required');
    const qid = typeof p.questionId === 'number' && Number.isSafeInteger(p.questionId) && p.questionId > 0 ? p.questionId : null;
    if (qid === null) throw intelGone('question', { organizationId });
    const { data, error } = await supabase.from('intel_report_questions')
        .select('id, asked_by, report_id, answered_at, report:intel_reports!intel_report_questions_report_id_fkey(created_by_id, subject_id)')
        .eq('id', qid).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as unknown as { id: number; asked_by: number | null; report_id: string; answered_at: string | null; report: { created_by_id: number | null; subject_id: string | null } | null } | null;
    // Only the filer answers; to anyone else the question does not exist.
    if (!row || row.report?.created_by_id !== actor.id) throw intelGone('question', { organizationId });
    const answer = textOf(p.answer, INTEL_ANSWER_MAX, { missing: 'Write your answer.', tooLong: `An answer is ${INTEL_ANSWER_MAX} characters at most.`, code: 'BAD_ANSWER' }) as string;
    const { data: done, error: upd } = await supabase.from('intel_report_questions')
        .update({ answer, answered_by: actor.id, answered_at: new Date().toISOString() })
        .eq('id', qid).eq('organization_id', organizationId).is('answered_at', null).select('id');
    if (upd) throw upd;
    if ((done ?? []).length === 0) throw intelRefusal('This question was already answered.', 'QUESTION_ANSWERED', 409);
    await resolveQuestion(organizationId, qid, actor.id);
    await noticeQuestionAnswered(organizationId, { askerId: row.asked_by, reportId: row.report_id, actorId: actor.id });
    // The officer reviewing it reads the answer in the queue.
    broadcastSubject(organizationId, row.report.subject_id);
    return { id: qid };
}

// ── The override: a word with a reason, at a level, until an officer clears it ─────────

/** An override this officer clears by their own clearance (its level), or intel:manage; never because they set it (no owner). */
const clearsOverride = (actor: IntelActor, level: number | null): boolean => readerClears(actor, { level: level ?? 0, markers: [] });

/**
 * Write the override (or its clearing) only while the override this officer judged still stands: the same word, stamp and
 * level, or none (a compare-and-set). Answers whether it wrote.
 */
async function writeOverIfUnmoved(organizationId: string, s: { id: string; overrideWord: string | null; overrideAt: string | null; overrideLevel: number | null }, patch: Record<string, unknown>): Promise<boolean> {
    let q = supabase.from('intel_subjects').update(patch).eq('id', s.id).eq('organization_id', organizationId);
    if (s.overrideWord === null) {
        q = q.is('override_word', null);
    } else {
        q = q.eq('override_word', s.overrideWord);
        q = s.overrideAt === null ? q.is('override_at', null) : q.eq('override_at', s.overrideAt);
        q = s.overrideLevel === null ? q.is('override_level', null) : q.eq('override_level', s.overrideLevel);
    }
    const { data, error } = await q.select('id');
    if (error) throw error;
    return (data ?? []).length > 0;
}

/**
 * Override a subject's word (intel:verify): a word, a reason every reader at or above the override's level sees
 * (attributed), and that level, never above the officer's own clearance (intel:manage bypasses). The score keeps running
 * underneath. An override standing above this officer's clearance is NOT replaced (only one who clears it, or
 * intel:manage, may): the word is already every reader's, its reason and level are not. The write is a compare-and-set on
 * the override this officer judged, so one that lands in between is never replaced unseen.
 */
export async function overrideStanding(organizationId: string, actor: IntelActor, p: { subjectId?: unknown; word?: unknown; reason?: unknown; level?: unknown }): Promise<{ subjectId: string }> {
    const subject = await readableSubject(organizationId, p.subjectId, actor);
    if (typeof p.word !== 'string' || !(INTEL_WORDS as readonly string[]).includes(p.word)) {
        throw intelRefusal('Choose the word: Hostile, Caution, Watch, Unknown, Clear or Trusted.', 'BAD_WORD', 400);
    }
    const word = p.word as IntelWord;
    const reason = lineOf(p.reason, INTEL_REASON_MAX, { missing: 'Say why: every reader at this level sees it.', tooLong: `A reason is ${INTEL_REASON_MAX} characters at most.`, code: 'BAD_REASON' }) as string;
    const level = normalizeClassificationLevel(p.level);
    if (subject.overrideWord !== null && !clearsOverride(actor, subject.overrideLevel)) {
        throw intelRefusal('An officer with higher clearance set this word. Only they or an intelligence lead can change it.', 'OVERRIDE_ABOVE_YOU', 403);
    }
    await assertCanClassify(actor.id, organizationId, { level, markerIds: [] }, { bypass: bypasses(actor), fnName: 'overrideStanding' });
    const wrote = await writeOverIfUnmoved(organizationId, subject, {
        override_word: word, override_reason: reason, override_level: level, override_by: actor.id, override_at: new Date().toISOString(),
    });
    if (!wrote) throw intelRefusal("This file's word changed while you were setting it. Look again.", 'OVERRIDE_MOVED', 409);
    await recomputeSubject(organizationId, subject.id, { cause: 'override', by: actor.id, draws: { maxLevel: level, markers: [] } });
    return { subjectId: subject.id };
}

/**
 * Clear an override (intel:verify) this officer clears. One they cannot see reads as none (the same words: no oracle). A
 * compare-and-set on the override they judged: one set in between (perhaps above them) is never cleared unseen.
 */
export async function clearOverride(organizationId: string, actor: IntelActor, p: { subjectId?: unknown }): Promise<{ subjectId: string }> {
    const subject = await readableSubject(organizationId, p.subjectId, actor);
    const visible = subject.overrideWord !== null && clearsOverride(actor, subject.overrideLevel);
    if (!visible) throw intelRefusal('This file has no override to clear.', 'NO_OVERRIDE', 409);
    const wrote = await writeOverIfUnmoved(organizationId, subject, {
        override_word: null, override_reason: null, override_level: null, override_by: null, override_at: null,
    });
    if (!wrote) throw intelRefusal("This file's word changed while you were clearing it. Look again.", 'OVERRIDE_MOVED', 409);
    await recomputeSubject(organizationId, subject.id, { cause: 'clear', by: actor.id, draws: { maxLevel: subject.overrideLevel ?? 0, markers: [] } });
    return { subjectId: subject.id };
}

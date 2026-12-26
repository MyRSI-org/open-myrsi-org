/**
 * Intelligence: advisories, the caution note's v16 form, kept in place on `warrants` (same uuid).
 *
 * Who: issuing needs `warrant:create` ("Issue advisories") and amending, rescinding, keeping, deleting and a field note
 * need `warrant:manage` ("Amend and rescind advisories") (the dispatcher's map), and EVERY advisory act also needs
 * `intel:view` (the 09-19 annex; checked here) and, for an existing advisory, that the actor reads it by level and
 * caveats (or issued it, or holds intel:manage); anything else is the advisory's ONE 404.
 *
 * Classification: an advisory carries a level and caveats, never above the issuer's own (assertCanClassify, which also
 * gates warrant_limiting_markers), and an amend that changes them needs the actor to clear what it is NOW by their own
 * clearance (assertCanReclassify: an issuer who reads it by authorship never declassifies it). Caveats go on before the row
 * is readable more widely (a sealed insert; an amend's change is one database call, 026 intel_advisory_reclassify). Every
 * reader of `warrants` judges both (the hold that kept advisories unclassified until the last of them did is lifted).
 *
 * Two v15-era columns are still v16's own: `status` is half of lib/intelVocab.ts isAdvisoryOpen (and intel_index_page's
 * is_open), so an open advisory is written `Active` and a closed one `Cancelled`, which keeps that rule true whatever the
 * severity, level or caveats; `action`, `reason`, `issued_by`, `target_rsi_handle` and `uec_reward` are NOT NULL, so they
 * carry the severity's nearest action, the reason, the issuer, the subject's handle and 0. The reward is never read again.
 *
 * Every write that can move the word recomputes the subject (the store, CAS).
 */

import { supabase } from './common.js';
import { assertCanClassify, assertCanReclassify, normalizeClassificationLevel } from './actorClearance.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { SecurityDenial } from '../errors.js';
import {
    intelRefusal, intelGone, lineOf, textOf, uuidOf, instantOf, markersInOrg, readSourceTiers, sourceOf, broadcastSubject,
} from './intelCommon.js';
import { findOrCreateSubject, readableSubject, subjectKindOf, type IntelSubjectRef } from './intelSubjects.js';
import { recomputeSubject } from './intelStandingStore.js';
import { resolveAdvisoryReview } from './intelNotices.js';
import {
    INTEL_ADVISORY_SEVERITIES, INTEL_INSTRUCTION_MAX, INTEL_REASON_MAX, INTEL_ADVISORY_REASON_MAX, INTEL_ADVISORY_NOTE_MAX,
    ADVISORY_REVIEW_MAX_DAYS, ADVISORY_REVIEW_DEFAULT_DAYS, isAdvisoryOpen, type IntelAdvisorySeverity,
} from '../intelVocab.js';
import { bypassesIntelClearance, readerClears } from '../intelAccess.js';
import { handleKeyOf, mayActOnOwnRecord, OWN_RECORD_WORDS } from '../ownRecord.js';
import type { IntelActor } from './intelRecords.js';

const DAY_MS = 86_400_000;
const SEALED_LEVEL = 2147483647;

/** warrants.action is NOT NULL (v15's enum): the nearest word to each severity. */
const ACTION_OF: Readonly<Record<IntelAdvisorySeverity, 'Extreme Caution' | 'High Caution' | 'Caution'>> = {
    extreme: 'Extreme Caution', high: 'High Caution', caution: 'Caution', notice: 'Caution',
};

/** isAdvisoryOpen's other half: an open advisory is Active, a closed one Cancelled (v16's own open rule; see header). */
const statusOf = (open: boolean): 'Active' | 'Cancelled' => (open ? 'Active' : 'Cancelled');

type MarkerEmbed = { marker_id: number }[] | null;
interface AdvisoryRow {
    id: string;
    subject_id: string | null;
    severity: IntelAdvisorySeverity | null;
    status: string;
    closed_at: string | null;
    classification_level: number;
    issued_by: number | null;
    source_feed_id: string | null;
    review_due_at: string | null;
    review_flagged_at: string | null;
    target_rsi_handle: string | null;
    warrant_limiting_markers: MarkerEmbed;
}
const ADVISORY_COLS = 'id, subject_id, severity, status, closed_at, classification_level, issued_by, source_feed_id, review_due_at, review_flagged_at, target_rsi_handle, warrant_limiting_markers(marker_id)';
const markersOf = (m: MarkerEmbed): number[] => [...new Set((m ?? []).map((x) => x.marker_id))].sort((a, b) => a - b);

/** An advisory this actor reads, by id (the ToS report on a caution); else its ONE 404. Returns the advisory's id. */
export async function advisoryReadableBy(organizationId: string, rawId: unknown, actor: IntelActor): Promise<string> {
    return (await readableAdvisory(organizationId, rawId, actor)).id;
}

/** Every advisory act needs intel:view too (advisories are read in Intelligence, the 09-19 annex). */
function assertReadsIntelligence(actor: IntelActor): void {
    if (!permissionSatisfied(actor.permissions as string[] | null | undefined, 'intel:view')) {
        throw intelRefusal('Advisories are in Intelligence: you need to be able to read Intelligence to act on one.', 'INTEL_VIEW_REQUIRED', 403);
    }
}

function severityOf(raw: unknown): IntelAdvisorySeverity {
    if (typeof raw === 'string' && (INTEL_ADVISORY_SEVERITIES as readonly string[]).includes(raw)) return raw as IntelAdvisorySeverity;
    throw intelRefusal('Choose the severity: Extreme, High, Caution or Notice.', 'BAD_SEVERITY', 400);
}

/** A review date: in the future, at most ADVISORY_REVIEW_MAX_DAYS ahead; absent is the default 30 days. */
function reviewDueOf(raw: unknown, now: number): string {
    const t = instantOf(raw, 'That review date is not a date.', 'BAD_REVIEW_DATE');
    if (t === null) return new Date(now + ADVISORY_REVIEW_DEFAULT_DAYS * DAY_MS).toISOString();
    const ms = Date.parse(t);
    if (ms <= now) throw intelRefusal('A review date is in the future.', 'BAD_REVIEW_DATE', 400);
    if (ms > now + ADVISORY_REVIEW_MAX_DAYS * DAY_MS) throw intelRefusal(`A review date is at most ${ADVISORY_REVIEW_MAX_DAYS} days ahead.`, 'BAD_REVIEW_DATE', 400);
    return t;
}

const REASON_WORDS = { missing: 'Say why.', tooLong: `A reason is ${INTEL_ADVISORY_REASON_MAX} characters at most.`, code: 'BAD_REASON' };
const INSTRUCTION_WORDS = { missing: '', tooLong: `An instruction is ${INTEL_INSTRUCTION_MAX} characters at most.`, code: 'BAD_INSTRUCTION' };

export type ReadableAdvisory = AdvisoryRow & { markers: number[]; open: boolean };

/** At most this many advisories in one read (the bulk tools' cap). */
const ADVISORY_READ_MAX = 200;

/**
 * Several advisories, each one this actor reads (level and caveats, or issued it, or intel:manage; never a blocked
 * source's; intel:view first), or nothing: any one that is missing, another org's or unreadable refuses the WHOLE read,
 * as its ONE 404 (gone 'one') or, for a bulk tool, a 409 in words that names nothing (gone 'bulk').
 */
export async function readableAdvisories(organizationId: string, rawIds: readonly unknown[], actor: IntelActor, opts: { gone: 'one' | 'bulk' } = { gone: 'one' }): Promise<ReadableAdvisory[]> {
    if (!organizationId) throw new Error('readableAdvisories: organizationId is required');
    assertReadsIntelligence(actor);
    const ids = [...new Set(rawIds.map((x) => uuidOf(x, 'That advisory is no longer available.', 'ADVISORY_GONE')))];
    if (ids.length === 0) return [];
    if (ids.length > ADVISORY_READ_MAX) throw intelRefusal(`Choose ${ADVISORY_READ_MAX} at most at a time.`, 'TOO_MANY', 400);
    const gone = (): Error => (opts.gone === 'bulk'
        ? intelRefusal('One of those advisories is no longer available. Nothing was deleted.', 'ADVISORY_GONE', 409)
        : intelGone('advisory', { organizationId }));
    const { data, error } = await supabase.from('warrants').select(ADVISORY_COLS).eq('organization_id', organizationId).in('id', ids)
        .order('id', { ascending: true }).limit(ADVISORY_READ_MAX);
    if (error) throw error;
    const rows = (data ?? []) as unknown as AdvisoryRow[];
    if (rows.length !== ids.length) throw gone();
    const tiers = rows.some((r) => r.source_feed_id) ? await readSourceTiers(organizationId) : null;
    return rows.map((row) => {
        const markers = markersOf(row.warrant_limiting_markers);
        if (row.source_feed_id && tiers && sourceOf(tiers, { sourceOrganizationId: null, sourceFeedId: row.source_feed_id }).tier === 'blocked') throw gone();
        // An imported advisory is nobody's own (026's own leg): issued_by there is whoever synced the feed.
        if (!readerClears(actor, { level: row.classification_level, markers, ownerId: row.source_feed_id ? null : row.issued_by })) throw gone();
        const open = isAdvisoryOpen({ closedAt: row.closed_at, severity: row.severity, status: row.status, level: row.classification_level, caveated: markers.length > 0 });
        return { ...row, markers, open };
    });
}

/**
 * lib/ownRecord.ts: an advisory about the actor is someone else's to amend, rescind or delete (an admin's excepted). About them:
 * it names their own stored RSI handle, and its subject is a person (an org may carry the same letters). Asked after the read
 * rule, so it says nothing about an advisory the actor cannot read. A failed read throws.
 */
export async function assertNoAdvisoryAboutActor(organizationId: string, actor: IntelActor, advisories: readonly ReadableAdvisory[]): Promise<void> {
    if (advisories.length === 0 || mayActOnOwnRecord(actor.permissions as string[] | null | undefined)) return;
    const { data: me, error } = await supabase.from('users').select('rsi_handle').eq('id', actor.id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const own = handleKeyOf((me as { rsi_handle: string | null } | null)?.rsi_handle);
    if (own === null) return;
    const naming = advisories.filter((a) => handleKeyOf(a.target_rsi_handle) === own);
    if (naming.length === 0) return;
    const subjectIds = [...new Set(naming.map((a) => a.subject_id).filter((id): id is string => id !== null))];
    const orgs = new Set<string>();
    if (subjectIds.length > 0) {
        const { data: subjects, error: subjectError } = await supabase.from('intel_subjects').select('id, kind')
            .eq('organization_id', organizationId).in('id', subjectIds).limit(ADVISORY_READ_MAX);
        if (subjectError) throw subjectError;
        for (const s of (subjects ?? []) as Array<{ id: string; kind: string }>) if (s.kind === 'org') orgs.add(s.id);
    }
    if (naming.some((a) => a.subject_id === null || !orgs.has(a.subject_id))) throw intelRefusal(OWN_RECORD_WORDS.advisory, 'ADVISORY_OWN', 403);
}

/** The advisory, when this actor reads it (readableAdvisories' rule); else its ONE 404. */
async function readableAdvisory(organizationId: string, rawId: unknown, actor: IntelActor): Promise<ReadableAdvisory> {
    const [one] = await readableAdvisories(organizationId, [rawId], actor);
    return one;
}

async function addMarkers(organizationId: string, advisoryId: string, add: readonly number[]): Promise<void> {
    if (add.length === 0) return;
    const { error } = await supabase.from('warrant_limiting_markers')
        .upsert(add.map((marker_id) => ({ warrant_id: advisoryId, marker_id, organization_id: organizationId })), { onConflict: 'warrant_id,marker_id', ignoreDuplicates: true });
    if (error) throw error;
}

// A change of an advisory's classification is ONE database call (026 intel_advisory_reclassify), as a record's is
// (lib/db/intelRecords.ts): the row locked, a compare-and-set on the level and caveats this amend judged, the caveats and
// the row written together, so a crossing write lands wholly before it (a 409 in words, nothing written) or after it.

const ADVISORY_MOVED_WORDS = 'This advisory changed while you were saving it. Look again.';
const ADVISORY_CLOSED_WORDS = 'This advisory was rescinded: it can no longer be amended.';

/** The columns an amend may write beside the level and the caveats (the function's allowlist). */
type AdvisoryFields = Partial<Record<'severity' | 'action' | 'reason' | 'instruction' | 'review_due_at' | 'review_flagged_at', unknown>>;

/** Change an open advisory's classification as judged from `adv`, in one transaction; each refusal answered in words. */
async function reclassifyAdvisory(organizationId: string, adv: ReadableAdvisory, c: { level: number; markers: readonly number[]; fields: AdvisoryFields }): Promise<void> {
    const { error } = await supabase.rpc('intel_advisory_reclassify', {
        p_org: organizationId,
        p_advisory: adv.id,
        p_seen_level: adv.classification_level,
        p_seen_markers: [...adv.markers],
        p_level: c.level,
        p_markers: [...new Set(c.markers)],
        p_fields: c.fields as never,
    });
    if (!error) return;
    const word = (error as { code?: string }).code === 'P0001' ? (error as { message?: string }).message : null;
    if (word === 'advisory_moved') throw intelRefusal(ADVISORY_MOVED_WORDS, 'ADVISORY_MOVED', 409);
    if (word === 'advisory_closed') throw intelRefusal(ADVISORY_CLOSED_WORDS, 'ADVISORY_CLOSED', 409);
    if (word === 'advisory_foreign') throw intelRefusal("A partner's advisory changes at its source.", 'ADVISORY_FOREIGN', 409);
    if (word === 'advisory_gone') throw intelGone('advisory', { organizationId });
    if (word === 'marker_not_in_org') {
        throw new SecurityDenial('One or more caveats are not valid for this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, field: 'markerId' } });
    }
    throw error;
}

export interface IssuePayload {
    subjectId?: unknown;
    handle?: unknown;
    subjectKind?: unknown;
    severity?: unknown;
    instruction?: unknown;
    reason?: unknown;
    reviewDueAt?: unknown;
    level?: unknown;
    markerIds?: unknown;
}

/** Issue an advisory (warrant:create + intel:view). Opens it on the subject's dossier and recomputes the word. */
export async function issueAdvisory(organizationId: string, actor: IntelActor, p: IssuePayload): Promise<{ id: string; subjectId: string }> {
    if (!organizationId) throw new Error('issueAdvisory: organizationId is required');
    assertReadsIntelligence(actor);
    const severity = severityOf(p.severity);
    const reason = textOf(p.reason, INTEL_ADVISORY_REASON_MAX, REASON_WORDS) as string;
    const instruction = lineOf(p.instruction, INTEL_INSTRUCTION_MAX, INSTRUCTION_WORDS, false);
    const now = Date.now();
    const reviewDueAt = reviewDueOf(p.reviewDueAt, now);
    const level = normalizeClassificationLevel(p.level);
    const markerIds = await markersInOrg(organizationId, p.markerIds, 'issueAdvisory');
    await assertCanClassify(actor.id, organizationId, { level, markerIds }, { bypass: bypassesIntelClearance(actor.permissions), fnName: 'issueAdvisory' });
    const subject: IntelSubjectRef = p.subjectId !== undefined && p.subjectId !== null && p.subjectId !== ''
        ? await readableSubject(organizationId, p.subjectId, actor)
        : await findOrCreateSubject(organizationId, subjectKindOf(p.subjectKind), p.handle);
    const sealed = markerIds.length > 0;
    const { data, error } = await supabase.from('warrants').insert({
        organization_id: organizationId,
        subject_id: subject.id,
        target_rsi_handle: subject.handle,
        reason,
        severity,
        instruction,
        action: ACTION_OF[severity],
        status: statusOf(true),
        uec_reward: 0,
        issued_by: actor.id,
        review_due_at: reviewDueAt,
        classification_level: sealed ? SEALED_LEVEL : level,
    }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    if (sealed) {
        try {
            await addMarkers(organizationId, id, markerIds);
            const { error: unseal } = await supabase.from('warrants').update({ classification_level: level }).eq('id', id).eq('organization_id', organizationId);
            if (unseal) throw unseal;
        } catch (err) {
            await supabase.from('warrants').delete().eq('id', id).eq('organization_id', organizationId);
            throw err;
        }
    }
    await recomputeSubject(organizationId, subject.id, { cause: 'advisory', by: actor.id, draws: { maxLevel: level, markers: markerIds } });
    return { id, subjectId: subject.id };
}

export interface AmendPayload {
    advisoryId?: unknown;
    severity?: unknown;
    instruction?: unknown;
    reason?: unknown;
    reviewDueAt?: unknown;
    level?: unknown;
    markerIds?: unknown;
}

/** Amend an open advisory of ours (warrant:manage + intel:view): only the fields sent; a level within the actor's ceiling. */
export async function amendAdvisory(organizationId: string, actor: IntelActor, p: AmendPayload): Promise<{ id: string }> {
    const adv = await readableAdvisory(organizationId, p.advisoryId, actor);
    await assertNoAdvisoryAboutActor(organizationId, actor, [adv]);
    if (adv.source_feed_id) throw intelRefusal("A partner's advisory changes at its source.", 'ADVISORY_FOREIGN', 409);
    if (!adv.open) throw intelRefusal('This advisory was rescinded: it can no longer be amended.', 'ADVISORY_CLOSED', 409);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (p.severity !== undefined) {
        patch.severity = severityOf(p.severity);
        patch.action = ACTION_OF[patch.severity as IntelAdvisorySeverity];
    }
    if (p.reason !== undefined) patch.reason = textOf(p.reason, INTEL_ADVISORY_REASON_MAX, REASON_WORDS);
    if (p.instruction !== undefined) patch.instruction = lineOf(p.instruction, INTEL_INSTRUCTION_MAX, INSTRUCTION_WORDS, false);
    // An amend made while the review is due (flagged by the nightly, or its date passed) IS that review, as Keep is: it sets
    // the next date (the one sent, else the default) and clears the flag, so the nightly can raise it again then. An amend
    // made while none is due leaves the date alone and closes nothing (closing rows the nightly had just written would
    // leave the flag set and the date past, and the advisory would never come up again).
    const reviewDue = adv.review_flagged_at !== null || (adv.review_due_at !== null && Date.parse(adv.review_due_at) <= Date.now());
    const reviews = p.reviewDueAt !== undefined || reviewDue;
    const review = reviews ? { review_due_at: reviewDueOf(p.reviewDueAt, Date.now()), review_flagged_at: null } : null;
    // A date the writer sent is theirs to set; the default is written only while the review is still the one read here, so
    // a Keep that crossed this amend keeps the date it chose.
    const reviewIfStillDue = review !== null && p.reviewDueAt === undefined;
    if (review && !reviewIfStillDue) Object.assign(patch, review);
    const level = p.level === undefined ? null : normalizeClassificationLevel(p.level);
    const markers = p.markerIds === undefined ? null : await markersInOrg(organizationId, p.markerIds, 'amendAdvisory');
    if (level !== null || markers !== null) {
        const next = { level: level ?? adv.classification_level, markerIds: markers ?? adv.markers };
        const bypass = bypassesIntelClearance(actor.permissions);
        // Changing it needs the actor to clear what it is NOW (an issuer reading it by authorship never declassifies it).
        await assertCanReclassify(actor.id, organizationId, { level: adv.classification_level, markerIds: adv.markers }, next, { bypass, fnName: 'amendAdvisory' });
        await assertCanClassify(actor.id, organizationId, next, { bypass, fnName: 'amendAdvisory' });
        // The classification was judged: ONE call writes it, the caveats and the other fields, only while it stands.
        const fields = Object.fromEntries(Object.entries(patch).filter(([k]) => k !== 'updated_at'));
        await reclassifyAdvisory(organizationId, adv, { level: next.level, markers: next.markerIds, fields });
    } else {
        const { data, error } = await supabase.from('warrants').update(patch).eq('id', adv.id).eq('organization_id', organizationId).is('closed_at', null).select('id');
        if (error) throw error;
        if ((data ?? []).length === 0) throw intelRefusal(ADVISORY_CLOSED_WORDS, 'ADVISORY_CLOSED', 409);
    }
    // The review's owed rows are resolved only when this amend moved the review on, or they were already owed when it was
    // read: a conditional write that missed because the nightly flagged it in between leaves the nightly's rows owed.
    let reviewMoved = review !== null && !reviewIfStillDue;
    if (review && reviewIfStillDue) {
        let q = supabase.from('warrants').update(review).eq('id', adv.id).eq('organization_id', organizationId).is('closed_at', null);
        q = adv.review_due_at === null ? q.is('review_due_at', null) : q.eq('review_due_at', adv.review_due_at);
        q = adv.review_flagged_at === null ? q.is('review_flagged_at', null) : q.eq('review_flagged_at', adv.review_flagged_at);
        const { data, error } = await q.select('id');
        if (error) throw error;
        reviewMoved = (data ?? []).length > 0;
    }
    if (reviews && (reviewMoved || adv.review_flagged_at !== null)) await resolveAdvisoryReview(organizationId, adv.id, actor.id);
    if (adv.subject_id) {
        await recomputeSubject(organizationId, adv.subject_id, { cause: 'advisory', by: actor.id, draws: { maxLevel: level ?? adv.classification_level, markers: markers ?? adv.markers } });
    }
    return { id: adv.id };
}

/** Rescind (warrant:manage + intel:view): closed with a reason, kept as history on the dossier. */
export async function rescindAdvisory(organizationId: string, actor: IntelActor, p: { advisoryId?: unknown; reason?: unknown }): Promise<{ id: string }> {
    const adv = await readableAdvisory(organizationId, p.advisoryId, actor);
    await assertNoAdvisoryAboutActor(organizationId, actor, [adv]);
    const reason = lineOf(p.reason, INTEL_REASON_MAX, { missing: 'Say why it is rescinded.', tooLong: `A reason is ${INTEL_REASON_MAX} characters at most.`, code: 'BAD_REASON' }) as string;
    if (!adv.open) throw intelRefusal('This advisory was already rescinded.', 'ADVISORY_CLOSED', 409);
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('warrants').update({
        closed_at: now, closed_by: actor.id, closed_reason: reason, status: statusOf(false), updated_at: now,
    }).eq('id', adv.id).eq('organization_id', organizationId).is('closed_at', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('This advisory was already rescinded.', 'ADVISORY_CLOSED', 409);
    await resolveAdvisoryReview(organizationId, adv.id, actor.id);
    if (adv.subject_id) await recomputeSubject(organizationId, adv.subject_id, { cause: 'advisory', by: actor.id, draws: { maxLevel: adv.classification_level, markers: adv.markers } });
    return { id: adv.id };
}

/** Keep (warrant:manage + intel:view): the review is done, the next one set. Moves no word. */
export async function keepAdvisory(organizationId: string, actor: IntelActor, p: { advisoryId?: unknown; reviewDueAt?: unknown }): Promise<{ id: string; reviewDueAt: string }> {
    const adv = await readableAdvisory(organizationId, p.advisoryId, actor);
    // Only our own advisories come up for review; a partner's is managed through its source's tier.
    if (adv.source_feed_id) throw intelRefusal("A partner's advisory is not reviewed here: set its source's tier in Sources.", 'ADVISORY_FOREIGN', 409);
    if (!adv.open) throw intelRefusal('This advisory was rescinded.', 'ADVISORY_CLOSED', 409);
    const reviewDueAt = reviewDueOf(p.reviewDueAt, Date.now());
    const { data, error } = await supabase.from('warrants').update({ review_due_at: reviewDueAt, review_flagged_at: null, updated_at: new Date().toISOString() })
        .eq('id', adv.id).eq('organization_id', organizationId).is('closed_at', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('This advisory was rescinded.', 'ADVISORY_CLOSED', 409);
    await resolveAdvisoryReview(organizationId, adv.id, actor.id);
    broadcastSubject(organizationId, adv.subject_id);
    return { id: adv.id, reviewDueAt };
}

/** Delete (warrant:manage + intel:view): gone with its notes and caveats; the subject recomputes. */
export async function deleteAdvisory(organizationId: string, actor: IntelActor, p: { advisoryId?: unknown }): Promise<{ id: string }> {
    const adv = await readableAdvisory(organizationId, p.advisoryId, actor);
    await assertNoAdvisoryAboutActor(organizationId, actor, [adv]);
    const { data, error } = await supabase.from('warrants').delete().eq('id', adv.id).eq('organization_id', organizationId).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelGone('advisory', { organizationId });
    await resolveAdvisoryReview(organizationId, adv.id, actor.id);
    if (adv.subject_id) await recomputeSubject(organizationId, adv.subject_id, { cause: 'advisory', by: actor.id, draws: { maxLevel: adv.classification_level, markers: adv.markers } });
    return { id: adv.id };
}

/** A field note on an advisory (warrant:manage + intel:view, reading it). warrant_notes has no org: its parent is asserted. */
export async function addAdvisoryNote(organizationId: string, actor: IntelActor, p: { advisoryId?: unknown; content?: unknown }): Promise<{ id: string }> {
    const adv = await readableAdvisory(organizationId, p.advisoryId, actor);
    const content = textOf(p.content, INTEL_ADVISORY_NOTE_MAX, { missing: 'Write the note.', tooLong: `A note is ${INTEL_ADVISORY_NOTE_MAX} characters at most.`, code: 'BAD_NOTE' }) as string;
    const { data, error } = await supabase.from('warrant_notes').insert({ warrant_id: adv.id, author_id: actor.id, content }).select('id').single();
    if (error) throw error;
    broadcastSubject(organizationId, adv.subject_id);
    return { id: (data as { id: string }).id };
}

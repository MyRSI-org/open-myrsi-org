/**
 * Intelligence: what a request's movement writes to Intelligence. Called by the ONE status writer (lib/db/requests.ts
 * updateRequestStatus, so every path that moves a request is covered: accept, admin accept, a dispatch or an added
 * responder that is the acceptance, a join, update_status, refuse) and by the rating.
 *
 *   - THE DECISION RECORD. A move into Accepted or Refused by an actor whose OWN caution check of the client
 *     (lib/db/requestCaution.ts readRiskVerdict: their key row through the board mapping, a subject they may open)
 *     reads WATCH or worse files one weightless `decision` record on the subject: who, when, the word, and the
 *     reason the rail asked for (`riskReason`, trimmed and cut to INTEL_REASON_MAX) or "No reason given", at the
 *     level and caveats of everything the word draws on (the subject's row's union), written sealed when caveated.
 *     It NEVER refuses or alters the move: not for an empty reason, a check that did not run (`not_checked` files
 *     nothing), Intelligence off (nothing), or a record write that fails (logged; the move stands). A decision
 *     record is the request board's alone to read, never the AI read's, never federated (the readers' and the feed's
 *     own rules).
 *   - THE POSITIVE HALF. A request entering a completed close (COMPLETED_STATUSES) or Refused, or rated, recomputes
 *     its client's subject through the store's one entry point, which tells nobody. A completed job makes the client's
 *     subject when there is none.
 * Each is skipped while Intelligence is off.
 */
import { supabase, isModuleOn } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { stripHtml } from '../textSanitize.js';
import { INTEL_HANDLE_MAX, INTEL_REASON_MAX, type IntelWord } from '../intelVocab.js';
import { COMPLETED_STATUSES } from '../requestStates.js';
import { ServiceRequestStatus } from '../../types.js';
import { recomputeSubject } from './intelStandingStore.js';
import { broadcastSubject } from './intelCommon.js';
import { findClientSubjects, readRequestClient, readRiskVerdictDrawn, type CautionViewer, type ClientSubject } from './requestCaution.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.requestIntel' });

/** A record written sealed sits above every level until its caveats are on it (Postgres int4's ceiling). */
const SEALED_LEVEL = 2147483647;

/** What an action hands the status writer: the acting member (the dispatcher's payload.user) and the rail's reason. */
export interface RequestCaution {
    readonly actor?: CautionViewer;
    readonly riskReason?: unknown;
}

export const NO_REASON_GIVEN = 'No reason given';

/** The words a decision is filed at: WATCH or worse. */
const CAUTIONED: ReadonlySet<string> = new Set<IntelWord>(['watch', 'caution', 'hostile']);
const WORD_LABEL: Readonly<Record<string, string>> = { watch: 'Watch', caution: 'Caution', hostile: 'Hostile' };

/** The reason as filed: the rail's words, trimmed and cut (never refused), or "No reason given". */
export function riskReasonOf(raw: unknown): string {
    return stripHtml(raw, INTEL_REASON_MAX).trim() || NO_REASON_GIVEN;
}

/**
 * File the actor's decision on this request's client when their own caution check reads WATCH or worse. Throws on a failed
 * write (the caller logs it and the move stands); returns whether a record was filed.
 */
export async function fileRequestDecision(
    organizationId: string,
    m: { requestId: string; status: ServiceRequestStatus.Accepted | ServiceRequestStatus.Refused; caution?: RequestCaution },
): Promise<boolean> {
    if (!organizationId) throw new Error('fileRequestDecision: organizationId is required');
    const actor = m.caution?.actor;
    if (!actor || typeof actor.id !== 'number') return false;
    // The caution check is an intel:view holder's; nobody else was warned, so nobody else decided against a warning.
    if (!permissionSatisfied(actor.permissions ?? [], 'intel:view')) return false;
    if (!(await isModuleOn(organizationId, 'intel'))) return false;
    const client = await readRequestClient(organizationId, m.requestId);
    if (!client) return false;
    const { verdict, draws } = await readRiskVerdictDrawn(organizationId, client, actor);
    if (!verdict || verdict.state !== 'checked' || !CAUTIONED.has(verdict.word)) return false;

    // The record says the word, so it is classified at everything the word draws on (the row's union), never below it.
    const level = Math.max(0, Math.floor(draws?.level ?? 0));
    const markerIds = [...new Set(draws?.markers ?? [])];
    const sealed = markerIds.length > 0;
    const now = new Date().toISOString();
    const verb = m.status === ServiceRequestStatus.Accepted ? 'Accepted' : 'Refused';
    const record = {
        organization_id: organizationId,
        subject_id: verdict.subject.id,
        target_id: verdict.subject.handle,
        subject_type: verdict.subject.kind === 'org' ? 'Organization' : 'Person',
        threat_level: 'None',
        summary: `${verb} at ${WORD_LABEL[verdict.word]}: ${riskReasonOf(m.caution?.riskReason)}`,
        created_by_id: actor.id,
        classification_level: sealed ? SEALED_LEVEL : level,
        record_kind: 'decision',
        origin: 'local',
        review_state: 'accepted',
        accepted_at: now,
        weightless: true,
        request_id: m.requestId,
        occurred_at: now,
        tags: [],
    };
    if (!sealed) {
        const { error } = await supabase.from('intel_reports').insert(record);
        if (error) throw error;
    } else {
        // Written sealed (above every level) until its caveats are on it, then unsealed to the level; never half-written.
        const { data, error } = await supabase.from('intel_reports').insert(record).select('id').single();
        if (error) throw error;
        const id = (data as { id: string }).id;
        try {
            const { error: linkError } = await supabase.from('intel_report_limiting_markers')
                .upsert(markerIds.map((marker_id) => ({ report_id: id, marker_id })), { onConflict: 'report_id,marker_id', ignoreDuplicates: true });
            if (linkError) throw linkError;
            const { error: unseal } = await supabase.from('intel_reports').update({ classification_level: level }).eq('id', id).eq('organization_id', organizationId);
            if (unseal) throw unseal;
        } catch (err) {
            const { error: gone } = await supabase.from('intel_reports').delete().eq('id', id).eq('organization_id', organizationId);
            if (gone) log.error('a half-written decision record was not removed', { organizationId, err: gone });
            throw err;
        }
    }
    broadcastSubject(organizationId, verdict.subject.id);
    return true;
}

/** Make the client's subject request-only when none exists (insert-or-nothing on the database's key), then find it. */
async function makeRequestOnlySubject(organizationId: string, rawHandle: string): Promise<ClientSubject | null> {
    const handle = rawHandle.trim().slice(0, INTEL_HANDLE_MAX).trim();
    if (!handle) return null;
    const { error } = await supabase.from('intel_subjects').upsert(
        { organization_id: organizationId, kind: 'person', handle, request_only: true },
        { onConflict: 'organization_id,kind,handle_key', ignoreDuplicates: true },
    );
    if (error) throw error;
    const found = (await findClientSubjects(organizationId, [handle])).get(handle);
    return found && found !== 'unknown' ? found : null;
}

/** Recompute this request's client's subject (the positive half), making it on a completed job when there is none. */
export async function recomputeRequestClient(organizationId: string, requestId: string, opts: { create: boolean }): Promise<void> {
    if (!organizationId) throw new Error('recomputeRequestClient: organizationId is required');
    if (!(await isModuleOn(organizationId, 'intel'))) return;
    const client = await readRequestClient(organizationId, requestId);
    if (!client) return;
    let subject = (await findClientSubjects(organizationId, [client.handle])).get(client.handle.trim()) ?? null;
    if (subject === 'unknown') {
        log.warn('request recompute: the client\'s subject could not be placed', { organizationId, requestId });
        return;
    }
    if (!subject && opts.create) subject = await makeRequestOnlySubject(organizationId, client.handle);
    if (!subject) return;
    await recomputeSubject(organizationId, subject.id, { cause: 'commercial' });
}

/**
 * The status writer's after-step. Never throws: the move has happened, and nothing here may undo or fail it.
 */
export async function afterRequestMove(
    organizationId: string,
    m: { requestId: string; next: ServiceRequestStatus; caution?: RequestCaution },
): Promise<void> {
    if (m.next === ServiceRequestStatus.Accepted || m.next === ServiceRequestStatus.Refused) {
        try {
            await fileRequestDecision(organizationId, { requestId: m.requestId, status: m.next, caution: m.caution });
        } catch (err) {
            log.error('the decision record was not filed; the request moved', { organizationId, requestId: m.requestId, err });
        }
    }
    const completed = COMPLETED_STATUSES.includes(m.next);
    if (completed || m.next === ServiceRequestStatus.Refused) {
        try {
            await recomputeRequestClient(organizationId, m.requestId, { create: completed });
        } catch (err) {
            log.warn('the client\'s assessment was not recomputed', { organizationId, requestId: m.requestId, err });
        }
    }
}

/** A rated job recomputes its client (a rating is of a completed job, so the subject is made if it is missing). Never throws. */
export async function afterRequestRated(organizationId: string, requestId: string): Promise<void> {
    try {
        await recomputeRequestClient(organizationId, requestId, { create: true });
    } catch (err) {
        log.warn('the client\'s assessment was not recomputed after a rating', { organizationId, requestId, err });
    }
}

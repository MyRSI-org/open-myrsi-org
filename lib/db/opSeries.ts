/**
 * A series is one row of its own (043's operation_series: the rule, the snapshot, the claim-first clock) plus one real
 * `operations` row per instance, so roster, seats, status and payout stay per op. The rule is lib/opSeries.ts; the fill is
 * lib/db/sweeps/operationSeriesFill.ts. Every entry point here runs behind the one write guard (api/actions/operations.ts
 * `phased`, class `plan`, on an instance), so `hostOrgId` and the operation are the guard's, never a payload's.
 *
 * WHAT FOLLOWS. The brief (SERIES_BRIEF_FIELDS: the order without its times, plus clearance and markers). A series edit writes
 * the series first, from the allowlist, then calls updateOperationDetails once for each instance that is Scheduled, not started,
 * not past and not detached, however many are ahead: never a bare UPDATE, so the unit, location and marker asserts, the text bounds,
 * sanitizeCommsPlan and the link walk run as the writer, for any op. Clearance and markers alone also reach every other instance that
 * still follows and has not started, a draft or a Scheduled one whose date has passed or been cleared, whatever its date: publishing,
 * moving or starting it must not stand below the series. The list is read once, so each write holds its own conditions (the
 * writer's seriesReachAt, the delete's seriesStop): one that moved on since is named, as one that fails is, and the rest stand. Seats
 * and phases do not follow once an instance exists. A hand edit of an instance's brief detaches it; a moved time does not.
 *
 * THE PAYLOAD NEVER LEAVES THE SERVER. It holds stored link tokens and ids; the read is an explicit embed without it (OPS_SELECT_BASE).
 * A token naming a target carries no words (textWithoutTargetWords): the fill walks it as the creator, who may not read what an editor can.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { isOpaqueServerError, RenderableDenial, SecurityDenial } from '../errors.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { securityAudit } from '../audit.js';
import { sanitizeCommsPlan } from '../operation-template-validate.js';
import { log as baseLog } from '../log.js';
import { ADDITIONAL_PLACES_MAX, SERIES_BRIEF_FIELDS } from '../operations/phase.js';
import { isSettablePayoutMode } from '../operations/payoutModes.js';
import {
    SERIES_MAX_OCCURRENCES, SERIES_WORDS, seriesRuleOf, seriesRuleProblem,
    type MakeSeriesAnswer, type SeriesEveryWeeks, type SeriesInstanceFailure, type SeriesRule, type StopSeriesAnswer, type UpdateSeriesAnswer,
} from '../opSeries.js';
import { OperationStatus, OperationType, type CommsPlanEntry, type OperationTemplateElement, type OperationTemplatePhase } from '../../types.js';
import {
    assertMarkersInOrg, assertOpHostRefInOrg, normalizeOpLocationText, normalizeOpLocationTexts, normalizeSituation, notifyOperationPeople,
    OPERATION_UPDATE_WORDS, updateOperationDetails,
} from './ops.js';
import { assertOrderTextBounds, cleanOperationText, isOrderTextBoundRefusal, OP_ORDER_TEXT_FIELDS } from './opTextLinks.js';
import { textWithoutTargetWords } from '../wiki/textTokens.js';
import { extractTemplatePayloadFromOperation } from './operation-templates.js';
import { memberSeesOperation, readOpGuardRow, type OpWriteContext } from './opPhase.js';
import { rosterDropWords } from './opRosterDrop.js';
import { userHoldsPermission } from './permissionHolders.js';
import { THE_ORG_ID } from '../installation.js';
import type { WikiViewerCtx } from './wikiGate.js';

const log = baseLog.child({ module: 'db.opSeries' });

export const SERIES_COLS = 'id, organization_id, every_weeks, weekday, local_time, time_zone, duration_minutes, occurrences, made, payload, rev, next_make_at, stopped_at, created_by';
/** What the snapshot and the detach compare read of an operation. */
const STORED_ORDER_COLS = 'name, type, description, situation, roe, comms_plan, location_text, location_id, unit_id, tracks_uec, additional_location_texts, clearance_level, scheduled_start, scheduled_end, payout_mode, max_participants, is_training';
/** What a series edit or a stop reads of an instance. */
const INSTANCE_COLS = 'id, status, series_seq, scheduled_start, discord_event_id, discord_announcement_channel_id, discord_announcement_message_id';
/** 043's `operation_series_payload_shape`. */
const PAYLOAD_MAX_BYTES = 262_144;
/** The create page's and the order dialog's own bound on a name. */
const SERIES_NAME_MAX = 120;
const MARKERS_MAX = 100;
/** One page of an edit's rosters: PostgREST's ceiling. */
const ROSTER_PAGE = 1000;

export interface SeriesRow {
    id: string;
    organization_id: string;
    every_weeks: number;
    weekday: number;
    local_time: string;
    time_zone: string;
    duration_minutes: number;
    occurrences: number;
    made: number;
    payload: unknown;
    rev: number;
    next_make_at: string | null;
    stopped_at: string | null;
    created_by: number | null;
}

/** The brief as a series keeps it: exactly SERIES_BRIEF_FIELDS. */
export interface SeriesBrief {
    name?: string;
    type?: string;
    description?: string;
    situation?: string | null;
    roe?: string | null;
    commsPlan?: CommsPlanEntry[];
    locationText?: string | null;
    locationId?: number | null;
    unitId?: number | null;
    tracksUec?: boolean;
    additionalLocationTexts?: string[];
    clearanceLevel?: number;
    markerIds?: number[];
}

export interface SeriesPayload {
    phases: OperationTemplatePhase[];
    elements?: OperationTemplateElement[];
    brief: SeriesBrief;
    firstDate: string;
    /** Taken at the start and never followed: not the brief, and an instance without them would pay or fill differently. */
    carried: { payoutMode: string | null; maxParticipants: number | null; isTraining: boolean };
}

export type { SeriesInstanceFailure };

const refuse = (words: string, clientCode: string, fields: Record<string, unknown>, httpStatus = 409): RenderableDenial =>
    new RenderableDenial(words, { auditEvent: 'operations.series.refused', outcome: 'refused', clientCode, httpStatus, fields });

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** A stored payload as the fill and an edit read it, or null when it is not the shape make_series writes. */
export function seriesPayloadOf(raw: unknown): SeriesPayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const p = raw as Partial<SeriesPayload>;
    if (!p.brief || typeof p.brief !== 'object' || typeof p.firstDate !== 'string' || !Array.isArray(p.phases)) return null;
    return p as SeriesPayload;
}

/** The rule of a stored row. */
export function seriesRuleOfRow(row: Pick<SeriesRow, 'every_weeks' | 'weekday' | 'local_time' | 'time_zone' | 'duration_minutes' | 'occurrences'>, payload: Pick<SeriesPayload, 'firstDate'>): SeriesRule {
    return {
        everyWeeks: row.every_weeks as SeriesEveryWeeks,
        weekday: row.weekday,
        localTime: String(row.local_time).slice(0, 5),
        timeZone: row.time_zone,
        durationMinutes: row.duration_minutes,
        occurrences: row.occurrences,
        firstDate: payload.firstDate,
    };
}

type StoredOrder = {
    name: string; type: string; description: string | null; situation: string | null; roe: string | null; comms_plan: unknown;
    location_text: string | null; location_id: number | null; unit_id: number | null; tracks_uec: boolean | null;
    additional_location_texts: string[] | null; clearance_level: number | null; scheduled_start: string | null; scheduled_end: string | null;
    payout_mode: string | null; max_participants: number | null; is_training: boolean | null;
};

async function readStoredOrder(hostOrgId: string, operationId: string): Promise<StoredOrder | null> {
    const { data, error } = await supabase.from('operations')
        .select(STORED_ORDER_COLS)
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: "The operation's order could not be read." });
    return (data as unknown as StoredOrder | null) ?? null;
}

async function readSeriesRow(hostOrgId: string, seriesId: string): Promise<SeriesRow | null> {
    const { data, error } = await supabase.from('operation_series')
        .select(SERIES_COLS)
        .eq('id', seriesId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'The series could not be read.' });
    return (data as unknown as SeriesRow | null) ?? null;
}

/**
 * An edit's brief, from the allowlist alone: only the fields sent, each as its writer stores it, refused in words out of shape
 * (never a client's blob, never a clamp). The ids are asserted by assertSeriesBriefInOrg.
 */
export function cleanSeriesBrief(raw: unknown): SeriesBrief {
    const sent = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const out: SeriesBrief = {};
    const has = (k: string) => sent[k] !== undefined;
    if (has('name')) {
        const name = typeof sent.name === 'string' ? sent.name.trim() : '';
        if (name.length === 0 || name.length > SERIES_NAME_MAX) throw new BadRequest(SERIES_WORDS.field);
        out.name = name;
    }
    if (has('type')) {
        if (!(Object.values(OperationType) as unknown[]).includes(sent.type)) throw new BadRequest(SERIES_WORDS.field);
        out.type = sent.type as string;
    }
    if (has('description')) out.description = cleanOperationText(sent.description);
    if (has('situation')) out.situation = normalizeSituation(sent.situation);
    if (has('roe')) out.roe = typeof sent.roe === 'string' ? (cleanOperationText(sent.roe) || null) : null;
    if (has('commsPlan')) out.commsPlan = sanitizeCommsPlan(sent.commsPlan);
    if (has('locationText')) out.locationText = normalizeOpLocationText(sent.locationText);
    if (has('additionalLocationTexts')) {
        if (!Array.isArray(sent.additionalLocationTexts)) throw new Error(OPERATION_UPDATE_WORDS.places);
        const places = [...new Set(normalizeOpLocationTexts(sent.additionalLocationTexts))];
        if (places.length > ADDITIONAL_PLACES_MAX) throw new Error(OPERATION_UPDATE_WORDS.places);
        out.additionalLocationTexts = places;
    }
    for (const key of ['locationId', 'unitId'] as const) {
        if (!has(key)) continue;
        const v = sent[key];
        if (v === null || v === '' || v === 0) out[key] = null;
        else if (isPositiveInt(v)) out[key] = v;
        else throw new BadRequest(SERIES_WORDS.field);
    }
    if (has('tracksUec')) {
        if (typeof sent.tracksUec !== 'boolean') throw new BadRequest(SERIES_WORDS.field);
        out.tracksUec = sent.tracksUec;
    }
    if (has('clearanceLevel')) {
        const level = sent.clearanceLevel;
        if (typeof level !== 'number' || !Number.isInteger(level) || level < 0) throw new BadRequest(SERIES_WORDS.field);
        out.clearanceLevel = level;
    }
    if (has('markerIds')) {
        const ids = sent.markerIds;
        if (!Array.isArray(ids) || ids.length > MARKERS_MAX || !ids.every(isPositiveInt)) throw new BadRequest(SERIES_WORDS.field);
        out.markerIds = [...new Set(ids as number[])];
    }
    return out;
}

/** Every client-supplied id of a brief, asserted in the host org before it is kept: a foreign one is the writers' own denial. */
export async function assertSeriesBriefInOrg(hostOrgId: string, brief: SeriesBrief): Promise<void> {
    if (brief.unitId !== undefined) await assertOpHostRefInOrg('units', brief.unitId, hostOrgId, 'updateSeries');
    if (brief.locationId !== undefined) await assertOpHostRefInOrg('locations', brief.locationId, hostOrgId, 'updateSeries');
    if (brief.markerIds !== undefined) await assertMarkersInOrg(brief.markerIds, hostOrgId, 'updateSeries');
}

const payloadBytes = (payload: unknown): number => new TextEncoder().encode(JSON.stringify(payload)).length;

/** A nominal text as the writers keep it: '' and null are one thing. */
const sameText = (a: unknown, b: unknown): boolean => (typeof a === 'string' ? a.trim() : '') === (typeof b === 'string' ? b.trim() : '');

/** A text that holds links: a live link's words are the editor's title for its reader, never the order's, so they are no change. */
const sameLinkedText = (a: unknown, b: unknown): boolean =>
    sameText(typeof a === 'string' ? textWithoutTargetWords(a) : a, typeof b === 'string' ? textWithoutTargetWords(b) : b);

/** Does this update change a field of the series' brief, against what is stored? A value that cannot be compared has. */
function orderDiffers(updates: Record<string, unknown>, stored: StoredOrder, markers: ReadonlyArray<{ id: number }>): boolean {
    const sentOne = (k: string) => updates[k] !== undefined;
    if (sentOne('name') && !sameText(updates.name, stored.name)) return true;
    if (sentOne('type') && updates.type !== stored.type) return true;
    if (sentOne('description') && !sameLinkedText(cleanOperationText(updates.description), stored.description)) return true;
    if (sentOne('situation') && !sameLinkedText(normalizeSituation(updates.situation), stored.situation)) return true;
    if (sentOne('roe') && !sameLinkedText(updates.roe, stored.roe)) return true;
    if (sentOne('commsPlan') && JSON.stringify(sanitizeCommsPlan(updates.commsPlan)) !== JSON.stringify(stored.comms_plan ?? [])) return true;
    if (sentOne('locationText') && !sameText(normalizeOpLocationText(updates.locationText), stored.location_text)) return true;
    if (sentOne('locationId') && (updates.locationId || null) !== (stored.location_id ?? null)) return true;
    if (sentOne('unitId') && (updates.unitId || null) !== (stored.unit_id ?? null)) return true;
    if (sentOne('tracksUec') && !!updates.tracksUec !== !!stored.tracks_uec) return true;
    if (sentOne('additionalLocationTexts')) {
        const next = Array.isArray(updates.additionalLocationTexts) ? [...new Set(normalizeOpLocationTexts(updates.additionalLocationTexts))] : null;
        if (JSON.stringify(next) !== JSON.stringify(stored.additional_location_texts ?? [])) return true;
    }
    if (sentOne('clearanceLevel') && (Number(updates.clearanceLevel) || 0) !== (stored.clearance_level ?? 0)) return true;
    if (sentOne('markerIds')) {
        const next = Array.isArray(updates.markerIds) ? [...new Set(updates.markerIds as number[])].sort((a, b) => a - b) : null;
        if (JSON.stringify(next) !== JSON.stringify(markers.map((m) => m.id).sort((a, b) => a - b))) return true;
    }
    return false;
}

/**
 * operation:update on an instance: a brief field that changes detaches it, and a moved time does not. The dialogs send whole
 * forms, so it asks what actually changes; what cannot be compared counts as a change, the safe way: a hand edit is never
 * overwritten by the next series edit. The stamp goes before the write, so a failed stamp writes nothing and an edit never lands
 * unmarked; true when this call stamped it (a refused write takes it back: clearDetachedStamp).
 */
export async function stampDetachedOnOrderEdit(g: Pick<OpWriteContext, 'hostOrgId' | 'operationId' | 'op'>, updates: Record<string, unknown> | null | undefined): Promise<boolean> {
    if (!g.op.seriesId || g.op.seriesDetachedAt || !updates) return false;
    if (!SERIES_BRIEF_FIELDS.some((f) => updates[f] !== undefined)) return false;
    let differs = true;
    try {
        const stored = await readStoredOrder(g.hostOrgId, g.operationId);
        if (stored) differs = orderDiffers(updates, stored, g.op.limitingMarkers);
    } catch (err) {
        log.warn('a series instance could not be compared before an edit; it detaches', { organizationId: g.hostOrgId, operationId: g.operationId, kind: err instanceof Error ? err.name : typeof err });
    }
    if (!differs) return false;
    const { data, error } = await supabase.from('operations')
        .update({ series_detached_at: new Date().toISOString() })
        .eq('id', g.operationId)
        .eq('organization_id', g.hostOrgId)
        .is('series_detached_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update operation' });
    return ((data ?? []) as unknown[]).length > 0;
}

/** The edit that stamped it was refused: nothing changed, so the instance follows the series again. Best-effort, and it stays detached if this fails. */
export async function clearDetachedStamp(g: Pick<OpWriteContext, 'hostOrgId' | 'operationId'>): Promise<void> {
    const { error } = await supabase.from('operations')
        .update({ series_detached_at: null })
        .eq('id', g.operationId)
        .eq('organization_id', g.hostOrgId);
    if (error) log.warn('a refused edit left its series instance detached', { organizationId: g.hostOrgId, operationId: g.operationId, code: error.code });
}

/** Is any org linked to this operation, invited or accepted? `is_joint` is only the create's flag: operation:invite_ally never sets it. */
async function hasAlliedLink(operationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('operation_federated_orgs')
        .select('id')
        .eq('organization_id', THE_ORG_ID)
        .eq('operation_id', operationId)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: "The operation's allies could not be read." });
    return ((data ?? []) as unknown[]).length > 0;
}

export interface MakeSeriesInput {
    everyWeeks?: unknown;
    occurrences?: unknown;
    timeZone?: unknown;
}

/**
 * operation:make_series: the published operation becomes the first instance, and the fill makes the rest. Refused in words on a
 * draft, a joint operation and a PIN operation. The day and the time are the operation's own, read in the series' zone.
 */
export async function makeSeries(
    g: Pick<OpWriteContext, 'hostOrgId' | 'operationId' | 'op' | 'isJoint'>,
    input: MakeSeriesInput,
    actorId: number,
    nowMs: number = Date.now(),
): Promise<MakeSeriesAnswer> {
    const { hostOrgId, operationId, op } = g;
    if (!hostOrgId) throw new Error('makeSeries: hostOrgId is required');
    const fields = { organizationId: hostOrgId, operationId };
    if (op.status !== OperationStatus.Scheduled) throw refuse(SERIES_WORDS.draft, 'SERIES_NEEDS_PUBLISH', fields);
    if (op.isSpecial) throw refuse(SERIES_WORDS.pin, 'SERIES_NOT_PIN', fields);
    if (g.isJoint || await hasAlliedLink(operationId)) throw refuse(SERIES_WORDS.joint, 'SERIES_NOT_JOINT', fields);
    if (op.seriesId) throw refuse(SERIES_WORDS.already, 'SERIES_ALREADY', fields);
    const ruleInput = { startIso: op.scheduledStart, endIso: op.scheduledEnd, timeZone: input.timeZone, everyWeeks: input.everyWeeks, occurrences: input.occurrences };
    const problem = seriesRuleProblem(ruleInput);
    if (problem !== null) throw refuse(problem, 'SERIES_RULE', fields, 400);
    if (Date.parse(op.scheduledStart as string) <= nowMs) throw refuse(SERIES_WORDS.startPassed, 'SERIES_START_PASSED', fields);
    const rule = seriesRuleOf(ruleInput);

    const stored = await readStoredOrder(hostOrgId, operationId);
    if (!stored) throw new Error("The operation's order could not be read.");
    // The comms plan as a template takes it: an older net the create would refuse is left behind, or no instance could ever be made.
    const template = await extractTemplatePayloadFromOperation(hostOrgId, operationId);
    const brief: SeriesBrief = {
        name: stored.name,
        type: stored.type,
        description: stored.description ?? '',
        situation: stored.situation,
        roe: stored.roe,
        commsPlan: template.commsPlan ?? [],
        locationText: stored.location_text,
        locationId: stored.location_id,
        unitId: stored.unit_id,
        tracksUec: !!stored.tracks_uec,
        additionalLocationTexts: stored.additional_location_texts ?? [],
        clearanceLevel: stored.clearance_level ?? 0,
        markerIds: op.limitingMarkers.map((m) => m.id),
    };
    const payload: SeriesPayload = {
        phases: template.phases,
        ...(template.elements ? { elements: template.elements } : {}),
        brief,
        firstDate: rule.firstDate,
        // A split an officer could not pick today (an old row's) would refuse every instance: it starts from the default instead.
        carried: { payoutMode: isSettablePayoutMode(stored.payout_mode) ? stored.payout_mode : null, maxParticipants: stored.max_participants, isTraining: !!stored.is_training },
    };
    if (payloadBytes(payload) > PAYLOAD_MAX_BYTES) throw refuse(SERIES_WORDS.tooBig, 'SERIES_TOO_BIG', fields);

    const nowIso = new Date(nowMs).toISOString();
    const { data, error } = await supabase.from('operation_series').insert({
        organization_id: hostOrgId,
        every_weeks: rule.everyWeeks,
        weekday: rule.weekday,
        local_time: rule.localTime,
        time_zone: rule.timeZone,
        duration_minutes: rule.durationMinutes,
        occurrences: rule.occurrences,
        made: 1,
        payload,
        rev: 1,
        next_make_at: nowIso,
        created_by: actorId,
    }).select('id').single();
    handleSupabaseError({ error, message: 'The series was not made.' });
    const seriesId = String((data as { id: string }).id);

    // A claim on the operation: two presses at once make one series, and the status the guard read still holds.
    const { data: joined, error: joinError } = await supabase.from('operations')
        .update({ series_id: seriesId, series_seq: 1 })
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .is('series_id', null)
        .eq('status', OperationStatus.Scheduled)
        .select('id');
    if (joinError || ((joined ?? []) as unknown[]).length === 0) {
        const { error: backError } = await supabase.from('operation_series').delete().eq('id', seriesId).eq('organization_id', hostOrgId);
        if (backError) log.error('a series nothing joined could not be taken away', { organizationId: hostOrgId, seriesId, code: backError.code });
        handleSupabaseError({ error: joinError, message: 'The series was not made.' });
        throw refuse(SERIES_WORDS.already, 'SERIES_ALREADY', fields);
    }
    broadcastToOrg(hostOrgId, 'operation_update', { operationId });
    return { seriesId, rev: 1, made: 1, occurrences: rule.occurrences };
}

export interface UpdateSeriesInput {
    rev?: unknown;
    updates?: unknown;
}

export type UpdateSeriesResult = UpdateSeriesAnswer;

interface SeriesInstanceRow {
    id: string;
    status: OperationStatus;
    series_seq: number | null;
    scheduled_start: string | null;
    discord_event_id: string | null;
    discord_announcement_channel_id: string | null;
    discord_announcement_message_id: string | null;
}

/** The instances an edit or a stop may touch, soonest first: of these statuses, not started, not past, not detached. Every one ahead: one that slipped and was moved forward makes nine. */
async function futureInstances(hostOrgId: string, seriesId: string, nowIso: string, statuses: readonly OperationStatus[]): Promise<SeriesInstanceRow[]> {
    const { data, error } = await supabase.from('operations')
        .select(INSTANCE_COLS)
        .eq('series_id', seriesId)
        .eq('organization_id', hostOrgId)
        .in('status', [...statuses])
        .is('active_start_time', null)
        .is('series_detached_at', null)
        .gt('scheduled_start', nowIso)
        .order('series_seq', { ascending: true })
        .limit(SERIES_MAX_OCCURRENCES);
    handleSupabaseError({ error, message: "The series' instances could not be read." });
    return (data ?? []) as unknown as SeriesInstanceRow[];
}

/** Every instance that still follows and has not started, whatever its date: nothing stops a hand publish, a move or a go-live of one whose date has passed or been cleared. */
async function followingNotStarted(hostOrgId: string, seriesId: string): Promise<SeriesInstanceRow[]> {
    const { data, error } = await supabase.from('operations')
        .select(INSTANCE_COLS)
        .eq('series_id', seriesId)
        .eq('organization_id', hostOrgId)
        .in('status', [OperationStatus.Planning, OperationStatus.Scheduled])
        .is('active_start_time', null)
        .is('series_detached_at', null)
        .order('series_seq', { ascending: true })
        .limit(SERIES_MAX_OCCURRENCES);
    handleSupabaseError({ error, message: "The series' instances could not be read." });
    return (data ?? []) as unknown as SeriesInstanceRow[];
}

/** An error's words for the staff's list: a denial's or a plain refusal's own, never a Postgres message. One audit record per denial, as the dispatcher writes. */
function failureWords(err: unknown, organizationId: string, operationId: string): string {
    // Read a moment ago from this org's own series, then not found: deleted by hand in between, never a cross-org attempt to audit.
    if (err instanceof SecurityDenial && err.auditEvent === 'authz.cross_org.denied' && err.message === 'Operation not found or access denied.') return SERIES_WORDS.gone;
    if (err instanceof SecurityDenial) {
        securityAudit({ event: err.auditEvent, outcome: err.outcome, organizationId, ...err.auditFields, operationId });
        return err.message;
    }
    if (err instanceof Error && !isOpaqueServerError(err)) return err.message;
    return SERIES_WORDS.instance;
}

/**
 * Will the create refuse this payload on every tick, until someone edits it? Asked of its own rules that read nothing, once it has
 * thrown: its words cannot say, because handleSupabaseError's rethrow of a failed query is a plain Error in words too, and that is a
 * hiccup the next tick makes.
 */
export function seriesPayloadRefused(payload: SeriesPayload, err: unknown): boolean {
    if (isOrderTextBoundRefusal(err)) return true;
    const { brief, carried } = payload;
    try {
        sanitizeCommsPlan(brief.commsPlan);
        normalizeSituation(brief.situation);
        normalizeOpLocationText(brief.locationText);
        normalizeOpLocationTexts(brief.additionalLocationTexts);
    } catch {
        return true;
    }
    return carried?.payoutMode != null && !isSettablePayoutMode(carried.payoutMode);
}

/** The creator can still own what the fill makes? `null` when it could not be told (the fill waits, never stops on a failed read). */
export async function creatorHolds(organizationId: string, createdBy: number | null): Promise<boolean | null> {
    if (createdBy === null) return false;
    try {
        return await userHoldsPermission(organizationId, createdBy, 'operations:manage', { excludeBanned: true });
    } catch (err) {
        log.warn('a series creator could not be judged', { organizationId, kind: err instanceof Error ? err.name : typeof err });
        return null;
    }
}

/**
 * operation:update_series. The rev is compared on the write itself (409). The brief is asserted and cleaned, the series written,
 * then each future unbroken instance goes through the op's own writer: its signal is the one below, and only a joint instance
 * sends its own to its allies. One fyi to the union of their rosters, generic with a deep link.
 */
export async function updateSeries(
    g: Pick<OpWriteContext, 'hostOrgId' | 'operationId' | 'op'>,
    input: UpdateSeriesInput,
    actorId: number,
    writer: (WikiViewerCtx & { organizationId?: string | null }) | null,
    mirror: (operationId: string, updates: Record<string, unknown>) => Promise<void> = async () => undefined,
    nowMs: number = Date.now(),
): Promise<UpdateSeriesResult> {
    const { hostOrgId, operationId, op } = g;
    if (!hostOrgId) throw new Error('updateSeries: hostOrgId is required');
    const fields = { organizationId: hostOrgId, operationId };
    if (!op.seriesId) throw refuse(SERIES_WORDS.none, 'SERIES_NONE', fields);
    const seriesId = op.seriesId;
    const rev = input.rev;
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) throw refuse(SERIES_WORDS.changed, 'SERIES_CHANGED', fields);
    const sent = input.updates && typeof input.updates === 'object' ? input.updates as Record<string, unknown> : {};
    const allowed: Record<string, unknown> = {};
    for (const f of SERIES_BRIEF_FIELDS) if (sent[f] !== undefined) allowed[f] = sent[f];
    if (Object.keys(allowed).length === 0) throw refuse(SERIES_WORDS.nothing, 'SERIES_NOTHING', fields, 400);

    const row = await readSeriesRow(hostOrgId, seriesId);
    const payload = row ? seriesPayloadOf(row.payload) : null;
    if (!row || !payload) throw new Error('The series could not be read.');
    if (row.stopped_at) throw refuse(SERIES_WORDS.stopped, 'SERIES_STOPPED', fields);

    const brief = cleanSeriesBrief(allowed);
    // Each instance's writer walks the text as this editor; the fill walks what is kept as the creator, so what is kept names targets without words.
    const kept: SeriesBrief = { ...brief };
    for (const f of OP_ORDER_TEXT_FIELDS) {
        const text = kept[f];
        if (typeof text === 'string') kept[f] = textWithoutTargetWords(text);
    }
    // Bounded on what is kept, a link or no: a reader's editor carries each live link's title, which nothing stores, and one past it would refuse every instance.
    assertOrderTextBounds({ ...kept });
    await assertSeriesBriefInOrg(hostOrgId, brief);
    const nextPayload: SeriesPayload = { ...payload, brief: { ...payload.brief, ...kept } };
    if (payloadBytes(nextPayload) > PAYLOAD_MAX_BYTES) throw refuse(SERIES_WORDS.tooBig, 'SERIES_TOO_BIG', fields);

    // Whoever may edit may take it over from a creator who has left or lost the permission; unread is no take-over. An edit starts a
    // stopped fill again, whoever owns it now (a creator who got the permission back keeps their series).
    const nowIso = new Date(nowMs).toISOString();
    const holds = await creatorHolds(hostOrgId, row.created_by);
    const takenOver = holds === false;
    const fillResumes = (takenOver || (holds === true && !row.next_make_at)) && row.made < row.occurrences;
    const { data: written, error } = await supabase.from('operation_series')
        .update({
            payload: nextPayload,
            rev: rev + 1,
            updated_at: nowIso,
            ...(takenOver ? { created_by: actorId } : {}),
            ...(fillResumes ? { next_make_at: nowIso } : {}),
        })
        .eq('id', seriesId)
        .eq('organization_id', hostOrgId)
        .eq('rev', rev)
        .is('stopped_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'The series was not saved.' });
    if (((written ?? []) as unknown[]).length === 0) throw refuse(SERIES_WORDS.changed, 'SERIES_CHANGED', { ...fields, seriesId });

    const updates = brief as Record<string, unknown>;
    // What keeps members out reaches every other instance that still follows and has not started, a draft or one whose date has passed
    // or been cleared, or publishing, moving or starting it would stand below the series. Nothing else does: the rest of a held draft
    // is fixed by hand. None of them is one of the instances the edit reached, and each is named if it cannot take it.
    const access: Record<string, unknown> = {
        ...(brief.clearanceLevel !== undefined ? { clearanceLevel: brief.clearanceLevel } : {}),
        ...(brief.markerIds !== undefined ? { markerIds: brief.markerIds } : {}),
    };
    const future = await futureInstances(hostOrgId, seriesId, nowIso, [OperationStatus.Scheduled]);
    const futureIds = new Set(future.map((i) => i.id));
    const behind = Object.keys(access).length > 0 ? (await followingNotStarted(hostOrgId, seriesId)).filter((i) => !futureIds.has(i.id)) : [];
    const reached: string[] = [];
    const failed: SeriesInstanceFailure[] = [];
    // What a raise took off each instance's roster, summed for the one line to the editor.
    const roster = { dropped: 0, unchecked: 0, answersCleared: 0, deputiesRevoked: 0, asksWithdrawn: 0 };
    for (const instance of [...future, ...behind]) {
        const accessOnly = !futureIds.has(instance.id);
        try {
            const saved = await updateOperationDetails(instance.id, accessOnly ? access : updates, actorId, hostOrgId, writer, { quiet: true, seriesReachAt: instance.status });
            roster.dropped += saved?.rosterDropped ?? 0;
            roster.unchecked += saved?.rosterUnchecked ?? 0;
            roster.answersCleared += saved?.rosterAnswersCleared ?? 0;
            roster.deputiesRevoked += saved?.rosterDeputiesRevoked ?? 0;
            roster.asksWithdrawn += saved?.rosterAsksWithdrawn ?? 0;
            if (!accessOnly) reached.push(instance.id);
            // Every instance the edit reached, for access too, goes through the mirror with what it took: the operation the series started
            // from has its post and event to keep true, and any instance can have an op channel from Make, renamed op-xxxxxx when the
            // series classifies it. The mirror does nothing where there is nothing in Discord.
            await mirror(instance.id, accessOnly ? access : updates).catch((err: unknown) => log.warn('a series instance could not be mirrored to Discord', { organizationId: hostOrgId, operationId: instance.id, kind: err instanceof Error ? err.name : typeof err }));
        } catch (err) {
            log.warn('a series edit could not reach one instance', { organizationId: hostOrgId, seriesId, operationId: instance.id, kind: err instanceof Error ? err.name : typeof err });
            failed.push({ operationId: instance.id, seq: instance.series_seq, scheduledStart: instance.scheduled_start, words: failureWords(err, hostOrgId, instance.id) });
        }
    }
    if (reached.length > 0) await tellRosters(hostOrgId, reached, actorId, updates);
    broadcastToOrg(hostOrgId, 'operation_update', {});
    const dropWords = rosterDropWords(roster);
    return { rev: rev + 1, reached, failed, takenOver, fillResumes, ...(dropWords ? { rosterDropWords: dropWords } : {}) };
}

/** The one notice of a series edit: the union of the rosters, bell only. Best-effort: the edit stands. */
async function tellRosters(hostOrgId: string, reached: readonly string[], actorId: number, updates: Record<string, unknown>): Promise<void> {
    try {
        const rows: Array<{ user_id: number; rsvp_status: string | null }> = [];
        // Eight rosters of up to 500 pass PostgREST's 1,000: paged, so the union is the union.
        for (let from = 0; ; from += ROSTER_PAGE) {
            const { data, error } = await supabase.from('operation_participants')
                .select('user_id, rsvp_status')
                .in('operation_id', [...reached])
                .order('operation_id', { ascending: true })
                .order('user_id', { ascending: true })
                .range(from, from + ROSTER_PAGE - 1);
            if (error) { log.warn('a series edit could not read its rosters; nobody told', { organizationId: hostOrgId, code: error.code }); return; }
            const page = (data ?? []) as typeof rows;
            rows.push(...page);
            if (page.length < ROSTER_PAGE) break;
        }
        let people = [...new Set(rows
            .filter((p) => p.rsvp_status !== 'Declined' && p.user_id !== actorId)
            .map((p) => p.user_id))];
        // A raise can shut a rostered member out: they are not told of an operation they can no longer open.
        if (updates.clearanceLevel !== undefined || updates.markerIds !== undefined) {
            const op = await readOpGuardRow(reached[0], hostOrgId);
            if (!op) return;
            const kept: number[] = [];
            for (const id of people) if (await memberSeesOperation({ op, hostOrgId }, id, { as: 'roster' })) kept.push(id);
            people = kept;
        }
        await notifyOperationPeople(hostOrgId, reached[0], people, {
            type: 'operation_series_changed', title: 'A repeating operation changed', body: 'Open it to see the new order.', tab: null, push: false,
        });
    } catch (err) {
        log.warn('a series edit could not tell its rosters', { organizationId: hostOrgId, kind: err instanceof Error ? err.name : typeof err });
    }
}

/**
 * operation:stop_series: the row is stamped first, so the fill makes nothing more, then the future instances go through the ONE
 * delete path (`remove`, the same as operation:delete: Discord, seat requests, bookings, link rows). One changed by hand no longer
 * follows the series and stays. A second press finishes what a failed one left. One that fails is named and the rest stand.
 */
export async function stopSeries(
    g: Pick<OpWriteContext, 'hostOrgId' | 'operationId' | 'op'>,
    actorId: number,
    remove: (operationId: string) => Promise<unknown>,
    nowMs: number = Date.now(),
): Promise<StopSeriesAnswer> {
    const { hostOrgId, operationId, op } = g;
    if (!hostOrgId) throw new Error('stopSeries: hostOrgId is required');
    if (!op.seriesId) throw refuse(SERIES_WORDS.none, 'SERIES_NONE', { organizationId: hostOrgId, operationId });
    const seriesId = op.seriesId;
    const nowIso = new Date(nowMs).toISOString();
    const { data, error } = await supabase.from('operation_series')
        .update({ stopped_at: nowIso, stopped_by: actorId, next_make_at: null, updated_at: nowIso })
        .eq('id', seriesId)
        .eq('organization_id', hostOrgId)
        .is('stopped_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'The series was not stopped.' });
    const already = ((data ?? []) as unknown[]).length === 0;
    const instances = await futureInstances(hostOrgId, seriesId, nowIso, [OperationStatus.Planning, OperationStatus.Scheduled]);
    const removed: string[] = [];
    const failed: SeriesInstanceFailure[] = [];
    for (const instance of instances) {
        try {
            await remove(instance.id);
            removed.push(instance.id);
        } catch (err) {
            log.warn('a stopped series could not remove one instance', { organizationId: hostOrgId, seriesId, operationId: instance.id, kind: err instanceof Error ? err.name : typeof err });
            failed.push({ operationId: instance.id, seq: instance.series_seq, scheduledStart: instance.scheduled_start, words: failureWords(err, hostOrgId, instance.id) });
        }
    }
    broadcastToOrg(hostOrgId, 'operation_update', {});
    return { stopped: true, already, removed, failed };
}

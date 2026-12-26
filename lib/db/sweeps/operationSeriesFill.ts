// The fill of a repeating operation (lib/cronJobs.ts `operation_series_fill`, run under withCronLease in server.ts).
//
// Hourly, for every org with Operations on, read uncached, neither suspended nor locked over its member cap
// (listModuleOrgs('operations'); any read error there makes nothing), at most SERIES_FILL_CAP series a tick, oldest due first.
// The lease FAILS OPEN, so two replicas can run one tick, and a series' own make runs beside it: every series is claimed first,
// a conditional UPDATE from the next_make_at it read, moving it an hour on; only the winner builds. A run that dies leaves the
// clock an hour on and the next tick takes it again, and what it had made stays made: the insert is keyed on (series, seq), so a
// key that exists is passed over, never retried. That instance's draft, if it is one, is counted by the read like any other.
//
// KEEP SERIES_AHEAD MADE AHEAD. Each new instance goes through the op's own writers, nothing beside them: createOperation (as a
// Planning draft, the owner's roster row, the text bounds, sanitizeCommsPlan, the link walk as the creator, and, all or nothing, the
// markers still in the org and the phase tree), updateOperationDetails for the unit and the location (asserted again, because either
// may have gone since), then its elements, then moveOperationStatus to publish. Anything refused after the draft exists leaves it a
// draft for staff, counted (a marker since deleted, a refused checklist): never published short of what the series asked for, and
// holding the markers that are left, because staff can publish a held draft by hand. A marker or a phase that could not be written
// takes the draft away and the next tick makes it. A payload the create refuses by a rule of its own before any row exists (a net it
// no longer takes, a text past its bound) is refused on every tick, so it stops the fill as a lost creator does, and an edit starts it
// again; any other failure is the next tick's. It posts nothing to Discord: the db mover is called, not the handler, and the payload
// has no channel. A made instance is quiet: its own reminders are its notice.
//
// THE CREATOR OWNS WHAT IS MADE, AND AN OP'S OWNER HAS A DOOR. A creator departed, banned or no longer holding operations:manage
// stops the fill: next_make_at goes NULL with stopped_at NULL, which the series says to staff (`fillStopped`) until someone with
// the permission takes it over by editing it. A read that cannot tell stops nothing and waits for the next tick.
//
// A SERIES EDIT OR A STOP DURING A BUILD. Each writes the row before it reads the instances, so one re-read of the row after the
// publish closes both: a stop takes the new instance back through the delete path, and a new rev is applied through the writer.
// Failing that (a unit or a marker gone since), what keeps members out reaches it alone, the clearance and the markers still in the
// org, and only then does one the build published go back to a draft: never left below a raised clearance, a draft included. An
// instance moved by hand in the meantime keeps the move, and still takes the clearance and the markers at the status it has now,
// unless it was detached or started; one published that cannot take all of them goes back to a draft.
//
// One id-less operation_update per series a tick (a list changed: every client handler re-reads it, gated), one count line per org
// and outcome. Nothing here throws.
//
// WHO IS DUE IS ASKED FIRST (16.0.6 perf): per chunk of orgs, one read of the due series' orgs (applyDueSeries, the one definition
// each org's own read also applies) names the orgs with a series due, and only those are read and filled; the rest cost nothing. A
// pre-read that failed or came back full reads every org of its chunk as before, never "nothing due". The cap, the order of the
// orgs and the deadline's `deferred` line for every org not reached are as before. A series that comes due after its chunk's
// pre-read waits for the next tick.

import { supabase, broadcastToOrg } from '../common.js';
import { IN_LIST_CHUNK } from '../exactReads.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
import { CRON_JOBS } from '../../cronJobs.js';
import { SERIES_AHEAD, SERIES_WORDS, seriesOccurrence, type SeriesOccurrence } from '../../opSeries.js';
import { OperationStatus } from '../../../types.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';
import {
    createOperation, createOperationElements, deleteOperation, markersStillInOrg, moveOperationStatus, OperationSeriesSeqTaken, updateOperationDetails,
} from '../ops.js';
import { readOpGuardRow } from '../opPhase.js';
import { getUserById } from '../users.js';
import { resolveActingUser } from '../officeGrants.js';
import { creatorHolds, seriesPayloadOf, seriesPayloadRefused, seriesRuleOfRow, SERIES_COLS, type SeriesPayload, type SeriesRow } from '../opSeries.js';
import type { WikiViewerCtx } from '../wikiGate.js';

const log = baseLog.child({ module: 'db.sweeps.operationSeriesFill' });

const JOB = 'operation_series_fill';
/** The most series one tick builds. */
export const SERIES_FILL_CAP = 50;
/** How far a claim moves the clock: the lease's interval, so a run that dies is retried by the next tick. */
const CLAIM_MS = 3_600_000;
/** The run stops starting work this long before its lease hold runs out. */
const DEADLINE_MARGIN_MS = 30_000;
/** Instances read for the horizon: more than a series can hold ahead. */
const AHEAD_READ_MAX = 60;
/** Rows the who-is-due pre-read answers at most (rows are series, not orgs: a full answer is not trusted to name every org). */
export const SERIES_DUE_PRE_READ_PAGE = 500;

interface DueQuery<Q> { is(column: string, value: null): Q; lte(column: string, value: string): Q }

/** A series due to fill: not stopped, its clock at or before now. ONE definition: the chunk pre-read and each org's own read. */
export function applyDueSeries<Q extends DueQuery<Q>>(q: Q, nowIso: string): Q {
    return q.is('stopped_at', null).lte('next_make_at', nowIso);
}

/**
 * The orgs of one chunk with a series due (applyDueSeries). Null when the read failed or came back full: the caller then reads
 * every org of the chunk as before, never "nothing due". Rows are matched back to the chunk in code.
 */
export async function orgsWithDueSeries(chunk: readonly string[], nowIso: string): Promise<Set<string> | null> {
    if (chunk.length === 0) return new Set();
    const { data, error } = await applyDueSeries(supabase.from('operation_series').select('organization_id')
        .in('organization_id', [...chunk]), nowIso)
        .order('organization_id', { ascending: true })
        .limit(SERIES_DUE_PRE_READ_PAGE);
    if (error) {
        log.warn('series fill: the who-is-due pre-read failed; every org of the chunk is read', { code: error.code });
        return null;
    }
    const rows = (data ?? []) as Array<{ organization_id: string }>;
    if (rows.length >= SERIES_DUE_PRE_READ_PAGE) return null;
    const asked = new Set(chunk);
    return new Set(rows.map((r) => r.organization_id).filter((o) => asked.has(o)));
}

export interface SeriesFillResult {
    orgs: number;
    series: number;
    made: number;
    /** Instances left a draft for staff. */
    drafted: number;
    /** Series whose creator could no longer own what is made. */
    halted: number;
    deferred: boolean;
    failed: boolean;
}

interface SeriesTick { made: number; drafted: number; halted: boolean; failed: boolean; lost: boolean }

type Writer = WikiViewerCtx & { organizationId?: string | null };

const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);
const moreThanNow = (iso: string | null | undefined, nowMs: number): boolean => !!iso && Date.parse(iso) > nowMs;

/** Claim first: only the run whose UPDATE moved the clock from what it read builds. */
async function claim(row: SeriesRow, nowMs: number): Promise<boolean> {
    const { data, error } = await supabase.from('operation_series')
        .update({ next_make_at: new Date(nowMs + CLAIM_MS).toISOString() })
        .eq('id', row.id)
        .eq('organization_id', row.organization_id)
        .eq('next_make_at', row.next_make_at as string)
        .is('stopped_at', null)
        .select('id');
    if (error) {
        log.warn('a series could not be claimed', { organizationId: row.organization_id, seriesId: row.id, code: error.code });
        return false;
    }
    return ((data ?? []) as unknown[]).length > 0;
}

/**
 * One draft from the payload and everything after it, and whether it was published. Throws only when no row came of it: nothing is
 * consumed and the next tick tries again, or OperationSeriesSeqTaken when the key exists from a run that died.
 */
async function buildInstance(row: SeriesRow, payload: SeriesPayload, occurrence: SeriesOccurrence, creatorId: number, writer: Writer | null): Promise<{ id: string; published: boolean }> {
    const organizationId = row.organization_id;
    const { brief, carried } = payload;
    const askedMarkers = brief.markerIds ?? [];
    const markerIds = await markersStillInOrg(askedMarkers, organizationId);
    const created = await createOperation({
        organizationId,
        userId: creatorId,
        user: writer,
        name: brief.name as string,
        type: brief.type,
        description: brief.description,
        situation: brief.situation,
        roe: brief.roe,
        commsPlan: brief.commsPlan,
        tracksUec: brief.tracksUec,
        clearanceLevel: brief.clearanceLevel,
        isSpecial: false,
        locationText: brief.locationText ?? undefined,
        additionalLocationTexts: brief.additionalLocationTexts,
        scheduledStart: occurrence.startIso,
        scheduledEnd: occurrence.endIso,
        payoutMode: carried?.payoutMode ?? null,
        maxParticipants: carried?.maxParticipants ?? null,
        isTraining: carried?.isTraining ?? false,
        ...(markerIds.length > 0 ? { markerIds } : {}),
        ...(payload.phases.length > 0 ? { inlinePhases: { phases: payload.phases } } : {}),
    }, { series: { id: row.id, seq: occurrence.seq }, quiet: true }) as unknown as { id: string };
    const id = String(created.id);

    // A marker gone is a refusal; the ones left are already on the draft. The unit and the location, asserted again by the writer: either
    // may have been deleted since. Then its elements. Each is tried, so the draft holds what could be written; anything refused stops the publish.
    const ids: Record<string, unknown> = {};
    if (brief.unitId) ids.unitId = brief.unitId;
    if (brief.locationId) ids.locationId = brief.locationId;
    let refused = markerIds.length < askedMarkers.length;
    if (refused) log.warn('a series instance stays a draft: a limiting marker it asks for has gone', { organizationId, seriesId: row.id, operationId: id });
    const attempt = async (step: () => Promise<unknown>): Promise<void> => {
        try {
            await step();
        } catch (err) {
            refused = true;
            log.warn('a series instance stays a draft: its payload was refused', { organizationId, seriesId: row.id, operationId: id, kind: kindOf(err) });
        }
    };
    if (Object.keys(ids).length > 0) await attempt(() => updateOperationDetails(id, ids, creatorId, organizationId, writer, { quiet: true }));
    await attempt(() => createOperationElements(id, payload.elements));
    if (refused) return { id, published: false };

    try {
        const op = await readOpGuardRow(id, organizationId);
        if (!op) return { id, published: false };
        await moveOperationStatus({
            operationId: id,
            hostOrgId: organizationId,
            from: OperationStatus.Planning,
            to: OperationStatus.Scheduled,
            actorId: creatorId,
            staff: true,
            deputy: false,
            settledAt: null,
            lock: { locksAt: null, locked: false },
            lockWords: '',
            checklist: { scheduledStart: op.scheduledStart, description: op.description, commsPlanCount: op.commsPlanCount, payoutMode: op.payoutMode },
            quiet: true,
        });
        return { id, published: true };
    } catch (err) {
        log.info('a series instance stays a draft: its publish was refused', { organizationId, seriesId: row.id, operationId: id, kind: kindOf(err) });
        return { id, published: false };
    }
}

/** A published instance back to a draft, from Scheduled only: an instance that has moved since keeps where it is. Answers true when it went back. */
async function backToDraft(organizationId: string, operationId: string, creatorId: number): Promise<boolean> {
    try {
        await moveOperationStatus({
            operationId, hostOrgId: organizationId, from: OperationStatus.Scheduled, to: OperationStatus.Planning, actorId: creatorId,
            staff: true, deputy: false, settledAt: null, lock: { locksAt: null, locked: false }, lockWords: '',
            checklist: { scheduledStart: null, description: null, commsPlanCount: 0, payoutMode: null }, quiet: true,
        });
        return true;
    } catch (backErr) {
        log.error('an instance behind its series could not go back to a draft', { organizationId, operationId, kind: kindOf(backErr) });
        return false;
    }
}

/**
 * What keeps members out, from a brief: the clearance, and the markers it asks for that are still in the org (a gone one is passed
 * over, as the build passes it over). `whole` is false when a marker it asks for has gone, or the markers could not be read: then the
 * clearance alone.
 */
async function accessOf(organizationId: string, brief: Record<string, unknown>): Promise<{ access: Record<string, unknown>; whole: boolean }> {
    const access: Record<string, unknown> = brief.clearanceLevel !== undefined ? { clearanceLevel: brief.clearanceLevel } : {};
    if (!Array.isArray(brief.markerIds)) return { access, whole: true };
    const asked = brief.markerIds as number[];
    try {
        const left = await markersStillInOrg(asked, organizationId);
        return { access: { ...access, markerIds: left }, whole: left.length === asked.length };
    } catch (err) {
        log.warn('the markers of a series could not be read for an instance; it takes the clearance alone', { organizationId, kind: kindOf(err) });
        return { access, whole: false };
    }
}

/** `nothing`: the brief holds no access. `kept`: detached, started, deleted or moved on. `unread`: its state could not be read. */
type Reach = 'nothing' | 'kept' | 'unread' | { status: OperationStatus; whole: boolean };

/**
 * What keeps members out (the clearance, the markers) reaches an instance that still follows, alone and at the status it has now, as a
 * series edit reaches one behind it (opSeries.ts updateSeries). `whole` is false when it could not take all of it. A detached, started
 * or deleted instance keeps what was done by hand. Deciding a draft is the caller's.
 */
async function reachAccess(organizationId: string, operationId: string, brief: Record<string, unknown>, creatorId: number, writer: Writer | null): Promise<Reach> {
    const { access, whole } = await accessOf(organizationId, brief);
    if (whole && Object.keys(access).length === 0) return 'nothing';
    const { data, error } = await supabase.from('operations')
        .select('status, active_start_time, series_detached_at')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) {
        log.warn('an instance behind its series could not be read; a published one goes back to a draft', { organizationId, operationId, code: error.code });
        return 'unread';
    }
    const now = data as { status: string | null; active_start_time: string | null; series_detached_at: string | null } | null;
    if (!now || now.series_detached_at || now.active_start_time) return 'kept';
    if (now.status !== OperationStatus.Planning && now.status !== OperationStatus.Scheduled) return 'kept';
    const status = now.status as OperationStatus;
    if (Object.keys(access).length === 0) return { status, whole };
    try {
        await updateOperationDetails(operationId, access, creatorId, organizationId, writer, { quiet: true, seriesReachAt: status });
        return { status, whole };
    } catch (err) {
        log.warn('an instance behind its series could not take the series access', { organizationId, operationId, kind: kindOf(err) });
        return { status, whole: false };
    }
}

/** The file comment's re-read: a stop or a new rev landed during the build. Answers true when the instance stands and the series goes on. */
async function afterBuild(row: SeriesRow, built: { id: string; published: boolean }, creatorId: number, writer: Writer | null): Promise<{ standing: boolean; stopped: boolean }> {
    const organizationId = row.organization_id;
    const { data, error } = await supabase.from('operation_series')
        .select('rev, stopped_at, payload')
        .eq('id', row.id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error || !data) {
        log.warn('a series could not be read again after a build', { organizationId, seriesId: row.id, code: error?.code });
        return { standing: true, stopped: false };
    }
    const fresh = data as unknown as { rev: number; stopped_at: string | null; payload: unknown };
    if (fresh.stopped_at) {
        try {
            await deleteOperation(built.id, creatorId, organizationId);
        } catch (err) {
            log.error('an instance made as its series stopped could not be taken back', { organizationId, seriesId: row.id, operationId: built.id, kind: kindOf(err) });
        }
        return { standing: false, stopped: true };
    }
    if (fresh.rev !== row.rev) {
        const brief = (seriesPayloadOf(fresh.payload)?.brief ?? {}) as Record<string, unknown>;
        // As a series edit reaches an instance: only at the status the build left it, never over a hand edit that landed since.
        const reachAt = built.published ? OperationStatus.Scheduled : OperationStatus.Planning;
        try {
            await updateOperationDetails(built.id, brief, creatorId, organizationId, writer, { quiet: true, seriesReachAt: reachAt });
        } catch (err) {
            const moved = err instanceof Error && err.message === SERIES_WORDS.moved;
            if (moved) log.info('an instance changed by hand during its build keeps that edit', { organizationId, seriesId: row.id, operationId: built.id });
            else log.warn('an instance could not take a series edit that landed during its build', { organizationId, seriesId: row.id, operationId: built.id, kind: kindOf(err) });
            // What keeps members out first, at the status it has now; only then a Scheduled one goes back to a draft: when it could not
            // take all of that, when its state could not be read, or when the build published it and the rest of the edit did not land.
            const reach = await reachAccess(organizationId, built.id, brief, creatorId, writer);
            const scheduled = typeof reach === 'object' && reach.status === OperationStatus.Scheduled;
            const short = typeof reach === 'object' && !reach.whole;
            const ownPublish = !moved && built.published;
            const back = (reach === 'unread' && (moved || built.published)) || (scheduled && (short || ownPublish)) || (ownPublish && reach === 'nothing');
            if (back && await backToDraft(organizationId, built.id, creatorId)) built.published = false;
        }
    }
    return { standing: true, stopped: false };
}

/** One claimed series: the creator, the horizon, the builds, the clock. */
async function fillClaimed(row: SeriesRow, nowMs: number): Promise<SeriesTick> {
    const tick: SeriesTick = { made: 0, drafted: 0, halted: false, failed: false, lost: false };
    const organizationId = row.organization_id;
    const holds = await creatorHolds(organizationId, row.created_by);
    if (holds === null) return { ...tick, failed: true };
    if (!holds) {
        // Only the order this run read, as the refusal's halt: a take-over landing since sets its own clock, never overwritten here.
        const { data: halted, error } = await supabase.from('operation_series')
            .update({ next_make_at: null, updated_at: new Date(nowMs).toISOString() })
            .eq('id', row.id)
            .eq('organization_id', organizationId)
            .eq('rev', row.rev)
            .is('stopped_at', null)
            .select('id');
        if (error) return { ...tick, failed: true };
        if (((halted ?? []) as unknown[]).length === 0) return tick;
        log.info('a series stopped filling: its creator can no longer own what it makes', { organizationId, seriesId: row.id });
        return { ...tick, halted: true };
    }
    const creatorId = row.created_by as number;
    const payload = seriesPayloadOf(row.payload);
    if (!payload) {
        log.error('a series payload is not the shape make_series writes', { organizationId, seriesId: row.id });
        return { ...tick, failed: true };
    }
    const rule = seriesRuleOfRow(row, payload);
    const writer = (await resolveActingUser(await getUserById(creatorId, organizationId, false))) as unknown as Writer | null;

    const { data: aheadRows, error: aheadError } = await supabase.from('operations')
        .select('id, scheduled_start')
        .eq('series_id', row.id)
        .eq('organization_id', organizationId)
        .in('status', [OperationStatus.Planning, OperationStatus.Scheduled])
        .gt('scheduled_start', new Date(nowMs).toISOString())
        .order('scheduled_start', { ascending: true })
        .limit(AHEAD_READ_MAX);
    if (aheadError) {
        log.warn('a series horizon could not be read', { organizationId, seriesId: row.id, code: aheadError.code });
        return { ...tick, failed: true };
    }
    const starts = ((aheadRows ?? []) as Array<{ scheduled_start: string }>).map((r) => r.scheduled_start);

    let made = row.made;
    let stopped = false;
    let buildFailed = false;
    let refused = false;
    while (starts.length < SERIES_AHEAD && made < row.occurrences) {
        const occurrence = seriesOccurrence(rule, made + 1);
        if (!occurrence) break;
        // A date that passed while the fill stood still is gone: the series moves on, nothing is made in the past.
        if (!moreThanNow(occurrence.startIso, nowMs)) { made += 1; continue; }
        try {
            const built = await buildInstance(row, payload, occurrence, creatorId, writer);
            made += 1;
            const after = await afterBuild(row, built, creatorId, writer);
            if (after.stopped) { stopped = true; break; }
            if (after.standing) starts.push(occurrence.startIso);
            if (built.published) tick.made += 1;
            else tick.drafted += 1;
        } catch (err) {
            if (err instanceof OperationSeriesSeqTaken) {
                // A run that died made this one. It stands as it is, the horizon read has counted it if it is ahead, and the
                // series counts it if it is a draft.
                made += 1;
                continue;
            }
            log.warn('a series instance could not be made', { organizationId, seriesId: row.id, seq: occurrence.seq, kind: kindOf(err) });
            buildFailed = true;
            refused = seriesPayloadRefused(payload, err);
            break;
        }
    }
    if (stopped) return tick;
    if (refused) {
        // Only the order this run read: an edit that landed during the build is the next tick's to try.
        const { data: halted, error: haltError } = await supabase.from('operation_series')
            .update({ made, next_make_at: null, updated_at: new Date(nowMs).toISOString() })
            .eq('id', row.id)
            .eq('organization_id', organizationId)
            .eq('rev', row.rev)
            .is('stopped_at', null)
            .select('id');
        if (!haltError && ((halted ?? []) as unknown[]).length > 0) {
            log.info('a series stopped filling: its order is refused as it stands', { organizationId, seriesId: row.id });
            return { ...tick, halted: true };
        }
    }
    if (buildFailed) tick.failed = true;

    // The clock: nothing while the rule is spent; the next tick after a failed build or a horizon still short; else the moment
    // the soonest instance ahead starts, when the horizon next opens.
    const soonest = [...starts].sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const nextMakeAt = made >= row.occurrences ? null
        : buildFailed || starts.length < SERIES_AHEAD || !soonest ? new Date(nowMs + CLAIM_MS).toISOString()
            : new Date(Date.parse(soonest)).toISOString();
    const { error: clockError } = await supabase.from('operation_series')
        .update({ made, next_make_at: nextMakeAt, updated_at: new Date(nowMs).toISOString() })
        .eq('id', row.id)
        .eq('organization_id', organizationId)
        .is('stopped_at', null);
    if (clockError) {
        log.warn('a series clock could not be written; its next run passes over what was made', { organizationId, seriesId: row.id, code: clockError.code });
        tick.failed = true;
    }
    return tick;
}

/** Claim one series and fill it. Never throws. */
async function fillOne(row: SeriesRow, nowMs: number): Promise<SeriesTick> {
    try {
        if (!(await claim(row, nowMs))) return { made: 0, drafted: 0, halted: false, failed: false, lost: true };
        const tick = await fillClaimed(row, nowMs);
        if (tick.made > 0 || tick.drafted > 0 || tick.halted) {
            void Promise.resolve(broadcastToOrg(row.organization_id, 'operation_update', {}))
                .catch((err: unknown) => log.warn('operation_update not sent', { organizationId: row.organization_id, kind: kindOf(err) }));
        }
        return tick;
    } catch (err) {
        log.warn('a series threw during its fill', { organizationId: row.organization_id, seriesId: row.id, kind: kindOf(err) });
        return { made: 0, drafted: 0, halted: false, failed: true, lost: false };
    }
}

/**
 * The first fill of a series just made or taken over: the same claim, straight after the answer, so its instances show now rather
 * than within the hour. A miss here is the next tick's.
 */
export async function fillSeriesSoon(organizationId: string, seriesId: string, nowMs: number = Date.now()): Promise<void> {
    try {
        const { data, error } = await supabase.from('operation_series')
            .select(SERIES_COLS)
            .eq('id', seriesId)
            .eq('organization_id', organizationId)
            .is('stopped_at', null)
            .maybeSingle();
        if (error || !data) return;
        const row = data as unknown as SeriesRow;
        if (!row.next_make_at || Date.parse(row.next_make_at) > nowMs) return;
        await fillOne(row, nowMs);
    } catch (err) {
        log.warn('a series first fill threw; the next tick takes it', { organizationId, seriesId, kind: kindOf(err) });
    }
}

/** The operation_series_fill cron body (see the file comment). Never throws. */
export async function runOperationSeriesFill(opts: { nowMs?: number; stopAtMs?: number } = {}): Promise<SeriesFillResult> {
    const result: SeriesFillResult = { orgs: 0, series: 0, made: 0, drafted: 0, halted: 0, deferred: false, failed: false };
    const nowMs = opts.nowMs ?? Date.now();
    const stopAtMs = opts.stopAtMs ?? Date.now() + CRON_JOBS.operation_series_fill.holdSeconds * 1000 - DEADLINE_MARGIN_MS;
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('operations', nowMs);
    } catch (e) {
        log.warn('series fill: the orgs could not be judged; nothing made', { kind: kindOf(e) });
        return { ...result, failed: true };
    }
    result.orgs = orgs.length;
    const nowIso = new Date(nowMs).toISOString();
    const lines: SweepLogEntry[] = [];
    let taken = 0;
    // The pre-read's answer for the chunk the walk is in (null: it could not tell, so every org of the chunk is read).
    let named: Set<string> | null = null;
    let chunkEnd = 0;
    for (let i = 0; i < orgs.length; i++) {
        const organizationId = orgs[i];
        if (taken >= SERIES_FILL_CAP) { result.deferred = true; break; }
        if (Date.now() >= stopAtMs) {
            result.deferred = true;
            lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'deferred' });
            continue;
        }
        if (i >= chunkEnd) {
            const chunk = orgs.slice(i, i + IN_LIST_CHUNK);
            chunkEnd = i + chunk.length;
            try {
                named = await orgsWithDueSeries(chunk, nowIso);
            } catch (e) {
                // The cron body never throws: a pre-read that threw is one that could not tell (every org of the chunk is read).
                log.warn('series fill: the who-is-due pre-read threw; every org of the chunk is read', { kind: kindOf(e) });
                named = null;
            }
        }
        if (named !== null && !named.has(organizationId)) continue;
        const { data, error } = await applyDueSeries(supabase.from('operation_series')
            .select(SERIES_COLS)
            .eq('organization_id', organizationId), nowIso)
            .order('next_make_at', { ascending: true })
            .limit(SERIES_FILL_CAP - taken);
        if (error) {
            result.failed = true;
            lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'failed' });
            log.warn('series fill: an org could not be read', { organizationId, code: error.code });
            continue;
        }
        let made = 0;
        let drafted = 0;
        let halted = 0;
        let failed = 0;
        for (const row of (data ?? []) as unknown as SeriesRow[]) {
            if (Date.now() >= stopAtMs) { result.deferred = true; break; }
            taken += 1;
            const tick = await fillOne(row, nowMs);
            if (tick.lost) continue;
            result.series += 1;
            made += tick.made;
            drafted += tick.drafted;
            if (tick.halted) halted += 1;
            if (tick.failed) failed += 1;
        }
        result.made += made;
        result.drafted += drafted;
        result.halted += halted;
        if (failed > 0) result.failed = true;
        if (made > 0) lines.push({ organizationId, job: JOB, subject: 'operation_series', recordId: null, outcome: 'advanced', count: made });
        if (drafted > 0) lines.push({ organizationId, job: JOB, subject: 'operation_series_draft', recordId: null, outcome: 'flagged', count: drafted });
        if (halted > 0) lines.push({ organizationId, job: JOB, subject: 'operation_series_stopped', recordId: null, outcome: 'flagged', count: halted });
        if (failed > 0) lines.push({ organizationId, job: JOB, subject: 'operation_series', recordId: null, outcome: 'failed', count: failed });
    }
    try { await recordSweepActions(lines); } catch { result.failed = true; }
    return result;
}

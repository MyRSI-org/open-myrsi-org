/**
 * Is our database answering, as far as this server can tell? Memory only: nothing here is stored, and nothing asks the
 * database more than one bounded question at most every 15 s, however many closed and outage pages are polling.
 *
 * Two failures at least 15 s apart make "down" (never one: plan risk 4, a slow database must not show the outage page), and one
 * success clears it. A failure comes from the probe, or from a settings read that reported itself degraded. A settings read
 * that reports "fresh" is NOT a success: it may be the cache talking, so only the probe clears.
 */
import { supabase } from './db/common.js';
import { log as baseLog } from './log.js';
import { withinMs } from './maintenanceWindow.js';

const log = baseLog.child({ module: 'platformHealth' });

/** The probe's answer has to arrive within this. It is also how long /api/status can wait on the database. */
export const HEALTH_PROBE_BOUND_MS = 2_000;
/** At most one probe this often, and two failures must be at least this far apart. */
export const HEALTH_FAILURE_GAP_MS = 15_000;
/** A failure with nothing after it for this long is forgotten: two blips hours apart are not an outage. */
export const HEALTH_FAILURE_STALE_MS = 120_000;

let firstFailureAt: number | null = null;
let lastFailureAt: number | null = null;
let downSince: number | null = null;
let lastProbeAt: number | null = null;
let checkedAt: number | null = null;
let inFlight: Promise<void> | null = null;

function recordFailure(nowMs: number): void {
    checkedAt = nowMs;
    if (downSince !== null) return;
    if (firstFailureAt === null || lastFailureAt === null || nowMs - lastFailureAt > HEALTH_FAILURE_STALE_MS) {
        firstFailureAt = nowMs;
        lastFailureAt = nowMs;
        return;
    }
    lastFailureAt = nowMs;
    if (nowMs - firstFailureAt >= HEALTH_FAILURE_GAP_MS) {
        downSince = firstFailureAt;
        log.error('the database has stopped answering: /api/status says down', { since: new Date(firstFailureAt).toISOString() });
    }
}

function recordSuccess(nowMs: number): void {
    checkedAt = nowMs;
    if (downSince !== null) log.info('the database is answering again: /api/status clears down');
    firstFailureAt = null;
    lastFailureAt = null;
    downSince = null;
}

/** What a settings read said about itself. Only `degraded` says anything: "fresh" may be the cache. */
export function noteSettingsOrigin(origin: string, nowMs: number): void {
    if (origin === 'degraded') recordFailure(nowMs);
}

/**
 * One bounded question, one in flight, at most every 15 s; a caller inside the gap gets no database call at all. Any error is a
 * failure, a schema-cache fault (PGRST205) included: every read in the app is failing with it, whatever the database is doing.
 */
export function probeDatabase(nowMs: number): Promise<void> {
    if (inFlight) return inFlight;
    if (lastProbeAt !== null && nowMs - lastProbeAt < HEALTH_FAILURE_GAP_MS) return Promise.resolve();
    lastProbeAt = nowMs;
    inFlight = (async () => {
        try {
            const { error } = await withinMs(supabase.from('platform_settings').select('key').limit(1), HEALTH_PROBE_BOUND_MS);
            if (error) recordFailure(Date.now());
            else recordSuccess(Date.now());
        } catch {
            recordFailure(Date.now());
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}

export interface PlatformHealth {
    down: boolean;
    /** When the failure this server saw first happened. Null unless down. */
    since: string | null;
    /** When this server last heard anything either way. */
    checkedAt: string | null;
}

export function platformHealth(): PlatformHealth {
    return {
        down: downSince !== null,
        since: downSince === null ? null : new Date(downSince).toISOString(),
        checkedAt: checkedAt === null ? null : new Date(checkedAt).toISOString(),
    };
}

/** Tests only. */
export function _resetPlatformHealthForTests(): void {
    firstFailureAt = null;
    lastFailureAt = null;
    downSince = null;
    lastProbeAt = null;
    checkedAt = null;
    inFlight = null;
}

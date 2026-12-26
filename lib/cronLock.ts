// Table-based cron lease. Makes the in-process node-cron jobs in server.ts safe
// under multi-instance deploys; only the worker that holds an unexpired lease
// runs a given job on a given tick. pg_advisory_lock is unusable over PostgREST
// (each rpc() is a fresh connection, so the lock would release immediately), so
// this uses a lease row + expiry; mirroring the processed_stripe_events pattern.
//
// FAIL-OPEN: if the lease RPC itself errors (e.g. the migration hasn't been
// applied yet, or a transient DB blip), the job RUNS anyway. This guarantees the
// guard can never make a job worse than the pre-#17 behaviour (a single instance
// running everything unconditionally), and lets the code deploy before the
// migration lands.

import os from 'os';
import { supabase } from './db/common.js';
import { log as baseLog } from './log.js';
import { securityAudit } from './audit.js';
import { claimHeldJobs, getPlatformSettings } from './db/platform.js';
import { MAINTENANCE_HELD_JOBS_KEY, maintenancePhase, readStoredWindow, type MaintenanceFacts } from './maintenanceWindow.js';
import { signalEverySessionEnded } from './db/commsCutSignal.js';
import { withFastFailReads } from './fastFailReads.js';
import { CRON_JOBS } from './cronJobs.js';
import { minuteDueAnswerOf, minuteDuePayload, seedMinuteDue, unknownMinuteDue, type MinuteDueCheck } from './db/sweeps/minuteDue.js';

const log = baseLog.child({ module: 'cronLock' });

const WORKER_ID = `${os.hostname()}:${process.pid}`;

/**
 * A maintenance close holds every sweep: nothing STARTS while it is closed, and taking the lease is itself a write, so this is asked
 * first. A run already going finishes. The cached settings read, which keeps a close through a failed read. The frequent jobs catch
 * up on their next tick; the daily ones through catchUpHeldJobs.
 */
async function heldByTheClose(jobName: string): Promise<boolean> {
    // The lock's one read, never retried (a failed read keeps the last known window and logs it). The lock's own calls
    // (try_acquire_cron_lock, release_cron_lock, the renewal) are POST and PATCH, which are never retried.
    if (maintenancePhase(await withFastFailReads(() => getPlatformSettings()), Date.now()) !== 'closed') return false;
    log.info('the platform is closed for maintenance: the job waits for Open up', { jobName });
    return true;
}

/**
 * Every minute (lib/cronScheduler.ts): the daily jobs the last close held, run once in the first minute after Open up, each through the
 * handler it is scheduled with, so under its own lease. Open up names them in the statement that ends the close, so a process restarted in
 * the close still knows. No lease of its own and nothing written unless there are some: the delete is the claim. Nothing while closed
 * but the one end of every voice join a close that came by the clock is owed (endVoiceAtClockClose).
 */
export async function catchUpHeldJobs(handlerOf: (name: string) => (() => void | Promise<void>) | undefined): Promise<string[]> {
    const settings = await getPlatformSettings();
    const nowMs = Date.now();
    if (maintenancePhase(settings, nowMs) === 'closed') {
        await endVoiceAtClockClose(settings, nowMs);
        return [];
    }
    const named = settings[MAINTENANCE_HELD_JOBS_KEY];
    if (!Array.isArray(named) || named.length === 0) return [];
    const names = await claimHeldJobs();
    for (const name of names) {
        log.info('a job the close held runs now', { jobName: name });
        try {
            await handlerOf(name)?.();
        } catch (e) {
            log.error('a job the close held failed', { jobName: name, err: e });
        }
    }
    return names;
}

/** The windows whose clock close this process has claimed or seen claimed (in process: a restart asks the hold once more). */
const voiceEndedForClose = new Set<string>();

/**
 * A close that came by the clock (no the operator act; the window's `close_at` passed, `closed_at` unset) ends every voice join on
 * the platform once, as Close now does; signalEverySessionEnded at the window's `close_at`. Asked from the minute tick in the close
 * (catchUpHeldJobs). Once a window across servers and restarts: a hold `voice-close:<window id>` taken for the window's span plus an
 * hour and never let go (the `:` keeps it off the operator's job strip), so the server that takes it fires and every other asks no
 * more. Close now (`closed_at` set) and a bare close (no window, or its time not come) fire nothing here. True when this call fired
 * it. Never throws: a hold that could not be asked for is asked again the next minute.
 */
export async function endVoiceAtClockClose(settings: MaintenanceFacts, nowMs: number): Promise<boolean> {
    try {
        if (maintenancePhase(settings, nowMs) !== 'closed') return false;
        const window = readStoredWindow(settings.maintenance_window);
        if (!window || window.closed_at !== null || !(nowMs >= Date.parse(window.close_at))) return false;
        const key = `voice-close:${window.id}`;
        if (voiceEndedForClose.has(key)) return false;
        const holdSeconds = Math.max(3600, Math.ceil((Date.parse(window.expected_end) - nowMs) / 1000) + 3600);
        const { data, error } = await supabase.rpc('try_acquire_cron_lock', { p_job_name: key, p_worker_id: WORKER_ID, p_hold_seconds: holdSeconds });
        if (error) throw error;
        voiceEndedForClose.add(key);
        if (data !== true) return false;
        log.info('the close came by the clock: every voice join ends', { closeAt: window.close_at });
        signalEverySessionEnded(window.close_at);
        return true;
    } catch (e) {
        log.warn('the clock close could not end the voice joins yet; asked again next minute', { err: e });
        return false;
    }
}

/** Tests only: forget the windows this process ended voice for. */
export function _resetClockCloseVoiceForTests(): void {
    voiceEndedForClose.clear();
}

/**
 * `fn` runs only while this worker holds `jobName`'s lease; another holder answers 'held' and a lease layer that cannot be
 * read answers 'unavailable', and neither runs it (the next tick does).
 */
export async function withCronClaim(jobName: string, holdSeconds: number, fn: () => Promise<void>): Promise<'ran' | 'held' | 'unavailable'> {
    if (await heldByTheClose(jobName)) return 'held';
    let acquired: boolean;
    try {
        const { data, error } = await supabase.rpc('try_acquire_cron_lock', { p_job_name: jobName, p_worker_id: WORKER_ID, p_hold_seconds: holdSeconds });
        if (error) throw error;
        acquired = data === true;
    } catch (e) {
        log.warn('cron claim could not be read: the claimed work waits for the next tick (fail-closed)', { jobName, err: e });
        return 'unavailable';
    }
    if (!acquired) return 'held';
    try {
        await fn();
        return 'ran';
    } finally {
        try {
            await supabase.rpc('release_cron_lock', { p_job_name: jobName, p_worker_id: WORKER_ID });
        } catch (e) {
            log.warn('cron claim release failed (will expire on its own)', { jobName, err: e });
        }
    }
}

/**
 * Run `fn` only if this worker can acquire the lease for `jobName`, held for
 * `holdSeconds` (set this a little under the job's interval so a crashed holder
 * can't lock the job out for long). Releases the lease when `fn` settles.
 */
export async function withCronLease(jobName: string, holdSeconds: number, fn: () => Promise<void>): Promise<void> {
    if (await heldByTheClose(jobName)) return;
    let acquired: boolean;
    try {
        const { data, error } = await supabase.rpc('try_acquire_cron_lock', {
            p_job_name: jobName,
            p_worker_id: WORKER_ID,
            p_hold_seconds: holdSeconds,
        });
        if (error) throw error;
        acquired = data === true;
    } catch (e) {
        // Fail-open: never silently skip (esp. billing sync) because the lock
        // layer is unavailable. Run unguarded, exactly as before #17.
        log.warn('cron lease check failed, running unguarded (fail-open)', { jobName, err: e });
        // Surface the degraded state to the queryable security_events table so a
        // PERSISTENT lock-layer outage (every replica running every job each tick,
        // hammering Stripe) is noticeable instead of buried in warn logs.
        securityAudit({ event: 'cron.lease.fail_open', outcome: 'degraded', details: { jobName, err: String((e as { message?: string })?.message || e) } });
        await fn();
        return;
    }

    if (!acquired) {
        log.info('cron lease held by another worker, skipping', { jobName, workerId: WORKER_ID });
        return;
    }

    try {
        await fn();
    } finally {
        try {
            await supabase.rpc('release_cron_lock', { p_job_name: jobName, p_worker_id: WORKER_ID });
        } catch (e) {
            // Non-fatal: the lease expires on its own at locked_until.
            log.warn('cron lease release failed (will expire on its own)', { jobName, err: e });
        }
    }
}

/**
 * A lease HELD across ticks, for work that lives between them (the Discord gateway's sockets). `try_acquire_cron_lock` only steals an
 * EXPIRED lease, so it cannot renew one this worker already holds. This renews first, by a conditional update on this worker's id and a
 * `locked_until` still ahead (so a lease that ran out, or that another worker took, is not renewed), and only then tries to acquire.
 * True means this worker holds `jobName` for the next `holdSeconds`. FAILS CLOSED: an error at either step answers false, and the
 * caller stops everything the lease covers. Nothing here asks the close: the caller does. The gateway's renewal shares the minute's
 * call with the scheduler's once server.ts turns it on (holdHeldLease, 074).
 */
export async function holdCronLease(jobName: string, holdSeconds: number, nowMs: number = Date.now()): Promise<boolean> {
    const verdict = await holdHeldLease(jobName, holdSeconds, nowMs);
    if (verdict.held === 'error') log.warn('held lease could not be read: everything it covers stops (fail-closed)', { jobName, err: verdict.err });
    return verdict.held === 'held';
}

/**
 * holdCronLease's three answers, for a caller that judges an unreadable lease itself (the scheduler fails OPEN on it, the gateway closed):
 * `held` (this worker holds `jobName` for the next `holdSeconds`), `other` (a live lease of another worker's), or `error` (either step
 * failed or threw; `err` is what failed). The same two statements as holdCronLease: the renewal, and the acquire only when it moved nothing.
 */
export async function holdCronLeaseVerdict(jobName: string, holdSeconds: number, nowMs: number = Date.now()): Promise<{ held: 'held' | 'other' | 'error'; err?: unknown }> {
    const now = new Date(nowMs).toISOString();
    try {
        const { data, error } = await supabase.from('cron_locks')
            .update({ locked_until: new Date(nowMs + holdSeconds * 1000).toISOString(), locked_at: now, updated_at: now })
            .eq('job_name', jobName)
            .eq('worker_id', WORKER_ID)
            .gt('locked_until', now)
            .select('job_name');
        if (error) throw error;
        if (Array.isArray(data) && data.length > 0) return { held: 'held' };
        const acquired = await supabase.rpc('try_acquire_cron_lock', { p_job_name: jobName, p_worker_id: WORKER_ID, p_hold_seconds: holdSeconds });
        if (acquired.error) throw acquired.error;
        return { held: acquired.data === true ? 'held' : 'other' };
    } catch (e) {
        return { held: 'error', err: e };
    }
}

// ── The minute's hold ─────────────────────────────────────────────────────────────────
// The two leases HELD across ticks (the scheduler's and the Discord gateway's) are renewed every minute, near the same instant (both `* * * * *`), and the scheduler then asked 073's
// due question: three requests a minute. Once server.ts turns this on (startMinuteHold), their renewals wait for each other at most MINUTE_HOLD_WINDOW_MS and go out as ONE call,
// 074's cron_minute_hold, which renews each as holdCronLeaseVerdict does (this worker's row, its locked_until still ahead of the instant), acquires through try_acquire_cron_lock
// only when that moved nothing, and answers the scheduler's due question in the same request (seeded for the minute's jobs: they scan at its instant). Each caller keeps its own
// meaning of an unreadable lease: a failed call is `error` for every lease in it (the scheduler fails OPEN, the gateway CLOSED) and seeds nothing, so the minute's jobs ask 073's
// question themselves. The leases go in one order, by job name, whoever asked first: the routine locks their rows in that order, so two workers at one instant never deadlock. A job
// waits only for one that has asked before, so one that stops asking costs the other the window, never a renewal. The instant is the earliest ask's (the lease never outlives what
// its caller trusts).

/** The leases that may share the minute's call: those held across ticks, and no other. */
export const MINUTE_HOLD_JOBS: readonly string[] = Object.freeze(['scheduler', 'discord_gateway']);
/** How long the first renewal of a minute waits for the other one before it goes alone. */
export const MINUTE_HOLD_WINDOW_MS = 2_000;
export const MINUTE_HOLD_MISSING_RETRY_MS = 60 * 60_000;

type HoldVerdict = { held: 'held' | 'other' | 'error'; err?: unknown };
interface HoldAsk {
    job: string;
    holdSeconds: number;
    nowMs: number;
    /** The scheduler's: the minute's due checks at its instant (its jobs due), asked in the same call. */
    minuteChecks?: (atMs: number) => readonly MinuteDueCheck[];
    resolve: (v: HoldVerdict) => void;
}

let minuteHoldOn = false;
/** The jobs that have asked through the batch since it was turned on: a batch waits for each of them. */
const minuteHoldSeen = new Set<string>();
let minuteHoldPending: { asks: HoldAsk[]; timer: ReturnType<typeof setTimeout> } | null = null;
let minuteHoldMissingUntil = -Infinity;
let minuteHoldMissingSaid = false;

/** server.ts, when it schedules the held leases: their renewals share the minute's call from now on. */
export function startMinuteHold(): void {
    minuteHoldOn = true;
}

/** Tests only: the batch off, forgotten, and the missing routine forgotten. */
export function _resetMinuteHoldForTests(): void {
    minuteHoldOn = false;
    minuteHoldSeen.clear();
    if (minuteHoldPending) clearTimeout(minuteHoldPending.timer);
    minuteHoldPending = null;
    minuteHoldMissingUntil = -Infinity;
    minuteHoldMissingSaid = false;
}

/**
 * A held lease's renewal (the scheduler's and the gateway's): through the minute's shared call when it is on and the job is one that may
 * share it, else alone (holdCronLeaseVerdict). Never throws.
 */
export function holdHeldLease(jobName: string, holdSeconds: number, nowMs: number = Date.now(),
    opts: { minuteChecks?: (atMs: number) => readonly MinuteDueCheck[] } = {}): Promise<HoldVerdict> {
    if (!minuteHoldOn || !MINUTE_HOLD_JOBS.includes(jobName)) return holdCronLeaseVerdict(jobName, holdSeconds, nowMs);
    return new Promise<HoldVerdict>((resolve) => {
        // A job asking twice before its batch went: that batch goes now, and this ask starts the next.
        if (minuteHoldPending?.asks.some((a) => a.job === jobName)) flushMinuteHold();
        minuteHoldSeen.add(jobName);
        if (!minuteHoldPending) {
            const timer = setTimeout(flushMinuteHold, MINUTE_HOLD_WINDOW_MS);
            timer.unref?.();
            minuteHoldPending = { asks: [], timer };
        }
        minuteHoldPending.asks.push({ job: jobName, holdSeconds, nowMs, minuteChecks: opts.minuteChecks, resolve });
        const asks = minuteHoldPending.asks;
        if ([...minuteHoldSeen].every((j) => asks.some((a) => a.job === j))) flushMinuteHold();
    });
}

function flushMinuteHold(): void {
    const batch = minuteHoldPending;
    if (!batch) return;
    minuteHoldPending = null;
    clearTimeout(batch.timer);
    void sendMinuteHold(batch.asks);
}

const isMissingRoutine = (code: unknown): boolean => code === '42883' || code === 'PGRST202';

/** The answer of cron_minute_hold, or null for anything else. */
function heldAnswerOf(data: unknown): { held: string[]; due: unknown } | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const held = (data as { held?: unknown }).held;
    if (!Array.isArray(held) || !held.every((j) => typeof j === 'string')) return null;
    return { held: held as string[], due: (data as { due?: unknown }).due };
}

/** The asks in one order, by job name, whoever asked first: the routine takes the lease rows in this order too (no deadlock). */
const byJob = (asks: readonly HoldAsk[]): HoldAsk[] => [...asks].sort((a, b) => (a.job < b.job ? -1 : a.job > b.job ? 1 : 0));

async function sendMinuteHold(arrived: readonly HoldAsk[]): Promise<void> {
    const asks = byJob(arrived);
    const nowMs = Math.min(...asks.map((a) => a.nowMs));
    const asker = asks.find((a) => a.minuteChecks);
    let checks: readonly MinuteDueCheck[] = [];
    if (asker?.minuteChecks) {
        try {
            checks = asker.minuteChecks(asker.nowMs);
        } catch (e) {
            log.warn('the minute\'s due checks could not be built; every scan runs', { err: e });
            checks = [];
        }
    }
    const seed = (answer: ReturnType<typeof unknownMinuteDue>) => { if (asker) seedMinuteDue(answer); };
    const routineThere = !(nowMs < minuteHoldMissingUntil && nowMs >= minuteHoldMissingUntil - MINUTE_HOLD_MISSING_RETRY_MS);
    if (routineThere) {
        try {
            const { data, error } = await supabase.rpc('cron_minute_hold', {
                p_worker_id: WORKER_ID,
                p_now: iso(nowMs),
                p_leases: asks.map((a) => ({ job: a.job, hold_seconds: a.holdSeconds })),
                p_checks: checks.length > 0 ? minuteDuePayload(checks) : null,
            });
            if (error && isMissingRoutine(error.code)) {
                if (!minuteHoldMissingSaid) log.info('cron_minute_hold is not there yet (074): the held leases renew as before, asked again hourly', { pgCode: error.code });
                minuteHoldMissingSaid = true;
                minuteHoldMissingUntil = nowMs + MINUTE_HOLD_MISSING_RETRY_MS;
            } else {
                if (error) throw error;
                const answer = heldAnswerOf(data);
                if (!answer) throw new Error('cron_minute_hold answered no list of the leases held');
                for (const a of asks) a.resolve({ held: answer.held.includes(a.job) ? 'held' : 'other' });
                if (asker) seed(checks.length > 0 && answer.due !== null ? minuteDueAnswerOf(asker.nowMs, checks, answer.due) : unknownMinuteDue(asker.nowMs));
                return;
            }
        } catch (e) {
            // One request, one verdict: every lease in it is unreadable.
            for (const a of asks) a.resolve({ held: 'error', err: e });
            return;
        }
    }
    // 074 absent: the renewals in one conditional UPDATE (per hold), then an acquire for each lease it did not move.
    const byHold = new Map<number, HoldAsk[]>();
    for (const a of asks) byHold.set(a.holdSeconds, [...(byHold.get(a.holdSeconds) ?? []), a]);
    await Promise.all([...byHold].map(async ([holdSeconds, group]) => {
        let renewed: Set<string>;
        try {
            const { data, error } = await supabase.from('cron_locks')
                .update({ locked_until: iso(nowMs + holdSeconds * 1000), locked_at: iso(nowMs), updated_at: iso(nowMs) })
                .in('job_name', group.map((a) => a.job))
                .eq('worker_id', WORKER_ID)
                .gt('locked_until', iso(nowMs))
                .select('job_name');
            if (error) throw error;
            renewed = new Set(((data ?? []) as Array<{ job_name: string }>).map((r) => r.job_name));
        } catch (e) {
            for (const a of group) a.resolve({ held: 'error', err: e });
            return;
        }
        await Promise.all(group.map(async (a) => {
            if (renewed.has(a.job)) { a.resolve({ held: 'held' }); return; }
            try {
                const acquired = await supabase.rpc('try_acquire_cron_lock', { p_job_name: a.job, p_worker_id: WORKER_ID, p_hold_seconds: holdSeconds });
                if (acquired.error) throw acquired.error;
                a.resolve({ held: acquired.data === true ? 'held' : 'other' });
            } catch (e) {
                a.resolve({ held: 'error', err: e });
            }
        }));
    }));
}

// ── The scheduler ──────────────────────────────────────────────────────────────────────────
// Every job that ticks more than once an hour (SCHEDULER_JOB_NAMES) runs under ONE lease, `scheduler`, HELD by the running server
// and renewed each minute, in place of a take and a give-back per job per tick. What each job's own lease did is kept:
//   - the close: asked once a minute, before the lease (nothing starts while closed, nothing written, not even the renewal);
//   - another container's lease: nothing runs here that minute (as each job's try_acquire answered false);
//   - an unreadable lease: the jobs run anyway, with ONE `cron.lease.fail_open` audit a minute (withCronLease's fail open);
//   - a run still going: the job is not started again until its own hold has run out (as its live lease refused the next tick);
//   - the strip: each job's cron_locks row is written as its own RPCs wrote it, in one upsert a minute once the minute's runs settle (at
//     most SCHEDULER_STAMP_CAP_MS): a finished run as release_cron_lock writes it (locked_until = updated_at), one still going as
//     try_acquire_cron_lock writes it (locked_until = locked_at + hold); a run that settles after the stamp gets its release written
//     then, on its own row only while the row is still that run's. Times are the Node clock's, not the database's.

/** The scheduler's held lease: its row is the scheduler's line on the strip. */
export const SCHEDULER_LEASE = 'scheduler';
/** How long a minute waits for its runs before writing the combined stamp; a run past it is stamped as still going, then released. */
export const SCHEDULER_STAMP_CAP_MS = 50_000;

export interface SchedulerRun {
    /** The job's CRON_JOBS name: its row on the strip. */
    name: string;
    /** Its own hold (CRON_JOBS[name].holdSeconds): a run younger than this and not settled is not started again. */
    holdSeconds: number;
    /** The job's body, as it ran inside withCronLease (its own try and catch). */
    run: () => Promise<void>;
}

export interface SchedulerMinute {
    /** `stopped` (the shutdown began), `closed` (the maintenance close), `other` (another worker holds it), `held` or `fail_open`. */
    lease: 'stopped' | 'closed' | 'other' | 'held' | 'fail_open';
    started: string[];
    /** Jobs due whose last run here is still going inside its hold. */
    skipped: string[];
}

interface SchedulerRunState { startMs: number; settledMs: number | null; stamp: 'pending' | 'released' | 'running'; written: Promise<void> | null }

const schedulerRuns = new Map<string, SchedulerRunState>();
let schedulerStopped = false;
let schedulerRenewal: Promise<unknown> | null = null;

const iso = (ms: number) => new Date(ms).toISOString();

/** A finished run's row, as release_cron_lock leaves it. */
function releasedRow(name: string, r: SchedulerRunState, settledMs: number) {
    return { job_name: name, locked_at: iso(r.startMs), locked_until: iso(settledMs), updated_at: iso(settledMs), worker_id: WORKER_ID };
}

/** A run still going, as try_acquire_cron_lock wrote it at its start. */
function runningRow(name: string, r: SchedulerRunState, holdSeconds: number) {
    return { job_name: name, locked_at: iso(r.startMs), locked_until: iso(r.startMs + holdSeconds * 1000), updated_at: iso(r.startMs), worker_id: WORKER_ID };
}

/** A run that settled after the minute's stamp: its release, on its own row only while that row is still this run's. Never throws. */
async function stampLateRelease(name: string, r: SchedulerRunState, settledMs: number): Promise<void> {
    try {
        const { error } = await supabase.from('cron_locks')
            .update({ locked_until: iso(settledMs), updated_at: iso(settledMs) })
            .eq('job_name', name)
            .eq('worker_id', WORKER_ID)
            .eq('locked_at', iso(r.startMs));
        if (error) throw error;
    } catch (e) {
        log.warn('scheduler: a late run\'s release could not be stamped (its row reads as still going until its hold ends)', { jobName: name, err: e });
    }
}

/**
 * One minute of the scheduler (server.ts, every minute): the close, then the lease, then every due job at once, then one stamp. `due` is
 * the minute's jobs (schedulerJobsDueAt). Never throws. Resolves once the stamp is written (the runs may still be going).
 */
export async function runSchedulerMinute(due: readonly SchedulerRun[], opts: {
    nowMs?: () => number;
    capMs?: number;
    /** The minute's due checks at the lease's instant, for the jobs due (lib/db/sweeps/minuteDueChecks.ts): asked in the lease's call. */
    minuteChecks?: (atMs: number, jobs: readonly string[]) => readonly MinuteDueCheck[];
} = {}): Promise<SchedulerMinute> {
    const now = opts.nowMs ?? Date.now;
    const none = (lease: SchedulerMinute['lease']): SchedulerMinute => ({ lease, started: [], skipped: [] });
    if (schedulerStopped) return none('stopped');
    if (await heldByTheClose(SCHEDULER_LEASE)) return none('closed');
    if (schedulerStopped) return none('stopped');
    const jobs = due.map((j) => j.name);
    const checksOf = opts.minuteChecks;
    const renewal = holdHeldLease(SCHEDULER_LEASE, CRON_JOBS.scheduler.holdSeconds, now(),
        checksOf ? { minuteChecks: (atMs) => checksOf(atMs, jobs) } : {});
    schedulerRenewal = renewal;
    const verdict = await renewal;
    // The shutdown waits for this renewal before it gives the lease back, and nothing starts once it has begun.
    if (schedulerStopped) return none('stopped');
    if (verdict.held === 'other') {
        log.info('scheduler lease held by another worker: no job runs here this minute', { workerId: WORKER_ID });
        return none('other');
    }
    if (verdict.held === 'error') {
        // withCronLease's fail open, once a minute for every job it covers.
        log.warn('scheduler lease check failed, running the minute\'s jobs unguarded (fail-open)', { err: verdict.err });
        securityAudit({ event: 'cron.lease.fail_open', outcome: 'degraded', details: { jobName: SCHEDULER_LEASE, err: String((verdict.err as { message?: string })?.message || verdict.err) } });
    }

    const started: Array<{ job: SchedulerRun; state: SchedulerRunState; done: Promise<void> }> = [];
    const skipped: string[] = [];
    const startMs = now();
    for (const job of due) {
        const last = schedulerRuns.get(job.name);
        if (last && last.settledMs === null && startMs - last.startMs < job.holdSeconds * 1000) {
            log.info('scheduler: the last run of this job is still going, skipping', { jobName: job.name });
            skipped.push(job.name);
            continue;
        }
        const state: SchedulerRunState = { startMs, settledMs: null, stamp: 'pending', written: null };
        schedulerRuns.set(job.name, state);
        const done = (async () => {
            try {
                await job.run();
            } catch (e) {
                log.error('scheduler: a job threw', { jobName: job.name, err: e });
            }
            const settledMs = now();
            state.settledMs = settledMs;
            if (state.stamp === 'running') {
                // The minute's stamp went out with this run still going: its release now, after that stamp has landed.
                await state.written;
                await stampLateRelease(job.name, state, settledMs);
            }
        })();
        started.push({ job, state, done });
    }
    if (started.length === 0) return { lease: verdict.held === 'held' ? 'held' : 'fail_open', started: [], skipped };

    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        Promise.all(started.map((s) => s.done)),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, opts.capMs ?? SCHEDULER_STAMP_CAP_MS); timer.unref?.(); }),
    ]);
    if (timer) clearTimeout(timer);

    const rows = started.map(({ job, state }) => {
        if (state.settledMs !== null) {
            state.stamp = 'released';
            return releasedRow(job.name, state, state.settledMs);
        }
        state.stamp = 'running';
        return runningRow(job.name, state, job.holdSeconds);
    });
    const written = (async () => {
        try {
            const { error } = await supabase.from('cron_locks').upsert(rows, { onConflict: 'job_name' });
            if (error) throw error;
        } catch (e) {
            log.warn('scheduler: the minute\'s stamp could not be written (the strip keeps the last one)', { jobs: rows.length, err: e });
        }
    })();
    for (const s of started) s.state.written = written;
    await written;
    return { lease: verdict.held === 'held' ? 'held' : 'fail_open', started: started.map((s) => s.job.name), skipped };
}

/**
 * The shutdown (server.ts gracefulShutdown): the scheduler stops FIRST (no later minute starts anything, a renewal in flight is waited
 * for), THEN its lease goes back, so the next process takes it on its first minute. A run still going here goes on until the exit, and
 * the next leader may start the same job meanwhile: each job's writes are claim-first. Never throws.
 */
export async function stopSchedulerAndRelease(): Promise<void> {
    schedulerStopped = true;
    try {
        await schedulerRenewal;
    } catch {
        // holdCronLeaseVerdict never throws; nothing to do.
    }
    await releaseCronLease(SCHEDULER_LEASE);
}

/** Tests only: a fresh scheduler (no runs remembered, not stopped). */
export function _resetSchedulerForTests(): void {
    _resetMinuteHoldForTests();
    schedulerRuns.clear();
    schedulerStopped = false;
    schedulerRenewal = null;
}

/**
 * Who holds `jobName`'s lease now: `this` worker, an `other`, or `none` (no row, or it ran out). Throws on a read that failed: a
 * holder that could not be read is never "none".
 */
export async function cronLeaseHolder(jobName: string, nowMs: number = Date.now()): Promise<'this' | 'other' | 'none'> {
    const { data, error } = await supabase.from('cron_locks')
        .select('worker_id')
        .eq('job_name', jobName)
        .gt('locked_until', new Date(nowMs).toISOString())
        .maybeSingle();
    if (error) throw error;
    const holder = (data as { worker_id?: unknown } | null)?.worker_id;
    if (holder === undefined || holder === null) return 'none';
    return holder === WORKER_ID ? 'this' : 'other';
}

/** Gives a held lease back at once (a deploy's shutdown), so the next process takes it on its first tick. Never throws. */
export async function releaseCronLease(jobName: string): Promise<void> {
    try {
        const { error } = await supabase.rpc('release_cron_lock', { p_job_name: jobName, p_worker_id: WORKER_ID });
        if (error) throw error;
    } catch (e) {
        log.warn('held lease release failed (it expires on its own)', { jobName, err: e });
    }
}

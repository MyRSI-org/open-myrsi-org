// The in-process cron schedule, in one place. server.ts schedules each job from
// this table and takes its lease hold from it; the operator health strip
// (lib/db/platform.ts projectSystemHealth) reads the cadence to decide whether a
// job's last run is overdue. Because both sides read the SAME row, the strip cannot
// drift from the scheduler: a job added here is scheduled AND monitored, and a job
// re-timed here is re-timed on both.
//
// Dependency-free on purpose — the projector is pure and the client may import the
// names for labels, so nothing here may touch supabase, os or the logger.

export interface CronJobSpec {
    /** node-cron expression. */
    schedule: string;
    /** Seconds between ticks — the heartbeat the health strip expects. */
    intervalSeconds: number;
    /**
     * Lease hold, a little under the interval so a crashed holder cannot lock the job
     * out beyond one tick (the two dailies hold for their expected run length instead).
     */
    holdSeconds: number;
    /** Operator-facing name for the health strip. */
    label: string;
    /**
     * A lease HELD across ticks (lib/cronLock.ts holdCronLease) rather than taken for one run: renewed every tick, so its hold is
     * deliberately longer than the interval, and a late tick does not drop what it covers. The Discord gateway's and the scheduler's.
     */
    heldLease?: true;
}

const MINUTE = 60;
const DAY = 86_400;
const WEEK = 7 * DAY;

export const CRON_JOBS = {
    // The body is expireShifts — it records shifts whose clock ran out and mirrors the legacy flag. It no longer switches anyone
    // off for a quiet heartbeat (that is the read-time `quiet` bucket now). The KEY stays `duty_cleanup`: the health strip, the
    // lease rows and the scheduler tests all know it by name. 16.0.6 perf: the job ticks every minute for the watch tick; the
    // expiry itself, and the watch tick's stale gaps read, are backstops run once per five minutes inside it
    // (lib/cronBackstop.ts).
    duty_cleanup:     { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 50,   label: 'Duty shift expiry' },
    op_reminders:     { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 50,   label: 'Operation reminders' },
    platform_daily:   { schedule: '10 3 * * *',   intervalSeconds: DAY,         holdSeconds: 280,  label: 'Daily tidy-up' },
    // Weekly, Sundays at 04:30 UTC: an upload nothing references goes up to 6 days later than daily.
    org_media_gc:     { schedule: '30 4 * * 0',   intervalSeconds: WEEK,        holdSeconds: 1800, label: 'Org media GC' },
    // The Government clock. Election windows, motion close times, bill stalls and order expiry
    // on one 5-minute tick; terms (the 14-day warning, recorded lapses, departed holders) hourly
    // at :20. The runner is lib/db/sweeps/government.ts; each run stops starting work 30 s
    // before its hold runs out.
    government_windows: { schedule: '*/5 * * * *', intervalSeconds: 5 * MINUTE, holdSeconds: 270, label: 'Government clock' },
    government_terms:   { schedule: '20 * * * *',  intervalSeconds: 60 * MINUTE, holdSeconds: 3300, label: 'Government terms' },
    // Comms orders that ran out (an ask's bell row resolves `expired`) and voice leases nobody renewed,
    // every minute. The body is lib/db/sweeps/comms.ts — claim-first, because the lease fails open.
    comms_lapse:      { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 50,   label: 'Comms moves and leases' },
    // Booking requests nobody answered lapse (the owner's action row resolves `expired`), and cover running out is told
    // twice — 14 days out, then on the day. The body is lib/db/sweeps/fleet.ts — claim-first, because the lease fails
    // open.
    fleet_clock:      { schedule: '*/5 * * * *',  intervalSeconds: 5 * MINUTE,  holdSeconds: 270,  label: 'Fleet requests, cover, loans and claims' },
    // Intelligence. Every five minutes, bulletins whose window ended are FILED, never deleted (this replaces v15's
    // bulletin_cleanup, which deleted them), and stale subjects are recomputed; nightly at 03:40, assessment rows whose path
    // stepped are refreshed (each step logged), due advisory reviews and bulletins that need a window become owed work, and
    // tasks past their window close. The bodies are lib/db/sweeps/intel.ts, claim-first, because the lease fails open.
    intel_tick:       { schedule: '*/5 * * * *',  intervalSeconds: 5 * MINUTE,  holdSeconds: 270,  label: 'Intelligence tick' },
    intel_nightly:    { schedule: '40 3 * * *',   intervalSeconds: DAY,         holdSeconds: 1800, label: 'Intelligence nightly' },
    // Daily at 00:15 UTC, just after the UTC day turns. Away spells past their last day are closed, and a member whose
    // spell ends tomorrow is told once (claim-first on notified_at, because the lease fails open). The body is
    // lib/db/sweeps/personnel.ts.
    personnel_away:   { schedule: '15 0 * * *',   intervalSeconds: DAY,         holdSeconds: 600,  label: 'Away ends tomorrow' },
    // Daily at 00:25 UTC, after personnel_away. A ban-appeal case whose ban ended is closed (system:expired). The body
    // is lib/db/sweeps/peopleOps.ts, claim-first, because the lease fails open.
    people_ops_daily: { schedule: '25 0 * * *',   intervalSeconds: DAY,         holdSeconds: 600,  label: 'People Ops daily' },
    // Every five minutes, a dated run starting within two hours reminds its roster and its instructors once, never
    // late. The body is lib/db/academy/clock.ts, claim-first on reminded_at, because the lease fails open.
    academy_clock:    { schedule: '*/5 * * * *',  intervalSeconds: 5 * MINUTE,  holdSeconds: 270,  label: 'Academy reminders' },
    // Every minute, each partner's operations, intelligence and card when they are due. The body is lib/link/engine.ts; it starts nothing
    // after 24 seconds, and one call takes 25 at the most.
    alliance_sync:    { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 50,   label: 'Partner sync' },
    // Every 15 minutes, per org with Marketplace on, a listing expiring within a day is warned once and one past its
    // expiry expires (its offers resolved); in every org, offers a listing no longer reaches are withdrawn and cancelled
    // stages still unwinding are retried; then the orphaned contracts are dropped. The body is
    // lib/db/marketplace/clock.ts, claim-first, because the lease fails open.
    marketplace_clock: { schedule: '*/15 * * * *', intervalSeconds: 15 * MINUTE, holdSeconds: 870, label: 'Marketplace expiry, reach and unwinding' },
    // Every 30 minutes, per org with Intelligence on, each partner feed not blocked by its tier is pulled once, claim-first on
    // pull_claimed_at (ten minutes), because the lease fails open. The hold stays 14 minutes, so a run is as long as it was
    // and a holder that died locks the job out for less than one tick. The body is lib/db/sweeps/federation.ts.
    federation_pull:  { schedule: '*/30 * * * *', intervalSeconds: 30 * MINUTE, holdSeconds: 840,  label: 'Partner feed pulls' },
    // Every five minutes, a member whose quiet hours ended (or who turned them off) gets one summary push of the held notices
    // still unread; holds past 48 h go without one. The body is lib/db/notificationHolds.ts, claim-first (DELETE ...
    // RETURNING), because the lease fails open.
    quiet_hours_release: { schedule: '*/5 * * * *', intervalSeconds: 5 * MINUTE, holdSeconds: 270, label: 'Quiet hours release' },
    // Every five minutes, per org with an open access ask, each ask asks the gate's own question: held now by any route →
    // granted (the member told); the module off or the key off the list → closed; the member gone → their asks deleted; a copy
    // whose holder can no longer give resolved; an ask with no open copy owed again. A read that fails leaves the ask open. The
    // body is lib/db/accessAsks.ts runAccessAsksClock, claim-first on the ask's status, because the lease fails open.
    access_asks: { schedule: '*/5 * * * *', intervalSeconds: 5 * MINUTE, holdSeconds: 270, label: 'Access asks' },
    // Nightly at 04:00 UTC, per org with Finances on, every treasury account's stored balance is checked against its ledger
    // in pages of 500 (041's finance_drift_check claims a new fault once, so two runs tell once). The body is
    // lib/db/sweeps/financeDrift.ts; it stops starting work 30 s before its hold runs out.
    finance_drift:    { schedule: '0 4 * * *',    intervalSeconds: DAY,         holdSeconds: 1800, label: 'Treasury drift check' },
    // Hourly at :35, per org with Operations on, at most 50 series a tick, each keeps 8 instances made ahead by the clock of its
    // zone. The body is lib/db/sweeps/operationSeriesFill.ts, claim-first on next_make_at and keyed on (series, seq), because the
    // lease fails open.
    operation_series_fill: { schedule: '35 * * * *', intervalSeconds: 60 * MINUTE, holdSeconds: 3300, label: 'Repeating operations' },
    // Daily at 05:20 UTC, after the plan's 02:00 to 05:00 window, a report's picture 90 days after the report closed is
    // deleted, its words kept and a frame_deleted event written. The body is lib/db/sweeps/supportFrames.ts, claim-first on
    // frame_path, because the lease fails open; an object a failed remove leaves is the media GC's.
    support_frames:   { schedule: '20 5 * * *',   intervalSeconds: DAY,         holdSeconds: 1800, label: 'Report pictures past 90 days' },
    // 16.0.6 perf: the one lease every job above that ticks more than once an hour runs under (SCHEDULER_JOB_NAMES). HELD for 90 s by
    // the running server and renewed each minute (lib/cronLock.ts runSchedulerMinute): while another container holds it none of those
    // jobs runs here that minute, and a lease that cannot be read runs them anyway (fail open, as withCronLease). Each job's own row on
    // the strip is written by one combined stamp a minute, as its own take and give-back wrote it.
    scheduler:        { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 90,   label: 'Scheduler (the jobs more often than hourly)', heldLease: true },
    // Every minute, under a lease HELD for 90 s (holdCronLease, fails closed): it reconciles each org's socket with its link, the
    // platform switch and the close, stamps one heartbeat for all, marks a stale link unavailable and tells a link lost. The body is
    // lib/discordGateway/supervisor.ts.
    discord_gateway:  { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 90,   label: 'Discord gateway', heldLease: true },
    // Every minute, an operation's net session is mirrored to the org's log channel (one message a session, edited in place),
    // and once per five minutes a net session with no line for 15 minutes closes once its net is empty. The body is
    // lib/db/sweeps/commsLogMirror.ts, claim-first on closed_at and mirror_claimed_until, because the lease fails open.
    comms_log_mirror: { schedule: '* * * * *',    intervalSeconds: MINUTE,      holdSeconds: 50,   label: 'Comms log sessions and mirror' },
} as const satisfies Record<string, CronJobSpec>;

export type CronJobName = keyof typeof CRON_JOBS;

export const CRON_JOB_NAMES = Object.keys(CRON_JOBS) as CronJobName[];

/** The spec for a job name read back from the lease table, or null for a name the scheduler does not know. */
export function cronJobSpec(jobName: string): CronJobSpec | null {
    return Object.hasOwn(CRON_JOBS, jobName) ? CRON_JOBS[jobName as CronJobName] : null;
}

/**
 * The once-a-day and once-a-week jobs whose run fell inside this span, in registry order: what a maintenance close held. The
 * frequent jobs are not here: their next tick is minutes away. UTC, as every daily and weekly schedule above is written (`M H * *
 * *`, or `M H * * D` with D the weekday, 0 Sunday).
 */
export function dailyJobsFiringBetween(fromMs: number, toMs: number): CronJobName[] {
    return CRON_JOB_NAMES.filter((name) => {
        const daily = /^(\d+) (\d+) \* \* (\*|[0-6])$/.exec(CRON_JOBS[name].schedule);
        if (!daily) return false;
        const to = new Date(toMs);
        const today = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate(), Number(daily[2]), Number(daily[1]));
        if (daily[3] === '*') return (today > toMs ? today - DAY * 1000 : today) >= fromMs;
        // Weekly: its day this week at its time, or the week before when that is still ahead of the span's end.
        let lastRun = today - ((to.getUTCDay() - Number(daily[3]) + 7) % 7) * DAY * 1000;
        if (lastRun > toMs) lastRun -= WEEK * 1000;
        return lastRun >= fromMs;
    });
}

/**
 * The jobs the scheduler's lease runs: every job that ticks more than once an hour, the held leases apart. The hourly and daily jobs
 * keep a lease of their own each (withCronLease). Registry order.
 */
export const SCHEDULER_JOB_NAMES: readonly CronJobName[] = CRON_JOB_NAMES.filter((name) => {
    const spec: CronJobSpec = CRON_JOBS[name];
    return spec.heldLease !== true && spec.intervalSeconds < 3600;
});

/**
 * The minute step of a scheduler job's expression: `* * * * *` is 1, `*\/N * * * *` is N (N dividing 60, so every hour ticks alike), any
 * other shape null (tests/cronSchedulerLease.test.ts holds every scheduler job to one of the two, and to node-cron's own ticks).
 */
export function minuteStepOf(schedule: string): number | null {
    if (schedule === '* * * * *') return 1;
    const m = /^\*\/(\d+) \* \* \* \*$/.exec(schedule);
    if (!m) return null;
    const step = Number(m[1]);
    return step >= 1 && step < 60 && 60 % step === 0 ? step : null;
}

/**
 * The scheduler jobs due in the minute `at` falls in, in registry order: the ones node-cron would have fired at that minute, read in
 * the process's own clock as node-cron reads it. A job whose expression has no minute step is never due here (the test above).
 */
export function schedulerJobsDueAt(at: Date): CronJobName[] {
    const minute = at.getMinutes();
    return SCHEDULER_JOB_NAMES.filter((name) => {
        const step = minuteStepOf(CRON_JOBS[name].schedule);
        return step !== null && minute % step === 0;
    });
}

/**
 * How late a job's last run may be before the strip calls it overdue: two missed
 * ticks. One missed tick is ordinary (a lease held by another replica, a tick that
 * landed mid-deploy); two in a row is a scheduler that has stopped.
 */
export const OVERDUE_TICKS = 2;

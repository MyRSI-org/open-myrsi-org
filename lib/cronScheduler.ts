// The one place a cron job is registered (v16 Foundation 00 / 06).
//
// server.ts used to call `cron.schedule(...)` six times directly, unconditionally, at boot.
// Against a clone of production that is dangerous; `op_reminders` pushes to members and
// posts to Discord, `billing_sync` talks to Stripe. `CRON_DISABLED=1` does exactly that,
// and says so once.
//
// Every job still comes from lib/cronJobs.ts (CRON_JOBS is the registry the operator
// health strip and tests/systemHealthProjection iterate), so a job scheduled here is a job
// the platform knows about. Foundation 06 adds its jobs through this same function.

import cron from 'node-cron';
import { CRON_JOBS, SCHEDULER_JOB_NAMES, schedulerJobsDueAt, type CronJobName } from './cronJobs.js';
import { log } from './log.js';

export interface CronEnv { CRON_DISABLED?: string }

const OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);
const CANONICAL_ON = new Set(['1', 'true']);

/** True when cron is switched off for this process. Production never sets the variable at all. */
export function isCronDisabled(env: CronEnv = process.env): boolean {
    const v = (env.CRON_DISABLED || '').trim().toLowerCase();
    return !OFF_WORDS.has(v);
}

/** A value that disables cron but is not the documented `1` / `true` (worth one warning). */
function isNonCanonicalDisable(env: CronEnv): boolean {
    const v = (env.CRON_DISABLED || '').trim().toLowerCase();
    return !OFF_WORDS.has(v) && !CANONICAL_ON.has(v);
}

type Handler = () => void | Promise<void>;
type ScheduleFn = (expression: string, handler: Handler) => unknown;

interface Deps {
    schedule: ScheduleFn;
    env: CronEnv;
    warn: (msg: string, meta?: Record<string, unknown>) => void;
}

const defaultDeps: Deps = {
    schedule: (expression, handler) => cron.schedule(expression, handler),
    env: process.env,
    warn: (msg, meta) => log.warn(msg, meta),
};

let warnedDisabled = false;
/** Each job's handler as scheduled, for the catch-up after a maintenance close. */
const scheduled = new Map<string, Handler>();

/**
 * Schedule a registered job by name. Returns whatever the scheduler returns (a node-cron
 * task) or null when cron is disabled. The disabled warning is logged once per process,
 * not once per job. `deps` exists for tests; production callers pass nothing.
 */
export function scheduleJob(name: CronJobName, handler: Handler, deps: Partial<Deps> = {}): unknown {
    const d = { ...defaultDeps, ...deps };
    if (isCronDisabled(d.env)) {
        if (!warnedDisabled) {
            warnedDisabled = true;
            d.warn('cron DISABLED by CRON_DISABLED — no jobs will run in this process (clone / dev safety)', {
                job: name,
                ...(isNonCanonicalDisable(d.env) ? { note: `CRON_DISABLED="${d.env.CRON_DISABLED}" is not the documented 1/true; treated as disabled` } : {}),
            });
        }
        return null;
    }
    scheduled.set(name, handler);
    const task = d.schedule(CRON_JOBS[name].schedule, handler);
    watchMissed(name, task, d.warn);
    return task;
}

/**
 * node-cron (4.x) skips a tick its timer woke for more than a second late (a blocked event loop, a suspended host) and emits
 * `execution:missed` for it. With a listener the library's own console line is not printed, so the skip is logged here, in the
 * structured log with the job's name, instead. Only a log: the schedule, the tolerance and the job are untouched, and a task
 * that cannot be listened to (a test's fake) is left as it is.
 */
function watchMissed(name: CronJobName, task: unknown, warn: Deps['warn']): void {
    const on = (task as { on?: unknown } | null)?.on;
    if (typeof on !== 'function') return;
    on.call(task, 'execution:missed', (ctx: { date?: Date } | undefined) => {
        const at = ctx?.date instanceof Date && Number.isFinite(ctx.date.getTime()) ? ctx.date.toISOString() : null;
        warn('cron execution missed: the tick was skipped (the process was busy or asleep when it fell due)', { job: name, missedAt: at });
    });
}

/** A scheduler job's run as the minute hands it over (lib/cronLock.ts SchedulerRun; kept here so this file stays free of the database). */
export interface SchedulerDue { name: CronJobName; holdSeconds: number; run: () => Promise<void> }

/**
 * 16.0.6 perf: the jobs that tick more than once an hour, registered as ONE `* * * * *` task (the `scheduler` row) that hands each minute's
 * due jobs to `runMinute` (lib/cronLock.ts runSchedulerMinute: the close, one held lease, one stamp). `handlers` must name exactly
 * SCHEDULER_JOB_NAMES: a job missing or one too many throws at boot, so a job can never be scheduled by neither path or by both. The
 * handlers are NOT kept for the catch-up after a close (that runs daily jobs alone, each under its own lease). `now` exists for tests.
 */
export function scheduleSchedulerMinute(
    handlers: Partial<Record<CronJobName, () => Promise<void>>>,
    runMinute: (due: SchedulerDue[]) => Promise<unknown>,
    deps: Partial<Deps> & { now?: () => number } = {},
): unknown {
    const named = Object.keys(handlers).sort();
    const expected = [...SCHEDULER_JOB_NAMES].sort();
    if (named.length !== expected.length || named.some((n, i) => n !== expected[i])) {
        throw new Error(`the scheduler's jobs are ${expected.join(', ')}; the handlers given are ${named.join(', ')}`);
    }
    const now = deps.now ?? Date.now;
    return scheduleJob('scheduler', async () => {
        const due = schedulerJobsDueAt(new Date(now())).map((name) => ({ name, holdSeconds: CRON_JOBS[name].holdSeconds, run: handlers[name] as () => Promise<void> }));
        await runMinute(due);
    }, deps);
}

/**
 * The catch-up after a maintenance close, every minute (lib/cronLock.ts catchUpHeldJobs, passed in so this file stays free of the
 * database). Not a CRON_JOBS row: it holds no lease and the health strip would read it as overdue. Off with the rest under CRON_DISABLED.
 */
export function scheduleHeldJobsCatchUp(tick: (handlerOf: (name: string) => Handler | undefined) => Promise<unknown>, deps: Partial<Deps> = {}): unknown {
    const d = { ...defaultDeps, ...deps };
    if (isCronDisabled(d.env)) return null;
    return d.schedule('* * * * *', async () => {
        await tick((name) => scheduled.get(name));
    });
}

/** Test hook: forget that the disabled warning was already logged. */
export function _resetCronSchedulerForTests(): void {
    warnedDisabled = false;
    scheduled.clear();
}

import { describe, it, expect, beforeEach } from 'vitest';
import { scheduleJob, scheduleSchedulerMinute, isCronDisabled, _resetCronSchedulerForTests, type SchedulerDue } from '../lib/cronScheduler';
import { CRON_JOBS, SCHEDULER_JOB_NAMES, schedulerJobsDueAt, type CronJobName } from '../lib/cronJobs';

/** The minutes of one UTC hour a scheduler job is due at (the scheduler's own reading of its expression). */
const minutesDue = (name: CronJobName) => Array.from({ length: 60 }, (_, m) => m).filter((m) => schedulerJobsDueAt(new Date(Date.UTC(2026, 11, 16, 9, m))).includes(name));

// A dev server pointed at the production clone must be able to schedule NOTHING: op_reminders
// pushes to real members and posts to Discord, marketplace_clock settles orders. This is the one
// place a job is registered, so proving it here proves it for every job server.ts schedules.

const noWarn = () => {};

describe('cronScheduler — CRON_DISABLED', () => {
    beforeEach(() => _resetCronSchedulerForTests());

    it('isCronDisabled: unset / 0 / false / off / no mean ON; everything else (incl. a typo) means OFF — the safe direction', () => {
        expect(isCronDisabled({ CRON_DISABLED: '1' })).toBe(true);
        expect(isCronDisabled({ CRON_DISABLED: 'true' })).toBe(true);
        expect(isCronDisabled({ CRON_DISABLED: ' TRUE ' })).toBe(true);
        expect(isCronDisabled({ CRON_DISABLED: 'yes' })).toBe(true);
        expect(isCronDisabled({ CRON_DISABLED: 'on' })).toBe(true);
        expect(isCronDisabled({ CRON_DISABLED: '0' })).toBe(false);
        expect(isCronDisabled({ CRON_DISABLED: 'false' })).toBe(false);
        expect(isCronDisabled({ CRON_DISABLED: 'off' })).toBe(false);
        expect(isCronDisabled({ CRON_DISABLED: 'no' })).toBe(false);
        expect(isCronDisabled({ CRON_DISABLED: '' })).toBe(false);
        expect(isCronDisabled({})).toBe(false);
    });

    it('a non-canonical disable value still schedules nothing and says so in the one warning', () => {
        const warnings: Array<[string, Record<string, unknown> | undefined]> = [];
        const calls: string[] = [];
        const ret = scheduleJob('op_reminders', async () => {}, { env: { CRON_DISABLED: 'yes' }, schedule: (e) => { calls.push(e); return 'task'; }, warn: (m, meta) => { warnings.push([m, meta]); } });
        expect(ret).toBeNull();
        expect(calls).toEqual([]);
        expect(warnings.length).toBe(1);
        expect(String(warnings[0][1]?.note)).toContain('not the documented 1/true');
    });

    it('schedules the registered expression for the named job when cron is enabled', () => {
        const calls: Array<[string, unknown]> = [];
        const handler = async () => {};
        const ret = scheduleJob('duty_cleanup', handler, { env: {}, schedule: (e, h) => { calls.push([e, h]); return 'task'; }, warn: noWarn });
        expect(ret).toBe('task');
        expect(calls).toEqual([[CRON_JOBS.duty_cleanup.schedule, handler]]);
    });

    it('marketplace_clock is scheduled every 15 minutes (by the scheduler), its hold less than one tick', () => {
        expect(CRON_JOBS.marketplace_clock.schedule).toBe('*/15 * * * *');
        expect(minutesDue('marketplace_clock')).toEqual([0, 15, 30, 45]);
        expect(CRON_JOBS.marketplace_clock.intervalSeconds).toBe(900);
        expect(CRON_JOBS.marketplace_clock.holdSeconds).toBeLessThan(900);
    });

    it('16.0.6 perf: federation_pull is scheduled every 30 minutes (by the scheduler), its hold for less than one tick and its claim lapsing before the next', async () => {
        const { PULL_CLAIM_MINUTES, PULL_STOP_SECONDS } = await import('../lib/db/sweeps/federation');
        expect(CRON_JOBS.federation_pull.schedule).toBe('*/30 * * * *');
        expect(minutesDue('federation_pull')).toEqual([0, 30]);
        expect(CRON_JOBS.federation_pull.intervalSeconds).toBe(1800);
        expect(CRON_JOBS.federation_pull.holdSeconds).toBeLessThan(1800);
        // The run is as long as it was (14 minutes, claiming until a minute before), and a claim is free well before the next tick.
        expect(CRON_JOBS.federation_pull.holdSeconds).toBe(840);
        expect(PULL_STOP_SECONDS).toBeLessThan(CRON_JOBS.federation_pull.holdSeconds);
        expect(PULL_CLAIM_MINUTES * 60).toBeLessThan(CRON_JOBS.federation_pull.intervalSeconds);
    });

    it('16.0.6 perf: duty_cleanup and comms_log_mirror still tick every minute (their backstops run five-minutely inside)', () => {
        for (const job of ['duty_cleanup', 'comms_log_mirror'] as const) {
            expect(CRON_JOBS[job]).toMatchObject({ schedule: '* * * * *', intervalSeconds: 60, holdSeconds: 50 });
        }
    });

    it('quiet_hours_release is scheduled every 5 minutes (by the scheduler), its hold less than one tick', () => {
        expect(CRON_JOBS.quiet_hours_release.schedule).toBe('*/5 * * * *');
        expect(minutesDue('quiet_hours_release')).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
        expect(CRON_JOBS.quiet_hours_release.intervalSeconds).toBe(300);
        expect(CRON_JOBS.quiet_hours_release.holdSeconds).toBeLessThan(300);
    });

    it('finance_drift is scheduled nightly at 04:00 UTC, its lease held for 30 minutes', () => {
        const calls: string[] = [];
        expect(scheduleJob('finance_drift', async () => {}, { env: {}, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBe('task');
        expect(calls).toEqual(['0 4 * * *']);
        expect(CRON_JOBS.finance_drift.intervalSeconds).toBe(86_400);
        expect(CRON_JOBS.finance_drift.holdSeconds).toBe(1800);
    });

    it('org_media_gc is scheduled weekly, Sundays at 04:30 UTC, its lease held for 30 minutes', () => {
        const calls: string[] = [];
        expect(scheduleJob('org_media_gc', async () => {}, { env: {}, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBe('task');
        expect(calls).toEqual(['30 4 * * 0']);
        expect(CRON_JOBS.org_media_gc.intervalSeconds).toBe(7 * 86_400);
        expect(CRON_JOBS.org_media_gc.holdSeconds).toBe(1800);
    });

    it('operation_series_fill is scheduled hourly at :35, its lease held for less than one tick', () => {
        const calls: string[] = [];
        expect(scheduleJob('operation_series_fill', async () => {}, { env: {}, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBe('task');
        expect(calls).toEqual(['35 * * * *']);
        expect(CRON_JOBS.operation_series_fill.intervalSeconds).toBe(3600);
        expect(CRON_JOBS.operation_series_fill.holdSeconds).toBeLessThan(3600);
    });

    it('Bot B: discord_gateway is scheduled every minute under a lease HELD for 90 s, one of the two held leases', () => {
        const calls: string[] = [];
        expect(scheduleJob('discord_gateway', async () => {}, { env: {}, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBe('task');
        expect(calls).toEqual(['* * * * *']);
        expect(CRON_JOBS.discord_gateway).toMatchObject({ intervalSeconds: 60, holdSeconds: 90, heldLease: true });
        // 16.0.6 perf: the scheduler's lease is the other, and the gateway is never one of the scheduler's jobs (its lease fails closed).
        expect(Object.entries(CRON_JOBS).filter(([, spec]) => (spec as { heldLease?: true }).heldLease).map(([name]) => name).sort()).toEqual(['discord_gateway', 'scheduler']);
        expect(CRON_JOBS.scheduler).toMatchObject({ schedule: '* * * * *', intervalSeconds: 60, holdSeconds: 90, heldLease: true });
        expect(SCHEDULER_JOB_NAMES).not.toContain('discord_gateway');
        expect(SCHEDULER_JOB_NAMES).not.toContain('scheduler');
    });

    it('Bot B: CRON_DISABLED stops the gateway with the rest', () => {
        const calls: string[] = [];
        expect(scheduleJob('discord_gateway', async () => {}, { env: { CRON_DISABLED: '1' }, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBeNull();
        expect(calls).toEqual([]);
    });

    it('schedules NOTHING when CRON_DISABLED=1 — for every job in the registry', () => {
        const calls: string[] = [];
        for (const name of Object.keys(CRON_JOBS) as Array<keyof typeof CRON_JOBS>) {
            const ret = scheduleJob(name, async () => {}, { env: { CRON_DISABLED: '1' }, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn });
            expect(ret).toBeNull();
        }
        expect(calls).toEqual([]);
    });

    it('warns exactly once per process, not once per job', () => {
        const warnings: string[] = [];
        for (const name of ['marketplace_clock', 'op_reminders', 'platform_daily'] as const) {
            scheduleJob(name, async () => {}, { env: { CRON_DISABLED: 'true' }, schedule: () => 'task', warn: (m) => { warnings.push(m); } });
        }
        expect(warnings.length).toBe(1);
        expect(warnings[0]).toMatch(/CRON_DISABLED/);
    });

    it('a job name outside the registry is a type error at compile time and throws at runtime', () => {
        expect(() =>
            // @ts-expect-error — only CronJobName is accepted; this is the compile-time guarantee.
            scheduleJob('not_a_job', async () => {}, { env: {}, schedule: () => 'task', warn: noWarn }),
        ).toThrow();
    });
});

// A tick node-cron skips (its timer woke more than a second late) is logged through lib/log.ts with the job's name. A log only:
// the expression handed to the scheduler and the handler are exactly as before, and no option is passed.
describe('cronScheduler — a missed tick is logged', () => {
    beforeEach(() => _resetCronSchedulerForTests());

    type Listener = (ctx: { date?: Date }) => void;
    const fakeTask = () => {
        const listeners = new Map<string, Listener>();
        return { listeners, task: { on: (event: string, fn: Listener) => { listeners.set(event, fn); } } };
    };

    it('listens for execution:missed and warns with the job and the tick it skipped', () => {
        const warnings: Array<[string, Record<string, unknown> | undefined]> = [];
        const { listeners, task } = fakeTask();
        const calls: unknown[][] = [];
        const handler = async () => {};
        const ret = scheduleJob('marketplace_clock', handler, { env: {}, schedule: (...a) => { calls.push(a); return task; }, warn: (m, meta) => { warnings.push([m, meta]); } });
        expect(ret).toBe(task);
        expect(calls).toEqual([[CRON_JOBS.marketplace_clock.schedule, handler]]);
        expect([...listeners.keys()]).toEqual(['execution:missed']);
        listeners.get('execution:missed')?.({ date: new Date('2026-12-14T21:10:00.000Z') });
        expect(warnings).toEqual([[expect.stringContaining('cron execution missed'), { job: 'marketplace_clock', missedAt: '2026-12-14T21:10:00.000Z' }]]);
    });

    it('a context with no readable date still logs, with no time', () => {
        const warnings: Array<Record<string, unknown> | undefined> = [];
        const { listeners, task } = fakeTask();
        scheduleJob('duty_cleanup', async () => {}, { env: {}, schedule: () => task, warn: (_m, meta) => { warnings.push(meta); } });
        listeners.get('execution:missed')?.({});
        expect(warnings).toEqual([{ job: 'duty_cleanup', missedAt: null }]);
    });

    it('a task with nothing to listen on (a test fake) is scheduled as before', () => {
        const warnings: string[] = [];
        expect(scheduleJob('duty_cleanup', async () => {}, { env: {}, schedule: () => 'task', warn: (m) => { warnings.push(m); } })).toBe('task');
        expect(warnings).toEqual([]);
    });

    it('node-cron 4.x tasks carry the event (the listener is attached to the real thing)', async () => {
        const cron = (await import('node-cron')).default;
        const task = cron.createTask('* * * * *', () => {});
        try {
            expect(typeof task.on).toBe('function');
        } finally {
            await task.destroy();
        }
    });
});

// 16.0.6 perf: the jobs that tick more than once an hour are ONE `* * * * *` task, the `scheduler` row, which hands each minute's
// due jobs to the minute runner (lib/cronLock.ts runSchedulerMinute; tests/cronSchedulerLease.test.ts).
describe('cronScheduler — the scheduler minute', () => {
    beforeEach(() => _resetCronSchedulerForTests());

    const handlersFor = (names: readonly CronJobName[], ran: string[] = []) =>
        Object.fromEntries(names.map((n) => [n, async () => { ran.push(n); }])) as Partial<Record<CronJobName, () => Promise<void>>>;

    it('the scheduler\'s jobs are exactly the jobs that tick more than once an hour, the held leases apart', () => {
        const expected = Object.entries(CRON_JOBS)
            .filter(([, spec]) => !(spec as { heldLease?: true }).heldLease && spec.intervalSeconds < 3600)
            .map(([name]) => name);
        expect([...SCHEDULER_JOB_NAMES]).toEqual(expected);
        expect([...SCHEDULER_JOB_NAMES].sort()).toEqual(['academy_clock', 'access_asks', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup',
            'federation_pull', 'fleet_clock', 'government_windows', 'intel_tick', 'marketplace_clock', 'op_reminders', 'quiet_hours_release', 'alliance_sync'].sort());
    });

    it('registers ONE every-minute task that hands the minute\'s due jobs over, each with its own hold', async () => {
        const calls: Array<[string, () => Promise<void>]> = [];
        const handed: SchedulerDue[][] = [];
        let now = Date.UTC(2026, 11, 16, 9, 0, 0, 120);
        const ret = scheduleSchedulerMinute(handlersFor(SCHEDULER_JOB_NAMES), async (due) => { handed.push(due); }, { env: {}, schedule: (e, h) => { calls.push([e, h as () => Promise<void>]); return 'task'; }, warn: noWarn, now: () => now });
        expect(ret).toBe('task');
        expect(calls.map(([e]) => e)).toEqual(['* * * * *']);
        await calls[0][1]();
        expect(handed[0].map((d) => d.name)).toEqual([...SCHEDULER_JOB_NAMES]);
        expect(handed[0].every((d) => d.holdSeconds === CRON_JOBS[d.name].holdSeconds)).toBe(true);
        now = Date.UTC(2026, 11, 16, 9, 1, 0, 40);
        await calls[0][1]();
        expect(handed[1].map((d) => d.name).sort()).toEqual(['alliance_sync', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup', 'op_reminders']);
        now = Date.UTC(2026, 11, 16, 9, 10, 0, 0);
        await calls[0][1]();
        expect(handed[2].map((d) => d.name)).toContain('government_windows');
        expect(handed[2].map((d) => d.name)).not.toContain('marketplace_clock');
    });

    it('a job missing from the handlers, or one that is not the scheduler\'s, throws at boot (never scheduled by neither path or by both)', () => {
        const missing = SCHEDULER_JOB_NAMES.filter((n) => n !== 'marketplace_clock');
        expect(() => scheduleSchedulerMinute(handlersFor(missing), async () => undefined, { env: {}, schedule: () => 'task', warn: noWarn })).toThrow(/marketplace_clock/);
        expect(() => scheduleSchedulerMinute(handlersFor([...SCHEDULER_JOB_NAMES, 'platform_daily']), async () => undefined, { env: {}, schedule: () => 'task', warn: noWarn })).toThrow(/platform_daily/);
    });

    it('CRON_DISABLED stops the scheduler with the rest', () => {
        const calls: string[] = [];
        expect(scheduleSchedulerMinute(handlersFor(SCHEDULER_JOB_NAMES), async () => undefined, { env: { CRON_DISABLED: '1' }, schedule: (e) => { calls.push(e); return 'task'; }, warn: noWarn })).toBeNull();
        expect(calls).toEqual([]);
    });
});

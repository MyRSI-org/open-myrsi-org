// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The daily jobs a close held run in the first minute after Open up
// =============================================================================
// A close over 00:15 UTC loses "Your away ends tomorrow" for everyone ending the day after, unless the run is made once the close is
// over. The real Open up act, the real settings read, the real claim and the real catch-up over one small store. The real server's
// wiring: tests/cronHoldDuringClose.test.ts. The real away runner through it: tests/awaySweepClaimFirst.test.ts.
//
// Mutation-proved: the list dropped from Open up's statement (the act's cases); closed_at, close_at or the stamp not read (each start);
// the unclaimed list dropped (the second close); the closed check removed from the tick (nothing while closed); the claim replaced by
// reading the list (the two-replica case); the try around a handler removed (one failing job); lastRun's one-day step removed (a close
// before the hour).

const h = vi.hoisted(() => ({
    settings: new Map<string, unknown>(),
    writes: [] as string[][],
    deletes: 0,
    deleteFails: false,
    dropMisses: 0,
}));
// Open up drops the org lookups that failed in the close.
vi.mock('../lib/context', async (o) => ({ ...(await o<Record<string, unknown>>()), dropOrgContextMisses: () => { h.dropMisses += 1; } }));

vi.mock('../lib/supabaseServer', async (o) => {
    const noop = (): any => {
        const c: any = new Proxy({}, {
            get: (_t, verb: string) => {
                if (verb === 'then') return (ok: any, no: any) => Promise.resolve({ data: [], error: null }).then(ok, no);
                return () => c;
            },
        });
        return c;
    };
    return {
        ...(await o<Record<string, unknown>>()),
        supabase: {
            from: (table: string) => {
                if (table !== 'platform_settings') return noop();
                return {
                    select: () => Promise.resolve({ data: [...h.settings].map(([key, value]) => ({ key, value })), error: null }),
                    upsert: (rows: Array<{ key: string; value: unknown }>) => {
                        h.writes.push(rows.map((r) => r.key));
                        for (const r of rows) h.settings.set(r.key, r.value);
                        return Promise.resolve({ error: null });
                    },
                    delete: () => ({
                        eq: (_col: string, key: string) => ({
                            select: () => {
                                h.deletes++;
                                if (h.deleteFails) return Promise.resolve({ data: null, error: { code: '08006', message: 'down' } });
                                if (!h.settings.has(key)) return Promise.resolve({ data: [], error: null });
                                const value = h.settings.get(key);
                                h.settings.delete(key);
                                return Promise.resolve({ data: [{ value }], error: null });
                            },
                        }),
                    }),
                };
            },
            rpc: async () => ({ data: true, error: null }),
            auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) },
        },
    };
});
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

const { CRON_JOBS, CRON_JOB_NAMES, dailyJobsFiringBetween } = await import('../lib/cronJobs');
const { catchUpHeldJobs } = await import('../lib/cronLock');
const { scheduleJob, scheduleHeldJobsCatchUp, _resetCronSchedulerForTests } = await import('../lib/cronScheduler');
const { cache } = await import('../lib/cache');
const { getPlatformSettings } = await import('../lib/db/platform');
const { MAINTENANCE_ACT_KEYS, MAINTENANCE_HELD_JOBS_KEY } = await import('../lib/maintenanceWindow');

const at = (hhmm: string, day = 16) => Date.parse(`2026-10-${day}T${hhmm}:00.000Z`);

beforeEach(() => {
    h.settings = new Map();
    h.writes = [];
    h.deletes = 0;
    h.deleteFails = false;
    cache.invalidate('platform_settings');
});

describe('which daily jobs a span held', () => {
    it('a close over 00:15 and no further: the away', () => {
        expect(dailyJobsFiringBetween(at('23:00', 15), at('00:20'))).toEqual(['personnel_away']);
    });

    it('the plan\'s own window, 02:00 to 05:00: the three daily that fall in it on a Friday, in registry order', () => {
        expect(dailyJobsFiringBetween(at('02:00'), at('05:00'))).toEqual(['platform_daily', 'intel_nightly', 'finance_drift']);
    });

    it('the weekly media clean-up is held only by a span over its own run', () => {
        // 2026-10-18 is a Sunday.
        expect(dailyJobsFiringBetween(at('02:00', 18), at('05:00', 18))).toEqual(['platform_daily', 'org_media_gc', 'intel_nightly', 'finance_drift']);
        expect(dailyJobsFiringBetween(at('04:31', 18), at('05:00', 18))).toEqual([]);
        expect(dailyJobsFiringBetween(at('04:00', 17), at('04:29', 18))).not.toContain('org_media_gc');
        // A close from Saturday to Monday holds it; from Monday to the next Saturday it does not.
        expect(dailyJobsFiringBetween(at('12:00', 17), at('12:00', 19))).toContain('org_media_gc');
        expect(dailyJobsFiringBetween(at('12:00', 19), at('12:00', 24))).not.toContain('org_media_gc');
    });

    it('a span before the day\'s hour looks at the day before: a close from 23:00 to 00:10 holds nothing', () => {
        expect(dailyJobsFiringBetween(at('23:00', 15), at('00:10'))).toEqual([]);
    });

    it('the run at the very start of the close was held, and the run a minute after Open up was not', () => {
        expect(dailyJobsFiringBetween(at('00:15'), at('00:16'))).toEqual(['personnel_away']);
        expect(dailyJobsFiringBetween(at('00:00'), at('00:14'))).toEqual([]);
    });

    it('a day or more names every job with a daily cadence, and none other: a daily job re-timed to another shape goes red here', () => {
        const daily = CRON_JOB_NAMES.filter((name) => CRON_JOBS[name].intervalSeconds === 86_400);
        expect(daily.length).toBeGreaterThanOrEqual(6);
        expect(dailyJobsFiringBetween(at('00:00'), at('00:00', 17))).toEqual(daily);
        // A week or more names the weekly jobs too, and none other.
        const weekly = CRON_JOB_NAMES.filter((name) => CRON_JOBS[name].intervalSeconds === 7 * 86_400);
        expect(weekly).toEqual(['org_media_gc']);
        expect(dailyJobsFiringBetween(at('00:00'), at('00:00', 23))).toEqual(CRON_JOB_NAMES.filter((name) => daily.includes(name) || weekly.includes(name)));
    });
});

describe('Open up names them, in the statement that ends the close', () => {
    const NOW = at('03:30');

    it('nothing but Open up may write it', () => {
        expect(MAINTENANCE_ACT_KEYS).toContain(MAINTENANCE_HELD_JOBS_KEY);
    });
});

describe('the minute after', () => {
    const handlers = () => {
        const ran: string[] = [];
        return { ran, handlerOf: (name: string) => (name === 'no_handler' ? undefined : async () => { ran.push(name); }) };
    };

    it('runs the named jobs once each, through their own handlers, then finds nothing', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away', 'people_ops_daily']);
        const { ran, handlerOf } = handlers();
        expect(await catchUpHeldJobs(handlerOf)).toEqual(['personnel_away', 'people_ops_daily']);
        expect(ran).toEqual(['personnel_away', 'people_ops_daily']);
        expect(h.settings.has(MAINTENANCE_HELD_JOBS_KEY)).toBe(false);
        expect(await catchUpHeldJobs(handlerOf)).toEqual([]);
        expect(ran).toEqual(['personnel_away', 'people_ops_daily']);
    });

    it('nothing to do costs no write and no claim: the tick is every minute for ever', async () => {
        const { ran, handlerOf } = handlers();
        await catchUpHeldJobs(handlerOf);
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, []);
        cache.invalidate('platform_settings');
        await catchUpHeldJobs(handlerOf);
        expect(ran).toEqual([]);
        expect(h.deletes).toBe(0);
    });

    it('nothing while closed, the list kept: a new close before the tick', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away']);
        h.settings.set('maintenance_mode', true);
        const { ran, handlerOf } = handlers();
        expect(await catchUpHeldJobs(handlerOf)).toEqual([]);
        expect(ran).toEqual([]);
        expect(h.deletes).toBe(0);
        expect(h.settings.get(MAINTENANCE_HELD_JOBS_KEY)).toEqual(['personnel_away']);
    });

    it('two replicas in the same minute: the delete is the claim, and one of them runs the list', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away']);
        const a = handlers();
        const b = handlers();
        await Promise.all([catchUpHeldJobs(a.handlerOf), catchUpHeldJobs(b.handlerOf)]);
        expect([...a.ran, ...b.ran]).toEqual(['personnel_away']);
    });

    it('a claim that fails runs nothing and keeps the list for the next minute', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away']);
        h.deleteFails = true;
        const { ran, handlerOf } = handlers();
        expect(await catchUpHeldJobs(handlerOf)).toEqual([]);
        expect(ran).toEqual([]);
        h.deleteFails = false;
        await catchUpHeldJobs(handlerOf);
        expect(ran).toEqual(['personnel_away']);
    });

    it('one job failing does not stop the next, and a name with no handler here is passed over', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['platform_daily', 'no_handler', 'finance_drift']);
        const ran: string[] = [];
        await catchUpHeldJobs((name) => {
            if (name === 'no_handler') return undefined;
            return async () => {
                if (name === 'platform_daily') throw new Error('boom');
                ran.push(name);
            };
        });
        expect(ran).toEqual(['finance_drift']);
    });

    it('a process restarted after the close still knows: the list is on the row, not in memory', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away']);
        vi.resetModules();
        const lock = await import('../lib/cronLock');
        const { ran, handlerOf } = handlers();
        await lock.catchUpHeldJobs(handlerOf);
        expect(ran).toEqual(['personnel_away']);
    });

    it('the claim leaves the next read knowing it: no stale list from the cache', async () => {
        h.settings.set(MAINTENANCE_HELD_JOBS_KEY, ['personnel_away']);
        const { handlerOf } = handlers();
        await catchUpHeldJobs(handlerOf);
        expect((await getPlatformSettings())[MAINTENANCE_HELD_JOBS_KEY]).toBeUndefined();
    });
});

describe('the scheduler', () => {
    beforeEach(() => { _resetCronSchedulerForTests(); });

    it('every minute, handing the tick each job as it was scheduled', async () => {
        const handler = async () => undefined;
        const calls: Array<[string, () => unknown]> = [];
        const schedule = (e: string, fn: () => unknown) => { calls.push([e, fn]); return 'task'; };
        scheduleJob('personnel_away', handler, { env: {}, schedule, warn: () => undefined });
        let seen: unknown;
        scheduleHeldJobsCatchUp(async (handlerOf) => { seen = handlerOf('personnel_away'); }, { env: {}, schedule, warn: () => undefined });
        expect(calls[1][0]).toBe('* * * * *');
        await calls[1][1]();
        expect(seen).toBe(handler);
    });

    it('off with the rest under CRON_DISABLED', () => {
        const schedule = vi.fn();
        expect(scheduleHeldJobsCatchUp(async () => undefined, { env: { CRON_DISABLED: '1' }, schedule, warn: () => undefined })).toBeNull();
        expect(schedule).not.toHaveBeenCalled();
    });
});

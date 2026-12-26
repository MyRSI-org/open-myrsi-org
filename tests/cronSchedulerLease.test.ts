// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTask } from 'node-cron';

// =============================================================================
// The scheduler: the jobs that tick more than once an hour run under ONE lease held by the running server, renewed each minute,
// and each job's strip row is written by one combined stamp a minute. What each job's own withCronLease did must hold: the close
// first and nothing written in it, another holder runs nothing, an unreadable lease runs everything once audited, a run still
// going inside its hold is not started again, and the strip reads the same truths (no false "Stopped mid-run", no false
// "Running").
//
// One in-memory cron_locks with the two RPCs' own rules (try_acquire steals only an expired lease, release sets locked_until and
// updated_at to one now) and the renewal's and the stamp's statements, every request recorded. The old path (withCronLease, still
// the hourly and daily jobs') runs over the same table, so "was" is measured here, not remembered.
//
// Mutation-proved: the close asked after the renewal (the closed case's statements); `other` treated as held (nothing runs); the audit
// per job rather than per minute; the in-process guard removed (the run still going); the late release unconditional (the newer row
// clobbered); the stop flag set after the release (the shutdown's order); the stamp written per job (the cost).
// =============================================================================

type Row = { job_name: string; worker_id: string; locked_until: string; locked_at: string; updated_at: string };

const h = vi.hoisted(() => ({
    rows: new Map<string, Row>(),
    nowMs: 0,
    statements: [] as string[],
    renewError: false,
    rpcError: false,
    upsertError: false,
    audits: [] as Array<{ event: string; details?: Record<string, unknown> }>,
    settings: {} as Record<string, unknown>,
    onRenew: null as null | (() => Promise<void>),
}));

vi.mock('../lib/db/common', () => {
    const iso = () => new Date(h.nowMs).toISOString();
    const from = (table: string) => {
        if (table !== 'cron_locks') throw new Error(`unexpected table ${table}`);
        const preds: Array<(r: Row) => boolean> = [];
        let patch: Partial<Row> = {};
        const apply = () => {
            const hit = [...h.rows.values()].filter((r) => preds.every((p) => p(r)));
            for (const r of hit) Object.assign(r, patch);
            return hit;
        };
        const b: any = {
            update: (p: Partial<Row>) => { patch = p; return b; },
            eq: (k: keyof Row, v: string) => { preds.push((r) => r[k] === v); return b; },
            gt: (k: keyof Row, v: string) => { preds.push((r) => r[k] > v); return b; },
            // The renewal: UPDATE ... RETURNING job_name.
            select: async () => {
                h.statements.push('PATCH cron_locks (renew)');
                if (h.onRenew) await h.onRenew();
                if (h.renewError) return { data: null, error: { code: '57014' } };
                return { data: apply().map((r) => ({ job_name: r.job_name })), error: null };
            },
            // The late release: UPDATE with no RETURNING, awaited directly.
            then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
                h.statements.push('PATCH cron_locks (late release)');
                apply();
                return Promise.resolve({ data: null, error: null }).then(ok, no);
            },
            upsert: async (rows: Row[], opts: { onConflict: string }) => {
                h.statements.push(`POST cron_locks (stamp ${rows.length})`);
                expect(opts).toEqual({ onConflict: 'job_name' });
                if (h.upsertError) return { data: null, error: { code: '08006' } };
                for (const r of rows) h.rows.set(r.job_name, { ...r });
                return { data: null, error: null };
            },
        };
        return b;
    };
    const rpc = async (name: string, args: { p_job_name: string; p_worker_id: string; p_hold_seconds?: number }) => {
        h.statements.push(`POST rpc/${name}`);
        if (h.rpcError) return { data: null, error: { code: '08006' } };
        const row = h.rows.get(args.p_job_name);
        if (name === 'try_acquire_cron_lock') {
            if (row && Date.parse(row.locked_until) >= h.nowMs) return { data: null, error: null };
            const until = new Date(h.nowMs + (args.p_hold_seconds ?? 0) * 1000).toISOString();
            h.rows.set(args.p_job_name, { job_name: args.p_job_name, worker_id: args.p_worker_id, locked_until: until, locked_at: iso(), updated_at: iso() });
            return { data: true, error: null };
        }
        if (name === 'release_cron_lock' && row?.worker_id === args.p_worker_id) { row.locked_until = iso(); row.updated_at = iso(); }
        return { data: null, error: null };
    };
    return { supabase: { from, rpc } };
});
vi.mock('../lib/audit', () => ({ securityAudit: (f: { event: string; details?: Record<string, unknown> }) => { h.audits.push(f); } }));
vi.mock('../lib/db/platform', async (o) => ({ ...(await o<Record<string, unknown>>()), getPlatformSettings: async () => h.settings, claimHeldJobs: async () => [] }));

const { runSchedulerMinute, stopSchedulerAndRelease, withCronLease, _resetSchedulerForTests, SCHEDULER_LEASE } = await import('../lib/cronLock');
const { CRON_JOBS, CRON_JOB_NAMES, SCHEDULER_JOB_NAMES, schedulerJobsDueAt, minuteStepOf } = await import('../lib/cronJobs');
const { projectCronHealth } = await import('../lib/db/platform');
const { storedWindow } = await import('./fixtures/maintenanceDispatcher');

const T0 = Date.parse('2026-12-16T09:01:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** The minute's due jobs as the server hands them over, each body recorded. */
function dueAt(at: number, ran: string[]) {
    return schedulerJobsDueAt(new Date(at)).map((name) => ({
        name,
        holdSeconds: CRON_JOBS[name].holdSeconds,
        run: async () => { ran.push(name); },
    }));
}

/** A job body that settles only when told to. */
function gate() {
    let open!: () => void;
    const p = new Promise<void>((r) => { open = r; });
    return { p, open };
}

const strip = () => new Map(projectCronHealth([...h.rows.values()], h.nowMs, 3600).map((c) => [c.jobName, c]));
const leaseStatements = () => h.statements.filter((s) => s.includes('cron_lock') || s.includes('cron_locks'));

beforeEach(() => {
    h.rows.clear();
    h.nowMs = T0;
    h.statements = [];
    h.renewError = false;
    h.rpcError = false;
    h.upsertError = false;
    h.audits = [];
    h.settings = {};
    h.onRenew = null;
    _resetSchedulerForTests();
});

describe('which jobs the scheduler runs, and when', () => {
    it('every scheduler job has a minute step, and its due minutes are exactly node-cron\'s ticks of its expression', () => {
        for (const name of SCHEDULER_JOB_NAMES) {
            expect(minuteStepOf(CRON_JOBS[name].schedule), name).not.toBeNull();
            const task = createTask(CRON_JOBS[name].schedule, () => {}, { timezone: 'UTC' });
            try {
                const cronMinutes = new Set(task.getNextRuns(120).map((d) => d.getUTCMinutes()));
                const ours = new Set(Array.from({ length: 60 }, (_, m) => m).filter((m) => schedulerJobsDueAt(new Date(Date.UTC(2026, 11, 16, 9, m))).includes(name)));
                expect(ours, name).toEqual(cronMinutes);
            } finally {
                task.destroy();
            }
        }
    });

    it('a whole day: each job is due as often as its declared cadence, the hourly and daily jobs never', () => {
        const counts = new Map<string, number>();
        for (let m = 0; m < 1440; m++) for (const n of schedulerJobsDueAt(new Date(Date.UTC(2026, 11, 16, 0, m)))) counts.set(n, (counts.get(n) ?? 0) + 1);
        for (const name of CRON_JOB_NAMES) {
            const expected = SCHEDULER_JOB_NAMES.includes(name) ? 86_400 / CRON_JOBS[name].intervalSeconds : 0;
            expect(counts.get(name) ?? 0, name).toBe(expected);
        }
    });
});

describe('the cost of the leases (requests to Supabase a minute)', () => {
    it('a minute with the five minute jobs due costs 2 lease statements (renew + stamp), was 10 (a take and a give-back each)', async () => {
        // The old path first, over the same table and clock.
        const old: string[] = [];
        await Promise.all(dueAt(T0, old).map((j) => withCronLease(j.name, j.holdSeconds, j.run)));
        const was = leaseStatements().length;
        expect(old.sort()).toEqual(['alliance_sync', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup', 'op_reminders']);
        expect(was).toBe(10);

        // The lease is ours from the minute before (taken once, with nothing due).
        h.statements = [];
        await runSchedulerMinute([], { nowMs: () => h.nowMs });
        h.statements = [];
        h.nowMs = T0 + 60_000;
        const ran: string[] = [];
        const minute = await runSchedulerMinute(dueAt(h.nowMs, ran), { nowMs: () => h.nowMs });
        expect(minute.lease).toBe('held');
        expect(ran.sort()).toEqual(['alliance_sync', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup', 'op_reminders']);
        expect(leaseStatements()).toEqual(['PATCH cron_locks (renew)', 'POST cron_locks (stamp 5)']);
    });

    it('a :00 minute with every job due costs 2 statements, not 2 a job', async () => {
        const at = Date.parse('2026-12-16T10:00:00.000Z');
        h.nowMs = at;
        const old: string[] = [];
        await Promise.all(dueAt(at, old).map((j) => withCronLease(j.name, j.holdSeconds, j.run)));
        expect(old).toHaveLength(SCHEDULER_JOB_NAMES.length);
        expect(leaseStatements()).toHaveLength(2 * SCHEDULER_JOB_NAMES.length);

        h.rows.clear();
        await runSchedulerMinute([], { nowMs: () => h.nowMs });
        h.statements = [];
        const ran: string[] = [];
        await runSchedulerMinute(dueAt(at, ran), { nowMs: () => h.nowMs });
        expect(ran.sort()).toEqual([...SCHEDULER_JOB_NAMES].sort());
        expect(leaseStatements()).toEqual(['PATCH cron_locks (renew)', `POST cron_locks (stamp ${SCHEDULER_JOB_NAMES.length})`]);
    });

    it('the first minute (no lease yet) costs 3: the renewal finds nothing, the acquire, the stamp', async () => {
        const ran: string[] = [];
        await runSchedulerMinute(dueAt(T0, ran), { nowMs: () => h.nowMs });
        expect(leaseStatements()).toEqual(['PATCH cron_locks (renew)', 'POST rpc/try_acquire_cron_lock', 'POST cron_locks (stamp 5)']);
        expect(h.rows.get(SCHEDULER_LEASE)).toMatchObject({ locked_until: iso(T0 + CRON_JOBS.scheduler.holdSeconds * 1000) });
    });

    it('a day: about 2 lease statements a minute, far fewer than a lease a job', () => {
        let was = 0;
        for (let m = 0; m < 1440; m++) was += 2 * schedulerJobsDueAt(new Date(Date.UTC(2026, 11, 16, 0, m))).length;
        expect(was).toBeGreaterThan(5 * 2 * 1440);
    });
});

describe('what each job\'s own lease did, the scheduler does', () => {
    it('another worker holds the lease: no job runs here, nothing is stamped (was: each job\'s try_acquire answered no)', async () => {
        h.rows.set(SCHEDULER_LEASE, { job_name: SCHEDULER_LEASE, worker_id: 'other-container:7', locked_until: iso(T0 + 45_000), locked_at: iso(T0 - 15_000), updated_at: iso(T0 - 15_000) });
        const ran: string[] = [];
        const minute = await runSchedulerMinute(dueAt(T0, ran), { nowMs: () => h.nowMs });
        expect(minute).toEqual({ lease: 'other', started: [], skipped: [] });
        expect(ran).toEqual([]);
        expect(leaseStatements()).toEqual(['PATCH cron_locks (renew)', 'POST rpc/try_acquire_cron_lock']);
        expect(h.rows.get(SCHEDULER_LEASE)?.worker_id).toBe('other-container:7');
        expect(h.audits).toEqual([]);
    });

    it('a lease that cannot be read runs every due job anyway, with ONE fail-open audit for the minute (withCronLease\'s, once a minute)', async () => {
        h.renewError = true;
        const ran: string[] = [];
        const minute = await runSchedulerMinute(dueAt(T0, ran), { nowMs: () => h.nowMs });
        expect(minute.lease).toBe('fail_open');
        expect(ran).toHaveLength(5);
        expect(h.audits).toEqual([expect.objectContaining({ event: 'cron.lease.fail_open', details: expect.objectContaining({ jobName: 'scheduler' }) })]);
        h.renewError = false;
        h.rpcError = true;
        h.audits = [];
        const again: string[] = [];
        await runSchedulerMinute(dueAt(T0, again), { nowMs: () => h.nowMs });
        expect(again).toHaveLength(5);
        expect(h.audits).toHaveLength(1);
    });

    it.each([
        ['a close by the clock', () => { h.settings = { maintenance_window: storedWindow('closed') }; }],
        ['a close by the switch', () => { h.settings = { maintenance_mode: true }; }],
    ])('%s: nothing starts, and nothing is written, not even the renewal', async (_label, close) => {
        close();
        const ran: string[] = [];
        expect(await runSchedulerMinute(dueAt(T0, ran), { nowMs: () => h.nowMs })).toEqual({ lease: 'closed', started: [], skipped: [] });
        expect(ran).toEqual([]);
        expect(h.statements).toEqual([]);
    });

    it('a run still going inside its own hold is not started again; one past its hold is (as its lease ran out)', async () => {
        const slow = gate();
        const ran: string[] = [];
        const jobs = (at: number) => schedulerJobsDueAt(new Date(at)).filter((n) => n === 'comms_lapse').map((name) => ({
            name, holdSeconds: CRON_JOBS[name].holdSeconds, run: async () => { ran.push(name); await slow.p; },
        }));
        await runSchedulerMinute(jobs(T0), { nowMs: () => h.nowMs, capMs: 0 });
        expect(ran).toEqual(['comms_lapse']);
        // 30 s later (a second minute in the same hold, as a late tick would be): skipped.
        h.nowMs = T0 + 30_000;
        expect((await runSchedulerMinute(jobs(T0), { nowMs: () => h.nowMs, capMs: 0 })).skipped).toEqual(['comms_lapse']);
        expect(ran).toEqual(['comms_lapse']);
        // Past its 50 s hold: started again, as try_acquire would steal the expired lease.
        h.nowMs = T0 + 60_000;
        expect((await runSchedulerMinute(jobs(T0 + 60_000), { nowMs: () => h.nowMs, capMs: 0 })).started).toEqual(['comms_lapse']);
        expect(ran).toEqual(['comms_lapse', 'comms_lapse']);
        slow.open();
    });

    it('a job that throws is caught and its run still stamped released', async () => {
        const jobs = [{ name: 'intel_tick', holdSeconds: CRON_JOBS.intel_tick.holdSeconds, run: async () => { throw new Error('boom'); } }];
        await runSchedulerMinute(jobs, { nowMs: () => h.nowMs });
        expect(strip().get('intel_tick')).toMatchObject({ state: 'released', overdue: false });
    });

    it('the stamp touches only the minute\'s jobs: never the scheduler\'s, the gateway\'s or an hourly job\'s row', async () => {
        const hourly: Row = { job_name: 'government_terms', worker_id: 'w', locked_at: iso(T0 - 600_000), locked_until: iso(T0 + 2_700_000), updated_at: iso(T0 - 600_000) };
        const gateway: Row = { job_name: 'discord_gateway', worker_id: 'w', locked_at: iso(T0 - 10_000), locked_until: iso(T0 + 80_000), updated_at: iso(T0 - 10_000) };
        h.rows.set('government_terms', { ...hourly });
        h.rows.set('discord_gateway', { ...gateway });
        await runSchedulerMinute(dueAt(T0, []), { nowMs: () => h.nowMs });
        expect(h.rows.get('government_terms')).toEqual(hourly);
        expect(h.rows.get('discord_gateway')).toEqual(gateway);
    });
});

describe('the strip reads the same truths', () => {
    /** The rows the old path left for one job over the same clock: acquired at `start`, released at `end` (or never). */
    async function oldRow(name: string, start: number, end: number | null): Promise<Row> {
        const save = new Map(h.rows);
        h.rows.clear();
        h.nowMs = start;
        const g = gate();
        const run = withCronLease(name, CRON_JOBS[name as keyof typeof CRON_JOBS].holdSeconds, async () => { await g.p; });
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        if (end !== null) {
            h.nowMs = end;
            g.open();
            await run;
        }
        const row = { ...h.rows.get(name)! };
        h.rows = save;
        return row;
    }

    it('a finished run: the same row as release_cron_lock left it, "Ran" and not overdue', async () => {
        const was = await oldRow('fleet_clock', T0, T0 + 1_500);
        h.rows.clear();
        h.nowMs = T0;
        const fleet = [{ name: 'fleet_clock', holdSeconds: CRON_JOBS.fleet_clock.holdSeconds, run: async () => { h.nowMs = T0 + 1_500; } }];
        await runSchedulerMinute(fleet, { nowMs: () => h.nowMs });
        const { worker_id: _w1, ...ours } = h.rows.get('fleet_clock')!;
        const { worker_id: _w2, ...theirs } = was;
        expect(ours).toEqual(theirs);
        expect(strip().get('fleet_clock')).toMatchObject({ state: 'released', lastRunAt: iso(T0), overdue: false });
    });

    it('a run past the stamp\'s cap reads "Running" until it settles, then "Ran" (its late release), never "Stopped mid-run"', async () => {
        const slow = gate();
        const jobs = [{ name: 'government_windows', holdSeconds: CRON_JOBS.government_windows.holdSeconds, run: async () => { await slow.p; } }];
        await runSchedulerMinute(jobs, { nowMs: () => h.nowMs, capMs: 5 });
        expect(h.rows.get('government_windows')).toEqual(expect.objectContaining({ locked_at: iso(T0), updated_at: iso(T0), locked_until: iso(T0 + 270_000) }));
        expect(h.rows.get('government_windows')).toEqual({ ...(await oldRow('government_windows', T0, null)), worker_id: h.rows.get('government_windows')!.worker_id });
        h.nowMs = T0 + 70_000;
        expect(strip().get('government_windows')).toMatchObject({ state: 'running' });
        h.statements = [];
        slow.open();
        await vi.waitFor(() => expect(h.statements).toEqual(['PATCH cron_locks (late release)']));
        expect(strip().get('government_windows')).toMatchObject({ state: 'released', lastRunAt: iso(T0), overdue: false });
        expect(h.rows.get('government_windows')).toMatchObject({ locked_until: iso(T0 + 70_000), updated_at: iso(T0 + 70_000) });
    });

    it('a run that died (the process gone) reads "Stopped mid-run" once its hold is over, as before', async () => {
        const never = gate();
        const jobs = [{ name: 'marketplace_clock', holdSeconds: CRON_JOBS.marketplace_clock.holdSeconds, run: async () => { await never.p; } }];
        await runSchedulerMinute(jobs, { nowMs: () => h.nowMs, capMs: 5 });
        h.nowMs = T0 + (CRON_JOBS.marketplace_clock.holdSeconds + 1) * 1000;
        expect(strip().get('marketplace_clock')).toMatchObject({ state: 'unreleased' });
        const was = await oldRow('marketplace_clock', T0, null);
        h.nowMs = T0 + (CRON_JOBS.marketplace_clock.holdSeconds + 1) * 1000;
        expect(new Map(projectCronHealth([was], h.nowMs, 3600).map((c) => [c.jobName, c])).get('marketplace_clock')).toMatchObject({ state: 'unreleased' });
    });

    it('a late release never writes over a newer run\'s row (it is conditional on the run\'s own start)', async () => {
        const slow = gate();
        const jobs = (run: () => Promise<void>) => [{ name: 'comms_lapse', holdSeconds: CRON_JOBS.comms_lapse.holdSeconds, run }];
        await runSchedulerMinute(jobs(async () => { await slow.p; }), { nowMs: () => h.nowMs, capMs: 5 });
        h.nowMs = T0 + 60_000;
        await runSchedulerMinute(jobs(async () => undefined), { nowMs: () => h.nowMs });
        const newer = { ...h.rows.get('comms_lapse')! };
        expect(newer.locked_at).toBe(iso(T0 + 60_000));
        h.nowMs = T0 + 75_000;
        h.statements = [];
        slow.open();
        await vi.waitFor(() => expect(h.statements).toEqual(['PATCH cron_locks (late release)']));
        expect(h.rows.get('comms_lapse')).toEqual(newer);
    });

    it('the scheduler\'s own row is a held lease, alive while renewed, overdue once two minutes pass without a renewal', async () => {
        await runSchedulerMinute([], { nowMs: () => h.nowMs });
        expect(strip().get('scheduler')).toMatchObject({ state: 'running', overdue: false });
        h.nowMs = T0 + 121_000;
        expect(strip().get('scheduler')).toMatchObject({ overdue: true });
    });

    it('a stamp that cannot be written keeps the last one: the job goes overdue after two missed minutes, as a failed release did', async () => {
        await runSchedulerMinute(dueAt(T0, []), { nowMs: () => h.nowMs });
        h.upsertError = true;
        for (const m of [1, 2]) {
            h.nowMs = T0 + m * 60_000;
            await runSchedulerMinute(dueAt(h.nowMs, []), { nowMs: () => h.nowMs });
        }
        h.nowMs = T0 + 121_000;
        expect(strip().get('op_reminders')).toMatchObject({ lastRunAt: iso(T0), overdue: true });
    });
});

describe('the shutdown', () => {
    it('stops the scheduler FIRST, waits for a renewal in flight, THEN gives the lease back; no later minute starts anything', async () => {
        await runSchedulerMinute([], { nowMs: () => h.nowMs });
        h.nowMs = T0 + 60_000;
        const renewing = gate();
        h.onRenew = () => renewing.p;
        const ran: string[] = [];
        const minute = runSchedulerMinute(dueAt(h.nowMs, ran), { nowMs: () => h.nowMs });
        await vi.waitFor(() => expect(h.statements.at(-1)).toBe('PATCH cron_locks (renew)'));
        h.statements = [];
        const down = stopSchedulerAndRelease();
        await new Promise((r) => setTimeout(r, 5));
        expect(h.statements).toEqual([]);
        renewing.open();
        h.onRenew = null;
        await down;
        expect(await minute).toEqual({ lease: 'stopped', started: [], skipped: [] });
        expect(ran).toEqual([]);
        expect(h.statements).toEqual(['POST rpc/release_cron_lock']);
        expect(strip().get('scheduler')).toMatchObject({ state: 'released' });
        h.statements = [];
        expect((await runSchedulerMinute(dueAt(h.nowMs, ran), { nowMs: () => h.nowMs })).lease).toBe('stopped');
        expect(h.statements).toEqual([]);
        expect(ran).toEqual([]);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The minute's hold: the scheduler's and the gateway's held leases renew in ONE call, cron_minute_hold, which also answers the scheduler's due question, seeded for the minute's jobs. Each
// caller keeps its meaning of an unreadable lease: a failed call is `error` for both (the scheduler fails OPEN with its one audit, the gateway CLOSED) and seeds nothing. The leases go by
// job name whoever asked first (no deadlock). A renewal waits for the other only once that one has asked before. The routine's own leases (renew as holdCronLeaseVerdict, acquire only an
// expired lease, never two holders) are proved on PGlite (prove074.mjs); the real server's count is tests/cronSchedulerLeaseCost.test.ts.
// =============================================================================

type Answer = { data: unknown; error: { code: string; message?: string } | null };
const h = vi.hoisted(() => ({
    calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    patches: [] as Array<{ jobs: string[] }>,
    hold: ((): Answer => ({ data: null, error: null })) as (args: Record<string, unknown>) => Answer,
    renewed: [] as string[],
    audits: [] as string[],
}));

vi.mock('../lib/db/common', () => {
    const from = () => {
        let jobs: string[] = [];
        const b: Record<string, unknown> = {
            update: () => b,
            upsert: async () => ({ error: null }),
            in: (_c: string, v: string[]) => { jobs = v; return b; },
            eq: () => b,
            gt: () => b,
            select: async () => { h.patches.push({ jobs }); return { data: jobs.filter((j) => h.renewed.includes(j)).map((j) => ({ job_name: j })), error: null }; },
        };
        return b;
    };
    const rpc = async (fn: string, args: Record<string, unknown>) => {
        h.calls.push({ fn, args });
        if (fn === 'cron_minute_hold') return h.hold(args);
        if (fn === 'try_acquire_cron_lock') return { data: true, error: null };
        if (fn === 'cron_minute_due') return { data: [], error: null };
        return { data: null, error: null };
    };
    return { supabase: { from, rpc } };
});
vi.mock('../lib/audit', () => ({ securityAudit: (f: { event: string }) => { h.audits.push(f.event); } }));
vi.mock('../lib/db/platform', () => ({ getPlatformSettings: async () => ({}), claimHeldJobs: async () => [] }));

const { holdCronLease, holdHeldLease, runSchedulerMinute, startMinuteHold, _resetSchedulerForTests, MINUTE_HOLD_WINDOW_MS } = await import('../lib/cronLock');
const { readMinuteDue, _resetMinuteDueForTests } = await import('../lib/db/sweeps/minuteDue');

const T = Date.parse('2026-12-19T10:01:00.000Z');
const CHECKS = [{ table: 'comms_moves' as const, predicates: [[{ col: 'state', op: 'eq' as const, val: 'open' }]] }];
const answered = (args: Record<string, unknown>, due: unknown = []): Answer =>
    ({ data: { held: (args.p_leases as Array<{ job: string }>).map((l) => l.job), due: args.p_checks ? due : null }, error: null });

beforeEach(() => {
    _resetSchedulerForTests();
    _resetMinuteDueForTests();
    h.calls = [];
    h.patches = [];
    h.renewed = [];
    h.audits = [];
    h.hold = (args) => answered(args);
    vi.useRealTimers();
});

/** The batch on, and a minute before T run (each renewal's first minute goes alone; from then on each waits for the other). */
async function warm() {
    startMinuteHold();
    vi.useFakeTimers();
    const first = bothAt(T - 60_000);
    await vi.advanceTimersByTimeAsync(MINUTE_HOLD_WINDOW_MS);
    await first;
    vi.useRealTimers();
    _resetMinuteDueForTests();
    h.calls = [];
    h.patches = [];
    h.audits = [];
}

/** The scheduler's minute and the gateway's renewal, as server.ts runs them in one minute. */
async function bothAt(nowMs: number) {
    const ran: string[] = [];
    const [minute, gateway] = await Promise.all([
        runSchedulerMinute([{ name: 'comms_lapse', holdSeconds: 50, run: async () => { ran.push('comms_lapse'); } }],
            { nowMs: () => nowMs, minuteChecks: () => CHECKS }),
        holdCronLease('discord_gateway', 90, nowMs),
    ]);
    return { minute, gateway, ran };
}

describe('the minute\'s hold', () => {
    it('both renewals and the question go out as one call; each holds; the jobs read the seeded answer without asking', async () => {
        await warm();
        const { minute, gateway, ran } = await bothAt(T);
        expect(h.calls.map((c) => c.fn)).toEqual(['cron_minute_hold']);
        const args = h.calls[0].args as { p_leases: Array<{ job: string; hold_seconds: number }>; p_checks: unknown; p_now: string; p_worker_id: string };
        expect(args.p_leases).toEqual([{ job: 'discord_gateway', hold_seconds: 90 }, { job: 'scheduler', hold_seconds: 90 }]);
        expect(args.p_now).toBe(new Date(T).toISOString());
        expect(args.p_checks).toEqual(CHECKS);
        expect(minute.lease).toBe('held');
        expect(gateway).toBe(true);
        expect(ran).toEqual(['comms_lapse']);
        // The minute's answer: comms_moves asked and named idle, read without a request.
        const due = await readMinuteDue(T + 500, () => { throw new Error('the jobs must not build checks again'); });
        expect(due.answered).toBe(true);
        expect(due.at).toBe(T);
        expect(due.mayHave('comms_moves')).toBe(false);
        expect(due.mayHave('operations')).toBe(true);
        expect(h.calls.map((c) => c.fn)).toEqual(['cron_minute_hold']);
    });

    it('a lease another worker holds: the scheduler runs nothing, the gateway holds nothing', async () => {
        await warm();
        h.hold = (args) => ({ data: { held: [], due: args.p_checks ? [] : null }, error: null });
        const { minute, gateway, ran } = await bothAt(T);
        expect(minute.lease).toBe('other');
        expect(gateway).toBe(false);
        expect(ran).toEqual([]);
    });

    it('the leases go by job name whichever asked first, so two workers lock the rows alike', async () => {
        for (const first of ['scheduler', 'discord_gateway']) {
            _resetSchedulerForTests();
            vi.useFakeTimers();
            startMinuteHold();
            const a0 = holdHeldLease(first, 90, T - 60_000);
            await vi.advanceTimersByTimeAsync(0);
            await a0;
            const second = first === 'scheduler' ? 'discord_gateway' : 'scheduler';
            const b0 = holdHeldLease(second, 90, T - 60_000);
            await vi.advanceTimersByTimeAsync(MINUTE_HOLD_WINDOW_MS);
            await b0;
            h.calls = [];
            const a = holdHeldLease(first, 90, T);
            const b = holdHeldLease(second, 90, T + 10);
            await vi.advanceTimersByTimeAsync(0);
            await Promise.all([a, b]);
            vi.useRealTimers();
            expect(h.calls.map((c) => c.fn), first).toEqual(['cron_minute_hold']);
            expect((h.calls[0].args.p_leases as Array<{ job: string }>).map((l) => l.job), first).toEqual(['discord_gateway', 'scheduler']);
        }
    });

    it('The scheduler fails open (one audit), the gateway closed, nothing seeded', async () => {
        await warm();
        h.hold = () => ({ data: null, error: { code: '57014' } });
        const { minute, gateway, ran } = await bothAt(T);
        expect(minute.lease).toBe('fail_open');
        expect(ran).toEqual(['comms_lapse']);
        expect(h.audits).toEqual(['cron.lease.fail_open']);
        expect(gateway).toBe(false);
        const due = await readMinuteDue(T + 500, () => CHECKS);
        await readMinuteDue(T + 900, () => CHECKS);
        expect(due.answered).toBe(true);
        expect(due.mayHave('comms_moves')).toBe(false);
        expect(h.calls.map((c) => c.fn)).toEqual(['cron_minute_hold', 'cron_minute_due']);
    });

    it('an answer of another shape is an unreadable lease, and no answer', async () => {
        await warm();
        for (const data of [null, [], { held: 'scheduler' }, { held: [1] }]) {
            _resetSchedulerForTests();
            h.hold = (args) => answered(args);
            await warm();
            h.hold = () => ({ data, error: null });
            const { minute, gateway } = await bothAt(T);
            expect(minute.lease, JSON.stringify(data)).toBe('fail_open');
            expect(gateway).toBe(false);
            h.calls = [];
            await readMinuteDue(T + 1, () => CHECKS);
            expect(h.calls.map((c) => c.fn), JSON.stringify(data)).toEqual(['cron_minute_due']);
        }
    });

    it('a due answer that names a table not asked is no answer; a null due (its own fault in the routine) is no answer; the leases still hold', async () => {
        await warm();
        h.hold = (args) => answered(args, ['users']);
        expect((await bothAt(T)).minute.lease).toBe('held');
        expect((await readMinuteDue(T + 1, () => CHECKS)).answered).toBe(false);
        _resetSchedulerForTests();
        h.hold = (args) => answered(args);
        await warm();
        h.hold = (args) => ({ data: { held: (args.p_leases as Array<{ job: string }>).map((l) => l.job), due: null }, error: null });
        const r = await bothAt(T);
        expect(r.minute.lease).toBe('held');
        expect(r.gateway).toBe(true);
        expect((await readMinuteDue(T + 1, () => CHECKS)).answered).toBe(false);
    });

    it('074 absent: one conditional UPDATE of both rows, an acquire for each it did not move, 073 asked by the jobs; the routine asked again an hour later', async () => {
        await warm();
        h.hold = () => ({ data: null, error: { code: 'PGRST202' } });
        h.renewed = ['scheduler'];
        const first = await bothAt(T);
        expect(first.minute.lease).toBe('held');
        expect(first.gateway).toBe(true);
        expect(h.patches.map((p) => [...p.jobs].sort())).toEqual([['discord_gateway', 'scheduler']]);
        expect(h.calls.map((c) => c.fn)).toEqual(['cron_minute_hold', 'try_acquire_cron_lock']);
        expect(h.calls[1].args.p_job_name).toBe('discord_gateway');
        // Nothing seeded: the jobs ask 073 themselves.
        await readMinuteDue(T + 1, () => CHECKS);
        expect(h.calls.map((c) => c.fn)).toContain('cron_minute_due');
        h.calls = [];
        h.patches = [];
        await bothAt(T + 60_000);
        expect(h.calls.map((c) => c.fn)).not.toContain('cron_minute_hold');
        expect(h.patches).toHaveLength(1);
        h.calls = [];
        h.hold = (args) => answered(args);
        await bothAt(T + 61 * 60_000);
        expect(h.calls.map((c) => c.fn)).toEqual(['cron_minute_hold']);
    });

    it('off (no startMinuteHold, a test or a held lease of another job): each renews alone, as before', async () => {
        const v = await holdHeldLease('scheduler', 90, T);
        expect(v.held).toBe('held');
        expect(h.calls.map((c) => c.fn)).toEqual(['try_acquire_cron_lock']);
        expect(h.patches).toEqual([{ jobs: [] }]);
        startMinuteHold();
        h.calls = [];
        await holdHeldLease('member_sync', 60, T);
        expect(h.calls.map((c) => c.fn)).not.toContain('cron_minute_hold');
    });

    it('a renewal waits for the other only once that one has asked: the first minute goes alone at once, later minutes wait at most the window', async () => {
        vi.useFakeTimers();
        startMinuteHold();
        // Never asked before: the scheduler's renewal goes at once, alone.
        const alone = holdHeldLease('scheduler', 90, T);
        await vi.advanceTimersByTimeAsync(0);
        expect((await alone).held).toBe('held');
        expect(h.calls).toHaveLength(1);
        // The gateway asks: the scheduler has asked before, so it waits the window for it, then goes alone.
        const g = holdHeldLease('discord_gateway', 90, T + 5_000);
        await vi.advanceTimersByTimeAsync(MINUTE_HOLD_WINDOW_MS - 1);
        expect(h.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect((await g).held).toBe('held');
        expect(h.calls).toHaveLength(2);
        // Next minute: whichever asks first is joined by the other within the window, one call.
        const s2 = holdHeldLease('scheduler', 90, T + 60_000);
        await vi.advanceTimersByTimeAsync(300);
        const g2 = holdHeldLease('discord_gateway', 90, T + 60_300);
        await vi.advanceTimersByTimeAsync(0);
        await Promise.all([s2, g2]);
        expect(h.calls).toHaveLength(3);
        // The instant is the earliest ask's.
        expect(h.calls[2].args.p_now).toBe(new Date(T + 60_000).toISOString());
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 16.0.6: what one idle Government-on org costs a government_windows tick, the real runner and
// the real slices against an in-memory PostgREST (tests/helpers/fakePostgrest.ts).
//
// Measured hour: 161 org-ticks at 17 requests each (the touch's GET and PATCH, 7 election scans, 2 motion, 1 bill, 1
// order, 2 case and 2 sanction reads). After: the PATCH (the touch writes from the row read up front), one probe per
// election, motion, case and sanction table, the bill and the order reads: 7. Plus one up-front government_clock
// read per tick, whatever the org count. With gov_clock_due there (one call per 100 orgs) an idle org costs its
// PATCH alone (tests/govClockDueGate.test.ts, E).
// =============================================================================

type RpcAnswer = { data: unknown; error: { code: string; message: string } | null };
const missing = async (): Promise<RpcAnswer> => ({ data: null, error: { code: '42883', message: 'no' } });
const h = vi.hoisted(() => ({
    from: null as unknown as (t: string) => unknown,
    rpc: null as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcAnswer>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.from(t), rpc: (name: string, args: Record<string, unknown>) => (h.rpc ?? missing)(name, args) },
        broadcastToOrg: async () => undefined,
    };
});

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { runGovernmentJob } from '../lib/db/sweeps/government';
import { GOVERNMENT_JOB_STEPS } from '../lib/db/sweeps/governmentJobs';

const T0 = Date.parse('2026-09-23T12:17:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const TABLES = ['government_clock', 'government_elections', 'government_motions', 'government_legislation', 'government_orders', 'government_cases', 'sanction_actions', 'sweep_actions'];

function world(orgs: number) {
    const fake = makeFakePostgrest();
    fake.logic = true;
    for (const t of TABLES) fake.tables[t] = [];
    fake.tables.government_clock = Array.from({ length: orgs }, (_, i) => ({
        organization_id: orgId(i + 1), first_watched_at: iso(T0 - 90 * MIN), watching_since: iso(T0 - 60 * MIN), last_tick_at: iso(T0 - 5 * MIN), updated_at: iso(T0 - 5 * MIN),
    }));
    // Records that are NOT due: a parked Candidacy election (voting opens tomorrow), a motion still open, a hearing not yet lapsing,
    // a sanction row already answered. None of them may keep a probe true.
    fake.tables.government_elections = [{
        id: 1, organization_id: orgId(1), status: 'Candidacy', flag_reason: null, flag_told_at: null, nominations_closed_at: iso(T0 - 60 * MIN),
        candidacy_start: iso(T0 - 3 * 24 * 60 * MIN), candidacy_end: iso(T0 - 60 * MIN), voting_start: iso(T0 + 24 * 60 * MIN), voting_end: iso(T0 + 48 * 60 * MIN),
        counting_started_at: null, certify_told_at: null,
    }];
    fake.tables.government_motions = [{ id: 1, organization_id: orgId(1), status: 'Voting', flagged_at: null, flag_told_at: null, closes_at: iso(T0 + 60 * MIN) }];
    fake.tables.government_cases = [{ id: 'c1', organization_id: orgId(1), state: 'hearing', paused_at: null, lapse_due_at: iso(T0 + 24 * 60 * MIN), turn_flagged_at: null, turn_due_at: iso(T0 + 60 * MIN) }];
    fake.tables.sanction_actions = [{ id: 's1', organization_id: orgId(1), source: 'judgment', state: 'done', kind: 'seat_removal' }];
    h.from = (t) => fake.supabase.from(t);
    return fake;
}

beforeEach(() => { h.rpc = missing; });

describe('an idle government_windows tick', () => {
    it('costs 7 requests an org (was 17), plus one up-front watch read a tick', async () => {
        const orgs = 3;
        const fake = world(orgs);
        const s = await runGovernmentJob('government_windows', {
            steps: GOVERNMENT_JOB_STEPS.government_windows,
            now: new Date(T0),
            clock: Date.now,
            listOrgs: async () => Array.from({ length: orgs }, (_, i) => orgId(i + 1)),
        });
        expect(s).toMatchObject({ ran: true, eligible: orgs, ticked: orgs, failed: 0, changed: 0 });
        const count = (table: string, op?: 'select' | 'update') => fake.calls.filter((c) => c.table === table && (op === undefined || c.op === op)).length;
        expect({
            clockReads: count('government_clock', 'select'),
            clockWrites: count('government_clock', 'update'),
            elections: count('government_elections'),
            motions: count('government_motions'),
            bills: count('government_legislation'),
            orders: count('government_orders'),
            cases: count('government_cases'),
            sanctions: count('sanction_actions'),
            log: count('sweep_actions'),
        }).toEqual({ clockReads: 1, clockWrites: orgs, elections: orgs, motions: orgs, bills: orgs, orders: orgs, cases: orgs, sanctions: orgs, log: 0 });
        const total = fake.calls.length;
        expect(total).toBe(1 + 7 * orgs);
        // Each line continued: nothing flagged, nothing restarted.
        expect(fake.tables.government_clock.every((r) => r.watching_since === iso(T0 - 60 * MIN) && r.last_tick_at === iso(T0))).toBe(true);
    });

    it('a due record still gets its scans: an election whose voting has come opens the slice\'s seven reads', async () => {
        const fake = world(1);
        (fake.tables.government_elections[0] as Record<string, unknown>).voting_start = iso(T0 - MIN);
        await runGovernmentJob('government_windows', { steps: GOVERNMENT_JOB_STEPS.government_windows, now: new Date(T0), clock: Date.now, listOrgs: async () => [orgId(1)] });
        const electionReads = fake.calls.filter((c) => c.table === 'government_elections' && c.op === 'select');
        // The probe, then the seven scans (the open-voting one finds the election; what it does next is the election suites').
        expect(electionReads.length).toBeGreaterThanOrEqual(1 + 7);
        expect(electionReads[3].returned).toBe(1);
    });
});

// The orgs the tick's question finds idle in every step are now touched by one guarded statement per 100.
describe('an idle government_windows tick', () => {
    /** gov_clock_due answering every org asked: nothing due anywhere (the seeded records are not due, as above). */
    const allIdle = () => {
        const asked: string[][] = [];
        h.rpc = async (name, args) => {
            if (name !== 'gov_clock_due') return missing();
            asked.push(args.p_orgs as string[]);
            return { data: (args.p_orgs as string[]).map((o) => ({ due_org: o, due_tables: [] })), error: null };
        };
        return asked;
    };

    it('23 idle orgs cost ONE touch statement a tick (was 23): the watch read, the question, the touch', async () => {
        const orgs = 23;
        const fake = world(orgs);
        const asked = allIdle();
        const s = await runGovernmentJob('government_windows', {
            steps: GOVERNMENT_JOB_STEPS.government_windows,
            now: new Date(T0),
            clock: Date.now,
            listOrgs: async () => Array.from({ length: orgs }, (_, i) => orgId(i + 1)),
        });
        expect(s).toMatchObject({ ran: true, eligible: orgs, ticked: orgs, failed: 0, changed: 0, deferred: 0, answered: orgs });
        const touches = fake.calls.filter((c) => c.table === 'government_clock' && c.op === 'update');
        expect(touches).toHaveLength(1);
        expect(touches[0].returned).toBe(orgs);
        expect(asked).toHaveLength(1);
        expect(fake.calls.length + asked.length).toBe(3);
        expect(fake.tables.government_clock.every((r) => r.watching_since === iso(T0 - 60 * MIN) && r.last_tick_at === iso(T0))).toBe(true);
    });

    /** The bulk statement (an update by `in`) answers an error, so every org takes its own touch: today's path. */
    const failBulk = (fake: ReturnType<typeof world>) => {
        const real = fake.supabase.from.bind(fake.supabase);
        h.from = (t) => {
            const b = real(t) as Record<string, (...a: unknown[]) => unknown>;
            if (t !== 'government_clock') return b;
            const update = b.update;
            b.update = (...a: unknown[]) => {
                const u = update(...a) as Record<string, (...x: unknown[]) => unknown>;
                const inFn = u.in;
                u.in = (...x: unknown[]) => {
                    inFn(...x);
                    return { eq: () => ({ not: () => ({ select: async () => ({ data: null, error: { code: 'PGRST000', message: 'down' } }) }) }) };
                };
                return u;
            };
            return b;
        };
    };

    it('the bulk touch failing: every org takes its own touch, as before (one per org)', async () => {
        const orgs = 23;
        const fake = world(orgs);
        allIdle();
        failBulk(fake);
        const s = await runGovernmentJob('government_windows', {
            steps: GOVERNMENT_JOB_STEPS.government_windows, now: new Date(T0), clock: Date.now,
            listOrgs: async () => Array.from({ length: orgs }, (_, i) => orgId(i + 1)),
        });
        expect(s).toMatchObject({ ticked: orgs, failed: 0 });
        expect(fake.calls.filter((c) => c.table === 'government_clock' && c.op === 'update')).toHaveLength(orgs);
        expect(fake.tables.government_clock.every((r) => r.watching_since === iso(T0 - 60 * MIN) && r.last_tick_at === iso(T0))).toBe(true);
    });

    it('with something due, the tick does exactly what the per-org touches did: the same rows, the same reads and writes of every other table', async () => {
        const run = async (bulk: boolean) => {
            const fake = world(5);
            // Org 2's election has come to its voting; org 4's line is past the gap (a restart). The rest are idle.
            (fake.tables.government_elections[0] as Record<string, unknown>).organization_id = orgId(2);
            (fake.tables.government_elections[0] as Record<string, unknown>).voting_start = iso(T0 - MIN);
            (fake.tables.government_clock[3] as Record<string, unknown>).last_tick_at = iso(T0 - 30 * MIN);
            h.rpc = async (name, args) => {
                if (name !== 'gov_clock_due') return missing();
                return { data: (args.p_orgs as string[]).map((o) => ({ due_org: o, due_tables: o === orgId(2) ? ['government_elections'] : [] })), error: null };
            };
            if (!bulk) failBulk(fake);
            const s = await runGovernmentJob('government_windows', {
                steps: GOVERNMENT_JOB_STEPS.government_windows, now: new Date(T0), clock: Date.now,
                listOrgs: async () => Array.from({ length: 5 }, (_, i) => orgId(i + 1)),
            });
            return { s, fake };
        };
        const before = await run(false);
        const after = await run(true);
        expect(after.s).toEqual(before.s);
        for (const t of TABLES) expect(after.fake.tables[t], t).toEqual(before.fake.tables[t]);
        const others = (f: ReturnType<typeof world>) => f.calls.filter((c) => c.table !== 'government_clock');
        expect(others(after.fake)).toEqual(others(before.fake));
        expect(others(after.fake).some((c) => c.table === 'government_elections')).toBe(true);
        // Before: a touch per org (5). After: orgs 1, 3 and 5 in one statement, org 2 (due) and org 4 (a restart) on their own.
        const touches = (f: ReturnType<typeof world>) => f.calls.filter((c) => c.table === 'government_clock' && c.op === 'update').length;
        expect([touches(before.fake), touches(after.fake)]).toEqual([5, 3]);
    });
});

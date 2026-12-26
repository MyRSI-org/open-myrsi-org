// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// =============================================================================
// 16.0.6 (072): the Government clock asks gov_clock_due ONCE a tick which orgs hold due work, and runs a windows
// slice only where the answer says so. The question may only skip work the slice would not have done, so:
//   A. each step's `due` checks are exactly what its own probe sends (elections, motions, cases, sanctions) or what its
//      Scan filters on (bills, orders); one definition, read from the slice itself, never a copy; with every table
//      due and nothing stored, a slice reads only the tables its checks name, and with every table idle it reads
//      nothing; and the tables the slice modules name are frozen (a new one is red until someone judges whether the
//      step's checks still cover it); one call per 100 orgs; an answer it cannot trust (the routine absent, an error,
//      a throw, no list, an org twice, a table not asked) gives that org NO verdict, never "nothing due"; a step is
//      skipped only when the verdict says every one of its tables is idle; the touch always runs; E. what an idle
//      tick costs, the real runner and slices against an in-memory PostgREST and a gov_clock_due that reads the same
//      tables by an independent evaluator.
// =============================================================================

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
    from: null as unknown as (t: string) => unknown,
    rpc: null as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code: string; message: string } | null }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.from(t), rpc: (name: string, args: Record<string, unknown>) => h.rpc(name, args) },
        broadcastToOrg: async () => undefined,
    };
});

import { makeFakePostgrest, type FakePostgrest } from './helpers/fakePostgrest';
import { applyDue, dueLogic, readClockDue, CLOCK_DUE_CHUNK, GOV_CLOCK_DUE_TABLES, type DueCheck, type DueTerm, type DueVerdict } from '../lib/db/government/dueProbe';
import { ELECTION_DUE_CHECK } from '../lib/db/government/electionClock';
import { MOTION_DUE_CHECK, BILL_DUE_CHECK, ORDER_DUE_CHECK } from '../lib/db/government/govClock';
import { CASE_DUE_CHECK, SANCTION_DUE_CHECK } from '../lib/db/government/justice/clock';
import { runGovernmentJob, type GovTickStep } from '../lib/db/sweeps/government';
import { GOVERNMENT_JOB_STEPS } from '../lib/db/sweeps/governmentJobs';
import type { GovTick } from '../lib/sweeps';

const T0 = Date.parse('2026-09-23T12:17:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = iso(T0);
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = orgId(1);
const WINDOWS = GOVERNMENT_JOB_STEPS.government_windows;
const CLOCK_TABLES = ['government_clock', 'sweep_actions', ...GOV_CLOCK_DUE_TABLES];

const missing = async () => ({ data: null, error: { code: '42883', message: 'no' } });
beforeEach(() => { h.rpc = missing; });

function tickOf(over: Partial<GovTick> = {}): GovTick {
    return {
        organizationId: ORG, job: 'government_windows', nowIso: NOW, watchingSince: iso(T0 - 60 * MIN), firstWatchedAt: iso(T0 - 90 * MIN),
        deadlineMs: Date.now() + 60_000, log: () => undefined, ...over,
    };
}

function emptyWorld(): FakePostgrest {
    const fake = makeFakePostgrest();
    fake.logic = true;
    for (const t of CLOCK_TABLES) fake.tables[t] = [];
    h.from = (t) => fake.supabase.from(t);
    return fake;
}

/** The filters applyDue puts on a scan, recorded in the fake's own shape ([method, ...args]). */
function filtersOf(predicate: readonly DueTerm[]): Array<[string, ...unknown[]]> {
    const out: Array<[string, ...unknown[]]> = [];
    const rec: Record<string, (...a: unknown[]) => unknown> = {};
    for (const m of ['eq', 'in', 'is', 'not', 'lte', 'lt', 'or']) rec[m] = (...a: unknown[]) => { out.push([m, ...a]); return rec; };
    applyDue(rec, predicate);
    return out;
}

const allTables = (due: boolean): DueVerdict => new Map(GOV_CLOCK_DUE_TABLES.map((t) => [t, due]));

// ── A ────────────────────────────────────────────────────────────────────────────────────────────

describe('A. each step asks the tick exactly what its own slice reads', () => {
    it("the windows steps' checks are the slice modules' own definitions, and together name the routine's six tables", () => {
        const byStep = WINDOWS.map((s) => s.due?.(NOW) ?? null);
        expect(byStep).toEqual([
            [ELECTION_DUE_CHECK(NOW)], [MOTION_DUE_CHECK(NOW)], [BILL_DUE_CHECK(NOW)], [ORDER_DUE_CHECK(NOW)], [CASE_DUE_CHECK(NOW), SANCTION_DUE_CHECK],
        ]);
        const tables = byStep.flat().map((c) => c!.table).sort();
        expect(tables).toEqual([...GOV_CLOCK_DUE_TABLES].sort());
        // The terms job reads no due table: it is never asked about, and always runs.
        expect(GOVERNMENT_JOB_STEPS.government_terms.every((s) => s.due === undefined)).toBe(true);
    });

    it("a probing slice's probe sends exactly its check's predicates (the routine is sent the same objects)", async () => {
        for (const [k, table] of [[0, 'government_elections'], [1, 'government_motions'], [4, 'government_cases']] as const) {
            const fake = emptyWorld();
            await WINDOWS[k].run(tickOf());
            const checks = WINDOWS[k].due!(NOW);
            const probe = fake.calls.find((c) => c.table === table && c.op === 'select');
            expect(probe, table).toBeDefined();
            expect(probe!.limit).toBe(1);
            expect(probe!.filters).toEqual([['eq', 'organization_id', ORG], ['or', checks.find((c) => c.table === table)!.predicates.map(dueLogic).join(',')]]);
        }
        // The court's sanction probe, asked after its case question (nothing stored: the case probe answers idle).
        const fake = emptyWorld();
        await WINDOWS[4].run(tickOf());
        const sanction = fake.calls.find((c) => c.table === 'sanction_actions' && c.op === 'select');
        expect(sanction!.filters).toEqual([['eq', 'organization_id', ORG], ['or', SANCTION_DUE_CHECK.predicates.map(dueLogic).join(',')]]);
    });

    it("a scanning slice's check is its scan's one predicate, filter for filter (bills, orders)", async () => {
        for (const [k, table] of [[2, 'government_legislation'], [3, 'government_orders']] as const) {
            const fake = emptyWorld();
            await WINDOWS[k].run(tickOf());
            const [check] = WINDOWS[k].due!(NOW);
            expect(check.predicates).toHaveLength(1);
            const scan = fake.calls.find((c) => c.table === table && c.op === 'select');
            expect(scan!.filters).toEqual([['eq', 'organization_id', ORG], ...filtersOf(check.predicates[0])]);
        }
    });
});

// ── B ────────────────────────────────────────────────────────────────────────────────────────────

describe('B. the .from() tripwire', () => {
    it('every table due, nothing stored: each slice reads only the tables its checks name', async () => {
        for (const step of WINDOWS) {
            const fake = emptyWorld();
            await step.run(tickOf({ due: allTables(true) }));
            const read = new Set(fake.calls.map((c) => c.table));
            const named = new Set<string>(step.due!(NOW).map((c) => c.table));
            expect([...read].filter((t) => !named.has(t)), step.subject).toEqual([]);
            expect(read.size, step.subject).toBeGreaterThan(0);
        }
    });

    it('every table idle: each slice reads nothing at all (it honours the verdict itself, not only the runner)', async () => {
        for (const step of WINDOWS) {
            const fake = emptyWorld();
            expect(await step.run(tickOf({ due: allTables(false) })), step.subject).toEqual({ changed: false });
            expect(fake.calls, step.subject).toEqual([]);
        }
    });

    it("the tables the windows slices' modules read are the ones judged (a new one is red until judged)", () => {
        // Every read below sits behind a scan of a table its step's check covers: it runs only for a row that scan found.
        // A table added to one of these files is a new read: judge whether it runs on an idle org (then the step's check must
        // cover it, or the tick's question would skip real work), then add it here.
        const judged: Record<string, string[]> = {
            'lib/db/government/electionClock.ts': ['government_election_candidates', 'government_election_voter_registry', 'government_election_votes', 'government_elections'],
            'lib/db/government/govClock.ts': ['government_legislation', 'government_legislation_votes', 'government_motions', 'government_orders', 'government_position_holders', 'government_positions', 'organization_bans', 'users'],
            'lib/db/government/justice/clock.ts': ['government_cases'],
            'lib/db/government/justice/effects.ts': ['government_cases', 'government_judgments', 'government_position_holders', 'hr_applications', 'member_suspensions', 'sanction_actions', 'treasury_accounts', 'treasury_ledger_entries', 'users'],
            'lib/db/government/justice/settle.ts': ['government_elections', 'government_orders', 'government_position_holders', 'sanction_actions'],
        };
        for (const [file, tables] of Object.entries(judged)) {
            const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
            const named = [...new Set([...src.matchAll(/\.from\(\s*['"`]([a-z_]+)['"`]/g)].map((m) => m[1]))].sort();
            expect(named, file).toEqual(tables);
        }
    });
});

// ── C ────────────────────────────────────────────────────────────────────────────────────────────

describe('C. readClockDue: a verdict only from an answer it can trust', () => {
    const checks: DueCheck[] = [ORDER_DUE_CHECK(NOW), CASE_DUE_CHECK(NOW)];
    const orgs = [orgId(1), orgId(2), orgId(3)];
    const calls: Array<Record<string, unknown>> = [];
    const answer = (data: unknown, error: { code: string; message: string } | null = null) => {
        h.rpc = async (name, args) => { expect(name).toBe('gov_clock_due'); calls.push(args); return { data, error }; };
    };
    beforeEach(() => { calls.length = 0; });

    it('one call; the checks sent as given; each org answered gets every asked table, true or false', async () => {
        answer([{ due_org: orgs[0], due_tables: ['government_orders'] }, { due_org: orgs[1], due_tables: [] }, { due_org: orgs[2], due_tables: ['government_cases', 'government_orders'] }]);
        const v = await readClockDue(orgs, checks);
        expect(calls).toEqual([{ p_orgs: orgs, p_checks: checks.map((c) => ({ table: c.table, predicates: c.predicates })) }]);
        expect(JSON.parse(JSON.stringify(calls[0].p_checks))).toEqual(checks);
        expect([...v.entries()].map(([o, m]) => [o, Object.fromEntries(m)])).toEqual([
            [orgs[0], { government_orders: true, government_cases: false }],
            [orgs[1], { government_orders: false, government_cases: false }],
            [orgs[2], { government_orders: true, government_cases: true }],
        ]);
    });

    it('the routine absent (42883, PGRST202), an error, a throw or no list: no org has a verdict', async () => {
        for (const code of ['42883', 'PGRST202', '57014', 'PGRST000']) {
            answer(null, { code, message: 'x' });
            expect((await readClockDue(orgs, checks)).size, code).toBe(0);
        }
        answer({ due_org: orgs[0], due_tables: [] });
        expect((await readClockDue(orgs, checks)).size).toBe(0);
        h.rpc = async () => { throw new Error('socket'); };
        expect((await readClockDue(orgs, checks)).size).toBe(0);
    });

    it('an org left out, named twice, not asked, or answered with a table not asked has no verdict; the rest keep theirs', async () => {
        answer([
            { due_org: orgs[0], due_tables: [] },
            { due_org: orgs[1], due_tables: [] }, { due_org: orgs[1], due_tables: ['government_orders'] },
            { due_org: orgId(99), due_tables: [] },
            { due_org: orgs[2], due_tables: ['government_elections'] },
        ]);
        const v = await readClockDue(orgs, checks);
        expect([...v.keys()]).toEqual([orgs[0]]);
        answer([{ due_org: orgs[0], due_tables: 'government_orders' }, { due_org: orgs[1] }, null, 7]);
        expect((await readClockDue(orgs, checks)).size).toBe(0);
    });

    it('one call per 100 orgs; a failed chunk costs only its own orgs their verdict', async () => {
        expect(CLOCK_DUE_CHUNK).toBe(100);
        const many = Array.from({ length: 250 }, (_, i) => orgId(i + 1));
        let n = 0;
        h.rpc = async (_name, args) => {
            calls.push(args);
            n++;
            if (n === 2) return { data: null, error: { code: '57014', message: 'slow' } };
            return { data: (args.p_orgs as string[]).map((o) => ({ due_org: o, due_tables: [] })), error: null };
        };
        const v = await readClockDue(many, checks);
        expect(calls.map((c) => (c.p_orgs as string[]).length)).toEqual([100, 100, 50]);
        expect(v.size).toBe(150);
        expect(v.has(many[100])).toBe(false);
        expect(v.has(many[200])).toBe(true);
    });

    it('nothing to ask (no org, no check, a table outside the six): no call, no verdict', async () => {
        answer([]);
        expect((await readClockDue([], checks)).size).toBe(0);
        expect((await readClockDue(orgs, [])).size).toBe(0);
        expect((await readClockDue(orgs, [{ table: 'users' as never, predicates: [[{ col: 'id', op: 'not_null' }]] }])).size).toBe(0);
        expect(calls).toEqual([]);
    });
});

// ── D ────────────────────────────────────────────────────────────────────────────────────────────

describe('D. the runner skips a step only on a clear "idle" for every table it reads', () => {
    function stepsRecording(ran: string[]): GovTickStep[] {
        const mk = (subject: string, due?: GovTickStep['due']): GovTickStep => ({
            subject, due, run: async (t) => { ran.push(`${t.organizationId.slice(-1)}:${subject}`); return { changed: false }; },
        });
        return [
            mk('orders', (n) => [ORDER_DUE_CHECK(n)]),
            mk('court', (n) => [CASE_DUE_CHECK(n), SANCTION_DUE_CHECK]),
            mk('always'),
            mk('broken', () => { throw new Error('cannot build'); }),
        ];
    }
    const run = async (ran: string[], readDue: (orgs: readonly string[], checks: readonly DueCheck[]) => Promise<Map<string, DueVerdict>>, orgs = [orgId(1), orgId(2)]) => {
        const fake = emptyWorld();
        fake.tables.government_clock = orgs.map((o) => ({ organization_id: o, first_watched_at: iso(T0 - 90 * MIN), watching_since: iso(T0 - 60 * MIN), last_tick_at: iso(T0 - 5 * MIN), updated_at: iso(T0 - 5 * MIN) }));
        const s = await runGovernmentJob('government_windows', { steps: stepsRecording(ran), now: new Date(T0), clock: Date.now, listOrgs: async () => orgs, readDue });
        return { s, fake };
    };

    it('org 1 all idle: only the steps that name no check run; org 2 without a verdict runs every step; every org is touched', async () => {
        const ran: string[] = [];
        const asked: DueCheck[][] = [];
        const { s, fake } = await run(ran, async (_orgs, checks) => {
            asked.push([...checks]);
            return new Map([[orgId(1), new Map([['government_orders', false], ['government_cases', false], ['sanction_actions', false]])]]);
        });
        expect(asked).toEqual([[ORDER_DUE_CHECK(NOW), CASE_DUE_CHECK(NOW), SANCTION_DUE_CHECK]]);
        expect(ran.filter((r) => r.startsWith('1:'))).toEqual(['1:always', '1:broken']);
        expect(ran.filter((r) => r.startsWith('2:'))).toEqual(['2:orders', '2:court', '2:always', '2:broken']);
        expect(s).toMatchObject({ ticked: 2, answered: 1, failed: 0 });
        expect(fake.calls.filter((c) => c.table === 'government_clock' && c.op === 'update')).toHaveLength(2);
    });

    it('one of a step\'s tables due is enough to run it', async () => {
        const ran: string[] = [];
        await run(ran, async () => new Map([[orgId(1), new Map([['government_orders', false], ['government_cases', false], ['sanction_actions', true]])]]), [orgId(1)]);
        expect(ran).toEqual(['1:court', '1:always', '1:broken']);
    });

    it('the question throwing runs every step on every org', async () => {
        const ran: string[] = [];
        const { s } = await run(ran, async () => { throw new Error('down'); });
        expect(ran).toHaveLength(8);
        expect(s).toMatchObject({ ticked: 2, answered: 0 });
    });

    it('the terms job never asks', async () => {
        let asked = 0;
        const fake = emptyWorld();
        fake.tables.government_clock = [{ organization_id: ORG, first_watched_at: iso(T0 - 90 * MIN), watching_since: iso(T0 - 60 * MIN), last_tick_at: iso(T0 - 5 * MIN), updated_at: iso(T0 - 5 * MIN) }];
        const ran: string[] = [];
        await runGovernmentJob('government_terms', { steps: stepsRecording(ran), now: new Date(T0), clock: Date.now, listOrgs: async () => [ORG], readDue: async () => { asked++; return new Map(); } });
        expect(asked).toBe(0);
        expect(ran).toHaveLength(4);
    });
});

// ── E ────────────────────────────────────────────────────────────────────────────────────────────

/** gov_clock_due's meaning, written independently of the routine and of the fake's logic parser. */
function holds(row: Row, t: DueTerm): boolean {
    if (t.op === 'any') return t.of.some((x) => holds(row, x));
    const v = row[t.col] ?? null;
    switch (t.op) {
        case 'eq': return v !== null && String(v) === t.val;
        case 'in': return v !== null && t.val.includes(String(v));
        case 'is_null': return v === null;
        case 'not_null': return v !== null;
        case 'lte': return v !== null && Date.parse(String(v)) <= Date.parse(t.val);
        case 'lt': return v !== null && Date.parse(String(v)) < Date.parse(t.val);
    }
}

function idleWorld(orgs: number) {
    const fake = emptyWorld();
    fake.tables.government_clock = Array.from({ length: orgs }, (_, i) => ({
        organization_id: orgId(i + 1), first_watched_at: iso(T0 - 90 * MIN), watching_since: iso(T0 - 60 * MIN), last_tick_at: iso(T0 - 5 * MIN), updated_at: iso(T0 - 5 * MIN),
    }));
    // Records that are NOT due (as tests/govClockIdleTick.test.ts seeds them).
    fake.tables.government_elections = [{
        id: 1, organization_id: orgId(1), status: 'Candidacy', flag_reason: null, flag_told_at: null, nominations_closed_at: iso(T0 - 60 * MIN),
        candidacy_start: iso(T0 - 3 * 24 * 60 * MIN), candidacy_end: iso(T0 - 60 * MIN), voting_start: iso(T0 + 24 * 60 * MIN), voting_end: iso(T0 + 48 * 60 * MIN),
        counting_started_at: null, certify_told_at: null,
    }];
    fake.tables.government_motions = [{ id: 1, organization_id: orgId(1), status: 'Voting', flagged_at: null, flag_told_at: null, closes_at: iso(T0 + 60 * MIN) }];
    fake.tables.government_cases = [{ id: 'c1', organization_id: orgId(1), state: 'hearing', paused_at: null, lapse_due_at: iso(T0 + 24 * 60 * MIN), turn_flagged_at: null, turn_due_at: iso(T0 + 60 * MIN) }];
    fake.tables.sanction_actions = [{ id: 's1', organization_id: orgId(1), source: 'judgment', state: 'done', kind: 'seat_removal' }];
    const rpcCalls: Array<Record<string, unknown>> = [];
    h.rpc = async (name, args) => {
        if (name !== 'gov_clock_due') return missing();
        rpcCalls.push(args);
        const checks = args.p_checks as DueCheck[];
        return {
            data: (args.p_orgs as string[]).map((o) => ({
                due_org: o,
                due_tables: checks.filter((c) => (fake.tables[c.table] ?? []).some((r) => r.organization_id === o && c.predicates.some((p) => p.every((t) => holds(r, t))))).map((c) => c.table),
            })),
            error: null,
        };
    };
    return { fake, rpcCalls };
}

describe('E. what an idle government_windows tick costs', () => {
    const runTick = (orgs: number) => runGovernmentJob('government_windows', {
        steps: WINDOWS, now: new Date(T0), clock: Date.now, listOrgs: async () => Array.from({ length: orgs }, (_, i) => orgId(i + 1)),
    });

    it('3 idle orgs: the watch read, ONE gov_clock_due, and ONE touch for all three: 3 requests', async () => {
        const { fake, rpcCalls } = idleWorld(3);
        const s = await runTick(3);
        expect(s).toMatchObject({ ran: true, ticked: 3, changed: 0, failed: 0, answered: 3 });
        expect(fake.calls.map((c) => `${c.table}:${c.op}`)).toEqual(['government_clock:select', 'government_clock:update']);
        expect(fake.calls[1].filters).toEqual(expect.arrayContaining([['in', 'organization_id', [orgId(1), orgId(2), orgId(3)]]]));
        expect(fake.calls[1].returned).toBe(3);
        expect(rpcCalls).toHaveLength(1);
        expect(fake.calls.length + rpcCalls.length).toBe(3);
        expect(fake.tables.government_clock.every((r) => r.last_tick_at === NOW && r.watching_since === iso(T0 - 60 * MIN))).toBe(true);
    });

    it('is pasted (the routine absent): every org probes as in, 22 requests', async () => {
        const { fake } = idleWorld(3);
        h.rpc = missing;
        const s = await runTick(3);
        expect(s).toMatchObject({ ticked: 3, answered: 0, failed: 0 });
        expect(fake.calls.length).toBe(1 + 7 * 3);
    });

    it('a due election in org 2 only: its election slice runs there and nowhere else; orgs 1 and 3 are touched in bulk, org 2 on its own', async () => {
        const { fake } = idleWorld(3);
        fake.tables.government_elections.push({ ...fake.tables.government_elections[0], id: 2, organization_id: orgId(2), voting_start: iso(T0 - MIN) });
        await runTick(3);
        const touches = fake.calls.filter((c) => c.table === 'government_clock' && c.op === 'update');
        expect(touches.map((c) => c.filters.find((f) => f[1] === 'organization_id')!.slice(0, 3))).toEqual([['in', 'organization_id', [orgId(1), orgId(3)]], ['eq', 'organization_id', orgId(2)]]);
        const electionOrgs = new Set(fake.calls.filter((c) => c.table === 'government_elections' && c.op === 'select')
            .map((c) => c.filters.find((f) => f[0] === 'eq' && f[1] === 'organization_id')?.[2]));
        expect([...electionOrgs]).toEqual([orgId(2)]);
        // Read straight from the verdict: no probe, the slice's scans themselves (the one that opens voting finds it).
        expect(fake.calls.filter((c) => c.table === 'government_elections' && c.op === 'select' && c.limit === 1 && c.filters.some((f) => f[0] === 'or'))).toHaveLength(0);
        // No other slice table is read anywhere (what opening the voting reads next is the election suites').
        expect(fake.calls.filter((c) => (GOV_CLOCK_DUE_TABLES as readonly string[]).includes(c.table) && c.table !== 'government_elections')).toEqual([]);
    });

    it('250 idle orgs: three calls of the question (100 each at most), three watch reads and three touches (was 250)', async () => {
        const { fake, rpcCalls } = idleWorld(250);
        await runTick(250);
        expect(rpcCalls.map((c) => (c.p_orgs as string[]).length)).toEqual([100, 100, 50]);
        expect(fake.calls.filter((c) => c.table !== 'government_clock')).toEqual([]);
        expect(fake.calls.filter((c) => c.op === 'update').map((c) => c.returned)).toEqual([100, 100, 50]);
        expect(fake.calls.map((c) => c.op)).toEqual(['select', 'select', 'select', 'update', 'update', 'update']);
        expect(fake.tables.government_clock.every((r) => r.last_tick_at === NOW && r.watching_since === iso(T0 - 60 * MIN))).toBe(true);
    });
});

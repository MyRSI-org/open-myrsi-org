// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The minute's due question cannot drift from the scans it gates.
//
// Before its scans a minute job asks cron_minute_due once (shared by the four jobs in a minute) which tables hold anything due, and a
// scan whose table is answered idle is not read. It may only skip work the scan would not have done, so:
//   A. each due definition (lib/db/sweeps/minuteDue.ts) as filters on a scan picks the rows its `and(...)` picks, and both the rows
//      an independent evaluator picks, over every combination of the columns it reads (fakePostgrest, logic on); each one bites;
//      B. the real scans are built from exactly those definitions, at the instant asked, and the question asks exactly them (a
//      scan given a filter of its own, or a definition left out of the question, is red); the watch tick's one read IS the
//      question's duty_watches check, character for character; C. the question: one request a minute however many jobs ask,
//      names only the tables asked, never "idle" without an answer (a missing routine, logged once and asked again an hour
//      later; an error; a malformed answer; a throw: every scan runs); D. the gates: an idle table's scans are not read (a due
//      backstop answered idle is marked run), a due table's scans run exactly as with no answer at all, a table not asked is
//      never idle. The routine's own rendering of the same objects is proved on PGlite.
// =============================================================================

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
    from: null as unknown as (t: string) => unknown,
    rpc: (async () => ({ data: [], error: null })) as (fn: string, args: { p_checks: Array<{ table: string; predicates: unknown }> }) => Promise<{ data: unknown; error: { code?: string } | null }>,
    logged: [] as Array<{ level: string; msg: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, supabase: { from: (t: string) => h.from(t), rpc: (fn: string, args: never) => h.rpc(fn, args) } };
});
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const rec = (): import('../lib/log').Logger => ({
        debug: () => undefined,
        info: (msg: string) => { h.logged.push({ level: 'info', msg }); },
        warn: (msg: string) => { h.logged.push({ level: 'warn', msg }); },
        error: (msg: string) => { h.logged.push({ level: 'error', msg }); },
        child: () => rec(),
    });
    return { ...actual, log: rec() };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: () => undefined }));

import { makeFakePostgrest, type FakePostgrest } from './helpers/fakePostgrest';
import {
    applyMinuteDue, minuteDueLogic, readMinuteDue, askMinuteDue, _resetMinuteDueForTests, MINUTE_DUE_TABLES, MINUTE_DUE_MISSING_RETRY_MS,
    opReminderDue, opStartNoticeDue, shiftExpiryDue, staleGapDue, commsMoveLapseDue, voiceLeaseLapseDue, logMirrorDue, logQuietDue,
    fromPassTerms, START_NOTICE_LEAD_MS, type MinuteDuePredicate, type MinuteDueTerm, type MinuteDueCheck,
} from '../lib/db/sweeps/minuteDue';
import { minuteDueChecks } from '../lib/db/sweeps/minuteDueChecks';
import { passTree, PASSES, passRule, watchTickDue, staleGapsDue, runWatchTick } from '../lib/db/sweeps/dutyWatches';
import { runDutyCleanupMinute } from '../lib/db/sweeps/retention';
import { runCommsLapse } from '../lib/db/sweeps/comms';
import { runCommsLogMirror, MIRROR_WINDOW_MS, SESSION_QUIET_MS } from '../lib/db/sweeps/commsLogMirror';
import { sendDueOperationReminders, sendDueOperationStartNotices, START_NOTICE_LEAD_MS as REEXPORTED_LEAD } from '../api/cron_reminders';
import { OP_RADIO_ROOM_PREFIX } from '../lib/commsNets';
import { WATCH_GAP_STALE_MS } from '../lib/db/dutyWatches';
import { createBackstop } from '../lib/cronBackstop';

const T0 = Date.parse('2026-12-16T10:01:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const around = (ms: number) => [iso(ms - 1), iso(ms), iso(ms + 1)];
const PAST = iso(T0 - 24 * 60 * MIN);

/** Every combination of `cols`' values, one row each. */
function corpus(cols: Record<string, readonly unknown[]>): Row[] {
    let rows: Row[] = [{}];
    for (const [col, values] of Object.entries(cols)) rows = rows.flatMap((r) => values.map((v) => ({ ...r, [col]: v })));
    return rows.map((r, i) => ({ id: `r${String(i).padStart(5, '0')}`, ...r }));
}

/** An independent reading of a term (not the fake's, not the routine's): what Postgres answers for one row. */
function holds(row: Row, t: MinuteDueTerm): boolean {
    if (t.op === 'any') return t.of.some((x) => holds(row, x));
    const v = row[t.col];
    const there = v !== null && v !== undefined;
    switch (t.op) {
        case 'eq': return there && v === t.val;
        case 'neq': return there && v !== t.val;
        case 'is_null': return !there;
        case 'not_null': return there;
        case 'lt': return there && Date.parse(String(v)) < Date.parse(t.val);
        case 'lte': return there && Date.parse(String(v)) <= Date.parse(t.val);
        case 'gt': return there && Date.parse(String(v)) > Date.parse(t.val);
        case 'gte': return there && Date.parse(String(v)) >= Date.parse(t.val);
        case 'like': return there && t.val.endsWith('%') && !/[%_\\]/.test(t.val.slice(0, -1)) && String(v).startsWith(t.val.slice(0, -1));
    }
}

interface Def { name: string; table: string; predicate: MinuteDuePredicate; corpus: Row[] }
const DEFS: Def[] = [
    { name: 'reminders', table: 'operation_reminders', predicate: opReminderDue(T0), corpus: corpus({ remind_at: [null, ...around(T0)], sent: [null, false, true] }) },
    {
        name: 'start notices', table: 'operations', predicate: opStartNoticeDue(T0),
        corpus: corpus({
            discord_start_notice: [null, false, true], status: ['Draft', 'Scheduled', 'Active', 'Completed'], discord_start_notice_sent_at: [null, PAST],
            scheduled_start: [null, ...around(T0), ...around(T0 + START_NOTICE_LEAD_MS)],
        }),
    },
    { name: 'shift expiry', table: 'duty_shifts', predicate: shiftExpiryDue(T0), corpus: corpus({ ended_at: [null, PAST], ends_at: [null, ...around(T0)] }) },
    {
        name: 'stale gaps', table: 'notifications', predicate: staleGapsDue(T0),
        corpus: corpus({ source: ['duty_watch', 'duty'], type: ['duty_watch_gap', 'duty_watch_told'], kind: ['action', 'fyi'], resolved_at: [null, PAST], created_at: around(T0 - WATCH_GAP_STALE_MS) }),
    },
    { name: 'comms orders', table: 'comms_moves', predicate: commsMoveLapseDue(T0), corpus: corpus({ state: ['open', 'lapsed', 'answered'], expires_at: [null, ...around(T0)] }) },
    { name: 'voice leases', table: 'comms_voice_leases', predicate: voiceLeaseLapseDue(T0), corpus: corpus({ expires_at: [null, ...around(T0)] }) },
    {
        name: 'log mirror', table: 'comms_log_sessions', predicate: logMirrorDue(T0, OP_RADIO_ROOM_PREFIX, MIRROR_WINDOW_MS),
        corpus: corpus({
            net_key: [`${OP_RADIO_ROOM_PREFIX}abc`, OP_RADIO_ROOM_PREFIX, 'radio-ops', `x${OP_RADIO_ROOM_PREFIX}1`, 'OP-RADIO-1'],
            last_line_at: [null, ...around(T0 - MIRROR_WINDOW_MS), iso(T0)], mirror_claimed_until: [null, ...around(T0)],
        }),
    },
    {
        name: 'quiet sessions', table: 'comms_log_sessions', predicate: logQuietDue(T0, SESSION_QUIET_MS),
        corpus: corpus({ closed_at: [null, PAST], last_line_at: [null, ...around(T0 - SESSION_QUIET_MS), iso(T0)] }),
    },
    ...watchTickDue(T0).map((predicate, i): Def => ({
        name: `watch tick rule ${i + 1}`, table: 'duty_watches', predicate,
        corpus: corpus({
            holder_id: [null, 7], reminded_at: [null, PAST], gap_told_at: [null, PAST],
            starts_at: [...around(T0 - 15 * MIN), ...around(T0), ...around(T0 + 15 * MIN)], claimed_at: [null, ...around(T0 - 15 * MIN)], ends_at: around(T0),
        }),
    })),
];

const ids = async (q: unknown): Promise<string[]> => {
    const { data, error } = await (q as PromiseLike<{ data: Row[] | null; error: unknown }>);
    expect(error).toBeNull();
    return (data ?? []).map((r) => String(r.id)).sort();
};

describe('A. one definition, read the same way as filters, as the question\'s and(...), and by an independent evaluator', () => {
    for (const d of DEFS) {
        it(`${d.name}: the same rows each way, some and not all`, async () => {
            const fake = makeFakePostgrest(Number.MAX_SAFE_INTEGER);
            fake.logic = true;
            fake.tables[d.table] = d.corpus;
            const base = () => (fake.supabase.from(d.table) as { select: (c: string) => unknown }).select('id');
            const asFilters = await ids(applyMinuteDue(base(), d.predicate));
            const asLogic = await ids((base() as { or: (f: string) => unknown }).or(minuteDueLogic([d.predicate])));
            const byHand = d.corpus.filter((r) => d.predicate.every((t) => holds(r, t))).map((r) => String(r.id)).sort();
            expect(asFilters).toEqual(byHand);
            expect(asLogic).toEqual(byHand);
            expect(byHand.length).toBeGreaterThan(0);
            expect(byHand.length).toBeLessThan(d.corpus.length);
        });
    }

    it('every text value is quoted in the question, a boolean written bare, an empty predicate refused', () => {
        const odd: MinuteDuePredicate = [{ col: 'state', op: 'eq', val: 'a"),or(id.gt.0' }, { col: 'sent', op: 'eq', val: false }, { col: 'net_key', op: 'like', val: 'x,%' }];
        expect(minuteDueLogic([odd])).toBe('and(state.eq."a\\"),or(id.gt.0",sent.eq.false,net_key.like."x,%")');
        expect(() => minuteDueLogic([[]])).toThrow();
    });

    it('the eight tables are 073\'s closed list, and the duty watch rules convert term for term', () => {
        expect([...MINUTE_DUE_TABLES]).toEqual(['operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications']);
        expect(fromPassTerms([{ column: 'a', op: 'is', value: null }, { column: 'b', op: 'not.is', value: null }, { column: 'c', op: 'gt', value: 'x' }, { column: 'd', op: 'lte', value: 'y' }]))
            .toEqual([{ col: 'a', op: 'is_null' }, { col: 'b', op: 'not_null' }, { col: 'c', op: 'gt', val: 'x' }, { col: 'd', op: 'lte', val: 'y' }]);
        expect(() => fromPassTerms([{ column: 'a', op: 'gt', value: null }])).toThrow();
        expect(REEXPORTED_LEAD).toBe(START_NOTICE_LEAD_MS);
    });
});

// ---------------------------------------------------------------------------
// B. The real scans apply exactly the definitions, and the question asks exactly them.
// ---------------------------------------------------------------------------

/** The filters a definition puts on a read, as the fake records them. */
async function filtersOf(p: MinuteDuePredicate): Promise<Array<[string, ...unknown[]]>> {
    const fake = makeFakePostgrest();
    await (applyMinuteDue((fake.supabase.from('t') as { select: (c: string) => unknown }).select('id'), p) as PromiseLike<unknown>);
    return fake.calls[0].filters;
}

let fake: FakePostgrest;
const callsOf = (table: string, op: 'select' | 'update' | 'delete' = 'select') => fake.calls.filter((c) => c.table === table && c.op === op);

describe('B. each scan is its definition, at the instant it is handed', () => {
    beforeEach(() => {
        fake = makeFakePostgrest();
        fake.logic = true;
        h.from = (t) => fake.supabase.from(t);
    });

    it('op_reminders: the reminders read and the start notices read', async () => {
        await sendDueOperationReminders(T0);
        await sendDueOperationStartNotices(T0);
        expect(callsOf('operation_reminders')).toHaveLength(1);
        expect(callsOf('operation_reminders')[0].filters).toEqual(await filtersOf(opReminderDue(T0)));
        expect(callsOf('operations')).toHaveLength(1);
        expect(callsOf('operations')[0].filters).toEqual(await filtersOf(opStartNoticeDue(T0)));
    });

    it('comms_lapse: the orders read and the leases delete', async () => {
        await runCommsLapse(T0);
        expect(callsOf('comms_moves')[0].filters).toEqual(await filtersOf(commsMoveLapseDue(T0)));
        expect(callsOf('comms_voice_leases', 'delete')[0].filters).toEqual(await filtersOf(voiceLeaseLapseDue(T0)));
    });

    it('comms_log_mirror: the mirror\'s sessions read and the quiet sessions read', async () => {
        await runCommsLogMirror(T0);
        const reads = callsOf('comms_log_sessions');
        expect(reads).toHaveLength(2);
        expect(reads[0].filters).toEqual(await filtersOf(logMirrorDue(T0, OP_RADIO_ROOM_PREFIX, MIRROR_WINDOW_MS)));
        expect(reads[1].filters).toEqual(await filtersOf(logQuietDue(T0, SESSION_QUIET_MS)));
    });

    it('duty_cleanup: the expiry read, the watch tick\'s one read (the question\'s check, character for character), the stale gaps read', async () => {
        await runDutyCleanupMinute(new Date(T0), { expiry: createBackstop(), staleGaps: createBackstop() });
        expect(callsOf('duty_shifts')[0].filters).toEqual(await filtersOf(shiftExpiryDue(T0)));
        expect(callsOf('duty_watches')[0].filters).toEqual([['or', passTree(PASSES, T0)]]);
        expect(minuteDueLogic(watchTickDue(T0))).toBe(passTree(PASSES, T0));
        expect(watchTickDue(T0)).toEqual(PASSES.flatMap((p) => passRule(p, T0)).map(fromPassTerms));
        expect(callsOf('notifications')[0].filters).toEqual(await filtersOf(staleGapDue(iso(T0 - WATCH_GAP_STALE_MS))));
    });

    it('the question asks exactly those definitions at the same instant; a backstop\'s table only while it is due', () => {
        const due = { expiry: createBackstop(), staleGaps: createBackstop() };
        const checks = minuteDueChecks(T0, due);
        expect(checks).toEqual([
            { table: 'operation_reminders', predicates: [opReminderDue(T0)] },
            { table: 'operations', predicates: [opStartNoticeDue(T0)] },
            { table: 'duty_watches', predicates: watchTickDue(T0) },
            { table: 'comms_moves', predicates: [commsMoveLapseDue(T0)] },
            { table: 'comms_voice_leases', predicates: [voiceLeaseLapseDue(T0)] },
            { table: 'comms_log_sessions', predicates: [logMirrorDue(T0, OP_RADIO_ROOM_PREFIX, MIRROR_WINDOW_MS), logQuietDue(T0, SESSION_QUIET_MS)] },
            { table: 'duty_shifts', predicates: [shiftExpiryDue(T0)] },
            { table: 'notifications', predicates: [staleGapsDue(T0)] },
        ]);
        due.expiry.ran(T0);
        due.staleGaps.ran(T0);
        expect(minuteDueChecks(T0 + MIN, due).map((c) => c.table)).toEqual(['operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions']);
        // Within 073's bounds: at most 8 checks, 16 predicates a check, 16 terms a predicate.
        expect(checks.length).toBeLessThanOrEqual(8);
        for (const c of checks) {
            expect(c.predicates.length).toBeLessThanOrEqual(16);
            for (const p of c.predicates) expect(p.length).toBeGreaterThan(0);
            for (const p of c.predicates) expect(p.length).toBeLessThanOrEqual(16);
        }
    });
});

// ---------------------------------------------------------------------------
// C. The question.
// ---------------------------------------------------------------------------

const CHECKS = (at: number): MinuteDueCheck[] => minuteDueChecks(at, { expiry: createBackstop(), staleGaps: createBackstop() });

describe('C. one question a minute; no answer is never "idle"', () => {
    let calls: Array<{ fn: string; checks: Array<{ table: string; predicates: unknown }> }>;
    const answer = (a: { data: unknown; error: { code?: string } | null } | (() => never)) => {
        h.rpc = async (fn, args) => {
            calls.push({ fn, checks: args.p_checks });
            if (typeof a === 'function') a();
            return a as { data: unknown; error: { code?: string } | null };
        };
    };
    beforeEach(() => {
        _resetMinuteDueForTests();
        calls = [];
        h.logged = [];
    });

    it('the four jobs of a minute share one request, sent with the checks as data; the next minute asks again', async () => {
        answer({ data: ['comms_moves'], error: null });
        const [a, b, c, d] = await Promise.all([0, 400, 900, 59_000].map((dt) => readMinuteDue(T0 + dt, CHECKS)));
        expect(calls).toHaveLength(1);
        expect(calls[0].fn).toBe('cron_minute_due');
        expect(calls[0].checks).toEqual(JSON.parse(JSON.stringify(CHECKS(T0))));
        for (const x of [b, c, d]) expect(x).toBe(a);
        expect(a.at).toBe(T0);
        expect(a.answered).toBe(true);
        expect(a.mayHave('comms_moves')).toBe(true);
        for (const t of MINUTE_DUE_TABLES.filter((t) => t !== 'comms_moves')) expect(a.mayHave(t)).toBe(false);
        await readMinuteDue(T0 + MIN, CHECKS);
        expect(calls).toHaveLength(2);
    });

    it('a table not asked is never idle', async () => {
        answer({ data: [], error: null });
        const only = await askMinuteDue(T0, [{ table: 'comms_moves', predicates: [commsMoveLapseDue(T0)] }]);
        expect(only.mayHave('comms_moves')).toBe(false);
        expect(only.mayHave('duty_shifts')).toBe(true);
        expect(only.mayHave('operations')).toBe(true);
    });

    it('missing (42883, then PGRST202): every scan runs, logged once, asked again only an hour on', async () => {
        answer({ data: null, error: { code: '42883' } });
        const first = await readMinuteDue(T0, CHECKS);
        expect(first.answered).toBe(false);
        for (const t of MINUTE_DUE_TABLES) expect(first.mayHave(t)).toBe(true);
        const later = await readMinuteDue(T0 + 30 * MIN, CHECKS);
        expect(later.answered).toBe(false);
        expect(calls).toHaveLength(1);
        answer({ data: null, error: { code: 'PGRST202' } });
        await readMinuteDue(T0 + MINUTE_DUE_MISSING_RETRY_MS, CHECKS);
        expect(calls).toHaveLength(2);
        expect(h.logged.filter((l) => /cron_minute_due is not there yet/.test(l.msg))).toHaveLength(1);
        answer({ data: [], error: null });
        const pasted = await readMinuteDue(T0 + 2 * MINUTE_DUE_MISSING_RETRY_MS, CHECKS);
        expect(pasted.answered).toBe(true);
        expect(pasted.mayHave('comms_moves')).toBe(false);
    });

    it('any other error, a malformed answer, a throw, or checks that cannot be built: every scan runs, and the next minute asks again', async () => {
        const bad: Array<() => void> = [
            () => answer({ data: null, error: { code: 'XX000' } }),
            () => answer({ data: null, error: null }),
            () => answer({ data: 'comms_moves', error: null }),
            () => answer({ data: ['users'], error: null }),
            () => answer({ data: [1], error: null }),
            () => answer(() => { throw new Error('socket'); }),
        ];
        let at = T0;
        for (const set of bad) {
            set();
            const a = await readMinuteDue(at, CHECKS);
            expect(a.answered).toBe(false);
            for (const t of MINUTE_DUE_TABLES) expect(a.mayHave(t)).toBe(true);
            at += MIN;
        }
        expect(calls).toHaveLength(bad.length);
        answer({ data: [], error: null });
        const none = await readMinuteDue(at, () => { throw new Error('a definition threw'); });
        expect(none.answered).toBe(false);
        expect(calls).toHaveLength(bad.length);
        // A table off the routine's list is never sent.
        const off = await askMinuteDue(at + MIN, [{ table: 'users' as never, predicates: [[{ col: 'id', op: 'not_null' }]] }]);
        expect(off.answered).toBe(false);
        expect(calls).toHaveLength(bad.length);
    });
});

// ---------------------------------------------------------------------------
// D. The gates.
// ---------------------------------------------------------------------------

const idle = { mayHave: () => false };
const due = { mayHave: () => true };
const shape = () => fake.calls.map((c) => [c.table, c.op, JSON.stringify(c.filters)]);

describe('D. idle skips exactly the scans of its tables; due runs them as with no answer', () => {
    beforeEach(() => {
        fake = makeFakePostgrest();
        fake.logic = true;
        h.from = (t) => fake.supabase.from(t);
    });

    it('comms_lapse: idle reads neither the orders nor the leases (the net checks still run); due is the run with no answer', async () => {
        await runCommsLapse(T0);
        const plain = shape();
        fake.calls = [];
        await runCommsLapse(T0, due);
        expect(shape()).toEqual(plain);
        fake.calls = [];
        await runCommsLapse(T0, idle);
        expect(fake.calls.filter((c) => c.table === 'comms_moves' || c.table === 'comms_voice_leases')).toEqual([]);
        expect(shape()).toEqual(plain.filter(([t]) => t !== 'comms_moves' && t !== 'comms_voice_leases'));
    });

    it('comms_log_mirror: idle reads no session and marks a due quiet backstop run; not due, it stays as it was', async () => {
        const quiet = createBackstop();
        await runCommsLogMirror(T0, quiet);
        const plain = shape();
        quiet.reset();
        fake.calls = [];
        await runCommsLogMirror(T0, quiet, due);
        expect(shape()).toEqual(plain);
        quiet.reset();
        fake.calls = [];
        const r = await runCommsLogMirror(T0, quiet, idle);
        expect(fake.calls).toEqual([]);
        expect(r).toEqual({ closed: 0, posted: 0, edited: 0, failed: false });
        expect(quiet.due(T0)).toBe(false);
    });

    it('duty_cleanup: idle reads no slot, no shift, no gap; the due backstops are marked run with what an empty run answers', async () => {
        const plainStops = { expiry: createBackstop(), staleGaps: createBackstop() };
        const plain = await runDutyCleanupMinute(new Date(T0), plainStops);
        const plainShape = shape();
        fake.calls = [];
        const dueStops = { expiry: createBackstop(), staleGaps: createBackstop() };
        const withDue = await runDutyCleanupMinute(new Date(T0), dueStops, due);
        expect(shape()).toEqual(plainShape);
        expect(withDue).toEqual(plain);
        fake.calls = [];
        const idleStops = { expiry: createBackstop(), staleGaps: createBackstop() };
        const withIdle = await runDutyCleanupMinute(new Date(T0), idleStops, idle);
        expect(fake.calls).toEqual([]);
        expect(withIdle).toEqual(plain);
        expect(idleStops.expiry.due(T0)).toBe(false);
        expect(idleStops.staleGaps.due(T0)).toBe(false);
    });

    it('the watch tick: only the table answered idle is skipped (slots idle, gaps not asked: the gaps are read)', async () => {
        const gaps = createBackstop();
        await runWatchTick(new Date(T0), undefined, gaps, { mayHave: (t) => t !== 'duty_watches' });
        expect(callsOf('duty_watches')).toEqual([]);
        expect(callsOf('notifications')).toHaveLength(1);
        expect(gaps.due(T0)).toBe(false);
    });
});

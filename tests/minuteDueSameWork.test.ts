// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// With the minute's due question, duty_cleanup does the same work.
// =============================================================================
// The question is answered here as 073 answers it (each check's predicates read over the duty fake's own rows, by an evaluator
// that is neither the routine nor the scan), at the instant the job runs. Proved on the duty fake, with the real expiry, the real
// watch tick, the real duty signal and the notice spine's model:
//   - a world with work due (a shift that ran out, a slot ended still flagged, a stale gap): the run handed the answer writes the
//     same rows, sends the same signals and settles the same owed work as the run with no answer at all;
//   - a world with nothing due: the run handed the answer makes no request, and its backstops are marked run;
//   - a wrong guess is never made: the answer is computed from the very rows the scans would read.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, spine: null as unknown as ReturnType<typeof spineModel> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb, spineModel: model } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    h.spine = model(() => h.db);
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Parameters<ReturnType<typeof spineModel>['resolveNotifications']>[0]) => h.spine.resolveNotifications(i),
    createNotification: async () => null,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M } = W;
const { cache } = await import('../lib/cache');
const { createBackstop } = await import('../lib/cronBackstop');
const { runDutyCleanupMinute } = await import('../lib/db/sweeps/retention');
const { minuteDueChecks } = await import('../lib/db/sweeps/minuteDueChecks');
const { WATCH_GAP_STALE_MS } = await import('../lib/db/dutyWatches');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');
type MinuteDueTerm = import('../lib/db/sweeps/minuteDue').MinuteDueTerm;
type MinuteDueTable = import('../lib/db/sweeps/minuteDue').MinuteDueTable;

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-15T12:00:03.000Z');
type Row = Record<string, unknown>;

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
        case 'like': return there && String(v).startsWith(t.val.slice(0, -1));
    }
}

/** 073's answer over the fake's rows at `atMs`: the tables asked holding a row due for any of its predicates. */
function answerAt(atMs: number, backstops: { expiry: ReturnType<typeof createBackstop>; staleGaps: ReturnType<typeof createBackstop> }) {
    const checks = minuteDueChecks(atMs, backstops);
    const asked = new Set<string>(checks.map((c) => c.table));
    const due = new Set(checks.filter((c) => (h.db.tables[c.table] ?? []).some((r) => c.predicates.some((p) => p.every((t) => holds(r, t))))).map((c) => c.table));
    return { due, mayHave: (t: MinuteDueTable) => !asked.has(t) || due.has(t) };
}

/** A world with work due: a shift that ran out, a slot ended still flagged, a gap older than any slot it could name. */
function dueWorld(): void {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    h.db.tables.sweep_actions = [];
    h.spine.reset();
    cache.clear();
    resetRealtimeCapture();
    h.db.startShift(M.mate, { ends_at: new Date(T0 - MIN).toISOString() });
    h.db.addWatch({ holder_id: M.lead, starts_at: new Date(T0 - 3 * HOUR).toISOString(), ends_at: new Date(T0 - HOUR).toISOString(), reminded_at: new Date(T0 - 4 * HOUR).toISOString() });
    (h.db.tables.notifications ||= []).push({
        id: 9001, organization_id: ORG, user_id: M.lead, type: 'duty_watch_gap', kind: 'action', source: 'duty_watch',
        source_id: '00000000-0000-4000-8000-00000000dead', resolved_at: null, resolved_by: null,
        created_at: new Date(T0 - WATCH_GAP_STALE_MS - HOUR).toISOString(),
    });
    h.db.calls = [];
}

/** What a run left behind: the rows (ids aside, which the fake mints afresh), the signals, the owed work open. */
const outcome = () => JSON.stringify({
    shifts: (h.db.tables.duty_shifts ?? []).map((r) => [r.user_id, r.ended_at, r.ended_reason]),
    watches: (h.db.tables.duty_watches ?? []).map((r) => [r.holder_id, r.reminded_at, r.gap_told_at]),
    sweep: (h.db.tables.sweep_actions ?? []).map((r) => [r.organization_id, r.job, r.outcome, r.count]),
    gaps: h.spine.openGaps().length,
    signals: capturedRealtimeSignals().map((s) => [s.channel, s.event]),
    writes: h.db.calls.filter((c) => c.verb !== 'select').map((c) => [c.table, c.verb]),
});

beforeEach(() => dueWorld());

describe('duty_cleanup with the minute\'s answer', () => {
    it('work due: the same rows, signals and settled work as with no answer', async () => {
        const plain = await runDutyCleanupMinute(new Date(T0), { expiry: createBackstop(), staleGaps: createBackstop() });
        const without = outcome();
        expect(plain.expiry).toMatchObject({ expired: 1 });
        expect(plain.watch.settled).toBeGreaterThan(0);

        dueWorld();
        const stops = { expiry: createBackstop(), staleGaps: createBackstop() };
        const answer = answerAt(T0, stops);
        expect([...answer.due].sort()).toEqual(['duty_shifts', 'duty_watches', 'notifications']);
        const withAnswer = await runDutyCleanupMinute(new Date(T0), stops, answer);
        expect(withAnswer).toEqual(plain);
        expect(outcome()).toBe(without);
    });

    it('nothing due: no request at all, and both backstops marked run', async () => {
        W.seedDutyWorld(h.db, { mode: 'watches' });
        h.db.tables.duty_shifts = (h.db.tables.duty_shifts ?? []).filter(() => false);
        h.db.tables.notifications = [];
        h.db.addWatch({ starts_at: new Date(T0 + 3 * HOUR).toISOString(), ends_at: new Date(T0 + 5 * HOUR).toISOString() });
        h.db.calls = [];
        const stops = { expiry: createBackstop(), staleGaps: createBackstop() };
        const answer = answerAt(T0, stops);
        expect([...answer.due]).toEqual([]);
        const r = await runDutyCleanupMinute(new Date(T0), stops, answer);
        expect(h.db.calls).toEqual([]);
        expect(r).toEqual({ expiry: { orgs: 0, expired: 0, logged: 0, more: false }, watch: { orgs: 0, reminded: 0, gaps: 0, settled: 0 } });
        expect(stops.expiry.due(T0 + MIN)).toBe(false);
        expect(stops.staleGaps.due(T0 + MIN)).toBe(false);
        // The same world with no answer: three reads that found nothing.
        const plainStops = { expiry: createBackstop(), staleGaps: createBackstop() };
        expect(await runDutyCleanupMinute(new Date(T0), plainStops)).toEqual(r);
        expect(h.db.calls.map((c) => `${c.verb} ${c.table}`).sort()).toEqual(['select duty_shifts', 'select duty_watches', 'select notifications']);
    });
});

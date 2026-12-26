// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Retention and the duty count line (lib/db/sweeps/retention.ts), against a row-store fake that
// models PostgREST's max-rows.
//
//   - an ended shift older than seven days goes; a LIVE row never does, whatever its ends_at; a
//     recent ended row (and the board's one-hour Lapsed window) stays;
//   - the duty prune clears a backlog past the server row cap in one run, ending on an empty page,
//     and stops (does not spin) when a page deletes nothing;
//   - The log never records its own pruning.
//   - duty_cleanup writes one `expired` count line per org that expired something, none otherwise;
//   - one failing pass never stops the next.
// =============================================================================

import type { FakeDb } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger, expireShifts: vi.fn() };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/duty.js', () => ({ expireShifts: h.expireShifts }));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { pruneEndedDutyShifts, pruneSweepActions, runDailyRetention, runDutyCleanup } from '../lib/db/sweeps/retention';
import { ENDED_SHIFT_RETENTION_DAYS, SWEEP_LOG_RETENTION_DAYS } from '../lib/sweeps';

const NOW = Date.parse('2026-09-23T03:10:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const shiftId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const shift = (n: number, org: string, endedAt: string | null, endsAt: string = iso(NOW - 40 * DAY)): Row => ({
    id: shiftId(n), organization_id: org, user_id: n, ends_at: endsAt, ended_at: endedAt, ended_reason: endedAt ? 'expired' : null,
});
const shifts = () => (h.db.tables.duty_shifts ?? []).map((r) => r.id);
const lines = () => (h.db.tables.sweep_actions ?? []) as Array<Record<string, unknown>>;

beforeEach(() => {
    h.db = makeFakeDb({ duty_shifts: [], sweep_actions: [], notifications: [] }, { defaults: { sweep_actions: () => ({ created_at: new Date().toISOString() }) } });
    h.expireShifts.mockReset();
});

describe('pruneEndedDutyShifts — ended shifts are kept seven days', () => {
    it('deletes ended rows older than seven days; a live row, a recent ended row and the Lapsed hour stay', async () => {
        expect(ENDED_SHIFT_RETENTION_DAYS).toBe(7);
        h.db.tables.duty_shifts.push(
            shift(1, ORG_A, null, iso(NOW - 30 * DAY)),          // stuck LIVE row, clock long gone: expireShifts' business, never deleted
            shift(2, ORG_A, iso(NOW - 8 * DAY)),                  // ended 8 days ago → goes
            shift(3, ORG_A, iso(NOW - 7 * DAY - 1)),              // just past seven days → goes
            shift(4, ORG_A, iso(NOW - 7 * DAY + MIN)),            // just inside → stays
            shift(5, ORG_B, iso(NOW - 30 * MIN)),                 // the board's Lapsed window → stays
            shift(6, ORG_B, iso(NOW - 9 * DAY)),                  // another org → goes
        );
        const out = await pruneEndedDutyShifts(7, NOW);
        expect(out).toEqual({ total: 3, byOrg: { [ORG_A]: 2, [ORG_B]: 1 } });
        expect(shifts().sort()).toEqual([shiftId(1), shiftId(4), shiftId(5)]);
        // Every delete names the ended predicate itself — it can only remove what the page could pick.
        for (const d of h.db.writes('duty_shifts')) {
            expect(d.verb).toBe('delete');
            expect(d.preds).toEqual(expect.arrayContaining([{ op: 'notnull', col: 'ended_at', val: null }, expect.objectContaining({ op: 'lt', col: 'ended_at' })]));
            expect((d.preds.find((p) => p.op === 'in')?.val as unknown[]).length).toBeLessThanOrEqual(100);
        }
    });

    it.each([1000, 200])('clears a backlog past the server row cap (%i) in one run, ending on an empty page', async (cap) => {
        h.db.maxRows = cap;
        for (let n = 1; n <= 1300; n++) h.db.tables.duty_shifts.push(shift(n, n % 2 ? ORG_A : ORG_B, iso(NOW - 10 * DAY)));
        h.db.tables.duty_shifts.push(shift(5000, ORG_A, null));
        const out = await pruneEndedDutyShifts(7, NOW);
        expect(out.total).toBe(1300);
        expect(out.byOrg).toEqual({ [ORG_A]: 650, [ORG_B]: 650 });
        expect(shifts()).toEqual([shiftId(5000)]);
        const reads = h.db.reads('duty_shifts');
        expect(reads.length).toBe(Math.ceil(1300 / Math.min(500, cap)) + 1);
    });

    it('a page that deletes nothing ends the run instead of spinning', async () => {
        for (let n = 1; n <= 5; n++) h.db.tables.duty_shifts.push(shift(n, ORG_A, iso(NOW - 10 * DAY)));
        h.db.beforeWrite = (c) => { if (c.verb === 'delete') c.preds.push({ op: 'eq', col: 'id', val: 'nothing' }); };
        await expect(pruneEndedDutyShifts(7, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        expect(h.db.reads('duty_shifts')).toHaveLength(1);
    });

    it('never throws: a failed read prunes nothing and says so', async () => {
        h.db.tables.duty_shifts.push(shift(1, ORG_A, iso(NOW - 10 * DAY)));
        h.db.fail = (c) => (c.table === 'duty_shifts' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(pruneEndedDutyShifts(7, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        expect(shifts()).toEqual([shiftId(1)]);
    });
});

describe('pruneSweepActions — the log keeps 90 days', () => {
    it('deletes lines older than ninety days and returns the count; newer lines stay', async () => {
        expect(SWEEP_LOG_RETENTION_DAYS).toBe(90);
        h.db.tables.sweep_actions.push(
            { id: 1, organization_id: ORG_A, job: 'duty_cleanup', subject: 'duty_shifts', record_id: null, outcome: 'expired', count: 2, created_at: iso(NOW - 91 * DAY) },
            { id: 2, organization_id: ORG_A, job: 'duty_cleanup', subject: 'duty_shifts', record_id: null, outcome: 'expired', count: 1, created_at: iso(NOW - 89 * DAY) },
        );
        await expect(pruneSweepActions(90, NOW)).resolves.toBe(1);
        expect(lines().map((l) => l.id)).toEqual([2]);
    });

    it('never throws on a failed delete', async () => {
        h.db.fail = () => ({ code: 'PGRST000', message: 'down' });
        await expect(pruneSweepActions(90, NOW)).resolves.toBe(0);
    });
});

describe('runDailyRetention — every org, one count line per org per kind', () => {
    it('prunes all three and writes count lines, never a record id', async () => {
        h.db.tables.notifications.push(
            { id: 1, organization_id: ORG_A, kind: 'fyi', resolved_at: null, created_at: '2020-01-01T00:00:00.000Z' },
            { id: 2, organization_id: ORG_A, kind: 'fyi', resolved_at: null, created_at: '2020-01-01T00:00:00.000Z' },
            { id: 3, organization_id: ORG_B, kind: 'action', resolved_at: null, created_at: '2020-01-01T00:00:00.000Z' },   // open: survives
            { id: 4, organization_id: ORG_B, kind: 'action', resolved_at: '2020-01-02T00:00:00.000Z', created_at: '2020-01-01T00:00:00.000Z' },
        );
        h.db.tables.duty_shifts.push(shift(1, ORG_A, iso(NOW - 10 * DAY)), shift(2, ORG_B, iso(NOW - 10 * DAY)), shift(3, ORG_B, iso(NOW - 10 * DAY)));
        h.db.tables.sweep_actions.push({ id: 900, organization_id: ORG_A, job: 'government_windows', subject: 'government_election', record_id: 'election:5', outcome: 'flagged', count: 1, created_at: iso(NOW - 120 * DAY) });

        const out = await runDailyRetention(NOW);
        // This fake holds no thread, so it removes none. `commsMoves` / `commsCalls`; this fake holds no comms
        // record either.
        expect(out).toEqual({ sweepLog: 1, notifications: 3, dutyShifts: 3, eams: 0, commsMoves: 0, commsCalls: 0, watches: 0, wikiDrafts: 0, wikiEditClaims: 0, accessAsks: 0, accessAskOrphans: 0, subdomainHolds: 0, logged: 4 });
        const written = lines().map((l) => ({ org: l.organization_id, job: l.job, subject: l.subject, record: l.record_id, outcome: l.outcome, count: l.count }));
        expect(written).toEqual(expect.arrayContaining([
            { org: ORG_A, job: 'platform_daily', subject: 'notifications', record: null, outcome: 'pruned', count: 2 },
            { org: ORG_B, job: 'platform_daily', subject: 'notifications', record: null, outcome: 'pruned', count: 1 },
            { org: ORG_A, job: 'platform_daily', subject: 'duty_shifts', record: null, outcome: 'pruned', count: 1 },
            { org: ORG_B, job: 'platform_daily', subject: 'duty_shifts', record: null, outcome: 'pruned', count: 2 },
        ]));
        expect(written).toHaveLength(4);
        // No shift id anywhere in the log.
        expect(JSON.stringify(lines())).not.toMatch(/10000000-0000-4000-8000/);
    });

    it('a failing notifications pass does not stop the duty pass', async () => {
        h.db.tables.notifications.push({ id: 1, organization_id: ORG_A, kind: 'fyi', resolved_at: null, created_at: '2020-01-01T00:00:00.000Z' });
        h.db.tables.duty_shifts.push(shift(1, ORG_A, iso(NOW - 10 * DAY)));
        h.db.fail = (c) => (c.table === 'notifications' ? { code: 'PGRST000', message: 'down' } : null);
        const out = await runDailyRetention(NOW);
        expect(out).toMatchObject({ notifications: 0, dutyShifts: 1 });
        expect(shifts()).toEqual([]);
    });

    it('writes nothing when nothing was pruned', async () => {
        await expect(runDailyRetention(NOW)).resolves.toEqual({ sweepLog: 0, notifications: 0, dutyShifts: 0, eams: 0, commsMoves: 0, commsCalls: 0, watches: 0, wikiDrafts: 0, wikiEditClaims: 0, accessAsks: 0, accessAskOrphans: 0, subdomainHolds: 0, logged: 0 });
        expect(h.db.writes('sweep_actions').filter((c) => c.verb === 'insert')).toEqual([]);
    });
});

describe('runDutyCleanup — duty_cleanup\'s count line', () => {
    it('one `expired` count line per org that expired something — no shift id', async () => {
        h.expireShifts.mockResolvedValue({ orgs: 2, expired: 3, expiredByOrg: { [ORG_A]: 2, [ORG_B]: 1 }, more: false });
        await expect(runDutyCleanup(new Date(NOW))).resolves.toEqual({ orgs: 2, expired: 3, logged: 2, more: false });
        expect(h.expireShifts).toHaveBeenCalledWith(new Date(NOW));
        expect(lines().map((l) => [l.organization_id, l.job, l.subject, l.record_id, l.outcome, l.count]).sort()).toEqual([
            [ORG_A, 'duty_cleanup', 'duty_shifts', null, 'expired', 2],
            [ORG_B, 'duty_cleanup', 'duty_shifts', null, 'expired', 1],
        ]);
    });

    it('nothing expired, nothing logged', async () => {
        h.expireShifts.mockResolvedValue({ orgs: 0, expired: 0, expiredByOrg: {}, more: false });
        await expect(runDutyCleanup(new Date(NOW))).resolves.toEqual({ orgs: 0, expired: 0, logged: 0, more: false });
        expect(h.db.writes('sweep_actions').filter((c) => c.verb === 'insert')).toEqual([]);
    });

    it('a that cannot be written never fails the job', async () => {
        h.expireShifts.mockResolvedValue({ orgs: 1, expired: 1, expiredByOrg: { [ORG_A]: 1 }, more: false });
        h.db.fail = (c) => (c.table === 'sweep_actions' ? { code: '42P01', message: 'relation does not exist' } : null);
        await expect(runDutyCleanup(new Date(NOW))).resolves.toEqual({ orgs: 1, expired: 1, logged: 0, more: false });
    });
});

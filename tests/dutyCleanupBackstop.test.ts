// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// 16.0.6 perf: duty_cleanup's two backstops run once per five minutes (lib/cronBackstop.ts, lib/db/sweeps/retention.ts
// runDutyCleanupMinute)
// =============================================================================
// The job still ticks every minute for the watch tick (the reminder, the no-show, the slot's end). The shift expiry and the
// watch tick's stale gaps read run on the first tick of each five-minute window of UTC time, and are marked run only once
// their read answered, so a failed read is tried again the next minute. Proved on the duty fake: the requests of ten idle
// minutes before and after; a shift that ran out is recorded (and the duty signal sent) by the window's first tick, never
// later; a failed read is retried the next minute; the tick's own passes are untouched.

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
const { createBackstop, backstopWindow, BACKSTOP_SECONDS } = await import('../lib/cronBackstop');
const { runDutyCleanup, runDutyCleanupMinute, DUTY_CLEANUP_BACKSTOPS } = await import('../lib/db/sweeps/retention');
const { runWatchTick } = await import('../lib/db/sweeps/dutyWatches');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

const MIN = 60_000;
const HOUR = 60 * MIN;
// A window's first minute, a few seconds in (a tick lands a little after its minute).
const T0 = Date.parse('2026-12-15T12:00:03.000Z');
const minute = (n: number) => new Date(T0 + n * MIN);
const fresh = () => ({ expiry: createBackstop(), staleGaps: createBackstop() });
const requests = () => h.db.calls.length;
const reads = (table: string) => h.db.calls.filter((c) => c.table === table && c.verb === 'select').length;

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    h.db.tables.sweep_actions = [];
    h.spine.reset();
    cache.clear();
    resetRealtimeCapture();
    h.db.calls = [];
});

describe('the backstop', () => {
    it('is due on the first tick of each five-minute window, once, and again once a run did not answer', () => {
        expect(BACKSTOP_SECONDS).toBe(300);
        const b = createBackstop();
        expect(b.due(T0)).toBe(true);                       // a fresh process runs it on its first tick
        b.ran(T0);
        for (let n = 1; n < 5; n++) expect(b.due(T0 + n * MIN), `minute ${n}`).toBe(false);
        expect(b.due(T0 + 5 * MIN)).toBe(true);             // 12:05, the next window
        // A tick missed at 12:05 is made good at 12:06, never at 12:10.
        expect(b.due(T0 + 6 * MIN)).toBe(true);
        b.ran(T0 + 6 * MIN);
        expect(b.due(T0 + 9 * MIN)).toBe(false);
        expect(b.due(T0 + 10 * MIN)).toBe(true);
        // A clock stepped back is another window: it runs rather than wait.
        expect(b.due(T0 - 5 * MIN)).toBe(true);
        b.reset();
        expect(b.due(T0 + 7 * MIN)).toBe(true);
        expect(backstopWindow(Date.parse('2026-12-15T12:04:59.999Z'))).toBe(backstopWindow(Date.parse('2026-12-15T12:00:00.000Z')));
        expect(backstopWindow(Date.parse('2026-12-15T12:05:00.000Z'))).toBe(backstopWindow(Date.parse('2026-12-15T12:00:00.000Z')) + 1);
    });

    it('server.ts hands the job this process\'s own backstops, one each', () => {
        expect(DUTY_CLEANUP_BACKSTOPS.expiry).not.toBe(DUTY_CLEANUP_BACKSTOPS.staleGaps);
    });
});

describe('ten idle minutes', () => {
    it('cost one request a minute and three in each window\'s first, where every minute cost three', async () => {
        // A slot nobody holds, well ahead: no pass takes it; no shift ran out.
        h.db.addWatch({ starts_at: new Date(T0 + 3 * HOUR).toISOString(), ends_at: new Date(T0 + 5 * HOUR).toISOString() });
        h.db.calls = [];
        // Before: the expiry and the whole watch tick every minute.
        for (let n = 0; n < 10; n++) {
            await runDutyCleanup(minute(n));
            await runWatchTick(minute(n));
        }
        const before = requests();
        expect(reads('duty_shifts')).toBe(10);
        h.db.calls = [];
        const b = fresh();
        for (let n = 0; n < 10; n++) {
            const r = await runDutyCleanupMinute(minute(n), b);
            expect(r.expiry, `minute ${n}`).toEqual(n % 5 === 0 ? { orgs: 0, expired: 0, logged: 0, more: false } : 'not_due');
            expect(r.watch).toEqual({ orgs: 0, reminded: 0, gaps: 0, settled: 0 });
        }
        const after = requests();
        expect(h.db.calls.filter((c) => c.verb !== 'select')).toEqual([]);
        expect(reads('duty_shifts')).toBe(2);
        expect(reads('notifications')).toBe(2);
        expect(reads('duty_watches')).toBe(10);
        // Per idle minute: 3 before; after, 1, and 3 in the two windows' first minutes.
        expect([before, after]).toEqual([30, 14]);
    });
});

describe('the expiry, five-minutely', () => {
    it('a shift that ran out after a window\'s run is recorded by the next window\'s first tick, its duty signal with it', async () => {
        const shift = h.db.startShift(M.mate, { ends_at: new Date(T0 + 90_000).toISOString() });
        const b = fresh();
        await runDutyCleanupMinute(minute(0), b);                        // runs: nothing has run out yet
        expect(h.db.liveShift(M.mate)?.id).toBe(shift.id);
        for (let n = 1; n < 5; n++) await runDutyCleanupMinute(minute(n), b);
        expect(h.db.liveShift(M.mate)?.id, 'not recorded between runs (expiry is read-time meanwhile)').toBe(shift.id);
        const before = capturedRealtimeSignals().filter((s) => s.event === 'duty_update').length;
        const r = await runDutyCleanupMinute(minute(5), b);
        expect(r.expiry).toMatchObject({ orgs: 1, expired: 1 });
        expect(h.db.liveShift(M.mate)).toBeUndefined();
        const row = h.db.tables.duty_shifts.find((s) => s.id === shift.id)!;
        expect(row).toMatchObject({ ended_reason: 'expired', ended_at: shift.ends_at });
        expect(capturedRealtimeSignals().filter((s) => s.event === 'duty_update').length).toBe(before + 1);
        expect(h.db.tables.sweep_actions).toEqual([expect.objectContaining({ organization_id: ORG, job: 'duty_cleanup', outcome: 'expired', count: 1, record_id: null })]);
    });

    it('a failed expiry read is tried again the next minute, not five minutes on', async () => {
        h.db.startShift(M.mate, { ends_at: new Date(T0 - MIN).toISOString() });
        const b = fresh();
        h.db.failNext.push({ table: 'duty_shifts', verb: 'select' });
        expect((await runDutyCleanupMinute(minute(0), b)).expiry).toBe('failed');
        expect(h.db.liveShift(M.mate)).toBeDefined();
        expect((await runDutyCleanupMinute(minute(1), b)).expiry).toMatchObject({ expired: 1 });
        expect(h.db.liveShift(M.mate)).toBeUndefined();
        expect((await runDutyCleanupMinute(minute(2), b)).expiry).toBe('not_due');
    });

    it('a run that left shifts behind (a failed write) is not marked: the next minute finishes it, then the window rests', async () => {
        h.db.startShift(M.mate, { ends_at: new Date(T0 - MIN).toISOString() });
        const b = fresh();
        h.db.failNext.push({ table: 'duty_shifts', verb: 'update' });
        expect((await runDutyCleanupMinute(minute(0), b)).expiry).toMatchObject({ expired: 0, more: true });
        expect(h.db.liveShift(M.mate)).toBeDefined();
        expect(b.expiry.due(minute(1).getTime())).toBe(true);
        expect((await runDutyCleanupMinute(minute(1), b)).expiry).toMatchObject({ expired: 1, more: false });
        expect(h.db.liveShift(M.mate)).toBeUndefined();
        expect((await runDutyCleanupMinute(minute(2), b)).expiry).toBe('not_due');
    });
});

describe('the stale gaps, five-minutely', () => {
    it('read on the window\'s first tick; a failed read is tried again the next minute', async () => {
        const b = fresh();
        h.db.failNext.push({ table: 'notifications', verb: 'select' });
        await runDutyCleanupMinute(minute(0), b);
        expect(reads('notifications')).toBe(1);                         // failed: not marked
        await runDutyCleanupMinute(minute(1), b);
        expect(reads('notifications')).toBe(2);                         // answered: marked
        await runDutyCleanupMinute(minute(2), b);
        await runDutyCleanupMinute(minute(4), b);
        expect(reads('notifications')).toBe(2);
        await runDutyCleanupMinute(minute(5), b);
        expect(reads('notifications')).toBe(3);
    });

    it('a stale gap whose org could not be settled is read again the next minute, not five on', async () => {
        const { WATCH_GAP_STALE_MS } = await import('../lib/db/dutyWatches');
        (h.db.tables.notifications ||= []).push({
            id: 9001, organization_id: ORG, user_id: M.lead, type: 'duty_watch_gap', kind: 'action', source: 'duty_watch',
            source_id: '00000000-0000-4000-8000-00000000dead', resolved_at: null, resolved_by: null,
            created_at: new Date(T0 - WATCH_GAP_STALE_MS - HOUR).toISOString(),
        });
        const b = fresh();
        // The settle's first write (the ended slots' reminder flags) fails this minute.
        h.db.failNext.push({ table: 'duty_watches', verb: 'update' });
        await runDutyCleanupMinute(minute(0), b);
        expect(h.spine.openGaps()).toHaveLength(1);
        expect(b.staleGaps.due(minute(1).getTime())).toBe(true);
        await runDutyCleanupMinute(minute(1), b);
        expect(h.spine.openGaps()).toHaveLength(0);
        expect(b.staleGaps.due(minute(2).getTime())).toBe(false);
    });

    it('the tick\'s own passes still run every minute: an ended slot still flagged is settled the minute it is read', async () => {
        const ended = h.db.addWatch({ holder_id: M.lead, starts_at: new Date(T0 - 3 * HOUR).toISOString(), ends_at: new Date(T0 - HOUR).toISOString(), reminded_at: new Date(T0 - 4 * HOUR).toISOString() });
        const b = fresh();
        await runDutyCleanupMinute(minute(0), b);
        await runDutyCleanupMinute(minute(1), b);
        // Flagged again between the backstop's runs: the end pass, not the backstop, settles it.
        const row = h.db.tables.duty_watches.find((w) => w.id === ended.id)!;
        row.reminded_at = new Date(T0 - 4 * HOUR).toISOString();
        await runDutyCleanupMinute(minute(2), b);
        expect(row.reminded_at).toBeNull();
    });
});

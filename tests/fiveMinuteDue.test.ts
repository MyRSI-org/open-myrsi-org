// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Pass 7: the five-minute sweeps read the minute's answer
// =============================================================================
// Each sweep's idle probe is a check in the scheduler's one call (lib/db/sweeps/fiveMinuteDue.ts). Here, on a recording client:
//   - parity: each definition is the very filter of the read it stands for; fleet_clock's are held by
//     tests/fleetClockProbeParity.test.ts and applied by the reads themselves; the routine's rendering is proved on PGlite
//     (prove074).
//   - the cost, with one eligible org: a probe answered idle sends nothing, was one read each (measured on e28651d with this file,
//     where the answer is not read); a probe answered due, or no answer, reads as before.
// The real server's minute is tests/cronSchedulerLeaseCost.test.ts.
// =============================================================================

type Stmt = { table: string; verb: string; filters: Array<[string, ...unknown[]]> };
const h = vi.hoisted(() => ({ stmts: [] as Stmt[] }));

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const s: Stmt = { table, verb: 'select', filters: [] };
        h.stmts.push(s);
        const b: Record<string, unknown> = new Proxy({}, {
            get: (_t, prop: string) => {
                if (prop === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok);
                return (...args: unknown[]) => {
                    if (['update', 'delete', 'insert', 'upsert'].includes(prop)) s.verb = prop;
                    else if (prop !== 'select') s.filters.push([prop, ...args]);
                    return b;
                };
            },
        });
        return b;
    };
    return { supabase: { from, rpc: async () => ({ data: null, error: null }) }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/db/sweeps/orgGate', async (o) => ({ ...(await o<object>()), listModuleOrgs: async () => ['00000000-0000-4000-8000-00000000000a'] }));
vi.mock('../lib/db/sweeps/log', () => ({ recordSweepActions: async () => ({ written: 0 }) }));

const { runIntelTick } = await import('../lib/db/sweeps/intel');
const { runAcademyClock } = await import('../lib/db/academy/clock');
const { runQuietHoursRelease } = await import('../lib/db/notificationHolds');
const { runAccessAsksClock } = await import('../lib/db/accessAsks');
const { minuteDueAnswerOf, applyMinuteDue } = await import('../lib/db/sweeps/minuteDue');
const F = await import('../lib/db/sweeps/fiveMinuteDue');

const NOW = Date.parse('2026-12-19T10:05:00.000Z');
const CHECKS = F.fiveMinuteDueChecks(NOW, F.FIVE_MINUTE_DUE_JOBS);
const answer = (due: string[]) => minuteDueAnswerOf(NOW, CHECKS, due);
const IDLE = answer([]);
const reads = (table: string) => h.stmts.filter((s) => s.table === table && s.verb === 'select');

/** A definition's filters, as applyMinuteDue puts them on a read (values as text, as the URL carries them). */
function filtersOf(predicate: Parameters<typeof applyMinuteDue>[1]): string[] {
    const got: string[] = [];
    const rec: Record<string, unknown> = new Proxy({}, { get: (_t, prop: string) => (...args: unknown[]) => { got.push(JSON.stringify([prop, ...args.map(String)])); return rec; } });
    applyMinuteDue(rec, predicate);
    return got.sort();
}
/** A captured read's filters, its org scope and paging left out. */
const scanFilters = (s: Stmt) => s.filters.filter(([m, col]) => !['order', 'limit', 'range'].includes(m) && col !== 'organization_id')
    .map(([m, ...a]) => JSON.stringify([m, ...a.map(String)])).sort();

beforeEach(() => { h.stmts = []; });

describe('each definition is its read\'s own filter', () => {
    it('intel_tick: the ended bulletins and the stale subjects', async () => {
        await runIntelTick(NOW, { deadlineMs: Date.now() + 60_000 });
        expect(scanFilters(reads('intel_bulletins')[0])).toEqual(filtersOf(F.intelBulletinEndedDue(NOW)));
        expect(scanFilters(reads('intel_subjects')[0])).toEqual(filtersOf(F.intelSubjectStaleDue()));
    });

    it('academy_clock: the runs to remind', async () => {
        await runAcademyClock(NOW);
        expect(scanFilters(reads('academy_sessions')[0])).toEqual(filtersOf(F.academyRunSoonDue(NOW)));
    });

    it('access_asks: the open asks; quiet_hours_release: every hold (no filter, and the definition matches any row)', async () => {
        await runAccessAsksClock({});
        expect(scanFilters(reads('access_asks')[0])).toEqual(filtersOf(F.accessAskOpenDue()));
        await runQuietHoursRelease({ nowMs: NOW });
        expect(scanFilters(reads('notification_push_holds')[0])).toEqual([]);
        expect(F.quietHoldDue()).toEqual([{ col: 'organization_id', op: 'not_null' }]);
    });
});

describe('the cost, one eligible org', () => {
    it('answered idle: 0 reads of the sweeps\' tables, was 5 (two intel, academy, access asks, holds)', async () => {
        await runIntelTick(NOW, { deadlineMs: Date.now() + 60_000, due: IDLE });
        await runAcademyClock(NOW, { due: IDLE });
        await runAccessAsksClock({ due: IDLE });
        const quiet = await runQuietHoursRelease({ nowMs: NOW, resume: { org: '00000000-0000-4000-8000-00000000000a', user: 3 }, due: IDLE });
        const tables = ['intel_bulletins', 'intel_subjects', 'academy_sessions', 'access_asks', 'notification_push_holds'];
        expect(h.stmts.filter((s) => tables.includes(s.table))).toEqual([]);
        // A pass that read nothing reached the end: the next tick starts at the start, as after an empty first page.
        expect(quiet.resume).toBeNull();
    });

    it('answered due, and no answer: each reads as before', async () => {
        const named = answer(['intel_bulletins', 'intel_subjects', 'academy_sessions', 'access_asks', 'notification_push_holds']);
        await runIntelTick(NOW, { deadlineMs: Date.now() + 60_000, due: named });
        await runAcademyClock(NOW, { due: named });
        await runAccessAsksClock({ due: named });
        await runQuietHoursRelease({ nowMs: NOW, due: named });
        const dueReads = h.stmts.length;
        h.stmts = [];
        await runIntelTick(NOW, { deadlineMs: Date.now() + 60_000 });
        await runAcademyClock(NOW);
        await runAccessAsksClock({});
        await runQuietHoursRelease({ nowMs: NOW });
        expect(h.stmts.length).toBe(dueReads);
        for (const t of ['intel_bulletins', 'intel_subjects', 'academy_sessions', 'access_asks', 'notification_push_holds']) expect(reads(t), t).toHaveLength(1);
    });
});

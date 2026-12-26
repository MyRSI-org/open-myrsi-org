// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 16.0.6 perf (SUPABASE-VOLUME item 1): the series fill asks who is due once per chunk of orgs
// (lib/db/sweeps/operationSeriesFill.ts orgsWithDueSeries)
// =============================================================================
// The hourly fill read operation_series once per org with Operations on, due or not. Now one pre-read per chunk of orgs names
// the orgs with a series due (applyDueSeries, the one definition each org's own read also applies), and only those are read
// and filled. A pre-read that failed or came back full reads every org of its chunk as before; the deadline still writes its
// `deferred` line for every org not reached. Against the in-memory PostgREST: a series whose creator is gone (created_by
// NULL) is claimed and halted, which is all the fill needs to show it was reached.

const h = vi.hoisted(() => ({
    fake: null as unknown as import('./helpers/fakePostgrest').FakePostgrest,
    orgs: [] as string[],
    lines: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { supabase: h.fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/sweeps/orgGate', () => ({ listModuleOrgs: async (key: string) => (key === 'operations' ? [...h.orgs] : []) }));
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: Array<Record<string, unknown>>) => { h.lines.push(...lines); return { written: lines.length, dropped: 0, lost: 0 }; },
}));

const { runOperationSeriesFill, orgsWithDueSeries, applyDueSeries, SERIES_DUE_PRE_READ_PAGE, SERIES_FILL_CAP } = await import('../lib/db/sweeps/operationSeriesFill');
const { supabase } = await import('../lib/db/common');

const NOW = Date.parse('2026-11-20T12:35:00.000Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const HOUR = 3_600_000;
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let nextSeries = 0;
const series = (org: string, over: Record<string, unknown> = {}) => ({
    id: `5e000000-0000-4000-8000-${String(++nextSeries).padStart(12, '0')}`, organization_id: org, every_weeks: 1, weekday: 3, local_time: '20:00',
    time_zone: 'UTC', duration_minutes: 120, occurrences: 10, made: 1, payload: {}, rev: 1, next_make_at: at(-HOUR), stopped_at: null, created_by: null, ...over,
});

const seriesReads = () => h.fake.calls.filter((c) => c.table === 'operation_series' && c.op === 'select');
const preReads = () => seriesReads().filter((c) => c.filters.some((f) => f[0] === 'in' && f[1] === 'organization_id'));
const orgReads = () => seriesReads().filter((c) => c.filters.some((f) => f[0] === 'eq' && f[1] === 'organization_id'));
const orgOf = (c: { filters: Array<[string, ...unknown[]]> }) => c.filters.find((f) => f[0] === 'eq' && f[1] === 'organization_id')?.[2];

beforeEach(() => {
    h.fake.reset();
    h.fake.tables.operation_series = [];
    h.lines = [];
    h.orgs = [];
    nextSeries = 0;
});

/** Every who-is-due pre-read answers an error (the fill then reads org by org, which is what it did before the pre-read). */
function failPreReads(how: 'error' | 'throw' = 'error'): () => void {
    const client = h.fake.supabase as unknown as { from: (t: string) => Record<string, unknown> };
    const real = client.from;
    const failing: Record<string, unknown> = new Proxy({}, {
        get: (_t, key) => (key === 'then'
            ? (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => (how === 'throw'
                ? Promise.reject(new TypeError('fetch failed')).then(ok, bad)
                : Promise.resolve({ data: null, error: { code: 'XX000', message: 'off' } }).then(ok))
            : () => failing),
    });
    client.from = (t: string) => {
        const q = real(t);
        if (t !== 'operation_series') return q;
        const select = (q.select as (c: string, o?: unknown) => unknown).bind(q);
        q.select = (c: string, o?: unknown) => (c === 'organization_id' ? failing : select(c, o));
        return q;
    };
    return () => { client.from = real; };
}

describe('an idle tick', () => {
    it('one pre-read per chunk of orgs, no org read (measured: 1, 10, 73 and 250 orgs)', async () => {
        const measured: Array<[number, number, number]> = [];
        for (const n of [1, 10, 73, 250]) {
            const seed = () => {
                h.fake.reset();
                h.orgs = Array.from({ length: n }, (_, i) => orgId(i + 1));
                // A stopped series and two not yet due: none is work.
                h.fake.tables.operation_series = [series(h.orgs[0], { stopped_at: at(-HOUR) }), series(h.orgs[0], { next_make_at: at(HOUR) }), series(h.orgs[0], { next_make_at: null })];
            };
            // Before: org by org (every pre-read off, so each org's own read runs as the fill ran before it).
            seed();
            const restore = failPreReads();
            try {
                await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
            } finally {
                restore();
            }
            const before = orgReads().length;
            // After.
            seed();
            const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
            expect(r).toMatchObject({ orgs: n, series: 0, failed: false, deferred: false });
            expect(orgReads()).toHaveLength(0);
            expect(h.fake.calls.filter((c) => c.op === 'update')).toEqual([]);
            for (const c of preReads()) expect((c.filters.find((f) => f[0] === 'in')![2] as string[]).length).toBeLessThanOrEqual(100);
            measured.push([n, before, seriesReads().length]);
        }
        expect(measured).toEqual([[1, 1, 1], [10, 10, 1], [73, 73, 1], [250, 250, 3]]);
    });
});

describe('only the orgs named are read and filled', () => {
    it('a due series in one org of three: that org alone is read, claimed and halted', async () => {
        h.orgs = [orgId(1), orgId(2), orgId(3)];
        h.fake.tables.operation_series = [series(orgId(2)), series(orgId(3), { next_make_at: at(HOUR) })];
        const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
        expect(r).toMatchObject({ series: 1, halted: 1 });
        expect(preReads()).toHaveLength(1);
        expect(orgReads().map(orgOf)).toEqual([orgId(2)]);
        expect(h.lines.map((l) => [l.organizationId, l.subject])).toEqual([[orgId(2), 'operation_series_stopped']]);
    });

    it('the deadline still writes `deferred` for every org not reached, named or not, and reads nothing', async () => {
        h.orgs = [orgId(1), orgId(2), orgId(3)];
        h.fake.tables.operation_series = [series(orgId(2))];
        const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Date.now() - 1 });
        expect(r.deferred).toBe(true);
        expect(seriesReads()).toEqual([]);
        expect(h.lines.map((l) => [l.organizationId, l.outcome])).toEqual(h.orgs.map((o) => [o, 'deferred']));
    });

    it('the cap holds across chunks, oldest due first within an org, as before', async () => {
        h.orgs = Array.from({ length: 120 }, (_, i) => orgId(i + 1));
        h.fake.tables.operation_series = h.orgs.map((o) => series(o));
        const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
        expect(r).toMatchObject({ series: SERIES_FILL_CAP, deferred: true });
        expect(orgReads()).toHaveLength(SERIES_FILL_CAP);
        expect(orgReads().map(orgOf)).toEqual(h.orgs.slice(0, SERIES_FILL_CAP));
    });
});

describe('a pre-read that cannot tell reads every org of its chunk', () => {
    it('a failed pre-read: each org of the chunk is read, and the due series is still filled', async () => {
        h.orgs = [orgId(1), orgId(2), orgId(3)];
        h.fake.tables.operation_series = [series(orgId(3))];
        h.fake.failOn('operation_series', 1);
        const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
        expect(r).toMatchObject({ series: 1, halted: 1 });
        expect(orgReads().map(orgOf)).toEqual(h.orgs);
    });

    it('a pre-read that throws: the fill does not throw, and each org of the chunk is read and filled', async () => {
        h.orgs = [orgId(1), orgId(2), orgId(3)];
        h.fake.tables.operation_series = [series(orgId(3))];
        const restore = failPreReads('throw');
        try {
            const r = await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
            expect(r).toMatchObject({ series: 1, halted: 1 });
        } finally {
            restore();
        }
        expect(orgReads().map(orgOf)).toEqual(h.orgs);
    });

    it('a full pre-read: each org of the chunk is read', async () => {
        h.orgs = [orgId(1), orgId(2)];
        h.fake.tables.operation_series = Array.from({ length: SERIES_DUE_PRE_READ_PAGE }, () => series(orgId(2), { next_make_at: at(-2 * HOUR) }));
        expect(await orgsWithDueSeries(h.orgs, at(0))).toBeNull();
        h.fake.calls = [];
        await runOperationSeriesFill({ nowMs: NOW, stopAtMs: Number.MAX_SAFE_INTEGER });
        expect(orgReads().map(orgOf)).toEqual(h.orgs);
    });
});

describe('one definition: the pre-read names exactly the orgs whose own read finds a series due', () => {
    it('over every combination of stopped and clock, in and out of the chunk', async () => {
        const orgs = Array.from({ length: 8 }, (_, i) => orgId(i + 1));
        const clocks = [null, at(-HOUR), at(0), at(1), at(HOUR)];
        const stops = [null, at(-HOUR)];
        // Org n holds the combination n (and org 8, outside the chunk, holds a due one).
        const combos = clocks.flatMap((c) => stops.map((s) => ({ next_make_at: c, stopped_at: s })));
        orgs.slice(0, 7).forEach((o, i) => {
            h.fake.tables.operation_series.push(series(o, combos[i]), series(o, combos[(i + 3) % combos.length]));
        });
        h.fake.tables.operation_series.push(series(orgs[7]));
        const chunk = orgs.slice(0, 7);
        const named = (await orgsWithDueSeries(chunk, at(0)))!;
        const byOwnRead = new Set<string>();
        for (const o of chunk) {
            const { data } = await applyDueSeries(supabase.from('operation_series').select('id').eq('organization_id', o), at(0));
            if (((data ?? []) as unknown[]).length > 0) byOwnRead.add(o);
        }
        expect([...named].sort()).toEqual([...byOwnRead].sort());
        expect(named.size).toBeGreaterThan(0);
        expect(named.size).toBeLessThan(chunk.length);
        expect(named.has(orgs[7])).toBe(false);
    });
});

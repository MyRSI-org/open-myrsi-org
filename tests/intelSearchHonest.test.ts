import { describe, it, expect, vi, beforeEach } from 'vitest';

// The search used to fetch 50 rows under the clearance filter and drop marker-compartmented
// reports in JS AFTER the cap: no order, the Supabase error dropped (a failure read as "no
// results"), and a bare array. Any "more exist" signal computed from that window is a clearance
// oracle: 6 hits beside "truncated" proves compartmented reports contain the term. The marker gate
// now runs IN the query as a PostgREST anti-join, so the window IS the viewer's visible set.
//
// These tests run the real searchIntelReports against a PostgREST-shaped fake that EVALUATES the
// query (tests/fixtures/intelPostgrestFake.ts): the aliased filtered embed, `alias=is.null`, the
// empty-held case with no not.in leg, max-rows trimming, and column checks.

import { makeIntelFake, report, type FakeViewer, type IntelFixtureReport } from './fixtures/intelPostgrestFake';

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown } },
    logs: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'debug', msg, fields }); },
        info: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'info', msg, fields }); },
        warn: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'warn', msg, fields }); },
        error: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'error', msg, fields }); },
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => {
                if (!h.fake) throw new Error('no fake installed');
                return h.fake.client.from(t);
            },
        },
        broadcastToOrg: () => undefined,
    };
});

import { searchIntelReports, INTEL_SEARCH_CAP } from '../lib/db/intel';
import { intelActions } from '../api/actions/intel';

const ORG = 'org-1';
const WIRE_KEYS = ['cap', 'oldestIncludedAt', 'queryUsed', 'reports', 'truncated'];

let fake: ReturnType<typeof makeIntelFake>;
function install(reports: IntelFixtureReport[], opts: { maxRows?: number } = {}) {
    fake = makeIntelFake(opts);
    fake.state.reports = reports;
    h.fake = fake;
}

const holds = (...ids: number[]): FakeViewer => ({
    id: 5, permissions: ['intel:view'], clearanceLevel: { level: 5 }, limitingMarkers: ids.map((id) => ({ id })),
});
const manager: FakeViewer = { id: 6, permissions: ['intel:view', 'intel:manage'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const admin: FakeViewer = { id: 7, permissions: ['admin:access'], clearanceLevel: null, limitingMarkers: [] };

// Two reads under ONE gate: by what a report holds, then by the handle of the subject it is on. They may differ only in the
// words they match, so what is asserted of the first holds for the second.
const searchReq = () => {
    const reqs = fake.state.requests.filter((r) => r.table === 'intel_reports');
    expect(reqs).toHaveLength(2);
    const gate = (r: (typeof reqs)[number]) => ({ calls: r.calls.filter(([m, c]) => !(m === 'ilike' || String(c).startsWith('target_id.ilike.'))), orders: r.orders, limit: r.limit, unheld: r.select.includes('unheld:') });
    expect(gate(reqs[1])).toEqual(gate(reqs[0]));
    return reqs[0];
};
// The anti-join's calls.
const callsNamed = (name: string) => searchReq().calls.filter(([m, c]) => m === name && c !== 'record_kind');
const errors = () => h.logs.filter((l) => l.level === 'error');
const newestFirst = (rows: IntelFixtureReport[]) =>
    [...rows].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));

beforeEach(() => {
    h.logs.length = 0;
    install([]);
});

describe('intel:search — the wire is five keys and no count of anything', () => {
    it('a search with matches', async () => {
        install([report(1), report(2)]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds());
        expect(Object.keys(res).sort()).toEqual(WIRE_KEYS);
        expect(res.cap).toBe(INTEL_SEARCH_CAP);
        expect(INTEL_SEARCH_CAP).toBe(50);
    });

    it('a term with nothing searchable', async () => {
        const res = await searchIntelReports('!!!', undefined, ORG, holds());
        expect(Object.keys(res).sort()).toEqual(WIRE_KEYS);
    });

    it('the tripwire path (a PostgREST that ignores the anti-join)', async () => {
        install([report(1), report(2, { markers: [9] })]);
        fake.state.ignoreEmbedFilters = true;
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds());
        expect(Object.keys(res).sort()).toEqual(WIRE_KEYS);
        for (const k of Object.keys(res)) expect(k).not.toMatch(/withheld|hidden|total|count/i);
    });
});

describe('THE ORACLE CASE — compartmented matches are never counted, cut or dated', () => {
    // 45 reports carrying marker 9 (the viewer holds 7) match the term and are NEWER than the 6
    // the viewer may read. After-the-cap filtering would fetch 45 hidden + 6 visible = 51 rows.
    const visible = Array.from({ length: 6 }, (_, i) => report(i + 1));
    const hidden = Array.from({ length: 45 }, (_, i) => report(100 + i, { markers: [9] }));

    it('6 visible + 45 hidden: exactly the 6, not truncated, and no hidden row left the database', async () => {
        install([...visible, ...hidden]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(7));
        expect(res.reports.map((r) => r.id)).toEqual(newestFirst(visible).map((r) => r.id));
        expect(res.truncated).toBe(false);
        expect(res.oldestIncludedAt).toBe(visible[0].created_at);
        const hiddenIds = new Set(hidden.map((r) => r.id));
        expect(fake.state.served.filter((id) => hiddenIds.has(id))).toEqual([]);
        expect(errors()).toEqual([]);
    });

    it('hidden matches do not starve the window: 51 visible under 45 newer hidden → 50 + truncated', async () => {
        const many = Array.from({ length: 51 }, (_, i) => report(i + 1));
        install([...many, ...hidden]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(7));
        expect(res.reports).toHaveLength(50);
        expect(res.truncated).toBe(true);
        const ordered = newestFirst(many);
        expect(res.reports.map((r) => r.id)).toEqual(ordered.slice(0, 50).map((r) => r.id));
        expect(res.oldestIncludedAt).toBe(ordered[49].created_at);
    });
});

describe('the anti-join (the shapes probe-antijoin.mjs proved, plus holds-some-not-all)', () => {
    const A = report(1, { markers: [7, 8] });
    const B = report(2, { markers: [8] });
    const C = report(3);
    const D = report(4, { markers: [9] });
    const ids = (res: { reports: Array<{ id: string }> }) => res.reports.map((r) => r.id).sort();

    beforeEach(() => install([A, B, C, D]));

    it('holds all of a report\'s markers → kept, and its plain embed still lists every marker', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(7, 8));
        expect(ids(res)).toEqual([A.id, B.id, C.id].sort());
        expect(res.reports.find((r) => r.id === A.id)?.limitingMarkers?.map((m) => m.id).sort()).toEqual([7, 8]);
        expect(callsNamed('not')).toEqual([['not', 'unheld.marker_id', 'in', '(7,8)']]);
        expect(callsNamed('is')).toEqual([['is', 'unheld', null]]);
        expect(searchReq().select).toContain('unheld:intel_report_limiting_markers(marker_id)');
    });

    it('holds some but not all → dropped (AND-all)', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(7));
        expect(ids(res)).toEqual([C.id]);
    });

    it('holds none → every marked report dropped, and the query has NO not.in leg', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds());
        expect(ids(res)).toEqual([C.id]);
        expect(callsNamed('not')).toEqual([]);
        expect(callsNamed('is')).toEqual([['is', 'unheld', null]]);
    });

    it('holds only an unrelated marker → marked reports dropped', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(42));
        expect(ids(res)).toEqual([C.id]);
        expect(callsNamed('not')).toEqual([['not', 'unheld.marker_id', 'in', '(42)']]);
    });

    it('no viewer → fails closed: unmarked, unclassified only', async () => {
        install([A, C, report(5, { classification_level: 2 })]);
        const res = await searchIntelReports('Kestrel', undefined, ORG);
        expect(ids(res)).toEqual([C.id]);
    });

    it('an intel:manage viewer bypasses: no anti-join, every report', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, manager);
        expect(ids(res)).toEqual([A.id, B.id, C.id, D.id].sort());
        expect(searchReq().select).not.toContain('unheld');
        expect(callsNamed('not')).toEqual([]);
        expect(callsNamed('is')).toEqual([]);
    });

    it('admin:access no longer bypasses: gated like anyone at its clearance, NO count of what it lost', async () => {
        const res = await searchIntelReports('Kestrel', undefined, ORG, admin);
        expect(ids(res)).toEqual([C.id]);
        expect(searchReq().select).toContain('unheld');
        expect(Object.keys(res).sort()).toEqual(WIRE_KEYS);
    });

    it('only safe-integer marker ids are interpolated into the filter', async () => {
        const viewer: FakeViewer = {
            id: 5, permissions: ['intel:view'], clearanceLevel: { level: 5 },
            limitingMarkers: [{ id: 7 }, { id: '7),id.not.is.null' as unknown as number }, { id: 1.5 }, { id: Number.NaN }, { id: 7 }],
        };
        await searchIntelReports('Kestrel', undefined, ORG, viewer);
        expect(callsNamed('not')).toEqual([['not', 'unheld.marker_id', 'in', '(7)']]);
    });
});

describe('the window — newest first, cap + 1, truncated from rows the viewer may read', () => {
    it('orders created_at desc then id desc and asks for 51', async () => {
        await searchIntelReports('Kestrel', undefined, ORG, holds());
        expect(searchReq().orders).toEqual([{ col: 'created_at', ascending: false }, { col: 'id', ascending: false }]);
        expect(searchReq().limit).toBe(INTEL_SEARCH_CAP + 1);
    });

    for (const maxRows of [1000, 60]) {
        it(`exactly 50 matches is complete, not truncated (max-rows ${maxRows})`, async () => {
            install(Array.from({ length: 50 }, (_, i) => report(i + 1)), { maxRows });
            const res = await searchIntelReports('Kestrel', undefined, ORG, holds());
            expect(res.reports).toHaveLength(50);
            expect(res.truncated).toBe(false);
        });

        it(`51 matches → the newest 50 and truncated (max-rows ${maxRows})`, async () => {
            const rows = Array.from({ length: 51 }, (_, i) => report(i + 1));
            install(rows, { maxRows });
            const res = await searchIntelReports('Kestrel', undefined, ORG, holds());
            expect(res.reports).toHaveLength(50);
            expect(res.truncated).toBe(true);
            expect(res.reports[0].id).toBe(rows[50].id);
            expect(res.oldestIncludedAt).toBe(rows[1].created_at);
        });
    }

    it('reports created in the same instant are cut by id, the same way every time', async () => {
        const stamp = '2026-02-01T00:00:00.000Z';
        const rows = Array.from({ length: 52 }, (_, i) => report(i + 1, { created_at: stamp }));
        install(rows);
        const first = await searchIntelReports('Kestrel', undefined, ORG, holds());
        const expected = [...rows].map((r) => r.id).sort().reverse().slice(0, 50);
        expect(first.reports.map((r) => r.id)).toEqual(expected);
    });

    it('an empty answer is complete: no reports, not truncated, no oldest', async () => {
        const res = await searchIntelReports('Nothing', undefined, ORG, holds());
        expect(res).toEqual({ reports: [], truncated: false, cap: 50, oldestIncludedAt: null, queryUsed: 'Nothing' });
    });
});

describe('the term', () => {
    it('nothing searchable → queryUsed "" and NO query is issued', async () => {
        const res = await searchIntelReports('東京', undefined, ORG, holds());
        expect(res).toEqual({ reports: [], truncated: false, cap: 50, oldestIncludedAt: null, queryUsed: '' });
        expect(fake.state.requests).toEqual([]);
    });

    it('queryUsed is what was actually searched', async () => {
        const res = await searchIntelReports("  O'Brien  ", undefined, ORG, holds());
        expect(res.queryUsed).toBe('OBrien');
        expect(callsNamed('or').map(([, s]) => s)).toContain('target_id.ilike.%OBrien%,summary.ilike.%OBrien%,tags.cs.{OBrien}');
    });

    it('a non-string query searches nothing', async () => {
        const res = await searchIntelReports({ toString: () => 'Kestrel' } as unknown as string, undefined, ORG, holds());
        expect(res.queryUsed).toBe('');
        expect(fake.state.requests).toEqual([]);
    });
});

describe('a report an officer moved is found by the subject it is on now', () => {
    it('by its present handle as by the one it was filed under, once, among the newest, and never one the viewer may not read', async () => {
        const moved = report(5, { target_id: 'Targit', on_handle: 'Target', summary: 'Seen at Yela.' });
        const both = report(4, { target_id: 'Target_2', on_handle: 'Target_2', summary: 'Seen at Yela.' });
        const sealed = report(9, { target_id: 'Targit', on_handle: 'Target', summary: 'Seen at Yela.', markers: [9] });
        install([both, moved, sealed]);
        expect((await searchIntelReports('Target', undefined, ORG, holds())).reports.map((r) => r.id)).toEqual([moved.id, both.id]);
        expect((await searchIntelReports('Targit', undefined, ORG, holds())).reports.map((r) => r.id)).toEqual([moved.id]);
        expect(fake.state.served).not.toContain(sealed.id);
    });

    it('the cut is the newest 50 of both reads together, and a further match in either proves it', async () => {
        const filed = Array.from({ length: 30 }, (_, i) => report(2 * i + 1, { target_id: 'Target', on_handle: 'Elsewhere', summary: 'Seen.' }));
        const named = Array.from({ length: 21 }, (_, i) => report(2 * i + 2, { target_id: 'Targit', on_handle: 'Target', summary: 'Seen.' }));
        install([...filed, ...named]);
        const res = await searchIntelReports('Target', undefined, ORG, holds());
        expect(res.reports.map((r) => r.id)).toEqual(newestFirst([...filed, ...named]).slice(0, 50).map((r) => r.id));
        expect(res.truncated).toBe(true);
    });
});

describe('failure is loud, and the term is never logged', () => {
    it('a database error throws — never an empty answer', async () => {
        install([report(1)]);
        fake.state.failWith = { code: '57014', message: 'canceling statement due to statement timeout near summary ilike %Kestrel%' };
        await expect(searchIntelReports('Kestrel', undefined, ORG, holds())).rejects.toThrow('Intel search failed');
        expect(errors()).toHaveLength(1);
        expect(errors()[0].fields).toEqual({ organizationId: ORG, code: '57014' });
        expect(JSON.stringify(h.logs)).not.toMatch(/Kestrel/i);
    });

    it('the tripwire: the JS gate still holds, logs the org and a count, never the term', async () => {
        const visible = Array.from({ length: 6 }, (_, i) => report(i + 1));
        const hidden = Array.from({ length: 45 }, (_, i) => report(100 + i, { markers: [9] }));
        install([...visible, ...hidden]);
        fake.state.ignoreEmbedFilters = true;
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(7));
        const hiddenIds = new Set(hidden.map((r) => r.id));
        expect(res.reports.filter((r) => hiddenIds.has(r.id))).toEqual([]);
        expect(res.reports).toHaveLength(6);
        expect(res.truncated).toBe(false);
        expect(res.oldestIncludedAt).toBe(visible[0].created_at);
        expect(errors()).toHaveLength(1);
        expect(errors()[0].fields).toEqual({ organizationId: ORG, dropped: 45 });
        expect(JSON.stringify(h.logs)).not.toMatch(/Kestrel/i);
    });

    it('another org\'s report is never returned, for a bypass viewer either', async () => {
        const mine = report(1);
        const theirs = report(2, { organization_id: 'org-2' });
        install([mine, theirs]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, manager);
        expect(res.reports.map((r) => r.id)).toEqual([mine.id]);
        expect(callsNamed('eq')).toContainEqual(['eq', 'organization_id', ORG]);
    });

    it('a missing org throws before any query', async () => {
        await expect(searchIntelReports('Kestrel', undefined, undefined, holds())).rejects.toThrow(/organizationId is required/);
        expect(fake.state.requests).toEqual([]);
    });
});

describe('threat and classified filters run in the query, before the cap', () => {
    it('Critical finds the 3 older Critical reports under 60 newer Low ones', async () => {
        const low = Array.from({ length: 60 }, (_, i) => report(100 + i));
        const critical = Array.from({ length: 3 }, (_, i) => report(i + 1, { threat_level: 'Critical' }));
        install([...low, ...critical]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(), { threatLevel: 'Critical' as never });
        expect(res.reports.map((r) => r.id).sort()).toEqual(critical.map((r) => r.id).sort());
        expect(res.truncated).toBe(false);
    });

    it('classifiedOnly keeps level > 0 (not 0, not null) under 55 newer unclassified', async () => {
        const plain = Array.from({ length: 55 }, (_, i) => report(100 + i));
        const nulls = [report(90, { classification_level: null })];
        const classified = Array.from({ length: 3 }, (_, i) => report(i + 1, { classification_level: 2 }));
        install([...plain, ...nulls, ...classified]);
        const res = await searchIntelReports('Kestrel', undefined, ORG, holds(), { classifiedOnly: true });
        expect(res.reports.map((r) => r.id).sort()).toEqual(classified.map((r) => r.id).sort());
    });
});

describe('the intel:search handler', () => {
    const run = (payload: Record<string, unknown>) =>
        (intelActions['intel:search'] as (p: unknown) => Promise<unknown>)({ query: 'Kestrel', organizationId: ORG, ...payload });

    it('refuses an unknown threat level before any query', async () => {
        await expect(run({ threatLevel: 'Apocalyptic' })).rejects.toThrow('Unknown threat level.');
        await expect(run({ threatLevel: ['Critical'] })).rejects.toThrow('Unknown threat level.');
        expect(fake.state.requests).toEqual([]);
    });

    it('passes a valid threat level into the query', async () => {
        await run({ threatLevel: 'Critical' });
        expect(callsNamed('eq')).toContainEqual(['eq', 'threat_level', 'Critical']);
    });

    it('narrows to classified only on a literal true', async () => {
        await run({ classifiedOnly: 'true' });
        expect(callsNamed('gt')).toEqual([]);
        fake.state.requests.length = 0;
        await run({ classifiedOnly: true });
        expect(callsNamed('gt')).toEqual([['gt', 'classification_level', 0]]);
    });

    it('returns the five-key result', async () => {
        install([report(1)]);
        const res = await run({});
        expect(Object.keys(res as object).sort()).toEqual(WIRE_KEYS);
    });
});

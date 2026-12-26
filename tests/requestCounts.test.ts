import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The six counted tabs are HEAD COUNTS under the same viewer scope as the list; never an org-wide total for a
 * row-scoped viewer; and `_meta` says whether the 200-row window is the whole story. The ALL tab adds a
 * seventh: the whole scope, no state predicate, and `_meta` carries the window's last row (stamp AND id) as the
 * tab's first page cursor. The stub here knows no embed, so these are the counts read one by one; the one read
 * of all seven is tests/orgListsOneRead.test.ts. The page itself is pinned in tests/requestsPage.test.ts.
 *
 * Pre-fix, ServiceRequestsView derived every badge from the capped list with no
 * saturation signal, so a busy org's counts silently under-counted. These run the REAL
 * getRequestsState against a row-store stub that honours eq / in / is / not / gte / or,
 * counts in head mode, and records every `.or()` so the scope of each count is provable.
 */

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        /** `.or()` strings, per table, in the order the reader issued them. */
        orFilters: {} as Record<string, string[]>,
        /** Head-count queries issued, with their predicates, for the scope assertions. */
        counts: [] as Array<{ table: string; preds: string[] }>,
        /** Fail the NEXT count on service_requests with this error (then cleared). */
        nextCountError: null as { code: string; message: string } | null,
    };

    type Pred = { op: string; col: string; val: unknown };
    /** Split a PostgREST filter list on its TOP-LEVEL commas only — `id.in.(a,b)` and `and(x,y)` nest. */
    const splitTopLevel = (s: string): string[] => {
        const out: string[] = [];
        let depth = 0;
        let cur = '';
        for (const ch of s) {
            if (ch === '(') depth++;
            if (ch === ')') depth--;
            if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
            cur += ch;
        }
        out.push(cur);
        return out;
    };
    const orClause = (r: Row, clause: string): boolean => {
        const and = /^and\((.*)\)$/.exec(clause);
        if (and) return splitTopLevel(and[1]).every(c => orClause(r, c));
        const eq = /^([a-z_]+)\.eq\.(.+)$/.exec(clause);
        if (eq) return String(r[eq[1]]) === eq[2];
        const lt = /^([a-z_]+)\.lt\.(.+)$/.exec(clause);
        if (lt) return String(r[lt[1]]) < lt[2];
        const inList = /^([a-z_]+)\.in\.\((.*)\)$/.exec(clause);
        if (inList) return inList[2].split(',').includes(String(r[inList[1]]));
        throw new Error(`stub: unmodelled or() clause ${clause}`);
    };
    const isNull = (v: unknown) => v === null || v === undefined;
    const matches = (r: Row, preds: Pred[]) => preds.every(p => {
        switch (p.op) {
            case 'eq': return String(r[p.col]) === String(p.val);
            case 'in': return (p.val as unknown[]).map(String).includes(String(r[p.col]));
            case 'is': return p.val === null ? isNull(r[p.col]) : r[p.col] === p.val;
            case 'not-is': return p.val === null ? !isNull(r[p.col]) : r[p.col] !== p.val;
            case 'gte': return !isNull(r[p.col]) && String(r[p.col]) >= String(p.val);
            case 'or': return splitTopLevel(String(p.val)).some(c => orClause(r, c));
            default: throw new Error(`stub: unmodelled predicate ${p.op}`);
        }
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let countMode = false;
        let limitN = Infinity;
        const orders: Array<{ col: string; ascending: boolean }> = [];

        const settle = () => {
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (countMode) {
                state.counts.push({ table, preds: preds.map(p => `${p.op}:${p.col}`) });
                if (table === 'service_requests' && state.nextCountError) {
                    const error = state.nextCountError;
                    state.nextCountError = null;
                    return { data: null, count: null, error };
                }
                return { data: null, count: matched.length, error: null };
            }
            for (const o of [...orders].reverse()) {
                matched.sort((a, b) => {
                    const c = String(a[o.col]).localeCompare(String(b[o.col]));
                    return o.ascending ? c : -c;
                });
            }
            return { data: matched.slice(0, limitN), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (_cols: unknown, opts?: { head?: boolean; count?: string }) => { if (opts?.head || opts?.count) countMode = true; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: (col: string, op: string, val: unknown) => { preds.push({ op: `not-${op}`, col, val }); return builder; },
            gte: (col: string, val: unknown) => { preds.push({ op: 'gte', col, val }); return builder; },
            or: (expr: string) => { (state.orFilters[table] ||= []).push(expr); preds.push({ op: 'or', col: '', val: expr }); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { orders.push({ col, ascending: opts?.ascending ?? true }); return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            single: async () => { const s = settle(); return { data: (s.data as Row[] | null)?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
        };
        return builder;
    }

    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn(), child: (): unknown => logger };
    return { state, supabase: { from: (t: string) => makeBuilder(t) }, warn, logger };
});

// The board rule refuses the system Client ROLE ID first: the org's roles are placed here, the board's readers carry a
// non-Client role (3, the Dispatcher), and the Client is role 1.
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common.js')>()),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
// A fixed clock: 2026-09-20 15:30 UTC. "Today" begins at 2026-09-20T00:00:00Z.
const NOW = Date.parse('2026-09-20T15:30:00Z');

const DISPATCHER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch'] };
const CLIENT = { id: 42, permissions: ['request:create', 'request:cancel', 'request:rate'] };
// A member off the board (the Member role, no board perm): a crew seat widens their scope; a Client is never widened.
const RESPONDER = { id: 42, roleId: 2, permissions: ['request:create', 'request:cancel', 'request:rate'] };

let seq = 0;
const req = (over: Record<string, unknown>) => ({
    id: `SR-${String(++seq).padStart(6, '0')}`,
    organization_id: ORG,
    client_id: 1,
    status: 'Submitted',
    queued_reason: null,
    closed_at: null,
    created_at: `2026-09-20T10:${String(seq % 60).padStart(2, '0')}:00Z`,
    request_responders: [],
    statusHistory: [],
    ...over,
});

const seedBoard = () => {
    h.state.rows.service_requests = [
        // FILED (needs triage) × 2, one of them the Client's
        req({ status: 'Submitted', client_id: 42 }),
        req({ status: 'Submitted' }),
        // QUEUED × 2 — Submitted + a reason (0.2a: a facet, not an enum value)
        req({ status: 'Submitted', queued_reason: 'no_units', client_id: 42 }),
        req({ status: 'Submitted', queued_reason: 'duty_off' }),
        // TRIAGED (open, in no other tab)
        req({ status: 'Triaged' }),
        // ACCEPTED × 1, EN ROUTE × 2
        req({ status: 'Accepted', client_id: 42 }),
        req({ status: 'In-Progress' }),
        req({ status: 'In-Progress' }),
        // CLOSED today × 3 (one is the Client's), closed yesterday × 1, closed at 23:59 yesterday × 1
        req({ status: 'Success', closed_at: '2026-09-20T09:00:00Z', client_id: 42 }),
        req({ status: 'Cancelled', closed_at: '2026-09-20T00:00:00Z' }),
        req({ status: 'Failed', closed_at: '2026-09-20T15:00:00Z' }),
        req({ status: 'Success', closed_at: '2026-09-19T23:59:59Z' }),
        req({ status: 'Refused', closed_at: '2026-09-18T12:00:00Z' }),
        // A terminal row with NO closed_at (pre-003, never backfilled) — not "today"
        req({ status: 'Aborted', closed_at: null }),
        // Another org's rows must count for nobody
        req({ status: 'Submitted', organization_id: OTHER_ORG }),
        req({ status: 'Success', closed_at: '2026-09-20T12:00:00Z', organization_id: OTHER_ORG, client_id: 42 }),
    ];
    h.state.rows.request_responders = [];
};

beforeEach(() => {
    seq = 0;
    h.state.rows = {};
    h.state.orFilters = {};
    h.state.counts = [];
    h.state.nextCountError = null;
    h.warn.mockClear();
    seedBoard();
});

describe('the six head counts, and ALL as the seventh', () => {
    it('a board viewer counts the whole org — and only this org', async () => {
        const db = await import('../lib/db.js');
        const { counts } = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(counts).toEqual({
            open: 8,           // 2 filed + 2 queued + 1 triaged + 1 accepted + 2 en route
            needs_triage: 2,
            queued: 2,
            accepted: 1,
            en_route: 2,
            closed_today: 3,   // 09:00, 00:00 (the boundary is inclusive) and 15:00 today
            all: 14,           // every row in this org — the two foreign rows count for nobody
        });
        expect(h.state.orFilters.service_requests).toBeUndefined();
    });

    it('every count is a head count, and there are exactly seven of them', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState(ORG, DISPATCHER, NOW);
        const heads = h.state.counts.filter(c => c.table === 'service_requests');
        expect(heads).toHaveLength(7);
        for (const c of heads) expect(c.preds).toContain('eq:organization_id');
    });

    it('ALL is the one head count with NO state predicate — the org filter alone for a board viewer', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState(ORG, DISPATCHER, NOW);
        const heads = h.state.counts.filter(c => c.table === 'service_requests');
        const bare = heads.filter(c => c.preds.length === 1 && c.preds[0] === 'eq:organization_id');
        // Exactly one such head — six tabs each carry a status/reason/stamp predicate.
        expect(bare).toHaveLength(1);
        expect(heads.filter(c => c.preds.length > 1)).toHaveLength(6);
    });

    it('a row-scoped viewer gets THEIR counts, under the same .or() as the list, never the org total', async () => {
        const db = await import('../lib/db.js');
        const { requests, counts } = await db.getRequestsState(ORG, CLIENT, NOW);
        expect(requests.map(r => r.id).sort()).toEqual(['SR-000001', 'SR-000003', 'SR-000006', 'SR-000009']);
        expect(counts).toEqual({ open: 3, needs_triage: 1, queued: 1, accepted: 1, en_route: 0, closed_today: 1, all: 4 });
        // One scope string, applied to the list AND all seven counts: eight identical `.or()`s.
        expect(h.state.orFilters.service_requests).toEqual(Array(8).fill('client_id.eq.42'));
        // …and ALL under that scope is the org filter plus the viewer's `.or()` — nothing else.
        const all = h.state.counts.filter(c => c.table === 'service_requests' && !c.preds.some(p => /status|queued_reason|closed_at/.test(p)));
        expect(all).toHaveLength(1);
        expect(all[0].preds).toEqual(['eq:organization_id', 'or:']);
    });

    it('the responder widening reaches the counts too', async () => {
        h.state.rows.request_responders = [{ request_id: 'SR-000007', user_id: 42, created_at: '2026-09-20T10:00:00Z' }];
        const db = await import('../lib/db.js');
        const { counts } = await db.getRequestsState(ORG, RESPONDER, NOW);
        expect(counts?.en_route).toBe(1);
        expect(counts?.open).toBe(4);
        expect(counts?.all).toBe(5);
        expect(new Set(h.state.orFilters.service_requests)).toEqual(new Set(['client_id.eq.42,id.in.(SR-000007)']));
    });

    it('"closed today" is the closed_at stamp on or after midnight UTC of `now` — never updated_at, never a terminal row without a stamp', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState(ORG, DISPATCHER, NOW);
        const closed = h.state.counts.find(c => c.preds.includes('gte:closed_at'));
        expect(closed).toBeDefined();
        expect(closed?.preds).toEqual(['eq:organization_id', 'in:status', 'gte:closed_at']);
        // The boundary follows the INJECTED clock, not the machine's: one second into the
        // 20th the answer is still 3 (the 00:00:00Z close is inside the day)…
        const early = await db.getRequestsState(ORG, DISPATCHER, Date.parse('2026-09-20T00:00:01Z'));
        expect(early.counts?.closed_today).toBe(3);
        // …and a clock on the 19th moves the boundary back a day, so the 23:59:59 close joins.
        const yesterday = await db.getRequestsState(ORG, DISPATCHER, Date.parse('2026-09-19T23:59:59Z'));
        expect(yesterday.counts?.closed_today).toBe(4);
    });

    it('needs_triage and queued split Submitted on the reason column, never on the enum', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState(ORG, DISPATCHER, NOW);
        const preds = h.state.counts.map(c => c.preds.join(' '));
        expect(preds).toContain('eq:organization_id eq:status is:queued_reason');
        expect(preds).toContain('eq:organization_id eq:status not-is:queued_reason');
    });

    it('a count that cannot be read leaves the counts unknown and the list still arrives', async () => {
        h.state.nextCountError = { code: '42703', message: 'column "queued_reason" does not exist' };
        const db = await import('../lib/db.js');
        const { requests, counts } = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(requests).toHaveLength(14);
        // Never a set with a hole drawn as 0: the queue then counts the rows it holds (RequestsContext).
        expect(counts).toBeNull();
        // The one read, then the one count that failed.
        expect(h.warn).toHaveBeenCalledTimes(2);
        expect(h.warn.mock.calls[0]).toEqual([expect.stringMatching(/one statement/), { organizationId: ORG }]);
        expect(h.warn.mock.calls[1][0]).toMatch(/count failed/);
        // The warn carries the org and the tab, never row content.
        expect(JSON.stringify(h.warn.mock.calls[1][1])).not.toContain('SR-');
    });
});

describe('_meta — the honesty of the window', () => {
    it('reports the cap, what came back, and the oldest row shown — its stamp AND its id (the ALL tab\'s first cursor)', async () => {
        const db = await import('../lib/db.js');
        const { _meta, requests } = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(_meta).toEqual({
            cap: 200,
            returned: 14,
            saturated: false,
            oldestIncludedAt: requests[requests.length - 1].createdAt,
            oldestIncludedId: requests[requests.length - 1].id,
        });
        expect(_meta.oldestIncludedAt).toBe('2026-09-20T10:01:00Z');
        expect(_meta.oldestIncludedId).toBe('SR-000001');
    });

    it('flags saturation the moment the window comes back full', async () => {
        h.state.rows.service_requests = Array.from({ length: 205 }, (_, i) => req({ created_at: `2026-09-${String(1 + (i % 19)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00Z` }));
        const db = await import('../lib/db.js');
        const { _meta, requests, counts } = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(requests).toHaveLength(200);
        expect(_meta.saturated).toBe(true);
        expect(_meta.returned).toBe(200);
        // The counts are head counts over the SCOPE, not the window — they see past the cap.
        expect(counts?.open).toBe(205);
        expect(counts?.needs_triage).toBe(205);
        // ALL is the total the paged tail counts towards: the scope, never the window.
        expect(counts?.all).toBe(205);
        // The boundary the page starts from is the window's last row, both halves.
        expect(_meta.oldestIncludedAt).toBe(requests[199].createdAt);
        expect(_meta.oldestIncludedId).toBe(requests[199].id);
    });

    // A responder whose OWN assignment scope hit its cap (200) holds a window that is short of
    // 200 rows and still not their whole board — the scope `.or()` only names their newest 200
    // assignments. The bit is the viewer's own scope, so it tells them nothing about anyone
    // else's rows.
    it('a responder whose own assignment scope saturated gets saturated: true on a short window', async () => {
        h.state.rows.service_requests = Array.from({ length: 5 }, (_, i) => req({ id: `SR-${String(900 + i).padStart(6, '0')}` }));
        h.state.rows.request_responders = Array.from({ length: 200 }, (_, i) => ({
            request_id: `SR-${String(1000 + i).padStart(6, '0')}`, user_id: 42, created_at: '2026-09-20T10:00:00Z',
        }));
        const db = await import('../lib/db.js');
        const { _meta } = await db.getRequestsState(ORG, RESPONDER, NOW);
        expect(_meta.returned).toBeLessThan(200);
        expect(_meta.saturated).toBe(true);
    });

    it('…and 199 assignments is not saturated (the bit is the scope cap, nothing wider)', async () => {
        h.state.rows.request_responders = Array.from({ length: 199 }, (_, i) => ({
            request_id: `SR-${String(1000 + i).padStart(6, '0')}`, user_id: 42, created_at: '2026-09-20T10:00:00Z',
        }));
        const db = await import('../lib/db.js');
        const { _meta } = await db.getRequestsState(ORG, CLIENT, NOW);
        expect(_meta.saturated).toBe(false);
        // A board viewer's scope is the org — there is no responder scope to saturate.
        const board = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(board._meta.saturated).toBe(false);
    });

    it('an empty scope has no oldest row', async () => {
        h.state.rows.service_requests = [];
        const db = await import('../lib/db.js');
        const { _meta, counts } = await db.getRequestsState(ORG, DISPATCHER, NOW);
        expect(_meta).toEqual({ cap: 200, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null });
        expect(counts).toEqual({ open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 0 });
    });

    it('fails CLOSED for a viewer with no identity: zero rows, zero counts, no query', async () => {
        const db = await import('../lib/db.js');
        const out = await db.getRequestsState(ORG, { permissions: ['request:create'] }, NOW);
        expect(out).toEqual({
            requests: [],
            counts: { open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 0 },
            _meta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null },
        });
        expect(h.state.counts).toEqual([]);
    });
});

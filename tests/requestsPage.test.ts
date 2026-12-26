import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

/**
 * The ALL tab's page past the newest-200 window — getRequestsPage in lib/db.ts.
 *
 * The page is a KEYSET read: everything strictly older than the cursor (the last row the
 * viewer has, as `created_at` VERBATIM plus `id`) in the SAME total order the window
 * uses (`created_at desc, id desc`), so a same-stamp tie is broken the same way on both
 * sides of the boundary and a row is never skipped or repeated. Read parity with
 * getRequestsState is the whole point; a page that ran wider than the window would be a
 * slower route to the org's board.
 *
 * These run the REAL reader and the REAL mapper against a row-store stub that honours
 * eq / in / or (incl. `lt` and nested `and(...)`, split on TOP-LEVEL commas), orders and
 * limits, and records every `.or()` and `.limit()` so the keyset and the clamp are
 * provable. The handler (api/query.ts `requests_page`) is pinned in
 * tests/requestBoardScope.test.ts.
 */

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        /** `.or()` strings, per table, in the order the reader issued them. */
        orFilters: {} as Record<string, string[]>,
        /** Every LIST query settled on service_requests: the `.limit()` it carried and its order. */
        lists: [] as Array<{ table: string; limit: number; orders: string[] }>,
        /** Head-count queries issued — a page must issue none. */
        counts: [] as Array<{ table: string }>,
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
                state.counts.push({ table });
                return { data: null, count: matched.length, error: null };
            }
            for (const o of [...orders].reverse()) {
                matched.sort((a, b) => {
                    const c = String(a[o.col]).localeCompare(String(b[o.col]));
                    return o.ascending ? c : -c;
                });
            }
            if (table === 'service_requests') state.lists.push({ table, limit: limitN, orders: orders.map(o => `${o.col}:${o.ascending ? 'asc' : 'desc'}`) });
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

const DISPATCHER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:view:feedback'] };
/** Board perms but NOT request:view:feedback — the feedback boundary inside the board. */
const MEMBER = { id: 7, roleId: 3, permissions: ['request:accept', 'request:start', 'request:complete'] };
const CLIENT = { id: 42, permissions: ['request:create', 'request:cancel', 'request:rate'] };
// A member off the board (the Member role, no board perm): a crew seat widens their scope; a Client is never widened.
const RESPONDER = { id: 42, roleId: 2, permissions: ['request:create', 'request:cancel', 'request:rate'] };

// Stamps in the PostgREST timestamptz form — microseconds and a `+00:00` offset — because
// that is what the window states as `oldestIncludedAt` and what the client echoes back.
const T = (hhmmss: string, micros = '000000', day = '20') => `2026-09-${day}T${hhmmss}.${micros}+00:00`;

const HIDDEN_NOTE = 'INTERNAL-ONLY: send the trainee';
const SHOWN_NOTE = 'Crew is ten minutes out';
const FEEDBACK = 'Lead responder rammed my Cutlass.';
const DISPATCHER_EMBED = { id: 9, name: 'Dee Dispatcher', avatar_url: 'd.png', rsi_handle: 'deedispatch', created_at: T('00:00:00') };

const req = (id: string, created_at: string, over: Record<string, unknown> = {}) => ({
    id,
    organization_id: ORG,
    client_id: 1,
    status: 'Success',
    queued_reason: null,
    closed_at: null,
    created_at,
    updated_at: created_at,
    client_feedback: FEEDBACK,
    client_rating: 4,
    operation_id: 'op-uuid-1',
    request_responders: [],
    statusHistory: [
        { status: 'Submitted', updated_at: created_at, note: 'Request created', client_visible: true, updated_by: { ...DISPATCHER_EMBED } },
        { status: 'Triaged', updated_at: created_at, note: HIDDEN_NOTE, client_visible: false, updated_by: { ...DISPATCHER_EMBED } },
        { status: 'Triaged', updated_at: created_at, note: SHOWN_NOTE, client_visible: true, updated_by: { ...DISPATCHER_EMBED } },
    ],
    ...over,
});

// The total order (created_at desc, id desc) reads: 6, 5, 4, 3, 2, 1, 7. Rows 2/3/4 tie on
// the stamp; row 5 carries microseconds; row 7 is yesterday's. The Client (42) owns 1, 3, 5, 7.
const TIE = T('10:05:00');
const seedBoard = () => {
    h.state.rows.service_requests = [
        req('SR-000001', T('10:00:00'), { client_id: 42 }),
        req('SR-000002', TIE),
        req('SR-000003', TIE, { client_id: 42 }),
        req('SR-000004', TIE),
        req('SR-000005', T('10:11:12', '123456'), { client_id: 42 }),
        req('SR-000006', T('10:20:00')),
        req('SR-000007', T('09:00:00', '000000', '19'), { client_id: 42, closed_at: T('09:30:00', '000000', '19') }),
        // Another org's rows — older than everything — must never page in for anyone.
        req('SR-000008', T('08:00:00', '000000', '01'), { organization_id: OTHER_ORG }),
        req('SR-000009', T('08:00:00', '000000', '01'), { organization_id: OTHER_ORG, client_id: 42 }),
    ];
    h.state.rows.request_responders = [];
};

const cursorOf = (id: string) => {
    const row = h.state.rows.service_requests.find(r => r.id === id);
    if (!row) throw new Error(`fixture ${id} missing`);
    return { before: String(row.created_at), beforeId: String(row.id) };
};

const ids = (page: { requests: { id: string }[] }) => page.requests.map(r => r.id);
/** What api/query.ts actually hands the browser: JSON drops undefined keys. */
const wire = (v: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(v));

// lib/db.js is a heavy first import: taken once here, on a hook's own budget, so a loaded pool's cold import never spends
// the first test's (it timed out at the default once in a combined run and left that test's state to the next).
beforeAll(async () => {
    await import('../lib/db.js');
}, timeBudget(60_000));

beforeEach(() => {
    h.state.rows = {};
    h.state.orFilters = {};
    h.state.lists = [];
    h.state.counts = [];
    h.warn.mockClear();
    seedBoard();
});

describe('the keyset — strictly older than the cursor, in the window\'s total order', () => {
    it('excludes the cursor row and everything newer; includes a same-stamp row with a smaller id', async () => {
        const db = await import('../lib/db.js');
        const page = await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000003'));
        // 4 ties on the stamp with a LARGER id (newer in the order), 5 and 6 are newer stamps.
        expect(ids(page)).toEqual(['SR-000002', 'SR-000001', 'SR-000007']);
        expect(page._meta).toEqual({ limit: 50, returned: 3, hasMore: false, next: { before: T('09:00:00', '000000', '19'), beforeId: 'SR-000007' } });
    });

    it('interpolates the cursor VERBATIM — microseconds and offset intact, never a Date round-trip', async () => {
        const db = await import('../lib/db.js');
        const cursor = cursorOf('SR-000005');
        expect(cursor.before).toBe('2026-09-20T10:11:12.123456+00:00');
        await db.getRequestsPage(ORG, DISPATCHER, cursor);
        expect(h.state.orFilters.service_requests).toEqual([
            'created_at.lt.2026-09-20T10:11:12.123456+00:00,and(created_at.eq.2026-09-20T10:11:12.123456+00:00,id.lt.SR-000005)',
        ]);
    });

    it('orders the page newest first on (created_at, id) and caps it', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000006'), 10);
        expect(h.state.lists).toEqual([{ table: 'service_requests', limit: 10, orders: ['created_at:desc', 'id:desc'] }]);
        // A page is rows only — the counts belong to the window.
        expect(h.state.counts).toEqual([]);
    });

    it('walks the whole scope in pages of two without skipping or repeating a tie, and ends honestly', async () => {
        const db = await import('../lib/db.js');
        const seen: string[] = [];
        let cursor: { before: string; beforeId: string } | null = cursorOf('SR-000006');
        let hops = 0;
        while (cursor) {
            const page = await db.getRequestsPage(ORG, DISPATCHER, cursor, 2);
            seen.push(...ids(page));
            // hasMore is "the page came back full" — the last full page still says so, and
            // the empty page after it is the honest end (returned 0 < 2, next null).
            expect(page._meta.hasMore).toBe(page.requests.length >= 2);
            expect(page._meta.next).toEqual(page.requests.length ? { before: page.requests[page.requests.length - 1].createdAt, beforeId: page.requests[page.requests.length - 1].id } : null);
            cursor = page._meta.next;
            if (++hops > 10) throw new Error('paging did not terminate');
        }
        expect(seen).toEqual(['SR-000005', 'SR-000004', 'SR-000003', 'SR-000002', 'SR-000001', 'SR-000007']);
        expect(hops).toBe(4);
    });

    it('a short page is the end of the scope: hasMore false, next still the last row', async () => {
        const db = await import('../lib/db.js');
        const page = await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000002'), 5);
        expect(ids(page)).toEqual(['SR-000001', 'SR-000007']);
        expect(page._meta).toEqual({ limit: 5, returned: 2, hasMore: false, next: { before: T('09:00:00', '000000', '19'), beforeId: 'SR-000007' } });
    });

    it('a lower-case tiebreak is normalised UP before it meets the filter (ids are stored upper-case)', async () => {
        const db = await import('../lib/db.js');
        const { before } = cursorOf('SR-000003');
        const page = await db.getRequestsPage(ORG, DISPATCHER, { before, beforeId: 'sr-000003' });
        expect(h.state.orFilters.service_requests?.[0]).toContain('id.lt.SR-000003');
        expect(ids(page)).toEqual(['SR-000002', 'SR-000001', 'SR-000007']);
    });
});

describe('read parity with the window — the same scope, the same projection', () => {
    it('a row-scoped viewer\'s page carries the SAME .or(client_id.eq…) scope as their window, then the keyset', async () => {
        const db = await import('../lib/db.js');
        const { _meta } = await db.getRequestsState(ORG, CLIENT);
        const windowScope = h.state.orFilters.service_requests[0];
        expect(windowScope).toBe('client_id.eq.42');
        h.state.orFilters = {};

        const five = cursorOf('SR-000005');
        const page = await db.getRequestsPage(ORG, CLIENT, five);
        // Two `.or()`s on one builder: the viewer's scope FIRST, the keyset second (PostgREST ANDs them).
        expect(h.state.orFilters.service_requests).toEqual([
            windowScope,
            `created_at.lt.${five.before},and(created_at.eq.${five.before},id.lt.SR-000005)`,
        ]);
        // Their own older rows and nobody else's — 2 and 4 are older than the cursor but not theirs.
        expect(ids(page)).toEqual(['SR-000003', 'SR-000001', 'SR-000007']);
        // …and the window's last row IS a valid first cursor for the page: nothing between them.
        expect(_meta.oldestIncludedId).toBe('SR-000007');
        const past = await db.getRequestsPage(ORG, CLIENT, { before: _meta.oldestIncludedAt as string, beforeId: _meta.oldestIncludedId as string });
        expect(past.requests).toEqual([]);
    });

    it('the responder widening reaches the page too', async () => {
        h.state.rows.request_responders = [{ request_id: 'SR-000004', user_id: 42, created_at: TIE }];
        const db = await import('../lib/db.js');
        const page = await db.getRequestsPage(ORG, RESPONDER, cursorOf('SR-000005'));
        expect(h.state.orFilters.service_requests?.[0]).toBe('client_id.eq.42,id.in.(SR-000004)');
        expect(ids(page)).toEqual(['SR-000004', 'SR-000003', 'SR-000001', 'SR-000007']);
    });

    it('another org\'s rows never page in — not for a board viewer, not for the client who filed them', async () => {
        const db = await import('../lib/db.js');
        // Both foreign rows are OLDER than every cursor here, so a missing org filter would surface them.
        const board = await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000007'));
        const own = await db.getRequestsPage(ORG, CLIENT, cursorOf('SR-000007'));
        expect(board.requests).toEqual([]);
        expect(own.requests).toEqual([]);
    });

    it('a non-board viewer with no id gets an empty page and NO query (fail closed)', async () => {
        const db = await import('../lib/db.js');
        const viewers: Array<{ id?: number; permissions?: string[] } | null | undefined> = [null, undefined, { permissions: ['request:create'] }, { id: undefined, permissions: [] }];
        for (const viewer of viewers) {
            const page = await db.getRequestsPage(ORG, viewer, cursorOf('SR-000006'), 20);
            expect(page).toEqual({ requests: [], _meta: { limit: 20, returned: 0, hasMore: false, next: null } });
        }
        expect(h.state.lists).toEqual([]);
        expect(h.state.orFilters.service_requests).toBeUndefined();
    });

    it('a non-board viewer\'s rows pass through projectRequestForViewer: client-visible history only, no operation, no caution match', async () => {
        const db = await import('../lib/db.js');
        const page = await db.getRequestsPage(ORG, CLIENT, cursorOf('SR-000005'));
        expect(page.requests).toHaveLength(3);
        for (const r of page.requests.map(wire)) {
            expect(r).not.toHaveProperty('cautionMatch');
            expect(r).not.toHaveProperty('operationId');
            // The rows are this client's own: the words they wrote with their rating come back to them.
            expect(r.clientId).toBe(42);
            expect(r.clientFeedback).toBe(FEEDBACK);
            const history = r.statusHistory as Array<{ note?: string; clientVisible: boolean; updatedBy?: Record<string, unknown> }>;
            expect(history.map(e => e.note)).toEqual(['Request created', SHOWN_NOTE]);
            expect(history.every(e => e.clientVisible)).toBe(true);
            for (const e of history) expect(Object.keys(e.updatedBy || {}).sort()).toEqual(['avatarUrl', 'id', 'name']);
        }
        const json = JSON.stringify(page);
        expect(json).not.toContain(HIDDEN_NOTE);
        expect(json).not.toContain('op-uuid-1');
        expect(json).not.toContain('deedispatch');
    });

    it('a board viewer\'s page is the row itself — every history line and the operation link — with the feedback gated separately', async () => {
        const db = await import('../lib/db.js');
        const dispatcher = wire((await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000006'))).requests[0]);
        expect((dispatcher.statusHistory as unknown[]).length).toBe(3);
        // The link reaches only a reader who may see the operation; this dispatcher holds no operations:view (and the
        // fixture's id names no operation), so it reads empty. The twin is tests/requestOpLinkWithheld.test.ts's.
        expect(dispatcher.operationId).toBeNull();
        expect(dispatcher.clientFeedback).toBe(FEEDBACK);
        expect(JSON.stringify(dispatcher)).toContain(HIDDEN_NOTE);

        // scopeRequestFeedback, exactly as the window applies it: a board viewer without
        // request:view:feedback reads the row but not the free text — the rating stays.
        const member = wire((await db.getRequestsPage(ORG, MEMBER, cursorOf('SR-000006'))).requests[0]);
        expect((member.statusHistory as unknown[]).length).toBe(3);
        expect(member).not.toHaveProperty('clientFeedback');
        expect(member.clientRating).toBe(4);
    });
});

describe('the clamp and the cursor shapes — decided before any query', () => {
    it.each([
        ['undefined', undefined, 50],
        ['0', 0, 50],
        ['NaN', NaN, 50],
        ["'abc' (a non-number)", 'abc' as unknown as number, 50],
        ['500', 500, 100],
        ['100', 100, 100],
        ['1', 1, 1],
        ['-3', -3, 1],
        ['7.9 (truncated)', 7.9, 7],
    ])('limit %s → %s', async (_label, limit, expected) => {
        const db = await import('../lib/db.js');
        const page = await db.getRequestsPage(ORG, DISPATCHER, cursorOf('SR-000006'), limit);
        expect(page._meta.limit).toBe(expected);
        expect(h.state.lists[0].limit).toBe(expected);
    });

    it.each([
        ['x', 'SR-000001'],
        ['; drop', 'SR-000001'],
        ['', 'SR-000001'],
        ['2026-09-20T10:11:12.123456+00:00,id.eq.SR-000001', 'SR-000001'],   // a filter smuggled in the stamp
        ['2026-09-20T10:11:12.1234567890+00:00', 'SR-000001'],              // ten fractional digits
        // Shape-valid but calendar-impossible: the regex passes these and Postgres would
        // refuse the cast (a 500) — the Date.parse GATE refuses them here instead.
        ['2026-13-45', 'SR-000001'],
        ['2026-09-20T99:99:99+99:99', 'SR-000001'],
        ['2026-09-20T10:11', 'SR-1'],
        ['2026-09-20T10:11', 'SR-ABCDEFG'],
        ['2026-09-20T10:11', ''],
        ['2026-09-20T10:11', 'SR-00000)'],
        ['2026-09-20T10:11', 'SR-000001,id.eq.SR-000002'],
    ])('a malformed cursor { before: %j, beforeId: %j } throws and issues no query', async (before, beforeId) => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestsPage(ORG, DISPATCHER, { before, beforeId })).rejects.toThrow(/getRequestsPage: invalid cursor/);
        expect(h.state.lists).toEqual([]);
        expect(h.state.orFilters.service_requests).toBeUndefined();
    });

    it('a missing cursor object throws the same way', async () => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestsPage(ORG, DISPATCHER, undefined as never)).rejects.toThrow(/invalid cursor/);
        await expect(db.getRequestsPage(ORG, DISPATCHER, { before: 42, beforeId: 'SR-000001' } as never)).rejects.toThrow(/invalid cursor/);
        expect(h.state.lists).toEqual([]);
    });

    it.each([
        '2026-09-20',                              // a date alone is still a valid ISO instant
        '2026-09-20T10:11',
        '2026-09-20T10:11:12Z',
        '2026-09-20T10:11:12.1Z',
        '2026-09-20T10:11:12.123456789+00:00',
        '2026-09-20 10:11:12+00',
        '2026-09-20T10:11:12-05:30',
    ])('accepts the ISO shape %s and issues the query', async (before) => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestsPage(ORG, DISPATCHER, { before, beforeId: 'SR-000006' })).resolves.toBeDefined();
        expect(h.state.lists).toHaveLength(1);
        expect(h.state.orFilters.service_requests?.[0]).toBe(`created_at.lt.${before},and(created_at.eq.${before},id.lt.SR-000006)`);
    });

    it('a malformed cursor is refused BEFORE the scope is resolved — no responder lookup either', async () => {
        h.state.rows.request_responders = [{ request_id: 'SR-000004', user_id: 42, created_at: TIE }];
        const db = await import('../lib/db.js');
        await expect(db.getRequestsPage(ORG, CLIENT, { before: 'x', beforeId: 'SR-000001' })).rejects.toThrow(/invalid cursor/);
        expect(h.state.lists).toEqual([]);
    });

    it('still fails closed on a missing org', async () => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestsPage(undefined, DISPATCHER, cursorOf('SR-000006'))).rejects.toThrow(/organizationId is required/);
        expect(h.state.lists).toEqual([]);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COMPLETED_STATUSES, TERMINAL_REQUEST_STATUSES } from '../lib/requestStates.js';

/**
 * The client card's numbers are the client's history with THIS org, counted by the SERVER
 * over every request the org holds for them (getClientHistory, riding getRequestDetail
 * beside the caution match). Before this the detail counted the rows the newest-200 board
 * window happened to hold, under a footer that called them the client's history — a
 * returning client whose requests had fallen out of the window read `REQUESTS 1 ·
 * COMPLETED 0 · NEW` beside a TRUSTED score.
 *
 * These run the REAL getRequestDetail (and the REAL mapper) against a row-store stub that
 * honours eq / neq / gt / in / ilike (with the escaped pattern as literal text), counts in
 * head mode, orders and limits, and records every settled query with its predicates — so
 * the org scope, the subject, the status lists, the `neq id` and the rating cap are all
 * provable, and so are the two guards: the owner gets no key, a non-board viewer gets no
 * key (projection), a failed read leaves the detail intact without the key.
 */

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    type Pred = { op: string; col: string; val: unknown };
    type Settled = { table: string; mode: 'count' | 'list' | 'single'; preds: Pred[]; limit: number; orders: string[] };
    const state = {
        rows: {} as Record<string, Row[]>,
        /** Every query settled, in the order the reader issued them. */
        queries: [] as Settled[],
        /** Fail the NEXT head count on service_requests with this error (then cleared). */
        failNextCount: null as { code: string; message: string } | null,
        /** Fail the NEXT list read on service_requests with this error (then cleared). */
        failNextList: null as { code: string; message: string } | null,
    };

    const isNull = (v: unknown) => v === null || v === undefined;
    // PostgREST ilike: case-insensitive, with the escaped pattern as literal text. A pattern
    // that still carries an UNESCAPED wildcard matches nothing here — so a reader that forgot
    // escapeLikePattern fails these tests rather than passing by accident.
    const ilikeMatches = (v: unknown, pattern: string) =>
        String(v ?? '').toLowerCase() === pattern.replace(/\\([%_\\])/g, '$1').toLowerCase()
        && !/[%_]/.test(pattern.replace(/\\[%_\\]/g, ''));
    const matches = (r: Row, preds: Pred[]) => preds.every(p => {
        switch (p.op) {
            case 'eq': return String(r[p.col]) === String(p.val);
            case 'neq': return String(r[p.col]) !== String(p.val);
            case 'gt': return !isNull(r[p.col]) && Number(r[p.col]) > Number(p.val);
            case 'in': return (p.val as unknown[]).map(String).includes(String(r[p.col]));
            case 'ilike': return ilikeMatches(r[p.col], String(p.val));
            default: throw new Error(`stub: unmodelled predicate ${p.op}`);
        }
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let countMode = false;
        let limitN = Infinity;
        const orders: Array<{ col: string; ascending: boolean }> = [];

        const settle = (mode: 'count' | 'list' | 'single') => {
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            state.queries.push({ table, mode, preds: [...preds], limit: limitN, orders: orders.map(o => `${o.col}:${o.ascending ? 'asc' : 'desc'}`) });
            if (mode === 'count') {
                if (table === 'service_requests' && state.failNextCount) {
                    const error = state.failNextCount;
                    state.failNextCount = null;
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
            if (mode === 'single') {
                // PostgREST: zero rows under .single() is PGRST116, which the reader maps to null.
                return matched.length
                    ? { data: matched[0], error: null }
                    : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
            }
            if (table === 'service_requests' && state.failNextList) {
                const error = state.failNextList;
                state.failNextList = null;
                return { data: null, error };
            }
            return { data: matched.slice(0, limitN), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (_cols: unknown, opts?: { head?: boolean; count?: string }) => { if (opts?.head || opts?.count) countMode = true; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            neq: (col: string, val: unknown) => { preds.push({ op: 'neq', col, val }); return builder; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            ilike: (col: string, val: string) => { preds.push({ op: 'ilike', col, val }); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { orders.push({ col, ascending: opts?.ascending ?? true }); return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            single: async () => settle('single'),
            then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle(countMode ? 'count' : 'list')).then(resolve),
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
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

const ORG = 'org-1';
const OTHER_ORG = 'org-2';

const DISPATCHER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update'] };
/** The registered client (42) holding board perms — a member who filed their own request. */
const BOARD_OWNER = { id: 42, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update'] };
/** A responder on the request holding no board perm at all. */
// A member off the board (the Member role, no board perm): a crew seat opens a request to them, never to a Client.
const RESPONDER = { id: 8, roleId: 2, permissions: ['request:create'] };
const STRANGER = { id: 99, permissions: ['request:create'] };

const CLIENT_EMBED = { id: 42, name: 'Cara Client', avatar_url: 'c.png', rsi_handle: 'cara', reputation: 92, created_at: '2026-01-01T00:00:00Z' };
const T = (hhmm: string, day = '20') => `2026-09-${day}T${hhmm}:00.000000+00:00`;

const req = (id: string, created_at: string, over: Record<string, unknown> = {}) => ({
    id,
    organization_id: ORG,
    client_id: 42,
    client: CLIENT_EMBED,
    unregistered_client_rsi_handle: null,
    status: 'Success',
    queued_reason: null,
    closed_at: created_at,
    created_at,
    updated_at: created_at,
    client_rating: null,
    client_feedback: null,
    rated: false,
    request_responders: [],
    statusHistory: [],
    ...over,
});

/** The request under the detail: the registered client's OPEN one. */
const OPEN = 'SR-000004';
/** The walk-in's open one. */
const WALKIN_OPEN = 'SR-000009';
/** A first-timer's only request, already closed. */
const FIRST_TIMER = 'SR-000012';
/** A walk-in whose typed handle is a LIKE wildcard. */
const WILDCARD = 'SR-000013';

const seed = () => {
    h.state.rows.service_requests = [
        // The registered client (42): three completions (one a Failed close), one stand-down, one open — the detail.
        req('SR-000001', T('10:00', '10'), { status: 'Success', client_rating: 5 }),
        req('SR-000002', T('10:00', '12'), { status: 'Failed', client_rating: 4 }),
        req('SR-000003', T('10:00', '14'), { status: 'Cancelled', client_rating: 0 }),          // unrated: 0 never enters the mean
        req(OPEN, T('10:00', '20'), { status: 'Submitted', closed_at: null, request_responders: [{ user: { id: 8 } }] }),
        req('SR-000005', T('10:00', '16'), { status: 'GameError', client_rating: 4 }),
        // Another client of the org — never theirs.
        req('SR-000006', T('11:00', '16'), { client_id: 1, client: { ...CLIENT_EMBED, id: 1, rsi_handle: 'other' }, client_rating: 1 }),
        // The SAME client in another org — never counts here.
        req('SR-000007', T('12:00', '16'), { organization_id: OTHER_ORG, client_rating: 1 }),
        // A walk-in (no client_id): one close, one open, spelled two ways.
        req('SR-000008', T('10:00', '15'), { client_id: null, client: null, unregistered_client_rsi_handle: 'WalkIn_Wally', client_rating: 5 }),
        req(WALKIN_OPEN, T('10:00', '20'), { client_id: null, client: null, unregistered_client_rsi_handle: 'walkin_wally', status: 'Submitted', closed_at: null }),
        req('SR-000010', T('10:00', '17'), { organization_id: OTHER_ORG, client_id: null, client: null, unregistered_client_rsi_handle: 'WalkIn_Wally', client_rating: 2 }),
        // Somebody whose only handle-alike is a different walk-in entirely.
        req('SR-000011', T('10:00', '18'), { client_id: null, client: null, unregistered_client_rsi_handle: 'WalkIn_Wallyx', client_rating: 3 }),
        // A first-timer: one request, already closed and rated — the one under the detail.
        req(FIRST_TIMER, T('10:00', '19'), { client_id: 77, client: { ...CLIENT_EMBED, id: 77, rsi_handle: 'newbie' }, client_rating: 5 }),
        // A walk-in who typed a wildcard as their handle.
        req(WILDCARD, T('10:00', '19'), { client_id: null, client: null, unregistered_client_rsi_handle: '%', status: 'Submitted', closed_at: null }),
    ];
};

/** What api/query.ts actually hands the browser: JSON drops undefined keys. */
const wire = (v: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(v));
const detail = async (id: string, viewer: unknown) => {
    const db = await import('../lib/db.js');
    return db.getRequestDetail(ORG, id, viewer as never);
};
/** The history reads — everything on service_requests after the detail's own by-id read. */
const historyReads = () => h.state.queries.filter(q => q.table === 'service_requests' && q.mode !== 'single');
const sig = (q: { preds: Array<{ op: string; col: string; val: unknown }> }) =>
    q.preds.map(p => `${p.op}:${p.col}=${JSON.stringify(p.val)}`).sort();

beforeEach(() => {
    h.state.rows = {};
    h.state.queries = [];
    h.state.failNextCount = null;
    h.state.failNextList = null;
    h.warn.mockClear();
    seed();
});

describe('getClientHistory through getRequestDetail — the board viewer\'s key', () => {
    it('a registered client: every request of theirs in the org, the completed closes, the mean rating to one decimal, and history', async () => {
        const out = wire(await detail(OPEN, DISPATCHER));
        // 1, 2, 3, 5 and the open one; the other client's and the other org's never count.
        // Completed = Success + Failed + GameError (a bad outcome is still a completion); Cancelled is not.
        // Rated: 5, 4, 4 (the Cancelled one's 0 is "not rated") → 4.333… → 4.3.
        expect(out.clientHistory).toEqual({ requests: 5, completed: 3, ratedYou: 4.3, hasHistory: true });
        // The request rail's caution check replaced v15's caution match; the detail no longer reads it.
        expect(out).not.toHaveProperty('cautionMatch');
        expect(out.id).toBe(OPEN);
    });

    it('a walk-in: keyed on the typed handle, case-insensitively, this org only', async () => {
        const out = wire(await detail(WALKIN_OPEN, DISPATCHER));
        // SR-000008 (WalkIn_Wally, Success, 5) + the open one; the other org's and WalkIn_Wallyx never count.
        expect(out.clientHistory).toEqual({ requests: 2, completed: 1, ratedYou: 5, hasHistory: true });
        const reads = historyReads();
        expect(reads).toHaveLength(4);
        for (const q of reads) {
            expect(q.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            // The subject is the handle THIS row carries (spelled `walkin_wally`), escaped — the `_`
            // an RSI handle may legally carry is a LIKE wildcard.
            expect(q.preds).toContainEqual({ op: 'ilike', col: 'unregistered_client_rsi_handle', val: 'walkin\\_wally' });
            expect(q.preds.some(p => p.col === 'client_id')).toBe(false);
        }
    });

    it('the handle is an exact identity: a % in it is escaped and matches nothing but itself, never every walk-in', async () => {
        const out = wire(await detail(WILDCARD, DISPATCHER));
        // Only the row whose handle IS '%': never the four other walk-in rows in the org.
        expect(out.clientHistory).toEqual({ requests: 1, completed: 0, ratedYou: null, hasHistory: false });
        for (const q of historyReads()) {
            expect(q.preds).toContainEqual({ op: 'ilike', col: 'unregistered_client_rsi_handle', val: '\\%' });
        }
    });

    it('a first-timer: this request is the only one, so completed counts it but history does not (the band stays NEW)', async () => {
        const out = wire(await detail(FIRST_TIMER, DISPATCHER));
        expect(out.clientHistory).toEqual({ requests: 1, completed: 1, ratedYou: 5, hasHistory: false });
    });

    it('the four reads: org + subject on every one, the status lists, `neq id` on the history count, the rating cap and `gt 0`', async () => {
        await detail(OPEN, DISPATCHER);
        const reads = historyReads();
        expect(reads.map(q => q.mode)).toEqual(['count', 'count', 'count', 'list']);
        const [all, completed, history, ratings] = reads;
        expect(sig(all)).toEqual([`eq:client_id=42`, `eq:organization_id="${ORG}"`]);
        expect(sig(completed)).toEqual([`eq:client_id=42`, `eq:organization_id="${ORG}"`, `in:status=${JSON.stringify(COMPLETED_STATUSES)}`]);
        expect(sig(history)).toEqual([`eq:client_id=42`, `eq:organization_id="${ORG}"`, `in:status=${JSON.stringify(TERMINAL_REQUEST_STATUSES)}`, `neq:id="${OPEN}"`]);
        // The newest 500 ratings the client gave, and only ratings (0 / null is "not rated").
        expect(sig(ratings)).toEqual([`eq:client_id=42`, `eq:organization_id="${ORG}"`, `gt:client_rating=0`]);
        expect(ratings.limit).toBe(500);
        expect(ratings.orders).toEqual(['created_at:desc']);
        // The three counts are head counts, never row reads.
        for (const q of [all, completed, history]) expect(q.limit).toBe(Infinity);
    });

    it('the mean is rounded to one decimal, never a long fraction', async () => {
        // 5, 4, 2 → 3.666… → 3.7
        h.state.rows.service_requests = h.state.rows.service_requests.map(r => r.id === 'SR-000005' ? { ...r, client_rating: 2 } : r);
        const out = wire(await detail(OPEN, DISPATCHER));
        expect((out.clientHistory as { ratedYou: number }).ratedYou).toBe(3.7);
    });
});

describe('who gets the key', () => {
    it('the owner gets no key, and no history read is issued — a board viewer reading their own request', async () => {
        const out = wire(await detail(OPEN, BOARD_OWNER));
        expect(out.id).toBe(OPEN);
        expect(out).not.toHaveProperty('clientHistory');
        expect(out).not.toHaveProperty('cautionMatch');
        expect(historyReads()).toEqual([]);
    });

    it('A non-board responder gets the row (they are on it) but no key', async () => {
        const out = wire(await detail(OPEN, RESPONDER));
        expect(out.id).toBe(OPEN);
        expect(out).not.toHaveProperty('clientHistory');
        expect(out).not.toHaveProperty('cautionMatch');
        // Never even computed: the guard is the board perm, not the projection alone.
        expect(historyReads()).toEqual([]);
    });

    it('the row scope of the detail itself is unchanged: a stranger gets null, another org\'s id gets null, the by-id read is org-scoped', async () => {
        expect(await detail(OPEN, STRANGER)).toBeNull();
        expect(await detail('SR-000007', DISPATCHER)).toBeNull();   // exists, in org-2
        const byId = h.state.queries.filter(q => q.mode === 'single');
        expect(byId.length).toBeGreaterThan(0);
        for (const q of byId) {
            expect(q.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            expect(q.preds.some(p => p.op === 'eq' && p.col === 'id')).toBe(true);
        }
        expect(historyReads()).toEqual([]);
    });

    it('a request with neither a client id nor a handle has no history to count: no key, no read', async () => {
        h.state.rows.service_requests.push(req('SR-000099', T('10:00', '20'), { client_id: null, client: null, unregistered_client_rsi_handle: '   ', status: 'Submitted', closed_at: null }));
        const out = wire(await detail('SR-000099', DISPATCHER));
        expect(out).not.toHaveProperty('clientHistory');
        expect(historyReads()).toEqual([]);
    });
});

describe('a failed read never blocks the detail', () => {
    it('a failed head count: the detail returns intact, without the key, with one warn', async () => {
        h.state.failNextCount = { code: '57014', message: 'canceling statement due to statement timeout' };
        const out = wire(await detail(OPEN, DISPATCHER));
        expect(out.id).toBe(OPEN);
        expect(out).not.toHaveProperty('clientHistory');
        // The request rail's caution check replaced v15's caution match; the detail no longer reads it.
        expect(out).not.toHaveProperty('cautionMatch');
        expect(h.warn).toHaveBeenCalledWith('client history failed — detail served without it', expect.objectContaining({ organizationId: ORG, requestId: OPEN }));
        // Never a zero that would read as "new" — absent means absent.
        expect(JSON.stringify(out)).not.toContain('"requests":0');
    });

    it('a failed ratings read: the same — no partial key with three good numbers and a made-up mean', async () => {
        h.state.failNextList = { code: '57014', message: 'canceling statement due to statement timeout' };
        const out = wire(await detail(OPEN, DISPATCHER));
        expect(out.id).toBe(OPEN);
        expect(out).not.toHaveProperty('clientHistory');
        expect(h.warn).toHaveBeenCalledWith('client history failed — detail served without it', expect.anything());
    });

    it('v15\'s caution match is never read since, and the client history stands on its own', async () => {
        const out = wire(await detail(OPEN, DISPATCHER));
        expect(out).not.toHaveProperty('cautionMatch');
        expect(out.clientHistory).toEqual({ requests: 5, completed: 3, ratedYou: 4.3, hasHistory: true });
    });

    it('getClientHistory itself fails closed on a missing org before any read', async () => {
        const db = await import('../lib/db.js');
        await expect(db.getClientHistory(undefined, { clientId: 42 }, OPEN)).rejects.toThrow(/organizationId is required/);
        expect(h.state.queries).toEqual([]);
    });
});

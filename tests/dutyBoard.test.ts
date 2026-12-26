import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';
import { withJsonPathItems } from './helpers/fakePostgrest';

// =============================================================================
// The ONE on-duty reading and the board (lib/db/duty.ts getDutyReading / getDutyBoard)
// =============================================================================
// Nothing about a person that they did not declare". The READ side against the same
// row-store stub as tests/dutyShift.test.ts; the real lib/db/system.ts reads the seeded
// `settings` row, the real lib/duty.ts turns rows into words.
//
// Rules pinned here (each names its test below); the count is live rows held by
// eligible members; a lapsed row is not on duty.
//           a Tasked row is; the board's count IS the reading (same number, same call). Mode
//           off ⇒ count 0 and an empty list, whatever the rows say. The wire row NEVER carries
//           the heartbeat timestamp; the presence bucket rides only for dispatch-class
//           viewers, only on live rows, and the heartbeat is not even READ for anyone else.
//           Quiet = heartbeat older than dutyTimeoutMinutes or NULL; Lapsed = the clock ended
//           it; an expired row inside LAPSED_VISIBLE_MS is listed with the word, an older one
//           is history, a row somebody ended ('off' / 'cleared') is not lapsed at all.
//           `shifts` is [] for a viewer with neither user:toggle_duty nor a dispatch-class
//           perm (a Client gets the reading); and the board SAYS it with `shiftsWithheld;
//           true` (an empty list must not read as "nobody on duty"); a dispatch desk that
//           cannot itself hold a shift still reads the rows the board exists for. "Start again
//           starts a NEW lease; nothing revives the old one"; while the lapsed row is still
//           inside its window beside the new live one, the member has exactly ONE row on the
//           wire. Fail open — a DB error never 500s under the request form (log.warn). Its
//           zeros are no longer a claim that nobody is on duty.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown>; channel: string }>,
        timeline: [] as Array<{ table: string; verb: string; preds: Array<{ op: string; col: string; val: unknown }> }>,
        nextId: 100,
        errors: {} as Record<string, { code: string; message: string } | undefined>,
    };

    type Pred = { op: string; col: string; val: unknown; val2?: unknown };
    const isNull = (x: unknown) => x === null || x === undefined;
    const matches = (r: Row, preds: Pred[]) => preds.every((p) => {
        if (p.col.includes('.')) return true;
        const v = r[p.col];
        switch (p.op) {
            case 'eq': return String(v) === String(p.val);
            case 'neq': return !isNull(v) && String(v) !== String(p.val);
            case 'in': return (p.val as unknown[]).map(String).includes(String(v));
            case 'is': return p.val === null ? isNull(v) : v === p.val;
            case 'gt': return !isNull(v) && String(v) > String(p.val);
            case 'gte': return !isNull(v) && String(v) >= String(p.val);
            case 'lt': return !isNull(v) && String(v) < String(p.val);
            case 'lte': return !isNull(v) && String(v) <= String(p.val);
            case 'not':
                if (p.val === 'is') return p.val2 === null ? !isNull(v) : v !== p.val2;
                return true;
            default: throw new Error(`stub: unmodelled predicate ${p.op}`);
        }
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
        let insertRows: Row[] = [];
        let patch: Row = {};
        let onConflict: string | null = null;
        let countMode = false;
        let countRows = false;
        let limitN = Infinity;
        let orderBy: { col: string; ascending: boolean } | null = null;
        let selectCols = '';

        const settle = (): { data: Row[] | null; count?: number; error: { code: string; message: string } | null } => {
            state.timeline.push({ table, verb, preds: preds.map((p) => ({ op: p.op, col: p.col, val: p.val })) });
            const injected = state.errors[table];
            if (injected) { state.errors[table] = undefined; return { data: null, error: injected }; }
            if (verb === 'insert') {
                // The table's nullable columns default to NULL (002), as Postgres would return them —
                // the REAL startShift inserts through this path in the "Start again" cases below.
                const defaults: Row = table === 'duty_shifts'
                    ? { capability: null, channel: null, location: null, topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null }
                    : {};
                const created = insertRows.map((r) => ({ id: `${table}-${state.nextId++}`, created_at: new Date().toISOString(), ...defaults, ...r }));
                (state.rows[table] ||= []).push(...created);
                return { data: created, error: null };
            }
            if (verb === 'upsert') {
                const key = onConflict ?? 'id';
                const out: Row[] = [];
                for (const r of insertRows) {
                    const existing = (state.rows[table] ||= []).find((x) => String(x[key]) === String(r[key]));
                    if (existing) { Object.assign(existing, r); out.push(existing); }
                    else { state.rows[table].push(r); out.push(r); }
                }
                return { data: out, error: null };
            }
            const matched = (state.rows[table] || []).filter((r) => matches(r, preds));
            if (verb === 'update') {
                for (const r of matched) Object.assign(r, patch);
                return { data: matched, error: null };
            }
            if (verb === 'delete') {
                const gone = new Set(matched);
                state.rows[table] = (state.rows[table] || []).filter((r) => !gone.has(r));
                return { data: matched, error: null };
            }
            if (orderBy) {
                const { col, ascending } = orderBy;
                matched.sort((a, b) => {
                    const x = a[col];
                    const y = b[col];
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
                    return ascending ? c : -c;
                });
            }
            // `responders:request_responders!inner(user_id)` filtered by `responders.user_id`:
            // PostgREST keeps only parents with ≥1 matching child and lists only those children.
            let page: Row[] = matched;
            const embed = /(\w+):request_responders!inner\(user_id\)/.exec(selectCols);
            if (embed) {
                const alias = embed[1];
                const embedPreds = preds.filter((p) => p.col.startsWith(`${alias}.`)).map((p) => ({ ...p, col: p.col.slice(alias.length + 1) }));
                page = matched
                    .map((r) => ({ ...r, [alias]: (state.rows.request_responders || []).filter((rr) => String(rr.request_id) === String(r.id) && matches(rr, embedPreds)) }))
                    .filter((r) => (r[alias] as Row[]).length > 0);
            }
            page = page.slice(0, limitN);
            // A JSON path the select names (`dutyMode:value->dutyMode`) answers as PostgREST does.
            const answered = selectCols.includes('->') ? page.map((r) => withJsonPathItems(r, selectCols)) : page;
            return countMode ? { data: null, count: matched.length, error: null } : { data: answered, ...(countRows ? { count: matched.length } : {}), error: null };
        };

        const builder: any = {
            select: (cols?: unknown, opts?: { head?: boolean; count?: string }) => { selectCols = String(cols ?? ''); if (opts?.head) countMode = true; else if (opts?.count) countRows = true; return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: Row | Row[], opts?: { onConflict?: string }) => { verb = 'upsert'; insertRows = Array.isArray(rows) ? rows : [rows]; onConflict = opts?.onConflict ?? null; return builder; },
            update: (p: Row) => { verb = 'update'; patch = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            neq: (col: string, val: unknown) => { preds.push({ op: 'neq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return builder; },
            gte: (col: string, val: unknown) => { preds.push({ op: 'gte', col, val }); return builder; },
            lt: (col: string, val: unknown) => { preds.push({ op: 'lt', col, val }); return builder; },
            lte: (col: string, val: unknown) => { preds.push({ op: 'lte', col, val }); return builder; },
            not: (col: string, op: unknown, val: unknown) => { preds.push({ op: 'not', col, val: op, val2: val }); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { orderBy = { col, ascending: opts?.ascending ?? true }; return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            range: () => builder,
            single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { state.broadcasts.push({ event, payload, channel: name }); return { success: true }; },
        }),
        removeChannel: () => undefined,
        rpc: async () => ({ data: null, error: null }),
    };

    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn(), child: (): unknown => logger };
    return { state, supabaseStub, warn, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
    createNotification: vi.fn(async () => null),
}));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common.js')>();
    return { ...actual, getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }) };
});

import { getDutyReading, getDutyBoard, startShift, isDispatchClass, LAPSED_VISIBLE_MS, DEFAULT_SHIFT_MS } from '../lib/db/duty';
import { ServiceRequestStatus } from '../types';

const ORG = 'org-a';
const FOREIGN = 'org-b';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const TIMEOUT_MIN = 30;

type Row = Record<string, unknown>;
const iso = (ms: number) => new Date(ms).toISOString();

const MEMBER_VIEWER = { permissions: ['user:toggle_duty', 'user:view:roster'] };
const DISPATCH_VIEWER = { permissions: ['user:toggle_duty', 'request:dispatch'] };
const CLIENT_VIEWER = { permissions: ['request:create'] };

const seedOrg = (opts: { mode?: 'off' | 'availability' } = {}) => {
    const branding: Row = { name: 'ORG', dutyTimeoutMinutes: TIMEOUT_MIN };
    if (opts.mode) branding.dutyMode = opts.mode;
    h.state.rows.settings = [{ organization_id: ORG, key: 'brandingConfig', value: branding }];
    h.state.rows.users = [];
    h.state.rows.user_presence = [];
    h.state.rows.duty_shifts = [];
    h.state.rows.request_responders = [];
    h.state.rows.service_requests = [];
    h.state.rows.service_types = [];
    h.state.rows.specialization_tags = [];
};

const addUser = (id: number, opts: { roleId?: number; deleted?: boolean; org?: string } = {}) => {
    (h.state.rows.users as Row[]).push({ id, organization_id: opts.org ?? ORG, role_id: opts.roleId ?? 2, deleted_at: opts.deleted ? iso(Date.now() - HOUR) : null, is_duty: false, name: `User ${id}` });
};

/** A shift row. `endsIn` relative to now; `ended` = { reason, agoMs } for a closed row. */
const addShift = (userId: number, endsIn: number, ended?: { reason: 'off' | 'cleared' | 'expired'; agoMs: number; clearedBy?: number }, extra: Row = {}) => {
    const row: Row = {
        id: `s-${userId}-${h.state.nextId++}`, organization_id: ORG, user_id: userId, capability: null, channel: null, location: null,
        started_at: iso(Date.now() - 2 * HOUR), ends_at: iso(Date.now() + endsIn), topped_up_at: null,
        ended_at: ended ? iso(Date.now() - ended.agoMs) : null, ended_reason: ended?.reason ?? null, cleared_by: ended?.clearedBy ?? null,
        ...extra,
    };
    (h.state.rows.duty_shifts as Row[]).push(row);
    return row as Row & { id: string };
};

const heartbeat = (userId: number, agoMs: number | null) => {
    (h.state.rows.user_presence as Row[]).push({ user_id: userId, organization_id: ORG, last_active_at: agoMs === null ? null : iso(Date.now() - agoMs) });
};

const openRequest = (id: string, responders: number[], status: string = ServiceRequestStatus.Accepted, org = ORG) => {
    (h.state.rows.service_requests as Row[]).push({ id, organization_id: org, status });
    for (const uid of responders) (h.state.rows.request_responders as Row[]).push({ request_id: id, user_id: uid });
};

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.state.rows = {};
    h.state.broadcasts = [];
    h.state.timeline = [];
    h.state.errors = {};
    h.warn.mockClear();
    seedOrg();
});

describe('getDutyReading — THE one reading', () => {
    it('counts live rows held by eligible members only: not a lapsed row, not a deleted member, not the Client role', async () => {
        addUser(1); addShift(1, 2 * HOUR);                          // live
        addUser(2); addShift(2, 90 * MIN);                          // live
        addUser(3); addShift(3, -5 * MIN);
        addUser(4); addShift(4, -30 * MIN, { reason: 'expired', agoMs: 30 * MIN });   // lapsed, recorded
        addUser(5, { deleted: true }); addShift(5, HOUR);           // a removed member
        addUser(6, { roleId: 1 }); addShift(6, HOUR);               // a Client (belt and braces)
        addUser(7, { org: FOREIGN }); addShift(7, HOUR, undefined, { organization_id: FOREIGN });   // another org
        addUser(8); addShift(8, HOUR, { reason: 'off', agoMs: MIN });   // went off
        await expect(getDutyReading(ORG)).resolves.toEqual({ mode: 'availability', onDutyCount: 2 });
    });

    it('a Tasked member is on duty (the count is availability, not idleness)', async () => {
        addUser(1); addShift(1, HOUR);
        openRequest('r-1', [1]);
        await expect(getDutyReading(ORG)).resolves.toMatchObject({ onDutyCount: 1 });
    });

    it('mode OFF ⇒ 0, whatever the rows say (the org never claims to be answering)', async () => {
        seedOrg({ mode: 'off' });
        addUser(1); addShift(1, HOUR);
        await expect(getDutyReading(ORG)).resolves.toEqual({ mode: 'off', onDutyCount: 0 });
        // and the rows are not even read
        expect(h.state.timeline.some((t) => t.table === 'duty_shifts')).toBe(false);
    });

    it('fails OPEN to 0 with a warning on a DB error — the request form must never 500 on this — and SAYS the reading was not taken', async () => {
        addUser(1); addShift(1, HOUR);
        h.state.errors.duty_shifts = { code: '57P01', message: 'terminating connection' };
        // `unknown` is how a writer that would record the zero as a fact (a queued reason on a
        // request — "no units were on duty") tells a failed reading from a reading of nobody.
        await expect(getDutyReading(ORG)).resolves.toEqual({ mode: 'availability', onDutyCount: 0, unknown: true });
        expect(h.warn).toHaveBeenCalledWith('duty reading failed', expect.objectContaining({ organizationId: ORG }));
    });

    it('a real reading of nobody carries no `unknown` flag — a zero the app observed is a fact', async () => {
        addUser(1);
        const r = await getDutyReading(ORG);
        expect(r).toEqual({ mode: 'availability', onDutyCount: 0 });
        expect('unknown' in r).toBe(false);
    });

    it('never reads the heartbeat — the count is about shifts, not presence', async () => {
        addUser(1); addShift(1, HOUR);
        await getDutyReading(ORG);
        expect(h.state.timeline.some((t) => t.table === 'user_presence')).toBe(false);
    });
});

describe('getDutyBoard — the rows with their words', () => {
    it('lists live rows as available/tasked and clock-ended rows inside the window as lapsed; older history and person-ended rows are absent', async () => {
        addUser(1); const a = addShift(1, 2 * HOUR);
        addUser(2); const b = addShift(2, HOUR); openRequest('r-1', [2]);
        addUser(3); const c = addShift(3, -3 * MIN);
        addUser(4); const d = addShift(4, -20 * MIN, { reason: 'expired', agoMs: 20 * MIN });        // lapsed, recorded
        addUser(5); addShift(5, -2 * HOUR, { reason: 'expired', agoMs: LAPSED_VISIBLE_MS + MIN });   // history
        addUser(6); addShift(6, HOUR, { reason: 'off', agoMs: MIN });                                 // the member decided
        addUser(7); addShift(7, HOUR, { reason: 'cleared', agoMs: MIN, clearedBy: 9 });               // an officer decided

        const board = await getDutyBoard(ORG, MEMBER_VIEWER);
        expect(board.mode).toBe('availability');
        expect(board.onDutyCount).toBe(2);
        const byId = new Map(board.shifts.map((s) => [s.id, s]));
        expect([...byId.keys()].sort()).toEqual([a.id, b.id, c.id, d.id].sort());
        expect(byId.get(a.id)?.state).toBe('available');
        expect(byId.get(b.id)?.state).toBe('tasked');
        expect(byId.get(c.id)?.state).toBe('lapsed');
        expect(byId.get(d.id)).toMatchObject({ state: 'lapsed', endedReason: 'expired', userId: 4 });
        // ordered by the clock
        expect(board.shifts.map((s) => s.endsAt)).toEqual([...board.shifts.map((s) => s.endsAt)].sort());
    });

    it('the board\'s count IS the reading — same rows, same number', async () => {
        addUser(1); addShift(1, HOUR);
        addUser(2); addShift(2, -MIN);
        addUser(3, { roleId: 1 }); addShift(3, HOUR);
        const [reading, board] = await Promise.all([getDutyReading(ORG), getDutyBoard(ORG, MEMBER_VIEWER)]);
        expect(board.onDutyCount).toBe(reading.onDutyCount);
        expect(board.onDutyCount).toBe(1);
        expect(board.shifts.map((s) => s.userId)).toEqual([2, 1]);   // the Client's row is not on the board either
    });

    it('a Tasked member is a responder on an OPEN request of THIS org — a closed request or a foreign one does not task', async () => {
        addUser(1); addShift(1, HOUR);
        addUser(2); addShift(2, HOUR);
        addUser(3); addShift(3, HOUR);
        openRequest('r-done', [1], ServiceRequestStatus.Success);
        openRequest('r-foreign', [2], ServiceRequestStatus.Accepted, FOREIGN);
        openRequest('r-open', [3], ServiceRequestStatus.Submitted);
        const board = await getDutyBoard(ORG, MEMBER_VIEWER);
        expect(board.shifts.map((s) => [s.userId, s.state])).toEqual(expect.arrayContaining([[1, 'available'], [2, 'available'], [3, 'tasked']]));
        // the ONE responders query is org-scoped on the parent request row
        const req = h.state.timeline.find((t) => t.table === 'service_requests');
        expect(req?.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
    });

    it('mode OFF ⇒ 0 and an empty list, and the rows are not read', async () => {
        seedOrg({ mode: 'off' });
        addUser(1); addShift(1, HOUR);
        await expect(getDutyBoard(ORG, DISPATCH_VIEWER)).resolves.toEqual({ mode: 'off', onDutyCount: 0, shifts: [] });
        expect(h.state.timeline.some((t) => t.table === 'duty_shifts')).toBe(false);
    });

    it('a viewer with neither user:toggle_duty nor a dispatch-class perm (a Client) gets the reading and NO rows — and is told they were withheld', async () => {
        addUser(1); addShift(1, HOUR);
        // The stripped board says so. Before, it was byte-identical to "nobody on duty".
        await expect(getDutyBoard(ORG, CLIENT_VIEWER)).resolves.toEqual({ mode: 'availability', onDutyCount: 1, shifts: [], shiftsWithheld: true });
        await expect(getDutyBoard(ORG, { permissions: null })).resolves.toMatchObject({ onDutyCount: 1, shifts: [], shiftsWithheld: true });
        await expect(getDutyBoard(ORG, { permissions: ['user:view:roster', 'operations:view', 'admin:access'] })).resolves.toMatchObject({ onDutyCount: 1, shifts: [], shiftsWithheld: true });
        await expect(getDutyBoard(ORG, null)).resolves.toMatchObject({ onDutyCount: 1, shifts: [], shiftsWithheld: true });
    });

    it('a viewer who receives the rows gets no withheld flag, and neither does a board with nobody on it', async () => {
        addUser(1); addShift(1, HOUR);
        const mine = await getDutyBoard(ORG, MEMBER_VIEWER);
        expect(mine.shifts).toHaveLength(1);
        expect(mine).not.toHaveProperty('shiftsWithheld');
        expect(mine).not.toHaveProperty('unknown');
        h.state.rows.duty_shifts = [];
        await expect(getDutyBoard(ORG, MEMBER_VIEWER)).resolves.toEqual({ mode: 'availability', onDutyCount: 0, shifts: [] });
    });

    // A "Dispatch desk" role holding request:dispatch but not the member baseline read a
    // blank board under a non-zero hero count. The rows go to whoever the board exists
    // for — the presence bucket stays on the dispatch-class perm alone.
    it.each([
        ['request:dispatch'], ['request:triage'], ['operations:manage'],
    ])('a %s holder WITHOUT user:toggle_duty still receives the rows (the board exists for them), with presence', async (perm) => {
        addUser(1); addShift(1, HOUR); heartbeat(1, MIN);
        addUser(2); addShift(2, -5 * MIN);
        const board = await getDutyBoard(ORG, { permissions: [perm] });
        expect(board.onDutyCount).toBe(1);
        expect(board.shifts.map((s) => [s.userId, s.state])).toEqual([[2, 'lapsed'], [1, 'available']]);
        expect(board.shifts.find((s) => s.userId === 1)?.presence).toBe('fresh');
    });

    it('a user:toggle_duty holder without a dispatch-class perm receives the rows but no presence', async () => {
        addUser(1); addShift(1, HOUR); heartbeat(1, 2 * HOUR);
        const board = await getDutyBoard(ORG, { permissions: ['user:toggle_duty'] });
        expect(board.shifts.map((s) => s.userId)).toEqual([1]);
        expect(board.shifts[0]).not.toHaveProperty('presence');
    });

    it('a DB error never 500s — and the board SAYS no reading was taken (`unknown`), never a bare "nobody on duty"', async () => {
        addUser(1); addShift(1, HOUR);
        h.state.errors.duty_shifts = { code: '57P01', message: 'terminating connection' };
        await expect(getDutyBoard(ORG, MEMBER_VIEWER)).resolves.toEqual({ mode: 'availability', onDutyCount: 0, shifts: [], unknown: true });
        h.state.errors.duty_shifts = { code: '57P01', message: 'terminating connection' };
        await expect(getDutyBoard(ORG, CLIENT_VIEWER)).resolves.toEqual({ mode: 'availability', onDutyCount: 0, shifts: [], unknown: true });
        expect(h.warn).toHaveBeenCalledWith('duty board failed', expect.objectContaining({ organizationId: ORG }));
    });
});

// After "Start again" the lapsed row sits inside its window beside the new live one; the board
// listed BOTH, sorted the lapsed one first, and every client reader takes the member's first
// row; so the header stayed on Lapsed, the roster and the pickers called them off duty, and the
// count disagreed with the list for up to an hour. The refuter reproduced it three ways; each
// is a case here, and each must yield ONE row.
describe('one member, one row: a new lease supersedes the lapsed one still inside its window', () => {
    /** The member's rows on the wire, for every viewer class that receives rows. */
    const rowsFor = async (userId: number) => {
        const out: Array<{ viewer: string; board: Awaited<ReturnType<typeof getDutyBoard>> }> = [];
        for (const [viewer, perms] of [['member', MEMBER_VIEWER], ['dispatch', DISPATCH_VIEWER]] as const) {
            out.push({ viewer, board: await getDutyBoard(ORG, perms) });
        }
        return out.map(({ viewer, board }) => ({ viewer, count: board.onDutyCount, mine: board.shifts.filter((s) => s.userId === userId), all: board.shifts.length }));
    };

    it('seeded: an expired row 10 min ago AND an open live row ⇒ exactly one wire row, available, count 1, the lapsed one absent', async () => {
        addUser(1);
        const lapsed = addShift(1, -10 * MIN, { reason: 'expired', agoMs: 10 * MIN });
        const live = addShift(1, 2 * HOUR);
        for (const r of await rowsFor(1)) {
            expect(r.count, r.viewer).toBe(1);
            expect(r.all, r.viewer).toBe(1);
            expect(r.mine.map((s) => s.id), r.viewer).toEqual([live.id]);
            expect(r.mine[0].state, r.viewer).toBe('available');
            expect(r.mine.some((s) => s.id === lapsed.id), r.viewer).toBe(false);
        }
        // ...and the reading agrees with the board
        await expect(getDutyReading(ORG)).resolves.toMatchObject({ onDutyCount: 1 });
    });

    it('seeded + tasked: the surviving row carries the job, not the lapse', async () => {
        addUser(1);
        addShift(1, -10 * MIN, { reason: 'expired', agoMs: 10 * MIN });
        const live = addShift(1, 2 * HOUR);
        openRequest('r-1', [1]);
        const board = await getDutyBoard(ORG, DISPATCH_VIEWER);
        expect(board.onDutyCount).toBe(1);
        expect(board.shifts).toHaveLength(1);
        expect(board.shifts[0]).toMatchObject({ id: live.id, state: 'tasked', presence: 'fresh' });
    });

    it('REAL startShift on a lapsed-OPEN row ⇒ the board shows only the new row', async () => {
        addUser(1);
        const lapsed = addShift(1, -5 * MIN);   // still open — the clock ran out five minutes ago
        const fresh = await startShift({ organizationId: ORG, userId: 1 });
        expect(fresh.id).not.toBe(lapsed.id);
        // the old row is now recorded as the clock's verdict, inside its window
        expect((h.state.rows.duty_shifts as Row[]).find((s) => s.id === lapsed.id)).toMatchObject({ ended_reason: 'expired' });
        for (const r of await rowsFor(1)) {
            expect(r.count, r.viewer).toBe(1);
            expect(r.mine.map((s) => s.id), r.viewer).toEqual([fresh.id]);
            expect(r.mine[0].state, r.viewer).toBe('available');
            expect(Date.parse(r.mine[0].endsAt) - Date.now(), r.viewer).toBeGreaterThan(DEFAULT_SHIFT_MS - 5000);
        }
    });

    it('REAL startShift on a sweep-recorded expired row ⇒ the board shows only the new row', async () => {
        addUser(1);
        const lapsed = addShift(1, -20 * MIN, { reason: 'expired', agoMs: 20 * MIN });
        const fresh = await startShift({ organizationId: ORG, userId: 1 });
        expect(fresh.id).not.toBe(lapsed.id);
        expect((h.state.rows.duty_shifts as Row[]).filter((s) => s.user_id === 1)).toHaveLength(2);
        for (const r of await rowsFor(1)) {
            expect(r.count, r.viewer).toBe(1);
            expect(r.mine.map((s) => s.id), r.viewer).toEqual([fresh.id]);
            expect(r.mine[0].state, r.viewer).toBe('available');
        }
    });

    it('a lapsed row with NO new lease is still listed as lapsed — superseding is per member, not a blanket drop', async () => {
        addUser(1); const lapsedOnly = addShift(1, -10 * MIN, { reason: 'expired', agoMs: 10 * MIN });
        addUser(2); addShift(2, -10 * MIN, { reason: 'expired', agoMs: 10 * MIN }); const live2 = addShift(2, HOUR);
        const board = await getDutyBoard(ORG, MEMBER_VIEWER);
        expect(board.onDutyCount).toBe(1);
        expect(board.shifts.map((s) => [s.id, s.state])).toEqual([[lapsedOnly.id, 'lapsed'], [live2.id, 'available']]);
    });
});

describe('presence — a coarse bucket for dispatch-class eyes only', () => {
    it('NO wire row ever carries the heartbeat timestamp, for any viewer', async () => {
        addUser(1); addShift(1, HOUR); heartbeat(1, MIN);
        addUser(2); addShift(2, -MIN); heartbeat(2, MIN);
        for (const viewer of [MEMBER_VIEWER, DISPATCH_VIEWER]) {
            const board = await getDutyBoard(ORG, viewer);
            expect(board.shifts).toHaveLength(2);
            for (const s of board.shifts) {
                expect(s).not.toHaveProperty('lastActiveAt');
                expect(s).not.toHaveProperty('last_active_at');
                expect(JSON.stringify(s)).not.toMatch(/last_?active/i);
            }
        }
    });

    it('NO wire row carries a channel or a location, even from an older row that holds them (2026-10-04: the role only)', async () => {
        addUser(1);
        addShift(1, HOUR, undefined, { channel: 'TAC-1', location: 'Orison' });
        for (const viewer of [MEMBER_VIEWER, DISPATCH_VIEWER]) {
            const board = await getDutyBoard(ORG, viewer);
            expect(board.shifts).toHaveLength(1);
            expect(board.shifts[0]).not.toHaveProperty('channel');
            expect(board.shifts[0]).not.toHaveProperty('location');
            expect(JSON.stringify(board.shifts[0])).not.toMatch(/TAC-1|Orison/);
        }
    });

    it('a member-class viewer gets no `presence` key at all — and the heartbeat is not even read for them', async () => {
        addUser(1); addShift(1, HOUR); heartbeat(1, 2 * HOUR);
        const board = await getDutyBoard(ORG, MEMBER_VIEWER);
        expect(board.shifts[0]).not.toHaveProperty('presence');
        expect(h.state.timeline.some((t) => t.table === 'user_presence')).toBe(false);
    });

    it.each([
        ['request:dispatch'], ['request:triage'], ['operations:manage'],
    ])('a %s holder sees fresh / quiet on LIVE rows: fresh inside the timeout, quiet past it, quiet on a NULL heartbeat', async (perm) => {
        addUser(1); addShift(1, HOUR); heartbeat(1, (TIMEOUT_MIN - 1) * MIN);   // fresh
        addUser(2); addShift(2, HOUR); heartbeat(2, (TIMEOUT_MIN + 1) * MIN);   // quiet
        addUser(3); addShift(3, HOUR); heartbeat(3, null);                       // the old sweep's ghost: quiet
        addUser(4); addShift(4, HOUR);                                           // no presence row at all: quiet
        const board = await getDutyBoard(ORG, { permissions: ['user:toggle_duty', perm] });
        const by = new Map(board.shifts.map((s) => [s.userId, s.presence]));
        expect(by.get(1)).toBe('fresh');
        expect(by.get(2)).toBe('quiet');
        expect(by.get(3)).toBe('quiet');
        expect(by.get(4)).toBe('quiet');
    });

    it('a lapsed row carries no presence even for dispatch — the bucket is about a live shift', async () => {
        addUser(1); addShift(1, -MIN); heartbeat(1, MIN);
        const board = await getDutyBoard(ORG, DISPATCH_VIEWER);
        expect(board.shifts[0]).toMatchObject({ state: 'lapsed' });
        expect(board.shifts[0]).not.toHaveProperty('presence');
    });

    it('suppressed while Tasked: a quiet heartbeat on a job reads fresh (no auto top-up, no nag)', async () => {
        addUser(1); addShift(1, HOUR); heartbeat(1, 3 * HOUR); openRequest('r-1', [1]);
        const board = await getDutyBoard(ORG, DISPATCH_VIEWER);
        expect(board.shifts[0]).toMatchObject({ state: 'tasked', presence: 'fresh' });
    });

    it('the org\'s own dutyTimeoutMinutes is the threshold, clamped to the persisted band', async () => {
        (h.state.rows.settings[0].value as Row).dutyTimeoutMinutes = 5;
        addUser(1); addShift(1, HOUR); heartbeat(1, 6 * MIN);
        let board = await getDutyBoard(ORG, DISPATCH_VIEWER);
        expect(board.shifts[0].presence).toBe('quiet');
        (h.state.rows.settings[0].value as Row).dutyTimeoutMinutes = 1;   // below the floor of 5 → reads as 5
        (h.state.rows.user_presence as Row[])[0].last_active_at = iso(Date.now() - 3 * MIN);
        board = await getDutyBoard(ORG, DISPATCH_VIEWER);
        expect(board.shifts[0].presence).toBe('fresh');
    });
});

describe('isDispatchClass', () => {
    it('is exactly the three dispatch-class perms — never a tier, never admin:access alone', () => {
        expect(isDispatchClass(['request:dispatch'])).toBe(true);
        expect(isDispatchClass(['request:triage'])).toBe(true);
        expect(isDispatchClass(['operations:manage'])).toBe(true);
        expect(isDispatchClass(['user:toggle_duty', 'user:view:roster', 'operations:view'])).toBe(false);
        expect(isDispatchClass(['admin:access'])).toBe(false);
        expect(isDispatchClass([])).toBe(false);
        expect(isDispatchClass(null)).toBe(false);
        expect(isDispatchClass(undefined)).toBe(false);
    });
});

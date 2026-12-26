import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';
import { withJsonPathItems } from './helpers/fakePostgrest';

// =============================================================================
// The mode flip: reconcileDutyFlags (lib/db/duty.ts), run by admin:update_branding_config
// =============================================================================
// Turning duty OFF hides the surface and keeps the history — the live rows stay (downgrading
// destroys nothing) — but `users.is_duty` is a DERIVED read, and every reader still on it (search,
// the admin roster, the record chip, the pickers' fallback) kept claiming members were up for as
// long as three hours while the org "does not run shifts". This is the re-derivation: off ⇒
// nobody's flag is true; availability ⇒ the flag is exactly "holds a live row". Same row-store
// stub as tests/dutyExpiry.test.ts, with the one predicate this function adds (`.not('id', 'in',
// '(…)')`) modelled rather than waved through.
//
// Rules pinned here (each names its test below):
//   - mode OFF ⇒ every is_duty=true in the org becomes false; another org's flags are untouched;
//   - Mode AVAILABILITY ⇒ a member with a live row (ends_at > now, ended_at NULL) reads
//     true; restored where it was false; and a stale true with no live row (none,
//     lapsed-open, ended) becomes false
//   - ONE event-only duty_update per call, on the base channel, either way;
//   - Fails closed on a missing org before touching the DB; every users write is org-scoped.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown>; channel: string }>,
        timeline: [] as Array<{ table: string; verb: string; preds: Array<{ op: string; col: string; val: unknown; val2?: unknown }>; patch?: Row }>,
        nextId: 100,
        errors: {} as Record<string, { code: string; message: string } | undefined>,
    };

    type Pred = { op: string; col: string; val: unknown; val2?: unknown };
    const isNull = (x: unknown) => x === null || x === undefined;
    /** PostgREST's `in` list literal: `(1,2,3)` → ['1','2','3']. */
    const inList = (v: unknown): string[] => String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim()).filter((s) => s !== '');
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
                if (p.val === 'in') return !inList(p.val2).includes(String(v));
                throw new Error(`stub: unmodelled negated predicate ${String(p.val)}`);
            default: throw new Error(`stub: unmodelled predicate ${p.op}`);
        }
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
        let insertRows: Row[] = [];
        let patch: Row = {};
        let countMode = false;
        let countRows = false;
        let limitN = Infinity;
        let orderBy: { col: string; ascending: boolean } | null = null;
        let selectCols = '';

        const settle = (): { data: Row[] | null; count?: number; error: { code: string; message: string } | null } => {
            state.timeline.push({ table, verb, preds: preds.map((p) => ({ op: p.op, col: p.col, val: p.val, val2: p.val2 })), ...(verb === 'update' ? { patch } : {}) });
            const injected = state.errors[table];
            if (injected) { state.errors[table] = undefined; return { data: null, error: injected }; }
            if (verb === 'insert' || verb === 'upsert') {
                const created = insertRows.map((r) => ({ id: `${table}-${state.nextId++}`, ...r }));
                (state.rows[table] ||= []).push(...created);
                return { data: created, error: null };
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
            const page = matched.slice(0, limitN);
            // A JSON path the select names (`dutyMode:value->dutyMode`) answers as PostgREST does.
            const answered = selectCols.includes('->') ? page.map((r) => withJsonPathItems(r, selectCols)) : page;
            return countMode ? { data: null, count: matched.length, error: null } : { data: answered, ...(countRows ? { count: matched.length } : {}), error: null };
        };

        const builder: any = {
            select: (cols?: unknown, opts?: { head?: boolean; count?: string }) => { selectCols = String(cols ?? ''); if (opts?.head) countMode = true; else if (opts?.count) countRows = true; return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: Row | Row[]) => { verb = 'upsert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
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

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: (): unknown => logger };
    return { state, supabaseStub, logger };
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

import { reconcileDutyFlags } from '../lib/db/duty';

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

type Row = Record<string, unknown>;

const seedMode = (org: string, mode: 'off' | 'availability' | 'absent') => {
    const branding: Row = { name: 'ORG', dutyTimeoutMinutes: 30 };
    if (mode !== 'absent') branding.dutyMode = mode;
    (h.state.rows.settings as Row[]).push({ organization_id: org, key: 'brandingConfig', value: branding });
};
const addUser = (id: number, org: string, isDuty: boolean) => {
    (h.state.rows.users as Row[]).push({ id, organization_id: org, role_id: 2, deleted_at: null, is_duty: isDuty, name: `User ${id}` });
};
const addShift = (id: string, org: string, userId: number, endsAtOffset: number, ended?: { reason: string; at: string }) => {
    const row: Row = {
        id, organization_id: org, user_id: userId, capability: null, channel: null, location: null,
        started_at: at(-HOUR), ends_at: at(endsAtOffset), topped_up_at: null,
        ended_at: ended?.at ?? null, ended_reason: ended?.reason ?? null, cleared_by: null,
    };
    (h.state.rows.duty_shifts as Row[]).push(row);
    return row;
};
const flagsOf = (org: string) => (h.state.rows.users as Row[]).filter((u) => u.organization_id === org).map((u) => [u.id, u.is_duty] as [number, boolean]);
const dutyBroadcasts = () => h.state.broadcasts.filter((b) => b.event === 'duty_update');
const userWrites = () => h.state.timeline.filter((t) => t.table === 'users' && t.verb !== 'select');

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.state.rows = { settings: [], users: [], duty_shifts: [], user_presence: [] };
    h.state.broadcasts = [];
    h.state.timeline = [];
    h.state.errors = {};
});

describe('reconcileDutyFlags — mode OFF (the org never claims to be answering)', () => {
    it('every is_duty=true in the org becomes false — live row or not — and another org\'s flags are untouched', async () => {
        seedMode(ORG_A, 'off');
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, 2 * HOUR);            // live, flag true → false (the org is off)
        addUser(2, ORG_A, true);                                                  // stale flag, no row → false
        addUser(3, ORG_A, true); addShift('a3', ORG_A, 3, -5 * MIN);            // lapsed-open → false
        addUser(4, ORG_A, false); addShift('a4', ORG_A, 4, HOUR);               // live but already false: stays false under off
        addUser(5, ORG_B, true); addShift('b5', ORG_B, 5, HOUR);                // another org: untouched
        addUser(6, ORG_B, true);                                                  // another org, stale: untouched

        await expect(reconcileDutyFlags(ORG_A)).resolves.toEqual({ mode: 'off', onDuty: 0 });

        expect(flagsOf(ORG_A)).toEqual([[1, false], [2, false], [3, false], [4, false]]);
        expect(flagsOf(ORG_B)).toEqual([[5, true], [6, true]]);
        // the rows themselves are history and stay (downgrading destroys nothing)
        expect((h.state.rows.duty_shifts as Row[]).map((s) => [s.id, s.ended_at])).toEqual([['a1', null], ['a3', null], ['a4', null], ['b5', null]]);
    });

    it('emits exactly ONE event-only duty_update on the org\'s base channel', async () => {
        seedMode(ORG_A, 'off');
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, HOUR);
        addUser(2, ORG_A, true);
        await reconcileDutyFlags(ORG_A);
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG_A}` }]);
    });

    it('with nothing to change it still signals once (the readers refetch the reading, which is now 0)', async () => {
        seedMode(ORG_A, 'off');
        addUser(1, ORG_A, false);
        await expect(reconcileDutyFlags(ORG_A)).resolves.toEqual({ mode: 'off', onDuty: 0 });
        expect(flagsOf(ORG_A)).toEqual([[1, false]]);
        expect(dutyBroadcasts()).toHaveLength(1);
    });
});

describe('reconcileDutyFlags — mode AVAILABILITY (the flag is exactly "holds a live row")', () => {
    it('a member with a live row reads true (restored where it was false); a stale true with no live row becomes false', async () => {
        seedMode(ORG_A, 'availability');
        addUser(1, ORG_A, false); addShift('a1', ORG_A, 1, 2 * HOUR);           // live, flag was false (the org was off) → true
        addUser(2, ORG_A, true); addShift('a2', ORG_A, 2, HOUR);                // live, already true → true
        addUser(3, ORG_A, true);                                                  // no row → false
        addUser(4, ORG_A, true); addShift('a4', ORG_A, 4, -5 * MIN);            // lapsed-open (ends_at passed) → false
        addUser(5, ORG_A, true); addShift('a5', ORG_A, 5, HOUR, { reason: 'off', at: at(-MIN) });   // ended → false
        addUser(6, ORG_A, false);                                                 // off and false → false
        addUser(7, ORG_B, true);                                                  // another org: untouched
        addUser(8, ORG_B, false); addShift('b8', ORG_B, 8, HOUR);               // another org's live row: untouched

        await expect(reconcileDutyFlags(ORG_A)).resolves.toEqual({ mode: 'availability', onDuty: 2 });

        expect(flagsOf(ORG_A)).toEqual([[1, true], [2, true], [3, false], [4, false], [5, false], [6, false]]);
        expect(flagsOf(ORG_B)).toEqual([[7, true], [8, false]]);
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG_A}` }]);
    });

    it('the setting absent reads as availability (an old org and a new org are the same org)', async () => {
        seedMode(ORG_A, 'absent');
        addUser(1, ORG_A, false); addShift('a1', ORG_A, 1, HOUR);
        addUser(2, ORG_A, true);
        await expect(reconcileDutyFlags(ORG_A)).resolves.toEqual({ mode: 'availability', onDuty: 1 });
        expect(flagsOf(ORG_A)).toEqual([[1, true], [2, false]]);
    });

    it('nobody live ⇒ every stale true becomes false, one broadcast', async () => {
        seedMode(ORG_A, 'availability');
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);
        addUser(2, ORG_A, true);
        addUser(3, ORG_B, true);
        await expect(reconcileDutyFlags(ORG_A)).resolves.toEqual({ mode: 'availability', onDuty: 0 });
        expect(flagsOf(ORG_A)).toEqual([[1, false], [2, false]]);
        expect(flagsOf(ORG_B)).toEqual([[3, true]]);
        expect(dutyBroadcasts()).toHaveLength(1);
    });

    it('every users write is org-scoped and touches only the flags that need to move', async () => {
        seedMode(ORG_A, 'availability');
        addUser(1, ORG_A, false); addShift('a1', ORG_A, 1, HOUR);
        addUser(2, ORG_A, true);
        await reconcileDutyFlags(ORG_A);
        const writes = userWrites();
        expect(writes.length).toBeGreaterThan(0);
        for (const w of writes) {
            expect(w.verb).toBe('update');
            expect(w.preds).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'eq', col: 'organization_id', val: ORG_A })]));
            expect(Object.keys(w.patch ?? {})).toEqual(['is_duty']);
            // the restore is guarded on is_duty=false, the clear on is_duty=true — no blanket rewrite
            expect(w.preds).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'eq', col: 'is_duty', val: !(w.patch as Row).is_duty })]));
        }
    });

    it('never reads the heartbeat — the flag is about the row, not presence', async () => {
        seedMode(ORG_A, 'availability');
        addUser(1, ORG_A, false); addShift('a1', ORG_A, 1, HOUR);
        await reconcileDutyFlags(ORG_A);
        expect(h.state.timeline.map((t) => t.table)).not.toContain('user_presence');
    });
});

describe('fails closed on a missing org', () => {
    it.each([[undefined], [''], [null]])('%j rejects with "organizationId is required" before touching the DB', async (none) => {
        seedMode(ORG_A, 'off');
        addUser(1, ORG_A, true);
        await expect(reconcileDutyFlags(none as unknown as string)).rejects.toThrow('reconcileDutyFlags: organizationId is required');
        expect(h.state.timeline).toHaveLength(0);
        expect(flagsOf(ORG_A)).toEqual([[1, true]]);
        expect(dutyBroadcasts()).toHaveLength(0);
    });
});

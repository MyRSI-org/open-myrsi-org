import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The sweep: expireShifts (lib/db/duty.ts), the body of CRON_JOBS.duty_cleanup
// =============================================================================
// Expiry is READ-TIME everywhere (lib/duty.ts already reads a past ends_at as not on duty).
// Nobody is switched off for alt-tabbing. Same row-store stub as tests/dutyShift.test.ts.
//
// Rules pinned here (each names its test below):
//   - closes ONLY rows whose ends_at ≤ now, platform-wide, as 'expired' with ended_at = ends_at;
//   - status-guarded: a row already ended is untouched on a re-run (idempotent under the
//     fail-open cron lease — two overlapping runs cannot both count the same row);
//   - is_duty mirrored per org for the members whose rows expired, only where it was true,
//     and NOT for a member who already holds a new open row;
//   - ONE event-only duty_update per org touched; zero when nothing expired;
//   - never reads settings / presence.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown>; channel: string }>,
        timeline: [] as Array<{ table: string; verb: string; preds: Array<{ op: string; col: string; val: unknown }>; patch?: Row }>,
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
        let countMode = false;
        let countRows = false;
        let limitN = Infinity;
        let orderBy: { col: string; ascending: boolean } | null = null;

        const settle = (): { data: Row[] | null; count?: number; error: { code: string; message: string } | null } => {
            state.timeline.push({ table, verb, preds: preds.map((p) => ({ op: p.op, col: p.col, val: p.val })), ...(verb === 'update' ? { patch } : {}) });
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
            return countMode ? { data: null, count: matched.length, error: null } : { data: page, ...(countRows ? { count: matched.length } : {}), error: null };
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts?.head) countMode = true; else if (opts?.count) countRows = true; return builder; },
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

import { expireShifts } from '../lib/db/duty';

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = new Date('2026-09-20T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

type Row = Record<string, unknown>;

const addUser = (id: number, org: string, isDuty: boolean) => {
    (h.state.rows.users as Row[]).push({ id, organization_id: org, role_id: 2, deleted_at: null, is_duty: isDuty });
};
const addShift = (id: string, org: string, userId: number, endsAtOffset: number, ended?: { reason: string; at: string }) => {
    const row: Row = {
        id, organization_id: org, user_id: userId, capability: null, channel: null, location: null,
        started_at: at(-3 * HOUR), ends_at: at(endsAtOffset), topped_up_at: null,
        ended_at: ended?.at ?? null, ended_reason: ended?.reason ?? null, cleared_by: null,
    };
    (h.state.rows.duty_shifts as Row[]).push(row);
    return row;
};
const shift = (id: string) => (h.state.rows.duty_shifts as Row[]).find((s) => s.id === id) as Row;
const user = (id: number) => (h.state.rows.users as Row[]).find((u) => u.id === id) as Row;
const sweeps = () => h.state.broadcasts.filter((b) => b.event === 'duty_update');

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.state.rows = { users: [], duty_shifts: [], settings: [{ organization_id: ORG_A, key: 'brandingConfig', value: { dutyTimeoutMinutes: 1 } }], user_presence: [{ user_id: 1, organization_id: ORG_A, last_active_at: at(-5 * HOUR) }] };
    h.state.broadcasts = [];
    h.state.timeline = [];
    h.state.errors = {};
    h.logger.error.mockClear();
});

describe('expireShifts', () => {
    it('closes ONLY rows whose clock has run out, platform-wide, as expired at the clock\'s time — and mirrors is_duty per org', async () => {
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);          // ran out a minute ago
        addUser(2, ORG_A, true); addShift('a2', ORG_A, 2, 0);             // ends exactly now (≤ now)
        addUser(3, ORG_A, true); addShift('a3', ORG_A, 3, 2 * HOUR);      // live
        addUser(4, ORG_B, true); addShift('b4', ORG_B, 4, -10 * MIN);     // another org
        addUser(5, ORG_B, true);                                           // a stale flag with no row: not this sweep's business

        await expect(expireShifts(NOW)).resolves.toEqual({ orgs: 2, expired: 3, expiredByOrg: { [ORG_A]: 2, [ORG_B]: 1 }, more: false });

        expect(shift('a1')).toMatchObject({ ended_reason: 'expired', ended_at: at(-MIN) });
        expect(shift('a2')).toMatchObject({ ended_reason: 'expired', ended_at: at(0) });
        expect(shift('a3')).toMatchObject({ ended_reason: null, ended_at: null });
        expect(shift('b4')).toMatchObject({ ended_reason: 'expired', ended_at: at(-10 * MIN) });

        expect(user(1).is_duty).toBe(false);
        expect(user(2).is_duty).toBe(false);
        expect(user(3).is_duty).toBe(true);
        expect(user(4).is_duty).toBe(false);
        expect(user(5).is_duty).toBe(true);
    });

    it('is status-guarded: a re-run touches nothing, and a row somebody ended in the meantime keeps their reason', async () => {
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);
        addUser(2, ORG_A, false); addShift('a2', ORG_A, 2, -MIN, { reason: 'off', at: at(-30 * 1000) });
        addUser(3, ORG_A, false); addShift('a3', ORG_A, 3, -MIN, { reason: 'cleared', at: at(-30 * 1000) });

        await expect(expireShifts(NOW)).resolves.toEqual({ orgs: 1, expired: 1, expiredByOrg: { [ORG_A]: 1 }, more: false });
        expect(shift('a2').ended_reason).toBe('off');
        expect(shift('a3').ended_reason).toBe('cleared');
        expect(sweeps()).toHaveLength(1);

        h.state.broadcasts = [];
        await expect(expireShifts(NOW)).resolves.toEqual({ orgs: 0, expired: 0, expiredByOrg: {}, more: false });
        expect(sweeps()).toHaveLength(0);
        const updates = h.state.timeline.filter((t) => t.table === 'duty_shifts' && t.verb === 'update');
        expect(updates.length).toBeGreaterThan(0);
        for (const u of updates) expect(u.preds).toEqual(expect.arrayContaining([{ op: 'is', col: 'ended_at', val: null }]));
    });

    it('emits ONE event-only duty_update per org touched, on the base channel, and none when nothing expired', async () => {
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);
        addUser(2, ORG_A, true); addShift('a2', ORG_A, 2, -2 * MIN);
        addUser(3, ORG_B, true); addShift('b3', ORG_B, 3, -MIN);
        addUser(4, 'org-c', true); addShift('c4', 'org-c', 4, HOUR);

        await expireShifts(NOW);
        expect(sweeps()).toEqual(expect.arrayContaining([
            { event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG_A}` },
            { event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG_B}` },
        ]));
        expect(sweeps()).toHaveLength(2);
        // Event-only: no member id, no count — every Client is on this channel.
        for (const b of sweeps()) expect(b.payload).toEqual({ part: 'board' });
    });

    it('the flag mirror is org-scoped and only where it was true — and a member who already started again keeps theirs', async () => {
        addUser(1, ORG_A, true); addShift('a1-old', ORG_A, 1, -MIN);
        addShift('a1-new', ORG_A, 1, 3 * HOUR);   // started again after the lapse (unique index: one OPEN row after the sweep)
        addUser(2, ORG_A, true); addShift('a2', ORG_A, 2, -MIN);
        addUser(2, ORG_B, true);                    // same id in another org (a different row): must stay

        await expect(expireShifts(NOW)).resolves.toEqual({ orgs: 1, expired: 2, expiredByOrg: { [ORG_A]: 2 }, more: false });
        expect(shift('a1-old').ended_reason).toBe('expired');
        expect(shift('a1-new').ended_reason).toBeNull();
        expect(user(1).is_duty).toBe(true);
        const flags = (h.state.rows.users as Row[]).filter((u) => u.id === 2).map((u) => [u.organization_id, u.is_duty]);
        expect(flags).toEqual(expect.arrayContaining([[ORG_A, false], [ORG_B, true]]));
        const mirror = h.state.timeline.find((t) => t.table === 'users' && t.verb === 'update');
        expect(mirror?.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG_A },
            { op: 'eq', col: 'is_duty', val: true },
        ]));
        expect((mirror?.preds.find((p) => p.col === 'id')?.val as number[])).toEqual([2]);
    });

    it('never reads settings or presence — the inactivity threshold switches nobody off any more', async () => {
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);
        await expireShifts(NOW);
        const tables = h.state.timeline.map((t) => t.table);
        expect(tables).not.toContain('settings');
        expect(tables).not.toContain('user_presence');
        expect(tables).toContain('duty_shifts');
    });

    it('a failed per-row update is logged and the rest of the', async () => {
        addUser(1, ORG_A, true); addShift('a1', ORG_A, 1, -MIN);
        addUser(2, ORG_A, true); addShift('a2', ORG_A, 2, -2 * MIN);
        // the candidate read succeeds; the FIRST update on duty_shifts fails
        const original = h.supabaseStub.from;
        let reads = 0;
        h.supabaseStub.from = (table: string) => {
            const b = original(table);
            if (table === 'duty_shifts' && ++reads === 2) h.state.errors.duty_shifts = { code: '40001', message: 'serialization failure' };
            return b;
        };
        try {
            await expect(expireShifts(NOW)).resolves.toEqual({ orgs: 1, expired: 1, expiredByOrg: { [ORG_A]: 1 }, more: true });   // a row left for the next run: the backstop runs again the next minute
        } finally {
            h.supabaseStub.from = original;
        }
        expect(h.logger.error).toHaveBeenCalledWith('duty shift expiry failed', expect.objectContaining({ organizationId: ORG_A }));
    });
});

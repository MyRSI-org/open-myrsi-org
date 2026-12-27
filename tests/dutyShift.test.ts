import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';
import { withJsonPathItems } from './helpers/fakePostgrest';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';

// =============================================================================
// Duty as a shift: the member's verbs and the officer's clear (lib/db/duty.ts)
// =============================================================================
// These pin the WRITE side of the shift row against a row-store stub (the idiom of
// tests/notificationSpine.test.ts, extended with gt/lte/neq/upsert and an ordered
// timeline so "before any write" is an index comparison). The REAL lib/db/common.ts,
// lib/db/system.ts (getAllSettings / getServiceTypes read the seeded `settings` and
// `service_types` rows) and lib/duty.ts run; only the spine, the system-role lookup and
// the logger are mocked.
//
// Rules pinned here (each names its test below); nobody sets another member's duty;
// start/top-up/end are the member's own.
//           clear is attributed (cleared_by) and refuses self; the member is told (fyi). Mode
//           off refuses a start (SecurityDenial, audited) but end/clear still work. A start
//           while live is a top-up on the SAME row; a start after a lapse is a NEW row and the
//           lapsed one is recorded as 'expired' first. `is_duty` is dual-written in the same
//           sequence as the row on every path. Every fn fails closed on a missing org; a
//           client-supplied target id is asserted in-org BEFORE anything is written. One
//           EVENT-ONLY `duty_update` broadcast per mutation, on the base channel (a member id
//           there would be a per-member on/off feed to every Client). Pinned per path AND by the
//           afterEach below over every test in the file. A member's Go off / an officer's Clear
//           landing on a lapsed-OPEN row records 'expired' and STILL signals. `targetUserId` is
//           the one field the dispatcher does not force: clearShift coerces it before the self
//           check and the in-org assert, and refuses anything that is not a positive integer
//           before reading or writing anything. "Start again" is the same shift again: a lapsed
//           row's capability carries over when the caller names none; a capability the org
//           retired downgrades to a plain on instead of stranding the member; an explicit one
//           overrides, an explicit null clears. On a LIVE row, undefined keeps and null clears
//           (the db contract the client honours by omitting it). Going on duty asks only for the
//           role: a channel or location on the input is never written (start, top-up or Start
//           again), and the wire row has neither key. 10a — a capability is one of the org's own
//           words, or refused.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown>; channel: string }>,
        /** Every settle, in call order. */
        timeline: [] as Array<{ table: string; verb: string; preds: Array<{ op: string; col: string; val: unknown }> }>,
        nextId: 100,
        /** `<table>` → error returned by the NEXT settle on that table (then cleared). */
        errors: {} as Record<string, { code: string; message: string } | undefined>,
    };

    type Pred = { op: string; col: string; val: unknown; val2?: unknown };
    const isNull = (x: unknown) => x === null || x === undefined;
    const matches = (r: Row, preds: Pred[]) => preds.every((p) => {
        // Embed-path predicates (`responders.user_id`) are applied to the embed, not the parent.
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
                // The table's nullable columns default to NULL (002), as Postgres would return them.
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
            // The one embed the module reads: `responders:request_responders!inner(user_id)`,
            // filtered by `responders.user_id` — PostgREST restricts the PARENT to rows with at
            // least one matching child and lists only the matching children.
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
    const error = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error, child: (): unknown => logger };

    const spine = {
        notify: vi.fn(async (_input: NotifyInput) => ({ recipientIds: [] as number[], notificationIds: [] as number[] })),
        resolveNotifications: vi.fn(async (_input: ResolveInput) => 0),
        createNotification: vi.fn(async () => null),
    };

    return { state, supabaseStub, warn, error, logger, spine };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/notifications.js', () => h.spine);
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common.js')>();
    return { ...actual, getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }) };
});
// deleteUser's side paths (member count, crafting offers) are not under test here.
vi.mock('../lib/db/organizations.js', () => ({
    updateOrgMemberCount: vi.fn(async () => ({})),
    canAddMember: vi.fn(async () => ({ allowed: true })),
    calculateMemberCount: vi.fn(async () => 0),
    getTierLimits: vi.fn(async () => ({ min: 0, max: null })),
}));
vi.mock('../lib/db/blueprints.js', () => ({ withdrawCraftingOffers: vi.fn(async () => undefined) }));

import {
    startShift, topUpShift, endShift, clearShift, assertUserInOrg, getDutyReading, getDutyBoard,
    DUTY_SHIFT_SELECT, DEFAULT_SHIFT_MS,
} from '../lib/db/duty';
import { deleteUser } from '../lib/db/users';
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-a';
const FOREIGN = 'org-b';
const MEMBER = 7;
const OTHER = 8;
const OFFICER = 9;
const HOUR = 60 * 60 * 1000;

const iso = (ms: number) => new Date(ms).toISOString();

type Row = Record<string, unknown>;

const seedOrg = (opts: { mode?: 'off' | 'availability' | 'absent'; serviceTypes?: ReadonlyArray<{ name: string; isActive: boolean }>; specialisations?: readonly string[] } = {}) => {
    const branding: Row = { name: 'ORG', dutyTimeoutMinutes: 30 };
    if (opts.mode && opts.mode !== 'absent') branding.dutyMode = opts.mode;
    h.state.rows.settings = [{ organization_id: ORG, key: 'brandingConfig', value: branding }];
    h.state.rows.service_types = (opts.serviceTypes ?? []).map((t, i) => ({ id: i + 1, organization_id: ORG, name: t.name, icon: 'i', color: '#000', description: '', is_active: t.isActive, created_at: iso(0), discord_channel_id: null }));
    h.state.rows.specialization_tags = (opts.specialisations ?? []).map((name, i) => ({ id: i + 1, organization_id: ORG, name }));
    h.state.rows.users = [
        { id: MEMBER, organization_id: ORG, role_id: 2, deleted_at: null, is_duty: false, name: 'Member Seven' },
        { id: OTHER, organization_id: ORG, role_id: 2, deleted_at: null, is_duty: false, name: 'Member Eight' },
        { id: OFFICER, organization_id: ORG, role_id: 3, deleted_at: null, is_duty: false, name: 'Officer Nine' },
        { id: 20, organization_id: FOREIGN, role_id: 2, deleted_at: null, is_duty: false, name: 'Foreign' },
    ];
    h.state.rows.user_presence = [];
    h.state.rows.duty_shifts = [];
    h.state.rows.request_responders = [];
    h.state.rows.service_requests = [];
};

const shifts = () => h.state.rows.duty_shifts as Row[];
const user = (id: number) => (h.state.rows.users as Row[]).find((u) => u.id === id) as Row;
const presence = (id: number) => (h.state.rows.user_presence as Row[]).find((p) => p.user_id === id) as Row | undefined;
const writes = () => h.state.timeline.filter((t) => t.verb !== 'select');
/** An input as a stale tab would send it: the retired channel and location ride along. */
const withRetired = (input: Record<string, unknown>) => input as unknown as Parameters<typeof startShift>[0];
const dutyBroadcasts = () => h.state.broadcasts.filter((b) => b.event === 'duty_update');

/** A live row started `agoMs` ago (three hours long unless `endsInMs` says otherwise). */
const seedLive = (userId: number, agoMs = 10 * 60 * 1000, endsInMs = DEFAULT_SHIFT_MS - agoMs): Row => {
    const row: Row = {
        id: `live-${userId}`, organization_id: ORG, user_id: userId, capability: null, channel: null, location: null,
        started_at: iso(Date.now() - agoMs), ends_at: iso(Date.now() + endsInMs), topped_up_at: null,
        ended_at: null, ended_reason: null, cleared_by: null,
    };
    shifts().push(row);
    user(userId).is_duty = true;
    return row;
};

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.state.rows = {};
    h.state.broadcasts = [];
    h.state.timeline = [];
    h.state.errors = {};
    h.warn.mockClear();
    h.error.mockClear();
    h.spine.notify.mockClear();
    h.spine.notify.mockImplementation(async () => ({ recipientIds: [], notificationIds: [] }));
    seedOrg();
});

// A `duty_update` on the base channel is event-only. `{ userId }` there was a per-member
// came-on / went-off feed to every Client's socket (the handler never read it; a Client
// could pair the id with the names on their own requests). Whatever a test above did,
// nothing it broadcast may carry a key.
afterEach(() => {
    for (const b of dutyBroadcasts()) {
        expect(b.channel, 'duty_update rides the base channel (Clients need the count)').toBe(`db-changes-${ORG}`);
        // The one key is the part that moved, never an id or a name.
        expect(b.payload, `duty_update carries only its part, got ${JSON.stringify(b.payload)}`).toEqual({ part: 'board' });
    }
});

describe('startShift — the member goes on for three hours', () => {
    it('inserts ONE row ending 3 h from now, mirrors is_duty, stamps the heartbeat and emits one event-only duty_update', async () => {
        const before = Date.now();
        const row = await startShift(withRetired({ organizationId: ORG, userId: MEMBER, channel: ' Ops net ', location: 'Port Olisar' }));

        expect(shifts()).toHaveLength(1);
        expect(row.user_id).toBe(MEMBER);
        expect(row.ended_at).toBeNull();
        expect(row.ended_reason).toBeNull();
        expect(row.capability).toBeNull();
        // The retired words are never stored: the column keeps its NULL default.
        expect(shifts()[0]).toMatchObject({ channel: null, location: null });
        const ends = Date.parse(row.ends_at);
        expect(ends - Date.parse(row.started_at)).toBe(DEFAULT_SHIFT_MS);
        expect(ends).toBeGreaterThanOrEqual(before + DEFAULT_SHIFT_MS);

        expect(user(MEMBER).is_duty).toBe(true);
        expect(presence(MEMBER)?.organization_id).toBe(ORG);
        expect(Date.parse(String(presence(MEMBER)?.last_active_at))).toBeGreaterThanOrEqual(before);

        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });

    it('the mode setting absent reads as availability (an old org and a new org are the same org)', async () => {
        seedOrg({ mode: 'absent' });
        await expect(startShift({ organizationId: ORG, userId: MEMBER })).resolves.toMatchObject({ user_id: MEMBER });
    });

    it('while a row is LIVE it is a top-up: same id, started_at untouched, ends_at moved, topped_up_at set — never a second row', async () => {
        const live = seedLive(MEMBER, 2 * HOUR);
        const startedAt = live.started_at;
        const endsBefore = String(live.ends_at);

        const row = await startShift({ organizationId: ORG, userId: MEMBER, capability: undefined });

        expect(shifts()).toHaveLength(1);
        expect(row.id).toBe(live.id);
        expect(row.started_at).toBe(startedAt);
        expect(Date.parse(row.ends_at)).toBeGreaterThan(Date.parse(endsBefore));
        expect(Date.parse(row.ends_at) - Date.now()).toBeGreaterThan(DEFAULT_SHIFT_MS - 5000);
        expect(row.topped_up_at).not.toBeNull();
        expect(dutyBroadcasts()).toHaveLength(1);
    });

    it('a top-up through start never writes a channel or a location: an older row keeps what it had, unread', async () => {
        const live = seedLive(MEMBER);
        live.channel = 'old net';
        live.location = 'old place';
        const row = await startShift(withRetired({ organizationId: ORG, userId: MEMBER, channel: 'new net', location: 'new place' }));
        expect(row.id).toBe(live.id);
        expect(shifts()).toHaveLength(1);
        expect(live).toMatchObject({ channel: 'old net', location: 'old place' });
    });

    it('a LIVE row topped up with NO capability keeps it; an explicit null clears it (undefined keeps, null clears)', async () => {
        seedOrg({ serviceTypes: [{ name: 'Salvage', isActive: true }] });
        const live = seedLive(MEMBER);
        live.capability = 'Salvage';

        const kept = await startShift({ organizationId: ORG, userId: MEMBER });
        expect(kept.id).toBe(live.id);
        expect(kept).toMatchObject({ capability: 'Salvage' });
        expect(shifts()).toHaveLength(1);

        const cleared = await startShift({ organizationId: ORG, userId: MEMBER, capability: null });
        expect(cleared.id).toBe(live.id);
        expect(cleared).toMatchObject({ capability: null });
    });

    it('after a LAPSE it is a NEW row and the old one is recorded as expired first', async () => {
        const lapsed = seedLive(MEMBER, 4 * HOUR, -HOUR);   // ended an hour ago, still open
        const row = await startShift({ organizationId: ORG, userId: MEMBER });

        expect(row.id).not.toBe(lapsed.id);
        expect(shifts()).toHaveLength(2);
        const old = shifts().find((s) => s.id === lapsed.id) as Row;
        expect(old.ended_reason).toBe('expired');
        expect(old.ended_at).toBe(lapsed.ends_at);   // the clock's time, not the member's press
        expect(user(MEMBER).is_duty).toBe(true);
    });

    // "Start again" is the same shift again. The header re-sends the lapsed row's capability,
    // and a service type the admin had since deactivated made every press 'Unknown capability'
    // for the lapsed hour with no other way on.
    describe('"Start again" carries the lapsed row\'s role over', () => {
        /** A lapsed-open row with a role, and the retired words an older build wrote. */
        const seedLapsedWithWords = (opts: { salvageActive: boolean }) => {
            seedOrg({ serviceTypes: [{ name: 'Salvage', isActive: opts.salvageActive }, { name: 'Medical', isActive: true }] });
            const lapsed = seedLive(MEMBER, 4 * HOUR, -HOUR);
            lapsed.capability = 'Salvage';
            lapsed.channel = 'Med-1';
            lapsed.location = 'Daymar';
            return lapsed;
        };

        it('with NO fields the new row carries the capability, and never the channel or location', async () => {
            const lapsed = seedLapsedWithWords({ salvageActive: true });
            const row = await startShift({ organizationId: ORG, userId: MEMBER });
            expect(row.id).not.toBe(lapsed.id);
            expect(row).toMatchObject({ capability: 'Salvage', ended_at: null });
            expect(shifts().find((s) => s.id === row.id)).toMatchObject({ channel: null, location: null });
            expect((shifts().find((s) => s.id === lapsed.id) as Row).ended_reason).toBe('expired');
        });

        it('a capability the org has since deactivated downgrades to a plain on — nothing is refused', async () => {
            seedLapsedWithWords({ salvageActive: false });
            const row = await startShift({ organizationId: ORG, userId: MEMBER });
            expect(row).toMatchObject({ capability: null, ended_at: null });
            expect(user(MEMBER).is_duty).toBe(true);
            expect(dutyBroadcasts()).toHaveLength(1);
        });

        it('an explicit capability overrides the carried one; a channel or location sent with it is not stored', async () => {
            seedLapsedWithWords({ salvageActive: true });
            const row = await startShift(withRetired({ organizationId: ORG, userId: MEMBER, capability: 'medical', channel: 'Ops-2', location: 'Yela' }));
            expect(row).toMatchObject({ capability: 'Medical' });
            expect(shifts().find((s) => s.id === row.id)).toMatchObject({ channel: null, location: null });
        });

        it('an explicit null clears the capability', async () => {
            seedLapsedWithWords({ salvageActive: true });
            const row = await startShift({ organizationId: ORG, userId: MEMBER, capability: null });
            expect(row).toMatchObject({ capability: null });
        });

        it('a word the org never had (typed explicitly) is still refused — the downgrade is for the CARRIED word only', async () => {
            seedLapsedWithWords({ salvageActive: false });
            await expect(startShift({ organizationId: ORG, userId: MEMBER, capability: 'Salvage' })).rejects.toThrow('Unknown capability');
            expect(shifts()).toHaveLength(1);   // the lapsed row is untouched: the refusal came before the close
            expect(writes()).toHaveLength(0);
        });
    });

    it('mode OFF refuses with an audited SecurityDenial and writes nothing', async () => {
        seedOrg({ mode: 'off' });
        const p = startShift({ organizationId: ORG, userId: MEMBER });
        await expect(p).rejects.toBeInstanceOf(SecurityDenial);
        await expect(p).rejects.toMatchObject({ auditEvent: 'authz.duty_mode_off.denied', message: 'Shifts are off in this org.' });
        expect(shifts()).toHaveLength(0);
        expect(writes()).toHaveLength(0);
        expect(dutyBroadcasts()).toHaveLength(0);
    });

    it('a capability outside the org\'s ACTIVE service types is refused; a match is stored in the org\'s own spelling', async () => {
        seedOrg({ serviceTypes: [{ name: 'Medical', isActive: true }, { name: 'Salvage', isActive: false }] });
        await expect(startShift({ organizationId: ORG, userId: MEMBER, capability: 'Salvage' })).rejects.toThrow('Unknown capability');
        await expect(startShift({ organizationId: ORG, userId: MEMBER, capability: 'Towing' })).rejects.toThrow('Unknown capability');
        expect(shifts()).toHaveLength(0);
        const row = await startShift({ organizationId: ORG, userId: MEMBER, capability: '  medical ' });
        expect(row.capability).toBe('Medical');
    });

    it('an org with no active service types falls back to its specialisations; one with neither refuses every word', async () => {
        seedOrg({ specialisations: ['Pilot'] });
        const row = await startShift({ organizationId: ORG, userId: MEMBER, capability: 'pilot' });
        expect(row.capability).toBe('Pilot');

        seedOrg();
        await expect(startShift({ organizationId: ORG, userId: OTHER, capability: 'Pilot' })).rejects.toThrow('Unknown capability');
        await expect(startShift({ organizationId: ORG, userId: OTHER, capability: '' })).resolves.toMatchObject({ capability: null });
    });

    it.each([
        ['capability', 80, { serviceTypes: [{ name: 'x'.repeat(80), isActive: true }] }],
    ] as const)('%s is capped at %i characters after tags are stripped — over-length is refused, not truncated', async (field, max, org) => {
        seedOrg(org);
        const tooLong = 'x'.repeat(max + 1);
        await expect(startShift({ organizationId: ORG, userId: MEMBER, [field]: tooLong })).rejects.toThrow(`${field} is longer than ${max} characters`);
        expect(shifts()).toHaveLength(0);
        const row = await startShift({ organizationId: ORG, userId: MEMBER, [field]: `<b>${'x'.repeat(max)}</b>` });
        expect(row[field]).toBe('x'.repeat(max));
        await expect(startShift(withRetired({ organizationId: ORG, userId: OTHER, [field]: 42 }))).rejects.toThrow(`${field} must be text`);
    });
});

describe('topUpShift — another three hours on the live row', () => {
    it('moves ends_at and stamps topped_up_at; nothing live ⇒ throws', async () => {
        await expect(topUpShift({ organizationId: ORG, userId: MEMBER })).rejects.toThrow('No active shift to top up.');
        expect(dutyBroadcasts()).toHaveLength(0);

        const live = seedLive(MEMBER, 2 * HOUR);
        const row = await topUpShift({ organizationId: ORG, userId: MEMBER });
        expect(row.id).toBe(live.id);
        expect(Date.parse(row.ends_at) - Date.now()).toBeGreaterThan(DEFAULT_SHIFT_MS - 5000);
        expect(row.topped_up_at).not.toBeNull();
        expect(user(MEMBER).is_duty).toBe(true);
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });

    it('a lapsed row is not live: nothing to top up (Start again starts a NEW lease)', async () => {
        seedLive(MEMBER, 4 * HOUR, -HOUR);
        await expect(topUpShift({ organizationId: ORG, userId: MEMBER })).rejects.toThrow('No active shift to top up.');
    });

    it('mode OFF refuses a top-up too — the org does not run shifts', async () => {
        seedOrg({ mode: 'off' });
        seedLive(MEMBER);
        await expect(topUpShift({ organizationId: ORG, userId: MEMBER })).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('endShift — the member goes off', () => {
    it('records \'off\', mirrors is_duty false and emits one event-only broadcast', async () => {
        const live = seedLive(MEMBER);
        await expect(endShift({ organizationId: ORG, userId: MEMBER })).resolves.toBe(true);
        const row = shifts().find((s) => s.id === live.id) as Row;
        expect(row.ended_reason).toBe('off');
        expect(row.ended_at).not.toBeNull();
        expect(row.cleared_by).toBeNull();
        expect(user(MEMBER).is_duty).toBe(false);
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });

    it('nothing live ⇒ false, no throw, no write, no broadcast (idempotent)', async () => {
        await expect(endShift({ organizationId: ORG, userId: MEMBER })).resolves.toBe(false);
        expect(writes()).toHaveLength(0);
        expect(dutyBroadcasts()).toHaveLength(0);
    });

    it('a lapsed-OPEN row is recorded as the clock\'s verdict (expired), never as the member\'s (off) — and STILL signals once', async () => {
        const lapsed = seedLive(MEMBER, 4 * HOUR, -HOUR);
        await expect(endShift({ organizationId: ORG, userId: MEMBER })).resolves.toBe(false);
        const row = shifts().find((s) => s.id === lapsed.id) as Row;
        expect(row.ended_reason).toBe('expired');
        expect(row.ended_at).toBe(lapsed.ends_at);
        expect(user(MEMBER).is_duty).toBe(false);
        // Or every other board keeps 'Available'.
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });

    it('still works with the mode OFF — downgrading strands nobody on a row', async () => {
        seedOrg({ mode: 'off' });
        seedLive(MEMBER);
        await expect(endShift({ organizationId: ORG, userId: MEMBER })).resolves.toBe(true);
        expect(h.state.timeline.some((t) => t.table === 'settings')).toBe(false);
    });
});

describe('clearShift — an officer clears, attributed, and the member is told', () => {
    it('records \'cleared\' + cleared_by, mirrors is_duty, broadcasts, and writes ONE fyi to the member with a generic body', async () => {
        const live = seedLive(MEMBER);
        const row = await clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: OFFICER });

        expect(row?.id).toBe(live.id);
        expect(row?.ended_reason).toBe('cleared');
        expect(row?.cleared_by).toBe(OFFICER);
        expect(user(MEMBER).is_duty).toBe(false);
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);

        expect(h.spine.notify).toHaveBeenCalledTimes(1);
        const notice = h.spine.notify.mock.calls[0][0];
        expect(notice).toMatchObject({
            organizationId: ORG,
            to: { users: [MEMBER] },
            kind: 'fyi',
            category: 'ops_duty',
            source: 'duty',
            sourceId: live.id,
            type: 'duty_cleared',
            link: 'member-record',
            metadata: { clearedBy: OFFICER },
        });
        // Generic: no name, no reason — the attribution rides the row and the metadata.
        expect(`${notice.title} ${notice.body}`).not.toMatch(/Officer Nine|Member Seven/);
    });

    it('refuses self — a member ends their own shift with endShift', async () => {
        seedLive(MEMBER);
        await expect(clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: MEMBER })).rejects.toThrow(/end your own shift/i);
        expect(writes()).toHaveLength(0);
        expect(h.spine.notify).not.toHaveBeenCalled();
    });

    it('a target outside the org is a SecurityDenial (authz.cross_org.denied) BEFORE any write — the timeline holds only the lookup', async () => {
        seedLive(20);   // the foreign member's live row exists; it must be untouched
        const p = clearShift({ organizationId: ORG, targetUserId: 20, clearedBy: OFFICER });
        await expect(p).rejects.toBeInstanceOf(SecurityDenial);
        await expect(p).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(writes()).toHaveLength(0);
        expect(h.state.timeline.map((t) => t.table)).toEqual(['users']);
        expect((shifts()[0] as Row).ended_at).toBeNull();
        expect(h.spine.notify).not.toHaveBeenCalled();
    });

    it('a soft-deleted target is not in the org either', async () => {
        user(OTHER).deleted_at = iso(Date.now());
        await expect(clearShift({ organizationId: ORG, targetUserId: OTHER, clearedBy: OFFICER })).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('nothing live ⇒ null, nobody told, no write, no broadcast', async () => {
        await expect(clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: OFFICER })).resolves.toBeNull();
        expect(h.spine.notify).not.toHaveBeenCalled();
        expect(writes()).toHaveLength(0);
        expect(dutyBroadcasts()).toHaveLength(0);
    });

    it('a lapsed-OPEN row is recorded as expired (the clock decided, not the officer), nobody is told — and it STILL signals once', async () => {
        const lapsed = seedLive(MEMBER, 4 * HOUR, -HOUR);
        await expect(clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: OFFICER })).resolves.toBeNull();
        const row = shifts().find((s) => s.id === lapsed.id) as Row;
        expect(row.ended_reason).toBe('expired');
        expect(row.cleared_by).toBeNull();
        expect(row.ended_at).toBe(lapsed.ends_at);
        expect(user(MEMBER).is_duty).toBe(false);
        expect(h.spine.notify).not.toHaveBeenCalled();
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });

    // `targetUserId` is deliberately NOT dispatcher-forced, so it arrives as whatever JSON
    // the client sent. A strict `===` against the forced numeric actor id let a string '9'
    // clear the officer's own shift as 'cleared by themselves'.
    describe('targetUserId is coerced before the self check and the in-org assert', () => {
        const asTarget = (v: unknown) => v as number;

        it('a string id of a live member clears that member (PostgREST would have matched it; the check must too)', async () => {
            const live = seedLive(MEMBER);
            const row = await clearShift({ organizationId: ORG, targetUserId: asTarget(String(MEMBER)), clearedBy: OFFICER });
            expect(row?.id).toBe(live.id);
            expect(row?.ended_reason).toBe('cleared');
            expect(row?.cleared_by).toBe(OFFICER);
            expect(h.spine.notify).toHaveBeenCalledTimes(1);
            expect(h.spine.notify.mock.calls[0][0].to).toEqual({ users: [MEMBER] });
        });

        it('a string id equal to clearedBy is refused as SELF — nothing read, nothing written, nobody told', async () => {
            seedLive(OFFICER);
            await expect(clearShift({ organizationId: ORG, targetUserId: asTarget(String(OFFICER)), clearedBy: OFFICER })).rejects.toThrow(/end your own shift/i);
            expect(h.state.timeline).toHaveLength(0);
            expect((shifts()[0] as Row).ended_at).toBeNull();
            expect(h.spine.notify).not.toHaveBeenCalled();
            expect(dutyBroadcasts()).toHaveLength(0);
        });

        it.each([
            [0], [-1], [1.5], ['x'], ['1.5'], ['-7'], [''], [null], [undefined], [NaN], [{ id: 7 }],
            // Number()'s coercions, which a loose parser would have let through as 1 / 7 / 7 / 7.
            [true], [[7]], ['0x7'], [' 7 '],
        ])('%j is refused with "positive integer" before anything is read or written', async (bad) => {
            seedLive(MEMBER);
            await expect(clearShift({ organizationId: ORG, targetUserId: asTarget(bad), clearedBy: OFFICER })).rejects.toThrow('positive integer');
            expect(h.state.timeline).toHaveLength(0);
            expect(writes()).toHaveLength(0);
            expect((shifts()[0] as Row).ended_at).toBeNull();
            expect(h.spine.notify).not.toHaveBeenCalled();
            expect(dutyBroadcasts()).toHaveLength(0);
        });
    });

    it('a failed notice never fails the clear (the row moved first)', async () => {
        seedLive(MEMBER);
        h.spine.notify.mockImplementationOnce(async () => { throw new Error('spine down'); });
        const row = await clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: OFFICER });
        expect(row?.ended_reason).toBe('cleared');
        expect(h.warn).toHaveBeenCalledWith('duty clear notice failed', expect.objectContaining({ organizationId: ORG, targetUserId: MEMBER }));
    });

    it('still works with the mode OFF', async () => {
        seedOrg({ mode: 'off' });
        seedLive(MEMBER);
        await expect(clearShift({ organizationId: ORG, targetUserId: MEMBER, clearedBy: OFFICER })).resolves.toMatchObject({ ended_reason: 'cleared' });
    });
});

describe('deleteUser closes the live shift', () => {
    it('a removed member\'s live row is ended as \'off\' and the board is told', async () => {
        const live = seedLive(MEMBER);
        await deleteUser(MEMBER, ORG);
        const row = shifts().find((s) => s.id === live.id) as Row;
        expect(row.ended_reason).toBe('off');
        expect(user(MEMBER).is_duty).toBe(false);
        expect(user(MEMBER).deleted_at).not.toBeNull();
        expect(dutyBroadcasts()).toEqual([{ event: 'duty_update', payload: { part: 'board' }, channel: `db-changes-${ORG}` }]);
    });
});

describe('Every function fails closed on a missing org', () => {
    const none = undefined as unknown as string;
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['startShift', () => startShift({ organizationId: none, userId: MEMBER })],
        ['topUpShift', () => topUpShift({ organizationId: none, userId: MEMBER })],
        ['endShift', () => endShift({ organizationId: none, userId: MEMBER })],
        ['clearShift', () => clearShift({ organizationId: none, targetUserId: MEMBER, clearedBy: OFFICER })],
        ['assertUserInOrg', () => assertUserInOrg(none, MEMBER)],
        ['getDutyReading', () => getDutyReading(none)],
        ['getDutyBoard', () => getDutyBoard(none, { permissions: [] })],
    ];
    for (const [name, fn] of cases) {
        it(`${name} rejects with 'organizationId is required' before touching the DB`, async () => {
            await expect(fn()).rejects.toThrow(`${name}: organizationId is required`);
            expect(h.state.timeline).toHaveLength(0);
        });
    }
});

describe('the column list', () => {
    it('DUTY_SHIFT_SELECT names every wire column and nothing else (no created_at, no channel or location, no wildcard)', () => {
        const cols = DUTY_SHIFT_SELECT.split(',').map((c) => c.trim());
        expect(cols).toEqual(['id', 'organization_id', 'user_id', 'capability', 'started_at', 'ends_at', 'topped_up_at', 'ended_at', 'ended_reason', 'cleared_by']);
        expect(DUTY_SHIFT_SELECT).not.toContain('*');
    });
});

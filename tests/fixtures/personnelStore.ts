// Handed in as `lib/supabaseServer.js`'s `supabase`, so the REAL lib/db code — common.ts's
// broadcastToOrg and getSystemRoles, the real notify() and its audience resolver — runs over it.
//
// What it models, because the code under test relies on it (the brief's "fakes model the constraints"):
//   - every table has a COLUMN LIST: a select, a filter, an order, an insert or an update naming a
//     column the table does not have answers 42703, as PostgREST does;
//   - PostgREST's row cap: a row-returning read never returns more than MAX_ROWS (1,000) rows, whatever
//     `limit` asked for; `{ count: 'exact' }` still counts every matching row;
//   - foreign keys: an insert naming a missing parent answers 23503; deleting a commendation that
//     has awards answers 23503 (the FK has no ON DELETE);
//   - `maybeSingle()` refuses more than one row (PGRST116); `single()` refuses anything but one;
//   - an insert is all-or-nothing (a multi-row insert with one bad row writes none);
//   - `fail(fn)` injects an error for any call it answers;
//   - an org signal (the shared sink, tests/helpers/realtimeCapture.ts) and `channel(name).httpSend(event, payload)` are recorded in `broadcasts`.

import {
    RECORD_EVENT_FIELDS, RECORD_EVENT_LABEL_MAX, RECORD_EVENT_SEATS, RECORD_EVENT_SOURCES,
    RECORD_EVENT_SYSTEM_ACTORS, RECORD_EVENT_WRITTEN_KINDS,
} from '../../lib/memberProfile';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert';
export interface DbError { code: string; message: string }
export interface Call { table: string; verb: Verb; columns: string | null; preds: Pred[]; limit: number | null; rows: Row[] | null; patch: Row | null }
export interface Pred { op: 'eq' | 'neq' | 'in' | 'is' | 'gt' | 'lt' | 'gte' | 'lte'; col: string; val: unknown }

export const MAX_ROWS = 1000;

const COLUMNS: Record<string, readonly string[]> = {
    users: ['id', 'organization_id', 'role_id', 'deleted_at', 'departed_at', 'unit_id', 'rank_id', 'position_id', 'secondary_position_id', 'name', 'display_name', 'avatar_url', 'rsi_handle', 'timezone', 'date_format', 'created_at'],
    roles: ['id', 'organization_id', 'name', 'is_system'],
    units: ['id', 'organization_id', 'name', 'parent_unit_id', 'sort_order', 'leader_id', 'logo_url', 'banner_url', 'motto', 'description', 'has_radio_channel', 'linked_channel_id', 'is_restricted'],
    member_record_events: ['id', 'organization_id', 'user_id', 'kind', 'seat', 'field', 'from_label', 'to_label', 'actor_user_id', 'actor_system', 'source', 'created_at'],
    notifications: ['id', 'organization_id', 'user_id', 'type', 'title', 'body', 'link', 'metadata', 'read_at', 'created_at', 'kind', 'category', 'source', 'source_id', 'resolved_at', 'resolved_by', 'voice'],
    commendations: ['id', 'organization_id', 'name', 'description', 'icon', 'image_url', 'reputation_value', 'ribbon', 'catalogued'],
    user_commendations: ['id', 'user_id', 'commendation_id', 'awarded_at', 'awarded_by', 'reason', 'operation_uuid', 'reputation_value'],
    certifications: ['id', 'organization_id', 'name', 'description', 'icon', 'image_url', 'refresh_months', 'refresh_set_at'],
    user_certifications: ['user_id', 'certification_id', 'awarded_at', 'awarded_by', 'reviewed_at', 'reviewed_by', 'announced_at'],
    hr_transfer_requests: ['id', 'organization_id', 'user_id', 'current_unit_id', 'target_unit_id', 'reason', 'status', 'admin_notes', 'case_id', 'created_at', 'updated_at'],
    hr_applications: ['id', 'organization_id', 'linked_user_id', 'status', 'applicant_name', 'kind', 'outcome', 'referral_source', 'vacancy_id', 'internal', 'updated_at', 'decided_by', 'decided_at'],
    hr_job_applications: ['id', 'job_id', 'applicant_id', 'statement', 'created_at'],
    hr_job_postings: ['id', 'organization_id', 'position_id', 'title'],
    personnel_positions: ['id', 'organization_id', 'name'],
    user_hr_position_history: ['id', 'organization_id', 'user_id', 'position_id', 'started_at', 'ended_at', 'end_reason', 'assigned_by', 'reason', 'position_label', 'created_at'],
    unit_posts: ['id', 'unit_id', 'author_id', 'content', 'created_at', 'pinned'],
    settings: ['organization_id', 'key', 'value'],
    platform_settings: ['key', 'value'],
    member_absences: ['id', 'organization_id', 'user_id', 'starts_on', 'ends_on', 'notified_at', 'ended_at', 'ended_by', 'created_by', 'created_at', 'updated_at'],
    organizations: ['id', 'features', 'suspended_at', 'subscription_status', 'member_count', 'over_cap_grace_until', 'pricing_tier'],
    pricing_tiers: ['tier_name', 'max_members', 'is_active'],
    sweep_actions: ['id', 'organization_id', 'job', 'subject', 'record_id', 'outcome', 'count', 'created_at'],
    // notify()'s push step reads the recipients' choices and may hold a push inside quiet hours.
    notification_preferences: [
        'organization_id', 'user_id', 'push_work', 'push_about_me', 'push_ops_duty', 'push_org_business', 'push_trade',
        'discord_work', 'discord_about_me', 'discord_ops_duty', 'discord_org_business', 'discord_trade', 'quiet_start', 'quiet_end',
        'discord_dm_channel_id', 'discord_failed_at', 'updated_at',
    ],
    notification_push_holds: ['id', 'organization_id', 'user_id', 'notification_id', 'held_at'],
};

/** To-one embeds the code under test selects (`alias:table(cols)`), by the FK on the parent row. */
const EMBEDS: Record<string, Record<string, { table: string; fk: string }>> = {
    // Security stage 1: the post's unit and the award's member, embedded `!inner` and filtered by `alias.col` (the org).
    unit_posts: { author: { table: 'users', fk: 'author_id' }, unit: { table: 'units', fk: 'unit_id' } },
    user_commendations: { member: { table: 'users', fk: 'user_id' } },
    // The nested role_permissions under it is not modelled: the role row comes back without grants.
    users: { role: { table: 'roles', fk: 'role_id' } },
};

const NOT_NULL: Record<string, readonly string[]> = {
    member_record_events: ['organization_id', 'user_id', 'kind', 'source'],
    user_commendations: ['user_id', 'commendation_id', 'reason'],
    notifications: ['organization_id', 'user_id', 'type', 'title', 'kind', 'category'],
    unit_posts: ['unit_id', 'author_id', 'content'],
    member_absences: ['organization_id', 'user_id', 'starts_on', 'ends_on', 'created_by'],
};

/** Insert-time FKs: column → parent table (its `id`). A null value is allowed where the column is nullable. */
const FKS: Record<string, Record<string, string>> = {
    member_record_events: { user_id: 'users', actor_user_id: 'users' },
    user_commendations: { user_id: 'users', commendation_id: 'commendations', awarded_by: 'users' },
    unit_posts: { unit_id: 'units', author_id: 'users' },
};

/** A delete that would orphan a child: parent table → [child table, child column]. */
const RESTRICT: Record<string, Array<[string, string]>> = {
    commendations: [['user_commendations', 'commendation_id']],
};

const UUID_TABLES = new Set(['member_record_events', 'hr_transfer_requests', 'unit_posts', 'member_absences']);

/**
 * 027's member_absences rules, restated: the org-pair key onto users (23503), one open spell per member (23505), the
 * span and created_by CHECKs (23514). Null = the row passes. `others` are the table's other rows.
 */
export function absenceCheck(r: Row, others: readonly Row[], users: readonly Row[]): DbError | null {
    if (!users.some((u) => String(u.id) === String(r.user_id) && u.organization_id === r.organization_id)) return { code: '23503', message: 'member_absences_member_fkey' };
    const days = (Date.parse(String(r.ends_on)) - Date.parse(String(r.starts_on))) / 86_400_000;
    if (!(days >= 0 && days < 365)) return { code: '23514', message: 'member_absences_span' };
    if (String(r.created_by) !== String(r.user_id)) return { code: '23514', message: 'member_absences_created_by_member' };
    if ((r.ended_at ?? null) === null && others.some((o) => o !== r && String(o.user_id) === String(r.user_id) && (o.ended_at ?? null) === null)) {
        return { code: '23505', message: 'duplicate key value violates unique constraint "member_absences_one_open"' };
    }
    return null;
}

const inList = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const cpLen = (v: unknown) => (typeof v === 'string' ? Array.from(v).length : 0);

/** 012's member_record_events CHECK, restated over lib/memberProfile.ts's lists. Null = the row passes. */
export function recordEventCheck(r: Row): string | null {
    const isNull = (v: unknown) => v === null || v === undefined;
    // Every kind the writer writes is admitted by the live CHECK (033's: 027's, 028's, then certification).
    if (!inList(RECORD_EVENT_WRITTEN_KINDS, r.kind)) return 'kind';
    if (!isNull(r.seat) && !(r.kind === 'position' && inList(RECORD_EVENT_SEATS, r.seat))) return 'seat';
    if (!isNull(r.field) && !(r.kind === 'profile' && inList(RECORD_EVENT_FIELDS, r.field))) return 'field';
    if (r.kind === 'profile' && isNull(r.field)) return 'profile needs field';
    if (!isNull(r.from_label) && cpLen(r.from_label) > RECORD_EVENT_LABEL_MAX) return 'from_label';
    if (!isNull(r.to_label) && cpLen(r.to_label) > RECORD_EVENT_LABEL_MAX) return 'to_label';
    if (!isNull(r.actor_system) && !inList(RECORD_EVENT_SYSTEM_ACTORS, r.actor_system)) return 'actor_system';
    if (isNull(r.actor_user_id) && isNull(r.actor_system)) return 'actor';
    if (!inList(RECORD_EVENT_SOURCES, r.source)) return 'source';
    return null;
}

/** Top-level comma split that respects `(...)`. */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

export interface Store {
    client: {
        from: (table: string) => Builder;
        channel: (name: string) => { httpSend: (event: string, payload: Record<string, unknown>) => Promise<void> };
        removeChannel: (c: unknown) => void;
    };
    rows: Record<string, Row[]>;
    calls: Call[];
    broadcasts: Array<{ channel: string; event: string; payload: Record<string, unknown> }>;
    fail: (fn: ((c: Call) => DbError | null) | null) => void;
    reset: (rows: Record<string, Row[]>) => void;
}

// A thenable builder; typed loosely on purpose (it stands in for supabase-js's generic chain).
export type Builder = Record<string, (...args: never[]) => unknown> & PromiseLike<{ data: unknown; error: DbError | null; count?: number | null }>;

export function makeStore(seed: Record<string, Row[]> = {}): Store {
    const store = {
        rows: {} as Record<string, Row[]>,
        calls: [] as Call[],
        broadcasts: [] as Store['broadcasts'],
        failWith: null as ((c: Call) => DbError | null) | null,
        seq: {} as Record<string, number>,
    };
    const clone = (rows: Record<string, Row[]>) => Object.fromEntries(Object.entries(rows).map(([t, rs]) => [t, rs.map((r) => ({ ...r }))]));
    store.rows = clone(seed);

    const nextId = (table: string): string | number => {
        store.seq[table] = (store.seq[table] ?? 1000) + 1;
        const n = store.seq[table];
        return UUID_TABLES.has(table) ? `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` : n;
    };

    const known = (table: string, col: string) => (COLUMNS[table] ?? []).includes(col);
    const unknownCol = (table: string, col: string): DbError => ({ code: '42703', message: `column ${table}.${col} does not exist` });

    function builder(table: string): Builder {
        const call: Call = { table, verb: 'select', columns: null, preds: [], limit: null, rows: null, patch: null };
        let countMode: 'exact' | null = null;
        let head = false;
        let orderCol: string | null = null;
        let offset = 0;
        let orderAsc = true;
        let problem: DbError | null = COLUMNS[table] ? null : { code: '42P01', message: `relation ${table} does not exist` };
        const check = (col: string) => {
            if (problem) return;
            const dot = col.indexOf('.');
            const rel = dot === -1 ? undefined : EMBEDS[table]?.[col.slice(0, dot)];
            if (rel ? !known(rel.table, col.slice(dot + 1)) : !known(table, col)) problem = unknownCol(table, col);
        };

        /** A predicate on `alias.col` reads the embedded parent row (PostgREST's inner embed: no parent, no match). */
        const valueOf = (r: Row, col: string): unknown => {
            const dot = col.indexOf('.');
            if (dot === -1) return r[col];
            const rel = EMBEDS[table]?.[col.slice(0, dot)];
            const parent = rel ? (store.rows[rel.table] ?? []).find((x) => String(x.id) === String(r[rel.fk])) : undefined;
            return parent ? parent[col.slice(dot + 1)] : undefined;
        };
        const matches = (r: Row) => call.preds.every((p) => {
            const v = valueOf(r, p.col);
            const isNull = v === null || v === undefined;
            switch (p.op) {
                case 'eq': return !isNull && String(v) === String(p.val);
                case 'neq': return !isNull && String(v) !== String(p.val);
                case 'in': return (p.val as unknown[]).map(String).includes(String(v));
                case 'is': return p.val === null ? isNull : v === p.val;
                case 'gt': return !isNull && String(v) > String(p.val);
                case 'lt': return !isNull && String(v) < String(p.val);
                case 'gte': return !isNull && String(v) >= String(p.val);
                case 'lte': return !isNull && String(v) <= String(p.val);
                default: return false;
            }
        });

        /** Validate a select list up front (PostgREST refuses the request before it touches a row). */
        const checkColumns = (cols: string) => {
            for (const token of splitTop(cols)) {
                const embed = /^(\w+):(\w+)(?:!\w+)*\((.*)\)$/s.exec(token);
                if (embed) {
                    const rel = EMBEDS[table]?.[embed[1]];
                    if (!rel || rel.table !== embed[2]) problem = problem ?? { code: 'PGRST200', message: `no relationship ${table}.${embed[1]}` };
                    continue;
                }
                check(token);
            }
        };
        const project = (r: Row): Row => {
            if (!call.columns) return { ...r };
            const out: Row = {};
            for (const token of splitTop(call.columns)) {
                const embed = /^(\w+):(\w+)(?:!\w+)*\((.*)\)$/s.exec(token);
                if (embed) {
                    const rel = EMBEDS[table]?.[embed[1]];
                    const parent = rel ? (store.rows[rel.table] ?? []).find((p) => String(p.id) === String(r[rel.fk])) : undefined;
                    out[embed[1]] = parent ? { ...parent } : null;
                    continue;
                }
                out[token] = r[token] ?? null;
            }
            return out;
        };

        const settle = (): { data: unknown; error: DbError | null; count?: number | null } => {
            store.calls.push(call);
            const injected = store.failWith?.(call) ?? null;
            if (injected) return { data: null, error: injected, count: null };
            if (problem) return { data: null, error: problem, count: null };
            const tableRows = (store.rows[table] ??= []);

            if (call.verb === 'insert') {
                const incoming = call.rows ?? [];
                const prepared: Row[] = [];
                for (const r of incoming) {
                    for (const k of Object.keys(r)) if (!known(table, k)) return { data: null, error: unknownCol(table, k) };
                    const row: Row = { id: nextId(table), created_at: '2026-09-26T10:00:00.000Z', ...r };
                    if (table === 'user_commendations' && row.awarded_at === undefined) row.awarded_at = '2026-09-26T10:00:00.000Z';
                    for (const c of NOT_NULL[table] ?? []) {
                        if (row[c] === null || row[c] === undefined) return { data: null, error: { code: '23502', message: `null value in column ${c}` } };
                    }
                    for (const [c, parent] of Object.entries(FKS[table] ?? {})) {
                        const v = row[c];
                        if (v === null || v === undefined) continue;
                        if (!(store.rows[parent] ?? []).some((p) => String(p.id) === String(v))) return { data: null, error: { code: '23503', message: `fk ${table}.${c}` } };
                    }
                    if (table === 'member_absences') {
                        const bad = absenceCheck({ ended_at: null, notified_at: null, ended_by: null, updated_at: row.created_at, ...row }, [...tableRows, ...prepared], store.rows.users ?? []);
                        if (bad) return { data: null, error: bad };
                    }
                    if (table === 'member_record_events') {
                        const why = recordEventCheck(row);
                        if (why) return { data: null, error: { code: '23514', message: `member_record_events_shape (${why})` } };
                    }
                    prepared.push(row);
                }
                tableRows.push(...prepared);
                return { data: call.columns ? prepared.map(project) : null, error: problem };
            }

            let matched = tableRows.filter(matches);
            if (orderCol) {
                const col = orderCol;
                matched = [...matched].sort((a, b) => {
                    const x = a[col] as number | string;
                    const y = b[col] as number | string;
                    return (x < y ? -1 : x > y ? 1 : 0) * (orderAsc ? 1 : -1);
                });
            }

            if (call.verb === 'update') {
                const patch = call.patch ?? {};
                for (const k of Object.keys(patch)) if (!known(table, k)) return { data: null, error: unknownCol(table, k) };
                if (table === 'member_absences') {
                    for (const r of matched) {
                        const bad = absenceCheck({ ...r, ...patch }, tableRows.filter((o) => o !== r), store.rows.users ?? []);
                        if (bad) return { data: null, error: bad };
                    }
                }
                for (const r of matched) Object.assign(r, patch);
                return { data: call.columns ? matched.map(project) : null, error: problem };
            }
            if (call.verb === 'delete') {
                for (const [child, col] of RESTRICT[table] ?? []) {
                    if (matched.some((m) => (store.rows[child] ?? []).some((c) => String(c[col]) === String(m.id)))) {
                        return { data: null, error: { code: '23503', message: `${child}.${col} still references ${table}` } };
                    }
                }
                store.rows[table] = tableRows.filter((r) => !matched.includes(r));
                return { data: call.columns ? matched.map(project) : null, error: problem };
            }
            const total = matched.length;
            const cap = Math.min(call.limit ?? Infinity, MAX_ROWS);
            const page = matched.slice(offset, offset + cap);
            if (head) return { data: null, error: problem, count: countMode ? total : null };
            const data = page.map(project);
            return { data: problem ? null : data, error: problem, count: countMode ? total : null };
        };

        const b: Record<string, unknown> = {
            select: (cols?: string, opts?: { count?: 'exact'; head?: boolean }) => {
                if (call.verb === 'select') call.columns = cols ?? null;
                else call.columns = cols ?? '';
                if (!cols) problem = problem ?? { code: 'TEST', message: 'implicit select (Rule 1)' };
                if (cols && cols.includes('*')) problem = problem ?? { code: 'TEST', message: 'wildcard select (Rule 1)' };
                if (cols) checkColumns(cols);
                if (opts?.count) countMode = 'exact';
                if (opts?.head) head = true;
                return b;
            },
            insert: (rows: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(rows) ? rows : [rows]; return b; },
            upsert: (rows: Row | Row[]) => { call.verb = 'upsert'; call.rows = Array.isArray(rows) ? rows : [rows]; return b; },
            update: (patch: Row) => { call.verb = 'update'; call.patch = patch; return b; },
            delete: () => { call.verb = 'delete'; return b; },
            eq: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'neq', col, val }); return b; },
            in: (col: string, val: unknown[]) => { check(col); call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'is', col, val }); return b; },
            gt: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'gt', col, val }); return b; },
            lt: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'lt', col, val }); return b; },
            gte: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'gte', col, val }); return b; },
            lte: (col: string, val: unknown) => { check(col); call.preds.push({ op: 'lte', col, val }); return b; },
            order: (col: string, opts?: { ascending?: boolean }) => { check(col); orderCol = col; orderAsc = opts?.ascending !== false; return b; },
            limit: (n: number) => { call.limit = n; return b; },
            // PostgREST's range (exact reads page by it): the rows from.to, still under the cap.
            range: (from: number, to: number) => { offset = from; call.limit = to - from + 1; return b; },
            maybeSingle: async () => {
                const r = settle();
                if (r.error) return { data: null, error: r.error };
                const arr = (r.data as Row[] | null) ?? [];
                if (arr.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
                return { data: arr[0] ?? null, error: null };
            },
            single: async () => {
                const r = settle();
                if (r.error) return { data: null, error: r.error };
                const arr = (r.data as Row[] | null) ?? [];
                if (arr.length !== 1) return { data: null, error: { code: 'PGRST116', message: `${arr.length} rows` } };
                return { data: arr[0], error: null };
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b as unknown as Builder;
    }

    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { store.broadcasts.push(asSent(s)); });
    return {
        client: {
            from: (table: string) => builder(table),
            channel: (name: string) => ({
                httpSend: async (event: string, payload: Record<string, unknown>) => { store.broadcasts.push({ channel: name, event, payload }); },
            }),
            removeChannel: () => undefined,
        },
        get rows() { return store.rows; },
        get calls() { return store.calls; },
        get broadcasts() { return store.broadcasts; },
        fail: (fn) => { store.failWith = fn; },
        reset: (rows) => {
            store.rows = clone(rows);
            store.calls.length = 0;
            store.broadcasts.length = 0;
            store.failWith = null;
            store.seq = {};
        },
    };
}

/** The org's four system roles, in getSystemRoles' order: Client, Member, Dispatcher, Admin. */
export const systemRoles = (organizationId: string, firstId: number): Row[] =>
    ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: firstId + i, organization_id: organizationId, name, is_system: true }));

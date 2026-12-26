// It replaces `lib/supabaseServer.js`, so the REAL lib/db/comms.ts (and the real broadcastToOrg,
// whose channel routing lands in `emits`) runs against it.
//
// It models what the code under test relies on, and refuses what Postgres / PostgREST would:
//   - a column that is selected, filtered, ordered, inserted or updated but is not the table's → 42703;
//   - Every comms_nets / comms_net_access CHECK → 23514; the full UNIQUEs (comms_nets
//     (organization_id, channel_slug), (unit_id), (request_id); comms_net_access NULLS NOT DISTINCT
//     over the whole rule) → 23505; radio_channels' (organization_id, id) PK → 23505; the foreign
//     keys (comms_nets → radio_channels by (organization_id, channel_slug), → units, →
//     service_requests, → users; comms_net_access → comms_nets by (net_id, organization_id), →
//     units, → roles) → 23503, and their ON DELETE CASCADE / SET NULL.
//   - a statement is atomic: an insert of several rows writes all of them or none;
//   - upsert({ onConflict, ignoreDuplicates }): the target must name a FULL unique constraint (else
//     42P10, as PostgREST's ON CONFLICT would); a conflicting row is skipped (ignoreDuplicates) or
//     merged with the sent columns;
//   - max-rows: every row-returning read is cut at `maxRows` (1,000 by default) with no error;
//   - `value->>key` on settings.value (a jsonb path), returned under `key`;
//   - eq / neq / in / is / order (several, `ascending`) / limit / range / maybeSingle / single /
//     `{ count: 'exact', head: true }` (a head count is never cut by max-rows, as in PostgREST);
//   - an injected failure per (table, verb) via `failNext`, whose message must never reach a caller.

import { jsonPathOf, jsonPathValue, type JsonPath } from '../helpers/fakePostgrest';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert';

export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    filters: Array<[string, string, unknown]>;
    patch: Row | null;
    rows: Row[] | null;
    limit: number | null;
    /** `.range(from, to)` as sent, or null. */
    range: [number, number] | null;
    /** A `{ head: true }` count: no rows come back. */
    head: boolean;
}
export interface Emit { channel: string; event: string; payload: Record<string, unknown> }
export interface DbError { code: string; message: string }

export const DB_SECRET_TEXT = 'relation internal_comms_table violates <<DB-TEXT>>';

const COLUMNS: Record<string, ReadonlySet<string>> = {
    organizations: new Set(['id']),
    users: new Set(['id', 'organization_id']),
    roles: new Set(['id', 'organization_id', 'name', 'is_system']),
    permissions: new Set(['id', 'name']),
    settings: new Set(['organization_id', 'key', 'value']),
    service_requests: new Set(['id', 'organization_id', 'status', 'client_id']),
    request_responders: new Set(['request_id', 'user_id']),
    operations: new Set(['id', 'organization_id']),
    units: new Set(['id', 'organization_id', 'name', 'sort_order', 'has_radio_channel', 'linked_channel_id']),
    radio_channels: new Set(['id', 'organization_id', 'name', 'type', 'color', 'sort_order']),
    comms_nets: new Set([
        'id', 'organization_id', 'scope', 'carrier', 'channel_slug', 'unit_id', 'operation_id', 'request_id',
        'name', 'legacy_name', 'purpose', 'frequency', 'callsign', 'address', 'port', 'url', 'discord_channel_id',
        'sort_order', 'created_by', 'created_at', 'updated_at',
    ]),
    comms_net_access: new Set([
        'id', 'organization_id', 'net_id', 'mode', 'preset', 'unit_id', 'permission', 'role_id', 'created_by', 'created_at',
    ]),
};

/** Column defaults the fake fills on insert. */
const DEFAULTS: Record<string, () => Row> = {
    comms_nets: () => ({ sort_order: 0, created_at: '2026-09-25T00:00:00Z', updated_at: '2026-09-25T00:00:00Z' }),
    comms_net_access: () => ({ created_at: '2026-09-25T00:00:00Z' }),
    radio_channels: () => ({ type: 'public', color: 'text-slate-400', sort_order: 0 }),
    units: () => ({ has_radio_channel: true, sort_order: 0 }),
};

/** UNIQUE constraints (column lists) per table; `nullsDistinct: false` is NULLS NOT DISTINCT. */
const UNIQUES: Record<string, Array<{ cols: string[]; nullsDistinct: boolean }>> = {
    radio_channels: [{ cols: ['organization_id', 'id'], nullsDistinct: true }],
    comms_nets: [
        { cols: ['id'], nullsDistinct: true },
        { cols: ['id', 'organization_id'], nullsDistinct: true },
        { cols: ['organization_id', 'channel_slug'], nullsDistinct: true },
        { cols: ['unit_id'], nullsDistinct: true },
        { cols: ['request_id'], nullsDistinct: true },
    ],
    comms_net_access: [
        { cols: ['id'], nullsDistinct: true },
        { cols: ['net_id', 'mode', 'preset', 'unit_id', 'permission', 'role_id'], nullsDistinct: false },
    ],
    units: [{ cols: ['id'], nullsDistinct: true }],
    roles: [{ cols: ['id'], nullsDistinct: true }],
    service_requests: [{ cols: ['id'], nullsDistinct: true }],
};

interface ForeignKey { cols: string[]; ref: string; refCols: string[]; onDelete: 'cascade' | 'set null' }
const FKS: Record<string, ForeignKey[]> = {
    comms_nets: [
        { cols: ['organization_id', 'channel_slug'], ref: 'radio_channels', refCols: ['organization_id', 'id'], onDelete: 'cascade' },
        { cols: ['unit_id'], ref: 'units', refCols: ['id'], onDelete: 'cascade' },
        { cols: ['request_id'], ref: 'service_requests', refCols: ['id'], onDelete: 'cascade' },
        { cols: ['operation_id'], ref: 'operations', refCols: ['id'], onDelete: 'cascade' },
        { cols: ['created_by'], ref: 'users', refCols: ['id'], onDelete: 'set null' },
    ],
    comms_net_access: [
        { cols: ['net_id', 'organization_id'], ref: 'comms_nets', refCols: ['id', 'organization_id'], onDelete: 'cascade' },
        { cols: ['unit_id'], ref: 'units', refCols: ['id'], onDelete: 'cascade' },
        { cols: ['role_id'], ref: 'roles', refCols: ['id'], onDelete: 'cascade' },
        { cols: ['created_by'], ref: 'users', refCols: ['id'], onDelete: 'set null' },
    ],
};

const nil = (v: unknown): boolean => v === null || v === undefined;
const len = (v: unknown): number => Array.from(String(v)).length;
const inList = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);

// 011's CHECK lists, written out independently of lib/commsNets.ts.
const SCOPES = ['standing', 'unit', 'operation', 'request'];
const CARRIERS = ['livekit', 'starcomms', 'discord_voice', 'discord_text', 'teamspeak', 'mumble', 'simple_radio', 'dcs_srs', 'in_game', 'external', 'other'];
const MODES = ['hear', 'speak'];
const PRESETS = ['everyone', 'on_duty', 'unit', 'permission', 'role'];
// eslint-disable-next-line no-control-regex
const SLUG_SHAPE = /^[^"\\\u0001-\u001f\u007f]{1,200}$/;

/** The name of the first CHECK `row` fails, or null. */
function failedCheck(table: string, r: Row): string | null {
    if (table === 'comms_nets') {
        if (!inList(r.scope, SCOPES)) return 'comms_nets_scope_check';
        if (!inList(r.carrier, CARRIERS)) return 'comms_nets_carrier_check';
        const lk = r.carrier === 'livekit';
        const binding =
            (r.scope !== 'standing' || (nil(r.unit_id) && nil(r.operation_id) && nil(r.request_id) && lk === !nil(r.channel_slug)))
            && (r.scope !== 'unit' || (lk && !nil(r.unit_id) && nil(r.channel_slug) && nil(r.operation_id) && nil(r.request_id)))
            && (r.scope !== 'operation' || (!nil(r.operation_id) && nil(r.channel_slug) && nil(r.unit_id) && nil(r.request_id)))
            && (r.scope !== 'request' || (lk && !nil(r.request_id) && nil(r.channel_slug) && nil(r.unit_id) && nil(r.operation_id)));
        if (!binding) return 'comms_nets_binding';
        if (nil(r.name) && !(lk && (r.scope === 'standing' || r.scope === 'unit'))) return 'comms_nets_named';
        if (!nil(r.channel_slug) && (/^(unit|req)-/.test(String(r.channel_slug)) || !SLUG_SHAPE.test(String(r.channel_slug)))) return 'comms_nets_channel_slug_shape';
        if (!nil(r.name)) { const n = len(String(r.name).trim()); if (n < 1 || n > 60) return 'comms_nets_name_length'; }
        if (!nil(r.purpose) && len(r.purpose) > 140) return 'comms_nets_purpose_length';
        if (!nil(r.frequency) && len(r.frequency) > 32) return 'comms_nets_frequency_length';
        if (!nil(r.callsign) && len(r.callsign) > 32) return 'comms_nets_callsign_length';
        if (!nil(r.address) && len(r.address) > 253) return 'comms_nets_address_length';
        if (!nil(r.url) && len(r.url) > 500) return 'comms_nets_url_length';
        if (!nil(r.legacy_name) && len(r.legacy_name) > 60) return 'comms_nets_legacy_name_length';
        if (!nil(r.legacy_name) && r.scope !== 'unit' && r.scope !== 'request') return 'comms_nets_legacy_name_scope';
        if (!nil(r.port) && (typeof r.port !== 'number' || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535)) return 'comms_nets_port_range';
        if (!nil(r.discord_channel_id) && !/^[0-9]{17,20}$/.test(String(r.discord_channel_id))) return 'comms_nets_discord_channel_id_shape';
        if (nil(r.organization_id) || nil(r.scope) || nil(r.carrier) || nil(r.sort_order)) return 'comms_nets_not_null';
    }
    if (table === 'comms_net_access') {
        if (!inList(r.mode, MODES)) return 'comms_net_access_mode_check';
        if (!inList(r.preset, PRESETS)) return 'comms_net_access_preset_check';
        const shape = ((r.preset === 'unit') === !nil(r.unit_id))
            && ((r.preset === 'permission') === !nil(r.permission))
            && ((r.preset === 'role') === !nil(r.role_id));
        if (!shape) return 'comms_net_access_shape';
        if (!nil(r.permission) && (len(r.permission) > 64 || !/^[a-z_]+(:[a-z_]+)+$/.test(String(r.permission)))) return 'comms_net_access_permission_shape';
        if (nil(r.organization_id) || nil(r.net_id)) return 'comms_net_access_not_null';
    }
    if (table === 'radio_channels' && (nil(r.id) || nil(r.organization_id) || nil(r.name))) return 'radio_channels_not_null';
    return null;
}

/** uuid columns compare without case, as Postgres compares uuids; every text column is exact. */
const UUID_COLS = new Set(['organization_id', 'comms_nets.id', 'comms_nets.operation_id', 'comms_net_access.net_id', 'operations.id']);
const isUuidCol = (table: string, col: string) => UUID_COLS.has(col) || UUID_COLS.has(`${table}.${col}`);
const norm = (table: string, col: string, v: unknown): string => (isUuidCol(table, col) ? String(v).toLowerCase() : String(v));
const keyOf = (table: string, r: Row, cols: string[]) => cols.map(c => (nil(r[c]) ? '<null>' : norm(table, c, r[c]))).join('|');

export interface FakeCommsDb {
    tables: Record<string, Row[]>;
    calls: Call[];
    emits: Emit[];
    /** The most rows any read returns (PostgREST max-rows). */
    maxRows: number;
    failNext: Array<{ table: string; verb: Verb; error?: DbError }>;
    client: unknown;
    writes(table?: string): Call[];
    reset(): void;
}

let uuidCounter = 0;
function fakeUuid(): string {
    uuidCounter += 1;
    const hex = uuidCounter.toString(16).padStart(12, '0');
    return `c0ffee00-0000-4000-8000-${hex}`;
}

export function makeCommsDb(): FakeCommsDb {
    const db: FakeCommsDb = {
        tables: {},
        calls: [],
        emits: [],
        maxRows: 1000,
        failNext: [],
        client: null,
        writes(table?: string) {
            return this.calls.filter(c => c.verb !== 'select' && (!table || c.table === table));
        },
        reset() {
            this.tables = {};
            this.calls = [];
            this.emits = [];
            this.maxRows = 1000;
            this.failNext = [];
        },
    };
    let serial = 5000;

    const store = (t: string): Row[] => (db.tables[t] ||= []);
    const err = (code: string, message: string): DbError => ({ code, message });

    function checkColumns(table: string, cols: Iterable<string>): DbError | null {
        const known = COLUMNS[table];
        if (!known) return err('42P01', `relation "${table}" does not exist`);
        for (const c of cols) if (!known.has(c)) return err('42703', `column ${table}.${c} does not exist`);
        return null;
    }

    /** Every constraint the row must meet, against the table without `self` (an update's old row). */
    function violation(table: string, row: Row, others: Row[]): DbError | null {
        const check = failedCheck(table, row);
        if (check) return err('23514', `new row violates check constraint "${check}"`);
        for (const u of UNIQUES[table] ?? []) {
            if (u.nullsDistinct && u.cols.some(c => nil(row[c]))) continue;
            const k = keyOf(table, row, u.cols);
            if (others.some(o => keyOf(table, o, u.cols) === k)) return err('23505', `duplicate key value violates unique constraint (${u.cols.join(', ')})`);
        }
        for (const fk of FKS[table] ?? []) {
            if (fk.cols.some(c => nil(row[c]))) continue;   // MATCH SIMPLE
            const target = store(fk.ref).find(t => fk.refCols.every((rc, i) => norm(fk.ref, rc, t[rc]) === norm(fk.ref, rc, row[fk.cols[i]])));
            if (!target) return err('23503', `insert or update violates foreign key (${fk.cols.join(', ')}) → ${fk.ref}`);
        }
        return null;
    }

    /** ON DELETE: cascade to (or null out) every row that referenced a deleted one. */
    function cascadeDelete(table: string, deleted: Row[]): void {
        for (const [child, fks] of Object.entries(FKS)) {
            for (const fk of fks) {
                if (fk.ref !== table) continue;
                const hit = (r: Row) => deleted.some(d => fk.refCols.every((rc, i) => !nil(r[fk.cols[i]]) && norm(table, rc, d[rc]) === norm(table, rc, r[fk.cols[i]])));
                const rows = store(child);
                if (fk.onDelete === 'set null') {
                    for (const r of rows) if (hit(r)) for (const c of fk.cols) r[c] = null;
                } else {
                    const gone = rows.filter(hit);
                    if (gone.length === 0) continue;
                    db.tables[child] = rows.filter(r => !gone.includes(r));
                    cascadeDelete(child, gone);
                }
            }
        }
    }

    interface Sel { col: string; out: string; json?: string; path?: JsonPath }
    function parseSelect(table: string, columns: string | null): { sels: Sel[]; error: DbError | null } {
        const sels: Sel[] = [];
        if (!columns) return { sels, error: null };
        for (const raw of columns.split(',').map(s => s.trim()).filter(Boolean)) {
            const json = /^([a-z_]+)->>([A-Za-z_]+)$/.exec(raw);
            if (json) sels.push({ col: json[1], out: json[2], json: json[2] });
            else if (raw.includes('->')) { const path = jsonPathOf(raw); sels.push({ col: path.column, out: path.name, path }); }
            else if (/^[a-z_]+$/.test(raw)) sels.push({ col: raw, out: raw });
            else return { sels, error: err('PGRST100', `unmodelled select "${raw}"`) };
        }
        const bad = checkColumns(table, sels.map(s => s.col));
        return { sels, error: bad };
    }
    function project(row: Row, sels: Sel[]): Row {
        const out: Row = {};
        for (const s of sels) {
            if (s.path) {
                out[s.out] = jsonPathValue(row[s.col], s.path);
            } else if (s.json) {
                const v = row[s.col];
                const inner = v && typeof v === 'object' ? (v as Row)[s.json] : undefined;
                out[s.out] = nil(inner) ? null : String(inner);
            } else {
                out[s.out] = row[s.col] ?? null;
            }
        }
        return out;
    }

    function builder(table: string) {
        let verb: Verb = 'select';
        let columns: string | null = null;
        let head = false;
        let wantCount = false;
        let returning = false;
        const filters: Array<[string, string, unknown]> = [];
        const orders: Array<{ col: string; asc: boolean }> = [];
        let limit: number | null = null;
        let range: [number, number] | null = null;
        let patch: Row | null = null;
        let rows: Row[] = [];
        let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};

        const matches = (r: Row) => filters.every(([op, col, v]) => {
            const x = r[col];
            switch (op) {
                case 'eq': return !nil(x) && norm(table, col, x) === norm(table, col, v);
                case 'neq': return !nil(x) && norm(table, col, x) !== norm(table, col, v);
                case 'in': return (v as unknown[]).some(e => !nil(x) && norm(table, col, e) === norm(table, col, x));
                case 'is': return v === null ? nil(x) : x === v;
                default: return false;
            }
        });

        const run = (): { data: unknown; count?: number | null; error: DbError | null } => {
            db.calls.push({ table, verb, columns, filters: [...filters], patch, rows: verb === 'insert' || verb === 'upsert' ? rows : null, limit, range, head });
            const fi = db.failNext.findIndex(f => f.table === table && f.verb === verb);
            if (fi >= 0) {
                const [f] = db.failNext.splice(fi, 1);
                return { data: null, count: null, error: f.error ?? err('XX000', DB_SECRET_TEXT) };
            }
            const colErr = checkColumns(table, [...filters.map(f => f[1]), ...orders.map(o => o.col)]);
            if (colErr) return { data: null, error: colErr };
            const { sels, error: selErr } = parseSelect(table, columns);
            if (selErr) return { data: null, error: selErr };
            const all = store(table);

            if (verb === 'insert' || verb === 'upsert') {
                for (const r of rows) {
                    const e = checkColumns(table, Object.keys(r));
                    if (e) return { data: null, error: e };
                }
                let target: string[] | null = null;
                if (verb === 'upsert') {
                    target = (upsertOpts.onConflict ?? '').split(',').map(s => s.trim()).filter(Boolean);
                    const full = (UNIQUES[table] ?? []).some(u => u.cols.length === target!.length && u.cols.every(c => target!.includes(c)));
                    if (!full) return { data: null, error: err('42P10', 'there is no unique or exclusion constraint matching the ON CONFLICT specification') };
                }
                const staged = [...all];
                const written: Row[] = [];
                const merged: Array<{ row: Row; next: Row }> = [];
                for (const r of rows) {
                    // Every column the row does not name is NULL or its default, as in Postgres.
                    const next: Row = {};
                    for (const c of COLUMNS[table] ?? []) next[c] = null;
                    Object.assign(next, DEFAULTS[table]?.() ?? {}, r);
                    if (nil(next.id) && (table === 'comms_nets')) next.id = fakeUuid();
                    if (nil(next.id) && table === 'comms_net_access') next.id = ++serial;
                    if (target) {
                        const existing = staged.find(o => !target!.some(c => nil(next[c])) && keyOf(table, o, target!) === keyOf(table, next, target!));
                        if (existing) {
                            if (upsertOpts.ignoreDuplicates) continue;
                            const updated = { ...existing, ...r };
                            const v = violation(table, updated, staged.filter(o => o !== existing));
                            if (v) return { data: null, error: v };
                            merged.push({ row: existing, next: updated });
                            written.push(updated);
                            continue;
                        }
                    }
                    const v = violation(table, next, staged);
                    if (v) return { data: null, error: v };
                    staged.push(next);
                    written.push(next);
                }
                // Atomic: only now does anything land.
                for (const m of merged) Object.assign(m.row, m.next);
                for (const w of written) if (!merged.some(m => m.next === w)) all.push(w);
                return { data: returning ? written.map(w => project(w, sels)) : null, error: null };
            }

            const hit = all.filter(matches);
            if (verb === 'update') {
                const e = checkColumns(table, Object.keys(patch ?? {}));
                if (e) return { data: null, error: e };
                const nexts = hit.map(r => ({ r, next: { ...r, ...(patch ?? {}) } }));
                for (const { r, next } of nexts) {
                    const v = violation(table, next, all.filter(o => o !== r && !hit.includes(o)).concat(nexts.filter(n => n.r !== r).map(n => n.next)));
                    if (v) return { data: null, error: v };
                }
                for (const { r, next } of nexts) Object.assign(r, next);
                return { data: returning ? hit.map(r => project(r, sels)) : null, error: null };
            }
            if (verb === 'delete') {
                db.tables[table] = all.filter(r => !hit.includes(r));
                cascadeDelete(table, hit);
                return { data: returning ? hit.map(r => project(r, sels)) : null, count: hit.length, error: null };
            }

            let out = [...hit];
            for (const o of [...orders].reverse()) {
                out = out.sort((a, b) => {
                    const x = a[o.col]; const y = b[o.col];
                    if (nil(x) && nil(y)) return 0;
                    if (nil(x)) return 1;
                    if (nil(y)) return -1;
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
                    return o.asc ? c : -c;
                });
            }
            const total = out.length;
            if (head) return { data: null, count: total, error: null };
            if (range !== null) out = out.slice(range[0], range[1] + 1);
            if (limit !== null) out = out.slice(0, limit);
            out = out.slice(0, db.maxRows);
            return { data: out.map(r => project(r, sels)), count: wantCount ? total : null, error: null };
        };

        const b = {
            select(cols?: string, opts?: { count?: string; head?: boolean }) {
                if (verb === 'select') {
                    columns = cols ?? null;
                    head = !!opts?.head;
                    wantCount = !!opts?.count;
                } else {
                    returning = true;
                    columns = cols ?? null;
                }
                return b;
            },
            insert(r: Row | Row[]) { verb = 'insert'; rows = (Array.isArray(r) ? r : [r]).map(x => ({ ...x })); return b; },
            upsert(r: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
                verb = 'upsert'; rows = (Array.isArray(r) ? r : [r]).map(x => ({ ...x })); upsertOpts = opts ?? {}; return b;
            },
            update(p: Row) { verb = 'update'; patch = { ...p }; return b; },
            delete() { verb = 'delete'; return b; },
            eq(col: string, v: unknown) { filters.push(['eq', col, v]); return b; },
            neq(col: string, v: unknown) { filters.push(['neq', col, v]); return b; },
            in(col: string, v: unknown[]) { filters.push(['in', col, v]); return b; },
            is(col: string, v: unknown) { filters.push(['is', col, v]); return b; },
            order(col: string, opts?: { ascending?: boolean }) { orders.push({ col, asc: opts?.ascending !== false }); return b; },
            limit(n: number) { limit = n; return b; },
            range(from: number, to: number) { range = [from, to]; return b; },
            async single() {
                const r = run();
                if (r.error) return { data: null, error: r.error };
                const list = Array.isArray(r.data) ? r.data : [];
                if (list.length !== 1) return { data: null, error: err('PGRST116', 'not exactly one row') };
                return { data: list[0], error: null };
            },
            async maybeSingle() {
                const r = run();
                if (r.error) return { data: null, error: r.error };
                const list = Array.isArray(r.data) ? r.data : [];
                if (list.length > 1) return { data: null, error: err('PGRST116', 'more than one row') };
                return { data: list[0] ?? null, error: null };
            },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: DbError | null }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(run())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
            },
        };
        return b;
    }

    db.client = {
        from: (table: string) => builder(table),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => {
                db.emits.push({ channel: name, event, payload });
                return { success: true };
            },
        }),
        removeChannel: () => undefined,
    };
    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { db.emits.push(asSent(s)); });
    return db;
}

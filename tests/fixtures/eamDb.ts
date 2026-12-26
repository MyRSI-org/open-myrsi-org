// It replaces `lib/supabaseServer.js`, so the REAL lib/db/eam.ts, the REAL role walk
// (lib/db/permissionHolders.ts) and the REAL broadcastToOrg run against it.
//
// It models what the code under test relies on, and refuses what Postgres / PostgREST would:
//   - a column that is selected, filtered, ordered, inserted or updated but is not the table's → 42703;
//     a write to the GENERATED `eam_recipients.state_rank` → 428C9 (it is computed here on every write);
//   - The request key UNIQUE (organization_id, request_id) and the recipients' primary key →
//     23505; the composite keys (a line's head, a recipient's head, each by (id,
//     organization_id)) → 23503; ON DELETE CASCADE from a head to its lines and recipients.
//   - max-rows: every row-returning read is cut at `maxRows` (1,000 by default) with no error; a head
//     count is never cut;
//   - eq / neq / gt / gte / lt / lte / in / is / not(col, 'is', null) / or() with nested and();
//     order (several), limit, range, maybeSingle / single, `{ count: 'exact', head: true }`,
//     returning writes; one embed, `alias:operation_limiting_markers(marker_id)`;
//   - rpc('eam_send' | 'eam_stand_down' | 'eam_reach_counts'): 013's three functions as a JS model, the per-org
//     advisory lock included (`lock: false` is the mutation that removes it), EA001 / EA002 / EA003 and the
//     CHECKs' 23514 with nothing kept; 045's wing: `p_wing` on eam_send and eam_reach_counts,
//     private.eam_eligible's rule once (the sender's own `users.unit_id` and every unit under it, a loop walked
//     once, the system Client role dropped whatever was handed in), EA004, the reach CHECK, and a merge never
//     crossing a reach; 059's `p_operation` (this org's operation or EA001, never with a wing, written on a new
//     head, and a merge never crossing an operation).
//   - `fail(call)` / `failRpc(fn)` inject a Postgrest-shaped error (whose text must never reach a caller).

import { jsonPathOf, jsonPathValue, type JsonPath } from '../helpers/fakePostgrest';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert';
export interface DbError { code: string; message: string }
interface Pred { op: string; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    preds: Pred[];
    orders: Array<{ col: string; ascending: boolean }>;
    limit: number | null;
    range: [number, number] | null;
    rows: Row[] | null;
    patch: Row | null;
}
export interface RpcCall { fn: string; args: Record<string, unknown> }

export const DB_SECRET_TEXT = 'relation eam_internal violates <<DB-TEXT>>';

const COLUMNS: Record<string, ReadonlySet<string>> = {
    organizations: new Set(['id', 'name', 'features']),
    users: new Set(['id', 'organization_id', 'role_id', 'name', 'display_name', 'deleted_at', 'timezone', 'date_format', 'unit_id']),
    roles: new Set(['id', 'organization_id', 'name', 'is_system']),
    permissions: new Set(['id', 'name']),
    role_permissions: new Set(['role_id', 'permission_id']),
    organization_bans: new Set(['id', 'organization_id', 'user_id', 'lifted_at', 'expires_at']),
    // `subscription` (the stored blob) and `notifications` are read and written only by the REAL spine
    // and transport, which tests/eamSendEndToEnd.test.ts runs over this fake.
    push_subscriptions: new Set(['id', 'user_id', 'subscription']),
    notifications: new Set([
        'id', 'organization_id', 'user_id', 'type', 'title', 'body', 'link', 'metadata', 'kind', 'category', 'source',
        'source_id', 'voice', 'read_at', 'created_at', 'resolved_at', 'resolved_by',
    ]),
    settings: new Set(['organization_id', 'key', 'value']),
    synced_discord_roles: new Set(['id', 'organization_id', 'name']),
    radio_channels: new Set(['id', 'organization_id', 'name']),
    units: new Set(['id', 'organization_id', 'name', 'parent_unit_id']),
    operations: new Set(['id', 'organization_id', 'name', 'owner_id', 'clearance_level', 'is_special', 'status']),
    operation_participants: new Set(['operation_id', 'user_id']),
    // A joint operation's allied guests (lib/db/eam.ts eamGuestsOf, guestThreadsOf).
    operation_allied_orgs: new Set(['id', 'operation_id', 'organization_id', 'accepted']),
    operation_slot_assignments: new Set(['id', 'operation_id', 'slot_id', 'user_id', 'status']),
    operation_grants: new Set(['operation_id', 'organization_id', 'user_id', 'scope']),
    operation_limiting_markers: new Set(['operation_id', 'marker_id']),
    sweep_actions: new Set(['id', 'organization_id', 'job', 'subject', 'record_id', 'outcome', 'count', 'created_at']),
    release_notices: new Set(['organization_id', 'version', 'module', 'key', 'created_at']),
    eam_messages: new Set([
        'id', 'organization_id', 'head_id', 'kind', 'rev', 'sender_id', 'body', 'template_key', 'request_id', 'created_at',
        'current_rev', 'last_line_at', 'recipients', 'over_cap', 'fanned_out_at', 'stood_down_at', 'stood_down_by',
        'operation_id', 'discord_channel_id', 'discord_message_id', 'discord_ping', 'discord_outcome', 'reach', 'reach_unit_id',
        // 054: the fan-out claimed before it runs.
        'fan_out_claimed_at',
    ]),
    eam_recipients: new Set(['eam_id', 'organization_id', 'user_id', 'push', 'app', 'acked_rev', 'state_rank']),
    // Whether the org's bot is on decides the head post's buttons and its seeded ✅ (lib/db/commsDiscord.ts isDiscordBotOn).
    comms_discord_links: new Set(['organization_id', 'enabled']),
};

const nil = (v: unknown): boolean => v === null || v === undefined;
const SNOWFLAKE = /^[0-9]{17,20}$/;
// eslint-disable-next-line no-control-regex -- 013's body CHECK, spelled as ranges
const CONTROL = /[\u0001-\u001f\u007f-\u009f]/u;
const KINDS = ['send', 'update', 'stand_down'];
const TEMPLATES = ['rtb', 'abort', 'regroup', 'medical', 'hostile', 'stand_down'];
const PUSH = ['pending', 'accepted', 'no_device', 'gone', 'failed', 'unknown'];
const APP = ['none', 'delivered', 'seen'];
const OUTCOMES = ['posted', 'failed', 'not_set', 'no_bot'];
const PINGS = ['none', 'here', 'everyone'];
const ISO = /^\d{4}-\d{2}-\d{2}T/;

/** 013's generated column, from the row as stored. */
export const stateRankOf = (r: Row): number =>
    !nil(r.acked_rev) ? 3 : r.app === 'seen' ? 2 : (r.app === 'delivered' || r.push === 'accepted') ? 1 : 0;

/** The name of the first 013 CHECK `row` fails, or null. */
function failedCheck(table: string, r: Row): string | null {
    if (table === 'eam_messages') {
        if (!KINDS.includes(String(r.kind))) return 'eam_messages_kind_check';
        if ((r.kind === 'send') !== nil(r.head_id)) return 'eam_messages_head_shape';
        if (typeof r.rev !== 'number' || r.rev < 1 || ((r.kind === 'send') !== (r.rev === 1))) return 'eam_messages_rev_check';
        const body = String(r.body ?? '');
        const n = [...body].length;
        if (nil(r.body) || n < 1 || n > 140 || body !== body.trim() || CONTROL.test(body)) return 'eam_messages_body_shape';
        if (!nil(r.template_key) && !TEMPLATES.includes(String(r.template_key))) return 'eam_messages_template_check';
        const headOnly = ['current_rev', 'last_line_at', 'recipients', 'over_cap', 'fanned_out_at', 'stood_down_at', 'stood_down_by',
            'operation_id', 'discord_channel_id', 'discord_message_id', 'discord_ping', 'discord_outcome'];
        if (!nil(r.head_id) && headOnly.some((c) => !nil(r[c]))) return 'eam_messages_head_only';
        if (nil(r.head_id) && (nil(r.current_rev) || Number(r.current_rev) < 1 || nil(r.last_line_at)
            || nil(r.recipients) || Number(r.recipients) < 0 || nil(r.over_cap) || Number(r.over_cap) < 0)) return 'eam_messages_head_state';
        if (!nil(r.stood_down_by) && nil(r.stood_down_at)) return 'eam_messages_stood_down_pair';
        if ((!nil(r.discord_channel_id) && !SNOWFLAKE.test(String(r.discord_channel_id)))
            || (!nil(r.discord_message_id) && !SNOWFLAKE.test(String(r.discord_message_id)))) return 'eam_messages_discord_ids';
        if (!nil(r.discord_ping) && !PINGS.includes(String(r.discord_ping)) && !SNOWFLAKE.test(String(r.discord_ping))) return 'eam_messages_discord_ping';
        if (!nil(r.discord_outcome) && !OUTCOMES.includes(String(r.discord_outcome))) return 'eam_messages_discord_outcome';
        // 045: reach IN ('org', 'wing') AND (reach = 'wing' OR reach_unit_id IS NULL) AND (head_id IS NULL OR reach = 'org').
        // 054: eam_messages_fan_out_claim_head_only, CHECK (head_id IS NULL OR fan_out_claimed_at IS NULL).
        if (!nil(r.head_id) && !nil(r.fan_out_claimed_at)) return 'eam_messages_fan_out_claim_head_only';
        if (!['org', 'wing'].includes(String(r.reach)) || (r.reach !== 'wing' && !nil(r.reach_unit_id)) || (!nil(r.head_id) && r.reach !== 'org')) return 'eam_messages_reach_check';
    }
    if (table === 'eam_recipients') {
        if (!PUSH.includes(String(r.push))) return 'eam_recipients_push_check';
        if (!APP.includes(String(r.app))) return 'eam_recipients_app_check';
        if (!nil(r.acked_rev) && Number(r.acked_rev) < 1) return 'eam_recipients_acked_rev_check';
    }
    return null;
}

/** Numbers by value; ISO instants by instant; everything else by code point. */
function cmp(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a);
    const y = String(b);
    if (ISO.test(x) && ISO.test(y)) {
        const d = Date.parse(x) - Date.parse(y);
        if (Number.isFinite(d) && d !== 0) return d;
        if (Number.isFinite(d)) return 0;
    }
    if (typeof a === 'number' || typeof b === 'number') {
        const nx = Number(a);
        const ny = Number(b);
        if (Number.isFinite(nx) && Number.isFinite(ny)) return nx - ny;
    }
    return x < y ? -1 : x > y ? 1 : 0;
}

function test(row: Row, p: Pred): boolean {
    const v = row[p.col];
    switch (p.op) {
        case 'eq': return !nil(v) && cmp(v, p.val) === 0;
        case 'neq': return !nil(v) && cmp(v, p.val) !== 0;
        case 'gt': return !nil(v) && cmp(v, p.val) > 0;
        case 'gte': return !nil(v) && cmp(v, p.val) >= 0;
        case 'lt': return !nil(v) && cmp(v, p.val) < 0;
        case 'lte': return !nil(v) && cmp(v, p.val) <= 0;
        case 'in': return !nil(v) && (p.val as unknown[]).some((x) => cmp(v, x) === 0);
        case 'is': return p.val === null ? nil(v) : v === p.val;
        case 'notnull': return !nil(v);
        case 'or': return orTree(row, String(p.val));
        default: throw new Error(`eam fake: unmodelled predicate ${p.op}`);
    }
}

/** Split a PostgREST logic list at its top-level commas. */
function splitTop(expr: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of expr) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur) out.push(cur);
    return out;
}

/** One term of an or()/and() list: a nested and()/or(), or `col.op.value`. */
function termMatches(row: Row, term: string): boolean {
    const t = term.trim();
    if (t.startsWith('and(') && t.endsWith(')')) return splitTop(t.slice(4, -1)).every((x) => termMatches(row, x));
    if (t.startsWith('or(') && t.endsWith(')')) return splitTop(t.slice(3, -1)).some((x) => termMatches(row, x));
    const dot = t.indexOf('.');
    const col = t.slice(0, dot);
    const rest = t.slice(dot + 1);
    if (!COLUMNS_ANY.has(col)) throw Object.assign(new Error(`eam fake: unknown column ${col} in or()`), { code: '42703' });
    if (rest === 'is.null') return nil(row[col]);
    if (rest === 'not.is.null') return !nil(row[col]);
    const op = rest.slice(0, rest.indexOf('.'));
    const value = rest.slice(rest.indexOf('.') + 1);
    if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(op)) throw new Error(`eam fake: unmodelled or() term ${t}`);
    return test(row, { op, col, val: /^-?\d+$/.test(value) ? Number(value) : value });
}
const COLUMNS_ANY = new Set([...Object.values(COLUMNS)].flatMap((s) => [...s]));
const orTree = (row: Row, expr: string) => splitTop(expr).some((t) => termMatches(row, t));

export interface EamFakeDb {
    client: {
        from: (table: string) => unknown;
        rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: DbError | null }>;
        channel: (name: string) => unknown;
        removeChannel: (c: unknown) => void;
    };
    tables: Record<string, Row[]>;
    calls: Call[];
    rpcCalls: RpcCall[];
    broadcasts: Array<{ channel: string; event: string; payload: Record<string, unknown> }>;
    maxRows: number;
    /** The per-org advisory lock eam_send / eam_stand_down take. `false` = the mutation without it. */
    lock: boolean;
    fail: (call: Call) => DbError | null;
    failRpc: (fn: string) => DbError | null;
    reset(): void;
    writes(table?: string): Call[];
    reads(table?: string): Call[];
    nextUuid(): string;
}

export function makeEamDb(): EamFakeDb {
    let uuidSeq = 1;
    const db: EamFakeDb = {
        client: undefined as unknown as EamFakeDb['client'],
        tables: {},
        calls: [],
        rpcCalls: [],
        broadcasts: [],
        maxRows: 1000,
        lock: true,
        fail: () => null,
        failRpc: () => null,
        reset() {
            this.tables = {};
            this.calls.length = 0;
            this.rpcCalls.length = 0;
            this.broadcasts.length = 0;
            this.maxRows = 1000;
            this.lock = true;
            this.fail = () => null;
            this.failRpc = () => null;
        },
        writes(table) { return this.calls.filter((c) => c.verb !== 'select' && (table === undefined || c.table === table)); },
        reads(table) { return this.calls.filter((c) => c.verb === 'select' && (table === undefined || c.table === table)); },
        nextUuid() { return `e0000000-0000-4000-8000-${String(uuidSeq++).padStart(12, '0')}`; },
    };
    const rows = (t: string): Row[] => (db.tables[t] ||= []);
    const now = () => new Date().toISOString();
    const err = (code: string, message = DB_SECRET_TEXT): { data: null; error: DbError } => ({ data: null, error: { code, message } });

    function checkColumns(table: string, cols: Iterable<string>): DbError | null {
        const known = COLUMNS[table];
        if (!known) return { code: '42P01', message: DB_SECRET_TEXT };
        for (const c of cols) if (!known.has(c)) return { code: '42703', message: DB_SECRET_TEXT };
        return null;
    }

    /** Parse a select list: plain columns, `alias:col`, and `alias:table(cols)` embeds. */
    function parseSelect(table: string, list: string | null): { cols: Array<{ alias: string; col: string; path?: JsonPath }>; embeds: Array<{ alias: string; table: string; cols: string[] }> } | DbError {
        const cols: Array<{ alias: string; col: string; path?: JsonPath }> = [];
        const embeds: Array<{ alias: string; table: string; cols: string[] }> = [];
        if (list === null) return { code: 'FAKE', message: 'argument-less select is refused by this fake (Rule 1)' };
        for (const part of splitTop(list)) {
            const p = part.trim();
            if (!p) continue;
            if (p === '*' || p.includes('(*)')) return { code: 'FAKE', message: 'wildcard select (Rule 1)' };
            const embed = /^(\w+):(\w+)\(([^)]*)\)$/.exec(p);
            if (embed) {
                const inner = embed[3].split(',').map((s) => s.trim()).filter(Boolean);
                const bad = checkColumns(embed[2], inner);
                if (bad) return bad;
                embeds.push({ alias: embed[1], table: embed[2], cols: inner });
                continue;
            }
            if (p.includes('->')) { const path = jsonPathOf(p); cols.push({ alias: path.name, col: path.column, path }); continue; }
            const [alias, col] = p.includes(':') ? p.split(':').map((s) => s.trim()) : [p, p];
            cols.push({ alias, col });
        }
        const bad = checkColumns(table, cols.map((c) => c.col));
        if (bad) return bad;
        return { cols, embeds };
    }

    function project(table: string, row: Row, sel: Exclude<ReturnType<typeof parseSelect>, DbError>): Row {
        const out: Row = {};
        for (const { alias, col, path } of sel.cols) out[alias] = path ? jsonPathValue(row[col], path) : row[col] ?? null;
        for (const e of sel.embeds) {
            if (table === 'operations' && e.table === 'operation_limiting_markers') {
                out[e.alias] = rows(e.table).filter((m) => m.operation_id === row.id).map((m) => Object.fromEntries(e.cols.map((c) => [c, m[c] ?? null])));
            } else {
                throw new Error(`eam fake: unmodelled embed ${e.table} on ${table}`);
            }
        }
        return out;
    }

    /** Rows a delete of `table` takes with it (013's cascades), then the rows themselves. */
    function cascadeDelete(table: string, gone: Row[]): void {
        if (table !== 'eam_messages' || gone.length === 0) return;
        const heads = new Set(gone.filter((r) => nil(r.head_id)).map((r) => String(r.id)));
        if (heads.size === 0) return;
        db.tables.eam_messages = rows('eam_messages').filter((r) => !(heads.has(String(r.head_id))));
        db.tables.eam_recipients = rows('eam_recipients').filter((r) => !heads.has(String(r.eam_id)));
    }

    /** 013's keys on a row about to be written (one at a time; a statement is atomic — see insertAll). */
    function keyProblem(table: string, r: Row, list: Row[], self?: Row): DbError | null {
        if (table === 'eam_messages') {
            if (!nil(r.request_id) && list.some((x) => x !== self && x.organization_id === r.organization_id && x.request_id === r.request_id)) return { code: '23505', message: DB_SECRET_TEXT };
            if (!nil(r.head_id) && !rows('eam_messages').some((h) => h.id === r.head_id && h.organization_id === r.organization_id)) return { code: '23503', message: DB_SECRET_TEXT };
        }
        if (table === 'eam_recipients') {
            if (list.some((x) => x !== self && x.eam_id === r.eam_id && x.user_id === r.user_id)) return { code: '23505', message: DB_SECRET_TEXT };
            if (!rows('eam_messages').some((h) => h.id === r.eam_id && h.organization_id === r.organization_id)) return { code: '23503', message: DB_SECRET_TEXT };
        }
        return null;
    }

    const DEFAULTS: Record<string, () => Row> = {
        eam_messages: () => ({ id: db.nextUuid(), created_at: now(), head_id: null, template_key: null, request_id: null, current_rev: null,
            last_line_at: null, recipients: null, over_cap: null, fanned_out_at: null, stood_down_at: null, stood_down_by: null,
            operation_id: null, discord_channel_id: null, discord_message_id: null, discord_ping: null, discord_outcome: null, sender_id: null,
            reach: 'org', reach_unit_id: null, fan_out_claimed_at: null }),
        eam_recipients: () => ({ push: 'pending', app: 'none', acked_rev: null }),
        sweep_actions: () => ({ created_at: now() }),
        notifications: () => ({ created_at: now(), read_at: null, resolved_at: null, resolved_by: null }),
    };
    let serial = 1;

    function insertAll(table: string, incoming: Row[]): { rows: Row[] } | DbError {
        const list = rows(table);
        const made: Row[] = [];
        for (const raw of incoming) {
            if (table === 'eam_recipients' && 'state_rank' in raw) return { code: '428C9', message: DB_SECRET_TEXT };
            const bad = checkColumns(table, Object.keys(raw));
            if (bad) return bad;
            const r: Row = { ...(DEFAULTS[table]?.() ?? {}), ...raw };
            if ((table === 'sweep_actions' || table === 'notifications') && nil(r.id)) r.id = serial++;
            if (table === 'eam_recipients') r.state_rank = stateRankOf(r);
            const check = failedCheck(table, r);
            if (check) return { code: '23514', message: DB_SECRET_TEXT };
            const key = keyProblem(table, r, [...list, ...made]);
            if (key) return key;
            made.push(r);
        }
        list.push(...made);
        return { rows: made };
    }

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], orders: [], limit: null, range: null, rows: null, patch: null };
        let returning: string | null | undefined;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            db.calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const tableCheck = checkColumns(table, [...call.preds.filter((p) => p.op !== 'or').map((p) => p.col), ...call.orders.map((o) => o.col)]);
            if (tableCheck) return { data: null, count: null, error: tableCheck };
            let sel: ReturnType<typeof parseSelect> | null = null;
            if (call.verb === 'select' || returning !== undefined) {
                sel = parseSelect(table, call.verb === 'select' ? call.columns : (returning ?? null));
                if ('code' in sel) return { data: null, count: null, error: sel };
            }
            try {
                if (call.verb === 'insert' || call.verb === 'upsert') {
                    const made = insertAll(table, call.rows ?? []);
                    if ('code' in made) return { data: null, count: null, error: made };
                    return { data: sel && !('code' in sel) ? made.rows.map((r) => project(table, r, sel as never)) : null, count: null, error: null };
                }
                const matched = rows(table).filter((r) => call.preds.every((p) => test(r, p)));
                if (call.verb === 'update') {
                    const patch = call.patch ?? {};
                    if (table === 'eam_recipients' && 'state_rank' in patch) return { data: null, count: null, error: { code: '428C9', message: DB_SECRET_TEXT } };
                    const bad = checkColumns(table, Object.keys(patch));
                    if (bad) return { data: null, count: null, error: bad };
                    const next = matched.map((r) => {
                        const n: Row = { ...r, ...patch };
                        if (table === 'eam_recipients') n.state_rank = stateRankOf(n);
                        return n;
                    });
                    for (const n of next) if (failedCheck(table, n)) return { data: null, count: null, error: { code: '23514', message: DB_SECRET_TEXT } };
                    matched.forEach((r, i) => Object.assign(r, next[i]));
                    return { data: sel && !('code' in sel) ? matched.map((r) => project(table, r, sel as never)) : null, count: null, error: null };
                }
                if (call.verb === 'delete') {
                    const gone = new Set(matched);
                    db.tables[table] = rows(table).filter((r) => !gone.has(r));
                    cascadeDelete(table, matched);
                    return { data: sel && !('code' in sel) ? matched.map((r) => project(table, r, sel as never)) : null, count: null, error: null };
                }
                if (call.head) return { data: null, count: matched.length, error: null };
                const sorted = [...matched].sort((a, b) => {
                    for (const { col, ascending } of call.orders) {
                        const x = a[col];
                        const y = b[col];
                        if (nil(x) && nil(y)) continue;
                        if (nil(x)) return ascending ? 1 : -1;
                        if (nil(y)) return ascending ? -1 : 1;
                        const c = cmp(x, y);
                        if (c !== 0) return ascending ? c : -c;
                    }
                    return 0;
                });
                let page = sorted;
                if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
                if (call.limit !== null) page = page.slice(0, call.limit);
                page = page.slice(0, db.maxRows);
                return { data: page.map((r) => project(table, r, sel as never)), count: null, error: null };
            } catch (e) {
                const code = (e as { code?: string }).code;
                if (code) return { data: null, count: null, error: { code, message: DB_SECRET_TEXT } };
                throw e;
            }
        };

        const b: Record<string, unknown> = {
            select: (cols?: string, o?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') { call.columns = cols ?? null; call.head = o?.head === true; } else returning = cols ?? null;
                return b;
            },
            insert: (r: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(r) ? r : [r]; return b; },
            upsert: (r: Row | Row[]) => { call.verb = 'upsert'; call.rows = Array.isArray(r) ? r : [r]; return b; },
            update: (patch: Row) => { call.verb = 'update'; call.patch = patch; return b; },
            delete: () => { call.verb = 'delete'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`eam fake: unmodelled not(${col}, ${op})`);
                call.preds.push({ op: 'notnull', col, val: null });
                return b;
            },
            or: (expr: string) => { call.preds.push({ op: 'or', col: '', val: expr }); return b; },
            order: (col: string, o?: { ascending?: boolean }) => { call.orders.push({ col, ascending: o?.ascending ?? true }); return b; },
            limit: (n: number) => { call.limit = n; return b; },
            range: (from: number, to: number) => { call.range = [from, to]; return b; },
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: DB_SECRET_TEXT } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: DB_SECRET_TEXT } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b;
    };

    // ── 013's functions, modelled ────────────────────────────────────────────────────────────────

    const locks = new Map<string, Promise<void>>();
    /** pg_advisory_xact_lock(hashtext('eam:' || org)): one holder per org, released when the call ends. */
    async function withLock<T>(org: string, run: () => Promise<T>): Promise<T> {
        if (!db.lock) return run();
        const before = locks.get(org) ?? Promise.resolve();
        let release: () => void = () => {};
        const held = new Promise<void>((r) => { release = r; });
        locks.set(org, before.then(() => held));
        await before;
        try { return await run(); } finally { release(); }
    }
    /** A statement boundary another session may interleave at (only without the lock does it matter). */
    const tick = () => new Promise<void>((r) => setTimeout(r, 0));

    const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    const isInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v);
    const liveMember = (org: string, id: unknown) => rows('users').some((u) => u.id === id && u.organization_id === org && nil(u.deleted_at));
    const activelyBanned = (org: string, id: unknown, nowMs: number) => rows('organization_bans').some((b) =>
        b.organization_id === org && b.user_id === id && nil(b.lifted_at) && (nil(b.expires_at) || Date.parse(String(b.expires_at)) > nowMs));
    /** Named client, system (or no system role at all). */
    const onClientRole = (org: string, roleId: unknown) => rows('roles').some((r) => r.id === roleId && r.organization_id === org
        && String(r.name ?? '').trim().toLowerCase() === 'client'
        && (r.is_system === true || !rows('roles').some((x) => x.organization_id === org && x.is_system === true)));
    /** A unit and every unit under it (045's recursive CTE: UNION, so a loop in the tree is walked once). */
    function wingOf(org: string, root: number): Set<number> {
        const out = new Set<number>();
        if (rows('units').some((u) => u.organization_id === org && u.id === root)) out.add(root);
        let grew = true;
        while (grew) {
            grew = false;
            for (const u of rows('units')) {
                if (u.organization_id === org && !out.has(Number(u.id)) && out.has(Number(u.parent_unit_id))) { out.add(Number(u.id)); grew = true; }
            }
        }
        return out;
    }
    /** private.eam_eligible (045): live members on the roles, not the sender, not on the Client role, not banned; with a root, only its wing. */
    function eligible(org: string, sender: unknown, roleIds: unknown[], nowMs: number, wingRoot: number | null = null): number[] {
        const wing = wingRoot === null ? null : wingOf(org, wingRoot);
        return rows('users')
            .filter((u) => u.organization_id === org && nil(u.deleted_at) && roleIds.includes(u.role_id) && u.id !== sender && !activelyBanned(org, u.id, nowMs)
                && !onClientRole(org, u.role_id) && (wing === null || wing.has(Number(u.unit_id))))
            .map((u) => Number(u.id))
            .sort((a, b) => a - b);
    }
    /** The sender's own unit, off their live row (045 reads it there, never from the request). */
    const unitOf = (org: string, id: unknown): number | null => {
        const u = rows('users').find((x) => x.id === id && x.organization_id === org && nil(x.deleted_at));
        return u && !nil(u.unit_id) ? Number(u.unit_id) : null;
    };
    const headsLastHour = (org: string, nowMs: number) =>
        rows('eam_messages').filter((h) => h.organization_id === org && nil(h.head_id) && Date.parse(String(h.created_at)) > nowMs - 3_600_000).length;

    async function eamSend(a: Record<string, unknown>): Promise<{ data: unknown; error: DbError | null }> {
        const org = String(a.p_org ?? '');
        if (!isUuid(a.p_org) || !isInt(a.p_sender) || typeof a.p_body !== 'string' || !isUuid(a.p_request) || !Array.isArray(a.p_role_ids)
            || !isInt(a.p_cap) || Number(a.p_cap) < 1 || !isInt(a.p_merge_secs) || Number(a.p_merge_secs) < 0
            || !isInt(a.p_inflight_secs) || Number(a.p_inflight_secs) < 0
            || !(a.p_wing === undefined || typeof a.p_wing === 'boolean')
            || !(a.p_operation === undefined || a.p_operation === null || isUuid(a.p_operation))
            || (a.p_wing === true && !nil(a.p_operation))) return err('EA001');
        if (!liveMember(org, a.p_sender)) return err('EA002');
        const wingAsk = a.p_wing === true;
        // 059: the operation a send is made from: this org's, written on a new head, matched by the merge.
        const opAsk = nil(a.p_operation) ? null : String(a.p_operation);
        return withLock(org, async () => {
            const nowMs = Date.now();
            const prior = rows('eam_messages').find((l) => l.organization_id === org && l.request_id === a.p_request);
            if (prior) {
                if (prior.kind === 'stand_down' || prior.sender_id !== a.p_sender) return err('EA001');
                const headId = nil(prior.head_id) ? prior.id : prior.head_id;
                const head = rows('eam_messages').find((h) => h.id === headId);
                return { data: [{ line_id: prior.id, head_id: headId, merged: prior.kind === 'update', replayed: true, rev: prior.rev,
                    recipients: head?.recipients ?? 0, over_cap: head?.over_cap ?? 0, recipient_ids: [], heads_last_hour: headsLastHour(org, nowMs) }], error: null };
            }
            if (opAsk !== null && !rows('operations').some((o) => o.id === opAsk && o.organization_id === org)) return err('EA001');
            const vUnit = wingAsk ? unitOf(org, a.p_sender) : null;
            if (wingAsk && vUnit === null) return err('EA004');
            const target = rows('eam_messages')
                .filter((h) => h.organization_id === org && nil(h.head_id) && nil(h.stood_down_at)
                    && h.reach === (wingAsk ? 'wing' : 'org') && (!wingAsk || h.reach_unit_id === vUnit)
                    && (nil(h.operation_id) ? null : String(h.operation_id)) === opAsk
                    && Date.parse(String(h.created_at)) > nowMs - Number(a.p_merge_secs) * 1000
                    && (!nil(h.fanned_out_at) || Date.parse(String(h.created_at)) > nowMs - Number(a.p_inflight_secs) * 1000))
                .sort((x, y) => cmp(y.created_at, x.created_at) || cmp(y.id, x.id))[0];
            await tick();
            if (target) {
                const rev = Number(target.current_rev) + 1;
                const line: Row = { organization_id: org, head_id: target.id, kind: 'update', rev, sender_id: a.p_sender, body: a.p_body,
                    template_key: a.p_template ?? null, request_id: a.p_request };
                const made = insertAll('eam_messages', [line]);
                if ('code' in made) return err(made.code);
                target.current_rev = rev;
                target.last_line_at = now();
                const own = rows('eam_recipients').find((r) => r.eam_id === target.id && r.user_id === a.p_sender);
                if (own && (nil(own.acked_rev) || Number(own.acked_rev) < rev)) { own.acked_rev = rev; own.state_rank = stateRankOf(own); }
                return { data: [{ line_id: made.rows[0].id, head_id: target.id, merged: true, replayed: false, rev,
                    recipients: target.recipients, over_cap: target.over_cap, recipient_ids: [], heads_last_hour: headsLastHour(org, nowMs) }], error: null };
            }
            // A new head and its recipients, in one transaction: nothing stays on a refusal.
            const snapshot = { m: [...rows('eam_messages')], r: [...rows('eam_recipients')] };
            const rollback = () => { db.tables.eam_messages = snapshot.m; db.tables.eam_recipients = snapshot.r; };
            const head: Row = { organization_id: org, kind: 'send', rev: 1, sender_id: a.p_sender, body: a.p_body, template_key: a.p_template ?? null,
                request_id: a.p_request, current_rev: 1, last_line_at: now(), recipients: 0, over_cap: 0,
                reach: wingAsk ? 'wing' : 'org', reach_unit_id: vUnit, operation_id: opAsk };
            const madeHead = insertAll('eam_messages', [head]);
            if ('code' in madeHead) { rollback(); return err(madeHead.code); }
            const headId = String(madeHead.rows[0].id);
            const all = eligible(org, a.p_sender, a.p_role_ids as unknown[], nowMs, vUnit);
            const written = all.slice(0, Number(a.p_cap));
            if (written.length === 0) { rollback(); return err('EA003'); }
            const madeRows = insertAll('eam_recipients', [
                ...written.map((id) => ({ eam_id: headId, organization_id: org, user_id: id })),
                { eam_id: headId, organization_id: org, user_id: a.p_sender, acked_rev: 1 },
            ]);
            if ('code' in madeRows) { rollback(); return err(madeRows.code); }
            madeHead.rows[0].recipients = written.length;
            madeHead.rows[0].over_cap = all.length - written.length;
            return { data: [{ line_id: headId, head_id: headId, merged: false, replayed: false, rev: 1, recipients: written.length,
                over_cap: all.length - written.length, recipient_ids: written, heads_last_hour: headsLastHour(org, nowMs) }], error: null };
        });
    }

    async function eamStandDown(a: Record<string, unknown>): Promise<{ data: unknown; error: DbError | null }> {
        const org = String(a.p_org ?? '');
        if (!isUuid(a.p_org) || !isUuid(a.p_head) || !isInt(a.p_actor) || typeof a.p_body !== 'string' || !isUuid(a.p_request)
            || !isInt(a.p_live_secs) || Number(a.p_live_secs) < 0) return err('EA001');
        if (!liveMember(org, a.p_actor)) return err('EA002');
        return withLock(org, async () => {
            const nowMs = Date.now();
            const prior = rows('eam_messages').find((l) => l.organization_id === org && l.request_id === a.p_request);
            if (prior) {
                if (prior.kind !== 'stand_down' || prior.head_id !== a.p_head || prior.sender_id !== a.p_actor) return err('EA001');
                return { data: [{ line_id: prior.id, rev: prior.rev, replayed: true, recipient_ids: [] }], error: null };
            }
            await tick();
            // The claim: one UPDATE, its WHERE re-checked as it runs (no await between check and set).
            const head = rows('eam_messages').find((h) => h.id === a.p_head && h.organization_id === org && nil(h.head_id)
                && nil(h.stood_down_at) && Date.parse(String(h.last_line_at)) > nowMs - Number(a.p_live_secs) * 1000);
            if (!head) return { data: [], error: null };
            const rev = Number(head.current_rev) + 1;
            const line: Row = { organization_id: org, head_id: head.id, kind: 'stand_down', rev, sender_id: a.p_actor, body: a.p_body, request_id: a.p_request };
            const check = failedCheck('eam_messages', { ...DEFAULTS.eam_messages(), ...line });
            if (check) return err('23514');
            head.stood_down_at = now();
            head.stood_down_by = a.p_actor;
            head.current_rev = rev;
            head.last_line_at = head.stood_down_at;
            const made = insertAll('eam_messages', [line]);
            if ('code' in made) return err(made.code);
            const own = rows('eam_recipients').find((r) => r.eam_id === head.id && r.user_id === a.p_actor);
            if (own) { own.acked_rev = rev; own.state_rank = stateRankOf(own); }
            const others = rows('eam_recipients').filter((r) => r.eam_id === head.id && r.organization_id === org && r.user_id !== a.p_actor)
                .map((r) => Number(r.user_id)).sort((x, y) => x - y);
            return { data: [{ line_id: made.rows[0].id, rev, replayed: false, recipient_ids: others }], error: null };
        });
    }

    async function eamReachCounts(a: Record<string, unknown>): Promise<{ data: unknown; error: DbError | null }> {
        if (!isUuid(a.p_org) || !isInt(a.p_sender) || !Array.isArray(a.p_role_ids) || !isInt(a.p_cap) || Number(a.p_cap) < 1
            || !(a.p_wing === undefined || typeof a.p_wing === 'boolean')) return { data: [], error: null };
        const org = String(a.p_org);
        const root = a.p_wing === true ? unitOf(org, a.p_sender) : null;
        // A wing ask with no unit counts nobody, never the org (045).
        const all = a.p_wing === true && root === null ? [] : eligible(org, a.p_sender, a.p_role_ids as unknown[], Date.now(), root);
        const capped = all.slice(0, Number(a.p_cap));
        const net = new Set(Array.isArray(a.p_on_net) ? (a.p_on_net as number[]) : []);
        const devices = (id: number) => rows('push_subscriptions').filter((s) => s.user_id === id).length;
        const withSubs = capped.filter((id) => devices(id) > 0);
        return {
            data: [{
                recipients: capped.length,
                over_cap: all.length - capped.length,
                push_people: withSubs.length,
                push_devices: withSubs.reduce((n, id) => n + devices(id), 0),
                on_net: capped.filter((id) => net.has(id)).length,
                no_push_no_net: capped.filter((id) => devices(id) === 0 && !net.has(id)).length,
            }],
            error: null,
        };
    }

    db.client = {
        from: (table: string) => builder(table),
        rpc: async (fn: string, args: Record<string, unknown>) => {
            db.rpcCalls.push({ fn, args });
            const injected = db.failRpc(fn);
            if (injected) return { data: null, error: injected };
            if (fn === 'eam_send') return eamSend(args);
            if (fn === 'eam_stand_down') return eamStandDown(args);
            if (fn === 'eam_reach_counts') return eamReachCounts(args);
            return { data: null, error: { code: 'PGRST202', message: DB_SECRET_TEXT } };
        },
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { db.broadcasts.push({ channel: name, event, payload }); return { success: true }; },
        }),
        removeChannel: () => {},
    };
    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { db.broadcasts.push(asSent(s)); });
    return db;
}

// ── Seeds the tests share ────────────────────────────────────────────────────────────────────────

export const ORG = 'a0000000-0000-4000-8000-00000000000a';
export const OTHER_ORG = 'b0000000-0000-4000-8000-00000000000b';

/** The catalogue rows the receive set and the sender gate name (ids are arbitrary but fixed). */
export const PERMISSIONS: Row[] = [
    { id: 1, name: 'user:receive:eam' }, { id: 2, name: 'admin:broadcast:eam' }, { id: 3, name: 'operations:view' },
    { id: 4, name: 'radio:manage' }, { id: 5, name: 'request:create' }, { id: 6, name: 'academy:manage' },
    { id: 7, name: 'user:view:roster' }, { id: 8, name: 'admin:access' }, { id: 9, name: 'intel:view:clearance' },
];

/**
 * ORG's roles: the four system roles in seed order (Client 11, Member 12, Dispatcher 13, Admin 14), a
 * custom ops role 15 (operations:view only), a permissionless role NAMED "Commander" 16, a custom
 * Academy role 17 (academy:manage: the ladder reaches academy:instruct, a staff view permission).
 * OTHER_ORG: its Member role 21 (user:receive:eam).
 * The Client role 11 has DRIFTED into user:receive:eam and admin:broadcast:eam.
 */
export function seedRoles(db: EamFakeDb): void {
    db.tables.permissions = PERMISSIONS.map((p) => ({ ...p }));
    db.tables.roles = [
        { id: 11, organization_id: ORG, name: 'Client', is_system: true },
        { id: 12, organization_id: ORG, name: 'Member', is_system: true },
        { id: 13, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: 14, organization_id: ORG, name: 'Admin', is_system: true },
        { id: 15, organization_id: ORG, name: 'Ops Lead', is_system: false },
        { id: 16, organization_id: ORG, name: 'Commander', is_system: false },
        { id: 17, organization_id: ORG, name: 'Instructor', is_system: false },
        { id: 20, organization_id: OTHER_ORG, name: 'Client', is_system: true },
        { id: 21, organization_id: OTHER_ORG, name: 'Member', is_system: true },
        { id: 22, organization_id: OTHER_ORG, name: 'Dispatcher', is_system: true },
        { id: 23, organization_id: OTHER_ORG, name: 'Admin', is_system: true },
    ];
    db.tables.role_permissions = [
        { role_id: 11, permission_id: 1 }, { role_id: 11, permission_id: 2 }, { role_id: 11, permission_id: 5 },
        { role_id: 12, permission_id: 1 }, { role_id: 12, permission_id: 7 },
        { role_id: 13, permission_id: 1 }, { role_id: 13, permission_id: 2 }, { role_id: 13, permission_id: 4 },
        { role_id: 14, permission_id: 1 }, { role_id: 14, permission_id: 2 }, { role_id: 14, permission_id: 8 },
        { role_id: 15, permission_id: 3 },
        { role_id: 17, permission_id: 6 },
        { role_id: 21, permission_id: 1 },
    ];
}

/** A member row. */
export const member = (id: number, roleId: number, name: string, over: Row = {}): Row =>
    ({ id, organization_id: ORG, role_id: roleId, name, display_name: null, deleted_at: null, timezone: null, date_format: null, ...over });

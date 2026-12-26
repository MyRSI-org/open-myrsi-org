// It replaces `lib/supabaseServer.js`, so the REAL lib/radio.ts, lib/db/commsHear.ts,
// lib/db/commsVoice.ts, lib/db/commsBoard.ts, lib/db/sweeps/comms.ts, the real notify() /
// resolveNotifications() and the real broadcastToOrg (whose channel routing lands in `emits`) run
// against it.
//
// It models what that code relies on, and refuses what Postgres / PostgREST would:
//   - a column that is selected, filtered, ordered, inserted or updated but is not the table's → 42703;
//   - comms_voice_leases' PK (user_id, room) and its one-talk partial unique index → 23505, the listen
//     and room CHECKs; every comms_moves and comms_net_calls CHECK → 23514.
//   - a statement is atomic: an insert of several rows writes all of them or none;
//   - uuid columns compare without case; timestamp columns compare as instants;
//   - selects: plain columns, `value->>key` on settings.value, the users `role:` embed getUserById and
//     assertUnitAccess read (role → role_permissions → permission name, unit, clearance, markers), and the
//     two operation marker embeds (`…(marker_id)` and `…(marker:security_limiting_markers(id))`);
//   - eq / neq / in / is / gt / gte / lt / lte / or(`a.eq.x,b.eq.y`) / order / limit / range /
//     maybeSingle / single / `{ count: 'exact', head: true }`;
//   - max-rows: every row-returning read is cut at `maxRows` (1,000) with no error;
//   - an injected failure per (table, verb) via `failNext`, whose message must never reach a caller;
//   - a migration not yet applied via `missingColumns` ('table.column'): a read naming one answers 42703, a write PGRST204, the
//     write judged on every key of every row (PostgREST names a column for the whole insert when one row carries it).

import { jsonPathOf, jsonPathValue, type JsonPath } from '../helpers/fakePostgrest';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete';

export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    filters: Array<[string, string, unknown]>;
    /** Each or() group as parsed (an and() member nests its own). */
    ors?: Array<Array<[string, string, unknown]>>;
    patch: Row | null;
    rows: Row[] | null;
    limit: number | null;
    head: boolean;
}
export interface Emit { channel: string; event: string; payload: Record<string, unknown> }
export interface DbError { code: string; message: string }

export const DB_SECRET_TEXT = 'relation internal_voice_table violates <<DB-TEXT>>';

const COLUMNS: Record<string, ReadonlySet<string>> = {
    organizations: new Set(['id', 'features', 'suspended_at', 'over_cap_grace_until', 'member_count', 'pricing_tier']),
    pricing_tiers: new Set(['tier_name', 'min_members', 'max_members', 'is_active']),
    // The strict re-check reads these (a missing row is off); an unmodelled table would read as a failed read.
    office_grant_policy: new Set(['organization_id', 'grants_enabled', 'released', 'updated_at']),
    release_notices: new Set(['organization_id', 'version', 'module', 'key', 'created_at']),
    security_clearances: new Set(['id', 'organization_id', 'level', 'name', 'description']),
    government_position_holders: new Set(['id', 'organization_id', 'user_id', 'position_id', 'term_ends_at', 'ended_at']),
    users: new Set(['id', 'organization_id', 'unit_id', 'role_id', 'name', 'display_name', 'discord_id', 'deleted_at', 'voice_channel_name', 'tokens_valid_from']),
    roles: new Set(['id', 'organization_id', 'name', 'is_system']),
    settings: new Set(['organization_id', 'key', 'value']),
    units: new Set(['id', 'organization_id', 'name', 'sort_order', 'has_radio_channel', 'linked_channel_id', 'is_restricted', 'leader_id']),
    radio_channels: new Set(['id', 'organization_id', 'name', 'sort_order']),
    service_requests: new Set(['id', 'organization_id', 'client_id', 'status', 'created_at']),
    request_responders: new Set(['request_id', 'user_id', 'created_at']),
    operations: new Set(['id', 'organization_id', 'name', 'status', 'owner_id', 'clearance_level', 'comms_plan', 'is_joint', 'is_special', 'active_start_time']),
    operation_limiting_markers: new Set(['operation_id', 'marker_id']),
    // The reader's roster row and live RUN grant on a draft or a PIN operation.
    operation_participants: new Set(['operation_id', 'user_id', 'rsvp_status', 'joined_at']),
    operation_grants: new Set(['id', 'organization_id', 'operation_id', 'user_id', 'scope', 'granted_by', 'created_at']),
    operation_allied_orgs: new Set(['id', 'operation_id', 'organization_id', 'accepted']),
    organization_bans: new Set(['id', 'organization_id', 'user_id', 'discord_id', 'reason', 'expires_at', 'banned_at', 'lifted_at']),
    duty_shifts: new Set(['id', 'organization_id', 'user_id', 'ended_at', 'ends_at']),
    comms_nets: new Set([
        'id', 'organization_id', 'scope', 'carrier', 'channel_slug', 'unit_id', 'operation_id', 'request_id',
        'name', 'legacy_name', 'purpose', 'frequency', 'callsign', 'address', 'port', 'url', 'discord_channel_id', 'sort_order',
        // 049: an op's channel MyRSI made, a bound channel's note; who made the row and when.
        'discord_channel_ours', 'discord_note_message_id', 'created_by', 'created_at', 'updated_at',
    ]),
    comms_discord_links: new Set(['organization_id', 'enabled', 'state', 'last_heartbeat_at', 'guild_id', 'keep_op_channels', 'application_id', 'updated_at']),
    comms_discord_voice: new Set(['organization_id', 'discord_user_id', 'channel_id', 'net_id', 'user_id']),
    comms_voice_leases: new Set(['user_id', 'organization_id', 'room', 'listen', 'expires_at']),
    comms_moves: new Set([
        'id', 'organization_id', 'batch_id', 'actor_id', 'target_user_id', 'room', 'net_name', 'from_room', 'reason',
        'outcome', 'state', 'created_at', 'expires_at', 'answered_at',
    ]),
    comms_net_calls: new Set(['id', 'organization_id', 'room', 'net_name', 'sender_id', 'body', 'reached', 'created_at', 'expires_at']),
    comms_log: new Set(['id', 'organization_id', 'at', 'kind', 'net_key', 'net_name', 'from_net_name', 'carrier', 'listen', 'actor_id', 'subject_id', 'reached', 'words', 'request_id', 'operation_id', 'session_id']),
    // Every message the mirror posted for the session.
    comms_log_sessions: new Set(['id', 'organization_id', 'net_key', 'opened_at', 'closed_at', 'last_line_at', 'discord_channel_id', 'discord_message_id', 'mirrored_through_at', 'mirrored_through_id', 'mirror_claimed_until', 'mirror_posts']),
    operation_comms_record: new Set(['source_line_id', 'organization_id', 'operation_id', 'at', 'kind', 'net_name', 'from_net_name', 'actor_id', 'subject_id', 'reached', 'words']),
    notifications: new Set([
        'id', 'organization_id', 'user_id', 'type', 'title', 'body', 'link', 'metadata', 'kind', 'category', 'source',
        'source_id', 'voice', 'resolved_at', 'resolved_by', 'created_at', 'read',
    ]),
    sweep_actions: new Set(['id', 'organization_id', 'job', 'subject', 'record_id', 'outcome', 'count', 'created_at']),
    // notify()'s push step reads the recipients' choices and may hold a push inside quiet hours.
    notification_preferences: new Set([
        'organization_id', 'user_id', 'push_work', 'push_about_me', 'push_ops_duty', 'push_org_business', 'push_trade',
        'discord_work', 'discord_about_me', 'discord_ops_duty', 'discord_org_business', 'discord_trade', 'quiet_start', 'quiet_end',
        'discord_dm_channel_id', 'discord_failed_at', 'updated_at',
    ]),
    notification_push_holds: new Set(['id', 'organization_id', 'user_id', 'notification_id', 'held_at']),
    // 1g "Who may hear it" (small-drawn): a net's stored lists, the Discord role map and the guild's synced roles.
    comms_net_access: new Set(['id', 'organization_id', 'net_id', 'mode', 'preset', 'unit_id', 'permission', 'role_id', 'created_by', 'created_at']),
    rank_mappings: new Set(['organization_id', 'discord_role_id', 'rank_id', 'role_id']),
    synced_discord_roles: new Set(['organization_id', 'id', 'name', 'color']),
};

const UUID_COLS = new Set(['comms_log.id', 'comms_log.operation_id', 'comms_log.session_id', 'comms_log_sessions.id', 'comms_log_sessions.mirrored_through_id',
    'operation_comms_record.source_line_id', 'operation_comms_record.operation_id', 'organization_id', 'comms_moves.id', 'comms_moves.batch_id', 'comms_net_calls.id', 'operations.id',
    'operation_limiting_markers.operation_id', 'operation_allied_orgs.operation_id', 'comms_nets.id', 'comms_nets.operation_id',
    'operation_participants.operation_id', 'operation_grants.operation_id']);
const TIME_COLS = new Set(['expires_at', 'created_at', 'answered_at', 'ends_at', 'ended_at', 'deleted_at', 'banned_at', 'lifted_at', 'resolved_at',
    'at', 'opened_at', 'closed_at', 'last_line_at', 'mirrored_through_at', 'mirror_claimed_until', 'active_start_time']);

const nil = (v: unknown): boolean => v === null || v === undefined;
const len = (v: unknown): number => Array.from(String(v)).length;
const inList = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0001-\u001f\u007f-\u009f]/;

const isUuidCol = (table: string, col: string) => UUID_COLS.has(col) || UUID_COLS.has(`${table}.${col}`);
/** PostgREST's like: % any run, _ one character, everything else literal. */
const likeRe = (pattern: string): RegExp => new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$');
function norm(table: string, col: string, v: unknown): string | number {
    if (TIME_COLS.has(col) && typeof v === 'string') { const t = Date.parse(v); if (Number.isFinite(t)) return t; }
    // A text[] compares as Postgres writes its literal ({a,b}), the form an eq filter on it sends.
    if (Array.isArray(v)) return `{${v.map(String).join(',')}}`;
    if (typeof v === 'number') return v;
    return isUuidCol(table, col) ? String(v).toLowerCase() : String(v);
}
function cmp(table: string, col: string, a: unknown, b: unknown): number {
    const x = norm(table, col, a); const y = norm(table, col, b);
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    const s = String(x); const t = String(y);
    return s < t ? -1 : s > t ? 1 : 0;
}

// 016's CHECKs, written out independently of lib/commsVoice.ts.
const LISTENS = ['talk', 'monitor'];
const OUTCOMES = ['moved', 'asked', 'invited'];
const STATES = ['open', 'accepted', 'declined', 'undone', 'lapsed', 'withdrawn'];

function failedCheck(table: string, r: Row): string | null {
    if (table === 'comms_voice_leases') {
        if (!inList(r.listen, LISTENS)) return 'comms_voice_leases_listen_check';
        if (!(typeof r.room === 'string' && /^(radio-|op-radio-)/.test(r.room) && len(r.room) <= 250)) return 'comms_voice_leases_room_shape';
        if (nil(r.user_id) || nil(r.organization_id) || nil(r.expires_at)) return 'comms_voice_leases_not_null';
    }
    if (table === 'comms_moves') {
        if (!inList(r.outcome, OUTCOMES)) return 'comms_moves_outcome_check';
        if (!inList(r.state, STATES)) return 'comms_moves_state_check';
        if (!((r.state !== 'undone' || r.outcome === 'moved') && (r.state !== 'declined' || r.outcome !== 'moved'))) return 'comms_moves_state_fits_outcome';
        if ((r.state === 'open') !== nil(r.answered_at)) return 'comms_moves_answered';
        // 049 re-made both: a Discord voice net's room (`discord-voice-<snowflake>`) beside LiveKit's.
        if (!(typeof r.room === 'string' && (/^radio-/.test(r.room) || /^discord-voice-[0-9]{17,20}$/.test(r.room)) && len(r.room) <= 250)) return 'comms_moves_room_shape';
        if (!nil(r.from_room) && !(typeof r.from_room === 'string' && (/^(radio-|op-radio-)/.test(r.from_room) || /^discord-voice-[0-9]{17,20}$/.test(r.from_room)) && len(r.from_room) <= 250)) return 'comms_moves_from_room_shape';
        { const n = len(String(r.net_name ?? '').trim()); if (n < 1 || n > 100) return 'comms_moves_net_name_length'; }
        if (!nil(r.reason)) {
            const s = String(r.reason);
            if (len(s) < 1 || len(s) > 140 || s !== s.trim() || CONTROL.test(s)) return 'comms_moves_reason_shape';
        }
        if (!nil(r.actor_id) && r.actor_id === r.target_user_id) return 'comms_moves_not_self';
        if (!(Date.parse(String(r.expires_at)) > Date.parse(String(r.created_at)))) return 'comms_moves_expiry';
        if (nil(r.organization_id) || nil(r.batch_id) || nil(r.target_user_id)) return 'comms_moves_not_null';
    }
    if (table === 'comms_log' || table === 'operation_comms_record') {
        // 049's CHECKs, written out here independently of lib/commsLogShapes.ts.
        const kinds = ['net_opened', 'joined', 'left', 'moved', 'asked', 'invited', 'accepted', 'declined', 'undone', 'withdrawn', 'lapsed', 'all_stations', 'client_on', 'cut_off', 'hailed'];
        if (!inList(r.kind, kinds)) return table + '_kind_check';
        { const n = len(String(r.net_name ?? '').trim()); if (n < 1 || n > 80) return table + '_net_name_check'; }
        if (!nil(r.reached) && !(typeof r.reached === 'number' && r.reached >= 0)) return table + '_reached_check';
        if (!nil(r.words) && !(r.kind === 'all_stations' && len(r.words) >= 1 && len(r.words) <= 140)) return table + '_words_shape';
        // 054: from_net_name IS NULL OR (kind IN ('moved', 'asked') AND char_length(btrim(from_net_name)) BETWEEN 1 AND 80).
        if (!nil(r.from_net_name) && !(inList(r.kind, ['moved', 'asked']) && len(String(r.from_net_name).trim()) >= 1 && len(String(r.from_net_name).trim()) <= 80)) return table + '_from_net_name_shape';
        if (table === 'comms_log') {
            if (!(typeof r.net_key === 'string' && len(r.net_key) >= 1 && len(r.net_key) <= 250)) return 'comms_log_net_key_check';
            if (!nil(r.listen) && !inList(r.listen, ['talk', 'monitor'])) return 'comms_log_listen_check';
            if (!nil(r.carrier) && !inList(r.carrier, ['livekit', 'starcomms', 'discord_voice', 'discord_text', 'teamspeak', 'mumble', 'simple_radio', 'dcs_srs', 'in_game', 'external', 'other'])) return 'comms_log_carrier_check';
        }
    }
    if (table === 'comms_net_calls') {
        if (!(typeof r.room === 'string' && /^(radio-|op-radio-)/.test(r.room) && len(r.room) <= 250)) return 'comms_net_calls_room_shape';
        { const s = String(r.body ?? ''); if (len(s) < 1 || len(s) > 140 || s !== s.trim() || CONTROL.test(s)) return 'comms_net_calls_body_shape'; }
        { const n = len(String(r.net_name ?? '').trim()); if (n < 1 || n > 100) return 'comms_net_calls_net_name_length'; }
        if (!(typeof r.reached === 'number' && r.reached >= 0)) return 'comms_net_calls_reached_check';
        if (!(Date.parse(String(r.expires_at)) > Date.parse(String(r.created_at)))) return 'comms_net_calls_expiry';
    }
    return null;
}

/** UNIQUE constraints per table (column lists); `where` makes a partial index. */
const UNIQUES: Record<string, Array<{ cols: string[]; where?: (r: Row) => boolean; name: string }>> = {
    comms_voice_leases: [
        { cols: ['user_id', 'room'], name: 'comms_voice_leases_pkey' },
        { cols: ['user_id'], where: (r) => r.listen === 'talk', name: 'comms_voice_leases_one_talk' },
    ],
    comms_moves: [{ cols: ['id'], name: 'comms_moves_pkey' }],
    comms_net_calls: [{ cols: ['id'], name: 'comms_net_calls_pkey' }],
    comms_log: [{ cols: ['id'], name: 'comms_log_pkey' }],
    comms_log_sessions: [
        { cols: ['id'], name: 'comms_log_sessions_pkey' },
        { cols: ['organization_id', 'net_key'], where: (r) => nil(r.closed_at), name: 'comms_log_sessions_one_open' },
    ],
    operation_comms_record: [{ cols: ['source_line_id'], name: 'operation_comms_record_pkey' }],
};

/** 049's org-pair keys onto users, operations, requests and sessions (a member or an operation of another org is refused 23503). */
const FOREIGN_KEYS: Record<string, Array<{ col: string; table: string }>> = {
    comms_log: [{ col: 'actor_id', table: 'users' }, { col: 'subject_id', table: 'users' }, { col: 'operation_id', table: 'operations' }, { col: 'request_id', table: 'service_requests' }, { col: 'session_id', table: 'comms_log_sessions' }],
    operation_comms_record: [{ col: 'operation_id', table: 'operations' }, { col: 'actor_id', table: 'users' }, { col: 'subject_id', table: 'users' }],
};

export interface FakeVoiceDb {
    tables: Record<string, Row[]>;
    calls: Call[];
    emits: Emit[];
    /** role_permissions, by users row (`${org}:${id}`), as the role embed reads them. */
    grants: Map<string, string[]>;
    /** Seat-level facts the users embed carries (clearance level, limiting marker ids). */
    clearance: Map<string, { level?: number; markers?: number[] }>;
    maxRows: number;
    failNext: Array<{ table: string; verb: Verb; error?: DbError }>;
    /** Columns of a migration not yet applied, as 'table.column'. */
    missingColumns: Set<string>;
    client: unknown;
    writes(table?: string): Call[];
    reset(): void;
}

let uuidCounter = 0;
export function fakeUuid(prefix = 'f00d'): string {
    uuidCounter += 1;
    return `${prefix}0000-0000-4000-8000-${uuidCounter.toString(16).padStart(12, '0')}`;
}

export function makeVoiceDb(): FakeVoiceDb {
    const db: FakeVoiceDb = {
        tables: {},
        calls: [],
        emits: [],
        grants: new Map(),
        clearance: new Map(),
        maxRows: 1000,
        failNext: [],
        missingColumns: new Set(),
        client: null,
        writes(table?: string) {
            return this.calls.filter(c => c.verb !== 'select' && (!table || c.table === table));
        },
        reset() {
            this.tables = {};
            this.calls = [];
            this.emits = [];
            this.grants = new Map();
            this.clearance = new Map();
            this.maxRows = 1000;
            this.failNext = [];
            this.missingColumns = new Set();
        },
    };
    let serial = 9000;

    const store = (t: string): Row[] => (db.tables[t] ||= []);
    const err = (code: string, message: string): DbError => ({ code, message });

    function checkColumns(table: string, cols: Iterable<string>): DbError | null {
        const known = COLUMNS[table];
        if (!known) return err('42P01', `relation "${table}" does not exist`);
        for (const c of cols) if (!known.has(c)) return err('42703', `column ${table}.${c} does not exist`);
        return null;
    }

    function violation(table: string, row: Row, others: Row[]): DbError | null {
        const check = failedCheck(table, row);
        if (check) return err('23514', `new row violates check constraint "${check}"`);
        for (const fk of FOREIGN_KEYS[table] ?? []) {
            if (nil(row[fk.col])) continue;
            const found = store(fk.table).some(o => cmp(fk.table, 'organization_id', o.organization_id, row.organization_id) === 0 && cmp(fk.table, 'id', o.id, row[fk.col]) === 0);
            if (!found) return err('23503', 'insert or update on table "' + table + '" violates foreign key constraint "' + table + '_' + fk.col + '_fkey"');
        }
        for (const u of UNIQUES[table] ?? []) {
            if (u.where && !u.where(row)) continue;
            if (u.cols.some(c => nil(row[c]))) continue;
            const key = u.cols.map(c => String(norm(table, c, row[c]))).join('|');
            if (others.some(o => (!u.where || u.where(o)) && u.cols.map(c => String(norm(table, c, o[c]))).join('|') === key)) {
                return err('23505', `duplicate key value violates unique constraint "${u.name}"`);
            }
        }
        return null;
    }

    /** The user row as getUserById's embed select returns it (toUser reads role.role_permissions, unit, clearance, markers). */
    function userEmbed(u: Row): Row {
        const key = `${u.organization_id}:${u.id}`;
        const c = db.clearance.get(key) ?? {};
        return {
            ...u,
            role: {
                id: u.role_id,
                name: 'role',
                role_permissions: (db.grants.get(key) ?? []).map((name) => ({ permission: { name } })),
            },
            unit: nil(u.unit_id) ? null : { id: u.unit_id },
            clearance_level: c.level === undefined ? null : { level: c.level },
            limiting_markers: (c.markers ?? []).map((id) => ({ marker: { id } })),
        };
    }

    function opMarkers(op: Row, nested: boolean): Row[] {
        return store('operation_limiting_markers')
            .filter(m => String(m.operation_id).toLowerCase() === String(op.id).toLowerCase())
            .map(m => (nested ? { marker: { id: m.marker_id } } : { marker_id: m.marker_id }));
    }

    interface Sel { col: string; out: string; json?: string; path?: JsonPath }
    function project(table: string, row: Row, columns: string | null): Row | DbError {
        if (columns === null) return { ...row };
        if (table === 'users' && columns.includes('role:')) return userEmbed(row);
        const out: Row = {};
        let rest = columns;
        if (table === 'operations' && columns.includes('limiting_markers:')) {
            const nested = columns.includes('marker:security_limiting_markers');
            out.limiting_markers = opMarkers(row, nested);
            rest = columns.replace(/,?\s*limiting_markers:operation_limiting_markers\((?:marker:security_limiting_markers\(id\)|marker_id)\)/, '');
        }
        const sels: Sel[] = [];
        for (const raw of rest.split(',').map(s => s.trim()).filter(Boolean)) {
            const json = /^([a-z_]+)->>([A-Za-z_]+)$/.exec(raw);
            if (json) sels.push({ col: json[1], out: json[2], json: json[2] });
            else if (raw.includes('->')) { const path = jsonPathOf(raw); sels.push({ col: path.column, out: path.name, path }); }
            else if (/^[a-z_]+$/.test(raw)) sels.push({ col: raw, out: raw });
            else return err('PGRST100', `unmodelled select "${raw}"`);
        }
        const bad = checkColumns(table, sels.map(s => s.col));
        if (bad) return bad;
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

    /** `user_id.eq.6,discord_id.eq.123`, and the live seat filter's `term_ends_at.is.null,term_ends_at.gt."…"` → one OR group. */
    /** Split a PostgREST list at its top-level commas (a nested and(...) or in.(...) keeps its own). */
    const topLevel = (s: string): string[] => {
        const out: string[] = []; let depth = 0; let cur = ''; let quoted = false;
        for (const ch of s) {
            if (ch === '"') quoted = !quoted;
            if (!quoted && ch === '(') depth += 1;
            if (!quoted && ch === ')') depth -= 1;
            if (!quoted && ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
            cur += ch;
        }
        if (cur !== '') out.push(cur);
        return out;
    };
    const unquote = (v: string) => v.replace(/^"|"$/g, '');
    const parseOr = (s: string): Array<[string, string, unknown]> => topLevel(s).map((raw): [string, string, unknown] => {
        const part = raw.trim();
        const and = /^and\((.*)\)$/.exec(part);
        if (and) return ['and', '', parseOr(and[1])];
        const m = /^([a-z_]+)\.(not\.)?(eq|is|gt|gte|lt|lte|neq|like|in)\.(.+)$/.exec(part);
        if (!m) throw new Error(`fake: unmodelled or() member ${part}`);
        const [, col, not, op, val] = m;
        if (op === 'is') return [not ? 'notnull' : 'is', col, null];
        if (op === 'in') {
            const list = /^\((.*)\)$/.exec(val);
            if (!list) throw new Error(`fake: unmodelled in-list ${val}`);
            return [not ? 'notin' : 'in', col, topLevel(list[1]).map(unquote)];
        }
        if (op === 'like') return [not ? 'notlike' : 'like', col, unquote(val).replace(/\*/g, '%')];
        if (not) throw new Error(`fake: unmodelled not.${op}`);
        return [op, col, unquote(val)];
    });

    function builder(table: string) {
        let verb: Verb = 'select';
        let columns: string | null = null;
        let head = false;
        let wantCount = false;
        let returning = false;
        let single: 'one' | 'maybe' | null = null;
        const filters: Array<[string, string, unknown]> = [];
        const ors: Array<Array<[string, string, unknown]>> = [];
        const orders: Array<{ col: string; asc: boolean }> = [];
        let limit: number | null = null;
        let range: [number, number] | null = null;
        let patch: Row | null = null;
        let rows: Row[] = [];
        let replaceKeys: Set<string> | null = null;
        let replaceKeyOf: ((x: Row) => string) | null = null;

        const hit = (r: Row, [op, col, v]: [string, string, unknown]): boolean => {
            const x = r[col];
            switch (op) {
                case 'eq': return !nil(x) && cmp(table, col, x, v) === 0;
                case 'neq': return !nil(x) && cmp(table, col, x, v) !== 0;
                case 'in': return !nil(x) && (v as unknown[]).some(e => cmp(table, col, x, e) === 0);
                case 'is': return v === null ? nil(x) : x === v;
                case 'notnull': return !nil(x);
                case 'gt': return !nil(x) && cmp(table, col, x, v) > 0;
                case 'gte': return !nil(x) && cmp(table, col, x, v) >= 0;
                case 'lt': return !nil(x) && cmp(table, col, x, v) < 0;
                case 'lte': return !nil(x) && cmp(table, col, x, v) <= 0;
                case 'like': return !nil(x) && likeRe(String(v)).test(String(x));
                case 'notlike': return !nil(x) && !likeRe(String(v)).test(String(x));
                case 'notin': return !nil(x) && !(v as unknown[]).some(e => cmp(table, col, x, e) === 0);
                case 'and': return (v as Array<[string, string, unknown]>).every(f => hit(r, f));
                default: throw new Error(`fake: unmodelled filter ${op}`);
            }
        };
        const matches = (r: Row) => filters.every(f => hit(r, f)) && ors.every(g => g.some(f => hit(r, f)));

        const run = (): { data: unknown; count?: number | null; error: DbError | null } => {
            db.calls.push({ table, verb, columns, filters: [...filters], ors: ors.map(g => [...g]), patch, rows: verb === 'insert' ? rows : null, limit, head });
            const fi = db.failNext.findIndex(f => f.table === table && f.verb === verb);
            if (fi >= 0) {
                const [f] = db.failNext.splice(fi, 1);
                return { data: null, count: null, error: f.error ?? err('XX000', DB_SECRET_TEXT) };
            }
            if (db.missingColumns.size > 0) {
                const named = verb === 'insert' ? rows.flatMap(r => Object.keys(r))
                    : verb === 'update' ? Object.keys(patch ?? {})
                    : verb === 'select' ? (columns ?? '').split(',').map(c => c.trim().split(/[^a-z_]/)[0])
                    : [];
                const gone = named.find(c => db.missingColumns.has(`${table}.${c}`));
                if (gone) {
                    return verb === 'select'
                        ? { data: null, count: null, error: err('42703', `column ${table}.${gone} does not exist`) }
                        : { data: null, count: null, error: err('PGRST204', `Could not find the '${gone}' column of '${table}' in the schema cache`) };
                }
            }
            const orCols = (g: Array<[string, string, unknown]>): string[] => g.flatMap(f => (f[0] === 'and' ? orCols(f[2] as Array<[string, string, unknown]>) : [f[1]]));
            const colErr = checkColumns(table, [...filters.map(f => f[1]), ...ors.flatMap(orCols), ...orders.map(o => o.col)]);
            if (colErr) return { data: null, error: colErr };
            const all = store(table);
            const shape = (list: Row[]): { data: Row[] | null; error: DbError | null } => {
                const out: Row[] = [];
                for (const r of list) {
                    const p = project(table, r, columns);
                    if ('code' in p && 'message' in p && Object.keys(p).length === 2) return { data: null, error: p as unknown as DbError };
                    out.push(p as Row);
                }
                return { data: out, error: null };
            };

            if (verb === 'insert' && replaceKeys !== null && replaceKeyOf !== null) {
                const keyOf = replaceKeyOf;
                const keep = replaceKeys;
                const stored = store(table);
                for (let i = stored.length - 1; i >= 0; i--) if (keep.has(keyOf(stored[i]))) stored.splice(i, 1);
            }
            if (verb === 'insert') {
                for (const r of rows) {
                    const e = checkColumns(table, Object.keys(r));
                    if (e) return { data: null, error: e };
                }
                const staged = [...all];
                const written: Row[] = [];
                for (const r of rows) {
                    const next: Row = {};
                    for (const c of COLUMNS[table] ?? []) next[c] = null;
                    Object.assign(next, r);
                    if (nil(next.id) && (table === 'comms_moves' || table === 'comms_net_calls')) next.id = fakeUuid(table === 'comms_moves' ? 'a0e0' : 'ca11');
                    if (nil(next.id) && table === 'comms_nets') next.id = fakeUuid('c0e0');
                    if (nil(next.id) && table === 'comms_log') next.id = fakeUuid('109e');
                    if (nil(next.id) && table === 'comms_log_sessions') next.id = fakeUuid('5e55');
                    if (table === 'comms_log' && nil(next.at)) next.at = new Date().toISOString();
                    if (table === 'comms_log_sessions' && nil(next.opened_at)) next.opened_at = new Date().toISOString();
                    if (table === 'comms_log_sessions' && nil(next.last_line_at)) next.last_line_at = new Date().toISOString();
                    if (table === 'comms_nets' && nil(next.discord_channel_ours)) next.discord_channel_ours = false;
                    if (nil(next.id) && (table === 'notifications' || table === 'sweep_actions')) next.id = ++serial;
                    if (nil(next.created_at) && COLUMNS[table]?.has('created_at')) next.created_at = new Date().toISOString();
                    if (table === 'comms_moves' && nil(next.state)) next.state = 'open';
                    if (table === 'notifications' && nil(next.read)) next.read = false;
                    const v = violation(table, next, staged);
                    if (v) return { data: null, error: v };
                    staged.push(next);
                    written.push(next);
                }
                all.push(...written);
                return returning ? shape(written) : { data: null, error: null };
            }

            const matched = all.filter(matches);
            if (verb === 'update') {
                const e = checkColumns(table, Object.keys(patch ?? {}));
                if (e) return { data: null, error: e };
                const nexts = matched.map(r => ({ r, next: { ...r, ...(patch ?? {}) } }));
                for (const { r, next } of nexts) {
                    const others = all.filter(o => o !== r && !matched.includes(o)).concat(nexts.filter(n => n.r !== r).map(n => n.next));
                    const v = violation(table, next, others);
                    if (v) return { data: null, error: v };
                }
                for (const { r, next } of nexts) Object.assign(r, next);
                return returning ? shape(matched) : { data: null, error: null };
            }
            if (verb === 'delete') {
                db.tables[table] = all.filter(r => !matched.includes(r));
                return returning ? shape(matched) : { data: null, count: matched.length, error: null };
            }

            let out = [...matched];
            for (const o of [...orders].reverse()) {
                out = out.sort((a, b) => {
                    const x = a[o.col]; const y = b[o.col];
                    if (nil(x) && nil(y)) return 0;
                    if (nil(x)) return 1;
                    if (nil(y)) return -1;
                    const c = cmp(table, o.col, x, y);
                    return o.asc ? c : -c;
                });
            }
            const total = out.length;
            if (head) return { data: null, count: total, error: null };
            if (range !== null) out = out.slice(range[0], range[1] + 1);
            if (limit !== null) out = out.slice(0, limit);
            out = out.slice(0, db.maxRows);
            const shaped = shape(out);
            return shaped.error ? shaped : { data: shaped.data, count: wantCount ? total : null, error: null };
        };

        const settle = () => {
            const r = run();
            if (single === null || r.error) return single === null ? r : { data: null, error: r.error };
            const list = Array.isArray(r.data) ? r.data : [];
            if (single === 'one' && list.length !== 1) return { data: null, error: err('PGRST116', 'not exactly one row') };
            if (single === 'maybe' && list.length > 1) return { data: null, error: err('PGRST116', 'more than one row') };
            return { data: list[0] ?? null, error: null };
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
            update(p: Row) { verb = 'update'; patch = { ...p }; return b; },
            delete(opts?: { count?: string }) { verb = 'delete'; wantCount = !!opts?.count; return b; },
            eq(col: string, v: unknown) { filters.push(['eq', col, v]); return b; },
            neq(col: string, v: unknown) { filters.push(['neq', col, v]); return b; },
            in(col: string, v: unknown[]) { filters.push(['in', col, v]); return b; },
            is(col: string, v: unknown) {
                // The users reads narrow their holdings embed to the open rows; this fake embeds no holdings.
                if (table === 'users' && col === 'holdings.ended_at' && v === null) return b;
                filters.push(['is', col, v]);
                return b;
            },
            // `.not(col, 'is', null)` only: anything else is not modelled.
            not(col: string, op: string, v: unknown) {
                if (op !== 'is' || v !== null) throw new Error(`voice fake: not(${col}, ${op}) is not modelled`);
                filters.push(['notnull', col, null]);
                return b;
            },
            gt(col: string, v: unknown) { filters.push(['gt', col, v]); return b; },
            like(col: string, v: string) { filters.push(['like', col, v]); return b; },
            upsert(r: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
                if (!opts?.onConflict) throw new Error('voice fake: an upsert names its conflict columns');
                verb = 'insert';
                const keys = opts.onConflict.split(',').map(k => k.trim());
                const keyOf = (x: Row) => keys.map(k => String(norm(table, k, x[k]))).join('|');
                const list = (Array.isArray(r) ? r : [r]).map(x => ({ ...x }));
                if (opts.ignoreDuplicates) {
                    const seen = new Set(store(table).map(keyOf));
                    rows = list.filter((x) => { const k = keyOf(x); if (seen.has(k)) return false; seen.add(k); return true; });
                } else {
                    // A merge: the rows it names replace the stored rows with the same key (PostgREST's on-conflict update).
                    rows = list;
                    replaceKeys = new Set(list.map(keyOf));
                    replaceKeyOf = keyOf;
                }
                return b;
            },
            gte(col: string, v: unknown) { filters.push(['gte', col, v]); return b; },
            lt(col: string, v: unknown) { filters.push(['lt', col, v]); return b; },
            lte(col: string, v: unknown) { filters.push(['lte', col, v]); return b; },
            or(s: string) { ors.push(parseOr(s)); return b; },
            order(col: string, opts?: { ascending?: boolean }) { orders.push({ col, asc: opts?.ascending !== false }); return b; },
            limit(n: number) { limit = n; return b; },
            range(from: number, to: number) { range = [from, to]; return b; },
            single() { single = 'one'; return b; },
            maybeSingle() { single = 'maybe'; return b; },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: DbError | null }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(settle())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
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

// ── Seeding helpers ────────────────────────────────────────────────────────────────────────────────

/** The four system roles of an org, in getSystemRoles' order (Client, Member, Dispatcher, Admin). */
export const systemRoles = (organizationId: string, firstId: number): Row[] =>
    ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: firstId + i, organization_id: organizationId, name, is_system: true }));

export interface MemberSeed {
    id: number;
    org: string;
    roleId: number;
    perms: string[];
    unitId?: number | null;
    deleted?: boolean;
    name?: string;
    clearance?: number;
    markers?: number[];
}

/** A users row plus its grants (and clearance) for the role embed. */
export function member(db: FakeVoiceDb, s: MemberSeed): Row {
    db.grants.set(`${s.org}:${s.id}`, s.perms);
    if (s.clearance !== undefined || s.markers !== undefined) db.clearance.set(`${s.org}:${s.id}`, { level: s.clearance, markers: s.markers });
    return {
        id: s.id, organization_id: s.org, unit_id: s.unitId ?? null, role_id: s.roleId,
        name: s.name ?? `Member ${s.id}`, display_name: null,
        discord_id: `2000000000000000${String(s.id).padStart(2, '0')}`,
        deleted_at: s.deleted ? '2026-09-01T00:00:00Z' : null, voice_channel_name: null,
    };
}

// The member record read (lib/db/memberRecord.ts), the profile writers (lib/db/memberProfiles.ts)
// and the departure (lib/db/users.ts deleteUser / deleteSelf). It EVALUATES each query over fixture
// rows rather than echoing them, so a test asserts what the database would answer. What it models,
// because the code under test relies on it.
//
//   - COLUMNS: every table has a column list (the unified position view and release_notices by
//     hand). A select, filter or order naming a column the table does not have answers 42703; a
//     wildcard answers 42501; an embed of a relation the fake does not know answers PGRST200.
//   - EMBEDS: `alias:relation!hint(cols)`. A filter on `alias.col` filters only that embed's
//     rows; with `!inner` a parent row survives only when its filtered embed is non-empty;
//     `.is(alias, null)` keeps a parent only when its filtered embed is EMPTY (the marker
//     anti-join, proven live). A filter naming an alias the select does not carry answers
//     PGRST108. An embed may be filtered on a column it does not select (PostgREST accepts that
//     and projects nothing).
//   - `.or()` strings are parsed and evaluated as PostgREST logic trees: leaves `col.[not.]op.value`
//     with is / eq / neq / lt / lte / gt / gte / like / ilike (`*` is any run), nested `and(…)` /
//     `or(…)` / `not.and(…)` / `not.or(…)`, under SQL's three-valued logic: a comparison with NULL is
//     unknown, `not` of unknown is unknown, and only a TRUE row is kept (so a bare `not.ilike` drops
//     a NULL, as Postgres does). A column the table lacks answers 42703. Separate `.or()` calls AND
//     together. `.or(tree, { referencedTable: alias })` filters that embed's rows (PostgREST's
//     `alias.or=`), never the parent's.
//   - COLUMN ALIASES (`at:created_at`) and COMPUTED FIELDS: `operations.operation_ran_at` (012's
//     function, COALESCE(active_start_time, scheduled_start, active_end_time, created_at)) is
//     selectable, filterable and orderable like a column, as PostgREST treats a computed field.
//   - TIMESTAMPS compare as timestamptz (to the microsecond, any offset), not as text, when both
//     sides are timestamps; a date literal the calendar lacks (2026-02-30) in a filter answers 22008.
//   - ROW CAP: every row-returning read is cut at `maxRows` (1,000) below whatever `limit` asked.
//     `{ count: 'exact', head: true }` counts every matching row and returns no data; `{ count: 'exact' }` on a read of rows
//     answers the rows AND that count (every matching row, before the limit), as PostgREST's Content-Range does.
//   - An embed's own `order` and `limit` (`{ referencedTable: alias }`) order and cut that embed's rows in each parent row,
//     never the parent's; a relation on a composite key (028's hr_onboarding_ticks_track_fkey: org and track) joins on
//     every column of it.
//   - `maybeSingle()` refuses more than one row (PGRST116).
//   - member_profiles: 012's CHECK (callsign 2–24 + the pattern, intro 1–160, week_days 1–16383,
//     week_note 1–40) answers 23514; the primary key (user_id) and the org's case-insensitive
//     callsign index answer 23505 NAMING the index; a user_id with no users row answers 23503.
//   - `fail[table]` makes every request on that table resolve that error; an int4 id past its range
//     answers 22003 (users), as Postgres does.
// Every request lands in `requests`; every write in `writes`.

import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';
import { CALLSIGN_MAX, CALLSIGN_MIN, CALLSIGN_RE, INTRO_MAX, WEEK_DAYS_MAX, WEEK_NOTE_MAX } from '../../lib/memberProfile';

export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string; details?: string }

export interface Recorded {
    table: string;
    verb: 'select' | 'insert' | 'update' | 'delete';
    select: string;
    head: boolean;
    calls: Array<[string, ...unknown[]]>;
    orders: Array<{ col: string; ascending: boolean }>;
    limit: number | null;
    /** `{ count: 'exact' }` on a read of rows (the count rides the rows). */
    count?: boolean;
    /** An embed's own orders and limit, by alias (`{ referencedTable }`). */
    embedOrders?: Record<string, Array<{ col: string; ascending: boolean }>>;
    embedLimits?: Record<string, number>;
    /** PostgREST's range offset (exact reads page by it). */
    offset?: number;
    patch: Row | Row[] | null;
}

const set = (s: string) => new Set(s.split(',').map((c) => c.trim()).filter(Boolean));
const exportCols = (t: string) => {
    const list = EXPORT_COLUMNS[t];
    if (!list) throw new Error(`EXPORT_COLUMNS has no entry for ${t}`);
    return set(list);
};

const COLUMNS: Record<string, Set<string>> = {
    users: exportCols('users'),
    // The member's own reputation is summed over their awards (lib/db/memberRecord.ts readOwnReputation).
    user_commendations: exportCols('user_commendations'),
    member_record_events: exportCols('member_record_events'),
    member_profiles: exportCols('member_profiles'),
    request_responders: exportCols('request_responders'),
    service_requests: exportCols('service_requests'),
    operations: exportCols('operations'),
    operation_participants: exportCols('operation_participants'),
    operation_limiting_markers: exportCols('operation_limiting_markers'),
    // The deputy leg of the full-verdict legs (lib/db/memberRecord.ts operationFullLegs).
    operation_grants: exportCols('operation_grants'),
    clearance_history: exportCols('clearance_history'),
    security_clearances: exportCols('security_clearances'),
    roles: exportCols('roles'),
    ranks: exportCols('ranks'),
    units: exportCols('units'),
    personnel_positions: exportCols('personnel_positions'),
    // deleteUser anonymises the member's applications and records the deletion on their bans.
    hr_applications: exportCols('hr_applications'),
    organization_bans: set('id, organization_id, user_id, discord_id, reason, expires_at, banned_at, banned_by, lifted_at, lifted_by, lift_reason, subject_deleted_at'),
    rank_mappings: exportCols('rank_mappings'),
    user_presence: set('user_id, organization_id, last_active_at, avatar_refreshed_at'),
    user_hr_position_history: exportCols('user_hr_position_history'),
    user_position_history_unified: set('kind, id, organization_id, user_id, position_id, position_name, position_description, position_icon, started_at, ended_at, end_reason'),
    release_notices: set('action_id, action_source, audience_permission, body, created_at, id, key, link, link_label, module, organization_id, priority, title, version'),
    organizations: set('id, features, name, slug'),
    // deleteUser forgets the member's notification settings (040's three tables; never exported, so set by hand).
    notification_preferences: set('organization_id, user_id, push_work, push_about_me, push_ops_duty, push_org_business, push_trade, discord_work, discord_about_me, discord_ops_duty, discord_org_business, discord_trade, quiet_start, quiet_end, discord_dm_channel_id, discord_failed_at, updated_at'),
    notification_push_holds: set('id, organization_id, user_id, notification_id, held_at'),
    notification_digest_subscriptions: set('organization_id, user_id, state, stopped_reason, email_ciphertext, email_hmac, confirm_token_hash, confirm_expires_at, confirm_sent_at, confirm_sends, confirm_sends_since, unsubscribe_token_hash, mail_tag, claimed_at, last_sent_at, last_failed_at, created_at, updated_at'),
    // Legal review: deleteUser drops every push device and relabels the name on the member's sent messages (neither
    // table is exported, so set by hand from the schema).
    push_subscriptions: set('id, user_id, endpoint, p256dh, auth, user_agent, created_at, last_used_at, subscription'),
    diplomatic_messages: set('id, organization_id, partner_org_id, conversation_id, sender_org_id, sender_user_id, sender_display_name, content, is_read, created_at'),
    // The record's onboarding track (the member and their sponsor).
    hr_onboarding_tracks: exportCols('hr_onboarding_tracks'),
    hr_onboarding_checklist_items: exportCols('hr_onboarding_checklist_items'),
    hr_onboarding_ticks: exportCols('hr_onboarding_ticks'),
    // A clearance writer's record reads whether a clearance grant is owed (an open `clearance_grant` row).
    notifications: exportCols('notifications'),
};

/**
 * Computed fields, per table: a function of the row, as PostgREST exposes a `f(tbl)` function. Only
 * what migrations define: 012's `operation_ran_at(operations)`.
 */
const COMPUTED: Record<string, Record<string, (r: Row) => unknown>> = {
    operations: {
        operation_ran_at: (r) => r.active_start_time ?? r.scheduled_start ?? r.active_end_time ?? r.created_at,
    },
};
const hasCol = (table: string, col: string): boolean => !!COLUMNS[table]?.has(col) || !!COMPUTED[table]?.[col];
const valueOf = (table: string, r: Row, col: string): unknown => {
    const f = COMPUTED[table]?.[col];
    return f ? f(r) : r[col];
};

interface Relation { table: string; parentCol: string; childCol: string; many: boolean; also?: Array<[parentCol: string, childCol: string]> }
/** `${parent}:${relation}:${fk hint}` — the relations the Lane A reads embed. */
const RELATIONS: Record<string, Relation> = {
    'member_record_events:users:member_record_events_actor_user_id_fkey': { table: 'users', parentCol: 'actor_user_id', childCol: 'id', many: false },
    'request_responders:service_requests:': { table: 'service_requests', parentCol: 'request_id', childCol: 'id', many: false },
    'service_requests:request_responders:': { table: 'request_responders', parentCol: 'id', childCol: 'request_id', many: true },
    'operations:operation_participants:': { table: 'operation_participants', parentCol: 'id', childCol: 'operation_id', many: true },
    'operations:operation_limiting_markers:': { table: 'operation_limiting_markers', parentCol: 'id', childCol: 'operation_id', many: true },
    'operations:operation_grants:': { table: 'operation_grants', parentCol: 'id', childCol: 'operation_id', many: true },
    'clearance_history:users:clearance_history_admin_id_fkey': { table: 'users', parentCol: 'admin_id', childCol: 'id', many: false },
    'clearance_history:security_clearances:clearance_history_old_level_id_fkey': { table: 'security_clearances', parentCol: 'old_level_id', childCol: 'id', many: false },
    'clearance_history:security_clearances:clearance_history_new_level_id_fkey': { table: 'security_clearances', parentCol: 'new_level_id', childCol: 'id', many: false },
    // A holding's position (the record's history read; 028 SET NULL leaves it unlinked).
    'user_hr_position_history:personnel_positions:': { table: 'personnel_positions', parentCol: 'position_id', childCol: 'id', many: false },
    // The history page's subject read keeps the detail select's `role:roles!inner` (a member holding no role is no member any
    // read returns), on users.role_id alone, as PostgREST joins it.
    'users:roles:': { table: 'roles', parentCol: 'role_id', childCol: 'id', many: false },
    // The record's onboarding read: a track's ticks on 028's composite key (organization_id, track_id).
    'hr_onboarding_tracks:hr_onboarding_ticks:hr_onboarding_ticks_track_fkey': {
        table: 'hr_onboarding_ticks', parentCol: 'id', childCol: 'track_id', many: true, also: [['organization_id', 'organization_id']],
    },
};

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

interface EmbedSpec { key: string; rel: Relation; inner: boolean; spec: SelectSpec }
/** `columns[i].key` is the name on the wire (the alias, else the column); `col` is what is read. */
interface SelectSpec { table: string; columns: Array<{ key: string; col: string }>; embeds: EmbedSpec[] }

function parseSelect(select: string, table: string): SelectSpec | PgError {
    const cols = COLUMNS[table];
    if (!cols) return { code: 'PGRST205', message: `table ${table} not modelled` };
    const spec: SelectSpec = { table, columns: [], embeds: [] };
    for (const item of splitTop(select.replace(/\s+/g, ' '))) {
        if (item.includes('*')) return { code: '42501', message: 'wildcard select (Rule 1)' };
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)(?:!([A-Za-z_]\w*))?(?:\((.*)\))?$/s.exec(item);
        if (!m) return { code: 'PGRST100', message: `unparseable select item ${item}` };
        const [, alias, name, hint, innerSel] = m;
        if (innerSel === undefined) {
            if (!hasCol(table, name)) return { code: '42703', message: `column ${table}.${name} does not exist` };
            spec.columns.push({ key: alias ?? name, col: name });
            continue;
        }
        const inner = hint === 'inner';
        const rel = RELATIONS[`${table}:${name}:${inner ? '' : (hint ?? '')}`];
        if (!rel) return { code: 'PGRST200', message: `no relationship ${table} → ${name}${hint ? `!${hint}` : ''}` };
        const child = parseSelect(innerSel, rel.table);
        if ('code' in child) return child;
        spec.embeds.push({ key: alias ?? name, rel, inner, spec: child });
    }
    return spec;
}

const isNullish = (v: unknown) => v === null || v === undefined;

/** A timestamptz literal as Postgres reads one: date, time (µs), and an offset. */
const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)$/;
const isCalendarDay = (y: number, mo: number, d: number): boolean => {
    const t = new Date(Date.UTC(y, mo - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
};
/** Microseconds since the epoch, or null when the string is not a real timestamp with an offset. */
function timestampMicros(s: string): number | null {
    const m = TIMESTAMP_RE.exec(s);
    if (!m) return null;
    const [, y, mo, d, h, mi, sec = '00', frac = '', zone] = m;
    if (!isCalendarDay(Number(y), Number(mo), Number(d)) || Number(h) > 23 || Number(mi) > 59 || Number(sec) > 59) return null;
    const offset = zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(3).replace(':', '') || '00'}`;
    const wholeSeconds = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}${offset}`);
    if (Number.isNaN(wholeSeconds)) return null;
    // Postgres keeps microseconds; digits past the sixth are dropped here (they round there).
    return wholeSeconds * 1000 + Number(`${frac}000000`.slice(0, 6));
}
/** A filter value shaped like a date that the calendar (or the clock) lacks: Postgres answers 22008. */
function impossibleDateLiteral(val: string): boolean {
    const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(val);
    if (!day) return false;
    if (!isCalendarDay(Number(day[1]), Number(day[2]), Number(day[3]))) return true;
    return TIMESTAMP_RE.test(val) && timestampMicros(val) === null;
}

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
    const as = String(a);
    const bs = String(b);
    // Two timestamps compare as timestamptz (Postgres), never as text.
    const ta = timestampMicros(as);
    const tb = ta === null ? null : timestampMicros(bs);
    if (ta !== null && tb !== null) return ta - tb;
    return as < bs ? -1 : as > bs ? 1 : 0;
}

type Pred = (r: Row) => boolean;
/** SQL's three-valued answer: null is UNKNOWN (a comparison with NULL). */
type Tri = boolean | null;
type TriPred = (r: Row) => Tri;
const triAnd = (vs: Tri[]): Tri => (vs.includes(false) ? false : vs.includes(null) ? null : true);
const triOr = (vs: Tri[]): Tri => (vs.includes(true) ? true : vs.includes(null) ? null : false);
const triNot = (v: Tri): Tri => (v === null ? null : !v);
const isPgError = (x: unknown): x is PgError => typeof x === 'object' && x !== null && 'code' in x;

/** A LIKE / ILIKE pattern as PostgREST passes it: `*` (and `%`) is any run, `_` one character. */
function likeRegex(pattern: string, caseless: boolean): RegExp {
    const body = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[*%]/g, '.*').replace(/_/g, '.');
    return new RegExp(`^${body}$`, caseless ? 'is' : 's');
}

/** One PostgREST logic-tree node over `table`'s columns: a leaf, or a (not.)and / (not.)or of nodes. */
function logicNode(expr: string, table: string): TriPred | PgError {
    const e = expr.trim();
    const tree = /^(not\.)?(and|or)\((.*)\)$/s.exec(e);
    if (tree) {
        const [, neg, op, inner] = tree;
        const kids = splitTop(inner).map((a) => logicNode(a, table));
        const bad = kids.find(isPgError);
        if (bad) return bad;
        const preds = kids as TriPred[];
        const node: TriPred = op === 'and' ? (r) => triAnd(preds.map((p) => p(r))) : (r) => triOr(preds.map((p) => p(r)));
        return neg ? (r) => triNot(node(r)) : node;
    }
    const m = /^([A-Za-z_]\w*)\.(not\.)?(is|eq|neq|lt|lte|gt|gte|like|ilike)\.(.+)$/s.exec(e);
    if (!m) return { code: 'PGRST100', message: `unparseable logic tree node ${expr}` };
    const [, col, neg, op, rawVal] = m;
    if (!hasCol(table, col)) return { code: '42703', message: `column ${col} does not exist` };
    const val = rawVal.replace(/^"|"$/g, '');
    const get = (r: Row) => valueOf(table, r, col);
    if (op === 'is') {
        if (val !== 'null') return { code: 'PGRST100', message: 'is.<non-null> not modelled' };
        return neg ? (r) => !isNullish(get(r)) : (r) => isNullish(get(r));
    }
    if (impossibleDateLiteral(val)) return { code: '22008', message: `date/time field value out of range: "${val}"` };
    let leaf: TriPred;
    if (op === 'like' || op === 'ilike') {
        const re = likeRegex(val, op === 'ilike');
        leaf = (r) => { const v = get(r); return isNullish(v) ? null : re.test(String(v)); };
    } else {
        leaf = (r) => {
            const v = get(r);
            if (isNullish(v)) return null; // NULL compares to nothing: unknown
            const c = compare(v, /^-?\d+$/.test(val) ? Number(val) : val);
            return op === 'eq' ? c === 0 : op === 'neq' ? c !== 0 : op === 'lt' ? c < 0 : op === 'lte' ? c <= 0 : op === 'gt' ? c > 0 : c >= 0;
        };
    }
    return neg ? (r) => triNot(leaf(r)) : leaf;
}

/** A `.or()` string: its top-level arms OR together, and only a TRUE row is kept. */
function orArms(filters: string, table: string): Pred | PgError {
    const arms = splitTop(filters).map((a) => logicNode(a, table));
    const bad = arms.find(isPgError);
    if (bad) return bad;
    const preds = arms as TriPred[];
    return (r) => triOr(preds.map((p) => p(r))) === true;
}

export interface RecordDbState {
    tables: Record<string, Row[]>;
    /**
     * Rows the users table answers for the member-record select (USER_SELECT_QUERY): the raw
     * toUser input, embeds included. Matched on id / organization_id / deleted_at.
     */
    fullUserRows: Row[];
    fullUserSelect: string;
    maxRows: number;
    fail: Record<string, PgError | undefined>;
    requests: Recorded[];
    writes: Recorded[];
}

const CALLSIGN_INDEX = 'member_profiles_org_callsign_key';

function profileCheck(r: Row): boolean {
    const len = (v: unknown) => Array.from(String(v)).length;
    const cs = r.callsign;
    if (!isNullish(cs) && !(len(cs) >= CALLSIGN_MIN && len(cs) <= CALLSIGN_MAX && CALLSIGN_RE.test(String(cs)))) return false;
    if (!isNullish(r.intro) && !(len(r.intro) >= 1 && len(r.intro) <= INTRO_MAX)) return false;
    if (!isNullish(r.week_days) && !(typeof r.week_days === 'number' && r.week_days >= 1 && r.week_days <= WEEK_DAYS_MAX)) return false;
    if (!isNullish(r.week_note) && !(len(r.week_note) >= 1 && len(r.week_note) <= WEEK_NOTE_MAX)) return false;
    return true;
}

/** A select's top-level items, by the name PostgREST answers each under (an embed's alias, a column's name). */
function topLevelNames(select: string): Set<string> {
    const out = new Set<string>();
    let depth = 0;
    let cur = '';
    const push = () => {
        const t = cur.trim();
        cur = '';
        if (!t) return;
        const head = t.includes('(') ? t.slice(0, t.indexOf('(')) : t;
        out.add((head.includes(':') ? head.split(':')[0] : head.split('!')[0]).trim());
    };
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { push(); continue; }
        cur += ch;
    }
    push();
    return out;
}

export function makeRecordDb(opts: { maxRows?: number } = {}) {
    const state: RecordDbState = {
        tables: {},
        fullUserRows: [],
        fullUserSelect: '',
        maxRows: opts.maxRows ?? 1000,
        fail: {},
        requests: [],
        writes: [],
    };
    const rowsOf = (t: string): Row[] => (state.tables[t] ??= []);

    /** Parent filters, embed filters, anti-joins and inner joins, per the calls. */
    function applyFilters(req: Recorded, spec: SelectSpec | null, cols: Set<string>, rows: Row[]):
        { rows: Row[]; embedRows: Map<Row, Map<string, Row[]>> } | PgError {
        const embedKeys = new Map((spec?.embeds ?? []).map((e) => [e.key, e]));
        const parentPreds: Pred[] = [];
        const embedPreds = new Map<string, Pred[]>();
        const embedIsNull = new Set<string>();
        for (const [method, ...args] of req.calls) {
            const col = String(args[0]);
            const dot = col.indexOf('.');
            const pointsAtEmbed = dot > 0 || (method === 'is' && embedKeys.has(col));
            const referenced = method === 'or' ? (args[1] as { referencedTable?: string } | undefined)?.referencedTable : undefined;
            if (referenced !== undefined) {
                // `alias.or=(…)`: the tree filters that embed's rows, never the parent's.
                const embed = embedKeys.get(referenced);
                if (!embed) return { code: 'PGRST108', message: `'${referenced}' is not an embedded resource in this request` };
                const pred = orArms(String(args[0]), embed.rel.table);
                if (isPgError(pred)) return pred;
                const list = embedPreds.get(referenced) ?? [];
                list.push(pred);
                embedPreds.set(referenced, list);
                continue;
            }
            if (method !== 'or' && pointsAtEmbed) {
                const key = dot > 0 ? col.slice(0, dot) : col;
                const embed = embedKeys.get(key);
                if (!embed) return { code: 'PGRST108', message: `'${key}' is not an embedded resource in this request` };
                if (dot < 0) {
                    if (args[1] !== null) return { code: 'PGRST100', message: 'embed=is.<non-null> not modelled' };
                    embedIsNull.add(key);
                    continue;
                }
                const ecol = col.slice(dot + 1);
                if (!COLUMNS[embed.rel.table].has(ecol)) return { code: '42703', message: `column ${embed.rel.table}.${ecol} does not exist` };
                const list = embedPreds.get(key) ?? [];
                if (method === 'eq') list.push((r) => String(r[ecol]) === String(args[1]));
                else if (method === 'not' && args[1] === 'in') {
                    const m = /^\((.*)\)$/s.exec(String(args[2]));
                    if (!m) return { code: 'PGRST100', message: 'failed to parse filter' };
                    const ids = m[1].split(',').map((x) => x.trim());
                    if (ids.some((x) => !/^-?\d+$/.test(x))) return { code: '22P02', message: 'invalid input syntax for type integer' };
                    const held = new Set(ids.map(Number));
                    list.push((r) => !held.has(Number(r[ecol])));
                } else if (method === 'is') {
                    // `holdings.ended_at=is.null` (the open holdings only).
                    list.push((r) => (args[1] === null ? isNullish(r[ecol]) : r[ecol] === args[1]));
                } else return { code: 'PGRST100', message: `embedded ${method} not modelled` };
                embedPreds.set(key, list);
                continue;
            }
            if (method === 'or') {
                const pred = orArms(String(args[0]), req.table);
                if (isPgError(pred)) return pred;
                parentPreds.push(pred);
                continue;
            }
            if (!cols.has(col) && !COMPUTED[req.table]?.[col]) return { code: '42703', message: `column ${req.table}.${col} does not exist` };
            const v = args[1];
            const get = (r: Row) => valueOf(req.table, r, col);
            switch (method) {
                case 'eq': parentPreds.push((r) => !isNullish(get(r)) && String(get(r)) === String(v)); break;
                case 'neq': parentPreds.push((r) => !isNullish(get(r)) && String(get(r)) !== String(v)); break;
                case 'gt': parentPreds.push((r) => !isNullish(get(r)) && compare(get(r), v) > 0); break;
                case 'gte': parentPreds.push((r) => !isNullish(get(r)) && compare(get(r), v) >= 0); break;
                case 'lt': parentPreds.push((r) => !isNullish(get(r)) && compare(get(r), v) < 0); break;
                case 'lte': parentPreds.push((r) => !isNullish(get(r)) && compare(get(r), v) <= 0); break;
                case 'in': parentPreds.push((r) => Array.isArray(v) && v.map(String).includes(String(get(r)))); break;
                case 'is': parentPreds.push((r) => (v === null ? isNullish(get(r)) : get(r) === v)); break;
                case 'not':
                    if (args[1] === 'is' && args[2] === null) { parentPreds.push((r) => !isNullish(get(r))); break; }
                    return { code: 'PGRST100', message: `not.${String(args[1])} not modelled` };
                default: return { code: 'PGRST100', message: `filter ${method} not modelled` };
            }
        }
        const embedRows = new Map<Row, Map<string, Row[]>>();
        const out: Row[] = [];
        for (const r of rows) {
            if (!parentPreds.every((p) => p(r))) continue;
            const per = new Map<string, Row[]>();
            let keep = true;
            for (const e of spec?.embeds ?? []) {
                const children = rowsOf(e.rel.table).filter((c) => [[e.rel.parentCol, e.rel.childCol], ...(e.rel.also ?? [])]
                    .every(([pc, cc]) => !isNullish(r[pc]) && String(c[cc]) === String(r[pc])));
                const preds = embedPreds.get(e.key) ?? [];
                const filtered = children.filter((c) => preds.every((p) => p(c)));
                per.set(e.key, filtered);
                if (e.inner && filtered.length === 0) keep = false;
                if (embedIsNull.has(e.key) && filtered.length > 0) keep = false;
            }
            if (!keep) continue;
            embedRows.set(r, per);
            out.push(r);
        }
        return { rows: out, embedRows };
    }

    function project(spec: SelectSpec, r: Row, per: Map<string, Row[]> | undefined): Row {
        const o: Row = {};
        for (const c of spec.columns) o[c.key] = valueOf(spec.table, r, c.col) ?? null;
        for (const e of spec.embeds) {
            const kids = per?.get(e.key) ?? [];
            const shaped = kids.map((k) => project(e.spec, k, undefined));
            o[e.key] = e.rel.many ? shaped : (shaped[0] ?? null);
        }
        return o;
    }

    function execSelect(req: Recorded): { data: unknown; error: PgError | null; count?: number | null } {
        const err = state.fail[req.table];
        if (err) return { data: null, error: err };
        // users.id is int4: Postgres refuses a literal past its range rather than matching nothing.
        if (req.table === 'users' && req.calls.some(([m, c, v]) => m === 'eq' && c === 'id' && typeof v === 'number' && v > 2147483647)) {
            return { data: null, error: { code: '22003', message: 'value is out of range for type integer' } };
        }
        // The record's subject select is its viewer's (lib/db/users.ts recordPlanFor): the full select less some of its
        // columns. Any select naming the record's conduct embed reads these rows, each cut to the items that select names.
        const recordPlan = state.fullUserSelect !== '' && req.table === 'users' && req.select !== state.fullUserSelect && req.select.includes('conductRecord:conduct_records');
        if (req.table === 'users' && (req.select === state.fullUserSelect || recordPlan) && state.fullUserSelect !== '') {
            // `holdings.ended_at=is.null` narrows each member's holdings embed to the open rows (never the members).
            const isOpenOnly = ([m, c, v]: Recorded['calls'][number]) => m === 'is' && c === 'holdings.ended_at' && v === null;
            const openOnly = req.calls.some(isOpenOnly);
            const f = applyFilters({ ...req, calls: req.calls.filter((c) => !isOpenOnly(c)) }, null, COLUMNS.users, state.fullUserRows);
            if ('code' in f) return { data: null, error: f };
            const named = recordPlan ? topLevelNames(req.select) : null;
            const cut = (r: Row): Row => (named ? Object.fromEntries(Object.entries(r).filter(([k]) => named.has(k))) : r);
            return {
                data: f.rows.slice(0, Math.min(req.limit ?? Infinity, state.maxRows)).map((r) => cut(openOnly && Array.isArray(r.holdings)
                    ? { ...r, holdings: (r.holdings as Row[]).filter((x) => isNullish(x.ended_at)) }
                    : { ...r })),
                error: null,
            };
        }
        const spec = parseSelect(req.select, req.table);
        if ('code' in spec) return { data: null, error: spec };
        const cols = COLUMNS[req.table];
        for (const o of req.orders) if (!hasCol(req.table, o.col)) return { data: null, error: { code: '42703', message: `column ${o.col} does not exist` } };
        const f = applyFilters(req, spec, cols, rowsOf(req.table));
        if ('code' in f) return { data: null, error: f };
        if (req.head) return { data: null, error: null, count: f.rows.length };
        const count = req.count ? f.rows.length : undefined;
        for (const [alias, orders] of Object.entries(req.embedOrders ?? {})) {
            const embed = spec.embeds.find((e) => e.key === alias);
            if (!embed) return { data: null, error: { code: 'PGRST108', message: `'${alias}' is not an embedded resource in this request` } };
            for (const eo of orders) if (!hasCol(embed.rel.table, eo.col)) return { data: null, error: { code: '42703', message: `column ${embed.rel.table}.${eo.col} does not exist` } };
        }
        for (const alias of Object.keys(req.embedLimits ?? {})) {
            if (!spec.embeds.some((e) => e.key === alias)) return { data: null, error: { code: 'PGRST108', message: `'${alias}' is not an embedded resource in this request` } };
        }
        // An embed's own order and limit order and cut its rows in each parent row.
        for (const per of f.embedRows.values()) {
            for (const [alias, kids] of per) {
                const orders = req.embedOrders?.[alias] ?? [];
                const embed = spec.embeds.find((e) => e.key === alias);
                const sorted = orders.length === 0 || !embed ? kids : [...kids].sort((a, b) => {
                    for (const o of orders) {
                        const c = compare(valueOf(embed.rel.table, a, o.col), valueOf(embed.rel.table, b, o.col));
                        if (c !== 0) return o.ascending ? c : -c;
                    }
                    return 0;
                });
                per.set(alias, sorted.slice(0, Math.min(req.embedLimits?.[alias] ?? Infinity, state.maxRows)));
            }
        }
        let rows = [...f.rows];
        if (req.orders.length > 0) {
            rows.sort((a, b) => {
                for (const o of req.orders) {
                    const c = compare(valueOf(req.table, a, o.col), valueOf(req.table, b, o.col));
                    if (c !== 0) return o.ascending ? c : -c;
                }
                return 0;
            });
        } else {
            rows.sort((a, b) => compare(a.id ?? a.user_id, b.id ?? b.user_id));
        }
        rows = rows.slice(req.offset ?? 0, (req.offset ?? 0) + Math.min(req.limit ?? Infinity, state.maxRows));
        return { data: rows.map((r) => project(spec, r, f.embedRows.get(r))), error: null, ...(count === undefined ? {} : { count }) };
    }

    function checkColumns(table: string, row: Row): PgError | null {
        const cols = COLUMNS[table];
        if (!cols) return { code: 'PGRST205', message: `table ${table} not modelled` };
        for (const k of Object.keys(row)) if (!cols.has(k)) return { code: '42703', message: `column ${table}.${k} does not exist` };
        return null;
    }

    function profileConstraints(candidate: Row, others: Row[]): PgError | null {
        if (!profileCheck(candidate)) return { code: '23514', message: 'new row for relation "member_profiles" violates check constraint "member_profiles_shape"' };
        const cs = candidate.callsign;
        if (!isNullish(cs) && others.some((o) => o.organization_id === candidate.organization_id && !isNullish(o.callsign)
            && String(o.callsign).toLowerCase() === String(cs).toLowerCase())) {
            return { code: '23505', message: `duplicate key value violates unique constraint "${CALLSIGN_INDEX}"`, details: 'Key (organization_id, lower(callsign)) already exists.' };
        }
        return null;
    }

    function execWrite(req: Recorded): { data: unknown; error: PgError | null } {
        state.writes.push(req);
        const err = state.fail[req.table];
        if (err) return { data: null, error: err };
        const table = rowsOf(req.table);
        if (req.verb === 'insert') {
            const incoming = (Array.isArray(req.patch) ? req.patch : [req.patch]) as Row[];
            const staged: Row[] = [];
            for (const raw of incoming) {
                const bad = checkColumns(req.table, raw);
                if (bad) return { data: null, error: bad };
                const row: Row = { ...raw };
                if (req.table === 'member_profiles') {
                    row.intro_shown ??= false; row.week_shown ??= false; row.tz_shown ??= false;
                    row.callsign ??= null; row.intro ??= null; row.week_days ??= null; row.week_note ??= null;
                    if ([...table, ...staged].some((o) => o.user_id === row.user_id)) {
                        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "member_profiles_pkey"' } };
                    }
                    if (!rowsOf('users').some((u) => u.id === row.user_id)) {
                        return { data: null, error: { code: '23503', message: 'insert or update on table "member_profiles" violates foreign key constraint "member_profiles_user_id_fkey"' } };
                    }
                    const c = profileConstraints(row, [...table, ...staged]);
                    if (c) return { data: null, error: c };
                }
                staged.push(row);
            }
            table.push(...staged);
            return { data: staged, error: null };
        }
        const f = applyFilters(req, null, COLUMNS[req.table], table);
        if ('code' in f) return { data: null, error: f };
        if (req.verb === 'delete') {
            state.tables[req.table] = table.filter((r) => !f.rows.includes(r));
            return { data: f.rows, error: null };
        }
        const patch = req.patch as Row;
        const bad = checkColumns(req.table, patch);
        if (bad) return { data: null, error: bad };
        for (const r of f.rows) {
            const next = { ...r, ...patch };
            if (req.table === 'member_profiles') {
                const c = profileConstraints(next, table.filter((o) => o !== r));
                if (c) return { data: null, error: c };
            }
        }
        for (const r of f.rows) Object.assign(r, patch);
        return { data: f.rows, error: null };
    }

    function builder(tableName: string) {
        const req: Recorded = { table: tableName, verb: 'select', select: '', head: false, calls: [], orders: [], limit: null, patch: null };
        let returning: string | null = null;
        const b: Record<string, unknown> = {};
        const record = (method: string) => (...args: unknown[]) => { req.calls.push([method, ...args]); return b; };
        for (const m of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'not', 'is']) b[m] = record(m);
        b.select = (s?: string, o?: { count?: string; head?: boolean }) => {
            if (req.verb === 'select') { req.select = String(s ?? ''); req.head = !!o?.head; req.count = !o?.head && o?.count === 'exact'; }
            else returning = String(s ?? '');
            return b;
        };
        b.insert = (rows: Row | Row[]) => { req.verb = 'insert'; req.patch = rows; return b; };
        b.update = (patch: Row) => { req.verb = 'update'; req.patch = patch; return b; };
        b.delete = () => { req.verb = 'delete'; return b; };
        b.order = (col: string, o?: { ascending?: boolean; referencedTable?: string }) => {
            if (o?.referencedTable) (req.embedOrders ??= {})[o.referencedTable] = [...(req.embedOrders?.[o.referencedTable] ?? []), { col, ascending: o.ascending !== false }];
            else req.orders.push({ col, ascending: o?.ascending !== false });
            return b;
        };
        b.limit = (n: number, o?: { referencedTable?: string }) => {
            if (o?.referencedTable) (req.embedLimits ??= {})[o.referencedTable] = n;
            else req.limit = n;
            return b;
        };
        b.range = (from: number, to: number) => { req.offset = from; req.limit = to - from + 1; return b; };
        const run = (): { data: unknown; error: PgError | null; count?: number | null } => {
            state.requests.push(req);
            if (req.verb === 'select') return execSelect(req);
            const w = execWrite(req);
            if (w.error || returning === null) return { data: w.error ? null : null, error: w.error };
            const spec = parseSelect(returning, req.table);
            if ('code' in spec) return { data: null, error: spec };
            return { data: (w.data as Row[]).map((r) => project(spec, r, undefined)), error: null };
        };
        const one = (strict: boolean) => {
            const res = run();
            if (res.error) return { data: null, error: res.error };
            const list = Array.isArray(res.data) ? res.data : [];
            if (list.length > 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
            if (strict && list.length === 0) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
            return { data: list[0] ?? null, error: null };
        };
        b.maybeSingle = () => Promise.resolve(one(false));
        b.single = () => Promise.resolve(one(true));
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            try { return Promise.resolve(run()).then(onF, onR); } catch (e) { return Promise.reject(e).then(onF, onR); }
        };
        return b;
    }

    const client = {
        from: (t: string) => builder(t),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, client };
}

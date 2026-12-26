// Handed to `vi.mock('./lib/supabaseServer.js')`, so the REAL lib/db code runs against it — the treasury fake's
// approach (tests/fixtures/treasuryLedgerDb.ts), for any table the generated types know.
//
// What it models, because the code under test depends on it:
//   - COLUMNS: a table's columns come from lib/database.types.ts (its generated Row type), read the first time the
//     table is touched. A select list, a filter, an order, an insert key or an update key the table does not have is
//     REFUSED with 42703 (a query naming a column the schema lacks fails here as it fails in production); a table the
//     types do not know is 42P01.
//   - PostgREST's max-rows: a row-returning read is cut to `maxRows` (1000) AFTER range/limit, without an error. Head
//     counts are exact.
//   - the limiting-marker anti-join (lib/db/markerGate.ts): an aliased child embed `alias:child(cols)` in a READ's select,
//     `not('alias.col', 'in', '(…)')` filtering only that embed's rows and `is('alias', null)` keeping a parent row only
//     when the filtered embed is empty; a filter on an alias the select does not carry is PGRST108, and either on a write
//     is refused (a DELETE or UPDATE carries no embed).
//   - a to-one anti-join on an embed named by its key (`alias:table!<constraint>(cols)`, TO_ONE_HINT_KEY_OF: an appeal's
//     case): `not('alias.col', 'is', null)` narrows only that embed, and `is('alias', null)` keeps a row only when the
//     narrowed embed is empty (an appeal with no case, or an open one). Projected, the embed reads the child unnarrowed.
//   - a filter on PostgREST's text arrow into a json column (`details->>key`): the key's value as text, null when
//     absent; and the same arrow selected under an alias (`rev:value->>rev`, the settings revision read).
//   - eq / neq / in / is / not(col,'is',null) / gt / gte / lt / lte, and or(…) with PostgREST's logic tree inside it
//     (`a.is.null,b.not.is.null,and(or(c.is.null,c.eq.0),d.eq.0)`) under SQL's three-valued logic; order (several),
//     limit, range, head counts, maybeSingle / single, returning writes, upsert (onConflict, ignoreDuplicates).
//   - the foreign keys a console delete meets: ON DELETE RESTRICT / NO ACTION refuses the delete (23503), CASCADE
//     deletes the children, SET NULL clears them.
//   - The set (the org's ladder, or one org's siblings under a parent) must be exactly p_ids, or P0001
//     reorder_set_changed and nothing is written; else sort_order = 10 x place.
//   - `fail(call)` injects an error into any call; `beforeRead(call)` / `beforeWrite(call)` run just before a read or a
//     write is answered, so a test can land a racing write exactly where production would race.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert' | 'rpc';
export interface Pred { op: 'eq' | 'neq' | 'in' | 'is' | 'notnull' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'or' | 'embedNotIn' | 'embedOr' | 'embedNotNull'; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    count: boolean;
    preds: Pred[];
    orders: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }>;
    limit: number | null;
    range: [number, number] | null;
    rows: Row[] | null;
    patch: Row | null;
    args: Row | null;
    upsert: { onConflict: string[]; ignoreDuplicates: boolean } | null;
}
export interface DbError { code: string; message: string }

const here = path.dirname(fileURLToPath(import.meta.url));
const TYPES_SRC = readFileSync(path.resolve(here, '../../lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');

const columnCache = new Map<string, Set<string> | null>();
/** The table's columns from its generated Row type; null when the types have no such table. */
export function columnsOf(table: string): Set<string> | null {
    if (columnCache.has(table)) return columnCache.get(table) ?? null;
    const start = TYPES_SRC.indexOf(`\n      ${table}: {\n        Row: {\n`);
    let cols: Set<string> | null = null;
    if (start >= 0) {
        const body = TYPES_SRC.slice(start).split('\n        Row: {\n')[1].split('\n        }')[0];
        cols = new Set<string>();
        for (const line of body.split('\n')) {
            const m = /^ {10}([a-z_][a-z0-9_]*)\??:/.exec(line);
            if (m) cols.add(m[1]);
        }
    }
    columnCache.set(table, cols);
    return cols;
}

/** child.column → parent table, and what a parent delete does to the child. */
interface Key { table: string; column: string; parent: string }
export const RESTRICT_KEYS: readonly Key[] = [
    { table: 'users', column: 'rank_id', parent: 'ranks' },
    { table: 'users', column: 'unit_id', parent: 'units' },
    { table: 'users', column: 'position_id', parent: 'personnel_positions' },
    { table: 'users', column: 'secondary_position_id', parent: 'personnel_positions' },
    { table: 'units', column: 'parent_unit_id', parent: 'units' },
    // A unit an order names in its scope is not deleted.
    { table: 'government_order_scopes', column: 'unit_id', parent: 'units' },
    { table: 'hr_job_postings', column: 'position_id', parent: 'personnel_positions' },
    { table: 'personnel_positions', column: 'min_rank_id', parent: 'ranks' },
    { table: 'rank_mappings', column: 'rank_id', parent: 'ranks' },
    { table: 'position_requirements', column: 'certification_id', parent: 'certifications' },
    { table: 'position_requirements', column: 'specialisation_id', parent: 'specialization_tags' },
    { table: 'user_certifications', column: 'certification_id', parent: 'certifications' },
    { table: 'user_specializations', column: 'specialization_id', parent: 'specialization_tags' },
];
export const CASCADE_KEYS: readonly Key[] = [
    { table: 'position_requirements', column: 'position_id', parent: 'personnel_positions' },
    // A unit's kit ask, an org-pair key, CASCADE.
    { table: 'qm_unit_asks', column: 'unit_id', parent: 'units' },
    // The purge's operations.
    { table: 'operation_participants', column: 'operation_id', parent: 'operations' },
    { table: 'operation_aar_entries', column: 'operation_id', parent: 'operations' },
    { table: 'operation_award_nominations', column: 'operation_id', parent: 'operations' },
    // The bot (049): an operation's comms record, an org-pair key, CASCADE.
    { table: 'operation_comms_record', column: 'operation_id', parent: 'operations' },
];
export const SET_NULL_KEYS: readonly Key[] = [
    { table: 'personnel_positions', column: 'unit_id', parent: 'units' },
    // An ask that named a purged operation stays, unlinked; an org-pair key SET NULL (operation_uuid).
    { table: 'qm_unit_asks', column: 'operation_uuid', parent: 'operations' },
    // Deleting a position unlinks its holdings; each keeps its label.
    { table: 'user_hr_position_history', column: 'position_id', parent: 'personnel_positions' },
    // An operation's diagram and a repair naming it, org-pair keys SET NULL (operation_id).
    { table: 'fleet_diagrams', column: 'operation_id', parent: 'operations' },
    { table: 'fleet_repairs', column: 'operation_id', parent: 'operations' },
    // An award stays on the member's record, unlinked.
    { table: 'user_commendations', column: 'operation_uuid', parent: 'operations' },
    // The bot (049): a comms log line keeps its 90 days, unlinked. Org-pair keys SET NULL (the column).
    { table: 'comms_log', column: 'operation_id', parent: 'operations' },
    { table: 'comms_log', column: 'request_id', parent: 'service_requests' },
];

export interface ConsoleDb {
    client: {
        from: (table: string) => unknown;
        rpc: (fn: string, args?: Row) => Promise<{ data: unknown; error: DbError | null }>;
    };
    tables: Record<string, Row[]>;
    calls: Call[];
    broadcasts: Array<{ channel: string; event: string; payload: unknown }>;
    maxRows: number;
    fail: (call: Call) => DbError | null;
    beforeRead: (call: Call) => void;
    beforeWrite: (call: Call) => void;
    writes(table?: string): Call[];
    reads(table?: string): Call[];
    rpcs(fn?: string): Call[];
    rows(table: string): Row[];
}

const isNullish = (v: unknown) => v === null || v === undefined;
const compare = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const na = Number(a);
    const nb = Number(b);
    if (typeof a === 'number' && Number.isFinite(nb)) return a - nb;
    return String(a).localeCompare(String(b));
};

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const c of s) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

type Tri = boolean | null;
/** PostgREST's logic tree (`or=(…)`) under SQL's three-valued logic. A column the table lacks throws (42703). */
function logicTree(r: Row, cols: Set<string>, body: string, joiner: 'and' | 'or'): Tri {
    const terms = splitTop(body).map((t): Tri => {
        const group = /^(and|or)\((.*)\)$/.exec(t);
        if (group) return logicTree(r, cols, group[2], group[1] as 'and' | 'or');
        const m = /^([a-z_][a-z0-9_]*(?:->>[A-Za-z0-9_]+)?)\.(not\.)?(eq|neq|gt|gte|lt|lte|is|in)\.(.+)$/.exec(t);
        if (!m) throw new Error(`consoleDb: unmodelled logic-tree term ${t}`);
        const [, col, not, op, raw] = m;
        if (!cols.has(filterColumn(col))) throw Object.assign(new Error(`column ${col} does not exist`), { code: '42703' });
        const v = filterValue(r, col);
        let hit: Tri;
        if (op === 'is') {
            if (raw === 'null') hit = isNullish(v);
            else if (raw === 'true' || raw === 'false') hit = v === (raw === 'true');
            else throw new Error(`consoleDb: unmodelled is.${raw}`);
        } else if (op === 'in') {
            const list = raw.replace(/^\(|\)$/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
            hit = isNullish(v) ? null : list.includes(String(v));
        } else if (isNullish(v)) {
            hit = null;
        } else {
            const c = compare(v, raw);
            hit = ({ eq: c === 0, neq: c !== 0, gt: c > 0, gte: c >= 0, lt: c < 0, lte: c <= 0 } as Record<string, boolean>)[op];
        }
        return not && hit !== null ? !hit : hit;
    });
    if (joiner === 'or') return terms.includes(true) ? true : terms.includes(null) ? null : false;
    return terms.includes(false) ? false : terms.includes(null) ? null : true;
}

/** PostgREST's like: % any run, _ one character, everything else itself. */
const likePattern = (pattern: string): RegExp => new RegExp(`^${pattern.split('').map((ch) => (ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`, 's');

/** PostgREST's text arrow into a json column in a filter (`details->>endedSubscriptionId`). */
const JSON_TEXT_ARROW = /^([a-z_][a-z0-9_]*)->>([A-Za-z0-9_]+)$/;
/** A text arrow selected under an alias (`rev:value->>rev`). */
const JSON_ALIAS_SELECT = /^([a-z_][a-z0-9_]*):([a-z_][a-z0-9_]*)->>([A-Za-z0-9_]+)$/;
/** The column a filter reads: itself, or the json column under a text arrow. */
const filterColumn = (col: string): string => JSON_TEXT_ARROW.exec(col)?.[1] ?? col;
/** A row's value under a filter column; `col->>key` reads the key of a json object as text, null when absent, as PostgreSQL does. */
function filterValue(r: Row, col: string): unknown {
    const m = JSON_TEXT_ARROW.exec(col);
    if (!m) return r[col];
    const obj = r[m[1]];
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const v = (obj as Row)[m[2]];
    if (v === undefined || v === null) return null;
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function matches(r: Row, preds: readonly Pred[], cols: Set<string>): boolean {
    return preds.every((p) => {
        if (p.op === 'or') return logicTree(r, cols, String(p.val), 'or') === true;
        const v = filterValue(r, p.col);
        switch (p.op) {
            case 'eq': return !isNullish(v) && String(v) === String(p.val);
            case 'neq': return !isNullish(v) && String(v) !== String(p.val);
            case 'in': return !isNullish(v) && (p.val as unknown[]).map(String).includes(String(v));
            case 'is': return p.val === null ? isNullish(v) : v === p.val;
            case 'notnull': return !isNullish(v);
            case 'gt': return !isNullish(v) && compare(v, p.val) > 0;
            case 'gte': return !isNullish(v) && compare(v, p.val) >= 0;
            case 'lt': return !isNullish(v) && compare(v, p.val) < 0;
            case 'lte': return !isNullish(v) && compare(v, p.val) <= 0;
            case 'like': return !isNullish(v) && likePattern(String(p.val)).test(String(v));
        }
        return false;
    });
}

export function makeConsoleDb(seed: Record<string, Row[]> = {}, opts: { maxRows?: number } = {}): ConsoleDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) {
        if (!columnsOf(t)) throw new Error(`consoleDb: no Row type for ${t}`);
        tables[t] = rows.map((r) => ({ ...r }));
    }
    const calls: Call[] = [];
    let nextId = 10_000;

    const db: ConsoleDb = {
        client: undefined as unknown as ConsoleDb['client'],
        tables,
        calls,
        broadcasts: [],
        maxRows: opts.maxRows ?? 1000,
        fail: () => null,
        beforeRead: () => {},
        beforeWrite: () => {},
        writes: (table) => calls.filter((c) => c.verb !== 'select' && c.verb !== 'rpc' && (table === undefined || c.table === table)),
        reads: (table) => calls.filter((c) => c.verb === 'select' && (table === undefined || c.table === table)),
        rpcs: (fn) => calls.filter((c) => c.verb === 'rpc' && (fn === undefined || c.table === fn)),
        rows: (table) => tables[table] ?? [],
    };
    const list = (table: string): Row[] => (tables[table] ??= []);
    const refuseColumn = (what: string): DbError => ({ code: '42703', message: `column ${what} does not exist` });

    const fill = (table: string, r: Row): Row => {
        const full: Row = {};
        for (const c of columnsOf(table) ?? []) full[c] = null;
        if ((columnsOf(table) ?? new Set()).has('id') && isNullish(r.id)) full.id = nextId++;
        if ((columnsOf(table) ?? new Set()).has('created_at')) full.created_at = new Date().toISOString();
        return Object.assign(full, r);
    };

    /** A to-many embed `child(a, b)`: the child rows whose `<parent singular>_id` is this row's id (or the child's own key). */
    const EMBED_RE = /^(?:([a-z_0-9]+):)?([a-z_0-9]+)\(([^)]*)\)$/;
    // A link table whose key onto its parent is not `<parent singular>_id` (an intel report's caveats: `report_id`).
    const EMBED_KEY_OF: Readonly<Record<string, string>> = { intel_report_limiting_markers: 'report_id' };
    const embedKey = (parent: string, child: string): string => EMBED_KEY_OF[child] ?? `${parent.replace(/s$/, '')}_id`;
    // A to-one inner embed `alias:parent_table!inner(a, b)` through the row's own key (a ban appeal's ban: `ban_id`), filtered
    // by `or(…, { referencedTable: alias })`; the row is kept only when its embedded row exists and passes that filter.
    const TO_ONE_INNER_RE = /^(?:([a-z_0-9]+):)?([a-z_0-9]+)!inner\(([^)]*)\)$/;
    const TO_ONE_KEY_OF: Readonly<Record<string, string>> = { 'organization_ban_appeals>organization_bans': 'ban_id' };
    const toOneOf = (row: Row, parent: string, child: string): Row | null => {
        const key = TO_ONE_KEY_OF[`${parent}>${child}`];
        return list(child).find((ch) => !isNullish(row[key]) && String(ch.id) === String(row[key])) ?? null;
    };
    // A to-one embed named by its key `alias:child!<constraint>(a, b)` through the row's own column, in the same org.
    const TO_ONE_HINT_RE = /^([a-z_0-9]+):([a-z_0-9]+)!([a-z_0-9]+_fkey)\(([^)]*)\)$/;
    const TO_ONE_HINT_KEY_OF: Readonly<Record<string, { child: string; key: string }>> = {
        'organization_ban_appeals>organization_ban_appeals_case_fkey': { child: 'hr_applications', key: 'case_id' },
    };
    const hintedOf = (row: Row, parent: string, constraint: string): Row | null => {
        const k = TO_ONE_HINT_KEY_OF[`${parent}>${constraint}`];
        return list(k.child).find((ch) => !isNullish(row[k.key]) && String(ch.id) === String(row[k.key]) && String(ch.organization_id) === String(row.organization_id)) ?? null;
    };
    const embedProblem = (parent: string, item: string): string | null => {
        const hint = TO_ONE_HINT_RE.exec(item);
        if (hint) {
            const k = TO_ONE_HINT_KEY_OF[`${parent}>${hint[3]}`];
            if (!k || k.child !== hint[2]) return `${hint[2]} (no key ${hint[3]} from ${parent})`;
            for (const c of hint[4].split(',').map((s) => s.trim()).filter(Boolean)) if (!columnsOf(hint[2])?.has(c)) return `${hint[2]}.${c}`;
            return '';
        }
        const one = TO_ONE_INNER_RE.exec(item);
        if (one) {
            const childCols = columnsOf(one[2]);
            if (!childCols || !TO_ONE_KEY_OF[`${parent}>${one[2]}`]) return `${one[2]} (no key from ${parent})`;
            for (const c of one[3].split(',').map((s) => s.trim()).filter(Boolean)) if (!childCols.has(c)) return `${one[2]}.${c}`;
            return '';
        }
        const m = EMBED_RE.exec(item);
        if (!m) return null;
        const childCols = columnsOf(m[2]);
        if (!childCols || !childCols.has(embedKey(parent, m[2]))) return `${m[2]} (no key onto ${parent})`;
        for (const c of m[3].split(',').map((s) => s.trim()).filter(Boolean)) if (!childCols.has(c)) return `${m[2]}.${c}`;
        return '';
    };
    const project = (row: Row, columns: string | null, cols: Set<string>, parent: string): Row => {
        const out: Row = {};
        const wanted = columns ? splitTop(columns.replace(/\s+/g, ' ')) : [...cols];
        for (const c of wanted) {
            const arrow = JSON_ALIAS_SELECT.exec(c);
            if (arrow) {
                out[arrow[1]] = filterValue(row, `${arrow[2]}->>${arrow[3]}`);
                continue;
            }
            const hint = TO_ONE_HINT_RE.exec(c);
            if (hint) {
                const ch = hintedOf(row, parent, hint[3]);
                out[hint[1]] = ch ? Object.fromEntries(hint[4].split(',').map((s) => s.trim()).filter(Boolean).map((k) => [k, ch[k] ?? null])) : null;
                continue;
            }
            const one = TO_ONE_INNER_RE.exec(c);
            if (one) {
                const inner = one[3].split(',').map((s) => s.trim()).filter(Boolean);
                const ch = toOneOf(row, parent, one[2]);
                out[one[1] ?? one[2]] = ch ? Object.fromEntries(inner.map((k) => [k, ch[k] ?? null])) : null;
                continue;
            }
            const m = EMBED_RE.exec(c);
            if (m) {
                const inner = m[3].split(',').map((s) => s.trim()).filter(Boolean);
                out[m[1] ?? m[2]] = list(m[2]).filter((ch) => String(ch[embedKey(parent, m[2])]) === String(row.id))
                    .map((ch) => Object.fromEntries(inner.map((k) => [k, ch[k] ?? null])));
            } else out[c] = row[c] ?? null;
        }
        return out;
    };

    /** The children a delete of `gone` from `table` meets: a refusal, or the cascades it runs. */
    const keysOnDelete = (table: string, gone: ReadonlySet<Row>): DbError | null => {
        const ids = new Set([...gone].map((r) => String(r.id)));
        for (const k of RESTRICT_KEYS.filter((k) => k.parent === table)) {
            const children = list(k.table).filter((c) => !gone.has(c) && !isNullish(c[k.column]) && ids.has(String(c[k.column])));
            if (children.length > 0) return { code: '23503', message: `update or delete on table "${table}" violates foreign key constraint "${k.table}_${k.column}_fkey" on table "${k.table}"` };
        }
        return null;
    };
    const applyCascades = (table: string, gone: ReadonlySet<Row>) => {
        const ids = new Set([...gone].map((r) => String(r.id)));
        for (const k of CASCADE_KEYS.filter((k) => k.parent === table)) {
            tables[k.table] = list(k.table).filter((c) => isNullish(c[k.column]) || !ids.has(String(c[k.column])));
        }
        for (const k of SET_NULL_KEYS.filter((k) => k.parent === table)) {
            for (const c of list(k.table)) if (!isNullish(c[k.column]) && ids.has(String(c[k.column]))) c[k.column] = null;
        }
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, count: false, preds: [], orders: [], limit: null, range: null, rows: null, patch: null, args: null, upsert: null };
        let returning = false;
        let logged = false;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            if (!logged) { calls.push(call); logged = true; }
            const cols = columnsOf(table);
            if (!cols) return { data: null, count: null, error: { code: '42P01', message: `relation ${table} does not exist` } };
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            if (call.columns) {
                for (const c of splitTop(call.columns.replace(/\s+/g, ' '))) {
                    const arrow = JSON_ALIAS_SELECT.exec(c);
                    if (arrow) {
                        if (!cols.has(arrow[2])) return { data: null, count: null, error: refuseColumn(`${table}.${arrow[2]}`) };
                        continue;
                    }
                    const embed = embedProblem(table, c);
                    if (embed === '') continue;
                    if (embed !== null) return { data: null, count: null, error: refuseColumn(embed) };
                    if (!cols.has(c)) return { data: null, count: null, error: refuseColumn(`${table}.${c}`) };
                }
            }
            // The anti-join: an aliased embed's filtered rows, and the parent kept only when they are none.
            const aliases = new Map<string, string>();
            const innerOnes = new Map<string, string>();
            const hinted = new Map<string, string>();
            for (const c of call.columns ? splitTop(call.columns.replace(/\s+/g, ' ')) : []) {
                const hint = TO_ONE_HINT_RE.exec(c);
                if (hint) { hinted.set(hint[1], hint[3]); continue; }
                const m = EMBED_RE.exec(c);
                if (m && m[1]) aliases.set(m[1], m[2]);
                const one = TO_ONE_INNER_RE.exec(c);
                if (one) innerOnes.set(one[1] ?? one[2], one[2]);
            }
            const embedOrs = call.preds.filter((p) => p.op === 'embedOr');
            for (const p of embedOrs) if (!innerOnes.has(p.col)) return { data: null, count: null, error: { code: 'PGRST108', message: `'${p.col}' is not an embedded resource in this request` } };
            const innerJoin = (r: Row): boolean => [...innerOnes].every(([alias, child]) => {
                const ch = toOneOf(r, table, child);
                if (!ch) return false;
                return embedOrs.filter((p) => p.col === alias).every((p) => logicTree(ch, columnsOf(child) as Set<string>, String(p.val), 'or') === true);
            });
            // The to-one anti-join on a hinted embed: its not-null narrowing, and `is(alias, null)`.
            const hintPreds = call.preds.filter((p) => p.op === 'embedNotNull' || (p.op === 'is' && p.val === null && hinted.has(p.col)));
            for (const p of hintPreds) {
                const alias = p.op === 'embedNotNull' ? p.col.split('.')[0] : p.col;
                if (!hinted.has(alias)) return { data: null, count: null, error: { code: 'PGRST108', message: `'${alias}' is not an embedded resource in this request` } };
                if (call.verb !== 'select') return { data: null, count: null, error: { code: 'PGRST100', message: 'consoleDb: an embedded filter on a write is not modelled' } };
                const child = TO_ONE_HINT_KEY_OF[`${table}>${hinted.get(alias)}`].child;
                if (p.op === 'embedNotNull' && !columnsOf(child)?.has(p.col.split('.')[1])) return { data: null, count: null, error: refuseColumn(`${child}.${p.col.split('.')[1]}`) };
            }
            const hintJoin = (r: Row): boolean => hintPreds.filter((p) => p.op === 'is').every((p) => {
                const ch = hintedOf(r, table, hinted.get(p.col) as string);
                if (!ch) return true;
                const notNull = hintPreds.filter((q) => q.op === 'embedNotNull' && q.col.startsWith(`${p.col}.`));
                return !notNull.every((q) => !isNullish(ch[q.col.split('.')[1]]));
            });
            const embedPreds = call.preds.filter((p) => !hintPreds.includes(p) && (p.op === 'embedNotIn' || (p.op === 'is' && p.val === null && !cols.has(filterColumn(p.col)) && !p.col.includes('.'))));
            const rowPreds = call.preds.filter((p) => !embedPreds.includes(p) && !hintPreds.includes(p) && p.op !== 'embedOr');
            for (const p of embedPreds) {
                const alias = p.op === 'embedNotIn' ? p.col.split('.')[0] : p.col;
                if (!aliases.has(alias)) return { data: null, count: null, error: { code: 'PGRST108', message: `'${alias}' is not an embedded resource in this request` } };
                if (call.verb !== 'select') return { data: null, count: null, error: { code: 'PGRST100', message: 'consoleDb: an embedded filter on a write is not modelled' } };
            }
            const antiJoin = (r: Row): boolean => embedPreds.filter((p) => p.op === 'is').every((p) => {
                const child = aliases.get(p.col) as string;
                const notIns = embedPreds.filter((q) => q.op === 'embedNotIn' && q.col.startsWith(`${p.col}.`));
                return list(child).filter((ch) => String(ch[embedKey(table, child)]) === String(r.id)).every((ch) => notIns.some((q) => {
                    const col = q.col.split('.')[1];
                    const held = String(q.val).replace(/^\(|\)$/g, '').split(',').map((x) => x.trim()).filter(Boolean);
                    return held.includes(String(ch[col]));
                }));
            });
            for (const p of rowPreds) if (p.op !== 'or' && !cols.has(filterColumn(p.col))) return { data: null, count: null, error: refuseColumn(`${table}.${p.col}`) };
            for (const o of call.orders) if (!cols.has(o.col)) return { data: null, count: null, error: refuseColumn(`${table}.${o.col}`) };
            for (const r of call.rows ?? []) for (const k of Object.keys(r)) {
                if (!cols.has(k)) return { data: null, count: null, error: { code: 'PGRST204', message: `Could not find the '${k}' column of '${table}'` } };
            }
            for (const k of Object.keys(call.patch ?? {})) {
                if (!cols.has(k)) return { data: null, count: null, error: { code: 'PGRST204', message: `Could not find the '${k}' column of '${table}'` } };
            }
            let hitRows: Row[];
            try {
                hitRows = list(table).filter((r) => matches(r, rowPreds, cols));
            } catch (err) {
                return { data: null, count: null, error: { code: String((err as { code?: string }).code ?? 'PGRST100'), message: String((err as Error).message) } };
            }
            if (call.verb === 'insert' || call.verb === 'upsert') {
                db.beforeWrite(call);
                const made: Row[] = [];
                for (const raw of call.rows ?? []) {
                    if (call.verb === 'upsert' && call.upsert) {
                        const keyCols = call.upsert.onConflict;
                        const clash = list(table).find((r) => keyCols.every((c) => String(r[c]) === String(raw[c])));
                        if (clash) {
                            if (!call.upsert.ignoreDuplicates) { Object.assign(clash, raw); made.push(clash); }
                            continue;
                        }
                    }
                    const row = fill(table, raw);
                    list(table).push(row);
                    made.push(row);
                }
                return { data: returning ? made.map((r) => project(r, call.columns, cols, table)) : null, count: call.count ? made.length : null, error: null };
            }
            if (call.verb === 'update') {
                db.beforeWrite(call);
                for (const r of hitRows) Object.assign(r, call.patch);
                return { data: returning ? hitRows.map((r) => project(r, call.columns, cols, table)) : null, count: call.count ? hitRows.length : null, error: null };
            }
            if (call.verb === 'delete') {
                db.beforeWrite(call);
                // the rows may have moved in beforeWrite: re-match
                const gone = new Set(list(table).filter((r) => matches(r, call.preds, cols)));
                const refused = keysOnDelete(table, gone);
                if (refused) return { data: null, count: null, error: refused };
                tables[table] = list(table).filter((r) => !gone.has(r));
                applyCascades(table, gone);
                return { data: returning ? [...gone].map((r) => project(r, call.columns, cols, table)) : null, count: call.count ? gone.size : null, error: null };
            }
            db.beforeRead(call);
            const hit = list(table).filter((r) => matches(r, rowPreds, cols) && antiJoin(r) && innerJoin(r) && hintJoin(r));
            if (call.head) return { data: null, count: hit.length, error: null };
            const sorted = [...hit].sort((a, b) => {
                for (const { col, ascending, nullsFirst } of call.orders) {
                    const x = a[col];
                    const y = b[col];
                    // Postgres: NULLS LAST ascending, NULLS FIRST descending, unless the order says otherwise.
                    const first = nullsFirst ?? !ascending;
                    if (isNullish(x) && isNullish(y)) continue;
                    if (isNullish(x)) return first ? -1 : 1;
                    if (isNullish(y)) return first ? 1 : -1;
                    const c = compare(x, y);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(r, call.columns, cols, table)), count: call.count ? hit.length : null, error: null };
        };

        const b: Record<string, unknown> = {
            select: (cols?: string, o?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = o?.head === true;
                    call.count = o?.count === 'exact';
                } else {
                    returning = true;
                    call.columns = cols ?? null;
                }
                return b;
            },
            insert: (rows: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(rows) ? rows : [rows]; return b; },
            upsert: (rows: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
                call.verb = 'upsert';
                call.rows = Array.isArray(rows) ? rows : [rows];
                call.upsert = { onConflict: (o?.onConflict ?? 'id').split(',').map((s) => s.trim()), ignoreDuplicates: o?.ignoreDuplicates === true };
                return b;
            },
            update: (patch: Row, o?: { count?: string }) => { call.verb = 'update'; call.patch = patch; call.count = o?.count === 'exact'; return b; },
            delete: (o?: { count?: string }) => { call.verb = 'delete'; call.count = o?.count === 'exact'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            like: (col: string, val: unknown) => { call.preds.push({ op: 'like', col, val }); return b; },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op === 'in' && col.includes('.')) { call.preds.push({ op: 'embedNotIn', col, val }); return b; }
                if (op === 'is' && val === null && col.includes('.')) { call.preds.push({ op: 'embedNotNull', col, val: null }); return b; }
                if (op !== 'is' || val !== null) throw new Error(`consoleDb: unmodelled not(${col}, ${op})`);
                call.preds.push({ op: 'notnull', col, val: null });
                return b;
            },
            or: (expr: string, o?: { referencedTable?: string }) => {
                call.preds.push(o?.referencedTable ? { op: 'embedOr', col: o.referencedTable, val: expr } : { op: 'or', col: '', val: expr });
                return b;
            },
            order: (col: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => { call.orders.push({ col, ascending: o?.ascending ?? true, nullsFirst: o?.nullsFirst }); return b; },
            limit: (n: number) => { call.limit = n; return b; },
            range: (from: number, to: number) => { call.range = [from, to]; return b; },
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not exactly one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try {
                    return Promise.resolve(settle()).then(resolve, reject);
                } catch (err) {
                    return Promise.reject(err).then(resolve, reject);
                }
            },
        };
        return b;
    };

    /** Migration 017's structure_reorder, as written. */
    const structureReorder = (a: Row): { data: unknown; error: DbError | null } => {
        const org = a.p_org;
        const kind = a.p_kind;
        const ids = a.p_ids as unknown[] | undefined;
        const parent = a.p_parent ?? null;
        if (isNullish(org) || isNullish(kind) || !Array.isArray(ids)) return { data: null, error: { code: '22004', message: 'structure_reorder: an argument is missing' } };
        if (kind !== 'ranks' && kind !== 'units') return { data: null, error: { code: '22023', message: 'structure_reorder: unknown kind' } };
        if (kind === 'ranks' && parent !== null) return { data: null, error: { code: '22023', message: 'structure_reorder: a rank has no parent' } };
        const set = list(kind).filter((r) => String(r.organization_id) === String(org)
            && (kind === 'ranks' || String(r.parent_unit_id ?? null) === String(parent)));
        const setIds = new Set(set.map((r) => String(r.id)));
        const given = ids.map(String);
        if (set.length === 0 || given.length !== set.length || ids.some(isNullish) || new Set(given).size !== given.length
            || !given.every((id) => setIds.has(id))) {
            return { data: null, error: { code: 'P0001', message: 'reorder_set_changed' } };
        }
        given.forEach((id, i) => { const row = set.find((r) => String(r.id) === id); if (row) row.sort_order = 10 * (i + 1); });
        return { data: given.length, error: null };
    };

    db.client = {
        from: (table: string) => builder(table),
        rpc: async (fn: string, args: Row = {}) => {
            const call: Call = { table: fn, verb: 'rpc', columns: null, head: false, count: false, preds: [], orders: [], limit: null, range: null, rows: null, patch: null, args, upsert: null };
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, error: injected };
            if (fn === 'structure_reorder') { db.beforeWrite(call); return structureReorder(args); }
            return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
        },
    };
    return db;
}

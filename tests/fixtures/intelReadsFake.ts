// It EVALUATES each query over fixture tables rather than echoing them, so a test asserts what the database would answer.
//
//   - COLUMNS: every select item and every filter column is checked against the table's real columns, parsed
//     from lib/database.types.ts, so a typo or a column the table lacks is the error PostgREST returns (42703),
//     never a silently empty answer. A wildcard select is refused.
//   - EMBEDS: the three limiting-marker link tables, as `<link>(marker_id)` or an aliased `alias:<link>(marker_id)`. A
//     to-one embed of any other table (`alias:users!<fk>(id, name)`, `feed:trusted_intel_feeds(label)`: the v15 readers'
//     member and feed names) has its columns checked and answers null: this fake joins no rows but the marker links and a
//     subject's stored row (`alias:intel_standings(…)` on intel_subjects, its key the org's and the subject's: a list, as the
//     generated types read it); a fault on intel_standings fails the whole statement that embeds it, as one statement does.
//     Embedded filters (PostgREST >= v11, as probe-antijoin.mjs proved for this shape): `.not('<alias>.marker_id', 'in',
//     '(…)')` filters ONLY that alias's rows; `.is('<alias>', null)` keeps a parent whose filtered embed is EMPTY and
//     `.not('<alias>', 'is', null)` one whose filtered embed is not. A filter on an alias the select does not carry is
//     PGRST108.
//   - LOGIC TREES: `.or()` strings are parsed and evaluated, nested or()/and() included: eq, neq, lt, lte, gt, gte,
//     is.null, not.is.null, in.(…), not.in.(…), imatch (a regex, quoted values unquoted and unescaped), ilike (% and _)
//     and cs.{…} (an array column holds every value).
//   - ORDER as given (no order: id order); LIMIT min(limit, maxRows): PostgREST's max-rows (1,000) trims every response.
//   - HEAD COUNTS: `select(cols, { count: 'exact', head: true })` answers the exact count of every matching row, no rows.
//   - `rpc(name, args)`: a handler the test supplies (the SQL function's own refusals are the handler's to model).
//   - `faults[table]` fails every read of that table; every request lands in `requests`.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string }
interface Answer { data: unknown; error: PgError | null; count?: number | null }

let SCHEMA: Map<string, Set<string>> | null = null;
/** Every table's Row columns, parsed from the generated types (the schema as migrated). */
export function schemaColumns(): Map<string, Set<string>> {
    if (SCHEMA) return SCHEMA;
    const src = readFileSync(path.resolve(__dirname, '../../lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');
    const out = new Map<string, Set<string>>();
    const re = /\n {6}([a-z_0-9]+): \{\n {8}Row: \{\n([\s\S]*?)\n {8}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
        const cols = new Set<string>();
        for (const line of m[2].split('\n')) {
            const c = /^ {10}([a-z_0-9]+)\??:/.exec(line);
            if (c) cols.add(c[1]);
        }
        if (!out.has(m[1])) out.set(m[1], cols);
    }
    SCHEMA = out;
    return out;
}

const LINKS: Record<string, string> = {
    intel_report_limiting_markers: 'report_id',
    warrant_limiting_markers: 'warrant_id',
    intel_bulletin_limiting_markers: 'bulletin_id',
};

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
            cur += ch;
            if (ch === '\\') { cur += s[++i] ?? ''; continue; }
            if (ch === '"') quoted = false;
            continue;
        }
        if (ch === '"') { quoted = true; cur += ch; continue; }
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

/** A link embed: its marker ids (`marker_id`) and/or the marker row (`marker:security_limiting_markers(id[, …])`). */
interface Embed { key: string; link: string; markerId: boolean; marker: string[] | null; toOne?: boolean; standing?: string[] }
interface SelectSpec { columns: string[]; embeds: Embed[] }

function parseSelect(select: string, table: string): SelectSpec | PgError {
    const cols = schemaColumns().get(table);
    if (!cols) return { code: '42P01', message: `relation ${table} does not exist` };
    const spec: SelectSpec = { columns: [], embeds: [] };
    for (const item of splitTop(select.replace(/\s+/g, ' '))) {
        if (item.includes('*')) return { code: '42501', message: 'wildcard select (Rule 1)' };
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)(?:!([A-Za-z_]\w*(?:!inner)?))?(?:\((.*)\))?$/s.exec(item);
        if (!m) return { code: 'PGRST100', message: `unparseable select item ${item}` };
        const [, alias, name, hint, inner] = m;
        if (hint !== undefined && inner === undefined) return { code: 'PGRST100', message: `unparseable select item ${item}` };
        if (inner === undefined) {
            if (alias) return { code: 'PGRST100', message: 'column alias not modelled' };
            if (!cols.has(name)) return { code: '42703', message: `column ${table}.${name} does not exist` };
            spec.columns.push(name);
            continue;
        }
        if (!LINKS[name]) {
            const target = schemaColumns().get(name);
            if (!target) return { code: 'PGRST200', message: `no relationship ${table} -> ${name} modelled` };
            for (const part of splitTop(inner)) {
                if (!target.has(part.trim())) return { code: '42703', message: `column ${name}.${part.trim()} does not exist` };
            }
            const standing = table === 'intel_subjects' && name === 'intel_standings' ? splitTop(inner).map((c) => c.trim()) : undefined;
            spec.embeds.push({ key: alias ?? name, link: name, markerId: false, marker: null, toOne: true, standing });
            continue;
        }
        let markerId = false;
        let marker: string[] | null = null;
        for (const part of splitTop(inner)) {
            const nested = /^marker:security_limiting_markers\((.*)\)$/s.exec(part.trim());
            if (part.trim() === 'marker_id') markerId = true;
            else if (nested) marker = splitTop(nested[1]).map((c) => c.trim());
            else return { code: 'PGRST100', message: `embed column ${part} not modelled` };
        }
        spec.embeds.push({ key: alias ?? name, link: name, markerId, marker });
    }
    return spec;
}

type Pred = (r: Row) => boolean;

function unquote(v: string): string {
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(.)/g, '$1');
    return v;
}

/**
 * An instant as microseconds since the epoch, as Postgres keeps it (six places; a JavaScript Date keeps three), or null when
 * the text is not an instant. Two instants inside one millisecond compare by their microseconds, never as strings, so a
 * cursor that dropped its microseconds is caught here as it would be by the database.
 */
function instantMicros(s: string): number | null {
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
    if (!m) return null;
    let zone = m[4] ?? 'Z';
    if (/^[+-]\d{2}$/.test(zone)) zone += ':00';
    else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
    const base = Date.parse(`${m[1]}T${m[2]}${zone}`);
    if (!Number.isFinite(base)) return null;
    return base * 1000 + Number((m[3] ?? '').padEnd(6, '0').slice(0, 6));
}

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
    const as = String(a);
    const bs = String(b);
    const am = instantMicros(as);
    const bm = instantMicros(bs);
    if (am !== null && bm !== null) return am - bm;
    const at = Date.parse(as);
    const bt = Date.parse(bs);
    if (/^\d{4}-\d{2}-\d{2}/.test(as) && /^\d{4}-\d{2}-\d{2}/.test(bs) && Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
    return as < bs ? -1 : as > bs ? 1 : 0;
}

const isNull = (v: unknown): boolean => v === null || v === undefined;

function condition(expr: string, cols: Set<string>): Pred | PgError {
    const nested = /^(and|or)\((.*)\)$/s.exec(expr);
    if (nested) {
        const parts = splitTop(nested[2]).map((p) => condition(p, cols));
        const bad = parts.find((p): p is PgError => typeof p !== 'function');
        if (bad) return bad;
        const preds = parts as Pred[];
        return nested[1] === 'and' ? (r) => preds.every((p) => p(r)) : (r) => preds.some((p) => p(r));
    }
    const first = expr.indexOf('.');
    if (first < 0) return { code: 'PGRST100', message: `unparseable condition ${expr}` };
    const col = expr.slice(0, first);
    let rest = expr.slice(first + 1);
    if (!cols.has(col)) return { code: '42703', message: `column ${col} does not exist` };
    let negate = false;
    if (rest.startsWith('not.')) { negate = true; rest = rest.slice(4); }
    const dot = rest.indexOf('.');
    if (dot < 0) return { code: 'PGRST100', message: `unparseable condition ${expr}` };
    const op = rest.slice(0, dot);
    const raw = rest.slice(dot + 1);
    let pred: Pred;
    switch (op) {
        case 'is':
            if (raw !== 'null') return { code: 'PGRST100', message: 'is.<non-null> not modelled' };
            pred = (r) => isNull(r[col]);
            break;
        case 'eq': pred = (r) => !isNull(r[col]) && String(r[col]) === unquote(raw); break;
        case 'neq': pred = (r) => !isNull(r[col]) && String(r[col]) !== unquote(raw); break;
        case 'lt': pred = (r) => !isNull(r[col]) && compare(r[col], unquote(raw)) < 0; break;
        case 'lte': pred = (r) => !isNull(r[col]) && compare(r[col], unquote(raw)) <= 0; break;
        case 'gt': pred = (r) => !isNull(r[col]) && compare(r[col], unquote(raw)) > 0; break;
        case 'gte': pred = (r) => !isNull(r[col]) && compare(r[col], unquote(raw)) >= 0; break;
        case 'in': {
            const list = /^\((.*)\)$/s.exec(raw);
            if (!list) return { code: 'PGRST100', message: 'failed to parse in list' };
            const vals = splitTop(list[1]).map(unquote);
            pred = (r) => !isNull(r[col]) && vals.includes(String(r[col]));
            break;
        }
        case 'ilike': {
            // SQL ILIKE with its default escape: a backslash makes the next character literal (escapeLikePattern's `\_`).
            // PostgREST first turns every `*` into `%`, an escaped one too (`\*` reaches the database as a literal `%`).
            const p = unquote(raw).replace(/\*/g, '%');
            const lit = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            let re = '';
            for (let i = 0; i < p.length; i++) {
                const ch = p[i];
                if (ch === '\\') { re += lit(p[++i] ?? ''); continue; }
                re += ch === '%' ? '.*' : ch === '_' ? '.' : lit(ch);
            }
            const rx = new RegExp(`^${re}$`, 'is');
            pred = (r) => typeof r[col] === 'string' && rx.test(r[col] as string);
            break;
        }
        case 'cs': {
            const set = /^\{(.*)\}$/s.exec(raw);
            if (!set) return { code: 'PGRST100', message: 'cs value not modelled' };
            const want = set[1] === '' ? [] : set[1].split(',').map((x) => unquote(x.trim()));
            pred = (r) => Array.isArray(r[col]) && want.every((w) => (r[col] as unknown[]).map(String).includes(w));
            break;
        }
        case 'imatch': {
            let re: RegExp;
            try { re = new RegExp(unquote(raw), 'i'); } catch { return { code: '2201B', message: 'invalid regular expression' }; }
            pred = (r) => typeof r[col] === 'string' && re.test(r[col] as string);
            break;
        }
        default:
            return { code: 'PGRST100', message: `operator ${op} not modelled` };
    }
    if (!negate) return pred;
    // SQL three-valued logic: NOT of a comparison on NULL is still not true (only `not.is.null` is true on a value).
    if (op === 'is') return (r) => !pred(r);
    return (r) => !isNull(r[col]) && !pred(r);
}

export interface Recorded { table: string; select: string; head: boolean; calls: Array<[string, ...unknown[]]>; orders: Array<{ col: string; ascending: boolean }>; limit: number | null }

export interface IntelReadsFakeState {
    tables: Record<string, Row[]>;
    maxRows: number;
    faults: Record<string, PgError>;
    requests: Recorded[];
    rpc: Record<string, (args: Row) => Answer>;
    rpcCalls: Array<{ fn: string; args: Row }>;
}

export function makeIntelReadsFake(tables: Record<string, Row[]> = {}, opts: { maxRows?: number } = {}) {
    const state: IntelReadsFakeState = {
        tables: Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
        maxRows: opts.maxRows ?? 1000,
        faults: {},
        requests: [],
        rpc: {},
        rpcCalls: [],
    };

    function execute(req: Recorded, single: boolean): Answer {
        state.requests.push(req);
        if (state.faults[req.table]) return { data: null, error: state.faults[req.table] };
        const cols = schemaColumns().get(req.table);
        if (!cols) return { data: null, error: { code: '42P01', message: `relation ${req.table} does not exist` } };
        const spec = parseSelect(req.select, req.table);
        if ('code' in spec) return { data: null, error: spec };
        if (spec.embeds.some((e) => e.standing) && state.faults.intel_standings) return { data: null, error: state.faults.intel_standings };
        const embedKeys = new Map(spec.embeds.map((e) => [e.key, e]));
        const preds: Pred[] = [];
        const embedNotIn = new Map<string, Set<number>>();
        const embedEmpty = new Map<string, boolean>();
        for (const [method, ...args] of req.calls) {
            const col = String(args[0]);
            const dot = col.indexOf('.');
            const aliasKey = dot > 0 ? col.slice(0, dot) : col;
            if ((method === 'not' || method === 'is') && (dot > 0 || embedKeys.has(col))) {
                if (!embedKeys.has(aliasKey)) return { data: null, error: { code: 'PGRST108', message: `'${aliasKey}' is not an embedded resource in this request` } };
                if (embedKeys.get(aliasKey)?.toOne) return { data: null, error: { code: 'PGRST100', message: 'a filter on a to-one embed is not modelled' } };
                if (method === 'not' && dot > 0) {
                    if (col.slice(dot + 1) !== 'marker_id' || args[1] !== 'in') return { data: null, error: { code: 'PGRST100', message: 'embedded filter not modelled' } };
                    const list = /^\((.*)\)$/s.exec(String(args[2]));
                    if (!list) return { data: null, error: { code: 'PGRST100', message: 'failed to parse filter' } };
                    const ids = list[1].split(',').map((x) => x.trim()).filter((x) => x !== '');
                    if (ids.some((x) => !/^-?\d+$/.test(x))) return { data: null, error: { code: '22P02', message: 'invalid input syntax for type integer' } };
                    embedNotIn.set(aliasKey, new Set(ids.map(Number)));
                } else if (method === 'is') {
                    if (args[1] !== null) return { data: null, error: { code: 'PGRST100', message: 'embed=is.<non-null> not modelled' } };
                    embedEmpty.set(aliasKey, true);
                } else {
                    if (args[1] !== 'is' || args[2] !== null) return { data: null, error: { code: 'PGRST100', message: 'embed=not.<op> not modelled' } };
                    embedEmpty.set(aliasKey, false);
                }
                continue;
            }
            // A report's own subject by its handle, through the inner embed intel:search's second read names.
            if (method === 'ilike' && col === 'subject.handle' && req.table === 'intel_reports') {
                if (!req.select.includes('subject:intel_subjects!intel_reports_subject_fkey!inner(handle)')) return { data: null, error: { code: 'PGRST108', message: "'subject' is not an inner embed in this request" } };
                const rx = new RegExp(String(args[1]).replace(/^%|%$/g, ''), 'i');
                const on = new Set((state.tables.intel_subjects ?? []).filter((s) => rx.test(String(s.handle))).map((s) => s.id));
                preds.push((r) => on.has(r.subject_id));
                continue;
            }
            if (method === 'or') {
                const parts = splitTop(String(args[0])).map((p) => condition(p, cols));
                const bad = parts.find((p): p is PgError => typeof p !== 'function');
                if (bad) return { data: null, error: bad };
                const ps = parts as Pred[];
                preds.push((r) => ps.some((p) => p(r)));
                continue;
            }
            if (!cols.has(col)) return { data: null, error: { code: '42703', message: `column ${req.table}.${col} does not exist` } };
            const v = args[1];
            switch (method) {
                case 'eq': preds.push((r) => !isNull(r[col]) && r[col] === v); break;
                case 'neq': preds.push((r) => !isNull(r[col]) && r[col] !== v); break;
                case 'gt': preds.push((r) => !isNull(r[col]) && compare(r[col], v) > 0); break;
                case 'gte': preds.push((r) => !isNull(r[col]) && compare(r[col], v) >= 0); break;
                case 'lt': preds.push((r) => !isNull(r[col]) && compare(r[col], v) < 0); break;
                case 'lte': preds.push((r) => !isNull(r[col]) && compare(r[col], v) <= 0); break;
                case 'in': preds.push((r) => Array.isArray(v) && !isNull(r[col]) && v.includes(r[col])); break;
                case 'ilike': {
                    // SQL ILIKE with the escapes escapeLikePattern writes (a backslash makes the next character literal).
                    const lit = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    let re = '';
                    const p = String(v);
                    for (let i = 0; i < p.length; i++) {
                        const ch = p[i];
                        if (ch === '\\') { re += lit(p[++i] ?? ''); continue; }
                        re += ch === '%' ? '.*' : ch === '_' ? '.' : lit(ch);
                    }
                    const rx = new RegExp(`^${re}$`, 'is');
                    preds.push((r) => typeof r[col] === 'string' && rx.test(r[col] as string));
                    break;
                }
                case 'is': preds.push((r) => (v === null ? isNull(r[col]) : r[col] === v)); break;
                case 'not': {
                    if (args[1] === 'is' && args[2] === null) { preds.push((r) => !isNull(r[col])); break; }
                    if (args[1] === 'eq') { preds.push((r) => !isNull(r[col]) && r[col] !== args[2]); break; }
                    return { data: null, error: { code: 'PGRST100', message: `not.${String(args[1])} not modelled` } };
                }
                default: return { data: null, error: { code: 'PGRST100', message: `filter ${method} not modelled` } };
            }
        }
        const linksOf = (row: Row, e: Embed): number[] => {
            const fk = LINKS[e.link];
            const notIn = embedNotIn.get(e.key);
            return (state.tables[e.link] ?? [])
                .filter((l) => l[fk] === row.id)
                .map((l) => l.marker_id as number)
                .filter((mk) => !notIn || !notIn.has(mk));
        };
        let rows = (state.tables[req.table] ?? []).filter((r) => {
            if (!preds.every((p) => p(r))) return false;
            for (const [key, empty] of embedEmpty) {
                const e = embedKeys.get(key) as Embed;
                if ((linksOf(r, e).length === 0) !== empty) return false;
            }
            return true;
        });
        if (req.head) return { data: null, error: null, count: rows.length };
        rows = [...rows].sort((a, b) => {
            for (const o of req.orders.length > 0 ? req.orders : [{ col: 'id', ascending: true }]) {
                const c = compare(a[o.col], b[o.col]);
                if (c !== 0) return o.ascending ? c : -c;
            }
            return 0;
        });
        rows = rows.slice(0, Math.min(req.limit ?? Infinity, state.maxRows));
        const data = rows.map((r) => {
            const out: Row = {};
            for (const c of spec.columns) out[c] = r[c] === undefined ? null : r[c];
            for (const e of spec.embeds) {
                if (e.standing) {
                    const wanted = e.standing;
                    out[e.key] = (state.tables.intel_standings ?? []).filter((s) => s.organization_id === r.organization_id && s.subject_id === r.id)
                        .map((s) => Object.fromEntries(wanted.map((c) => [c, s[c] === undefined ? null : s[c]])));
                    continue;
                }
                if (e.toOne) { out[e.key] = null; continue; }
                out[e.key] = linksOf(r, e).map((marker_id) => ({
                    ...(e.markerId ? { marker_id } : {}),
                    ...(e.marker ? { marker: Object.fromEntries(e.marker.map((c) => [c, c === 'id' ? marker_id : c === 'name' ? `Marker ${marker_id}` : c === 'code' ? `M${marker_id}` : null])) } : {}),
                }));
            }
            return out;
        });
        if (single) {
            if (data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
            return { data: data[0] ?? null, error: null };
        }
        return { data, error: null };
    }

    function builder(table: string) {
        const req: Recorded = { table, select: '', head: false, calls: [], orders: [], limit: null };
        let single = false;
        const b: Record<string, unknown> = {};
        const record = (method: string) => (...args: unknown[]) => { req.calls.push([method, ...args]); return b; };
        for (const m of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'not', 'is', 'ilike']) b[m] = record(m);
        b.select = (s: string, o?: { count?: string; head?: boolean }) => { req.select = s; req.head = o?.head === true; return b; };
        b.order = (col: string, o?: { ascending?: boolean }) => { req.orders.push({ col, ascending: o?.ascending !== false }); return b; };
        b.limit = (n: number) => { req.limit = n; return b; };
        b.maybeSingle = () => { single = true; return b; };
        b.then = (onF: (v: Answer) => unknown, onR?: (e: unknown) => unknown) => {
            try {
                return Promise.resolve(execute(req, single)).then(onF, onR);
            } catch (e) {
                return Promise.reject(e).then(onF, onR);
            }
        };
        return b;
    }

    const client = {
        from: (table: string) => builder(table),
        rpc: (fn: string, args: Row) => {
            state.rpcCalls.push({ fn, args });
            const handler = state.rpc[fn];
            return Promise.resolve(handler ? handler(args) : { data: null, error: { code: '42883', message: `function ${fn} does not exist` } });
        },
    };
    return { state, client };
}

// ── Fixture builders (the schema's columns, sensible defaults) ─────────────────────────────────────────────────────

export const ORG = '00000000-0000-4000-8000-000000000001';
export const OTHER_ORG = '00000000-0000-4000-8000-000000000002';

let seq = 0;
const nextUuid = (prefix: string): string => {
    seq += 1;
    return `${prefix.padEnd(8, '0').slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`;
};

export function subject(over: Row = {}): Row {
    return {
        id: nextUuid('5ab1ec70'), organization_id: ORG, kind: 'person', handle: `Handle${seq}`, handle_key: `handle${seq}`,
        request_only: false, override_word: null, override_reason: null, override_level: null, override_by: null, override_at: null,
        standing_rev: 0, stale_at: null, created_at: '2026-09-01T00:00:00.000Z', updated_at: '2026-09-01T00:00:00.000Z', ...over,
    };
}

export function record(subjectId: string, over: Row = {}): Row {
    return {
        id: nextUuid('4ec04d00'), organization_id: ORG, subject_id: subjectId, target_id: 'Handle', subject_type: 'Person',
        threat_level: 'None', record_kind: 'report', origin: 'local', review_state: 'accepted', sureness: 'first_hand',
        suggested_level: null, classification_level: 0, summary: 'A sighting', tags: [], evidence_urls: [], external_author: null,
        external_id: null, affiliated_org: null, platform_location_id: null, place_text: null, occurred_at: null,
        created_at: `2026-10-0${1 + (seq % 9)}T10:00:00.000Z`, created_by_id: 100, source_feed_id: null, source_organization_id: null,
        accepted_at: '2026-10-01T11:00:00.000Z', accepted_by: 200, rejected_at: null, rejected_by: null, rejected_reason: null,
        withdrawn_at: null, weightless: false, carried_threat: null, task_id: null, request_id: null, bulletin_id: null, ends_at: null,
        ...over,
    };
}

export function advisory(subjectId: string | null, over: Row = {}): Row {
    return {
        id: nextUuid('ad715000'), organization_id: ORG, subject_id: subjectId, target_rsi_handle: 'Handle', reason: 'Fired on a hauler',
        action: 'High Caution', severity: 'high', instruction: 'Do not engage alone', status: 'Active', notes: null, uec_reward: 0,
        issued_by: 300, claimed_by: null, claimed_at: null, classification_level: 0, closed_at: null, closed_by: null,
        closed_reason: null, review_due_at: null, review_flagged_at: null, source_feed_id: null, source_label: null,
        external_id: null, created_at: `2026-10-0${1 + (seq % 9)}T09:00:00.000Z`, updated_at: '2026-10-01T09:00:00.000Z', ...over,
    };
}

export function standing(subjectId: string, over: Row = {}): Row {
    return {
        subject_id: subjectId, organization_id: ORG, score: 6, decay_words: ['hostile', 'caution', 'watch', 'unknown'],
        decay_at: ['2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z', '2026-12-15T00:00:00.000Z', '2027-02-13T00:00:00.000Z'],
        override_word: null, confidence: 'corroborated', reporters: 2, lines: [], max_level: 0, markers: [], clock_at: '2026-10-01T00:00:00.000Z',
        held: false, rev: 1, computed_at: '2026-10-10T00:00:00.000Z', ...over,
    };
}

export function user(id: number, over: Row = {}): Row {
    return { id, organization_id: ORG, name: `Member ${id}`, avatar_url: null, ...over };
}

export const NOW = '2026-10-14T12:00:00.000Z';

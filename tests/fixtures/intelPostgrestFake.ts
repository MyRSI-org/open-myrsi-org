// It EVALUATES the query over fixture rows rather than echoing them, so a test asserts what the
// database would answer.
//
//   - SELECT: the column list is parsed. A plain column the table does not have, a wildcard, or
//     an embed of a relation the fake does not know resolves `{ data: null, error }` (42703 /
//     PGRST200), as PostgREST does; it never throws. Column lists come from
//     lib/db/exportColumns.ts.
//   - EMBEDDED FILTERS (PostgREST >= v11, proven live for this shape by probe-antijoin.mjs):
//     `.not('<alias>.marker_id', 'in', '(…)')` filters ONLY the rows of the embed that carries
//     that alias; `.is('<alias>', null)` keeps a parent row only when that filtered embed is
//     EMPTY. Another embed of the same relation (the plain
//     `intel_report_limiting_markers(marker:…)`) is untouched. A filter naming an alias the
//     select does not embed resolves PGRST108. `ignoreEmbedFilters` models a PostgREST that
//     silently ignores both (the case the JS tripwire exists for).
//   - `.or()` strings are parsed and evaluated (is.null, eq, lt, lte, ilike with % and _, cs on
//     arrays, and(...)); an unknown operator or column resolves an error.
//   - ORDER is applied as given. With no `.order()`, rows come back in id order, which is not
//     recency, so a missing order is observable.
//   - LIMIT: `min(limit, maxRows)` — PostgREST's max-rows trims every response (default 1,000).
//   - `failWith` makes every read resolve that error. Every executed request lands in `requests`,
//     and the ids of every intel_reports row the fake RETURNED land in `served`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';

export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string }

export interface IntelFixtureReport {
    id: string;
    organization_id: string;
    target_id: string;
    subject_type: string;
    threat_level: string;
    tags: string[];
    summary: string;
    classification_level: number | null;
    created_at: string;
    created_by_id: number | null;
    /** Limiting marker ids linked in intel_report_limiting_markers. */
    markers: number[];
    /** The handle of the subject it is on now, where an officer moved it (left out: the handle it was filed under). */
    on_handle?: string;
}

export interface RecordedRequest {
    table: string;
    select: string;
    /** Every filter call in order: [method, ...args]. */
    calls: Array<[string, ...unknown[]]>;
    orders: Array<{ col: string; ascending: boolean }>;
    limit: number | null;
}

export interface IntelFakeState {
    reports: IntelFixtureReport[];
    maxRows: number;
    failWith: PgError | null;
    ignoreEmbedFilters: boolean;
    requests: RecordedRequest[];
    served: string[];
}

function columnsOf(table: string): Set<string> {
    const list = EXPORT_COLUMNS[table];
    if (!list) throw new Error(`EXPORT_COLUMNS has no entry for ${table}`);
    return new Set(list.split(',').map((c) => c.trim()).filter(Boolean));
}

const REPORT_COLS = columnsOf('intel_reports');
const LINK_COLS = columnsOf('intel_report_limiting_markers');
const MARKER_COLS = columnsOf('security_limiting_markers');
const USER_COLS = columnsOf('users');
const FEED_COLS = columnsOf('trusted_intel_feeds');
const SUBJECT_COLS = columnsOf('intel_subjects');

/** Split on commas at parenthesis depth 0, outside a double-quoted value (a backslash escapes inside one). */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    let quoted = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
            cur += ch;
            if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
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

/** A logic-tree value as PostgREST reads it: a double-quoted one unquoted (`\"` and `\\` unescaped), else as written. */
function treeValue(raw: string): string {
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\(["\\])/g, '$1');
    return raw;
}

interface EmbedSpec { key: string; relation: string; hint: string | null; inner: SelectSpec }
interface SelectSpec { columns: string[]; embeds: EmbedSpec[] }

const RELATION_COLS: Record<string, Set<string>> = {
    users: USER_COLS,
    trusted_intel_feeds: FEED_COLS,
    intel_report_limiting_markers: LINK_COLS,
    security_limiting_markers: MARKER_COLS,
    intel_subjects: SUBJECT_COLS,
};

function parseSelect(select: string, cols: Set<string>, relationCols: (name: string) => Set<string> | undefined = (n) => RELATION_COLS[n]): SelectSpec | PgError {
    const spec: SelectSpec = { columns: [], embeds: [] };
    const seen = new Set<string>();
    for (const item of splitTop(select.replace(/\s+/g, ' '))) {
        if (item === '*' || item.includes('*')) return { code: '42501', message: 'wildcard select (Rule 1)' };
        // An embed may name its key and its join both (`relation!key!inner(…)`): the join is the hint kept.
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)(?:!([A-Za-z_]\w*))?(?:!([A-Za-z_]\w*))?(?:\((.*)\))?$/s.exec(item);
        if (!m) return { code: 'PGRST100', message: `unparseable select item ${item}` };
        const [, alias, name, first, second, inner] = m;
        const hint = second ?? first;
        if (inner === undefined) {
            if (alias) return { code: 'PGRST100', message: 'column alias not modelled' };
            if (!cols.has(name)) return { code: '42703', message: `column ${name} does not exist` };
            spec.columns.push(name);
            seen.add(name);
            continue;
        }
        const relCols = relationCols(name);
        if (!relCols) return { code: 'PGRST200', message: `no relationship ${name}` };
        const innerSpec = parseSelect(inner, relCols, relationCols);
        if ('code' in innerSpec) return innerSpec;
        const key = alias ?? name;
        if (seen.has(key)) return { code: 'PGRST100', message: `duplicate key ${key}` };
        seen.add(key);
        spec.embeds.push({ key, relation: name, hint: hint ?? null, inner: innerSpec });
    }
    return spec;
}

/** SQL LIKE → a regex over the whole value (ILIKE, the default: case-insensitive). */
function likeRegex(pattern: string, insensitive = true): RegExp {
    let re = '';
    for (const ch of pattern) {
        if (ch === '%') re += '.*';
        else if (ch === '_') re += '.';
        else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`, insensitive ? 'is' : 's');
}

type Pred = (r: Row) => boolean;

const isNull = (v: unknown): boolean => v === null || v === undefined;

/** One operator over a column's value, or the refusal: an operator the fake does not model is an error, never a pass. */
function operatorPred(op: string, rawVal: string): ((v: unknown) => boolean) | PgError {
    const val = treeValue(rawVal);
    switch (op) {
        case 'is':
            if (val === 'null') return isNull;
            if (val === 'true') return (v) => v === true;
            if (val === 'false') return (v) => v === false;
            return { code: 'PGRST100', message: `is.${val} not modelled` };
        case 'eq': return (v) => !isNull(v) && String(v) === val;
        case 'neq': return (v) => !isNull(v) && String(v) !== val;
        case 'gt': return (v) => !isNull(v) && compare(v, val) > 0;
        case 'gte': return (v) => !isNull(v) && compare(v, val) >= 0;
        case 'lt': return (v) => !isNull(v) && compare(v, val) < 0;
        case 'lte': return (v) => !isNull(v) && compare(v, val) <= 0;
        case 'in': {
            const list = /^\((.*)\)$/s.exec(rawVal);
            if (!list) return { code: 'PGRST100', message: 'failed to parse filter (in)' };
            const items = splitTop(list[1]).map(treeValue);
            return (v) => !isNull(v) && items.includes(String(v));
        }
        // PostgREST turns every `*` in a LIKE pattern into `%`.
        case 'like': { const re = likeRegex(val.replace(/\*/g, '%'), false); return (v) => typeof v === 'string' && re.test(v); }
        case 'ilike': { const re = likeRegex(val.replace(/\*/g, '%')); return (v) => typeof v === 'string' && re.test(v); }
        // `~*`: an unanchored, case-insensitive ARE. The values this codebase sends are escaped literals (lib/pgrest.ts
        // escapeRegexLiteral), which read the same as a JS pattern.
        case 'imatch': case 'match': {
            let re: RegExp;
            try { re = new RegExp(val, op === 'imatch' ? 'is' : 's'); } catch { return { code: '2201B', message: 'invalid regular expression' }; }
            return (v) => typeof v === 'string' && re.test(v);
        }
        case 'cs': {
            const inner = /^\{(.*)\}$/s.exec(val);
            if (!inner) return { code: 'PGRST100', message: 'cs value not modelled' };
            const want = inner[1];
            return (v) => Array.isArray(v) && (v as unknown[]).includes(want);
        }
        default:
            return { code: 'PGRST100', message: `operator ${op} not modelled` };
    }
}

function condition(expr: string, cols: Set<string>): Pred | PgError {
    const logic = /^(and|or)\((.*)\)$/s.exec(expr);
    if (logic) {
        const parts = splitTop(logic[2]).map((p) => condition(p, cols));
        const bad = parts.find((p): p is PgError => typeof p !== 'function');
        if (bad) return bad;
        const preds = parts as Pred[];
        return logic[1] === 'and' ? (r) => preds.every((p) => p(r)) : (r) => preds.some((p) => p(r));
    }
    const first = expr.indexOf('.');
    const second = expr.indexOf('.', first + 1);
    if (first < 0 || second < 0) return { code: 'PGRST100', message: `unparseable condition ${expr}` };
    const col = expr.slice(0, first);
    if (!cols.has(col)) return { code: '42703', message: `column ${col} does not exist` };
    let op = expr.slice(first + 1, second);
    let rest = expr.slice(second + 1);
    let negate = false;
    if (op === 'not') {
        const third = rest.indexOf('.');
        if (third < 0) return { code: 'PGRST100', message: `unparseable condition ${expr}` };
        negate = true;
        op = rest.slice(0, third);
        rest = rest.slice(third + 1);
    }
    const pred = operatorPred(op, rest);
    if (typeof pred !== 'function') return pred;
    // SQL's three-valued logic: NOT of a comparison on NULL is still not true (`is` is two-valued).
    if (negate) return op === 'is' ? (r) => !pred(r[col]) : (r) => !isNull(r[col]) && !pred(r[col]);
    return (r) => pred(r[col]);
}

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
    const as = String(a);
    const bs = String(b);
    return as < bs ? -1 : as > bs ? 1 : 0;
}

export function makeIntelFake(opts: { maxRows?: number } = {}) {
    const state: IntelFakeState = {
        reports: [],
        maxRows: opts.maxRows ?? 1000,
        failWith: null,
        ignoreEmbedFilters: false,
        requests: [],
        served: [],
    };

    function execute(req: RecordedRequest): { data: unknown; error: PgError | null } {
        // Every report read first reads the org's blocked sources. None is blocked here, and that read is not one of the
        // report requests these tests inspect.
        if (req.table === 'intel_source_tiers') return { data: [], error: null };
        state.requests.push(req);
        if (req.table !== 'intel_reports') throw new Error(`intelPostgrestFake: table ${req.table} is not modelled`);
        if (state.failWith) return { data: null, error: state.failWith };
        const spec = parseSelect(req.select, REPORT_COLS);
        if ('code' in spec) return { data: null, error: spec };

        const embedKeys = new Set(spec.embeds.map((e) => e.key));
        const parentPreds: Pred[] = [];
        const embedNotIn = new Map<string, Set<number>>();
        const embedIsNull = new Set<string>();

        for (const [method, ...args] of req.calls) {
            const col = String(args[0]);
            const dot = col.indexOf('.');
            if ((method === 'not' || method === 'is') && (dot > 0 || embedKeys.has(col) || !REPORT_COLS.has(col))) {
                const key = dot > 0 ? col.slice(0, dot) : col;
                if (!embedKeys.has(key)) return { data: null, error: { code: 'PGRST108', message: `'${key}' is not an embedded resource in this request` } };
                if (method === 'not') {
                    const embedCol = col.slice(dot + 1);
                    if (!LINK_COLS.has(embedCol)) return { data: null, error: { code: '42703', message: `column ${embedCol} does not exist` } };
                    if (args[1] !== 'in') return { data: null, error: { code: 'PGRST100', message: 'embedded not.<op> not modelled' } };
                    const list = /^\((.*)\)$/s.exec(String(args[2]));
                    if (!list) return { data: null, error: { code: 'PGRST100', message: 'failed to parse filter' } };
                    const ids = list[1].split(',').map((x) => x.trim());
                    if (ids.some((x) => !/^-?\d+$/.test(x))) return { data: null, error: { code: '22P02', message: 'invalid input syntax for type integer' } };
                    embedNotIn.set(key, new Set(ids.map(Number)));
                } else {
                    if (args[1] !== null) return { data: null, error: { code: 'PGRST100', message: 'embed=is.<non-null> not modelled' } };
                    embedIsNull.add(key);
                }
                continue;
            }
            // The inner embed of the subject a report is on, by its handle (intel:search's second read).
            if (method === 'ilike' && col === 'subject.handle') {
                if (!spec.embeds.some((e) => e.key === 'subject' && e.relation === 'intel_subjects' && e.hint === 'inner')) return { data: null, error: { code: 'PGRST108', message: "'subject' is not an inner embed in this request" } };
                const re = likeRegex(String(args[1]));
                parentPreds.push((r) => re.test(String(r.on_handle ?? r.target_id)));
                continue;
            }
            if (method === 'or') {
                const parts = splitTop(String(args[0])).map((p) => condition(p, REPORT_COLS));
                const bad = parts.find((p): p is PgError => typeof p !== 'function');
                if (bad) return { data: null, error: bad };
                const preds = parts as Pred[];
                parentPreds.push((r) => preds.some((p) => p(r)));
                continue;
            }
            if (!REPORT_COLS.has(col)) return { data: null, error: { code: '42703', message: `column ${col} does not exist` } };
            const v = args[1];
            switch (method) {
                case 'eq': parentPreds.push((r) => r[col] === v); break;
                case 'gt': parentPreds.push((r) => r[col] !== null && r[col] !== undefined && compare(r[col], v) > 0); break;
                case 'lt': parentPreds.push((r) => r[col] !== null && r[col] !== undefined && compare(r[col], v) < 0); break;
                case 'lte': parentPreds.push((r) => r[col] !== null && r[col] !== undefined && compare(r[col], v) <= 0); break;
                case 'gte': parentPreds.push((r) => r[col] !== null && r[col] !== undefined && compare(r[col], v) >= 0); break;
                case 'in': parentPreds.push((r) => Array.isArray(v) && v.includes(r[col])); break;
                case 'contains': parentPreds.push((r) => Array.isArray(r[col]) && Array.isArray(v) && v.every((x) => (r[col] as unknown[]).includes(x))); break;
                case 'is': parentPreds.push((r) => (v === null ? r[col] === null || r[col] === undefined : r[col] === v)); break;
                // `not.eq` (record_kind is never a decision record off the board). A fixture row with no record_kind is a
                // report (024's NOT NULL default); otherwise SQL's three-valued logic: NULL is not "not equal".
                case 'not': {
                    if (args[1] !== 'eq') return { data: null, error: { code: 'PGRST100', message: `not.${String(args[1])} not modelled` } };
                    const val = (r: Row): unknown => (r[col] === undefined && col === 'record_kind' ? 'report' : r[col]);
                    parentPreds.push((r) => val(r) !== null && val(r) !== undefined && String(val(r)) !== String(args[2]));
                    break;
                }
                default: return { data: null, error: { code: 'PGRST100', message: `filter ${method} not modelled` } };
            }
        }

        const linksOf = (rep: IntelFixtureReport, key: string): number[] => {
            const notIn = state.ignoreEmbedFilters ? undefined : embedNotIn.get(key);
            return rep.markers.filter((m) => !notIn || !notIn.has(m));
        };

        let rows = state.reports.filter((rep) => {
            const r = rep as unknown as Row;
            if (!parentPreds.every((p) => p(r))) return false;
            if (!state.ignoreEmbedFilters) {
                for (const key of embedIsNull) if (linksOf(rep, key).length > 0) return false;
            }
            return true;
        });

        if (req.orders.length > 0) {
            rows = [...rows].sort((a, b) => {
                for (const o of req.orders) {
                    const c = compare((a as unknown as Row)[o.col], (b as unknown as Row)[o.col]);
                    if (c !== 0) return o.ascending ? c : -c;
                }
                return 0;
            });
        } else {
            rows = [...rows].sort((a, b) => compare(a.id, b.id));
        }
        rows = rows.slice(0, Math.min(req.limit ?? Infinity, state.maxRows));

        const data = rows.map((rep) => {
            const out: Row = {};
            for (const c of spec.columns) out[c] = (rep as unknown as Row)[c];
            for (const e of spec.embeds) {
                if (e.relation === 'users') {
                    out[e.key] = rep.created_by_id === null ? null
                        : Object.fromEntries(e.inner.columns.map((c) => [c, c === 'id' ? rep.created_by_id : c === 'name' ? `Author ${rep.created_by_id}` : null]));
                } else if (e.relation === 'intel_subjects') {
                    out[e.key] = { handle: rep.on_handle ?? rep.target_id };
                } else if (e.relation === 'trusted_intel_feeds') {
                    out[e.key] = null;
                } else if (e.relation === 'intel_report_limiting_markers') {
                    out[e.key] = linksOf(rep, e.key).map((markerId) => {
                        const link: Row = {};
                        for (const c of e.inner.columns) link[c] = c === 'marker_id' ? markerId : c === 'report_id' ? rep.id : null;
                        for (const m of e.inner.embeds) {
                            link[m.key] = Object.fromEntries(m.inner.columns.map((c) => [c,
                                c === 'id' ? markerId : c === 'name' ? `Marker ${markerId}` : c === 'code' ? `M${markerId}` : c === 'sync_restricted' ? false : '']));
                        }
                        return link;
                    });
                }
            }
            return out;
        });
        state.served.push(...rows.map((r) => r.id));
        return { data, error: null };
    }

    function builder(table: string) {
        const req: RecordedRequest = { table, select: '', calls: [], orders: [], limit: null };
        const b: Record<string, unknown> = {};
        const record = (method: string) => (...args: unknown[]) => { req.calls.push([method, ...args]); return b; };
        for (const m of ['eq', 'gt', 'lt', 'lte', 'gte', 'in', 'contains', 'or', 'not', 'is', 'ilike']) b[m] = record(m);
        b.select = (s: string) => { req.select = s; return b; };
        b.order = (col: string, o?: { ascending?: boolean }) => { req.orders.push({ col, ascending: o?.ascending !== false }); return b; };
        b.limit = (n: number) => { req.limit = n; return b; };
        b.then = (onF: (v: { data: unknown; error: PgError | null }) => unknown, onR?: (e: unknown) => unknown) => {
            try {
                return Promise.resolve(execute(req)).then(onF, onR);
            } catch (e) {
                return Promise.reject(e).then(onF, onR);
            }
        };
        return b;
    }

    const client = { from: (table: string) => builder(table) };
    return { state, client };
}

/** A viewer as db.getUserById → toUser shapes it (IntelViewerCtx). */
export interface FakeViewer {
    id?: number;
    permissions?: string[];
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

let seq = 0;
/** A report row. `n` orders creation: a larger n is newer. Ids are NOT in creation order. */
export function report(n: number, over: Partial<IntelFixtureReport> = {}): IntelFixtureReport {
    seq++;
    // Ids scrambled against n so id order is not recency (a missing .order() is observable).
    const scrambled = ((n * 7919) % 100000).toString(16).padStart(8, '0');
    return {
        id: `${scrambled}-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        organization_id: 'org-1',
        target_id: `Target${n}`,
        subject_type: 'Person',
        threat_level: 'Low',
        tags: [],
        summary: `Kestrel sighting ${n}`,
        classification_level: 0,
        created_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
        created_by_id: 900,
        markers: [],
        ...over,
    };
}

// =============================================================================
// The generic evaluator (tests/searchMatrix.test.ts and its siblings): the same parsing and the same logic trees over
// ANY table and view of lib/database.types.ts, so a search kind's real reader runs against fixture rows.
// =============================================================================
//   - Columns come from the generated types (the schema): a plain column a table does not have is 42703, a relation it
//     cannot name is PGRST200, a wildcard is refused. An embed's value is the fixture row's own property under the embed's
//     key, else under its relation's name (so one `operation_limiting_markers` list serves the board's embed and the
//     anti-join's `unheld` alias), projected to the columns asked; `!inner` drops a parent whose embed is empty.
//   - Filters: eq, neq, gt, gte, lt, lte, in, is, like, ilike, imatch, match, contains, not.(eq|neq|in|is|like|ilike), and
//     `.or()` trees (and/or nested, double-quoted values). Embedded filters on a top-level embed's rows (`<key>.<col>`) and
//     the emptiness tests (`.is(<key>, null)`, `.not(<key>, 'is', null)`). ANY other method is recorded and resolves an
//     error (PGRST100): a filter the fake does not understand never passes rows through (no green lie).
//   - order (nulls last ascending, first descending, unless told), limit, range, max-rows, count, head, single, maybeSingle.
//   - `fail[table or rpc]` makes every read of it resolve that error; `rpcs[fn]` answers a database function (an unknown
//     one is PGRST202). Every request and every rpc call is recorded.

const TYPE_COLUMNS: Map<string, Set<string>> = (() => {
    const src = readFileSync(join(process.cwd(), 'lib/database.types.ts'), 'utf8').split(/\r?\n/);
    const out = new Map<string, Set<string>>();
    let table: string | null = null;
    let inRow = false;
    for (const line of src) {
        const t = /^ {6}([a-z_0-9]+): \{$/.exec(line);
        if (t) { table = t[1]; inRow = false; continue; }
        if (table && /^ {8}Row: \{$/.test(line)) { inRow = true; out.set(table, new Set()); continue; }
        if (inRow && /^ {8}\}/.test(line)) { inRow = false; continue; }
        const c = inRow ? /^ {10}([a-z_0-9]+)\??: /.exec(line) : null;
        if (c && table) out.get(table)?.add(c[1]);
    }
    return out;
})();

/** A table's or view's columns as the schema has them (throws for a name it does not have). */
export function schemaColumns(table: string): Set<string> {
    const cols = TYPE_COLUMNS.get(table);
    if (!cols) throw new Error(`lib/database.types.ts has no table or view ${table}`);
    return cols;
}

export interface GenericRequest extends RecordedRequest {
    count: 'exact' | null;
    head: boolean;
    single: 'single' | 'maybe' | null;
    offset: number;
}

export interface PgFakeState {
    tables: Record<string, Row[]>;
    rpcs: Record<string, (args: Record<string, unknown>) => { data: unknown; error: PgError | null }>;
    maxRows: number;
    fail: Record<string, PgError>;
    requests: GenericRequest[];
    rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
}

const FILTER_METHODS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'like', 'ilike', 'imatch', 'match', 'contains', 'not', 'or']);

function embedValue(src: Row, e: EmbedSpec): unknown {
    if (Object.prototype.hasOwnProperty.call(src, e.key)) return src[e.key];
    if (Object.prototype.hasOwnProperty.call(src, e.relation)) return src[e.relation];
    return null;
}

function projectRow(spec: SelectSpec, src: Row, topFilters?: Map<string, Pred[]>): Row | null {
    const out: Row = {};
    for (const c of spec.columns) out[c] = src[c] === undefined ? null : src[c];
    for (const e of spec.embeds) {
        let v = embedValue(src, e);
        const filters = topFilters?.get(e.key) ?? [];
        if (Array.isArray(v)) {
            const kept = (v as Row[]).filter((x) => filters.every((p) => p(x)));
            v = kept.map((x) => projectRow(e.inner, x));
            if (e.hint === 'inner' && kept.length === 0) return null;
        } else if (v && typeof v === 'object') {
            v = filters.every((p) => p(v as Row)) ? projectRow(e.inner, v as Row) : null;
            if (e.hint === 'inner' && v === null) return null;
        } else {
            v = null;
            if (e.hint === 'inner') return null;
        }
        out[e.key] = v;
    }
    return out;
}

type GenericOrder = { col: string; ascending: boolean; nullsFirst?: boolean };

function ordered(rows: Row[], orders: GenericOrder[]): Row[] {
    if (orders.length === 0) return [...rows].sort((a, b) => compare(a.id, b.id));
    return [...rows].sort((a, b) => {
        for (const o of orders) {
            const an = isNull(a[o.col]);
            const bn = isNull(b[o.col]);
            if (an || bn) {
                if (an && bn) continue;
                const nullsFirst = o.nullsFirst ?? !o.ascending;
                return an === nullsFirst ? -1 : 1;
            }
            const c = compare(a[o.col], b[o.col]);
            if (c !== 0) return o.ascending ? c : -c;
        }
        return 0;
    });
}

function executeGeneric(state: PgFakeState, req: GenericRequest): { data: unknown; error: PgError | null; count?: number | null } {
    state.requests.push(req);
    if (state.fail[req.table]) return { data: null, error: state.fail[req.table] };
    const cols = TYPE_COLUMNS.get(req.table);
    if (!cols) return { data: null, error: { code: 'PGRST205', message: `no table ${req.table}` } };
    const spec = parseSelect(req.select || 'id', cols, (n) => TYPE_COLUMNS.get(n));
    if ('code' in spec) return { data: null, error: spec };
    const embeds = new Map(spec.embeds.map((e) => [e.key, e]));
    const parent: Pred[] = [];
    const embedFilters = new Map<string, Pred[]>();
    const emptiness: Array<{ key: string; empty: boolean }> = [];
    const addEmbed = (key: string, p: Pred) => embedFilters.set(key, [...(embedFilters.get(key) ?? []), p]);

    for (const [method, ...args] of req.calls) {
        if (!FILTER_METHODS.has(method)) return { data: null, error: { code: 'PGRST100', message: `${method} not modelled` } };
        if (method === 'or') {
            const tree = condition(`or(${String(args[0])})`, cols);
            if (typeof tree !== 'function') return { data: null, error: tree };
            parent.push(tree);
            continue;
        }
        const col = String(args[0]);
        const dot = col.indexOf('.');
        // The emptiness of a filtered embed: `.is(key, null)` keeps a parent whose embed is empty, `.not(key, 'is', null)` one whose is not.
        if (embeds.has(col) && (method === 'is' || method === 'not')) {
            if (method === 'is' && args[1] === null) { emptiness.push({ key: col, empty: true }); continue; }
            if (method === 'not' && args[1] === 'is' && args[2] === null) { emptiness.push({ key: col, empty: false }); continue; }
            return { data: null, error: { code: 'PGRST100', message: `embed ${method} not modelled` } };
        }
        let target: Set<string> = cols;
        let key: string | null = null;
        let name = col;
        if (dot > 0) {
            key = col.slice(0, dot);
            const e = embeds.get(key);
            if (!e) return { data: null, error: { code: 'PGRST108', message: `'${key}' is not an embedded resource in this request` } };
            target = TYPE_COLUMNS.get(e.relation) ?? new Set();
            name = col.slice(dot + 1);
        }
        if (!target.has(name)) return { data: null, error: { code: '42703', message: `column ${name} does not exist` } };
        let pred: Pred | PgError;
        if (method === 'not') {
            const op = String(args[1]);
            const v = args[2];
            pred = condition(`${name}.not.${op}.${v === null ? 'null' : String(v)}`, target);
        } else if (method === 'in') {
            const list = Array.isArray(args[1]) ? (args[1] as unknown[]) : null;
            if (!list) return { data: null, error: { code: 'PGRST100', message: 'in needs a list' } };
            const want = list.map((x) => String(x));
            pred = (r) => !isNull(r[name]) && want.includes(String(r[name]));
        } else if (method === 'contains') {
            const v = args[1];
            pred = (r) => Array.isArray(r[name]) && Array.isArray(v) && (v as unknown[]).every((x) => (r[name] as unknown[]).includes(x));
        } else if (method === 'is') {
            const v = args[1];
            pred = (r) => (v === null ? isNull(r[name]) : r[name] === v);
        } else {
            const v = args[1];
            pred = condition(`${name}.${method}.${v === null ? 'null' : String(v)}`, target);
        }
        if (typeof pred !== 'function') return { data: null, error: pred };
        if (key) addEmbed(key, pred);
        else parent.push(pred);
    }

    const source = state.tables[req.table] ?? [];
    const matched = source.filter((r) => parent.every((p) => p(r))).filter((r) => emptiness.every(({ key, empty }) => {
        const v = embedValue(r, embeds.get(key) as EmbedSpec);
        const kept = Array.isArray(v) ? (v as Row[]).filter((x) => (embedFilters.get(key) ?? []).every((p) => p(x))) : v ? [v] : [];
        return empty ? kept.length === 0 : kept.length > 0;
    }));
    const projected = new Map<Row, Row>();
    for (const r of matched) {
        const p = projectRow(spec, r, embedFilters);
        if (p !== null) projected.set(r, p);
    }
    const rows = ordered([...projected.keys()], req.orders as GenericOrder[]);
    const cut = rows.slice(req.offset, req.offset + Math.min(req.limit ?? Infinity, state.maxRows));
    const data = cut.map((r) => projected.get(r) as Row);
    const count = req.count === 'exact' ? rows.length : null;
    if (req.head) return { data: null, error: null, count };
    if (req.single) {
        if (data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
        if (data.length === 0) return req.single === 'maybe' ? { data: null, error: null, count } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        return { data: data[0], error: null, count };
    }
    return { data, error: null, count };
}

/** A PostgREST-shaped fake over any table: `client.from(t)` and `client.rpc(fn, args)`. */
export function makePostgrestFake(opts: { maxRows?: number } = {}) {
    const state: PgFakeState = { tables: {}, rpcs: {}, maxRows: opts.maxRows ?? 1000, fail: {}, requests: [], rpcCalls: [] };

    function builder(table: string): Record<string, unknown> {
        const req: GenericRequest = { table, select: '', calls: [], orders: [], limit: null, count: null, head: false, single: null, offset: 0 };
        const run = () => executeGeneric(state, req);
        const proxy: Record<string, unknown> = new Proxy({}, {
            get(_t, prop) {
                if (typeof prop === 'symbol') return undefined;
                switch (prop) {
                    case 'then': return (onF?: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve().then(run).then(onF, onR);
                    case 'catch': return (onR?: (e: unknown) => unknown) => Promise.resolve().then(run).catch(onR);
                    case 'finally': return (f?: () => void) => Promise.resolve().then(run).finally(f);
                    case 'select': return (s: string, o?: { count?: 'exact'; head?: boolean }) => { req.select = s; req.count = o?.count ?? null; req.head = o?.head === true; return proxy; };
                    case 'order': return (col: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => {
                        (req.orders as GenericOrder[]).push({ col, ascending: o?.ascending !== false, nullsFirst: o?.nullsFirst });
                        return proxy;
                    };
                    case 'limit': return (n: number) => { req.limit = n; return proxy; };
                    case 'range': return (from: number, to: number) => { req.offset = from; req.limit = to - from + 1; return proxy; };
                    case 'single': return () => { req.single = 'single'; return proxy; };
                    case 'maybeSingle': return () => { req.single = 'maybe'; return proxy; };
                    case 'abortSignal': return () => proxy;
                    default: return (...args: unknown[]) => { req.calls.push([prop, ...args]); return proxy; };
                }
            },
        });
        return proxy;
    }

    const client = {
        from: (table: string) => builder(table),
        rpc: (fn: string, args: Record<string, unknown> = {}) => {
            state.rpcCalls.push({ fn, args });
            if (state.fail[fn]) return Promise.resolve({ data: null, error: state.fail[fn] });
            const handler = state.rpcs[fn];
            if (!handler) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `no function ${fn}` } });
            return Promise.resolve().then(() => handler(args));
        },
    };
    return { state, client };
}

// A behaviour-true stand-in for the service-role client, for the voice status readers:
// lib/carrierConfig.ts, lib/radio.ts getRadioStatus, lib/starcomms.ts status / roster.
//
// It models what those readers rely on, and refuses what PostgREST would refuse:
//   - a column (selected, filtered or ordered on) that the table does not have → 42703;
//   - `alias:table(cols)` embeds off a parent row, by its foreign key;
//   - eq / in / is / gt / order / limit, `{ count: 'exact' }` (the filtered count, ignoring the limit
//     and the cut below), `maybeSingle`;
//   - max-rows: every row-returning read is cut at `maxRows` whatever it asked for, with no error;
//   - a uuid column compares case-insensitively;
//   - an integer (int4) column refuses a filter value outside its range → 22003, as Postgres does, which
//     fails the whole read (so a reader must drop such a value before it builds the query);
//   - an injected failure per table, whose message carries text that must never reach a caller.

export type Row = Record<string, unknown>;

export interface CarrierDbCall {
    table: string;
    columns: string;
    count: boolean;
    eqs: Array<[string, unknown]>;
    ins: Array<[string, unknown[]]>;
    iss: Array<[string, null]>;
    gts: Array<[string, unknown]>;
    orders: string[];
    limit: number | null;
}

export const DB_SECRET_TEXT = 'relation internal_secret_table violates <<DB-TEXT>>';

const COLUMNS: Record<string, ReadonlySet<string>> = {
    settings: new Set(['organization_id', 'key', 'value']),
    radio_channels: new Set(['id', 'organization_id', 'name']),
    units: new Set(['id', 'organization_id', 'has_radio_channel']),
    service_requests: new Set(['id', 'organization_id']),
    operations: new Set(['id', 'organization_id', 'name', 'status', 'owner_id', 'is_special', 'clearance_level']),
    operation_limiting_markers: new Set(['operation_id', 'marker_id']),
    users: new Set(['id', 'organization_id', 'discord_id', 'deleted_at']),
};

/** child table → how it hangs off its parent. */
const EMBEDS: Record<string, { parent: string; fk: string }> = {
    operation_limiting_markers: { parent: 'operations', fk: 'operation_id' },
};

const UUID_COLUMNS = new Set(['operations.id', 'operation_limiting_markers.operation_id']);

/** `integer` columns: units.id, users.id. */
const INT4_COLUMNS = new Set(['units.id', 'users.id']);
const INT4_MIN = -2_147_483_648;
const INT4_MAX = 2_147_483_647;

/** A filter value an int4 column would refuse: a number (or numeric text) outside the range. */
function outOfInt4(table: string, col: string, v: unknown): boolean {
    if (!INT4_COLUMNS.has(`${table}.${col}`)) return false;
    const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isInteger(n) && (n < INT4_MIN || n > INT4_MAX);
}

function norm(table: string, col: string, v: unknown): unknown {
    return UUID_COLUMNS.has(`${table}.${col}`) && typeof v === 'string' ? v.toLowerCase() : v;
}

function same(table: string, col: string, a: unknown, b: unknown): boolean {
    return String(norm(table, col, a)) === String(norm(table, col, b));
}

function cmp(table: string, col: string, a: unknown, b: unknown): number {
    const x = norm(table, col, a);
    const y = norm(table, col, b);
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    const s = String(x);
    const t = String(y);
    return s < t ? -1 : s > t ? 1 : 0;
}

/** Top-level comma split that leaves `embed(a, b)` whole. */
function splitSelect(columns: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of columns) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

type Err = { code: string; message: string };
type Result = { data: unknown; error: Err | null; count: number | null };

export interface CarrierDb {
    tables: Record<string, Row[]>;
    maxRows: number;
    fail: Record<string, boolean>;
    calls: CarrierDbCall[];
    reset(): void;
    from(table: string): unknown;
}

function makeDb(): CarrierDb {
    const db: CarrierDb = {
        tables: {},
        maxRows: 1000,
        fail: {},
        calls: [],
        reset() {
            db.tables = {};
            db.maxRows = 1000;
            db.fail = {};
            db.calls = [];
        },
        from(table: string) {
            const call: CarrierDbCall = { table, columns: '', count: false, eqs: [], ins: [], iss: [], gts: [], orders: [], limit: null };

            const project = (row: Row, tokens: string[]): { row: Row } | { err: Err } => {
                const out: Row = {};
                for (const tok of tokens) {
                    const embed = /^(?:(\w+):)?(\w+)\(([^)]*)\)$/.exec(tok);
                    if (embed) {
                        const [, alias, child, childCols] = embed;
                        const rel = EMBEDS[child];
                        if (!rel || rel.parent !== table) return { err: { code: 'PGRST200', message: `no relationship ${table} → ${child}` } };
                        const cols = childCols.split(',').map(c => c.trim()).filter(Boolean);
                        for (const c of cols) if (!COLUMNS[child].has(c)) return { err: { code: '42703', message: `column ${child}.${c} does not exist` } };
                        out[alias ?? child] = (db.tables[child] ?? [])
                            .filter(r => same(child, rel.fk, r[rel.fk], row.id))
                            .map(r => Object.fromEntries(cols.map(c => [c, r[c]])));
                        continue;
                    }
                    if (!COLUMNS[table]?.has(tok)) return { err: { code: '42703', message: `column ${table}.${tok} does not exist` } };
                    out[tok] = row[tok];
                }
                return { row: out };
            };

            const settle = (): Result => {
                db.calls.push(call);
                if (db.fail[table]) return { data: null, error: { code: 'XX000', message: DB_SECRET_TEXT }, count: null };
                const known = COLUMNS[table];
                if (!known) return { data: null, error: { code: '42P01', message: `relation ${table} does not exist` }, count: null };
                const filterCols = [...call.eqs, ...call.ins, ...call.iss, ...call.gts].map(([c]) => c);
                for (const c of [...filterCols, ...call.orders]) {
                    if (!known.has(c)) return { data: null, error: { code: '42703', message: `column ${table}.${c} does not exist` }, count: null };
                }
                const filterValues: Array<[string, unknown]> = [
                    ...call.eqs, ...call.gts, ...call.ins.flatMap(([c, vs]) => vs.map((v): [string, unknown] => [c, v])),
                ];
                const overflow = filterValues.find(([c, v]) => outOfInt4(table, c, v));
                if (overflow) {
                    return { data: null, error: { code: '22003', message: `value "${String(overflow[1])}" is out of range for type integer` }, count: null };
                }
                let rows = (db.tables[table] ?? []).filter(r =>
                    call.eqs.every(([c, v]) => same(table, c, r[c], v))
                    && call.ins.every(([c, vs]) => vs.some(v => same(table, c, r[c], v)))
                    && call.iss.every(([c]) => r[c] === null || r[c] === undefined)
                    && call.gts.every(([c, v]) => cmp(table, c, r[c], v) > 0));
                const count = rows.length;
                rows = [...rows].sort((a, b) => {
                    for (const c of call.orders) {
                        const d = cmp(table, c, a[c], b[c]);
                        if (d !== 0) return d;
                    }
                    return 0;
                });
                if (call.limit !== null) rows = rows.slice(0, call.limit);
                rows = rows.slice(0, db.maxRows);
                const tokens = splitSelect(call.columns);
                const data: Row[] = [];
                for (const r of rows) {
                    const p = project(r, tokens);
                    if ('err' in p) return { data: null, error: p.err, count: null };
                    data.push(p.row);
                }
                return { data, error: null, count: call.count ? count : null };
            };

            const b: Record<string, unknown> = {
                select: (cols: string, o?: { count?: string }) => { call.columns = cols; call.count = o?.count === 'exact'; return b; },
                eq: (c: string, v: unknown) => { call.eqs.push([c, v]); return b; },
                in: (c: string, vs: unknown[]) => { call.ins.push([c, vs]); return b; },
                is: (c: string, v: null) => { call.iss.push([c, v]); return b; },
                gt: (c: string, v: unknown) => { call.gts.push([c, v]); return b; },
                order: (c: string) => { call.orders.push(c); return b; },
                limit: (n: number) => { call.limit = n; return b; },
                maybeSingle: async () => {
                    const r = settle();
                    if (r.error) return { data: null, error: r.error };
                    const rows = r.data as Row[];
                    if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
                    return { data: rows[0] ?? null, error: null };
                },
                then: (resolve: (v: Result) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
            };
            return b;
        },
    };
    return db;
}

/** One instance per test file (the module is loaded once per file). */
export const carrierDb: CarrierDb = makeDb();

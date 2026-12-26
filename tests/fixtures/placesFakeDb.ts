// It stands in for `lib/supabaseServer.js`, so the REAL lib/db code runs against it — including
// the real broadcastToOrg, whose staff/base routing lands in `emits`.
//
// What it models, because the code under test depends on it:
//   - select(cols) PROJECTS to the named columns; `{ count: 'exact' }` answers a count beside the
//     rows (before range/limit) and `head: true` answers the count alone.
//   - to-one EMBEDS `alias:table[!hint][!inner](cols)` resolved through REL below; `!inner` drops
//     a row whose embed is missing, and a filter on `alias.col` applies after the embed.
//   - eq / neq / in / is / not(col,'is',null) / gt / or('a.op.v,b.op.v'), order (several, with
//     nullsFirst), range, limit, maybeSingle / single.
//   - insert / update / delete, with `.select(cols)` returning the written rows; insert assigns
//     ids. Every call lands in `calls` (verb, table, predicates, patch), so a test can assert
//     "this table was never deleted from" or "the update touched exactly these columns".
//   - rpc(name, args) is recorded in `rpcs` and answers `{ data: null, error: null }` — or, when the test sets
//     `rpcAnswer`, whatever it returns for that call. The short lease (try_acquire_cron_lock) is granted unless
//     `leaseBusy` is set, and is kept in `leases` (its key), never in `rpcs`. warehouse_ask_withdrawal (075) is absent
//     (PGRST202) unless `rpcAnswer` answers it.
//   - Lt / lte / gte (ISO instants compared as instants), and `and(...)` inside or(); an embed hinted
//     `!<table>_<column>_fkey` resolves through that column (several FKs to one table, e.g. issuances →
//     users).
//   - Ilike (LIKE's % and _ with backslash escapes, any case), and in or(); `in.(a,b)`, `ilike` and a double-quoted
//     value (quoteFilterValue's escapes).
//   - an org signal (the shared sink, tests/helpers/realtimeCapture.ts) and channel(name).httpSend(event, payload) are recorded in `emits` with the channel name.

import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
type Op = 'eq' | 'neq' | 'in' | 'is' | 'isnot' | 'gt' | 'lt' | 'lte' | 'gte' | 'ilike' | 'or' | 'and';
export interface Pred { op: Op; col: string; val: unknown }
export type Verb = 'select' | 'insert' | 'update' | 'delete';
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    preds: Pred[];
    patch: Row | null;
    inserted: Row[] | null;
}
export interface Emit { channel: string; event: string; payload: Record<string, unknown> }

/** fromTable → targetTable → the FK column on fromTable. */
const REL: Record<string, Record<string, string>> = {
    quartermaster_locations: { platform_locations: 'platform_location_id', quartermaster_locations: 'parent_id' },
    warehouse_requests: { warehouse_stock: 'stock_id' },
    quartermaster_issuances: { quartermaster_inventory: 'inventory_id' },
    quartermaster_inventory: { quartermaster_locations: 'location_id', quartermaster_catalog: 'catalog_id' },
    quartermaster_inventory_movements: { quartermaster_inventory: 'inventory_id', quartermaster_issuances: 'related_issuance_id' },
    warehouse_movements: { warehouse_stock: 'stock_id' },
    warehouse_stock: { quartermaster_locations: 'location_id', warehouse_catalog: 'catalog_id' },
    v_warehouse_stock_with_qty: { quartermaster_locations: 'location_id', warehouse_catalog: 'catalog_id' },
};

/** fromTable → child table → the FK column on the child: a to-many embed (an array of the children's rows). */
const REL_MANY: Record<string, Record<string, string>> = {
    // An operation's caveats, read beside it for its marking (lib/operations/classified.ts OP_MARKING_COLS).
    operations: { operation_limiting_markers: 'operation_id' },
};

/** A constraint not named `<table>_<column>_fkey`: the column its hint means. */
const NAMED_FK: Record<string, string> = { logistics_supply_asks_stock_fkey: 'warehouse_stock_id' };

const isNullish = (v: unknown) => v === null || v === undefined;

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

interface Embed { alias: string; table: string; inner: boolean; cols: string; fkHint: string | null }
function parseSelect(columns: string | null): { cols: string[]; embeds: Embed[] } {
    const cols: string[] = [];
    const embeds: Embed[] = [];
    if (!columns) return { cols, embeds };
    for (const item of splitTop(columns.replace(/\s+/g, ' '))) {
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)((?:![A-Za-z_]\w*)*)\((.*)\)$/.exec(item);
        if (m) {
            const hints = (m[3] || '').split('!').filter(Boolean);
            const fkHint = hints.find((x) => x.endsWith('_fkey')) ?? null;
            embeds.push({ alias: m[1] || m[2], table: m[2], inner: hints.includes('inner'), cols: m[4], fkHint });
        } else {
            cols.push(item);
        }
    }
    return { cols, embeds };
}

function valueAt(row: Row, col: string): unknown {
    if (!col.includes('.')) return row[col];
    const [a, b] = col.split('.');
    const e = row[a];
    return e && typeof e === 'object' ? (e as Row)[b] : undefined;
}

function test(row: Row, p: Pred): boolean {
    const v = valueAt(row, p.col);
    switch (p.op) {
        case 'eq': return !isNullish(v) && String(v) === String(p.val);
        case 'neq': return !isNullish(v) && String(v) !== String(p.val);
        case 'in': return (p.val as unknown[]).map(String).includes(String(v));
        case 'is': return p.val === null ? isNullish(v) : v === p.val;
        case 'isnot': return p.val === null ? !isNullish(v) : v !== p.val;
        case 'gt': return !isNullish(v) && cmp(v, p.val) > 0;
        case 'lt': return !isNullish(v) && cmp(v, p.val) < 0;
        case 'lte': return !isNullish(v) && cmp(v, p.val) <= 0;
        case 'gte': return !isNullish(v) && cmp(v, p.val) >= 0;
        case 'ilike': return !isNullish(v) && likeRegex(String(p.val)).test(String(v));
        case 'or': return (p.val as Pred[]).some(q => test(row, q));
        case 'and': return (p.val as Pred[]).every(q => test(row, q));
    }
}

const ISO = /^\d{4}-\d{2}-\d{2}T/;
function cmp(a: unknown, b: unknown): number {
    if (typeof a === 'string' && typeof b === 'string' && ISO.test(a) && ISO.test(b)) return Date.parse(a) - Date.parse(b);
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

const reEscape = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A LIKE pattern as a whole-string, any-case regex: % any run, _ one character, a backslash makes the next literal. */
function likeRegex(pattern: string): RegExp {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) { out += reEscape(pattern[++i]); continue; }
        if (c === '%') out += '[\\s\\S]*';
        else if (c === '_') out += '[\\s\\S]';
        else out += reEscape(c);
    }
    return new RegExp(`^${out}$`, 'i');
}

/** An or() value: a double-quoted one loses its quotes and its backslash escapes (quoteFilterValue). */
function unquote(raw: string): string {
    return /^".*"$/s.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
}

function parseOr(expr: string): Pred[] {
    return splitTop(expr).map(part => {
        const nested = /^and\((.*)\)$/.exec(part);
        if (nested) return { op: 'and', col: '', val: parseOr(nested[1]) } as Pred;
        const [col, op, ...rest] = part.split('.');
        const raw = rest.join('.');
        if (op === 'in') return { op, col, val: splitTop(raw.replace(/^\((.*)\)$/, '$1')).map(unquote) } as Pred;
        if (op === 'ilike') return { op, col, val: unquote(raw) } as Pred;
        if (/^".*"$/s.test(raw)) return { op, col, val: unquote(raw) } as Pred;
        const val = raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw;
        if (op === 'eq' || op === 'neq' || op === 'gt' || op === 'lt' || op === 'lte' || op === 'gte' || op === 'is') return { op, col, val } as Pred;
        throw new Error(`fake db: unmodelled or() operator ${op}`);
    });
}

export interface FakeDb {
    tables: Record<string, Row[]>;
    calls: Call[];
    emits: Emit[];
    rpcs: Array<{ name: string; args: Row }>;
    /** Answer an rpc (undefined = the default null answer). */
    rpcAnswer: ((name: string, args: Row) => { data: unknown; error: unknown } | undefined) | null;
    /** The short leases asked for (their keys), and whether they are refused as held elsewhere. */
    leases: string[];
    leaseBusy: boolean;
    /** Force the next call on `table` with `verb` to answer this error. */
    failNext: Array<{ table: string; verb: Verb; error: { code?: string; message: string } }>;
    client: unknown;
    writes(table?: string): Call[];
    reset(): void;
}

export function makeFakeDb(): FakeDb {
    const db: FakeDb = {
        tables: {},
        calls: [],
        emits: [],
        rpcs: [],
        rpcAnswer: null,
        leases: [],
        leaseBusy: false,
        failNext: [],
        client: null,
        writes(table?: string) {
            return this.calls.filter(c => c.verb !== 'select' && (!table || c.table === table));
        },
        reset() {
            this.tables = {};
            this.calls = [];
            this.emits = [];
            this.rpcs = [];
            this.rpcAnswer = null;
            this.leases = [];
            this.leaseBusy = false;
            this.failNext = [];
        },
    };
    const nextId: Record<string, number> = {};

    function embedRow(table: string, row: Row, embeds: Embed[]): Row | null {
        const out: Row = { ...row };
        for (const e of embeds) {
            const hinted = e.fkHint && NAMED_FK[e.fkHint] ? NAMED_FK[e.fkHint]
                : e.fkHint && e.fkHint.startsWith(`${table}_`) ? e.fkHint.slice(table.length + 1, -'_fkey'.length) : null;
            const fk = hinted ?? REL[table]?.[e.table];
            const childFk = fk ? undefined : REL_MANY[table]?.[e.table];
            if (childFk) {
                const cols = parseSelect(e.cols).cols;
                const children = (db.tables[e.table] || []).filter(t => !isNullish(row.id) && String(t[childFk]) === String(row.id))
                    .map((t) => Object.fromEntries(cols.map((c) => [c, t[c] ?? null])));
                if (e.inner && children.length === 0) return null;
                out[e.alias] = children;
                continue;
            }
            if (!fk) throw new Error(`fake db: no relationship ${table} → ${e.table}`);
            const target = (db.tables[e.table] || []).find(t => !isNullish(row[fk]) && String(t.id) === String(row[fk]));
            if (!target) {
                if (e.inner) return null;
                out[e.alias] = null;
                continue;
            }
            const inner = parseSelect(e.cols);
            const projected: Row = {};
            for (const c of inner.cols) projected[c] = target[c] ?? null;
            // One level of nested embeds, when the fake knows the relationship (else left out, as before).
            for (const ie of inner.embeds) {
                try { const sub = embedRow(e.table, target, [ie]); if (sub) projected[ie.alias] = sub[ie.alias]; } catch { /* unknown relationship */ }
            }
            out[e.alias] = projected;
        }
        return out;
    }

    function builder(table: string) {
        let verb: Verb = 'select';
        let columns: string | null = null;
        let head = false;
        let wantCount = false;
        const preds: Pred[] = [];
        const orders: Array<{ col: string; asc: boolean; nullsFirst: boolean }> = [];
        let range: [number, number] | null = null;
        let limit: number | null = null;
        let patch: Row | null = null;
        let insertRows: Row[] = [];
        let returning = false;

        const project = (row: Row): Row => {
            const { cols, embeds } = parseSelect(columns);
            const out: Row = {};
            for (const c of cols) out[c] = row[c] ?? null;
            for (const e of embeds) out[e.alias] = row[e.alias] ?? null;
            return out;
        };

        const run = (): { data: unknown; count?: number | null; error: unknown } => {
            const call: Call = { table, verb, columns, head, preds: [...preds], patch, inserted: verb === 'insert' ? insertRows : null };
            db.calls.push(call);
            const fi = db.failNext.findIndex(f => f.table === table && f.verb === verb);
            if (fi >= 0) {
                const [f] = db.failNext.splice(fi, 1);
                return { data: null, count: null, error: f.error };
            }
            const store = (db.tables[table] ||= []);
            if (verb === 'insert') {
                const written = insertRows.map(r => {
                    const id = r.id ?? ((nextId[table] = (nextId[table] ?? 1000) + 1));
                    const row = { id, created_at: '2026-09-23T00:00:00Z', updated_at: '2026-09-23T00:00:00Z', ...r };
                    store.push(row);
                    return row;
                });
                const { embeds } = parseSelect(columns);
                const out = written.map(r => project(embedRow(table, r, embeds) ?? r));
                return { data: returning ? out : null, error: null };
            }
            const { embeds } = parseSelect(columns);
            const basePreds = preds.filter(p => !p.col.includes('.') && p.op !== 'or');
            const embedPreds = preds.filter(p => p.col.includes('.') || p.op === 'or');
            const matched: Row[] = [];
            for (const r of store) {
                if (!basePreds.every(p => test(r, p))) continue;
                const withEmbeds = embedRow(table, r, embeds);
                if (!withEmbeds) continue;
                if (!embedPreds.every(p => test(withEmbeds, p))) continue;
                matched.push(verb === 'select' ? withEmbeds : r);
            }
            if (verb === 'update') {
                for (const r of matched) Object.assign(r, patch);
                const out = matched.map(r => project(embedRow(table, r, embeds) ?? r));
                return { data: returning ? out : null, error: null };
            }
            if (verb === 'delete') {
                db.tables[table] = store.filter(r => !matched.includes(r));
                return { data: returning ? matched.map(project) : null, count: matched.length, error: null };
            }
            let rows = matched;
            for (const o of [...orders].reverse()) {
                rows = [...rows].sort((a, b) => {
                    const va = valueAt(a, o.col); const vb = valueAt(b, o.col);
                    if (isNullish(va) && isNullish(vb)) return 0;
                    if (isNullish(va)) return o.nullsFirst ? -1 : 1;
                    if (isNullish(vb)) return o.nullsFirst ? 1 : -1;
                    const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
                    return o.asc ? cmp : -cmp;
                });
            }
            const total = rows.length;
            if (range) rows = rows.slice(range[0], range[1] + 1);
            if (limit !== null) rows = rows.slice(0, limit);
            if (head) return { data: null, count: total, error: null };
            return { data: rows.map(project), count: wantCount ? total : null, error: null };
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
            insert(rows: Row | Row[]) { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return b; },
            update(p: Row) { verb = 'update'; patch = p; return b; },
            delete() { verb = 'delete'; return b; },
            eq(col: string, val: unknown) { preds.push({ op: 'eq', col, val }); return b; },
            neq(col: string, val: unknown) { preds.push({ op: 'neq', col, val }); return b; },
            gt(col: string, val: unknown) { preds.push({ op: 'gt', col, val }); return b; },
            lt(col: string, val: unknown) { preds.push({ op: 'lt', col, val }); return b; },
            lte(col: string, val: unknown) { preds.push({ op: 'lte', col, val }); return b; },
            gte(col: string, val: unknown) { preds.push({ op: 'gte', col, val }); return b; },
            in(col: string, val: unknown[]) { preds.push({ op: 'in', col, val }); return b; },
            is(col: string, val: unknown) { preds.push({ op: 'is', col, val }); return b; },
            ilike(col: string, val: unknown) { preds.push({ op: 'ilike', col, val }); return b; },
            not(col: string, op: string, val: unknown) {
                if (op !== 'is') throw new Error(`fake db: unmodelled not(${op})`);
                preds.push({ op: 'isnot', col, val });
                return b;
            },
            or(expr: string) { preds.push({ op: 'or', col: '', val: parseOr(expr) }); return b; },
            order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
                orders.push({ col, asc: opts?.ascending !== false, nullsFirst: !!opts?.nullsFirst });
                return b;
            },
            range(from: number, to: number) { range = [from, to]; return b; },
            limit(n: number) { limit = n; return b; },
            async single() {
                const r = run();
                if (r.error) return r;
                const rows = Array.isArray(r.data) ? r.data : [];
                if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'not exactly one row' } };
                return { data: rows[0], error: null };
            },
            async maybeSingle() {
                const r = run();
                if (r.error) return r;
                const rows = Array.isArray(r.data) ? r.data : [];
                if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
                return { data: rows[0] ?? null, error: null };
            },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: unknown }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(run())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
            },
        };
        return b;
    }

    db.client = {
        from: (table: string) => builder(table),
        rpc: async (name: string, args: Row) => {
            if (name === 'try_acquire_cron_lock') { db.leases.push(String(args.p_job_name)); return { data: !db.leaseBusy, error: null }; }
            db.rpcs.push({ name, args });
            const answer = db.rpcAnswer?.(name, args);
            if (answer) return answer;
            // 075 absent unless a test answers for it: the ask is then filed by the reads and the insert this fake models.
            if (name === 'warehouse_ask_withdrawal') return { data: null, error: { code: 'PGRST202', message: 'no fake for warehouse_ask_withdrawal' } };
            return { data: null, error: null };
        },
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

// Handed to `vi.mock('./lib/supabaseServer.js')`.
//
// What it models, because the sweeps' correctness rests on it:
//   - PostgREST's max-rows: every SELECT that returns rows is cut to `maxRows` (1000 by default,
//     settable lower) AFTER `limit`/`range` — a short page, not an error, not the end.
//   - filters: eq / neq / gt / gte / lt / lte / in / is / like ('%' and '_') / not(col, 'is', null) / or('a.eq.x,b.not.is.null'),
//     on plain columns and on JSON paths (`value->>enabled` as text, `value->enabled` as JSON);
//     `alias:value->enabled` in a select list. A stored `JsonbNumeric` (tests/helpers/jsonbNumeric.ts) prints its own text for
//     `->>` and reads back as JSON.parse would (a hand-edited 2.50 reads as 2.5), as the database does.
//   - order (several), limit, range, head counts (`{ count: 'exact', head: true }`), a count on
//     delete (`delete({ count: 'exact' })`), returning writes (`.select(cols)` after a write),
//     maybeSingle / single, insert with per-table unique keys (23505), upsert on a conflict key (`ignoreDuplicates`
//     leaves a clashing row alone and returns nothing for it).
//   - `fail(call)` injects a Postgrest-shaped error into any call; `beforeWrite(call, rows)` lets a
//     test move a row between a read and a write (a race).
//   - every call lands in `calls` (table, verb, columns, predicates) so a test can assert what was
//     read and written — and what was NOT.

import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';
import { asReadJson, jsonbText } from '../helpers/jsonbNumeric';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'upsert' | 'update' | 'delete';
export interface Pred { op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'is' | 'like' | 'notnull' | 'or'; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    count: boolean;
    preds: Pred[];
    orders: Array<{ col: string; ascending: boolean }>;
    limit: number | null;
    range: [number, number] | null;
    rows: Row[] | null;
    patch: Row | null;
    options: Record<string, unknown> | null;
}
export interface DbError { code: string; message: string }

export interface FakeDb {
    client: { from: (table: string) => unknown; channel: (name: string) => unknown; removeChannel: (c: unknown) => void };
    tables: Record<string, Row[]>;
    calls: Call[];
    broadcasts: Array<{ channel: string; event: string; payload: unknown }>;
    maxRows: number;
    fail: (call: Call) => DbError | null;
    beforeWrite: (call: Call) => void;
    /** Unique keys per table (a plain insert of a duplicate answers 23505). */
    unique: Record<string, string[]>;
    writes(table?: string): Call[];
    reads(table?: string): Call[];
}

const isNullish = (v: unknown) => v === null || v === undefined;

/** A column or JSON path read off a row: `a->>b` is text (or null), `a->b` the raw JSON value. */
function valueAt(row: Row, col: string): unknown {
    const text = col.split('->>');
    if (text.length === 2) {
        const base = row[text[0].trim()] as Record<string, unknown> | null | undefined;
        const v = base && typeof base === 'object' ? base[text[1].trim()] : undefined;
        return jsonbText(v);
    }
    const json = col.split('->');
    if (json.length === 2) {
        const base = row[json[0].trim()] as Record<string, unknown> | null | undefined;
        const v = base && typeof base === 'object' ? base[json[1].trim()] : undefined;
        return v === undefined ? null : asReadJson(v);
    }
    return row[col];
}

/** Numbers by value; everything else by code point (Postgres' byte order for uuids and ISO instants). */
const cmp = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
};

function orMatches(row: Row, expr: string): boolean {
    return expr.split(',').some((part) => {
        const segs = part.split('.');
        const col = segs[0];
        const rest = segs.slice(1).join('.');
        const v = row[col];
        if (rest === 'not.is.null') return !isNullish(v);
        if (rest === 'is.null') return isNullish(v);
        if (rest.startsWith('eq.')) return !isNullish(v) && String(v) === rest.slice(3);
        // The Wiki's read gate (`classification_level.lte.N`).
        const cmpOp = /^(lt|lte|gt|gte)\.(.*)$/.exec(rest);
        if (cmpOp) {
            if (isNullish(v)) return false;
            const c = cmp(v, Number.isNaN(Number(cmpOp[2])) ? cmpOp[2] : Number(cmpOp[2]));
            return cmpOp[1] === 'lt' ? c < 0 : cmpOp[1] === 'lte' ? c <= 0 : cmpOp[1] === 'gt' ? c > 0 : c >= 0;
        }
        throw new Error(`fake db: unmodelled or() term ${part}`);
    });
}

function matches(row: Row, preds: Pred[]): boolean {
    return preds.every((p) => {
        if (p.op === 'or') return orMatches(row, String(p.val));
        const v = valueAt(row, p.col);
        switch (p.op) {
            case 'eq': return !isNullish(v) && String(v) === String(p.val);
            case 'neq': return !isNullish(v) && String(v) !== String(p.val);
            case 'gt': return !isNullish(v) && cmp(v, p.val) > 0;
            case 'gte': return !isNullish(v) && cmp(v, p.val) >= 0;
            case 'lt': return !isNullish(v) && cmp(v, p.val) < 0;
            case 'lte': return !isNullish(v) && cmp(v, p.val) <= 0;
            case 'in': return !isNullish(v) && (p.val as unknown[]).map(String).includes(String(v));
            case 'is': return p.val === null ? isNullish(v) : v === p.val;
            case 'notnull': return !isNullish(v);
            case 'like': {
                if (isNullish(v)) return false;
                const re = String(p.val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
                return new RegExp(`^${re}$`, 's').test(String(v));
            }
            default: throw new Error(`fake db: unmodelled predicate ${String(p.op)}`);
        }
    });
}

function project(row: Row, columns: string | null): Row {
    if (!columns) return { ...row };
    const out: Row = {};
    for (const raw of columns.split(',')) {
        const c = raw.trim();
        if (!c) continue;
        const [alias, path] = c.includes(':') ? c.split(':').map((s) => s.trim()) : [c.split('->').pop()?.replace('>', '').trim() ?? c, c];
        out[alias] = asReadJson(valueAt(row, path) ?? null);
    }
    return out;
}

export function makeFakeDb(seed: Record<string, Row[]> = {}, opts: { maxRows?: number; defaults?: Record<string, () => Row> } = {}): FakeDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    const broadcasts: FakeDb['broadcasts'] = [];
    let nextId = 1;
    const db: FakeDb = {
        client: undefined as unknown as FakeDb['client'],
        tables,
        calls,
        broadcasts,
        maxRows: opts.maxRows ?? 1000,
        fail: () => null,
        beforeWrite: () => {},
        unique: { government_clock: ['organization_id'] },
        writes: (table) => calls.filter((c) => c.verb !== 'select' && (table === undefined || c.table === table)),
        reads: (table) => calls.filter((c) => c.verb === 'select' && (table === undefined || c.table === table)),
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, count: false, preds: [], orders: [], limit: null, range: null, rows: null, patch: null, options: null };
        let returning = false;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            if (call.verb !== 'select') db.beforeWrite(call);
            const list = (tables[table] ||= []);
            if (call.verb === 'insert' || call.verb === 'upsert') {
                const key = call.verb === 'upsert' && typeof call.options?.onConflict === 'string'
                    ? String(call.options.onConflict).split(',').map((s) => s.trim())
                    : db.unique[table];
                const inserted: Row[] = [];
                for (const r of call.rows ?? []) {
                    const clash = key ? list.find((x) => key.every((k) => String(x[k]) === String(r[k]))) : undefined;
                    if (clash) {
                        if (call.verb === 'insert') return { data: null, count: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
                        if (call.options?.ignoreDuplicates === true) continue;
                        Object.assign(clash, r);
                        inserted.push(clash);
                        continue;
                    }
                    const created: Row = { id: nextId++, ...(opts.defaults?.[table]?.() ?? {}), ...r };
                    list.push(created);
                    inserted.push(created);
                }
                return { data: returning ? inserted.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            const matched = list.filter((r) => matches(r, call.preds));
            if (call.verb === 'update') {
                for (const r of matched) Object.assign(r, call.patch);
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: call.count ? matched.length : null, error: null };
            }
            if (call.verb === 'delete') {
                const gone = new Set(matched);
                tables[table] = list.filter((r) => !gone.has(r));
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: call.count ? matched.length : null, error: null };
            }
            if (call.head) return { data: null, count: matched.length, error: null };
            const sorted = [...matched].sort((a, b) => {
                for (const { col, ascending } of call.orders) {
                    const x = valueAt(a, col);
                    const y = valueAt(b, col);
                    if (isNullish(x) && isNullish(y)) continue;
                    // Postgres: NULLS LAST ascending, NULLS FIRST descending.
                    if (isNullish(x)) return ascending ? 1 : -1;
                    if (isNullish(y)) return ascending ? -1 : 1;
                    const c = cmp(x, y);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(r, call.columns)), count: call.count ? matched.length : null, error: null };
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
            upsert: (rows: Row | Row[], o?: Record<string, unknown>) => { call.verb = 'upsert'; call.rows = Array.isArray(rows) ? rows : [rows]; call.options = o ?? null; return b; },
            update: (patch: Row, o?: { count?: string }) => { call.verb = 'update'; call.patch = patch; call.count = o?.count === 'exact'; return b; },
            delete: (o?: { count?: string }) => { call.verb = 'delete'; call.count = o?.count === 'exact'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            like: (col: string, val: string) => { call.preds.push({ op: 'like', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`fake db: unmodelled not(${col}, ${op}, ${String(val)})`);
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
                if ((s.data?.length ?? 0) > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not exactly one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b;
    };

    db.client = {
        from: (table: string) => builder(table),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: unknown) => { broadcasts.push({ channel: name, event, payload }); return { success: true }; },
        }),
        removeChannel: () => {},
    };
    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { broadcasts.push(asSent(s)); });
    return db;
}

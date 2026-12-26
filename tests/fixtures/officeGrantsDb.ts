// It is tests/fixtures/govClockDb.ts's model (the REAL query chain runs; the outcome is read off the rows) plus what the
// resolver, the holder walk and the policy writer lean on.
//
//   - filters: eq / neq / in / is / gt / gte / lt / lte / not(col, 'is', null) / or('a.is.null,b.gt."x"') /
//     overlaps(col, [..]) (an array column sharing a value with the list) / contains(col, [..]) / containedBy(col, [..]);
//     a timestamp compares as an instant, so '2026-01-01T00:00:00Z' and '…+00:00' agree;
//   - a conditional UPDATE / DELETE touches only the rows its predicates match, and `.select(cols)` after a write
//     returns exactly those rows (RETURNING);
//   - `{ count: 'exact', head: true }` answers a count; a row read is capped at `maxRows` (PostgREST's max-rows, 1000
//     by default) BELOW whatever limit/range asked for;
//   - embeds `alias:table!hint(cols)` resolve through RELATIONS (a to-one join on a foreign key); `!inner` drops a row
//     with no match;
//   - UNIQUE keys on insert (office_grant_policy's primary key): a second row is 23505, as Postgres says;
//   - `fail(call)` injects a Postgrest-shaped error for any call; `rpc(fn, args)` is answered by `db.rpc`.
//
// Deliberately NOT modelled: transactions, triggers, CHECKs, RLS.

import { jsonPathOf, jsonPathValue } from '../helpers/fakePostgrest';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete';
type Op = 'eq' | 'neq' | 'in' | 'is' | 'isnot' | 'gt' | 'gte' | 'lt' | 'lte' | 'cs' | 'cd' | 'ov';
export interface Pred { op: Op; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    preds: Pred[];
    ors: Pred[][];
    patch: Row | null;
    rows: Row[] | null;
    limit: number | null;
    range: [number, number] | null;
}
export interface DbError { code: string; message: string }

/** table → alias → the joined table and the parent's foreign key column. */
const RELATIONS: Record<string, Record<string, { table: string; fk: string }>> = {
    government_position_holders: {
        position: { table: 'government_positions', fk: 'position_id' },
        user: { table: 'users', fk: 'user_id' },
    },
    role_permissions: {
        permission: { table: 'permissions', fk: 'permission_id' },
    },
};

/** table → the column sets that are unique (an insert repeating one is 23505). */
const UNIQUES: Record<string, string[][]> = {
    office_grant_policy: [['organization_id']],
};

const ISO_RE = /^\d{4}-\d{2}-\d{2}T/;
const isNullish = (v: unknown) => v === null || v === undefined;

function cmp(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const sa = String(a);
    const sb = String(b);
    if (ISO_RE.test(sa) && ISO_RE.test(sb)) return Date.parse(sa) - Date.parse(sb);
    const na = Number(sa);
    const nb = Number(sb);
    if (sa !== '' && sb !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function test(r: Row, p: Pred): boolean {
    if (p.col.includes('.')) throw new Error(`officeGrantsDb: an embed-scoped filter is not modelled (${p.col})`);
    const v = r[p.col];
    switch (p.op) {
        case 'eq': return !isNullish(v) && cmp(v, p.val) === 0;
        case 'neq': return !isNullish(v) && cmp(v, p.val) !== 0;
        case 'in': return !isNullish(v) && (p.val as unknown[]).some((x) => cmp(v, x) === 0);
        case 'is': return p.val === null ? isNullish(v) : v === p.val;
        case 'isnot': return p.val === null ? !isNullish(v) : v !== p.val;
        case 'gt': return !isNullish(v) && cmp(v, p.val) > 0;
        case 'gte': return !isNullish(v) && cmp(v, p.val) >= 0;
        case 'lt': return !isNullish(v) && cmp(v, p.val) < 0;
        case 'lte': return !isNullish(v) && cmp(v, p.val) <= 0;
        case 'cs': return Array.isArray(v) && (p.val as unknown[]).every((x) => v.some((y) => cmp(y, x) === 0));
        case 'cd': return Array.isArray(v) && v.every((x) => (p.val as unknown[]).some((y) => cmp(y, x) === 0));
        case 'ov': return Array.isArray(v) && (p.val as unknown[]).some((x) => v.some((y) => cmp(y, x) === 0));
    }
}

/** `a.is.null,b.gt."2026-…"` → predicates (the forms the app writes). */
export function parseOr(filters: string): Pred[] {
    const out: Pred[] = [];
    for (const part of filters.split(/,(?=[a-z_]+\.)/)) {
        const m = /^([a-z_]+)\.(eq|neq|is|gt|gte|lt|lte)\.(.*)$/.exec(part.trim());
        if (!m) throw new Error(`officeGrantsDb: unmodelled or() member "${part}"`);
        let raw = m[3];
        if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
        const val = m[2] === 'is' ? (raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw) : raw;
        out.push({ op: m[2] as Op, col: m[1], val });
    }
    return out;
}

function topLevel(cols: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const c of cols) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
        } else cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter(Boolean);
}

export interface OfficeGrantsDb {
    client: { from: (table: string) => unknown; rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }> };
    rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }>;
    tables: Record<string, Row[]>;
    calls: Call[];
    fail: (call: Call) => DbError | null;
    maxRows: number | null;
    /**
     * Government's switch (settings.governmentsConfig) for every org, while the test holds no `settings` table of its own:
     * ON by default (offices grant only while Government is on).
     */
    governmentOn: boolean;
    reads(table?: string): Call[];
    writes(table?: string): Call[];
}

export function makeOfficeGrantsDb(seed: Record<string, Row[]> = {}): OfficeGrantsDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    let nextId = 10_000;
    const db: OfficeGrantsDb = {
        client: { from: (t: string) => builder(t), rpc: (fn: string, args: Row) => db.rpc(fn, args) },
        rpc: async (fn: string) => ({ data: null, error: { code: '42883', message: `function ${fn} does not exist` } }),
        tables,
        calls,
        fail: () => null,
        maxRows: 1000,
        governmentOn: true,
        reads: (table?: string) => calls.filter((c) => c.verb === 'select' && (table === undefined || c.table === table)),
        writes: (table?: string) => calls.filter((c) => c.verb !== 'select' && (table === undefined || c.table === table)),
    };

    const project = (table: string, row: Row, columns: string | null): Row => {
        if (!columns) return { ...row };
        const out: Row = {};
        for (const item of topLevel(columns.replace(/\s+/g, ' '))) {
            const embed = /^([a-z_]+):([a-z_]+)(!inner|![a-z_]+)?\((.*)\)$/s.exec(item);
            if (embed) {
                const [, alias, joined, hint, inner] = embed;
                const rel = RELATIONS[table]?.[alias];
                if (!rel) throw new Error(`officeGrantsDb: unmodelled embed ${table}.${alias}`);
                const target = (tables[joined] ?? []).find((j) => !isNullish(row[rel.fk]) && cmp(j.id, row[rel.fk]) === 0);
                out[alias] = target ? project(joined, target, inner) : null;
                if (hint === '!inner' && !target) out.__dropped = true;
                continue;
            }
            const c = item.trim();
            // A JSON path (`alias:value->field`) answers as PostgREST does, under its own name.
            if (c.includes('->')) { const path = jsonPathOf(c); out[path.name] = jsonPathValue(row[path.column], path); continue; }
            if (c) out[c] = row[c] ?? null;
        }
        return out;
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], ors: [], patch: null, rows: null, limit: null, range: null };
        const orderBy: Array<{ col: string; ascending: boolean }> = [];
        let returning = false;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            if (table === 'settings' && tables.settings === undefined && call.verb === 'select') {
                const eqOf = (col: string) => call.preds.find((p) => p.op === 'eq' && p.col === col)?.val;
                const rows = eqOf('key') === 'governmentsConfig'
                    ? [{ organization_id: eqOf('organization_id'), key: 'governmentsConfig', value: { enabled: db.governmentOn } }]
                    : [];
                return { data: rows.map((r) => project(table, r, call.columns)), count: null, error: null };
            }
            const list = (tables[table] ||= []);
            const match = (r: Row) => call.preds.every((p) => test(r, p)) && call.ors.every((g) => g.some((p) => test(r, p)));
            if (call.verb === 'insert') {
                const inserted: Row[] = (call.rows ?? []).map((r) => ({ id: nextId++, ...r }));
                for (const keys of UNIQUES[table] ?? []) {
                    for (const r of inserted) {
                        if (list.some((x) => keys.every((k) => cmp(x[k], r[k]) === 0))) {
                            return { data: null, count: null, error: { code: '23505', message: `duplicate key value violates unique constraint on ${table}` } };
                        }
                    }
                }
                list.push(...inserted);
                return { data: returning ? inserted.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'update') {
                const hit = list.filter(match);
                for (const r of hit) Object.assign(r, call.patch);
                return { data: returning ? hit.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'delete') {
                const hit = list.filter(match);
                tables[table] = list.filter((r) => !hit.includes(r));
                return { data: returning ? hit.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            }
            const hit = list.filter(match);
            if (call.head) return { data: null, count: hit.length, error: null };
            const sorted = [...hit].sort((a, b) => {
                for (const { col, ascending } of orderBy) {
                    const x = a[col];
                    const y = b[col];
                    if (isNullish(x) && isNullish(y)) continue;
                    if (isNullish(x)) return 1;
                    if (isNullish(y)) return -1;
                    const c = cmp(x, y);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            if (db.maxRows !== null) page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(table, r, call.columns)).filter((r) => !r.__dropped), count: null, error: null };
        };

        const b: Record<string, unknown> = {};
        const chain = (fn: (...args: never[]) => void) => (...args: never[]) => { fn(...args); return b; };
        Object.assign(b, {
            select: chain(((cols?: string, opts?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = opts?.head === true;
                } else {
                    returning = true;
                    call.columns = cols ?? null;
                }
            }) as never),
            insert: chain(((r: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(r) ? r : [r]; }) as never),
            update: chain(((p: Row) => { call.verb = 'update'; call.patch = p; call.rows = [p]; }) as never),
            delete: chain((() => { call.verb = 'delete'; }) as never),
            eq: chain(((col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); }) as never),
            neq: chain(((col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); }) as never),
            in: chain(((col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); }) as never),
            is: chain(((col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); }) as never),
            gt: chain(((col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); }) as never),
            gte: chain(((col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); }) as never),
            lt: chain(((col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); }) as never),
            lte: chain(((col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); }) as never),
            contains: chain(((col: string, val: unknown[]) => { call.preds.push({ op: 'cs', col, val }); }) as never),
            containedBy: chain(((col: string, val: unknown[]) => { call.preds.push({ op: 'cd', col, val }); }) as never),
            overlaps: chain(((col: string, val: unknown[]) => { call.preds.push({ op: 'ov', col, val }); }) as never),
            not: chain(((col: string, op: string, val: unknown) => {
                if (op !== 'is') throw new Error(`officeGrantsDb: unmodelled not(${op})`);
                call.preds.push({ op: 'isnot', col, val });
            }) as never),
            or: chain(((filters: string) => { call.ors.push(parseOr(filters)); }) as never),
            order: chain(((col: string, opts?: { ascending?: boolean; referencedTable?: string }) => {
                if (!opts?.referencedTable) orderBy.push({ col, ascending: opts?.ascending ?? true });
            }) as never),
            limit: chain(((n: number, opts?: { referencedTable?: string }) => { if (!opts?.referencedTable) call.limit = n; }) as never),
            range: chain(((from: number, to: number) => { call.range = [from, to]; }) as never),
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                const list = s.data ?? [];
                if (list.length > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: list[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                const list = s.data ?? [];
                if (list.length !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not exactly one row' } });
                return Promise.resolve({ data: list[0], error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        });
        return b;
    };
    return db;
}

/** Rows of `table` matching a plain object of column values. */
export function rowsWhere(db: OfficeGrantsDb, table: string, where: Row): Row[] {
    return (db.tables[table] ?? []).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
}

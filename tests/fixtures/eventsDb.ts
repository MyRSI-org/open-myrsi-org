// A small PostgREST fake for the Events EA suites (tests/events*.test.ts). It models what lib/db/events.ts, eventAllies.ts,
// eventsPublic.ts and eventsGone.ts ask of PostgREST: explicit column lists (a `*` throws), eq / neq / in / is / gt / gte /
// lt / lte / not-is, the `or` logic tree (with `and(...)` and `in.(...)`), order, limit, maybeSingle / single, a head count,
// insert / update / upsert / delete with `.select`, and ONE embed: `member:users!org_event_answers_user_fkey!inner(id)`, the
// live-member join, filtered by `member.<col>` (an inner join: a row with no live match is dropped, as PostgREST does).
// `faults` fails a request by 'table:verb' ('table:count' for a head count, 'table:names' for an embed read); every request
// lands in `calls`. An `or` with { referencedTable: 'member' } filters the embed. 047's two partial unique indexes on
// org_events hold on insert and update as Postgres holds them (23505, nothing written): org_events_patch_once (one row per
// org and label) and org_events_one_open_offer (one `offered` row per org). The week after's to-one inner joins,
// `<alias>:quartermaster_locations!inner(id)` and `<alias>:warehouse_catalog!inner(id)` (on location_id and catalog_id), are
// modelled too, filtered by `<alias>.<col>`; `rpcs` answers a named rpc (absent: the rpc fails, as before). `filter(col, 'eq',
// json)` compares a jsonb column as jsonb (the module switches' compare-and-set).
import { jsonbEquals } from '../helpers/jsonbEq';

export type Row = Record<string, unknown>;
export interface Call { table: string; verb: string; filters: string[]; columns: string | null; head: boolean }

type RpcAnswer = { data: unknown; error: { code: string; message: string } | null };

export interface EventsDb {
    tables: Record<string, Row[]>;
    faults: Set<string>;
    calls: Call[];
    rpcs: Record<string, (args: Record<string, unknown>) => RpcAnswer>;
}

export const db: EventsDb = { tables: {}, faults: new Set(), calls: [], rpcs: {} };

export function resetDb(tables: Record<string, Row[]>): EventsDb {
    db.tables = { org_events: [], org_event_answers: [], users: [], units: [], organizations: [], roles: [], ...tables };
    db.faults = new Set();
    db.calls = [];
    db.rpcs = {};
    return db;
}

type Pred = (row: Row) => boolean;

const coerce = (rowVal: unknown, v: string): unknown => {
    if (typeof rowVal === 'number') return Number(v);
    if (typeof rowVal === 'boolean') return v === 'true';
    if (v === 'null') return null;
    return v;
};

function cmp(op: string, rowVal: unknown, raw: unknown): boolean {
    const v = typeof raw === 'string' ? coerce(rowVal, raw) : raw;
    switch (op) {
        case 'eq': return rowVal === v;
        case 'neq': return rowVal !== v && rowVal !== null && rowVal !== undefined;
        case 'gt': return rowVal !== null && rowVal !== undefined && (rowVal as number) > (v as number);
        case 'gte': return rowVal !== null && rowVal !== undefined && (rowVal as number) >= (v as number);
        case 'lt': return rowVal !== null && rowVal !== undefined && (rowVal as number) < (v as number);
        case 'lte': return rowVal !== null && rowVal !== undefined && (rowVal as number) <= (v as number);
        case 'is': return v === null || v === 'null' ? rowVal === null || rowVal === undefined : rowVal === v;
        default: throw new Error(`eventsDb: op ${op} not modelled`);
    }
}

/** Split on commas at depth 0. */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur) out.push(cur);
    return out;
}

function termPred(term: string): Pred {
    if (term.startsWith('and(') && term.endsWith(')')) {
        const parts = splitTop(term.slice(4, -1)).map(termPred);
        return (r) => parts.every((p) => p(r));
    }
    const m = /^([a-z_]+)\.(eq|neq|gt|gte|lt|lte|is|in)\.(.*)$/.exec(term);
    if (!m) throw new Error(`eventsDb: or term not modelled: ${term}`);
    const [, col, op, val] = m;
    if (op === 'in') {
        const list = val.replace(/^\(|\)$/g, '').split(',');
        return (r) => list.some((x) => cmp('eq', r[col], x));
    }
    return (r) => cmp(op, r[col], val);
}

const EMBED_RE = /,\s*member:users!org_event_answers_user_fkey!inner\(id\)/;
/** The to-one inner joins modelled beside the member join: the joined table and the row's column that names it. */
const JOINS: Record<string, string> = { quartermaster_locations: 'location_id', warehouse_catalog: 'catalog_id' };
const JOIN_RE = /,\s*([a-z_]+):([a-z_]+)!inner\(id\)/g;

/** 047's partial unique indexes on org_events: the first one a table breaks, or null. */
const UNIQUE_047: Array<{ name: string; where: (r: Row) => boolean; key: (r: Row) => string }> = [
    { name: 'org_events_patch_once', where: (r) => r.patch_label !== null && r.patch_label !== undefined, key: (r) => `${String(r.organization_id)}|${String(r.patch_label)}` },
    { name: 'org_events_one_open_offer', where: (r) => r.offer_state === 'offered', key: (r) => String(r.organization_id) },
];
function brokenIndex(table: string, rows: Row[]): string | null {
    if (table !== 'org_events') return null;
    for (const ix of UNIQUE_047) {
        const seen = new Set<string>();
        for (const r of rows) {
            if (!ix.where(r)) continue;
            const k = ix.key(r);
            if (seen.has(k)) return ix.name;
            seen.add(k);
        }
    }
    return null;
}
const uniqueViolation = (name: string) => ({ data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${name}"` } });

class Query implements PromiseLike<{ data: unknown; error: { code: string; message: string } | null; count?: number | null }> {
    private preds: Pred[] = [];
    private embedPreds: Pred[] = [];
    private filterLog: string[] = [];
    private orders: Array<{ col: string; asc: boolean }> = [];
    private lim: number | null = null;
    private mode: 'many' | 'maybe' | 'single' = 'many';
    private columns: string | null = null;
    private head = false;
    private count = false;
    private returning = false;
    private embed = false;
    private joins: Array<{ alias: string; table: string; preds: Pred[] }> = [];

    constructor(private table: string, private verb: 'select' | 'insert' | 'update' | 'upsert' | 'delete', private body: Row | Row[] | null = null, private conflict: string | null = null) {}

    select(cols?: string, opts?: { count?: string; head?: boolean }) {
        if (cols === undefined || cols.includes('*')) throw new Error('eventsDb: a wildcard or implicit select (Rule 1)');
        this.embed = EMBED_RE.test(cols);
        const rest = cols.replace(EMBED_RE, '');
        for (const m of rest.matchAll(JOIN_RE)) {
            if (!JOINS[m[2]]) throw new Error(`eventsDb: join ${m[2]} not modelled`);
            this.joins.push({ alias: m[1], table: m[2], preds: [] });
        }
        this.columns = rest.replace(JOIN_RE, '');
        if (this.verb !== 'select') this.returning = true;
        if (opts?.count === 'exact') this.count = true;
        if (opts?.head) this.head = true;
        return this;
    }
    private joinOf(col: string) { return this.joins.find((j) => col.startsWith(`${j.alias}.`)); }
    private add(col: string, p: Pred, desc: string) {
        this.filterLog.push(desc);
        const join = this.joinOf(col);
        if (join) join.preds.push(p);
        else if (col.startsWith('member.')) this.embedPreds.push(p);
        else this.preds.push(p);
        return this;
    }
    private field(col: string) {
        const join = this.joinOf(col);
        if (join) return col.slice(join.alias.length + 1);
        return col.startsWith('member.') ? col.slice(7) : col;
    }
    eq(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('eq', r[f], v), `${col}=eq.${String(v)}`); }
    neq(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('neq', r[f], v), `${col}=neq.${String(v)}`); }
    gt(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('gt', r[f], v), `${col}=gt.${String(v)}`); }
    gte(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('gte', r[f], v), `${col}=gte.${String(v)}`); }
    lt(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('lt', r[f], v), `${col}=lt.${String(v)}`); }
    lte(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('lte', r[f], v), `${col}=lte.${String(v)}`); }
    is(col: string, v: unknown) { const f = this.field(col); return this.add(col, (r) => cmp('is', r[f], v), `${col}=is.${String(v)}`); }
    filter(col: string, op: string, v: unknown) {
        if (op !== 'eq') throw new Error(`eventsDb: filter ${op} not modelled`);
        const f = this.field(col);
        return this.add(col, (r) => jsonbEquals(r[f], v), `${col}=eq.${String(v)}`);
    }
    in(col: string, vs: readonly unknown[]) { const f = this.field(col); return this.add(col, (r) => vs.some((v) => cmp('eq', r[f], v)), `${col}=in.(${vs.join(',')})`); }
    not(col: string, op: string, v: unknown) {
        if (op !== 'is') throw new Error('eventsDb: not() only with is');
        const f = this.field(col);
        return this.add(col, (r) => !cmp('is', r[f], v), `${col}=not.is.${String(v)}`);
    }
    or(expr: string, opts?: { referencedTable?: string }) {
        const terms = splitTop(expr).map(termPred);
        if (opts?.referencedTable !== undefined && opts.referencedTable !== 'member') throw new Error('eventsDb: or on an embed other than member');
        const on = opts?.referencedTable === 'member' ? 'member.' : '';
        return this.add(on, (r) => terms.some((t) => t(r)), `${on}or=(${expr})`);
    }
    order(col: string, opts?: { ascending?: boolean }) { this.orders.push({ col, asc: opts?.ascending !== false }); return this; }
    limit(n: number) { this.lim = n; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    single() { this.mode = 'single'; return this; }

    private project(r: Row): Row {
        if (!this.columns) return { ...r };
        const out: Row = {};
        for (const c of this.columns.split(',').map((s) => s.trim()).filter(Boolean)) out[c] = r[c] ?? null;
        if (this.embed) out.member = { id: r.user_id };
        return out;
    }

    private liveJoin(r: Row): boolean {
        for (const j of this.joins) {
            const target = (db.tables[j.table] ?? []).find((x) => x.id === r[JOINS[j.table]]);
            if (!target || !j.preds.every((p) => p(target))) return false;
        }
        if (!this.embed) return true;
        const u = (db.tables.users ?? []).find((x) => x.id === r.user_id && x.organization_id === r.organization_id);
        return !!u && this.embedPreds.every((p) => p(u));
    }

    private run(): { data: unknown; error: { code: string; message: string } | null; count?: number | null } {
        db.calls.push({ table: this.table, verb: this.verb, filters: this.filterLog, columns: this.columns, head: this.head });
        const key = `${this.table}:${this.count && this.head ? 'count' : this.verb}`;
        const names = this.embed && !this.head && db.faults.has(`${this.table}:names`);
        if (names || db.faults.has(key) || db.faults.has(`${this.table}:*`)) return { data: null, error: { code: 'XX000', message: `fault ${key}` }, count: null };
        const rows = (db.tables[this.table] ??= []);
        if (this.verb === 'insert') {
            const list = (Array.isArray(this.body) ? this.body : [this.body]) as Row[];
            const freeId = () => { let n = rows.length + 1; const idOf = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`; while (rows.some((r) => r.id === idOf(n))) n++; return idOf(n); };
            const made = list.map((b) => ({ id: b.id ?? freeId(), posted_at: new Date().toISOString(), updated_at: new Date().toISOString(), cancelled_at: null, patch_label: null, offer_state: null, ...b }));
            const broken = brokenIndex(this.table, [...rows, ...made]);
            if (broken) return uniqueViolation(broken);
            rows.push(...made);
            const out = made.map((r) => this.project(r));
            return { data: this.mode === 'many' ? out : out[0], error: null };
        }
        if (this.verb === 'upsert') {
            const keys = (this.conflict ?? 'id').split(',');
            for (const b of (Array.isArray(this.body) ? this.body : [this.body]) as Row[]) {
                const at = rows.findIndex((r) => keys.every((k) => r[k] === b[k]));
                if (at >= 0) rows[at] = { ...rows[at], ...b };
                else rows.push({ ...b });
            }
            return { data: null, error: null };
        }
        const matched = rows.filter((r) => this.preds.every((p) => p(r)) && this.liveJoin(r));
        if (this.verb === 'update') {
            const after = rows.map((r) => (matched.includes(r) ? { ...r, ...this.body } : r));
            const broken = brokenIndex(this.table, after);
            if (broken) return uniqueViolation(broken);
            for (const r of matched) Object.assign(r, this.body);
            const out = this.returning ? matched.map((r) => this.project(r)) : null;
            if (out && this.mode === 'maybe') return { data: out[0] ?? null, error: null };
            return { data: out, error: null };
        }
        if (this.verb === 'delete') {
            db.tables[this.table] = rows.filter((r) => !matched.includes(r));
            return { data: null, error: null };
        }
        let out = [...matched];
        for (const o of [...this.orders].reverse()) {
            out.sort((a, b) => {
                const x = a[o.col] as string | number; const y = b[o.col] as string | number;
                if (x === y) return 0;
                return (x < y ? -1 : 1) * (o.asc ? 1 : -1);
            });
        }
        const total = out.length;
        if (this.lim !== null) out = out.slice(0, this.lim);
        if (this.head) return { data: null, error: null, count: this.count ? total : null };
        const data = out.map((r) => this.project(r));
        if (this.mode === 'maybe') return { data: data[0] ?? null, error: null };
        if (this.mode === 'single') return data[0] ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        return { data, error: null, count: this.count ? total : null };
    }

    then<A, B>(ok?: ((v: { data: unknown; error: { code: string; message: string } | null; count?: number | null }) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
        return Promise.resolve().then(() => this.run()).then(ok, bad);
    }
}

export const fakeSupabase = {
    from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string; head?: boolean }) => new Query(table, 'select').select(cols, opts),
        insert: (body: Row | Row[]) => new Query(table, 'insert', body),
        update: (patch: Row) => new Query(table, 'update', patch),
        upsert: (body: Row | Row[], opts?: { onConflict?: string }) => new Query(table, 'upsert', body, opts?.onConflict ?? null),
        delete: () => new Query(table, 'delete'),
    }),
    rpc: (name: string, args: Record<string, unknown> = {}) => {
        db.calls.push({ table: `rpc:${name}`, verb: 'rpc', filters: Object.entries(args).map(([k, v]) => `${k}=${String(v)}`), columns: null, head: false });
        const answer = db.rpcs[name];
        return Promise.resolve(answer ? answer(args) : { data: null, error: { code: 'XX000', message: 'rpc not modelled' } });
    },
};

export const supabaseServerMock = () => ({
    supabase: fakeSupabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    serverKeyFormat: () => 'unknown',
});

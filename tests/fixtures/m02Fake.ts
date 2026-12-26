// It returns FULL rows (a select's column list is ignored, so a test seeds embedded values under
// their alias — `participants`, `limiting_markers`, `owner` — exactly as PostgREST would nest them),
// and models.
//   - filters eq / neq / in / is / gt / lt / not(col,'is',null), a flat or('a.eq.x,b.eq.y'), orders, limit, range,
//     head counts, and a row read's count beside its rows (`{ count: 'exact' }`);
//   - maybeSingle / single (PGRST116 on more than one row for single);
//   - insert / upsert (onConflict + ignoreDuplicates: only inserted rows come back) / update / delete,
//     each with `.select()` returning the rows it wrote;
//   - `opts.uniques`: a partial unique index, as a key function: an insert with a clash answers 23505 and writes nothing;
//   - rpc(fn, args) through `rpc` handlers the test passes (the 015 seat functions are modelled in
//     tests/fixtures/m02Seats.ts — their SQL is proven on PGlite, these prove the server's wiring);
//   - `faults['table:verb']` / `faults['rpc:fn']` inject a Postgrest-shaped error;
//   - `faults['table:column:name']` fails a select naming that column;
//   - every call lands in `calls` (table, verb, filters, patch / rows).
// Numeric ids for every table but those listed in `uuidIdTables`.
export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string }
export interface Result { data: unknown; error: PgError | null; count?: number | null }
type Verb = 'select' | 'insert' | 'upsert' | 'update' | 'delete';
interface Filter { op: 'eq' | 'neq' | 'in' | 'is' | 'gt' | 'lt' | 'gte' | 'lte' | 'notnull' | 'anyeq' | 'anyterm'; col: string; val: unknown }
export interface Call { table: string; verb: Verb; filters: Filter[]; patch: Row | null; rows: Row[] | null; columns: string | null }
export type RpcHandler = (args: Row, fake: M02Fake) => Result;

export interface M02Fake {
    tables: Record<string, Row[]>;
    calls: Call[];
    rpcs: Array<{ fn: string; args: Row }>;
    faults: Record<string, PgError>;
    client: {
        from: (table: string) => unknown;
        rpc: (fn: string, args?: Row) => Promise<Result>;
        auth: { getUser: () => Promise<{ data: { user: null }; error: { message: string } }> };
        channel: () => { httpSend: () => Promise<{ success: true }>; send: () => Promise<string>; subscribe: () => unknown };
        removeChannel: () => void;
    };
    nextId: () => number;
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || String(a) === String(b);
/** A `col->>key` filter as PostgREST reads it: the key's text (an object as JSON), null when absent. */
const jsonText = (r: Row, path: string): string | null => {
    const [col, key] = path.split('->>');
    const o = r[col];
    const x = typeof o === 'object' && o !== null ? (o as Row)[key] : undefined;
    return x === undefined || x === null ? null : typeof x === 'object' ? JSON.stringify(x) : String(x);
};

/**
 * A child table an embed is built from when the seeded row does not hold it, and the key it joins on. `always`: built for any select
 * that names it; else only for one that filters it or joins it `!inner` (the joint legs' `ally`), so an unfiltered embed (the
 * list's `allied_orgs`) answers as the seeded rows hold it, as it always has.
 */
const BUILT: Record<string, { fk: string; always: boolean }> = {
    operation_grants: { fk: 'operation_id', always: true },
    operation_allied_orgs: { fk: 'operation_id', always: false },
};

export function makeM02Fake(seed: Record<string, Row[]>, opts: { rpc?: Record<string, RpcHandler>; uuidIdTables?: string[]; uniques?: Record<string, (r: Row) => string | null> } = {}): M02Fake {
    let n = 1000;
    const uuidIdTables = new Set(opts.uuidIdTables ?? ['operations', 'fleet_bookings', 'organizations', 'eam_messages', 'operation_reminders']);
    const fake: M02Fake = {
        tables: Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
        calls: [],
        rpcs: [],
        faults: {},
        client: undefined as unknown as M02Fake['client'],
        nextId: () => ++n,
    };
    const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

    class Q implements PromiseLike<Result> {
        private verb: Verb = 'select';
        private filters: Filter[] = [];
        private orders: Array<{ col: string; asc: boolean }> = [];
        private lim: number | null = null;
        private rng: [number, number] | null = null;
        private head = false;
        /** `{ count: 'exact' }` on a row read: the answer carries the count of every row the filters match. */
        private counted = false;
        private returning = false;
        private patch: Row = {};
        private rows: Row[] = [];
        private up: { onConflict?: string; ignoreDuplicates?: boolean } = {};
        private columns: string | null = null;
        constructor(private readonly table: string) {}
        select(cols?: string, o?: { count?: string; head?: boolean }) {
            this.columns = cols ?? null;
            if (this.verb === 'select') { this.head = !!o?.head; this.counted = o?.count === 'exact'; } else this.returning = true;
            return this;
        }
        insert(rows: Row | Row[]) { this.verb = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
        upsert(rows: Row | Row[], o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) { this.verb = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.up = o; return this; }
        update(p: Row) { this.verb = 'update'; this.patch = p; return this; }
        delete() { this.verb = 'delete'; return this; }
        eq(col: string, val: unknown) { this.filters.push({ op: 'eq', col, val }); return this; }
        neq(col: string, val: unknown) { this.filters.push({ op: 'neq', col, val }); return this; }
        in(col: string, val: unknown[]) { this.filters.push({ op: 'in', col, val }); return this; }
        is(col: string, val: unknown) { this.filters.push({ op: 'is', col, val }); return this; }
        gt(col: string, val: unknown) { this.filters.push({ op: 'gt', col, val }); return this; }
        lt(col: string, val: unknown) { this.filters.push({ op: 'lt', col, val }); return this; }
        gte(col: string, val: unknown) { this.filters.push({ op: 'gte', col, val }); return this; }
        lte(col: string, val: unknown) { this.filters.push({ op: 'lte', col, val }); return this; }
        not(col: string, op: string, val: unknown) {
            if (op !== 'is' || val !== null) throw new Error(`m02 fake: unmodelled not(${col}, ${op})`);
            this.filters.push({ op: 'notnull', col, val: null });
            return this;
        }
        /** A flat list of `col.eq.val` terms (activeAlliancePairs' shape), or with `col.is.null`, `col.not.is.null` and `col.neq.val` (notClientFilter's, unlinkNonMembers'); any other or() throws. */
        or(expr: string): this {
            const mixed = expr.split(',').map((t) => /^([a-z_]+)\.(is\.null|not\.is\.null|neq\.[^,()]+|eq\.[^,()]+)$/.exec(t));
            if (mixed.every((m) => m) && mixed.some((m) => !m![2].startsWith('eq.'))) {
                this.filters.push({ op: 'anyterm', col: '', val: mixed.map((m) => [m![1], m![2]]) });
                return this;
            }
            const terms = expr.split(',').map((t) => /^([a-z_]+)\.eq\.([^,()]+)$/.exec(t));
            if (terms.some((m) => !m)) throw new Error(`m02 fake: unmodelled or(${expr})`);
            this.filters.push({ op: 'anyeq', col: '', val: terms.map((m) => [m![1], m![2]]) });
            return this;
        }
        order(col: string, o?: { ascending?: boolean; referencedTable?: string }) { if (!o?.referencedTable) this.orders.push({ col, asc: o?.ascending ?? true }); return this; }
        limit(k: number, o?: { referencedTable?: string }) { if (!o?.referencedTable) this.lim = k; return this; }
        range(a: number, b: number) { this.rng = [a, b]; return this; }
        /** A filter on an embed's column (`alias.col`): it filters that embed's rows (embedOf), never the parent row. */
        private static onEmbed(f: Filter): boolean { return f.col.includes('.') && !f.col.includes('->'); }
        /**
         * The row with each embed the select names filtered by its `alias.col` eq filters, as PostgREST does; an embed the row does
         * not hold is built from a child table BUILT names (the viewer's own run grant, `my_run:operation_grants(...)`). An
         * `!inner` embed left empty drops the row (null), as PostgREST's inner join does (opsPast's and opSearch's joint legs).
         */
        private embedOf(r: Row): Row | null {
            const out = { ...r };
            for (const [, alias, child, hints] of (this.columns ?? '').matchAll(/(\w+):(\w+)((?:!\w+)*)\(/g)) {
                const keep = this.filters.filter((f) => Q.onEmbed(f) && f.col.startsWith(`${alias}.`));
                const inner = hints.split('!').includes('inner');
                const built = BUILT[child];
                const build = built && !(alias in out) && (built.always || inner || keep.length > 0);
                const held = Array.isArray(out[alias]) ? out[alias] as Row[] : build ? (fake.tables[child] ?? []).filter((c) => same(c[built.fk], r.id)) : null;
                if (!held && keep.length > 0) throw new Error(`m02 fake: unmodelled filter on the embed ${alias} of ${this.table} (neither held nor built)`);
                if (!held) continue;
                out[alias] = held.filter((c) => keep.every((f) => same(c[f.col.slice(alias.length + 1)], f.val)));
                if (inner && (out[alias] as Row[]).length === 0) return null;
            }
            return out;
        }
        /**
         * An embed filter the fake models: an eq, on a select, on an embed the select names as `alias:table(...)` (an `!inner` one
         * included, embedOf). Anything else throws rather than answer every parent row with the filter dropped.
         */
        private assertEmbedFilters(): void {
            for (const f of this.filters.filter((x) => Q.onEmbed(x))) {
                const alias = f.col.slice(0, f.col.indexOf('.'));
                const named = new RegExp(`(?:^|[\\s,(])${alias}:\\w+(?:!\\w+)*\\(`).test(this.columns ?? '');
                if (this.verb !== 'select' || f.op !== 'eq' || !named) {
                    throw new Error(`m02 fake: unmodelled ${f.op} filter ${f.col} on ${this.verb} ${this.table}`);
                }
            }
        }
        private match(r: Row): boolean {
            return this.filters.every((f) => {
                if (Q.onEmbed(f)) return true;
                const v = f.col.includes('->>') ? jsonText(r, f.col) : r[f.col];
                switch (f.op) {
                    case 'eq': return v !== null && v !== undefined && same(v, f.val);
                    case 'neq': return v !== null && v !== undefined && !same(v, f.val);
                    case 'in': return (f.val as unknown[]).some((x) => same(x, v));
                    case 'is': return f.val === null ? v === null || v === undefined : v === f.val;
                    case 'gt': return v !== null && v !== undefined && String(v) > String(f.val);
                    case 'lt': return v !== null && v !== undefined && String(v) < String(f.val);
                    case 'gte': return v !== null && v !== undefined && String(v) >= String(f.val);
                    case 'lte': return v !== null && v !== undefined && String(v) <= String(f.val);
                    case 'anyterm': return (f.val as Array<[string, string]>).some(([c, t]) => {
                        const has = r[c] !== null && r[c] !== undefined;
                        if (t === 'is.null') return !has;
                        if (t === 'not.is.null') return has;
                        return t.startsWith('neq.') ? has && !same(r[c], t.slice(4)) : has && same(r[c], t.slice(3));
                    });
                    case 'notnull': return v !== null && v !== undefined;
                    case 'anyeq': return (f.val as Array<[string, string]>).some(([c, x]) => r[c] !== null && r[c] !== undefined && same(r[c], x));
                    default: return false;
                }
            });
        }
        private run(): Result {
            this.assertEmbedFilters();
            fake.calls.push({
                table: this.table, verb: this.verb, filters: [...this.filters],
                patch: this.verb === 'update' ? { ...this.patch } : null,
                rows: this.verb === 'insert' || this.verb === 'upsert' ? this.rows.map((r) => ({ ...r })) : null,
                columns: this.columns,
            });
            // A select naming a column the database lacks answers as PostgREST does: this fake otherwise ignores a column list.
            if (this.verb === 'select') {
                for (const name of (this.columns ?? '').split(',')) {
                    const missing = fake.faults[`${this.table}:column:${name.trim()}`];
                    if (missing) return { data: null, error: missing };
                }
            }
            const fault = fake.faults[`${this.table}:${this.verb}`];
            if (fault) return { data: null, error: fault, count: null };
            const list = (fake.tables[this.table] ??= []);
            if (this.verb === 'insert' || this.verb === 'upsert') {
                // A partial unique index the test names: one clash answers 23505 and the statement writes nothing, as Postgres does.
                const uniq = opts.uniques?.[this.table];
                if (uniq && this.verb === 'insert') {
                    const seen = new Set(list.map(uniq).filter((k) => k !== null));
                    for (const r of this.rows) {
                        const k = uniq(r);
                        if (k !== null && seen.has(k)) return { data: null, error: { code: '23505', message: `duplicate key on ${this.table}` }, count: null };
                        if (k !== null) seen.add(k);
                    }
                }
                const keys = this.up.onConflict?.split(',').map((k) => k.trim()) ?? null;
                const out: Row[] = [];
                for (const r of this.rows) {
                    const clash = keys ? list.find((x) => keys.every((k) => same(x[k], r[k]))) : undefined;
                    if (clash) {
                        if (this.up.ignoreDuplicates) continue;
                        Object.assign(clash, r);
                        out.push(clash);
                        continue;
                    }
                    const row = { ...r };
                    if (!('id' in row) && this.table !== 'operation_participants' && this.table !== 'settings') {
                        row.id = uuidIdTables.has(this.table) ? uuid() : fake.nextId();
                    }
                    if (!('created_at' in row)) row.created_at = new Date().toISOString();
                    list.push(row);
                    out.push(row);
                }
                return { data: this.returning ? out.map((x) => ({ ...x })) : null, error: null };
            }
            const hit = list.filter((r) => this.match(r));
            if (this.verb === 'update') {
                for (const r of hit) Object.assign(r, this.patch);
                return { data: this.returning ? hit.map((x) => ({ ...x })) : null, error: null };
            }
            if (this.verb === 'delete') {
                fake.tables[this.table] = list.filter((r) => !hit.includes(r));
                return { data: this.returning ? hit.map((x) => ({ ...x })) : null, error: null };
            }
            // The embeds as the select shapes them; an `!inner` one left empty drops its row before the count, order and window.
            const shaped = hit.map((x) => this.embedOf(x)).filter((x): x is Row => x !== null);
            if (this.head) return { data: null, error: null, count: shaped.length };
            let rows = shaped.sort((a, b) => {
                for (const o of this.orders) {
                    const x = a[o.col]; const y = b[o.col];
                    if (x === y) continue;
                    if (x === null || x === undefined) return 1;
                    if (y === null || y === undefined) return -1;
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
                    if (c !== 0) return o.asc ? c : -c;
                }
                return 0;
            });
            if (this.rng) rows = rows.slice(this.rng[0], this.rng[1] + 1);
            if (this.lim !== null) rows = rows.slice(0, this.lim);
            return { data: rows, error: null, count: this.counted ? shaped.length : null };
        }
        async maybeSingle(): Promise<Result> {
            const r = this.run();
            if (r.error) return r;
            const rows = (r.data as Row[] | null) ?? [];
            if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
            return { data: rows[0] ?? null, error: null };
        }
        async single(): Promise<Result> {
            const r = this.run();
            if (r.error) return r;
            const rows = (r.data as Row[] | null) ?? [];
            return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'not one row' } };
        }
        then<A = Result, B = never>(f?: ((v: Result) => A | PromiseLike<A>) | null, r?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
            return Promise.resolve(this.run()).then(f, r);
        }
    }

    fake.client = {
        from: (table: string) => new Q(table),
        rpc: async (fn: string, args: Row = {}) => {
            fake.rpcs.push({ fn, args: { ...args } });
            const fault = fake.faults[`rpc:${fn}`];
            if (fault) return { data: null, error: fault };
            const h = opts.rpc?.[fn];
            if (!h) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
            return h(args, fake);
        },
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true as const }), send: async () => 'ok', subscribe: () => undefined }),
        removeChannel: () => undefined,
    };
    return fake;
}

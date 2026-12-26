// It behaves like PostgREST and the 010 schema where those tests depend on it.
//
//   - COLUMNS: for the validated tables, a select, filter or patch naming a column the table
//     does not have resolves `{ data: null, error }` (42703 on a read or filter, PGRST204 on a
//     body), as supabase-js does; it never throws. An embed or wildcard on a validated table
//     throws (not modelled).
//   - UUIDS: `operations.id` and `operation_participants.operation_id` are uuid columns; a filter
//     or body value that is not a uuid resolves 22P02, as Postgres refuses it before reading a row.
//   - THE 010 TRIGGER (private.operations_settlement_guard, BEFORE UPDATE ON operations): on a row
//     whose `settled_at` is set, any change to the money and close columns refuses the WHOLE
//     statement with P0001 `operation_settled`; otherwise the trigger owns `settle_ready_at` (now on
//     the transition into Concluded, NULL on the way out, the old value on every other update).
//   - THE TWO ACCUMULATORS (`add_uec_to_operation`, `add_cost_to_operation`) update through the
//     same trigger; a fractional amount is a bigint cast error.
//   - `faults['table:verb']` / `faults['rpc:name']` inject an error for the matching request.
//   - `opts.rpc`: functions a test models (015's seat functions, tests/fixtures/m02Seats.ts).
//   - 064's operation_set_payout_shares (tests/fixtures/payoutSharesSql.ts): each share it writes lands in `calls` as an update
//     of operation_participants, as the function writes that table.
//   - every request lands in `calls` (table, verb, patch / rows, filters) and every rpc in `rpcs`.
import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';
import { payoutSharesModel } from './payoutSharesSql';

export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string }
export interface Result { data: unknown; error: PgError | null; count?: number | null }
export type Verb = 'select' | 'insert' | 'upsert' | 'update' | 'delete';
export interface Filter { op: 'eq' | 'neq' | 'is' | 'in' | 'notIs'; col: string; val: unknown }
export interface Call { table: string; verb: Verb; patch: Row | null; rows: Row[] | null; filters: Filter[]; columns: string | null }

export interface OpsFakeState {
    tables: Record<string, Row[]>;
    /** table -> its real columns. Only tables listed here are validated. */
    columns: Record<string, Set<string>>;
    /** table -> its uuid-typed columns. */
    uuidColumns: Record<string, Set<string>>;
    faults: Record<string, PgError>;
    calls: Call[];
    rpcs: Array<{ fn: string; args: Row }>;
    /** The trigger's now(). */
    now: () => string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The columns the 010 trigger freezes on a settled operation (`settled_by` is exempt). */
export const SETTLED_FROZEN_COLUMNS = [
    'total_uec', 'total_costs', 'payout_mode', 'status', 'active_start_time', 'active_end_time',
    'settle_ready_at', 'settled_at', 'organization_id',
] as const;

export function exportColumnsOf(table: string): Set<string> {
    const list = EXPORT_COLUMNS[table];
    if (!list) throw new Error(`EXPORT_COLUMNS has no entry for ${table}; the fake cannot know its real columns`);
    return new Set(list.split(',').map((c) => c.trim()).filter(Boolean));
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/** BEFORE UPDATE ON operations, one row: the settled refusal, then the ready stamp. */
function operationsSettlementGuard(oldRow: Row, newRow: Row, now: string): PgError | null {
    if (oldRow.settled_at != null) {
        for (const c of SETTLED_FROZEN_COLUMNS) {
            if (!same(oldRow[c], newRow[c])) return { code: 'P0001', message: 'operation_settled' };
        }
        return null;
    }
    const was = oldRow.status === 'Concluded';
    const is = newRow.status === 'Concluded';
    newRow.settle_ready_at = !was && is ? now : was && !is ? null : (oldRow.settle_ready_at ?? null);
    return null;
}

export type OpsRpcHandler = (args: Row, state: OpsFakeState) => Result;

export function makeOpsFake(seed: Record<string, Row[]>, opts: { validate?: string[]; rpc?: Record<string, OpsRpcHandler> } = {}) {
    let tick = 0;
    const state: OpsFakeState = {
        tables: Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
        columns: Object.fromEntries((opts.validate ?? ['operations', 'operation_participants']).map((t) => [t, exportColumnsOf(t)])),
        uuidColumns: { operations: new Set(['id']), operation_participants: new Set(['operation_id']) },
        faults: {},
        calls: [],
        rpcs: [],
        now: () => `2026-09-24T12:00:${String(tick++ % 60).padStart(2, '0')}.000Z`,
    };
    let nextId = 1;

    /** Apply `patch` to `hits` of `table` as one statement: all rows or none. */
    function updateRows(table: string, hits: Row[], patchOf: (r: Row) => Row): PgError | null {
        const next = hits.map((r) => ({ ...r, ...patchOf(r) }));
        if (table === 'operations') {
            const now = state.now();
            for (let i = 0; i < hits.length; i++) {
                const refused = operationsSettlementGuard(hits[i], next[i], now);
                if (refused) return refused;
            }
        }
        hits.forEach((r, i) => Object.assign(r, next[i]));
        return null;
    }

    class FakeQuery implements PromiseLike<Result> {
        private verb: Verb = 'select';
        private rows: Row[] = [];
        private patch: Row = {};
        private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
        private returning = false;
        private head = false;
        private projection: Array<[string, string]> | null = null;
        private readonly filters: Filter[] = [];
        private orderBy: Array<{ col: string; ascending: boolean }> = [];
        private limitN: number | null = null;
        private rangeAB: [number, number] | null = null;
        private error: PgError | null = null;

        constructor(private readonly table: string) {}

        private checkColumn(col: string, where: 'read' | 'body'): void {
            const cols = state.columns[this.table];
            if (!cols || this.error || cols.has(col)) return;
            this.error = where === 'body'
                ? { code: 'PGRST204', message: `Could not find the '${col}' column of '${this.table}' in the schema cache` }
                : { code: '42703', message: `column ${this.table}.${col} does not exist` };
        }

        private checkValue(col: string, val: unknown): void {
            if (this.error || val === null || val === undefined) return;
            if (!state.uuidColumns[this.table]?.has(col)) return;
            const values = Array.isArray(val) ? val : [val];
            if (values.some((v) => typeof v !== 'string' || !UUID_RE.test(v))) {
                this.error = { code: '22P02', message: `invalid input syntax for type uuid: "${String(values[0])}"` };
            }
        }

        private parseSelect(sel: string): void {
            if (/[()*]/.test(sel)) {
                if (state.columns[this.table]) throw new Error(`fake PostgREST: '${sel}' on ${this.table} is not modelled`);
                return;
            }
            this.projection = sel.split(',').map((s) => s.trim()).filter(Boolean).map((tok) => {
                const noCast = tok.split('::')[0];
                const [alias, col] = noCast.includes(':') ? noCast.split(':') : [noCast, noCast];
                this.checkColumn(col.trim(), 'read');
                return [alias.trim(), col.trim()] as [string, string];
            });
        }

        private body(rows: Row[]): void {
            for (const r of rows) {
                for (const [k, v] of Object.entries(r)) {
                    this.checkColumn(k, 'body');
                    this.checkValue(k, v);
                }
            }
        }

        select(cols = '*', o?: { count?: string; head?: boolean }): this {
            this.parseSelect(cols);
            if (this.verb === 'select') this.head = !!o?.head;
            else this.returning = true;
            return this;
        }
        insert(rows: Row | Row[]): this {
            this.verb = 'insert';
            this.rows = Array.isArray(rows) ? rows : [rows];
            this.body(this.rows);
            return this;
        }
        upsert(rows: Row | Row[], o: { onConflict?: string; ignoreDuplicates?: boolean } = {}): this {
            this.verb = 'upsert';
            this.rows = Array.isArray(rows) ? rows : [rows];
            this.upsertOpts = o;
            this.body(this.rows);
            return this;
        }
        update(patch: Row): this {
            this.verb = 'update';
            this.patch = patch;
            this.body([patch]);
            return this;
        }
        delete(): this {
            this.verb = 'delete';
            return this;
        }
        private filter(op: Filter['op'], col: string, val: unknown): this {
            this.checkColumn(col, 'read');
            if (op === 'eq' || op === 'neq' || op === 'in') this.checkValue(col, val);
            this.filters.push({ op, col, val });
            return this;
        }
        eq(col: string, val: unknown): this { return this.filter('eq', col, val); }
        neq(col: string, val: unknown): this { return this.filter('neq', col, val); }
        is(col: string, val: null | boolean): this { return this.filter('is', col, val); }
        in(col: string, vals: unknown[]): this { return this.filter('in', col, vals); }
        not(col: string, operator: string, val: unknown): this {
            if (operator !== 'is' || val !== null) throw new Error(`fake PostgREST: not.${operator}.${String(val)} is not modelled`);
            return this.filter('notIs', col, null);
        }
        order(col: string, o?: { ascending?: boolean }): this {
            this.orderBy.push({ col, ascending: o?.ascending ?? true });
            return this;
        }
        limit(n: number): this {
            this.limitN = n;
            return this;
        }
        range(from: number, to: number): this {
            this.rangeAB = [from, to];
            return this;
        }

        private matches(r: Row): boolean {
            return this.filters.every((f) => {
                const v = r[f.col] ?? null;
                switch (f.op) {
                    case 'eq': return v !== null && v === f.val;
                    // SQL `<>`: a NULL on either side is not a match.
                    case 'neq': return v !== null && v !== f.val;
                    case 'is': return v === f.val;
                    case 'in': return (f.val as unknown[]).includes(v);
                    case 'notIs': return v !== null;
                    default: return false;
                }
            });
        }

        private project(rows: Row[]): Row[] {
            const proj = this.projection;
            if (!proj) return rows.map((r) => ({ ...r }));
            return rows.map((r) => Object.fromEntries(proj.map(([alias, col]) => [alias, r[col] ?? null])));
        }

        private run(): Result {
            state.calls.push({
                table: this.table,
                verb: this.verb,
                patch: this.verb === 'update' ? { ...this.patch } : null,
                rows: this.verb === 'insert' || this.verb === 'upsert' ? this.rows.map((r) => ({ ...r })) : null,
                filters: [...this.filters],
                columns: this.projection ? this.projection.map(([a]) => a).join(', ') : null,
            });
            const fault = state.faults[`${this.table}:${this.verb}`];
            if (fault) return { data: null, error: fault, count: null };
            if (this.error) return { data: null, error: this.error, count: null };
            const list = (state.tables[this.table] ??= []);

            if (this.verb === 'insert' || this.verb === 'upsert') {
                const keys = this.upsertOpts.onConflict?.split(',').map((s) => s.trim()) ?? null;
                const written: Row[] = [];
                for (const r of this.rows) {
                    const clash = keys ? list.find((x) => keys.every((k) => same(x[k], r[k]))) : undefined;
                    if (clash) {
                        if (this.verb === 'insert' || this.upsertOpts.ignoreDuplicates) continue;
                        Object.assign(clash, r);
                        written.push(clash);
                        continue;
                    }
                    const hasId = !state.columns[this.table] || state.columns[this.table].has('id');
                    const created = hasId && !('id' in r) ? { id: `${this.table}-${nextId++}`, ...r } : { ...r };
                    list.push(created);
                    written.push(created);
                }
                return { data: this.returning ? this.project(written) : null, error: null };
            }

            const hit = list.filter((r) => this.matches(r));
            if (this.verb === 'update') {
                const refused = updateRows(this.table, hit, () => this.patch);
                if (refused) return { data: null, error: refused, count: null };
                return { data: this.returning ? this.project(hit) : null, error: null };
            }
            if (this.verb === 'delete') {
                state.tables[this.table] = list.filter((r) => !hit.includes(r));
                return { data: this.returning ? this.project(hit) : null, error: null };
            }
            if (this.head) return { data: null, error: null, count: hit.length };
            const sorted = [...hit].sort((a, b) => {
                for (const { col, ascending } of this.orderBy) {
                    const x = a[col];
                    const y = b[col];
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''));
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            const ranged = this.rangeAB === null ? sorted : sorted.slice(this.rangeAB[0], this.rangeAB[1] + 1);
            const page = this.limitN === null ? ranged : ranged.slice(0, this.limitN);
            return { data: this.project(page), error: null, count: null };
        }

        async single(): Promise<Result> {
            const res = this.run();
            if (res.error) return res;
            const rows = (res.data as Row[] | null) ?? [];
            return rows.length === 1
                ? { data: rows[0], error: null }
                : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        }
        async maybeSingle(): Promise<Result> {
            const res = this.run();
            if (res.error) return res;
            const rows = (res.data as Row[] | null) ?? [];
            if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows returned' } };
            return { data: rows[0] ?? null, error: null };
        }
        then<A = Result, B = never>(
            onFulfilled?: ((v: Result) => A | PromiseLike<A>) | null,
            onRejected?: ((e: unknown) => B | PromiseLike<B>) | null,
        ): PromiseLike<A | B> {
            return Promise.resolve(this.run()).then(onFulfilled, onRejected);
        }
    }

    /** The two SECURITY DEFINER accumulators: `UPDATE operations SET <col> = COALESCE(<col>, 0) + amount WHERE id = op_id`. */
    function accumulate(col: 'total_uec' | 'total_costs', args: Row): Result {
        const opId = args.op_id;
        const amount = args.amount_to_add;
        if (typeof opId !== 'string' || !UUID_RE.test(opId)) return { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } };
        if (typeof amount !== 'number' || !Number.isInteger(amount)) return { data: null, error: { code: '22P02', message: 'invalid input syntax for type bigint' } };
        const hit = (state.tables.operations ?? []).filter((r) => r.id === opId);
        const refused = updateRows('operations', hit, (r) => ({ [col]: Number(r[col] ?? 0) + amount }));
        return refused ? { data: null, error: refused } : { data: null, error: null };
    }

    const client = {
        from: (table: string) => new FakeQuery(table),
        rpc: async (fn: string, args: Row = {}): Promise<Result> => {
            state.rpcs.push({ fn, args: { ...args } });
            const fault = state.faults[`rpc:${fn}`];
            if (fault) return { data: null, error: fault };
            if (fn === 'add_uec_to_operation') return accumulate('total_uec', args);
            if (fn === 'add_cost_to_operation') return accumulate('total_costs', args);
            if (fn === 'operation_set_payout_shares') {
                return payoutSharesModel(args, state.tables, (writes) => {
                    for (const [p, share] of writes) {
                        state.calls.push({ table: 'operation_participants', verb: 'update', patch: { payout_share_percent: share }, rows: null,
                            filters: [{ op: 'eq', col: 'operation_id', val: p.operation_id }, { op: 'eq', col: 'user_id', val: p.user_id }], columns: null });
                    }
                });
            }
            const modelled = opts.rpc?.[fn];
            if (modelled) return modelled(args, state);
            return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
        },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };

    return { state, client };
}

export type OpsFake = ReturnType<typeof makeOpsFake>;

// An in-memory PostgREST for read tests that must see the server's response ceiling.
//
// PostgREST cuts every response at its max-rows (1,000 by default) and says nothing. This fake
// does the same: a read returns at most `maxRows` rows whatever `.limit()` asked for, so a reader
// that trusts one `.limit(10_000)` (or takes a short page as the end) visibly loses rows here.
//
// It applies what the keyset readers use: eq, neq, is, not(col, 'is', v), in, gt, gte, lt, lte, overlaps,
// order (several columns, nulls first when descending as Postgres does unless `nullsFirst` says), limit, range, select (each
// read's call records the select it named)
// with `{ count: 'exact' }` / `{ head: true }`, single / maybeSingle, and update(...).eq(...) and delete().eq(...)
// (with `.select(...)` after either, the rows it wrote come back; a delete cascades nowhere). Rows come back whole (no column
// projection) plus each JSON path the select names (withJsonPathItems, below); an embed is whatever the seeded row holds under its alias. A filter on `alias.col`
// filters that embed as PostgREST does: an array keeps its matching rows, an object stays or reads
// null, and the parent row goes only when the select names the alias `!inner`. A nested path (`alias.sub.col`,
// `{ referencedTable: 'alias.sub' }`) filters the embed inside the embed the same way, level by level: an emptied `!inner`
// sub-embed drops its parent element, and so on up. `or`, `ilike` and
// anything else are recorded and ignored, unless `logic = true`: then `or` (top level, or on an embed by
// `{ referencedTable }`) is parsed as PostgREST's logic tree (`and(...)`, `or(...)`, `col.[not.]op.value` with eq, neq, gt,
// gte, lt, lte, is, in, like, ilike) and applied, and a plain `like` is applied too; an operator it does not know throws. `failOn(table, n)` makes the n-th read of a table answer
// an error. Each call records the rows it answered (`rows`). With `project = true` a read answers
// only the columns its select names (plain `col`, `alias:col`, a JSON path, and an embed by its alias), so a
// column the reader forgot to select is missing from what it gets back, as on the real server. A JSON path (`col->a->>b`,
// `alias:col->a`, `col->items->0`) answers as PostgREST does over a jsonb column: `->` keeps the JSON value, `->>` gives its
// text (null for a JSON null), a step that does not fit the value (a key over a non-object, an index over an object, a path
// through a missing key) answers null, and the result is named after the path's last key unless aliased (jsonPathOf, below;
// tests/egressMeter.test.ts holds it to Postgres's own answers). With `projectEmbeds = true` as well, an embed answers only
// its own select, recursively (otherwise it comes back whole as seeded), and a write with `.select(...)` after it answers
// only the columns it names (otherwise whole), and a filter on a `->>` JSON path (`.eq('value->>enabled', 'true')`, and with
// `logic` the same in an `or` tree) compares the path's text as Postgres does, where otherwise it reads a key named after the literal path and
// matches nothing; a filter or order the fake cannot answer that way (a `->` path, an embed's path) throws. Such a write records its rows (`rows`, `select`) as a read does; a `.single()` answer records `object`
// (PostgREST sends that one row as an object, not an array). tests/helpers/egressMeter.ts sums what the calls answered. With `children[parent] = fk` an
// embed the seeded row does not hold is BUILT from the child table's rows (`table(...)`, `alias:table(...)`, `alias:table(count)`),
// joined on that key, with the embed's own filters, `order` and `limit` (`{ referencedTable }`) and the server's ceiling;
// `failEmbed(parent, table)` makes every read of the parent that embeds it answer an error, as one unknown column fails the whole statement.

type Row = Record<string, unknown>;

export interface FakeCall {
    table: string; op: 'select' | 'update' | 'delete'; filters: Array<[string, ...unknown[]]>; limit: number | null; range: [number, number] | null; returned: number; rows?: Row[]; select?: string;
    /** Asked with `.single()`: PostgREST answers the one row as an object (an error when there is not exactly one). */
    object?: true;
}

export interface FakePostgrest {
    tables: Record<string, Row[]>;
    calls: FakeCall[];
    maxRows: number;
    /** Answer only the selected columns (off by default: rows come back whole). */
    project: boolean;
    /** With `project`, an embed answers only its own select, recursively, and a write's `.select(...)` only its columns
     * (off by default: an embed and a write's rows come back whole). The egress meter's mode. */
    projectEmbeds: boolean;
    /** Apply `or` logic trees (off by default: recorded and ignored). */
    logic: boolean;
    /** The n-th (1-based) read of `table` answers `{ error: { code } }`. */
    failOn(table: string, n: number, code?: string): void;
    /** Parent table to the child column its embeds join on (off by default: an embed is what the seeded row holds). */
    children: Record<string, string>;
    /** Every read of `parent` whose select embeds `table` answers `{ error: { code } }`. */
    failEmbed(parent: string, table: string, code?: string): void;
    reset(): void;
    supabase: { from(table: string): unknown; auth: { admin: { listUsers(): Promise<unknown> } } };
}

const cmp = (a: unknown, b: unknown): number => {
    if (a === b) return 0;
    if (a === null || a === undefined) return 1;
    if (b === null || b === undefined) return -1;
    return (a as number | string) < (b as number | string) ? -1 : 1;
};

export function makeFakePostgrest(maxRows = 1000): FakePostgrest {
    const fake: FakePostgrest = {
        tables: {},
        calls: [],
        maxRows,
        project: false,
        projectEmbeds: false,
        logic: false,
        failOn: () => {},
        children: {},
        failEmbed: () => {},
        reset: () => {},
        supabase: undefined as unknown as FakePostgrest['supabase'],
    };
    let failures: Array<{ table: string; n: number; code: string }> = [];
    let embedFailures: Array<{ parent: string; table: string; code: string }> = [];
    const reads: Record<string, number> = {};
    fake.failEmbed = (parent, table, code = '42703') => { embedFailures.push({ parent, table, code }); };
    fake.failOn = (table, n, code = 'XX000') => { failures.push({ table, n, code }); };
    fake.reset = () => {
        fake.tables = {};
        fake.calls = [];
        fake.maxRows = maxRows;
        fake.project = false;
        fake.projectEmbeds = false;
        fake.logic = false;
        failures = [];
        embedFailures = [];
        fake.children = {};
        for (const k of Object.keys(reads)) delete reads[k];
    };

    const builder = (table: string) => {
        let op: 'select' | 'update' | 'delete' = 'select';
        let payload: Row | null = null;
        let head = false;
        let counted = false;
        let single: 'single' | 'maybeSingle' | null = null;
        let limit: number | null = null;
        let range: [number, number] | null = null;
        const orders: Array<{ col: string; asc: boolean; nullsFirst?: boolean }> = [];
        /** Orders and limits of an embed (`{ referencedTable }`), by alias. */
        const embedOrders = new Map<string, Array<{ col: string; asc: boolean; nullsFirst?: boolean }>>();
        const embedLimits = new Map<string, number>();
        const filters: Array<[string, ...unknown[]]> = [];
        const preds: Array<(r: Row) => boolean> = [];
        /** Filters on an embed (`alias.col`), by alias. */
        const embedPreds = new Map<string, Array<(r: Row) => boolean>>();
        let selectCols = '';
        let returning = false;
        /** The columns a write's `.select(...)` named ('' when it named none: every column). */
        let returnCols = '';
        const b: Record<string, unknown> = {};
        const add = (name: string, args: unknown[], pred: ((r: Row) => boolean) | null) => {
            filters.push([name, ...args]);
            const col = String(args[0]);
            // The meter's mode: a filter on a JSON path is applied as Postgres applies it (or refused), never matched
            // against a key named after the literal path, which no seeded row holds and so would answer nothing.
            if (fake.projectEmbeds && col.includes('->')) { preds.push(jsonFilterPred(name, col, args.slice(1))); return b; }
            if (!pred) return b;
            const dot = col.lastIndexOf('.');
            if (dot > 0) {
                // `alias.col` (or a nested `alias.sub.col`): the predicate reads the embedded row's column.
                const alias = col.slice(0, dot);
                const inner = col.slice(dot + 1);
                const list = embedPreds.get(alias) ?? [];
                list.push((r) => pred({ ...r, [col]: r[inner] }));
                embedPreds.set(alias, list);
            } else preds.push(pred);
            return b;
        };
        b.select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
            if (op === 'update' || op === 'delete') { returning = true; returnCols = cols ?? ''; return b; }
            selectCols = cols ?? '';
            head = opts?.head === true;
            counted = opts?.count === 'exact';
            return b;
        };
        b.update = (p: Row) => { op = 'update'; payload = p; return b; };
        b.delete = () => { op = 'delete'; return b; };
        b.eq = (c: string, v: unknown) => add('eq', [c, v], (r) => r[c] === v);
        b.neq = (c: string, v: unknown) => add('neq', [c, v], (r) => r[c] !== v);
        b.is = (c: string, v: unknown) => add('is', [c, v], (r) => (r[c] ?? null) === v);
        b.not = (c: string, o: string, v: unknown) => {
            if (o === 'is') return add('not', [c, o, v], (r) => (r[c] ?? null) !== v);
            if (o === 'in') {
                // `.not(col, 'in', '(1,2)')`: the list as PostgREST parses it.
                const list = String(v).replace(/^\(|\)$/g, '').split(',').map((x) => x.trim()).filter((x) => x !== '');
                return add('not', [c, o, v], (r) => !list.includes(String(r[c])));
            }
            return add('not', [c, o, v], null);
        };
        b.in = (c: string, vs: unknown[]) => add('in', [c, vs], (r) => vs.includes(r[c]));
        b.gt = (c: string, v: unknown) => add('gt', [c, v], (r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) > 0);
        b.gte = (c: string, v: unknown) => add('gte', [c, v], (r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) >= 0);
        b.lt = (c: string, v: unknown) => add('lt', [c, v], (r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) < 0);
        b.lte = (c: string, v: unknown) => add('lte', [c, v], (r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) <= 0);
        b.overlaps = (c: string, vs: unknown[]) => add('overlaps', [c, vs], (r) => Array.isArray(r[c]) && (r[c] as unknown[]).some((v) => vs.includes(v)));
        for (const m of ['ilike', 'contains']) b[m] = (...args: unknown[]) => add(m, args, null);
        // A plain `like` is applied (case-sensitive, as Postgres's LIKE) only when `logic` is on; otherwise recorded and ignored.
        b.like = (c: string, pattern: string) => add('like', [c, pattern], fake.logic
            ? (r) => r[c] !== null && r[c] !== undefined && likeRegex(String(pattern), true).test(String(r[c]))
            : null);
        b.or = (tree: string, opts?: { referencedTable?: string }) => {
            if (!fake.logic) return add('or', opts === undefined ? [tree] : [tree, opts], null);
            filters.push(['or', tree, ...(opts === undefined ? [] : [opts])]);
            const pred = logicTree(String(tree), fake.projectEmbeds);
            if (opts?.referencedTable) {
                const list = embedPreds.get(opts.referencedTable) ?? [];
                list.push(pred);
                embedPreds.set(opts.referencedTable, list);
            } else preds.push(pred);
            return b;
        };
        b.order = (col: string, opts?: { ascending?: boolean; nullsFirst?: boolean; referencedTable?: string }) => {
            if (fake.projectEmbeds && col.includes('->')) throw new Error(`fakePostgrest: an order on a JSON path is not modelled (${col})`);
            const o = { col, asc: opts?.ascending !== false, nullsFirst: opts?.nullsFirst };
            if (opts?.referencedTable) embedOrders.set(opts.referencedTable, [...(embedOrders.get(opts.referencedTable) ?? []), o]);
            else orders.push(o);
            return b;
        };
        b.limit = (n: number, opts?: { referencedTable?: string }) => {
            if (opts?.referencedTable) embedLimits.set(opts.referencedTable, n);
            else limit = n;
            return b;
        };
        b.range = (from: number, to: number) => { range = [from, to]; return b; };
        b.single = () => { single = 'single'; return b; };
        b.maybeSingle = () => { single = 'maybeSingle'; return b; };
        /** postgrest-js's per-request retry switch: the fake never retries, so it is the builder itself. */
        b.retry = () => b;

        /** Whether the select names this alias `!inner` (at any level). */
        const isInner = (alias: string) => new RegExp(`(^|[\\s,(])${alias}:[^(,]*!inner\\(`).test(selectCols);
        /** The row with the embed at `path` narrowed by `ps`, or null when an `!inner` embed on the way is left empty. */
        const narrowAt = (row: Row, path: readonly string[], ps: ReadonlyArray<(r: Row) => boolean>): Row | null => {
            const [head, ...rest] = path;
            const step = (e: unknown): Row | null => {
                if (!e || typeof e !== 'object') return null;
                if (rest.length === 0) return ps.every((p) => p(e as Row)) ? (e as Row) : null;
                return narrowAt({ ...(e as Row) }, rest, ps);
            };
            const v = row[head];
            const narrowed = Array.isArray(v) ? v.map(step).filter((e): e is Row => e !== null) : step(v);
            if (isInner(head) && (narrowed === null || (Array.isArray(narrowed) && narrowed.length === 0))) return null;
            return { ...row, [head]: narrowed };
        };
        /** A matched row with its embeds filtered (the deepest paths first), or null when an `!inner` embed is left empty. */
        const withEmbeds = (r: Row): Row | null => {
            if (embedPreds.size === 0) return r;
            let out: Row | null = { ...r };
            const paths = [...embedPreds.keys()].sort((a, b) => b.split('.').length - a.split('.').length);
            for (const path of paths) {
                out = narrowAt(out, path.split('.'), embedPreds.get(path) ?? []);
                if (out === null) return null;
            }
            return out;
        };

        /** The embeds this select names, when the fake builds this table's. */
        const embeds = () => (fake.children[table] ? topEmbeds(selectCols) : []);
        /** The row with the embeds it does not hold attached whole (filtered next, then ordered, cut and projected). */
        const withChildren = (r: Row): Row => {
            const built = embeds().filter((e) => !(e.alias in r));
            if (built.length === 0) return r;
            return { ...r, ...Object.fromEntries(built.map((e) => [e.alias, (fake.tables[e.table] ?? []).filter((c) => c[fake.children[table]] === r.id)])) };
        };
        const finishChildren = (r: Row, seeded: Row): Row => {
            const built = embeds().filter((e) => !(e.alias in seeded) && Array.isArray(r[e.alias]));
            return { ...r, ...Object.fromEntries(built.map((e) => {
                const rows = r[e.alias] as Row[];
                if (e.cols.trim() === 'count') return [e.alias, [{ count: rows.length }]];
                const sorted = sortRows(rows, embedOrders.get(e.alias) ?? []).slice(0, Math.min(embedLimits.get(e.alias) ?? Infinity, fake.maxRows));
                // With projectEmbeds the parent's projection projects these (once), so they stay whole here.
                return [e.alias, sorted.map((c) => (fake.project && !fake.projectEmbeds ? projectRow(c, e.cols) : { ...c }))];
            })) };
        };
        const settle = () => {
            const all = (fake.tables[table] ||= []);
            /** The rows a write's `.select(...)` answers: whole, or (projectEmbeds) only the columns it names, as on the server. */
            const written = (hit: Row[]): Row[] => hit.map((r) => (fake.project && fake.projectEmbeds && returnCols.trim() !== '' && returnCols.trim() !== '*'
                ? projectRow(r, returnCols, fake.projectEmbeds) : { ...r }));
            const writeCall = (hit: Row[], back: Row[] | null): FakeCall => ({
                table, op, filters, limit: null, range: null, returned: hit.length,
                ...(back ? { rows: back, select: returnCols } : {}),
                ...(back && single === 'single' ? { object: true as const } : {}),
            });
            if (op === 'delete') {
                const hit = all.filter((r) => preds.every((p) => p(r)));
                fake.tables[table] = all.filter((r) => !hit.includes(r));
                const back = returning ? written(hit) : null;
                fake.calls.push(writeCall(hit, back));
                if (!back) return { data: null, error: null };
                return { data: back, error: null };
            }
            if (op === 'update') {
                const hit = all.filter((r) => preds.every((p) => p(r)));
                for (const r of hit) Object.assign(r, payload);
                const back = returning ? written(hit) : null;
                fake.calls.push(writeCall(hit, back));
                if (!back) return { data: null, error: null };
                if (single === 'maybeSingle') return { data: back[0] ?? null, error: null };
                if (single === 'single') return back.length === 1 ? { data: back[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
                return { data: back, error: null };
            }
            const matched = all.filter((r) => preds.every((p) => p(r))).map((r) => {
                const narrowed = withEmbeds(withChildren(r));
                return narrowed && fake.children[table] ? finishChildren(narrowed, r) : narrowed;
            }).filter((r): r is Row => r !== null);
            reads[table] = (reads[table] ?? 0) + 1;
            const failure = failures.find((f) => f.table === table && f.n === reads[table])
                ?? embedFailures.find((f) => f.parent === table && topEmbeds(selectCols).some((e) => e.table === f.table));
            if (failure) {
                fake.calls.push({ table, op, filters, limit, range, returned: 0, select: selectCols });
                return { data: null, error: { code: failure.code, message: 'fake failure' }, count: null };
            }
            const sorted = sortRows(matched, orders);
            const count = counted || head ? matched.length : null;
            if (head) {
                fake.calls.push({ table, op, filters, limit, range, returned: 0, select: selectCols });
                return { data: null, error: null, count };
            }
            const from = range ? range[0] : 0;
            const asked = range ? range[1] - range[0] + 1 : (limit ?? Infinity);
            const rows = sorted.slice(from, from + Math.min(asked, fake.maxRows)).map((r) => (fake.project ? projectRow(r, selectCols, fake.projectEmbeds) : withJsonPathItems(r, selectCols)));
            fake.calls.push({ table, op, filters, limit, range, returned: rows.length, rows, select: selectCols, ...(single === 'single' ? { object: true as const } : {}) });
            if (single === 'maybeSingle') return { data: rows[0] ?? null, error: null, count };
            if (single === 'single') return rows.length === 1 ? { data: rows[0], error: null, count } : { data: null, error: { code: 'PGRST116', message: 'no rows' }, count };
            return { data: rows, error: null, count };
        };
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve().then(settle).then(onF, onR);
        return b;
    };

    fake.supabase = {
        from: (table: string) => builder(table),
        auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
    };
    return fake;
}

function sortRows(rows: readonly Row[], orders: ReadonlyArray<{ col: string; asc: boolean; nullsFirst?: boolean }>): Row[] {
    return rows.slice().sort((x, y) => {
        for (const o of orders) {
            const xv = x[o.col] ?? null;
            const yv = y[o.col] ?? null;
            if (xv === yv) continue;
            // Postgres: NULLS LAST ascending, NULLS FIRST descending, unless the order says (`nullsFirst`).
            const nullsFirst = o.nullsFirst ?? !o.asc;
            if (xv === null) return nullsFirst ? -1 : 1;
            if (yv === null) return nullsFirst ? 1 : -1;
            const c = cmp(xv, yv);
            return o.asc ? c : -c;
        }
        return 0;
    });
}

/** The embeds a select names at its top level: `[alias:]table[!hint](cols)`. */
function topEmbeds(select: string): Array<{ alias: string; table: string; cols: string }> {
    return splitTop(select).map((t) => t.trim()).filter((t) => t.includes('(')).map((t) => {
        const head = t.slice(0, t.indexOf('('));
        const [alias, rest] = head.includes(':') ? head.split(':') : [head.split('!')[0], head];
        return { alias: alias.trim(), table: rest.split('!')[0].trim(), cols: t.slice(t.indexOf('(') + 1, t.lastIndexOf(')')) };
    });
}

/** Split a logic list on its top-level commas (a parenthesised `in.(…)` or a nested tree stays whole). */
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
    if (cur !== '') out.push(cur);
    return out;
}

/** A filter value against a row value: a number column compares as a number, anything else as text. */
function compareTo(rowValue: unknown, value: string): number | null {
    if (rowValue === null || rowValue === undefined) return null;
    if (typeof rowValue === 'number') return rowValue === Number(value) ? 0 : rowValue < Number(value) ? -1 : 1;
    const a = String(rowValue);
    return a === value ? 0 : a < value ? -1 : 1;
}

/** A LIKE pattern as an anchored regular expression (case-insensitive, ILIKE's, unless `cased`): % and _ wild, a backslash escapes the next one. */
function likeRegex(pattern: string, cased = false): RegExp {
    const lit = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) out += lit(pattern[++i]);
        else if (c === '%') out += '.*';
        else if (c === '_') out += '.';
        else out += lit(c);
    }
    return new RegExp(`^${out}$`, cased ? 's' : 'is');
}

/**
 * A `->>` JSON path filter's column (the meter's mode, `projectEmbeds`): the path's text as Postgres computes it, SQL NULL
 * (null) for a JSON null and a path that does not fit. A filter on a `->` path compares jsonb (where a JSON null is not SQL
 * NULL) and throws, as does one on an embed's column, so a measuring test never passes on a filter the fake cannot answer.
 */
function jsonTextOf(col: string): (r: Row) => string | null {
    if (col.includes('.')) throw new Error(`fakePostgrest: a JSON path filter on an embed is not modelled (${col})`);
    const path = jsonPathOf(col);
    if (path.steps[path.steps.length - 1].arrow !== '->>') throw new Error(`fakePostgrest: a filter on a -> (jsonb) path is not modelled; filter on ->> (${col})`);
    return (r) => jsonPathValue(r[path.column], path) as string | null;
}

/** A filter method (`.eq('value->>enabled', 'true')`) on a `->>` path, with text semantics: postgrest-js sends the value as text. */
function jsonFilterPred(name: string, col: string, args: unknown[]): (r: Row) => boolean {
    const text = jsonTextOf(col);
    const [v] = args;
    const cmpText = (r: Row, f: (t: string, value: string) => boolean) => { const t = text(r); return t !== null && f(t, String(v)); };
    switch (name) {
        case 'eq': return (r) => cmpText(r, (t, x) => t === x);
        case 'neq': return (r) => cmpText(r, (t, x) => t !== x);
        case 'gt': return (r) => cmpText(r, (t, x) => t > x);
        case 'gte': return (r) => cmpText(r, (t, x) => t >= x);
        case 'lt': return (r) => cmpText(r, (t, x) => t < x);
        case 'lte': return (r) => cmpText(r, (t, x) => t <= x);
        case 'in': { const list = (v as unknown[]).map(String); return (r) => { const t = text(r); return t !== null && list.includes(t); }; }
        case 'like':
        case 'ilike': { const re = likeRegex(String(v), name === 'like'); return (r) => { const t = text(r); return t !== null && re.test(t); }; }
        case 'is':
            if (v === null) return (r) => text(r) === null;
            break;
        case 'not': {
            const [o, x] = args;
            if (o === 'is' && x === null) return (r) => text(r) !== null;
            if (o === 'in') {
                const list = String(x).replace(/^\(|\)$/g, '').split(',').map((y) => y.trim().replace(/^"(.*)"$/s, '$1')).filter((y) => y !== '');
                return (r) => { const t = text(r); return t !== null && !list.includes(t); };
            }
            break;
        }
    }
    throw new Error(`fakePostgrest: the filter ${name} on a JSON path is not modelled (${col})`);
}

/** One `col.[not.]op.value` condition, or a nested `and(...)` / `or(...)`. With `json` (the meter's mode) a `->>` column reads its path. */
function logicItem(item: string, json = false): (r: Row) => boolean {
    const t = item.trim();
    if (t.startsWith('and(') && t.endsWith(')')) {
        const ps = splitTop(t.slice(4, -1)).map((x) => logicItem(x, json));
        return (r) => ps.every((p) => p(r));
    }
    if (t.startsWith('or(') && t.endsWith(')')) return logicTree(t.slice(3, -1), json);
    const [col, ...rest] = t.split('.');
    if (json && col.includes('->')) {
        // The condition on the path's text, held under a plain name of its own.
        const text = jsonTextOf(col);
        const inner = logicItem(['json_text', ...rest].join('.'));
        return (r) => inner({ json_text: text(r) });
    }
    let negate = false;
    if (rest[0] === 'not') { negate = true; rest.shift(); }
    const op = rest.shift();
    // A quoted value (`"…"`, quoteFilterValue): its text.
    const value = rest.join('.').replace(/^"(.*)"$/s, '$1');
    let pred: (r: Row) => boolean;
    switch (op) {
        case 'eq': pred = (r) => compareTo(r[col], value) === 0; break;
        case 'neq': pred = (r) => { const c = compareTo(r[col], value); return c !== null && c !== 0; }; break;
        case 'gt': pred = (r) => (compareTo(r[col], value) ?? 0) > 0; break;
        case 'gte': pred = (r) => { const c = compareTo(r[col], value); return c !== null && c >= 0; }; break;
        case 'lt': pred = (r) => (compareTo(r[col], value) ?? 0) < 0; break;
        case 'lte': pred = (r) => { const c = compareTo(r[col], value); return c !== null && c <= 0; }; break;
        case 'is': pred = (r) => (r[col] ?? null) === (value === 'null' ? null : value === 'true'); break;
        case 'in': {
            // Items may be quoted (`in.("a","b")`, quoteFilterValue): their text.
            const list = value.replace(/^\(|\)$/g, '').split(',').map((x) => x.trim().replace(/^"(.*)"$/s, '$1')).filter((x) => x !== '');
            pred = (r) => r[col] !== null && r[col] !== undefined && list.some((x) => compareTo(r[col], x) === 0);
            break;
        }
        case 'imatch': {
            const re = new RegExp(/^".*"$/s.test(rest.join('.')) ? value.replace(/\\([\\"])/g, '$1') : value, 'i');
            pred = (r) => r[col] !== null && r[col] !== undefined && re.test(String(r[col]));
            break;
        }
        case 'ilike':
        case 'like': {
            // facesOf's shared-RSI probe: a LIKE pattern, case-insensitive for ilike (a quoted value's own backslashes undone first).
            const like = likeRegex(/^".*"$/s.test(rest.join('.')) ? value.replace(/\\([\\"])/g, '$1') : value, op === 'like');
            pred = (r) => r[col] !== null && r[col] !== undefined && like.test(String(r[col]));
            break;
        }
        default: throw new Error(`fakePostgrest: the logic operator ${String(op)} is not known (${t})`);
    }
    return negate ? (r) => !pred(r) : pred;
}

/** A PostgREST `or` list: any of its conditions. */
function logicTree(list: string, json = false): (r: Row) => boolean {
    const ps = splitTop(list).map((x) => logicItem(x, json));
    return (r) => ps.some((p) => p(r));
}

/** The row as PostgREST answers `select(cols)`: plain columns, `alias:col` renames, JSON paths, an embed under its alias
 * (whole, or projected to its own select when `embeds`). */
function projectRow(r: Row, cols: string, embeds = false): Row {
    const tokens: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of cols) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { tokens.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) tokens.push(cur.trim());
    const out: Row = {};
    for (const t of tokens) {
        // In the meter's mode `*` is every column, as on the server (off it, `*` names no column, as before).
        if (embeds && t === '*') { Object.assign(out, r); continue; }
        if (t.includes('(')) {
            const alias = t.split(/[:!(]/)[0].trim();
            const inner = t.slice(t.indexOf('(') + 1, t.lastIndexOf(')'));
            out[alias] = embeds ? projectEmbed(r[alias], inner) : r[alias];
            continue;
        }
        if (t.includes('->')) {
            const path = jsonPathOf(t);
            if (path.column in r) out[path.name] = jsonPathValue(r[path.column], path);
            continue;
        }
        const [name, source] = t.includes(':') ? t.split(':').map((x) => x.trim()) : [t, t];
        if (source in r) out[name] = r[source];
    }
    return out;
}

/**
 * A whole row (any fake that answers rows whole) with each top-level JSON path item of its select answered beside its columns,
 * under the name PostgREST gives it: a reader that selects `alias:value->field` reads `alias` on any fake, as on the server. A
 * select with no JSON path leaves the row as it was, and so does a path over a column the seeded row does not hold (a seed that
 * wrote the answer under its alias already, as `{ enabled: true }` for `enabled:value->enabled`, keeps it).
 */
export function withJsonPathItems<T extends Row>(r: T, cols: string | null | undefined): T {
    const out: Row = { ...r };
    if (!cols || !cols.includes('->')) return out as T;
    let depth = 0;
    let cur = '';
    const items: string[] = [];
    for (const ch of cols) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { items.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) items.push(cur.trim());
    for (const item of items) {
        if (item.includes('(') || !item.includes('->')) continue;
        const path = jsonPathOf(item);
        if (path.column in r) out[path.name] = jsonPathValue(r[path.column], path);
    }
    return out as T;
}

/** A whole row as PostgREST answers `select(cols)` at its top level: the columns it names (renames and JSON paths too), each
 * embed under its alias as the row holds it. A key the select does not name is not in the answer, as on the server. */
export function projectTopLevel<T extends Row>(r: T, cols: string): Row {
    return projectRow(r, cols);
}

/** An embed's value projected to its own select: each row of a to-many, the row of a to-one, a null left null. */
function projectEmbed(v: unknown, cols: string): unknown {
    const one = (e: unknown) => (e && typeof e === 'object' && !Array.isArray(e) ? projectRow(e as Row, cols, true) : e);
    return Array.isArray(v) ? v.map(one) : one(v);
}

/** One step of a JSON path: `->` or `->>`, then a key or an array index. */
export interface JsonStep { arrow: '->' | '->>'; key?: string; index?: number }
/** A select item with a JSON path: the column, the steps, and the name PostgREST answers it under. */
export interface JsonPath { column: string; name: string; steps: JsonStep[] }

/**
 * A select item's JSON path as PostgREST parses it (`[alias:]col(->|->>)operand...`). An operand of digits, with an optional
 * leading `-`, is an array index; anything else is an object key (a `"quoted"` key may hold any character but `"`). `->>` may
 * only end the path (it answers text, and text has no `->`). Unaliased, the item is named after the path's last KEY, or the
 * column when the path holds only indexes (PostgREST's pgFmtAs: `data->1->mycol->>2` answers `mycol`, `data->3` answers
 * `data`). A cast (`::type`) is not modelled and throws, so a test never measures a shape the fake cannot answer.
 */
export function jsonPathOf(item: string): JsonPath {
    const t = item.trim();
    if (t.includes('::')) throw new Error(`fakePostgrest: a cast in a JSON path select is not modelled (${t})`);
    const first = t.indexOf('->');
    const colon = t.indexOf(':');
    const alias = colon >= 0 && colon < first ? t.slice(0, colon).trim() : null;
    const column = t.slice(alias === null ? 0 : colon + 1, first).trim();
    const steps: JsonStep[] = [];
    let i = first;
    while (i < t.length) {
        let arrow: JsonStep['arrow'];
        if (t.startsWith('->>', i)) { arrow = '->>'; i += 3; } else if (t.startsWith('->', i)) { arrow = '->'; i += 2; } else throw new Error(`fakePostgrest: a JSON path it cannot read (${t})`);
        let operand: string;
        let quoted = false;
        if (t[i] === '"') {
            const close = t.indexOf('"', i + 1);
            if (close < 0) throw new Error(`fakePostgrest: an unclosed quoted key in a JSON path (${t})`);
            operand = t.slice(i + 1, close);
            quoted = true;
            i = close + 1;
        } else {
            const next = t.indexOf('->', t[i] === '-' ? i + 1 : i);
            const end = next < 0 ? t.length : next;
            operand = t.slice(i, end).trim();
            i = end;
        }
        if (operand === '') throw new Error(`fakePostgrest: an empty JSON path operand (${t})`);
        if (steps.length > 0 && steps[steps.length - 1].arrow === '->>') throw new Error(`fakePostgrest: ->> may only end a JSON path (${t})`);
        steps.push(!quoted && /^-?\d+$/.test(operand) ? { arrow, index: Number(operand) } : { arrow, key: operand });
    }
    const lastKey = [...steps].reverse().find((s) => s.key !== undefined)?.key;
    return { column, name: alias ?? lastKey ?? column, steps };
}

const isJsonObject = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A jsonb column's value down a JSON path, as Postgres answers it (checked against Postgres's own answers in
 * tests/egressMeter.test.ts). `->` keeps the JSON value; `->>` gives its text, and SQL NULL for a JSON null. A key over
 * anything but an object, an index over an object, an index out of range and a missing key all answer null. A scalar
 * answers itself at index 0 and -1 (jsonb treats a scalar as a one-element array there). A SQL NULL (or a JSON null)
 * column answers null.
 */
export function jsonPathValue(column: unknown, path: Pick<JsonPath, 'steps'>): unknown {
    let v: unknown = column ?? null;
    for (const s of path.steps) {
        if (v === null) return null;
        if (s.key !== undefined) {
            v = isJsonObject(v) && Object.prototype.hasOwnProperty.call(v, s.key) && v[s.key] !== undefined ? v[s.key] : null;
        } else {
            const i = s.index as number;
            if (Array.isArray(v)) {
                const at = i < 0 ? v.length + i : i;
                v = at >= 0 && at < v.length && v[at] !== undefined ? v[at] : null;
            } else if (isJsonObject(v)) v = null;
            else v = i === 0 || i === -1 ? v : null;
        }
    }
    const last = path.steps[path.steps.length - 1];
    if (last?.arrow !== '->>') return v;
    if (v === null) return null;
    return typeof v === 'string' ? v : jsonbText(v);
}

/**
 * A JSON value as jsonb prints it: `", "` and `": "` between items, an object's keys sorted shorter first and then
 * byte-wise (jsonb's own order), a number as JavaScript prints it (Postgres keeps `1.50` as written; a seeded JS number
 * cannot hold that, so a test that needs it seeds a string).
 */
export function jsonbText(v: unknown): string {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return `[${v.map(jsonbText).join(', ')}]`;
    if (isJsonObject(v)) {
        const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort((a, b) => {
            const la = Buffer.byteLength(a);
            const lb = Buffer.byteLength(b);
            return la !== lb ? la - lb : Buffer.compare(Buffer.from(a), Buffer.from(b));
        });
        return `{${keys.map((k) => `${JSON.stringify(k)}: ${jsonbText(v[k])}`).join(', ')}}`;
    }
    return JSON.stringify(v);
}

/** `n` uuids in ascending text order (the order Postgres sorts uuids in). */
export function ascendingUuids(n: number, prefix = '00000000'): string[] {
    return Array.from({ length: n }, (_, i) => `${prefix}-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
}

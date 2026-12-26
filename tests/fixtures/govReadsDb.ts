// It models what the readers' honesty rests on.
//   - PostgREST's max-rows: every row-returning read is cut at `maxRows` (1000) BELOW what limit/range asked, silently;
//     head counts are exact.
//   - The filters the readers use: eq / neq / in / is / not(col,'is',null) / lt / lte / gt / gte, and the logic trees
//     `.or()` takes, nested `and(...)` / `or(...)` included, with quoted values and the operators is, eq, neq, gt, gte, lt,
//     lte and imatch (a case-insensitive regex, the statute search).
//   - order (several keys, nulls), limit, range, maybeSingle, update with a returning select.
//   - An embed named by its FK hint (`alias:table!<owner>_<col>_fkey!inner(cols)`), resolved from the seeded tables:
//     eq / is / lt / lte / gt / gte on `alias.col` keep a row when any embedded row matches, an `!inner` one drops a row it
//     finds nothing for, and the alias rides the projected row. And `col.not.<op>.<v>` in a logic tree.
//   - A to-one anti-join on a hinted embed: `not('alias.col', 'is', null)` narrows only that embed (the parent stays), and
//     `is('alias', null)` keeps a row only when the narrowed embed is empty (an appeal with no closed case). A key whose name
//     is not `<owner>_<col>_fkey` is named in FKEY_COLUMN_OF.
//   - `{ count: 'exact' }` on a row read: the exact count of every match beside the page.
//   - `fail(call)`: an injected error for a call (a read that fails must never come back as []).
// Timestamps compare as instants; a number column compares to a filter string as a number.

export type Row = Record<string, unknown>;
export interface Call {
    table: string;
    verb: 'select' | 'update' | 'insert' | 'delete' | 'rpc';
    columns: string | null;
    head: boolean;
    filters: string[];
    patch: Row | null;
    limit: number | null;
}
export interface DbError { code: string; message: string }

const ISO_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const nullish = (v: unknown) => v === null || v === undefined;

/** Microseconds, as Postgres keeps an instant (Date.parse stops at the millisecond). */
const instant = (iso: string): number => Date.parse(iso) * 1000 + Number((/[.][0-9]{3}([0-9]{1,3})/.exec(iso)?.[1] ?? '').padEnd(3, '0'));

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'string' && typeof b === 'string' && ISO_RE.test(a) && ISO_RE.test(b)) return instant(a) - instant(b);
    if (typeof a === 'number') return a - Number(b);
    if (typeof a === 'boolean') return String(a).localeCompare(String(b));
    return String(a).localeCompare(String(b));
}

type Pred = (r: Row) => boolean;

/** Split a logic tree's list at the top-level commas (parentheses and quotes respected). */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            cur += c;
            if (c === '\\') { cur += s[++i] ?? ''; continue; }
            if (c === '"') quoted = false;
            continue;
        }
        if (c === '"') { quoted = true; cur += c; continue; }
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    if (cur) out.push(cur);
    return out;
}

function unquote(v: string): string {
    if (v.startsWith('"') && v.endsWith('"')) {
        let out = '';
        for (let i = 1; i < v.length - 1; i++) {
            if (v[i] === '\\') { out += v[++i]; continue; }
            out += v[i];
        }
        return out;
    }
    return v;
}

function opPred(col: string, op: string, raw: string): Pred {
    const val = unquote(raw);
    return (r) => {
        const v = r[col];
        switch (op) {
            case 'is': return val === 'null' ? nullish(v) : String(v) === val;
            case 'eq': return !nullish(v) && compare(v, val) === 0;
            case 'neq': return !nullish(v) && compare(v, val) !== 0;
            case 'gt': return !nullish(v) && compare(v, val) > 0;
            case 'gte': return !nullish(v) && compare(v, val) >= 0;
            case 'lt': return !nullish(v) && compare(v, val) < 0;
            case 'lte': return !nullish(v) && compare(v, val) <= 0;
            // `col.not.<op>.<value>` (the interviews' cursor: scheduled_at.not.is.null): the negated term.
            case 'not': { const dot = val.indexOf('.'); return !opPred(col, val.slice(0, dot), val.slice(dot + 1))(r); }
            case 'imatch': return !nullish(v) && new RegExp(val, 'i').test(String(v));
            // `col.in.(a,b)`: a member of the list.
            case 'in': return !nullish(v) && val.replace(/^\(|\)$/g, '').split(',').some((x) => compare(v, unquote(x)) === 0);
            default: throw new Error(`govReadsDb: unmodelled operator ${op}`);
        }
    };
}

/** A logic tree (the argument of `.or()`), as a predicate: any of its terms. */
export function parseOr(tree: string): Pred {
    const terms = splitTop(tree).map(parseTerm);
    return (r) => terms.some((t) => t(r));
}

function parseTerm(term: string): Pred {
    const t = term.trim();
    const group = /^(and|or)\((.*)\)$/s.exec(t);
    if (group) {
        const parts = splitTop(group[2]).map(parseTerm);
        return group[1] === 'and' ? (r) => parts.every((p) => p(r)) : (r) => parts.some((p) => p(r));
    }
    const first = t.indexOf('.');
    const second = t.indexOf('.', first + 1);
    if (first < 0 || second < 0) throw new Error(`govReadsDb: unparsed term ${t}`);
    return opPred(t.slice(0, first), t.slice(first + 1, second), t.slice(second + 1));
}

/**
 * The embeds of a select string, `alias:table!<owner>_<col>_fkey[!inner](cols)`, resolved through the hint the way
 * PostgREST resolves it: when `<owner>` is the queried table the embed is to-one (`table.id = row.<col>`), otherwise
 * to-many (`table.<col> = row.id`).
 */
interface Embed { alias: string; table: string; col: string; toOne: boolean; inner: boolean }
/** A key whose constraint name is not `<owner>_<col>_fkey`, to its column (028's composite appeal-to-case key). */
const FKEY_COLUMN_OF: Readonly<Record<string, string>> = { organization_ban_appeals_case_fkey: 'case_id' };
function embedsOf(select: string | null, from: string): Embed[] {
    if (!select) return [];
    return [...select.matchAll(/(?:^|,)\s*([a-z_]+):([a-z_]+)!([a-z_]+)_fkey([^,(]*)\(/g)].map((m) => {
        const toOne = m[3].startsWith(`${from}_`);
        const owner = toOne ? from : m[2];
        return { alias: m[1], table: m[2], col: FKEY_COLUMN_OF[`${m[3]}_fkey`] ?? m[3].slice(owner.length + 1), toOne, inner: m[4].includes('!inner') };
    });
}

/** Top-level column names of a select string. */
function columnsOf(select: string | null): string[] | null {
    if (!select) return null;
    return splitTop(select).map((c) => c.trim()).filter((c) => c && !c.includes('(') && !c.includes(':'));
}

export interface GovReadsDb {
    client: { from: (t: string) => unknown; rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }> };
    tables: Record<string, Row[]>;
    calls: Call[];
    maxRows: number | null;
    fail: (call: Call) => DbError | null;
    selects(table?: string): Call[];
}

export function makeGovReadsDb(seed: Record<string, Row[]> = {}): GovReadsDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    const db: GovReadsDb = {
        client: undefined as unknown as GovReadsDb['client'],
        tables,
        calls,
        maxRows: 1000,
        fail: () => null,
        selects: (table?: string) => calls.filter((c) => c.verb === 'select' && (!table || c.table === table)),
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, filters: [], patch: null, limit: null };
        const preds: Pred[] = [];
        const orderBy: Array<{ col: string; ascending: boolean; nullsFirst: boolean }> = [];
        let range: [number, number] | null = null;
        let returning = false;
        let counted = false;
        /** `not('alias.col', 'is', null)` on a hinted embed: the columns that narrow that embed, by alias. */
        const embedNotNull = new Map<string, string[]>();
        const add = (label: string, p: Pred) => { call.filters.push(label); preds.push(p); return b; };
        const embedAt = (alias: string): Embed | undefined => embedsOf(call.columns, table).find((x) => x.alias === alias);

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const list = (tables[table] ||= []);
            const inners = call.verb === 'select' ? embedsOf(call.columns, table).filter((e) => e.inner) : [];
            const matched = list.filter((r) => preds.every((p) => p(r)) && inners.every((e) => embedded(r, e).length > 0));
            if (call.verb === 'update') {
                for (const r of matched) Object.assign(r, call.patch);
                return { data: returning ? matched.map((r) => project(r)) : null, count: null, error: null };
            }
            if (call.verb !== 'select') throw new Error(`govReadsDb: unmodelled ${call.verb}`);
            if (call.head) return { data: null, count: matched.length, error: null };
            const sorted = [...matched].sort((a, bb) => {
                for (const { col, ascending, nullsFirst } of orderBy) {
                    const x = a[col];
                    const y = bb[col];
                    if (nullish(x) || nullish(y)) {
                        if (nullish(x) && nullish(y)) continue;
                        const nf = nullsFirst ? -1 : 1;
                        return nullish(x) ? nf : -nf;
                    }
                    const c = compare(x, y);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (range) page = page.slice(range[0], range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            if (db.maxRows !== null) page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(r)), count: counted ? matched.length : null, error: null };
        };
        const project = (row: Row): Row => {
            const cols = columnsOf(call.columns);
            if (!cols) return { ...row };
            const out: Row = {};
            for (const c of cols) out[c] = row[c] ?? null;
            for (const e of embedsOf(call.columns, table)) {
                const rows = embedded(row, e);
                out[e.alias] = e.toOne ? rows[0] ?? null : rows;
            }
            return out;
        };
        /** An embed's rows for this row. */
        const embedded = (row: Row, e: Embed): Row[] => (tables[e.table] ?? []).filter((x) => (e.toOne
            ? !nullish(row[e.col]) && compare(x.id, row[e.col]) === 0
            : !nullish(x[e.col]) && compare(x[e.col], row.id) === 0));
        /** A column's values on a row: one for a plain column; each embedded row's for `alias.col` (any may match). */
        const valuesAt = (row: Row, col: string): unknown[] => {
            const dot = col.indexOf('.');
            if (dot < 0) return [row[col]];
            const e = embedsOf(call.columns, table).find((x) => x.alias === col.slice(0, dot));
            if (!e) throw new Error(`govReadsDb: no embed ${col.slice(0, dot)} in the select`);
            return embedded(row, e).map((x) => x[col.slice(dot + 1)]);
        };

        const b = {
            select: (cols?: string, opts?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') { call.columns = cols ?? null; call.head = opts?.head === true; counted = opts?.count === 'exact'; } else { returning = true; call.columns = cols ?? null; }
                return b;
            },
            update: (p: Row) => { call.verb = 'update'; call.patch = { ...p }; return b; },
            eq: (col: string, val: unknown) => add(`eq:${col}=${String(val)}`, (r) => valuesAt(r, col).some((v) => !nullish(v) && compare(v, val) === 0)),
            neq: (col: string, val: unknown) => add(`neq:${col}=${String(val)}`, (r) => !nullish(r[col]) && compare(r[col], val) !== 0),
            in: (col: string, vals: unknown[]) => add(`in:${col}`, (r) => vals.some((x) => !nullish(r[col]) && compare(r[col], x) === 0)),
            is: (col: string, val: unknown) => add(`is:${col}=${String(val)}`, (r) => {
                // `alias=is.null` on a hinted embed: the anti-join, over the embed as its own filters narrow it.
                const e = val === null && !col.includes('.') ? embedAt(col) : undefined;
                if (e) return embedded(r, e).filter((x) => (embedNotNull.get(col) ?? []).every((c) => !nullish(x[c]))).length === 0;
                return valuesAt(r, col).some((v) => (val === null ? nullish(v) : v === val));
            }),
            not: (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`govReadsDb: unmodelled not(${op})`);
                const dot = col.indexOf('.');
                if (dot > 0) {
                    // Narrows the embed only (the parent row stays), as PostgREST filters a plain embed.
                    const alias = col.slice(0, dot);
                    embedNotNull.set(alias, [...(embedNotNull.get(alias) ?? []), col.slice(dot + 1)]);
                    return add(`notnull:${col}`, () => true);
                }
                return add(`notnull:${col}`, (r) => !nullish(r[col]));
            },
            lt: (col: string, val: unknown) => add(`lt:${col}`, (r) => valuesAt(r, col).some((v) => !nullish(v) && compare(v, val) < 0)),
            lte: (col: string, val: unknown) => add(`lte:${col}`, (r) => valuesAt(r, col).some((v) => !nullish(v) && compare(v, val) <= 0)),
            gt: (col: string, val: unknown) => add(`gt:${col}`, (r) => valuesAt(r, col).some((v) => !nullish(v) && compare(v, val) > 0)),
            gte: (col: string, val: unknown) => add(`gte:${col}`, (r) => valuesAt(r, col).some((v) => !nullish(v) && compare(v, val) >= 0)),
            or: (tree: string) => add(`or:${tree}`, parseOr(tree)),
            order: (col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) => {
                orderBy.push({ col, ascending: opts?.ascending ?? true, nullsFirst: opts?.nullsFirst ?? false });
                return b;
            },
            limit: (n: number) => { call.limit = n; return b; },
            range: (from: number, to: number) => { range = [from, to]; return b; },
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b;
    };

    db.client = {
        from: (t: string) => builder(t),
        rpc: async (fn: string) => ({ data: null, error: { code: '42883', message: `function ${fn} does not exist` } }),
    };
    return db;
}

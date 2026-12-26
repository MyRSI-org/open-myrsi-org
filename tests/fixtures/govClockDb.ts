// It models what those guards rest on, so a test drives the REAL query chain and reads the
// outcome off the rows rather than off a call log.
//
//   - filters: eq / neq / in / is / gt / gte / lt / lte / not(col, 'is', null) / or('a.is.null,b.gt."x"');
//     a timestamp compares as an instant, so '2026-01-01T00:00:00Z' and '…+00:00' agree;
//   - a conditional UPDATE / DELETE touches only the rows its predicates match, and
//     `.select(cols)` after a write returns exactly those rows (RETURNING);
//   - `{ count: 'exact', head: true }` answers a count (`{ count: 'exact' }` the rows and their count); a row read is
//     capped at `maxRows` (PostgREST's max-rows, 1000 by default) BELOW whatever limit/range asked for;
//   - embeds `alias:table!hint(cols)` resolve through RELATIONS (a to-one join on a foreign key);
//     `!inner` drops a row with no match; a filter on an embed (`alias.col`) is matched only where the select names its key
//     and `!inner` (`alias:table!hint!inner(...)`), elsewhere it is not modelled (a reader's own second check is what is tested);
//   - `fail(call)` injects a Postgrest-shaped error for any call;
//   - `contains(col, [.])` (An array column holding every listed value) and `rpc(fn, args)`, answered by
//     `db.rpc` (unknown functions are 42883, as PostgREST says).
//
// Deliberately NOT modelled: transactions, triggers, CHECKs, RLS.

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete';
type Op = 'eq' | 'neq' | 'in' | 'is' | 'isnot' | 'gt' | 'gte' | 'lt' | 'lte' | 'cs' | 'ilike' | 'tree';
export interface Pred { op: Op; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    preds: Pred[];
    /** Each `.or()` group: the row must match at least one member of every group. */
    ors: Pred[][];
    patch: Row | null;
    /** The rows an insert wrote, or `[patch]` for an update (the uplift row store's shape). */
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
        appointed_by: { table: 'users', fk: 'appointed_by_id' },
    },
    government_motions: { created_by: { table: 'users', fk: 'created_by_id' } },
    // The kept v15 interview writers check the org through the interview's case (lib/db/hr.ts).
    hr_interviews: { application: { table: 'hr_applications', fk: 'application_id' } },
    government_legislation: {
        author: { table: 'users', fk: 'author_id' },
        sponsor_position: { table: 'government_positions', fk: 'sponsor_position_id' },
        vetoed_by: { table: 'users', fk: 'vetoed_by_id' },
    },
    government_orders: {
        issuer_position: { table: 'government_positions', fk: 'issuer_position_id' },
        issuer: { table: 'users', fk: 'issuer_user_id' },
        revoked_by: { table: 'users', fk: 'revoked_by_user_id' },
    },
    // A ledger line's three people (lib/db/finances.ts LEDGER_SELECT; the fine's receivable).
    treasury_ledger_entries: {
        counterparty: { table: 'users', fk: 'counterparty_user_id' },
        created_by: { table: 'users', fk: 'created_by_user_id' },
        approved_by: { table: 'users', fk: 'approved_by_user_id' },
    },
    // The member's seats, each with its interview (lib/db/peopleOpsReads/interviews.ts SEAT_SELECT).
    hr_interview_panel: { interview: { table: 'hr_interviews', fk: 'interview_id' } },
    // The hr bundle's judged case list: whether a case's subject, and its linked member, are members of the org.
    hr_applications: {
        assignedRecruiter: { table: 'users', fk: 'assigned_recruiter_id' },
        case_subject: { table: 'users', fk: 'subject_user_id' },
        case_linked: { table: 'users', fk: 'linked_user_id' },
    },
    // A vacancy's position (people_openings).
    hr_job_postings: { position: { table: 'personnel_positions', fk: 'position_id' } },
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
    if (p.op === 'tree') {
        const t = p.val as { all: boolean; terms: Pred[] };
        return t.all ? t.terms.every((x) => test(r, x)) : t.terms.some((x) => test(r, x));
    }
    if (p.col.includes('.')) return true; // an embed-scoped filter: not modelled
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
        // An escaped pattern with no wildcard (escapeLikePattern's output): a case-blind exact match, as the app uses it.
        case 'ilike': {
            const pattern = String(p.val);
            if (/(^|[^\\])[%_]/.test(pattern)) throw new Error(`govClockDb: an ilike wildcard is not modelled (${pattern})`);
            return typeof v === 'string' && v.toLowerCase() === pattern.replace(/\\(.)/g, '$1').toLowerCase();
        }
    }
}

/** Split a logic tree at its top-level commas (a quoted value and a nested group stay whole). */
function splitTree(tree: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (const c of tree) {
        if (c === '"') quoted = !quoted;
        if (!quoted && c === '(') depth++;
        if (!quoted && c === ')') depth--;
        if (!quoted && c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out.map((s) => s.trim()).filter(Boolean);
}

/** One term of a logic tree: a group, `col.in.(a,b)`, or a flat member. */
function parseTerm(term: string): Pred {
    const group = /^(and|or)\((.*)\)$/s.exec(term);
    if (group) return { op: 'tree', col: '', val: { all: group[1] === 'and', terms: splitTree(group[2]).map(parseTerm) } };
    const list = /^([a-z_]+)\.in\.\((.*)\)$/.exec(term);
    if (list) return { op: 'in', col: list[1], val: list[2].split(',').map((s) => s.trim().replace(/^"|"$/g, '')) };
    // The Government clock's due probe (lib/db/government/dueProbe.ts): `col.not.is.null`.
    const notNull = /^([a-z_]+)\.not\.is\.null$/.exec(term);
    if (notNull) return { op: 'isnot', col: notNull[1], val: null };
    return parseOr(term)[0];
}

/** `a.is.null,b.gt."2026-…"` → predicates (the forms the app writes), a nested group or an `in` list as one predicate each. */
export function parseOr(filters: string): Pred[] {
    if (/(^|,)\s*(and|or)\(|\.in\.\(/.test(filters)) return splitTree(filters).map(parseTerm);
    const out: Pred[] = [];
    for (const part of filters.split(/,(?=[a-z_]+\.)/)) {
        const m = /^([a-z_]+)\.(eq|neq|is|gt|gte|lt|lte)\.(.*)$/.exec(part.trim());
        if (!m) throw new Error(`govClockDb: unmodelled or() member "${part}"`);
        let raw = m[3];
        if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
        const val = m[2] === 'is' ? (raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw) : raw;
        out.push({ op: m[2] as Op, col: m[1], val });
    }
    return out;
}

/** Split a select string at its top-level commas. */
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

export interface GovDb {
    client: { from: (table: string) => unknown; rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }> };
    /** Answers `client.rpc` (default: the function does not exist). */
    rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }>;
    tables: Record<string, Row[]>;
    calls: Call[];
    fail: (call: Call) => DbError | null;
    maxRows: number | null;
    /** A suite asking about one column of a row whose real read names many embeds: an unmodelled embed is left out, not refused. */
    ignoreEmbeds?: boolean;
    /** Called after a call settles (a test can mutate the rows to model a racer). */
    after: (call: Call) => void;
    writes(table?: string): Call[];
}

export function makeGovDb(seed: Record<string, Row[]> = {}): GovDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    let nextId = 10_000;
    const db: GovDb = {
        client: { from: (t: string) => builder(t), rpc: (fn: string, args: Row) => db.rpc(fn, args) },
        rpc: async (fn: string) => ({ data: null, error: { code: '42883', message: `function ${fn} does not exist` } }),
        tables,
        calls,
        fail: () => null,
        maxRows: 1000,
        after: () => undefined,
        writes: (table?: string) => calls.filter((c) => c.verb !== 'select' && (table === undefined || c.table === table)),
    };

    const project = (table: string, row: Row, columns: string | null): Row => {
        if (!columns) return { ...row };
        const out: Row = {};
        for (const item of topLevel(columns.replace(/\s+/g, ' '))) {
            const embed = /^([a-z_]+):([a-z_]+)(!inner|![a-z_]+)?(!inner)?\((.*)\)$/s.exec(item);
            if (embed) {
                const [, alias, joined, hint, twice, inner] = embed;
                const rel = RELATIONS[table]?.[alias];
                if (!rel && (db.ignoreEmbeds || twice)) continue;
                if (!rel) throw new Error(`govClockDb: unmodelled embed ${table}.${alias}`);
                const target = (tables[joined] ?? []).find((j) => !isNullish(row[rel.fk]) && cmp(j.id, row[rel.fk]) === 0);
                out[alias] = target ? project(joined, target, inner) : null;
                if ((hint === '!inner' || twice) && !target) out.__dropped = true;
                continue;
            }
            const c = item.trim();
            if (c) out[c] = row[c] ?? null;
        }
        return out;
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], ors: [], patch: null, rows: null, limit: null, range: null };
        const orderBy: Array<{ col: string; ascending: boolean }> = [];
        let returning = false;
        let counted = false;
        /** A filter on an embed this select reads through RELATIONS, against the row it finds (none: no match). */
        const onEmbed = (r: Row, p: Pred): boolean => {
            const [alias, col] = p.col.split('.');
            const rel = RELATIONS[table]?.[alias];
            if (!rel || !new RegExp(`(^|,) *${alias}:${rel.table}![a-z_]+!inner[(]`).test(call.columns ?? '')) return true;
            const target = (tables[rel.table] ?? []).find((j) => !isNullish(r[rel.fk]) && cmp(j.id, r[rel.fk]) === 0);
            return target !== undefined && test(target, { ...p, col });
        };

        const settle = (): { data: Row[] | Row | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const list = (tables[table] ||= []);
            const match = (r: Row) => call.preds.every((p) => (p.col.includes('.') ? onEmbed(r, p) : test(r, p))) && call.ors.every((g) => g.some((p) => test(r, p)));
            let result: { data: Row[] | null; count: number | null; error: DbError | null };
            if (call.verb === 'insert') {
                const inserted = (call.rows ?? []).map((r) => ({ id: nextId++, ...r }));
                list.push(...inserted);
                result = { data: returning ? inserted.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            } else if (call.verb === 'update') {
                const hit = list.filter(match);
                for (const r of hit) Object.assign(r, call.patch);
                result = { data: returning ? hit.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            } else if (call.verb === 'delete') {
                const hit = list.filter(match);
                tables[table] = list.filter((r) => !hit.includes(r));
                result = { data: returning ? hit.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            } else {
                const hit = list.filter(match);
                if (call.head) {
                    result = { data: null, count: hit.length, error: null };
                } else {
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
                    const projected = page.map((r) => project(table, r, call.columns)).filter((r) => !r.__dropped);
                    result = { data: projected, count: counted ? hit.filter((r) => !project(table, r, call.columns).__dropped).length : null, error: null };
                }
            }
            db.after(call);
            return result;
        };

        const b: Record<string, unknown> = {};
        const chain = (fn: (...args: never[]) => void) => (...args: never[]) => { fn(...args); return b; };
        Object.assign(b, {
            select: chain(((cols?: string, opts?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = opts?.head === true;
                    counted = opts?.count === 'exact';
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
            ilike: chain(((col: string, val: unknown) => { call.preds.push({ op: 'ilike', col, val }); }) as never),
            contains: chain(((col: string, val: unknown[]) => { call.preds.push({ op: 'cs', col, val }); }) as never),
            not: chain(((col: string, op: string, val: unknown) => {
                if (op !== 'is') throw new Error(`govClockDb: unmodelled not(${op})`);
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
                const list = (s.data as Row[] | null) ?? [];
                if (list.length > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: list[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                const list = (s.data as Row[] | null) ?? [];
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
export function rowsWhere(db: GovDb, table: string, where: Row): Row[] {
    return (db.tables[table] ?? []).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
}

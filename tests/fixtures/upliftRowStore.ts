// The runner takes its client and `notify` INJECTED, so no module mocking is needed — this
// is handed straight to runUplift / guardDb.
//
// What it models, because the runner's correctness rests on it:
//   - `upsert(rows, { onConflict, ignoreDuplicates: true }).select(cols)` returns ONLY the rows it
//     inserted (Postgres `INSERT … ON CONFLICT DO NOTHING RETURNING`); a conflicting row is skipped
//     and the stored one is untouched. `release_notices` carries the 005 unique key, so a plain
//     insert of a duplicate answers 23505.
//   - `select(cols)` PROJECTS to the named columns, `{ count: 'exact', head: true }` answers a count, and `{ count: 'exact' }` on a
//     row read answers the rows with the count beside them.
//   - `order` (several), `range`, `limit`, `eq` / `neq` / `in` / `is` / `not(col, 'is', v)` / `containedBy`, `maybeSingle` /
//     `single`; `or('a.is.null,b.gt."x"')`; the row must match one member; a member may be `and(...)` (a keyset), and `neq` / `gte`
//     / `lte` / `imatch` / `in` members; `not(col, 'in', '(...)')`; `order`'s `nullsFirst` when it is given (a keyset over a
//     nullable column). A JSON field filter (`value->>enabled`) and a JSON field select (`enabled:value->enabled`).
//   - every call lands in `calls` with its verb, its column string and its predicates, so a test
//     can assert "no write verb", "the select named exactly these columns", "no presence read".
//   - `fail(call)` injects an error for any call it answers (a Postgrest-shaped `{ code, message }`).
//   - `maxRows` caps every row-returning read BELOW whatever `limit`/`range` asked for — PostgREST's
//     db-max-rows (Supabase's "Max rows"), which shortens a page without ending the result.
//   - `filter(col, 'eq', json)` compares a jsonb column as jsonb (the module switches' compare-and-set).
//   - A JSON path of any depth (`features->alliances->>enabled`) in a filter, an or() member and a select alias
//     (`rev:value->>rev` as text, `enabled:value->enabled` as JSON); `like` (case-sensitive, the revision's shape check);
//     `settings` keyed (organization_id, key) and `org_directory_profiles` (organization_id); an `<table>!inner(...)`
//     embed of `organizations` joined on `organization_id`, filtered by `or(..., { referencedTable })`, the parent row
//     dropped when its org does not match (the Directory's Alliances switch).

import { containsElements } from '../helpers/arrayLiteral';
import { jsonbEquals } from '../helpers/jsonbEq';
import type { UpliftDb } from '../../lib/db/uplift/types';
import type { NotifyInput, NotifyResult } from '../../lib/db/notifications';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'upsert' | 'update' | 'delete';
export interface Pred { op: 'eq' | 'neq' | 'in' | 'is' | 'gt' | 'lt' | 'gte' | 'lte' | 'imatch' | 'ilike' | 'like' | 'cd' | 'cs' | 'nis' | 'nin' | 'any' | 'jeq'; col: string; val: unknown }
export interface Call {
    table: string;
    verb: Verb;
    /** The select column string (or the RETURNING one after a write); null when none was named. */
    columns: string | null;
    head: boolean;
    /** `{ count: 'exact' }` on a row read: the answer carries the count of every row its filters match. */
    counted?: boolean;
    preds: Pred[];
    /** Each `or(...)` filter as the app wrote it. */
    ors: string[];
    orders: string[];
    range: [number, number] | null;
    limit: number | null;
    options: Record<string, unknown> | null;
    rows: Row[] | null;
}
export interface DbError { code: string; message: string }

const UNIQUE_KEYS: Record<string, string[]> = {
    release_notices: ['organization_id', 'version', 'module', 'key'],
    // A watch once per course, run and member, a NULL run one value (NULLS NOT DISTINCT).
    academy_course_watches: ['course_id', 'session_id', 'user_id'],
    academy_lesson_outcomes: ['lesson_id', 'outcome_id'],
    // A certificate once per member (UNIQUE(user_id, certification_id)): the bulk award's 23505 is a renewal.
    user_certifications: ['user_id', 'certification_id'],
    // One claim per conversation in an org (the claim's primary key); a second claim's insert is a 23505.
    diplomatic_conversation_claims: ['organization_id', 'conversation_id'],
    // A grant once per role (role_permissions_pkey): the marketplace step's re-run inserts nothing.
    role_permissions: ['role_id', 'permission_id'],
    // One blob per org and key; one profile per org.
    settings: ['organization_id', 'key'],
    org_directory_profiles: ['organization_id'],
    org_face_reviews: ['organization_id', 'kind', 'value'],
};

/** The columns 080 fills by itself: a row seeded or inserted without them holds what the database would. */
const DEFAULTS: Record<string, Row> = {
    org_directory_profiles: { words_held: false, words_version: null, hidden_at: null, hidden_for: null, hidden_words: null },
    org_face_reviews: { state: 'waiting', unseen: false, moving: null, reason: null, received_at: '2026-12-27T00:00:00.000Z', decided_at: null, decided_by: null },
};
export const withDefaults = (table: string, r: Row): Row => ({ ...DEFAULTS[table], ...r });

const isNullish = (v: unknown) => v === null || v === undefined;

/** Numbers as numbers (an id keyset), anything else as text (ISO stamps sort as text). */
const NUMERIC = /^-?\d+(\.\d+)?$/;
const compare = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' || (NUMERIC.test(String(a)) && NUMERIC.test(String(b)))) return Number(a) - Number(b);
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

/**
 * A column, or a JSON path, `value->>enabled` or `features->alliances->>enabled`: each `->` steps into an object, a
 * last `->>` reads the field as text (Postgres': a boolean true and a string "true" both read 'true'), a last `->` as
 * JSON. A step through a missing or non-object value reads null.
 */
const valueOf = (r: Row, col: string): unknown => {
    if (!col.includes('->')) return r[col];
    const parts = col.split(/(->>|->)/);
    let cur: unknown = r[parts[0]];
    let asText = false;
    for (let i = 1; i < parts.length; i += 2) {
        const field = parts[i + 1];
        asText = parts[i] === '->>';
        cur = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Row)[field] : undefined;
    }
    if (isNullish(cur)) return null;
    return asText ? (typeof cur === 'string' ? cur : JSON.stringify(cur)) : cur;
};

const matches = (r: Row, preds: Pred[]): boolean => preds.every((p): boolean => {
    const v = valueOf(r, p.col);
    switch (p.op) {
        case 'eq': return !isNullish(v) && String(v) === String(p.val);
        case 'neq': return !isNullish(v) && String(v) !== String(p.val);
        case 'in': return (p.val as unknown[]).map(String).includes(String(v));
        case 'is': return p.val === null ? isNullish(v) : v === p.val;
        case 'gt': return !isNullish(v) && compare(v, p.val) > 0;
        case 'lt': return !isNullish(v) && compare(v, p.val) < 0;
        case 'gte': return !isNullish(v) && compare(v, p.val) >= 0;
        case 'lte': return !isNullish(v) && compare(v, p.val) <= 0;
        // A case-insensitive regular expression (lib/pgrest.ts containsForOr's term).
        // Postgres pairs a letter with its simple upper and lower case, the dotted and dotless i and the Kelvin sign with ours.
        case 'imatch': return !isNullish(v) && new RegExp(asPostgresFolds(String(p.val)), 'i').test(asPostgresFolds(String(v)));
        case 'nin': return !(p.val as unknown[]).map(String).includes(String(v));
        // ILIKE on an escaped pattern (lib/pgrest.ts escapeLikePattern): % and _ wild, a backslash escapes.
        // PostgREST reads every `*` of a LIKE pattern as `%`, an escaped one too.
        case 'ilike': return !isNullish(v) && likeRegex(String(p.val).replace(/\*/g, '%')).test(String(v));
        // containedBy: an array column every element of which is in the list.
        case 'cd': return Array.isArray(v) && v.every((x) => (p.val as unknown[]).includes(x));
        // `contains`: the array holds every element given.
        case 'cs': return Array.isArray(v) && containsElements(p.val).every((x) => v.includes(x));
        // not('col', 'is', null) (the Academy's open-recommendation read).
        case 'nis': return p.val === null ? !isNullish(v) : v !== p.val;
        // A nested or-group: any of its conjunctions holds.
        case 'any': return (p.val as Pred[][]).some((conj) => matches(r, conj));
        // filter(col, 'eq', json) on a jsonb column: equal as jsonb.
        case 'jeq': return jsonbEquals(v, p.val);
        // LIKE, case-sensitive.
        case 'like': return !isNullish(v) && likeRegex(String(p.val), '').test(String(v));
        default: throw new Error(`row store: unmodelled predicate ${String(p.op)}`);
    }
});

/** A LIKE pattern as an anchored, case-insensitive regular expression. */
const reEscape = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function likeRegex(pattern: string, flags = 'i'): RegExp {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) { out += reEscape(pattern[++i]); continue; }
        out += c === '%' ? '.*' : c === '_' ? '.' : reEscape(c);
    }
    return new RegExp(`^${out}$`, flags);
}

/** Split on commas outside quotes and brackets. */
const splitTop = (s: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c === '\\') { cur += c + (s[i + 1] ?? ''); i++; continue; }
            if (c === '"') quoted = false;
            cur += c;
            continue;
        }
        if (c === '"') quoted = true;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter((x) => x !== '');
};

const asPostgresFolds = (s: string): string => s.replace(/[\u0130\u0131]/g, 'i').replace(/\u212A/g, 'k').replace(/\u017F/g, 's');

/** A filter value: a quoted one unquoted (lib/pgrest.ts quoteFilterValue escapes \\ and " with a backslash). */
const unquote = (raw: string): string => (raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw);

const parsePred = (part: string): Pred => {
    // A nested `or(…)` inside an `and(…)` (Intelligence's legs ANDed with a caller's tree): any of its members.
    if (part.trim().startsWith('or(') && part.trim().endsWith(')')) return { op: 'any', col: '', val: parseOr(part.trim().slice(3, -1)) };
    // `col.not.is.null` (the feed's not-imported test).
    const notIs = /^([a-z_]+(?:->>?[A-Za-z_]+)*)\.not\.is\.null$/.exec(part.trim());
    if (notIs) return { op: 'nis', col: notIs[1], val: null };
    const m = /^([a-z_]+(?:->>?[A-Za-z_]+)*)\.(eq|neq|is|gt|lt|gte|lte|imatch|ilike|in)\.(.*)$/.exec(part.trim());
    if (!m) throw new Error(`row store: unmodelled or() member "${part}"`);
    // `id.in.("a","b")` (the Courses list's whose-courses term).
    if (m[2] === 'in') {
        if (!m[3].startsWith('(') || !m[3].endsWith(')')) throw new Error(`row store: unmodelled or() member "${part}"`);
        return { op: 'in', col: m[1], val: splitTop(m[3].slice(1, -1)).map(unquote) };
    }
    const raw = m[2] === 'imatch' && m[3].startsWith('"') && m[3].endsWith('"') ? m[3].slice(1, -1).replace(/\\([\\"])/g, '$1') : unquote(m[3]);
    return { op: m[2] as Pred['op'], col: m[1], val: m[2] === 'is' && raw === 'null' ? null : raw };
};

/** `a.is.null,b.gt."2026-…",and(c.eq.x,d.gt.y)` → one or-group: each member a conjunction (the forms the app writes). */
const parseOr = (filters: string): Pred[][] => splitTop(filters).map((part) =>
    (part.startsWith('and(') && part.endsWith(')') ? splitTop(part.slice(4, -1)).map(parsePred) : [parsePred(part)]));

const project = (row: Row, columns: string | null, tables: Record<string, Row[]> = {}): Row => {
    if (!columns) return { ...row };
    const out: Row = {};
    for (const raw of splitTop(columns)) {
        const c = raw.trim();
        // `org:organizations!inner(id, name)`: the row's org (080's review).
        const org = /^([a-z_]+):organizations!inner\((.*)\)$/.exec(c);
        if (org) {
            const parent = (tables.organizations ?? []).find((o) => String(o.id) === String(row.organization_id));
            out[org[1]] = parent ? project(parent, org[2]) : null;
            continue;
        }
        // `alias:col->field`, one JSON field as its JSON value (the switches' read); any depth, and `->>` as text
        // (`rev:value->>rev`); an alias in camel case (`botToken:value->botToken`).
        const json = /^([A-Za-z_]+):([a-z_]+(?:->>?[A-Za-z_]+)+)$/.exec(c);
        if (json) {
            out[json[1]] = valueOf(row, json[2]);
            continue;
        }
        if (c) out[c] = row[c] ?? null;
    }
    return out;
};

const sameKey = (a: Row, b: Row, cols: string[]) => cols.every((c) => String(a[c]) === String(b[c]));

export interface RowStore {
    client: UpliftDb;
    tables: Record<string, Row[]>;
    calls: Call[];
    fail: (call: Call) => DbError | null;
    /** The server's row cap on a read (null = none). */
    maxRows: number | null;
    /** Every call that used a write verb. */
    writes(): Call[];
}

export function makeRowStore(seed: Record<string, Row[]> = {}): RowStore {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => withDefaults(t, r));
    const calls: Call[] = [];
    let nextId = 1;
    const store: RowStore = {
        client: undefined as unknown as UpliftDb,
        tables,
        calls,
        fail: () => null,
        maxRows: null,
        writes: () => calls.filter((c) => c.verb !== 'select'),
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], ors: [], orders: [], range: null, limit: null, options: null, rows: null };
        let returning = false;
        // 'Exact' })` answers how many rows it deleted; 'exact' })` how many it wrote (Clear read).
        let countDeleted = false;
        const ors: Pred[][][] = [];
        /** `or(..., { referencedTable })` on an `organizations` embed, joined by `organization_id`. */
        const refOrs: Array<{ table: string; groups: Pred[][] }> = [];
        const embedOk = (r: Row): boolean => refOrs.every(({ table: t, groups }) => {
            const parent = (tables[t] ?? []).find((x) => String(x.id) === String(r.organization_id));
            return parent !== undefined && groups.some((conj) => matches(parent, conj));
        });
        let patch: Row = {};
        const orderBy: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }> = [];

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = store.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const list = (tables[table] ||= []);
            const unique = UNIQUE_KEYS[table];
            if (call.verb === 'insert' || call.verb === 'upsert') {
                const conflictCols = typeof call.options?.onConflict === 'string'
                    ? String(call.options.onConflict).split(',').map((s) => s.trim())
                    : unique;
                const inserted: Row[] = []; // And merged: PostgREST gives those back too
                for (const r of call.rows ?? []) {
                    const clash = conflictCols ? list.find((x) => sameKey(x, r, conflictCols)) : undefined;
                    if (clash) {
                        if (call.verb === 'insert') return { data: null, count: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
                        if (call.options?.ignoreDuplicates === true) continue;
                        Object.assign(clash, r);
                        inserted.push(clash);
                        continue;
                    }
                    const created = { id: `${table}-${nextId++}`, ...withDefaults(table, r) };
                    list.push(created);
                    inserted.push(created);
                }
                return { data: returning ? inserted.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            const matched = list.filter((r) => matches(r, call.preds) && ors.every((g) => g.some((conj) => matches(r, conj))) && embedOk(r));
            if (call.verb === 'update') {
                for (const r of matched) Object.assign(r, patch);
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: countDeleted ? matched.length : null, error: null };
            }
            if (call.verb === 'delete') {
                const gone = new Set(matched);
                tables[table] = list.filter((r) => !gone.has(r));
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: countDeleted ? matched.length : null, error: null };
            }
            if (call.head) return { data: null, count: matched.length, error: null };
            const sorted = [...matched].sort((a, b) => {
                for (const { col, ascending, nullsFirst } of orderBy) {
                    const x = a[col];
                    const y = b[col];
                    if (nullsFirst !== undefined && (isNullish(x) || isNullish(y))) {
                        if (isNullish(x) && isNullish(y)) continue;
                        return isNullish(x) === nullsFirst ? -1 : 1;
                    }
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : compare(x ?? '', y ?? '');
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            if (store.maxRows !== null) page = page.slice(0, store.maxRows);
            return { data: page.map((r) => project(r, call.columns, tables)), count: call.counted ? matched.length : null, error: null };
        };

        const b = {
            select: (cols?: string, opts?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = opts?.head === true;
                    call.counted = opts?.count === 'exact';
                } else {
                    returning = true;
                    call.columns = cols ?? null;
                }
                return b;
            },
            insert: (rows: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(rows) ? rows : [rows]; return b; },
            upsert: (rows: Row | Row[], opts?: Record<string, unknown>) => {
                call.verb = 'upsert';
                call.rows = Array.isArray(rows) ? rows : [rows];
                call.options = opts ?? null;
                return b;
            },
            update: (p: Row, opts?: { count?: string }) => { call.verb = 'update'; patch = p; call.rows = [p]; countDeleted = opts?.count === 'exact'; return b; },
            delete: (opts?: { count?: string }) => { call.verb = 'delete'; countDeleted = opts?.count === 'exact'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            filter: (col: string, op: string, val: unknown) => {
                if (op !== 'eq') throw new Error(`row store: unmodelled filter(${op})`);
                call.preds.push({ op: 'jeq', col, val });
                return b;
            },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            ilike: (col: string, val: unknown) => { call.preds.push({ op: 'ilike', col, val }); return b; },
            containedBy: (col: string, val: unknown[]) => { call.preds.push({ op: 'cd', col, val }); return b; },
            contains: (col: string, val: unknown) => { call.preds.push({ op: 'cs', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op === 'in') {
                    call.preds.push({ op: 'nin', col, val: splitTop(String(val).replace(/^\(|\)$/g, '')).map(unquote) });
                    return b;
                }
                if (op !== 'is') throw new Error(`row store: unmodelled not(${op})`);
                call.preds.push({ op: 'nis', col, val });
                return b;
            },
            or: (filters: string, opts?: { referencedTable?: string }) => {
                call.ors.push(filters);
                if (opts?.referencedTable) {
                    if (!(call.columns ?? '').includes(`${opts.referencedTable}!inner(`)) throw new Error(`row store: or() on ${opts.referencedTable} needs its !inner embed in the select`);
                    refOrs.push({ table: opts.referencedTable, groups: parseOr(filters) });
                } else ors.push(parseOr(filters));
                return b;
            },
            like: (col: string, val: unknown) => { call.preds.push({ op: 'like', col, val }); return b; },
            order: (col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) => {
                call.orders.push(col);
                orderBy.push({ col, ascending: opts?.ascending ?? true, nullsFirst: opts?.nullsFirst });
                return b;
            },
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

    store.client = { from: (table: string) => builder(table) } as unknown as UpliftDb;
    return store;
}

/**
 * A fake of the spine's `notify()` that behaves like it where the runner depends on it: one
 * `notifications` row per recipient, carrying the subject, written straight into the store (the
 * real one inserts through its own client, not the runner's). `recipientsFor` decides the audience.
 */
export function makeFakeNotify(store: RowStore, recipientsFor: (input: NotifyInput) => number[] = () => [7, 8]) {
    const inputs: NotifyInput[] = [];
    let nextId = 1;
    const notify = async (input: NotifyInput): Promise<NotifyResult> => {
        inputs.push(input);
        const recipientIds = recipientsFor(input);
        const notificationIds: number[] = [];
        for (const userId of recipientIds) {
            const id = nextId++;
            (store.tables.notifications ||= []).push({
                id,
                organization_id: input.organizationId,
                user_id: userId,
                type: input.type,
                kind: input.kind,
                category: input.category,
                source: input.source ?? null,
                source_id: input.sourceId ?? null,
                voice: input.voice ?? null,
                resolved_at: null,
            });
            notificationIds.push(id);
        }
        return { recipientIds, notificationIds };
    };
    return { notify, inputs };
}

/** An `organizations` row. */
export const orgRow = (id: string, slug: string, opts: { suspendedAt?: string | null; name?: string } = {}): Row => ({
    id,
    slug,
    name: opts.name ?? `Org ${slug}`,
    suspended_at: opts.suspendedAt ?? null,
});

/** The org's four seeded system roles, in getSystemRoles' order: Client, Member, Dispatcher, Admin. */
export const systemRoleRows = (organizationId: string, firstId: number): Row[] =>
    ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: firstId + i, organization_id: organizationId, name, is_system: true }));

/** A `settings` brandingConfig row. */
export const brandingRow = (organizationId: string, value: Record<string, unknown>): Row => ({
    organization_id: organizationId,
    key: 'brandingConfig',
    value,
});

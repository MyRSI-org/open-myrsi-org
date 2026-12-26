// Foundation 07a — the guarded database a step (and the runner itself) is handed.
//
// Both are enforced HERE, on the handle, rather than left to review: every step and the runner
// speak to the database only through `guardDb(client, level)`, a proxy over the service client
// that
//
//   - exposes `from(table)` and nothing else — `rpc`, `channel`, `storage`, `schema`, … throw;
//   - on the query chain, answers ONLY the PostgREST query surface (QUERY_METHODS: the filters,
//     the transforms, the write verbs, `then`). Everything else throws: the builder's transport
//     (`fetch`, `setHeader`, …) and every non-function field (`url`, `method`, `body`, `headers`,
//     `schema`, `signal`, …) — read, set, defined, deleted or described. supabase-js reads those
//     through `this` = the raw builder, never through the proxy, so nothing legitimate breaks;
//     what it closes is a step re-aiming a builder it was handed (`q.method = 'PATCH'`,
//     `q.url.searchParams.set('select', …)`) past every check below;
//   - refuses `from('user_presence')`, and any argument anywhere in a query chain that names
//     `last_active_at`, `user_presence` or `voice_channel_name` (a select string, a filter column,
//     an order column, an `or(...)` string, the keys of a written object) — presence is never read,
//     filtered on or written by the uplift;
//   - refuses `users.release_seen_version` to a STEP outright: only the runner's own handle
//     may name it, and only in a head-count select (the preflight's "does the column exist?"),
//     which returns no member's value.
//   - refuses a select with no column list or with `*` in it.
//   - at level `read` (every `plan()`) and `runner-read` (the runner's own queries in a dry-run)
//     throws on insert / update / upsert / delete;
//   - at level `step` (a step's `apply()`) allows writes, except to `release_notices` and
//     `notifications`: the runner owns those, and a step hands it drafts instead;
//   - at level `runner` (the runner's own queries in apply mode) allows writes, presence still banned.
//
// Every builder a chain method returns is wrapped again, so a guard cannot be stepped around by
// chaining (`from('users').select('id').order('last_active_at')` throws at `.order`).
//
// What this does NOT cover is a step that never uses the handle — one importing the service
// client or a lib/db helper directly. That is closed by the eslint.config.js "uplift steps"
// block (no-restricted-imports) and tests/upliftRegistryParity.test.ts's import-closure walk.

import type { UpliftDb } from './types.js';
import { UpliftGuardError } from './types.js';

/**
 * `read`: a step's plan(). `step`: a step's apply(). `runner-read` / `runner`: the runner's own
 * handle in a dry-run / in apply mode.
 */
export type GuardLevel = 'read' | 'step' | 'runner-read' | 'runner';

const WRITE_VERBS: ReadonlySet<string> = new Set(['insert', 'update', 'upsert', 'delete']);

/**
 * The query chain's whole callable surface (postgrest-js v2: PostgrestQueryBuilder,
 * PostgrestFilterBuilder, PostgrestTransformBuilder, and the thenable). Left out on purpose: the
 * transport (`fetch` — the authenticated fetch, which would send any request; `setHeader` —
 * Prefer / Accept-Profile / Authorization; `processResponse`), and `explain` / `csv` / `geojson` /
 * `rollback` / `retry`, which no step needs. Add a method here only when a step needs it.
 */
const QUERY_METHODS: ReadonlySet<string> = new Set([
    // PostgrestQueryBuilder
    'select', 'insert', 'upsert', 'update', 'delete',
    // PostgrestFilterBuilder
    'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'likeAllOf', 'likeAnyOf', 'ilike', 'ilikeAllOf', 'ilikeAnyOf',
    'is', 'isDistinct', 'in', 'contains', 'containedBy', 'rangeGt', 'rangeGte', 'rangeLt', 'rangeLte', 'rangeAdjacent',
    'overlaps', 'textSearch', 'match', 'not', 'or', 'filter',
    // PostgrestTransformBuilder
    'order', 'limit', 'range', 'abortSignal', 'single', 'maybeSingle', 'returns', 'overrideTypes', 'maxAffected',
    'throwOnError',
    // the thenable
    'then',
]);

/** The `user_presence` table and `users.last_active_at`. */
const PRESENCE_RE = /last_active_at|user_presence|voice_channel_name|comms_voice_leases/i;
/** The last-seen proxy (users.release_seen_version): a step never names it; the runner only counts it. */
const LAST_SEEN_RE = /release_seen_version/i;
/** Tables only the runner writes; a step's `apply()` drafts rows for them instead. */
const RUNNER_OWNED_TABLES: ReadonlySet<string> = new Set(['release_notices', 'notifications']);

type Callable = (...args: unknown[]) => unknown;

interface ChainPolicy {
    where: string;
    writes: boolean;
    /** The runner's own handle: may name the last-seen column in a head-count select, and nowhere else. */
    runner: boolean;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Throws when an argument names `re`: a string, or the keys of an object (or objects in an array). */
function assertNotNamed(re: RegExp, refuse: () => never, args: readonly unknown[]): void {
    const checkKeys = (o: Record<string, unknown>) => {
        for (const k of Object.keys(o)) if (re.test(k)) refuse();
    };
    for (const a of args) {
        if (typeof a === 'string') {
            if (re.test(a)) refuse();
        } else if (Array.isArray(a)) {
            for (const x of a) {
                if (typeof x === 'string' && re.test(x)) refuse();
                else if (isPlainObject(x)) checkKeys(x);
            }
        } else if (isPlainObject(a)) {
            checkKeys(a);
        }
    }
}

/** `select(cols, { head: true })` — a count that returns no row, so no member's value. */
const isHeadSelect = (method: string, args: readonly unknown[]): boolean =>
    method === 'select' && isPlainObject(args[1]) && args[1].head === true;

/** A query builder (has `select`) or a pending query (a thenable that is not a native Promise). */
const isChainable = (v: unknown): v is object => {
    if (typeof v !== 'object' || v === null || v instanceof Promise) return false;
    const o = v as { then?: unknown; select?: unknown };
    return typeof o.then === 'function' || typeof o.select === 'function';
};

function guardChain<T extends object>(target: T, policy: ChainPolicy): T {
    const { where, writes, runner } = policy;
    const refuseField = (prop: string | symbol): never => {
        throw new UpliftGuardError(`${where}: the query's own fields (.${String(prop)}) are not the uplift's to touch — only the query methods`);
    };
    return new Proxy(target, {
        get(t, prop) {
            const value: unknown = Reflect.get(t, prop, t);
            // Symbols are probed by the runtime itself (inspection, iteration); they carry no request state.
            if (typeof prop !== 'string') return value;
            if (typeof value !== 'function') {
                // `then` on a builder that is not a thenable yet (from(table) before a verb): `await` probes it.
                if (value === undefined) return undefined;
                return refuseField(prop);
            }
            if (!QUERY_METHODS.has(prop)) {
                return () => {
                    throw new UpliftGuardError(`${where}: .${prop}() is not a query method — the uplift reaches the database only through the query chain`);
                };
            }
            if (!writes && WRITE_VERBS.has(prop)) {
                return () => {
                    throw new UpliftGuardError(`${where}: .${prop}() is refused — a dry-run and a step's plan() only read`);
                };
            }
            return (...args: unknown[]) => {
                if (prop === 'select') {
                    const cols = args[0];
                    if (typeof cols !== 'string' || cols.trim() === '' || cols.includes('*')) {
                        throw new UpliftGuardError(`${where}: select() must name its columns — no implicit or wildcard select`);
                    }
                }
                assertNotNamed(PRESENCE_RE, () => {
                    throw new UpliftGuardError(`${where}: .${prop}(…) names presence — no uplift query reads, filters on or writes presence`);
                }, args);
                if (!(runner && isHeadSelect(prop, args))) {
                    assertNotNamed(LAST_SEEN_RE, () => {
                        throw new UpliftGuardError(`${where}: .${prop}(…) names release_seen_version — who has opened the app since a release is never an uplift input`);
                    }, args);
                }
                const result: unknown = (value as Callable).apply(t, args);
                return isChainable(result) ? guardChain(result, policy) : result;
            };
        },
        // `set` is belt and braces: without it an assignment still reaches getOwnPropertyDescriptor /
        // defineProperty below (a proxy's [[Set]] defines on its receiver) — kept so the refusal is explicit.
        set(_t, prop) { return refuseField(prop); },
        defineProperty(_t, prop) { return refuseField(prop); },
        deleteProperty(_t, prop) { return refuseField(prop); },
        // A descriptor carries the field's VALUE (the url object, the headers) — the same reach as a read.
        getOwnPropertyDescriptor(_t, prop) { return refuseField(prop); },
        ownKeys() { return refuseField('ownKeys'); },
    });
}

/**
 * The guarded view of `client` at `level`. `where` names the caller in every refusal
 * ("step duty.shift_clock", "uplift runner").
 */
export function guardDb(client: UpliftDb, level: GuardLevel, where: string): UpliftDb {
    const runner = level === 'runner' || level === 'runner-read';
    const from = (table: unknown) => {
        if (typeof table !== 'string' || table.trim() === '') throw new UpliftGuardError(`${where}: from() needs a table name`);
        if (PRESENCE_RE.test(table)) {
            throw new UpliftGuardError(`${where}: from('${table}') is refused — no uplift query reads presence`);
        }
        const writes = level === 'runner' || (level === 'step' && !RUNNER_OWNED_TABLES.has(table));
        return guardChain(client.from(table), { where: `${where} · ${table}`, writes, runner });
    };
    const readOnly = (): never => {
        throw new UpliftGuardError(`${where}: the uplift's database handle is read-only`);
    };
    const facade = new Proxy(Object.create(null) as object, {
        get(_t, prop) {
            if (prop === 'from') return from;
            // Symbols and `then` are probed by the runtime itself (await, inspection); a facade
            // is not a thenable and has no symbol behaviour.
            if (typeof prop === 'symbol' || prop === 'then') return undefined;
            throw new UpliftGuardError(`${where}: db.${prop} is not available to the uplift — only from(table)`);
        },
        set: readOnly,
        defineProperty: readOnly,
        deleteProperty: readOnly,
    });
    return facade as UpliftDb;
}

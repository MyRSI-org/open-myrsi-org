// A read past PostgREST's response ceiling, keyset-paged.
//
// PostgREST cuts every response at its max-rows (1,000 by default, settable lower) and says
// nothing, so `.limit(10_000)` returns 1,000 rows and a saturation check against 10,000 never
// fires (tests/listCapCeiling.test.ts). `readKeyset` reads up to `cap` rows a page at a time, in
// a TOTAL order the caller names (a unique key last), each page strictly after the last row of
// the one before:
//
//   - the first page asks for the exact count beside its rows, so a set no bigger than one page is
//     one round trip; the count ends the read only when that first page holds it all (one query, one
//     snapshot). A paged read stops at the cap or an EMPTY page, never at the count (a row inserted
//     between pages lands anywhere in the order and pushes a counted row past it) and never on a
//     short page (a server set below 1,000 shortens pages, not the read);
//   - `saturated` is exact: a one-page read's count past the cap, else one row probed past the cap;
//   - a failed page, a row without its key, or a server that hands back a row at or before the
//     cursor (it ignored the keyset, and would loop for ever) throws KeysetReadFailed. There is no
//     partial answer: the caller says "could not tell", never a short list that looks whole.
//
// The idioms it follows: lib/db/users.ts readRosterWindow and lib/db/permissionHolders.ts.

/** Rows one page asks for: PostgREST's default max-rows. */
export const KEYSET_PAGE_SIZE = 1_000;

/** What one page's query resolves to (the generated client's response, narrowed to what is read). */
export interface KeysetPageAnswer<T> {
    data: T[] | null;
    error: { code?: string } | null;
    count?: number | null;
}

/** A keyset read that could not be completed. `code` is a database code or one of ours, never a message. */
export class KeysetReadFailed extends Error {
    readonly what: string;
    readonly code: string | undefined;
    constructor(what: string, code?: string) {
        super(`${what}: the paged read failed${code ? ` (${code})` : ''}`);
        this.name = 'KeysetReadFailed';
        this.what = what;
        this.code = code;
    }
}

export interface KeysetRead<T> {
    rows: T[];
    /** Rows exist past `cap`: `rows` holds exactly `cap` of them. */
    saturated: boolean;
}

export interface KeysetReadSpec<T, K> {
    /** Names the rows in a failure and the logs: a table and a purpose, never a value. */
    what: string;
    /** The most rows the read may hold. */
    cap: number;
    /** The row's position in the order (its unique key last). Null refuses the read. */
    keyOf: (row: T) => K | null;
    /** Negative when `a` comes before `b` in the read's order. */
    compare: (a: K, b: K) => number;
    /**
     * One page: the rows strictly after `after` (all of them when null) in the order, at most
     * `size`, with `{ count: 'exact' }` on the select when `withCount`. The SAME filters every call.
     */
    page: (after: K | null, size: number, withCount: boolean) => PromiseLike<KeysetPageAnswer<T>>;
    /** Rows per page, at most KEYSET_PAGE_SIZE (tests shrink it). */
    pageSize?: number;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** Up to `cap` rows of a keyset-ordered read, and whether more exist. Throws KeysetReadFailed. */
export async function readKeyset<T, K>(spec: KeysetReadSpec<T, K>): Promise<KeysetRead<T>> {
    const cap = Math.max(0, Math.floor(spec.cap));
    const pageSize = Math.max(1, Math.min(Math.floor(spec.pageSize ?? KEYSET_PAGE_SIZE), KEYSET_PAGE_SIZE));
    const rows: T[] = [];
    let after: K | null = null;
    let total: number | null = null;
    let pages = 0;

    /** One page after the cursor, the cursor moved to its last row; its rows in order. */
    const readPage = async (size: number, withCount: boolean): Promise<{ page: T[]; count: number | null }> => {
        const res = await spec.page(after, size, withCount);
        pages++;
        if (res.error) throw new KeysetReadFailed(spec.what, res.error.code ?? 'error');
        const page = (res.data ?? []).slice(0, size);
        for (const row of page) {
            const key = spec.keyOf(row);
            if (key === null) throw new KeysetReadFailed(spec.what, 'row_without_key');
            if (after !== null && spec.compare(after, key) >= 0) throw new KeysetReadFailed(spec.what, 'out_of_order');
            after = key;
        }
        return { page, count: withCount && isCount(res.count) ? res.count : null };
    };

    while (rows.length < cap) {
        const first = pages === 0;
        const { page, count } = await readPage(Math.min(pageSize, cap - rows.length), first);
        if (first) total = count;
        if (page.length === 0) break;
        rows.push(...page);
        if (first && total !== null && rows.length >= total) break;
    }

    let saturated = false;
    if (rows.length >= cap) {
        if (total !== null && pages === 1) saturated = total > cap;
        else saturated = (await readPage(1, false)).page.length > 0;
    }
    return { rows, saturated };
}

/**
 * Whether the FIRST page of a listing that otherwise reads on to an EMPTY page holds the whole set, so the empty page is not
 * read (16.0.6 perf, the sweeps' keyset listings). That page asked `{ count: 'exact' }` beside its rows: it is whole only when
 * the count is a whole number equal to the rows it answered (one statement, so one snapshot). A missing or invalid count, fewer
 * rows (a server max-rows trimmed the page) or more rows than the count is not the end: the listing reads on to an empty page,
 * as before. Only ever the first page: a row inserted between two pages lands anywhere in a keyset's order, so a later page's
 * total says nothing (tests/keysetReadInserts.test.ts), and a short page is never the end.
 */
export function firstPageWhole(rows: number, count: unknown): boolean {
    return isCount(count) && rows === count;
}

/** Ascending order on a numeric or string key (a uuid compares as its lower-case text). */
export const ascending = <K extends number | string>(a: K, b: K): number => (a < b ? -1 : a > b ? 1 : 0);

/** Descending order on a numeric or string key. */
export const descending = <K extends number | string>(a: K, b: K): number => ascending(b, a);

/** The row's `id` when it is a usable key (a finite number or a non-empty string), else null. */
export function idKey<K extends number | string>(row: { id?: unknown }): K | null {
    const id = row.id;
    if (typeof id === 'number' && Number.isFinite(id)) return id as K;
    if (typeof id === 'string' && id.length > 0) return id as K;
    return null;
}

// The server's door to the exact reader (the Government clock's tallies and counts).
//
// PostgREST's max-rows (1000 by default, settable lower) trims a response below whatever a query
// asked for WITHOUT an error. A vote tally, a ballot count or a holder list read with a plain
// `.select()` is therefore silently wrong past the cap — and an election decided on a trimmed read
// is a wrong result, not a slow one. Every list the clock counts is read with `readExactly` (a head
// count, pages checked against it, a recount after a multi-page read), and every count it needs is
// `countExactly` (a head count: exact, never trimmed). `.in()` lists go through `chunksOf` (≤ 100 ids
// per URL).
//
// ONE implementation: lib/db/uplift/reads.ts `exactReader`. It lives there because an uplift step
// may reach nothing else under lib/db/ (tests/upliftRegistryParity.test.ts walks the steps' imports);
// this module only gives it the server's error class. The messages name the rows ("the election's
// ballots"), never a database error — the cause rides on `cause` for the structured log.

import { exactReader, chunksOf, IN_LIST_CHUNK, READ_PAGE_SIZE, type ExactReader, type ExactReadProblem } from './uplift/reads.js';
import { KEYSET_PAGE_SIZE } from './keysetRead.js';

export { chunksOf, IN_LIST_CHUNK, READ_PAGE_SIZE };
export type { ExactReadProblem };

/**
 * Whether one `.in()` chunk's answer was cut. A chunk holding a row for every id it asked about is whole; a short one is
 * checked against a head count of the same filters, since a server max-rows under the chunk trims it with no error and an
 * id that did not come back would read as "not there". Cut when the count says rows are missing, or the count failed.
 */
export async function chunkCut(
    rows: readonly unknown[] | null | undefined,
    asked: number,
    countSame: () => PromiseLike<{ count: number | null; error: unknown }>,
): Promise<boolean> {
    const got = rows?.length ?? 0;
    if (got >= asked) return false;
    const { count, error } = await countSame();
    return Boolean(error) || typeof count !== 'number' || got < count;
}

/** An exact read could not be completed. Nothing was decided on it. */
export class ExactReadError extends Error {
    readonly problem: ExactReadProblem['kind'];
    constructor(message: string, problem: ExactReadProblem['kind'], options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'ExactReadError';
        this.problem = problem;
    }
}

function serverError(problem: ExactReadProblem): ExactReadError {
    switch (problem.kind) {
        case 'over_cap':
            return new ExactReadError(`${problem.what}: ${problem.rows} rows, more than the ${problem.cap} this read allows`, problem.kind);
        case 'count_failed':
            return new ExactReadError(`could not count ${problem.what}`, problem.kind, { cause: problem.cause });
        case 'read_failed':
            return new ExactReadError(`could not read ${problem.what}`, problem.kind, { cause: problem.cause });
        case 'changed':
            return new ExactReadError(`read ${problem.read} of ${problem.rows} rows of ${problem.what}; the rows changed while they were read`, problem.kind);
    }
}

const server = exactReader(serverError);

/**
 * readExactly by a keyset: every row the query matches, or an ExactReadError. `page(after, take)` is one whole query in a TOTAL
 * order (a unique key last), strictly past `after` (the last row read; null for the first page), at most `take` rows
 * (KEYSET_PAGE_SIZE: a page the server cuts lower is continued, never the end). The FIRST page carries the exact count of every
 * row the filters match (`select(cols, { count: 'exact' })`), so a list one page holds is one statement, its count and its rows
 * the same snapshot, and one over the cap is refused there. Nothing is skipped by OFFSET: a page costs what it answers however
 * deep it is. `recount` (a head count of the same filters) is asked when it took more than one page, as readExactly asks: rows
 * added or removed while it was read are `changed`, and so is a row answered twice (`keyOf`: its unique key, for an order
 * that can move under the read). lib/db/keysetRead.ts readKeyset is the looser reader: a list that may grow while it is read.
 */
export async function readExactlyAfter<T>(
    what: string,
    cap: number,
    keyOf: (row: T) => string | number,
    page: (after: T | null, take: number) => PromiseLike<{ data: unknown; error: unknown; count?: number | null }>,
    recount: () => PromiseLike<{ count: number | null; error: unknown }>,
): Promise<T[]> {
    const first = await page(null, KEYSET_PAGE_SIZE);
    if (first.error) throw serverError({ kind: 'read_failed', what, cause: first.error });
    const n = first.count;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw serverError({ kind: 'count_failed', what });
    if (n > cap) throw serverError({ kind: 'over_cap', what, rows: n, cap });
    const list = Array.isArray(first.data) ? [...(first.data as T[])] : [];
    let pages = 1;
    while (list.length < n && list.length > 0) {
        const read = await page(list[list.length - 1], Math.min(KEYSET_PAGE_SIZE, n - list.length));
        if (read.error) throw serverError({ kind: 'read_failed', what, cause: read.error });
        const got = Array.isArray(read.data) ? (read.data as T[]) : [];
        pages++;
        // Empty before the count: rows went away mid-read (the check below says so).
        if (got.length === 0) break;
        list.push(...got);
    }
    if (list.length !== n || new Set(list.map(keyOf)).size !== n || (pages > 1 && await countExactly(what, recount) !== n)) {
        throw serverError({ kind: 'changed', what, read: list.length, rows: n });
    }
    return list;
}

/**
 * Every row the query matches, or an ExactReadError — never a silent part. `count` and `page` apply
 * the SAME filters; `page(from, to)` adds a TOTAL order (a unique key last) and `.range(from, to)`.
 * `cap` refuses a read larger than the caller meant to hold in memory.
 */
export const readExactly: ExactReader['readExactly'] = server.readExactly;

/** An exact head count (`select('id', { count: 'exact', head: true })`), or an ExactReadError. */
export const countExactly: ExactReader['countExactly'] = server.countExactly;

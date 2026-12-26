// How an uplift step reads a list it will count; EXACTLY, or not at all.
//
// A step's counts are frozen into a release notice for good, so an undercount is not a rounding
// error — it is a false sentence in every admin's briefing that no re-run corrects. Two things
// shorten a read without an error: the step's own cap, and the server's row cap (PostgREST
// max-rows — Supabase's "Max rows", 1000 by default and settable lower), which silently trims a
// response below whatever the query asked for. So every list read a step counts goes through
// `readExactly`: a HEAD count first (exact, and never trimmed by max-rows), a refusal above the
// cap, then the rows in PAGES of at most READ_PAGE_SIZE by offset (the runner's org listing pages
// around max-rows the same way). A page the server shortened is not the end — the count is. The
// rows must come to exactly that count, and a read that took more than one page is counted again
// at the end (a row added or removed mid-read shifts the offsets); anything else means the rows
// changed while they were read, and the step fails (UpliftStepError, in the report) so a re-run
// reads again.
//
// The same discipline is what the Government clock counts ballots and votes with, so the reader
// itself is `exactReader(fail)` — one implementation, two ways of saying what went wrong. This
// file keeps the uplift's words (UpliftStepError); lib/db/exactReads.ts is the server's door to
// the same reader with its own error class. The implementation stays HERE, not there, because a
// step may reach nothing under lib/db/ outside lib/db/uplift/ (the import-closure walk in
// tests/upliftRegistryParity.test.ts) — a re-export from lib/db/exactReads.ts would put that file
// in every step's run-time closure.
//
// Pure: the queries are handed in as closures over the guarded handle, so this module imports
// nothing but the uplift's own types (a step may import it — tests/upliftRegistryParity.test.ts).

import { UpliftStepError } from './types.js';

type CountQuery = PromiseLike<{ count: number | null; error: unknown }>;
type RowsQuery = PromiseLike<{ data: unknown; error: unknown }>;

/** The most rows one page asks for: well under PostgREST's default max-rows (1000). */
export const READ_PAGE_SIZE = 500;

/** Why an exact read gave up. The caller turns it into its own error (and its own words). */
export type ExactReadProblem =
    | { kind: 'over_cap'; what: string; rows: number; cap: number }
    | { kind: 'count_failed'; what: string; cause?: unknown }
    | { kind: 'read_failed'; what: string; cause?: unknown }
    | { kind: 'changed'; what: string; read: number; rows: number };

export interface ExactReader {
    /**
     * Every row the query matches, or a throw — never a silent part. `count` and `page` must apply
     * the SAME filters; `page(from, to)` adds a TOTAL order (a unique key last) and `.range(from, to)`.
     * `what` names the rows in the refusal, in words an operator can act on, never a database message.
     */
    readExactly<T>(what: string, cap: number, count: () => CountQuery, page: (from: number, to: number) => RowsQuery): Promise<T[]>;
    /** An exact head count, or a throw. */
    countExactly(what: string, count: () => CountQuery): Promise<number>;
}

/** The reader, failing through `fail`. */
export function exactReader(fail: (problem: ExactReadProblem) => Error): ExactReader {
    const countExactly = async (what: string, count: () => CountQuery): Promise<number> => {
        const counted = await count();
        if (counted.error) throw fail({ kind: 'count_failed', what, cause: counted.error });
        const n = counted.count;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw fail({ kind: 'count_failed', what });
        return n;
    };

    const readExactly = async <T>(
        what: string,
        cap: number,
        count: () => CountQuery,
        page: (from: number, to: number) => RowsQuery,
    ): Promise<T[]> => {
        const n = await countExactly(what, count);
        if (n > cap) throw fail({ kind: 'over_cap', what, rows: n, cap });
        if (n === 0) return [];
        const list: T[] = [];
        let pages = 0;
        while (list.length < n) {
            const from = list.length;
            const read = await page(from, Math.min(from + READ_PAGE_SIZE, n) - 1);
            if (read.error) throw fail({ kind: 'read_failed', what, cause: read.error });
            const got = Array.isArray(read.data) ? (read.data as T[]) : [];
            pages++;
            // Empty before the count: rows went away mid-read (the check below says so).
            if (got.length === 0) break;
            list.push(...got);
        }
        if (list.length !== n || (pages > 1 && await countExactly(what, count) !== n)) {
            throw fail({ kind: 'changed', what, read: list.length, rows: n });
        }
        return list;
    };

    return { readExactly, countExactly };
}

/** The uplift's words for each problem (the report prints them; tests pin them). */
function upliftError(problem: ExactReadProblem): UpliftStepError {
    switch (problem.kind) {
        case 'over_cap':
            return new UpliftStepError(`${problem.what}: ${problem.rows} rows, more than the ${problem.cap} this step reads — nothing was counted; raise the cap deliberately`);
        case 'count_failed':
            return problem.cause === undefined
                ? new UpliftStepError(`could not count ${problem.what}`)
                : new UpliftStepError(`could not count ${problem.what}`, { cause: problem.cause });
        case 'read_failed':
            return new UpliftStepError(`could not read ${problem.what}`, { cause: problem.cause });
        case 'changed':
            return new UpliftStepError(`read ${problem.read} of ${problem.rows} rows of ${problem.what} — the rows changed while they were read; nothing was counted, re-run`);
    }
}

const uplift = exactReader(upliftError);

/** An uplift step's exact list read (UpliftStepError on any failure). See `ExactReader.readExactly`. */
export const readExactly: ExactReader['readExactly'] = uplift.readExactly;

/** An uplift step's exact head count (UpliftStepError on any failure). */
export const countExactly: ExactReader['countExactly'] = uplift.countExactly;

/** `.in()` lists are sent in the URL: chunk them so one read never carries thousands of ids. */
export const IN_LIST_CHUNK = 100;

/** `xs` in consecutive chunks of at most `size` (none for an empty list — skip `.in([])`). */
export function chunksOf<T>(xs: readonly T[], size: number = IN_LIST_CHUNK): T[][] {
    const step = Math.max(1, Math.floor(size));
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += step) out.push(xs.slice(i, i + step));
    return out;
}

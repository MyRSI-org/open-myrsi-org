// the operator's game catalogues: what a delete, a page and a repair count. A count or a read that failed is thrown in
// words, never taken as 0 or as none.
import { handleSupabaseError } from './common.js';
import { ascending, idKey, readKeyset, type KeysetPageAnswer } from './keysetRead.js';

type HeadCount = PromiseLike<{ count: number | null; error: unknown }>;

/** A head count's number. An error, or an answer with no number (a head read of a missing table is one), throws `words`. */
export async function checkedCount(query: HeadCount, words: string): Promise<number> {
    const { count, error } = await query;
    handleSupabaseError({ error, message: words });
    if (typeof count !== 'number') throw new Error(words);
    return count;
}

/** Rows naming a page's entries, read together. Past it each entry is counted on its own. */
const USES_READ_MAX = 5_000;
const COUNTS_AT_ONCE = 10;

export interface UsesRead<T> {
    /** Names the rows in the logs: a table and a purpose. */
    what: string;
    /** What the operator is told when they could not be counted. */
    words: string;
    /** The catalogue entries on the page. */
    ids: readonly number[];
    /** The entry a row names. */
    entryOf: (row: T) => number | null;
    /** One page of the rows naming any of `ids`, in id order after `after`. */
    page: (after: number | null, size: number, withCount: boolean) => PromiseLike<KeysetPageAnswer<T>>;
    /** The exact head count of the rows naming one entry. */
    countOne: (id: number) => HeadCount;
}

/** How many rows name each entry of a page: exact, or it throws. An entry no row names is absent. */
export async function usesByEntry<T extends { id: number }>(spec: UsesRead<T>): Promise<Map<number, number>> {
    const uses = new Map<number, number>();
    if (spec.ids.length === 0) return uses;
    let read;
    try {
        read = await readKeyset<T, number>({ what: spec.what, cap: USES_READ_MAX, keyOf: (r) => idKey<number>(r), compare: ascending, page: spec.page });
    } catch (error) {
        handleSupabaseError({ error, message: spec.words });
        throw error;
    }
    if (!read.saturated) {
        for (const row of read.rows) {
            const entry = spec.entryOf(row);
            if (entry !== null) uses.set(entry, (uses.get(entry) ?? 0) + 1);
        }
        return uses;
    }
    for (let i = 0; i < spec.ids.length; i += COUNTS_AT_ONCE) {
        await Promise.all(spec.ids.slice(i, i + COUNTS_AT_ONCE).map(async (id) => { uses.set(id, await checkedCount(spec.countOne(id), spec.words)); }));
    }
    return uses;
}

/** The most rows of one catalogue its duplicate check reads. */
const CATALOGUE_READ_MAX = 100_000;

/** Every row of a catalogue, for its duplicate check. A failed read, or more rows than it reads, throws: none found is said only of a whole read. */
export async function wholeCatalogue<T extends { id: number }>(
    what: string,
    page: (after: number | null, size: number, withCount: boolean) => PromiseLike<KeysetPageAnswer<T>>,
): Promise<T[]> {
    let read;
    try {
        read = await readKeyset<T, number>({ what, cap: CATALOGUE_READ_MAX, keyOf: (r) => idKey<number>(r), compare: ascending, page });
    } catch (error) {
        handleSupabaseError({ error, message: "Couldn't read the whole catalogue, so duplicates were not checked. Try again." });
        throw error;
    }
    if (read.saturated) throw new Error(`The catalogue holds more than ${CATALOGUE_READ_MAX.toLocaleString('en-US')} entries, so duplicates were not checked.`);
    return read.rows;
}

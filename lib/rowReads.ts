import { pruneStampMap, stampKey } from './stampMap.js';

/**
 * One order for every read that lands rows in a slice, whether it reads one row by its id or the whole list. A read claims its
 * place when it STARTS (`begin`) and asks at landing: of two reads that cover the same row, the one that started later stands.
 *
 * Why the start, and not a row's `updatedAt`: most rows never bump theirs (an operation never does), and a whole list replaces the
 * array without comparing anything, so a list already out when an act settles on its row would put the row back for good.
 *
 * Why not lib/genGuard.ts: a generation orders one subset's lists against each other and DROPS the loser. A row read must not drop
 * a list (the other rows it carries are a recovery read), so the list lands and only the rows read since stand. A subset's list and
 * the boot, which no generation orders, are ordered here: the one that started later stands whole.
 *
 * Pure, so it is tested without a provider.
 */
export interface RowReads {
    /** Claim the next place. Call immediately before the request. */
    begin(): number;
    /** May a by-id read of this row land (or remove) it? False once a read that started later, and covers the row, has landed. */
    landRow(table: string, id: string | number, read: number): boolean;
    /** An act on this row was answered: no read that started before the answer lands over the row any more. */
    answered(table: string, id: string | number): void;
    /** This by-id read was refused by an answer alone: nothing that covers the row and started after it has landed, so the row is still to be read. */
    owed(table: string, id: string | number, read: number): boolean;
    /**
     * A whole list lands. Null when nothing was read by id since it started: it lands as it came. 'overtaken' when a list that
     * started after it has landed: none of it does. Otherwise what to write instead, from the rows `held` at the landing: each row
     * read since stands as it is held, stays gone where it is no longer held, and is kept where the list does not carry it.
     */
    landList(table: string, ids: readonly string[], read: number): (<T extends { id?: unknown }>(held: readonly T[], list: readonly T[]) => T[]) | 'overtaken' | null;
}

/** Rows remembered per table; the oldest are forgotten first. */
const MAX_ROWS = 500;

export function createRowReads(): RowReads {
    let last = 0;
    const rows = new Map<string, Map<string, number>>();
    const answers = new Map<string, Map<string, number>>();
    const lists = new Map<string, { read: number; ids: ReadonlySet<string> }>();
    const begin = () => (last += 1);
    const stamp = (stamps: Map<string, Map<string, number>>, table: string, key: string, read: number) => {
        const of = stamps.get(table) ?? new Map<string, number>();
        stampKey(of, key, read);
        pruneStampMap(of, Infinity, MAX_ROWS, read);
        stamps.set(table, of);
    };
    // A read that started after this one and covers the row has landed: by its id, or a list that carried it (a row outside the
    // list's window is the by-id read's alone).
    const overtaken = (table: string, key: string, read: number): boolean => {
        const list = lists.get(table);
        return (rows.get(table)?.get(key) ?? 0) > read || (!!list && list.read > read && list.ids.has(key));
    };
    const answeredSince = (table: string, key: string, read: number): boolean => (answers.get(table)?.get(key) ?? 0) > read;
    return {
        begin,
        landRow(table, id, read) {
            const key = String(id);
            if (answeredSince(table, key, read) || overtaken(table, key, read)) return false;
            stamp(rows, table, key, read);
            return true;
        },
        answered(table, id) { stamp(answers, table, String(id), begin()); },
        owed(table, id, read) { return answeredSince(table, String(id), read) && !overtaken(table, String(id), read); },
        landList(table, ids, read) {
            if ((lists.get(table)?.read ?? 0) > read) return 'overtaken';
            const since = new Set<string>();
            for (const stamps of [rows, answers]) for (const [id, at] of stamps.get(table) ?? []) if (at > read) since.add(id);
            // The rows it lands, and only those: one it leaves standing for an answer that came after it began it does not cover.
            lists.set(table, { read, ids: new Set(ids.filter((id) => !since.has(id))) });
            if (since.size === 0) return null;
            return (held, list) => {
                const standing = new Map(held.filter((r) => since.has(String(r.id))).map((r) => [String(r.id), r] as const));
                const listed = new Set(list.map((r) => String(r.id)));
                return [
                    ...[...standing].filter(([id]) => !listed.has(id)).map(([, r]) => r),
                    ...list.flatMap((r) => {
                        const id = String(r.id);
                        if (!since.has(id)) return [r];
                        const row = standing.get(id);
                        return row ? [row] : [];
                    }),
                ];
            };
        },
    };
}

// A page of readable rows only. Shared by the People Ops lists and searches and by the Operations Past read
// (lib/db/opsPast.ts). This module imports nothing.

/** How many windows a readable-only page reads before it answers with what it has. */
export const READABLE_SCAN_ROUNDS = 4;

/**
 * A page of readable rows only: every list but the unfaceted register, and every search. Windows are read in the list's
 * own order and projected; a withheld row (or one not seen at all) is left out and nothing counts it, so such a page
 * carries no meta. The page fills to `limit`, and `next` is set only when a further READABLE row exists past the last one
 * shown (it peeks for one: `peek`, never sent), so neither the rows, the cursor nor its absence says whether a withheld
 * row matched a facet or a search; the cursor is always a row the viewer was shown. Bounded: past `rounds` windows
 * without an answer the page is `unsure` and carries no cursor, since the only position past the rows shown would be a
 * row the viewer may not see (and a cursor at the last row shown would read the same withheld windows again). The bound
 * is met when fewer than `limit + 1` readable rows lie in those windows, however the withheld ones are spread; such a
 * page's rows are every readable row the windows held, so with the windows' size they say how many there were withheld
 * (each caller's contract names it).
 *
 * `window` is how many rows each round reads (at least `limit + 1`, the default): a list whose withheld rows can run long
 * reads wider windows, so the bound is met later. A window's size never depends on what it holds. `slice` projects each
 * window a part at a time, the first `slice` rows and then twice as many each time, and stops once the page and its peek
 * are found (absent: the whole window at once); the answer is the same, only fewer rows are projected.
 */
export async function readReadableOnly<S, E extends { withheld: boolean }, C>(o: {
    limit: number;
    after: C | null;
    /** Up to `take` rows in the list's order, strictly after `after`. */
    read: (after: C | null, take: number) => Promise<S[]>;
    /** Each row's entry, aligned with `rows` (null: not shown at all). */
    project: (rows: S[]) => Promise<Array<E | null>>;
    cursorOf: (row: S) => C;
    rounds?: number;
    window?: number;
    slice?: number;
}): Promise<{ rows: E[]; next: C | null; unsure: boolean; peek: C | null }> {
    const take = Math.max(o.limit + 1, o.window ?? 0);
    const rows: E[] = [];
    let lastShown: C | null = null;
    let from = o.after;
    // The next part's size when windows are projected in parts; it keeps growing across windows.
    let part = o.slice === undefined ? undefined : Math.max(1, Math.floor(o.slice));
    for (let round = 0; round < (o.rounds ?? READABLE_SCAN_ROUNDS); round++) {
        const window = await o.read(from, take);
        for (let at = 0; at < window.length;) {
            const n = part ?? window.length;
            const some = window.slice(at, at + n);
            const projected = await o.project(some);
            for (let i = 0; i < some.length; i++) {
                const entry = projected[i];
                if (!entry || entry.withheld) continue;
                // A further readable row past the page: only now is there more.
                if (rows.length >= o.limit) return { rows, next: lastShown, unsure: false, peek: o.cursorOf(some[i]) };
                rows.push(entry);
                lastShown = o.cursorOf(some[i]);
            }
            at += some.length;
            if (part !== undefined) part = n * 2;
        }
        if (window.length < take) return { rows, next: null, unsure: false, peek: null };
        from = o.cursorOf(window[window.length - 1]);
    }
    return { rows, next: null, unsure: true, peek: null };
}

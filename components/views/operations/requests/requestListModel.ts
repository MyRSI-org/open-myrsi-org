/**
 * The request list's page hold. Pure, so the rule is tested on its own as well as through the view.
 *
 * Page 1 is live: a request someone files lands at its top and every realtime patch shows in place. A LATER page holds
 * still, as the Finances ledger's does: the rows the reader paged to keep their places (each drawn from its live copy,
 * so a status that moved still shows), nothing new is slotted in above them, and the view offers one quiet line back to
 * page 1 instead. Rows OLDER than the held list's last row are the older pages the reader asked for since (Older past
 * the window): they join at the end, which is where the reader is going. A live row NEWER than the held list's first row
 * is a request filed since ("New requests arrived."); one that sorts inside the held list moved into it (a state it
 * reached since), so the list only says it has changed. A held row that is gone from the live list (a
 * request deleted, an older page dropped when the window moved) keeps the copy the reader saw until they go back, so the
 * page never shifts under them; the line says the list has changed.
 */

export interface ListRow {
    id: string;
    createdAt: string;
}

export interface HeldList<R extends ListRow> {
    /** The filters the list was held under (the view's reset key) and the page size: either changing lets it go. */
    key: string;
    size: number;
    ids: readonly string[];
    /** Each held row as it was when held: drawn only for a row the live list no longer has. */
    copies: ReadonlyMap<string, R>;
    /** The held list's first row: only a live row that sorts before it was filed since the list was held. */
    head: R | null;
    /** The held list's last row: a live row that sorts after it is an older page read since, not an arrival. */
    tail: R | null;
}

export interface HeldView<R extends ListRow> {
    rows: R[];
    /** Live rows newer than the held list that match the filters: requests filed since it was held. */
    arrived: number;
    /** Something on the held list moved since it was held (an arrival, or a held row that no longer matches). */
    changed: boolean;
}

/** Hold the list as it stands: the rows in their order, a copy of each, and the first and last of them. */
export function holdList<R extends ListRow>(rows: readonly R[], key: string, size: number): HeldList<R> {
    return {
        key,
        size,
        ids: rows.map((r) => r.id),
        copies: new Map(rows.map((r) => [r.id, r])),
        head: rows.length > 0 ? rows[0] : null,
        tail: rows.length > 0 ? rows[rows.length - 1] : null,
    };
}

/**
 * The held list as drawn now. `visible` is the live list under the same filters, `live` every loaded row by id, and
 * `order` the list's total order (negative: a before b).
 */
export function heldView<R extends ListRow>(
    held: HeldList<R>,
    visible: readonly R[],
    live: ReadonlyMap<string, R>,
    order: (a: R, b: R) => number,
): HeldView<R> {
    const heldIds = new Set(held.ids);
    const rows: R[] = [];
    for (const id of held.ids) {
        const r = live.get(id) ?? held.copies.get(id);
        if (r) rows.push(r);
    }
    let arrived = 0;
    let movedIn = 0;
    const appended: R[] = [];
    for (const r of visible) {
        if (heldIds.has(r.id)) continue;
        if (held.tail !== null && order(r, held.tail) > 0) appended.push(r);
        else if (held.head === null || order(r, held.head) < 0) arrived += 1;
        else movedIn += 1;
    }
    const shown = new Set(visible.map((r) => r.id));
    const departed = held.ids.some((id) => !shown.has(id));
    return { rows: appended.length > 0 ? [...rows, ...appended.sort(order)] : rows, arrived, changed: arrived > 0 || movedIn > 0 || departed };
}

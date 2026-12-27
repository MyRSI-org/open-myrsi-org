/**
 * Shared primitives for the batched reorder handlers.
 *
 * ONE batched action per entity rather than N per-item nudges. A per-item
 * `update {sortOrder}` costs the guard round-trips EACH time N per drag, is
 * non-atomic so a failure mid-sequence leaves duplicate or holed sort_orders,
 * cannot express "here is the whole intended order", and fires N broadcasts.
 *
 * These lived in lib/db/academy.ts, which was the only handler that validated its
 * ordered list at all. The fleet and government reorders took a client array
 * straight off the wire — no shape check, no length cap, no duplicate check — and
 * fanned one concurrent UPDATE per element into the 50-connection undici pool that
 * every tenant shares (lib/supabaseServer.ts). Promoted here rather than copied a
 * fourth time.
 *
 * Deliberately imports nothing from ./common.js: pure, so a test can import it
 * without stubbing the supabase client — the same reason lib/db/assertIds.ts gives
 * for living in its own module.
 */

/** Default bound. Comfortable for branches, positions and fleet groups, which sit in the tens. */
export const MAX_REORDER = 200;

/**
 * Validate a client-supplied ordered id list. REJECTS rather than repairs:
 *  - over the cap it throws instead of slicing. Truncating a reorder array silently
 *    corrupts the very order it was asked to write (unlike the bulk-withdraw slice,
 *    where dropping ids just withdraws fewer people).
 *  - duplicates throw instead of being deduped: a deduped list is not the order the
 *    caller asked for, and quietly writing a different one is worse than refusing.
 *
 * `max` is a parameter because one caller genuinely needs a bigger bound:
 * fleet_group_ships. The client sends a group's FULL assignment list on every ship
 * drag, and the read side already tolerates a group holding GROUP_ASSIGNMENT_LIMIT
 * rows — so a 200 bound there would refuse a legitimate reorder in a large org.
 *
 * This is also why `assertIdArray` was NOT the right primitive to reuse here, as
 * the review suggested: it permits duplicates and numeric strings, and both corrupt
 * a reorder rather than merely shortening it.
 */
/**
 * What a refusal names. A string is an internal caller's own function name (`reorderModules`): its words lead with it and stay
 * opaque to a caller on purpose (lib/errors.ts isOpaqueServerError). An `OrderNoun` is a screen's list (Console > Structure's
 * ranks and units), whose refusal is plain words the caller reads: a label then a colon (`Ranks: ...`) would read as one of our
 * names and answer the generic words.
 */
export interface OrderNoun { one: string; many: string }

function orderRefusal(label: string | OrderNoun, fault: 'missing' | 'tooMany' | 'notId' | 'duplicate', max: number): string {
    if (typeof label === 'string') {
        switch (fault) {
            case 'missing': return `${label}: an ordered list of ids is required.`;
            case 'tooMany': return `${label}: cannot reorder more than ${max} items at once.`;
            case 'notId': return `${label}: the ordered list contained something that is not an id.`;
            case 'duplicate': return `${label}: the ordered list contained duplicates.`;
        }
    }
    switch (fault) {
        case 'missing': return `The new order of ${label.many} is missing.`;
        case 'tooMany': return `At most ${max} ${label.many} can be reordered at once.`;
        case 'notId': return `The new order holds something that is not a ${label.one}.`;
        case 'duplicate': return `The new order names a ${label.one} twice.`;
    }
}

export function normalizeOrder(raw: unknown, label: string | OrderNoun, max: number = MAX_REORDER): number[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new Error(orderRefusal(label, 'missing', max));
    if (raw.length > max) throw new Error(orderRefusal(label, 'tooMany', max));
    const ids = raw.filter((n): n is number => Number.isSafeInteger(n) && (n as number) > 0);
    if (ids.length !== raw.length) throw new Error(orderRefusal(label, 'notId', max));
    if (new Set(ids).size !== ids.length) throw new Error(orderRefusal(label, 'duplicate', max));
    return ids;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** No real sort_order approaches this; it exists so the column cannot be handed junk. */
export const MAX_SORT_ORDER = 100_000;

/**
 * The TREE variant of normalizeOrder: `{ id, sortOrder }` pairs, uuid ids.
 *
 * Why not just reuse normalizeOrder and derive sort_order from the index, as every
 * flat-list caller does? Because wiki pages are a tree and the client sends only the
 * SIBLINGS WHOSE POSITION CHANGED (components/views/wiki/WikiPageTree.tsx) — a
 * partial slice of one parent's children. Its index in that slice is not its position
 * among its siblings, so deriving the order server-side would scramble exactly the
 * rows it was asked to fix. The pair carries the position because here the position
 * genuinely is the caller's to state.
 *
 * Everything else is normalizeOrder's doctrine unchanged, and for its reasons: over
 * the cap it THROWS rather than slicing, and duplicate ids throw rather than being
 * deduped — silently writing a different order than the one requested is worse than
 * refusing to write one.
 */
export function normalizeSortOrderPairs(
    raw: unknown,
    label: string,
    max: number = MAX_REORDER,
): Array<{ id: string; sortOrder: number }> {
    if (!Array.isArray(raw) || raw.length === 0) throw new Error(`${label}: an ordered list of pages is required.`);
    if (raw.length > max) throw new Error(`${label}: cannot reorder more than ${max} items at once.`);
    const out = raw.map((entry) => {
        const e = entry as { id?: unknown; sortOrder?: unknown } | null;
        if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !UUID_RE.test(e.id)) {
            throw new Error(`${label}: the ordered list contained something that is not a page id.`);
        }
        if (!Number.isInteger(e.sortOrder) || (e.sortOrder as number) < 0 || (e.sortOrder as number) > MAX_SORT_ORDER) {
            throw new Error(`${label}: every entry needs a whole sort order between 0 and ${MAX_SORT_ORDER}.`);
        }
        return { id: e.id, sortOrder: e.sortOrder as number };
    });
    if (new Set(out.map(o => o.id)).size !== out.length) throw new Error(`${label}: the ordered list contained duplicates.`);
    return out;
}

/**
 * How many of a reorder's per-row UPDATEs may be in flight at once.
 *
 * The cap above bounds the WORK; this bounds the CONCURRENCY, and they are not the
 * same hazard. An unbounded `Promise.all` over N ids puts N simultaneous requests
 * into a connection pool shared by every tenant on the process, so one member
 * dragging a ship could stall other orgs' reads. Eight keeps a drag responsive
 * while leaving the pool room to breathe.
 */
export const REORDER_CONCURRENCY = 8;

/**
 * Run `fn` over `items` with at most `limit` in flight, preserving index alignment.
 *
 * `fn` receives the ABSOLUTE index, because every caller derives sort_order from it
 * — passing the within-chunk index would restart the ordering at each chunk.
 *
 * Returns PromiseLike, not Promise: a PostgREST query builder is a thenable without
 * .catch/.finally, so every caller here would otherwise need an await or a wrapper.
 */
export async function runChunked<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T, index: number) => PromiseLike<R>,
): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < items.length; i += limit) {
        const chunk = items.slice(i, i + limit);
        out.push(...await Promise.all(chunk.map((item, j) => fn(item, i + j))));
    }
    return out;
}

import { useCallback, useMemo, useState } from 'react';
import { usePagedRows, type PagedRows } from '../../shared/ui';

/**
 * The Operations lists on the kit filter bar and page footer: the A tab's roster, the ops log, the HUD's What changed,
 * the wall's readiness, the debrief's Who flew and payouts, and the centre's lanes. One threshold for all of them, so a
 * reader meets the bar at the same length everywhere.
 */

/** Past this many rows a list wears its filter bar (a filter set from elsewhere keeps it, however short the list). */
export const OPS_BAR_AT = 6;
/** Past this many rows the bar offers a search (a search typed keeps it). */
export const OPS_SEARCH_AT = 12;
/** A glance (the HUD's What changed, the rail's Who flew) shows this many before "All N" opens the paged list. */
export const OPS_GLANCE = 6;

/**
 * A heading found by its id, as the Pager's focus target: a section card owns its heading, so the list points at it
 * rather than drawing a second one.
 */
export function useHeadingRef(id: string): { readonly current: HTMLElement | null } {
    return useMemo(() => ({
        get current(): HTMLElement | null {
            return typeof document === 'undefined' ? null : document.getElementById(id);
        },
    }), [id]);
}

export interface HeldPages<S, T> extends PagedRows<T> {
    /** Rows that arrived while a later page was held (0 on page 1, which is live). */
    arrived: number;
    /** Back to page 1, live again, with what arrived. */
    showNew: () => void;
    /**
     * What the page reads: the live source on page 1, the source as it was when the reader left page 1 on a later one.
     * Counts drawn beside the list (the quick row, the bar's "N of M") read this, so one card never says two numbers.
     */
    source: S;
}

/**
 * Pages a live, newest-first list the client holds whole (the ops log): page 1 is live, and a reader who moves to a
 * later page holds the SOURCE as it was when they left page 1 (the whole log, so every count beside the list is the
 * snapshot's too), so a line arriving never moves them. What arrived since is counted (`arrived`) for a quiet "New
 * lines" return (`showNew`), as the Finances Ledger's "New entries arrived". A new filter, search or page size lets
 * go of the hold and starts again on page 1. `derive` (memoised by the caller) makes the rows from a source.
 */
export function useHeldPages<S, T extends { id: string | number }>(
    live: S,
    derive: (source: S) => readonly T[],
    size: number,
    resetKey: unknown,
): HeldPages<S, T> {
    // Boxed, so a source of any shape (null included) can be held.
    const [held, setHeld] = useState<{ source: S } | null>(null);
    const [seen, setSeen] = useState<{ key: unknown; size: number }>({ key: resetKey, size });
    const changed = !Object.is(seen.key, resetKey) || seen.size !== size;
    if (changed) {
        setSeen({ key: resetKey, size });
        setHeld(null);
    }
    const hold = changed ? null : held;
    const source = hold ? hold.source : live;
    const rows = useMemo(() => derive(source), [derive, source]);
    const liveRows = useMemo(() => (hold ? derive(live) : rows), [hold, derive, live, rows]);
    const paged = usePagedRows(rows, size, resetKey);
    const { setPage: turn } = paged;
    const setPage = useCallback((p: number) => {
        if (p <= 1) setHeld(null);
        else setHeld((h) => h ?? { source: live });
        turn(p);
    }, [live, turn]);
    const heldIds = useMemo(() => (hold ? new Set(rows.map((r) => r.id)) : null), [hold, rows]);
    const arrived = heldIds ? liveRows.reduce((n, r) => n + (heldIds.has(r.id) ? 0 : 1), 0) : 0;
    const showNew = useCallback(() => {
        setHeld(null);
        turn(1);
    }, [turn]);
    return { ...paged, setPage, arrived, showNew, source };
}

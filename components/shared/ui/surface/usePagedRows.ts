import { useCallback, useMemo, useState } from 'react';
import { PAGE_SIZES } from './filterKit';

/**
 * Pages a list the client holds whole (the roster, the fleet, stock): one slice of `size` rows at a time. A change
 * of `resetKey` (the filters, the search, the order) or of the size goes back to page 1, so a reader never lands
 * on an empty page 4 of a list that now has one. When the rows shrink under the current page it clamps to the last
 * page. Pass a primitive `resetKey` (a string of the filters), compared with Object.is.
 */
export interface PagedRows<T> {
    /** 1-based. */
    page: number;
    /** At least 1, even for no rows. */
    pages: number;
    total: number;
    rows: readonly T[];
    /** 1-based index of the first row on this page (0 when there are none) and of the last. */
    from: number;
    to: number;
    setPage: (page: number) => void;
}

export function usePagedRows<T>(rows: readonly T[], size: number, resetKey?: unknown): PagedRows<T> {
    const per = Math.max(1, Math.floor(size));
    const [page, setPageState] = useState(1);
    const [seen, setSeen] = useState<{ key: unknown; per: number }>({ key: resetKey, per });
    // React's "adjust state when a prop changes" pattern: no effect, no flash of the old page.
    const pages = Math.max(1, Math.ceil(rows.length / per));
    if (!Object.is(seen.key, resetKey) || seen.per !== per) {
        setSeen({ key: resetKey, per });
        setPageState(1);
    } else if (page > pages) {
        // The clamp is written, not only read: rows that grow back (a live update) leave the reader where they were.
        setPageState(pages);
    }
    const current = Math.min(Math.max(1, page), pages);
    const slice = useMemo(() => rows.slice((current - 1) * per, current * per), [rows, current, per]);
    const setPage = useCallback((p: number) => setPageState(Math.max(1, Math.floor(p))), []);
    return {
        page: current,
        pages,
        total: rows.length,
        rows: slice,
        from: rows.length === 0 ? 0 : (current - 1) * per + 1,
        to: Math.min(current * per, rows.length),
        setPage,
    };
}

const SIZE_STORE = 'myrsi.pageSize.v1';

/**
 * The reader's page size for one list, remembered on this device (25 by default; 25, 50 or 100). Storage can be
 * missing or refuse (a private window): every read and write is guarded and the default stands.
 */
export function usePageSize(list: string, sizes: readonly number[] = PAGE_SIZES): [number, (n: number) => void] {
    const key = `${SIZE_STORE}:${list}`;
    const [size, setSize] = useState<number>(() => {
        try {
            const n = Number(window.localStorage.getItem(key));
            return sizes.includes(n) ? n : sizes[0];
        } catch {
            return sizes[0];
        }
    });
    const choose = useCallback((n: number) => {
        if (!sizes.includes(n)) return;
        setSize(n);
        try {
            window.localStorage.setItem(key, String(n));
        } catch {
            // Not remembered on this device; the choice still holds for this visit.
        }
    }, [key, sizes]);
    return [size, choose];
}

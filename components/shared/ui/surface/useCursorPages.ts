import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMemoryOf } from '../../../../hooks/useReadMemory';
import type { RememberAsk } from '../../../../lib/readMemory';

/**
 * Pages a list the SERVER pages (the ledger, movements): it keeps the server's page and walks it with a cursor stack.
 * Older fetches the page after the held one's cursor and pushes it; Newer steps back to a page already held, with no
 * fetch, so the reader sees exactly what they saw. A change of `resetKey` (the filters) drops the stack and reads page 1
 * again; `reload()` does the same on demand (new entries arrived). A response that lands after the stack moved on (a
 * slow page under a new filter) is dropped, never shown. `refresh()` keeps a live list live: on page 1 it re-reads page
 * 1 IN PLACE (the rows stay on screen until the new page lands, so a realtime tick never flashes a skeleton); on any
 * later page it does nothing, and the caller offers its "new entries" line instead.
 *
 * `load(null)` reads the first page; `load(cursor)` the page after `cursor`. `next: null` means there is no older page.
 *
 * `ask` names the query where it is ruled in (lib/readMemory.ts): the list then opens on its last first page, `remembered`,
 * until page 1 is read. Older waits for that read (its cursor is the old page's), a later page is never remembered, and a
 * change of filter never opens on one.
 */
export interface CursorPage<R, C> {
    rows: readonly R[];
    next: C | null;
    /** The server could not tell whether an older page follows: `next` is null, and that is no end. */
    unsure?: boolean;
}

export interface CursorPages<R> {
    /** The page on screen; empty while page 1 is first loading. */
    rows: readonly R[];
    /** Every page read under this filter, newest page first, in order (an export of what the reader has paged through). */
    readRows: readonly R[];
    /** How many pages that is. */
    readPages: number;
    /** 1-based. */
    page: number;
    hasOlder: boolean;
    hasNewer: boolean;
    /** The page on screen is the last one read and the server could not tell if more follow (the Pager's `unsure`). */
    unsure: boolean;
    status: 'loading' | 'ready' | 'error';
    /**
     * `refresh(true)`'s re-read of the page on screen failed (status `error`): the rows on screen are as last read, the caller
     * says it could not read the page again, and `retry()` reads it again. Optional: only this hook sets it.
     */
    rereadFailed?: boolean;
    /** Page 1 as it was when last read, its read still out: the screen says Refreshing. */
    remembered: boolean;
    error: unknown;
    older: () => void;
    newer: () => void;
    /** Drop the stack and read page 1 again. */
    reload: () => void;
    /** Repeat the read that failed. */
    retry: () => void;
    /**
     * On page 1: re-read it in place (no skeleton). On a later page, or while an Older pressed on page 1 is out: nothing.
     * `here`: the page on screen is re-read in place whichever it is, from the cursor that led to it; the pages read after
     * it are dropped (their cursors came from its old rows). One that fails leaves the rows (`rereadFailed`); without
     * `here`, a page 1 that could not be read again is Unavailable.
     */
    refresh: (here?: boolean) => void;
}

interface Held<P> {
    key: unknown;
    pages: P[];
    index: number;
    status: 'loading' | 'ready' | 'error';
    remembered: boolean;
    error: unknown;
    /** What failed: page 1, the older page after the held one, or the page on screen read again in place. */
    failed: 'first' | 'older' | 'here' | null;
}

export function useCursorPages<R, C, X = unknown>(load: (cursor: C | null) => Promise<CursorPage<R, C> & X>, resetKey?: unknown, ask: RememberAsk | null = null): CursorPages<R> & {
    /** The page on screen as `load` gave it, with whatever else it said of that page; null until page 1 has answered. */
    current: (CursorPage<R, C> & X) | null;
} {
    const { recalled, began, kept, failed: unkept } = useMemoryOf<CursorPage<R, C> & X>(ask);
    const [held, setHeld] = useState<Held<CursorPage<R, C> & X>>(() => (recalled
        ? { key: resetKey, pages: [recalled.data], index: 0, status: 'ready', remembered: true, error: null, failed: null }
        : { key: resetKey, pages: [], index: 0, status: 'loading', remembered: false, error: null, failed: null }));
    const [nonce, setNonce] = useState(0);
    // The newest request's number; a response carrying an older one is stale and dropped.
    const gen = useRef(0);
    const loadRef = useRef(load);
    useLayoutEffect(() => { loadRef.current = load; });

    // A new filter drops the stack during render (no flash of the old rows under the new filter).
    if (!Object.is(held.key, resetKey)) {
        setHeld({ key: resetKey, pages: [], index: 0, status: 'loading', remembered: false, error: null, failed: null });
    } else if (held.remembered && recalled === null) {
        // Whose answer it was has changed (a role, a permission, a module): it leaves the screen, and the read that is out stands.
        setHeld((s) => ({ ...s, pages: [], status: 'loading', remembered: false }));
    }

    // The stack was dropped during render; an Older still out for the old filter is stale from the commit on, not only
    // from the read below (a passive effect runs after paint).
    useLayoutEffect(() => { gen.current++; }, [resetKey]);

    useEffect(() => {
        const mine = ++gen.current;
        const ticket = began();
        loadRef.current(null).then(
            (p) => {
                if (gen.current !== mine) return;
                kept(ticket, p);
                setHeld((s) => ({ ...s, pages: [p], index: 0, status: 'ready', remembered: false, error: null, failed: null }));
            },
            (e: unknown) => {
                // A read that was overtaken forgets too: what it refused is not drawn on the way back.
                unkept(ticket, e);
                if (gen.current !== mine) return;
                setHeld((s) => ({ ...s, pages: [], index: 0, status: 'error', remembered: false, error: e, failed: 'first' }));
            },
        );
    }, [resetKey, nonce, began, kept, unkept]);

    const current = held.pages[held.index];
    const readRows = useMemo(() => held.pages.flatMap((p) => p.rows), [held.pages]);

    const fetchOlder = useCallback(() => {
        const cursor = held.pages[held.index]?.next;
        if (cursor === null || cursor === undefined) return;
        const mine = ++gen.current;
        const ticket = began();
        setHeld((s) => ({ ...s, status: 'loading', error: null, failed: null }));
        loadRef.current(cursor).then(
            (p) => {
                if (gen.current !== mine) return;
                setHeld((s) => ({ ...s, pages: [...s.pages.slice(0, s.index + 1), p], index: s.index + 1, status: 'ready', error: null, failed: null }));
            },
            (e: unknown) => {
                unkept(ticket, e);
                if (gen.current !== mine) return;
                setHeld((s) => ({ ...s, status: 'error', error: e, failed: 'older' }));
            },
        );
    }, [held.pages, held.index, began, unkept]);

    const older = useCallback(() => {
        if (held.status === 'loading' || held.remembered) return;
        if (held.index + 1 < held.pages.length) {
            // A held page is shown as it was: a failure belongs to the page it happened on.
            setHeld((s) => ({ ...s, index: s.index + 1, status: 'ready', error: null, failed: null }));
            return;
        }
        fetchOlder();
    }, [held.status, held.remembered, held.index, held.pages.length, fetchOlder]);

    const newer = useCallback(() => {
        if (held.index === 0) return;
        // A held page is shown as it was; an older read still in flight is no longer wanted.
        gen.current++;
        setHeld((s) => ({ ...s, index: Math.max(0, s.index - 1), status: 'ready', error: null, failed: null }));
    }, [held.index]);

    const reload = useCallback(() => {
        setHeld((s) => ({ ...s, pages: [], index: 0, status: 'loading', remembered: false, error: null, failed: null }));
        setNonce((n) => n + 1);
    }, []);

    const refresh = useCallback((here?: boolean) => {
        if (here === true && held.index > 0) {
            const at = held.index;
            const cursor = held.pages[at - 1]?.next;
            if (cursor === null || cursor === undefined || held.status === 'loading') return;
            const mine = ++gen.current;
            loadRef.current(cursor).then(
                (p) => {
                    if (gen.current !== mine) return;
                    setHeld((s) => (s.index === at ? { ...s, pages: [...s.pages.slice(0, at), p], status: 'ready', error: null, failed: null } : s));
                },
                // A re-read that failed leaves the rows on screen as they were and SAYS so (`rereadFailed`, the status an
                // error); Retry reads this page again.
                (e: unknown) => {
                    if (gen.current !== mine) return;
                    setHeld((s) => (s.index === at ? { ...s, status: 'error', error: e, failed: 'here' } : s));
                },
            );
            return;
        }
        if (held.index !== 0) return;
        // An Older pressed on page 1 is still out: re-reading page 1 now would drop the reader's press. The caller offers
        // its "new entries" line on the page that press lands on instead.
        if (held.status === 'loading' && held.pages.length > 0) return;
        const mine = ++gen.current;
        const ticket = began();
        loadRef.current(null).then(
            (p) => {
                if (gen.current !== mine) return;
                kept(ticket, p);
                setHeld((s) => (s.index === 0 ? { ...s, pages: [p], status: 'ready', remembered: false, error: null, failed: null } : s));
            },
            (e: unknown) => {
                unkept(ticket, e);
                if (gen.current !== mine) return;
                setHeld((s) => {
                    if (s.index !== 0) return s;
                    // The reader's own act leaves the rows, on page 1 as on any other; an answer only remembered goes, as it was never read.
                    if (here === true && s.pages.length > 0 && !s.remembered) return { ...s, status: 'error', error: e, failed: 'here' };
                    return { ...s, pages: [], status: 'error', remembered: false, error: e, failed: 'first' };
                });
            },
        );
    }, [held.index, held.status, held.pages, began, kept, unkept]);

    const retry = useCallback(() => {
        if (held.failed === 'older') fetchOlder();
        else if (held.failed === 'here') refresh(true);
        else reload();
    }, [held.failed, fetchOlder, reload, refresh]);

    return {
        current: current ?? null,
        rows: current?.rows ?? [],
        readRows,
        readPages: held.pages.length,
        page: held.index + 1,
        hasOlder: held.index + 1 < held.pages.length || (current?.next !== null && current?.next !== undefined),
        hasNewer: held.index > 0,
        rereadFailed: held.failed === 'here',
        unsure: held.index + 1 === held.pages.length && current?.unsure === true && (current.next === null || current.next === undefined),
        status: held.status,
        remembered: held.remembered,
        error: held.error,
        older,
        newer,
        reload,
        retry,
        refresh,
    };
}

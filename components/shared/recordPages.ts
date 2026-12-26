import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CursorPage, CursorPages } from './ui/surface/useCursorPages';

/**
 * A list whose first page comes with a record's own read (a hull's history, a partner's bands, a Q-Record's lines, the
 * names going to an event) and whose older pages the server reads on its cursor, on the kit Pager. It answers in
 * `useCursorPages`' shape, so the same Pager draws it: Older reads the page after the one on screen (the same read the
 * button made, never a wider one) and pushes it; Newer steps back to a page already held, with no read. A page that could
 * not be read is `error` (the caller says so, with Try again, `retry`), and the list stays on the page it was on.
 *
 * Page 1 is the record's page itself, drawn as it stands: the record's own re-read refreshes it in place. A new `anchor`
 * (the record's answer, or the first row it was read under) drops the older pages and goes back to page 1, so an older
 * page never outlives the boundary it followed; an older read still out for the old anchor is dropped, never shown.
 * Nothing is fetched whole and sliced, and nothing here remembers a read (lib/readMemory.ts).
 */
interface Held<R, C> {
    anchor: unknown;
    /** The pages after page 1, in order. */
    older: CursorPage<R, C>[];
    /** 0 is page 1. */
    index: number;
    status: 'ready' | 'loading' | 'error';
    error: unknown;
}

const fresh = <R, C>(anchor: unknown): Held<R, C> => ({ anchor, older: [], index: 0, status: 'ready', error: null });

export function useRecordPages<R, C>(first: CursorPage<R, C> | null, readOlder: (cursor: C) => Promise<CursorPage<R, C>>, anchor: unknown): CursorPages<R> {
    const [stored, setHeld] = useState<Held<R, C>>(() => fresh(anchor));
    // A new answer goes back to page 1 during render (no frame of an older page under the new boundary).
    let held = stored;
    if (!Object.is(stored.anchor, anchor)) {
        held = fresh(anchor);
        setHeld(held);
    }
    const gen = useRef(0);
    useLayoutEffect(() => { gen.current++; }, [anchor]);
    const readRef = useRef(readOlder);
    useLayoutEffect(() => { readRef.current = readOlder; });

    const pages = useMemo(() => (first ? [first, ...held.older] : []), [first, held.older]);
    const index = Math.min(held.index, Math.max(0, pages.length - 1));
    const current = pages[index] ?? null;
    const readRows = useMemo(() => pages.flatMap((p) => p.rows), [pages]);
    const cursor = current?.next ?? null;

    const fetchOlder = useCallback(() => {
        if (cursor === null) return;
        const mine = ++gen.current;
        const at = index;
        setHeld((s) => ({ ...s, status: 'loading', error: null }));
        readRef.current(cursor).then(
            (p) => {
                if (gen.current !== mine) return;
                setHeld((s) => ({ ...s, older: [...s.older.slice(0, at), p], index: at + 1, status: 'ready', error: null }));
            },
            (e: unknown) => {
                if (gen.current !== mine) return;
                setHeld((s) => ({ ...s, status: 'error', error: e }));
            },
        );
    }, [cursor, index]);

    const older = useCallback(() => {
        if (held.status === 'loading') return;
        if (index + 1 < pages.length) {
            setHeld((s) => ({ ...s, index: index + 1, status: 'ready', error: null }));
            return;
        }
        fetchOlder();
    }, [held.status, index, pages.length, fetchOlder]);

    const newer = useCallback(() => {
        if (index === 0) return;
        // A held page is shown as it was; an older read still out is no longer wanted.
        gen.current++;
        setHeld((s) => ({ ...s, index: index - 1, status: 'ready', error: null }));
    }, [index]);

    const reload = useCallback(() => {
        gen.current++;
        setHeld((s) => fresh(s.anchor));
    }, []);

    const end = current === null || current.next === null || current.next === undefined;
    return {
        rows: current?.rows ?? [],
        readRows,
        readPages: pages.length,
        page: index + 1,
        hasOlder: index + 1 < pages.length || !end,
        hasNewer: index > 0,
        unsure: index + 1 === pages.length && end && current?.unsure === true,
        status: held.status,
        remembered: false,
        error: held.error,
        older,
        newer,
        reload,
        retry: fetchOlder,
        // Page 1 is the record's: its own re-read refreshes it in place.
        refresh: () => undefined,
    };
}

/** Whether a server-paged list draws its Pager (CursorPager's own rule), and so its page top (`PageTop`). */
export function cursorPaged(pages: Pick<CursorPages<unknown>, 'hasOlder' | 'hasNewer' | 'unsure'>): boolean {
    return pages.hasOlder || pages.hasNewer || pages.unsure;
}

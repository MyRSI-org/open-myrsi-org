import { useLayoutEffect, useRef } from 'react';

/** The console's one scroll container (ConsoleFrame), or null outside the console (a test, People Ops). */
const scrollerOf = (el: HTMLElement | null): HTMLElement | null => el?.closest<HTMLElement>('#admin-content-container') ?? null;

/**
 * A list that a record replaces keeps its place: while the list shows, where the console is scrolled is noted; a record
 * opens at the top; back on the list, the scroll is put back. Hand the returned ref to an element inside the page.
 */
export function useListKept<T extends HTMLElement>(recordOpen: boolean) {
    const ref = useRef<T>(null);
    const keptRef = useRef(0);
    const wasRef = useRef(recordOpen);
    useLayoutEffect(() => {
        const scroller = scrollerOf(ref.current);
        if (!scroller) return;
        if (recordOpen && !wasRef.current) scroller.scrollTop = 0;
        if (!recordOpen && wasRef.current) scroller.scrollTop = keptRef.current;
        wasRef.current = recordOpen;
        if (recordOpen) return;
        const note = () => { keptRef.current = scroller.scrollTop; };
        scroller.addEventListener('scroll', note, { passive: true });
        return () => scroller.removeEventListener('scroll', note);
    }, [recordOpen]);
    return ref;
}

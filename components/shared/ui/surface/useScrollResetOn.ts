import { useLayoutEffect, useRef, type RefObject } from 'react';
import { isHistoryReplay } from '../../../../lib/historyReplay';

/**
 * A module shell's one scroller opens each page at its top, and a return lands where the reader left it. The shell keys its
 * page body on the page it shows, but the element that scrolls is the shell's own and outlives that key, so without this a
 * new section would open part-way down with its header out of sight. Pass the scroller and the page's key, named app-wide
 * with its module first (`fleet/hulls`; null for no page).
 *
 * - A new move (a section, a crumb, a link, the sidebar) takes the scroller to its top before the new page paints.
 * - A return (Back, Forward, a jump of several entries: `lib/historyReplay.ts`) lands where the reader was on that page,
 *   across a record opened in between that unmounted the scroller; a page still drawing shorter than that (its read out)
 *   is followed down as it grows, until the reader scrolls, presses or types, or a moment passes. A page never visited
 *   opens at its top.
 * - The same key (a filter, a search, a refresh) leaves the reader where they are.
 *
 * Where the reader is on each page is kept in memory for the tab (the last few pages, a position and nothing else), from
 * each arrival on: two visits to one page share the later place, so a Back never lands where an older visit left off.
 */
export function useScrollResetOn(ref: RefObject<HTMLElement | null>, key: string | number | null | undefined): void {
    const keyRef = useRef(key);
    const seen = useRef<Seen>({ el: null, key, off: null, hold: null });

    // Every commit: a new page (the key) or a new scroller (a record opened in between unmounted it) is an arrival.
    useLayoutEffect(() => {
        const s = seen.current;
        const el = ref.current;
        if (el === s.el && Object.is(key, s.key)) return;
        s.hold?.();
        s.hold = null;
        keyRef.current = key;
        s.key = key;
        if (el !== s.el) {
            s.off?.();
            s.off = null;
            s.el = el;
            if (el) {
                // Where the reader is, as they scroll, against the page on screen.
                const onScroll = () => {
                    const at = keyRef.current;
                    if (at !== null && at !== undefined) keepPlace(String(at), el.scrollTop);
                };
                el.addEventListener('scroll', onScroll, { passive: true });
                s.off = () => el.removeEventListener('scroll', onScroll);
            }
        }
        if (!el) return;
        const named = key !== null && key !== undefined;
        const back = named && isHistoryReplay() ? PLACES.get(String(key)) : undefined;
        el.scrollTop = back ?? 0;
        // The arrival is this visit's place until the reader scrolls: a reset to the top fires no scroll event when nothing
        // moves (a fresh scroller, one already at its top), and an older visit's place must not outlive it.
        if (named) keepPlace(String(key), back ?? 0);
        if (back !== undefined && !reached(el, back)) s.hold = holdPlace(el, back);
    });
    useLayoutEffect(() => () => {
        const s = seen.current;
        s.hold?.();
        s.off?.();
        s.hold = null;
        s.off = null;
        s.el = null;
    }, []);
}

interface Seen {
    el: HTMLElement | null;
    key: string | number | null | undefined;
    off: (() => void) | null;
    hold: (() => void) | null;
}

/** The last pages' places, most recent last. */
const PLACES = new Map<string, number>();
const MAX_PLACES = 40;
/** How long a return follows a page that is still growing down to where the reader was. */
export const HOLD_PLACE_MS = 3000;
/** The reader taking over: the page stays where they put it. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

function keepPlace(key: string, top: number): void {
    PLACES.delete(key);
    PLACES.set(key, top);
    if (PLACES.size > MAX_PLACES) {
        const oldest = PLACES.keys().next().value;
        if (oldest !== undefined) PLACES.delete(oldest);
    }
}

const reached = (el: HTMLElement, top: number): boolean => Math.abs(el.scrollTop - top) <= 1;

function holdPlace(el: HTMLElement, top: number): () => void {
    const content = el.firstElementChild;
    if (typeof ResizeObserver === 'undefined' || content === null) return () => {};
    let done = false;
    const stop = () => {
        if (done) return;
        done = true;
        grows.disconnect();
        clearTimeout(timer);
        for (const ev of TAKEN_OVER) el.removeEventListener(ev, stop);
    };
    const grows = new ResizeObserver(() => {
        el.scrollTop = top;
        if (reached(el, top)) stop();
    });
    grows.observe(content);
    const timer = setTimeout(stop, HOLD_PLACE_MS);
    for (const ev of TAKEN_OVER) el.addEventListener(ev, stop, { passive: true });
    return stop;
}

/** Tests only: forget every page's place. */
export function forgetScrollPlaces(): void {
    PLACES.clear();
}

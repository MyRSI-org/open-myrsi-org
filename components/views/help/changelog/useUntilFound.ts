import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** The browser opens a `hidden="until-found"` element to the find in page (Chromium, recent Firefox). */
export const supportsUntilFound = (): boolean => typeof document !== 'undefined' && 'onbeforematch' in document.body;

/**
 * Folds an element while `hidden` holds: `hidden="until-found"` where the browser has it, so its words stay findable in page,
 * else the plain `hidden`. The attribute is set here, never by React (React writes `hidden` as a boolean), in a layout effect so
 * nothing flashes. A find in page that lands inside calls `onFound` (the browser has already opened it), so the page can hold it
 * open. The element keeps its own box while folded: give it no padding, margin or border; its child carries them.
 */
export function useUntilFound<T extends HTMLElement>(ref: RefObject<T | null>, hidden: boolean, onFound?: () => void): void {
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        if (hidden) el.setAttribute('hidden', supportsUntilFound() ? 'until-found' : '');
        else el.removeAttribute('hidden');
    }, [ref, hidden]);
    const found = useRef(onFound);
    useEffect(() => { found.current = onFound; });
    useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const onMatch = () => found.current?.();
        el.addEventListener('beforematch', onMatch);
        return () => el.removeEventListener('beforematch', onMatch);
    }, [ref]);
}

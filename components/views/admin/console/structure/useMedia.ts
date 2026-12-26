import { useCallback, useSyncExternalStore } from 'react';

/**
 * Does a media query match right now (and re-render when it stops or starts to)? Layout itself is CSS — this is only
 * for the few places a width changes what a click DOES (2c / 2d at phone width: a row opens a sheet, not a rail or an
 * inline editor). Without matchMedia (a test, an old engine) it is false: the desktop behaviour.
 */
export function useMediaQuery(query: string): boolean {
    const subscribe = useCallback((onChange: () => void) => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
        const list = window.matchMedia(query);
        list.addEventListener('change', onChange);
        return () => list.removeEventListener('change', onChange);
    }, [query]);
    const snapshot = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
    return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** Below the kit's `sm` (640px): the phone, where rows are two-line cards and an editor is a bottom sheet. */
export const PHONE_QUERY = '(max-width: 639.98px)';

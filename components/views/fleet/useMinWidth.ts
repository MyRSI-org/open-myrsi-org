import { useEffect, useState } from 'react';

/**
 * True from `px` wide, following the window as it changes. False where the browser has no matchMedia (tests, SSR), so
 * the narrow layout is the default. Used where a block MOVES between layouts (Readiness's Act on it: beside the table
 * when wide, straight under the focal when narrow), which CSS alone cannot do once.
 */
export function useMinWidth(px: number): boolean {
    const query = `(min-width: ${px}px)`;
    const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
    const [wide, setWide] = useState(get);
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const mq = window.matchMedia(query);
        const on = () => setWide(mq.matches);
        on();
        mq.addEventListener?.('change', on);
        return () => mq.removeEventListener?.('change', on);
    }, [query]);
    return wide;
}

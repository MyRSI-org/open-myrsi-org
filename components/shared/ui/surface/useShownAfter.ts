import { useEffect, useState } from 'react';

/** A wait shorter than this draws nothing, because a flash of skeleton reads as a glitch. */
export const SKELETON_DELAY_MS = 200;

/** False for `ms`, then true. Zero or less is true at once. */
export function useShownAfter(ms: number): boolean {
    const [shown, setShown] = useState(ms <= 0);
    useEffect(() => {
        if (ms <= 0) return undefined;
        const timer = setTimeout(() => setShown(true), ms);
        return () => clearTimeout(timer);
    }, [ms]);
    return shown;
}

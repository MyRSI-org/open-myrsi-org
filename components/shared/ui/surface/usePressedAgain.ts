import { useCallback, useRef } from 'react';

/** A press this soon after the last one on the same thing is that press again (a double click). */
export const PRESS_AGAIN_MS = 500;

/**
 * For an act whose paint puts another act's control under the same finger (the next lesson's button, Drop where Take was):
 * true for a press on `key` inside half a second of the last press it took, so a double click is one act. `take: false` asks
 * without being a press of its own.
 */
export function usePressedAgain(): (key: string, take?: boolean) => boolean {
    const lastRef = useRef(new Map<string, number>());
    return useCallback((key: string, take = true): boolean => {
        const at = Date.now();
        if (at - (lastRef.current.get(key) ?? Number.NEGATIVE_INFINITY) < PRESS_AGAIN_MS) return true;
        if (take) lastRef.current.set(key, at);
        return false;
    }, []);
}

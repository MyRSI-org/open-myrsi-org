import { useEffect, useRef, useState } from 'react';

/** A burst of patches (a write signals its entry and its account back to back) settles this long before the pages re-read. */
export const BUNDLE_REVISION_SETTLE_MS = 300;
/** However long the burst, the pages re-read this long after its first patch at the latest. */
export const BUNDLE_REVISION_MOST_MS = 1_500;

/**
 * 16.0.6 — the treasury's revision: the key the page's own reads (the position, the checks, My money and the desk's member
 * reads, the books, the ledger's page 1) re-read on. It moves once, trailing, after the finances bundle's slices move under a
 * realtime patch: a burst becomes one re-read of each, never one per patch.
 *
 * The bundle's own landing does not move it: those reads start beside the bundle (FinancesView), so they already answer for
 * what it brings. A move before the landing (a signal's patch while the bundle was out, the subset already held from an
 * earlier visit) is one they may not hold, so a landing that follows one moves the revision at once.
 *
 * `landed` is the bundle's first read settled (whatever it held); `slices` a new object whenever the bundle's slices move.
 */
export function useBundleRevision(landed: boolean, slices: unknown): number {
    const [revision, setRevision] = useState(0);
    const seen = useRef(slices);
    const movesBeforeLanding = useRef(0);
    const landedRef = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const firstMoveAt = useRef(0);

    useEffect(() => () => {
        if (timer.current !== null) clearTimeout(timer.current);
    }, []);

    useEffect(() => {
        const moved = seen.current !== slices;
        seen.current = slices;
        if (!landedRef.current) {
            if (moved) movesBeforeLanding.current += 1;
            if (!landed) return;
            landedRef.current = true;
            // One move is the landing itself; any other is a patch the reads begun beside it may not hold.
            if (movesBeforeLanding.current > 1) setRevision((r) => r + 1);
            return;
        }
        if (!moved) return;
        const now = Date.now();
        if (timer.current === null) firstMoveAt.current = now;
        else clearTimeout(timer.current);
        const wait = Math.max(0, Math.min(BUNDLE_REVISION_SETTLE_MS, firstMoveAt.current + BUNDLE_REVISION_MOST_MS - now));
        timer.current = setTimeout(() => {
            timer.current = null;
            setRevision((r) => r + 1);
        }, wait);
    }, [landed, slices]);

    return revision;
}

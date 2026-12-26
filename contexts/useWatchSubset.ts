import { createContext, use, useEffect } from 'react';

/**
 * The subsets the boot bundle does not carry. Each is read when a screen that shows it opens (a forced read), and a realtime
 * signal re-reads it only while such a screen is mounted: the screen holds a watch (useWatchSubset) for its life. When the
 * last watch goes, DataProvider forgets the subset was loaded, so a signal reads nothing; the next screen to open reads it,
 * or the first watch catches the held slice up when that screen reads nothing itself.
 */
export const LAZY_SUBSETS = ['fleet', 'government', 'warehouse', 'wiki', 'finances', 'quartermaster', 'qm_issuances', 'places', 'comms_nets'] as const;
export type LazySubset = typeof LAZY_SUBSETS[number];

/** Holds a watch on one lazy subset until the returned release is called (a second call of it does nothing). */
export type WatchSubset = (subset: LazySubset) => () => void;

export const SubsetWatchContext = createContext<WatchSubset | null>(null);

/** Whether a lazy subset's slice is current: read while a watch was held, and every signal since followed. */
export type SubsetCurrent = (subset: LazySubset) => boolean;

export const SubsetCurrentContext = createContext<SubsetCurrent | null>(null);

/**
 * Holds a watch on `subset` while the calling screen is mounted and `enabled` (its viewer may read it). It reads nothing
 * itself: the screen's own forced read still loads the subset (a held slice nothing has followed is caught up by the first
 * watch when the screen reads nothing). Nothing outside a DataProvider.
 */
export function useWatchSubset(subset: LazySubset, enabled = true): void {
    const watch = use(SubsetWatchContext);
    useEffect(() => {
        if (!enabled || watch === null) return undefined;
        return watch(subset);
    }, [watch, subset, enabled]);
}

/**
 * Asks, as it renders, whether `subset`'s held slice is current (SubsetCurrent). For a reading taken once (the report sheet's
 * classified net). Outside a DataProvider (a screen test that mocks useData) nothing says otherwise, so it is current.
 */
export function useSubsetCurrent(subset: LazySubset): boolean {
    const current = use(SubsetCurrentContext);
    return current === null ? true : current(subset);
}

import type { LazySubset, WatchSubset } from '../../contexts/useWatchSubset';

/**
 * A SubsetWatchContext value that counts the watches held on each lazy subset, for a screen test that mocks
 * DataContext (where no real watch exists): render the screen under `<SubsetWatchContext value={w.watch}>` and read
 * `w.held(subset)` while it is mounted and after it unmounts.
 */
export function countingWatch(): { watch: WatchSubset; held: (subset: LazySubset) => number } {
    const held = new Map<LazySubset, number>();
    const watch: WatchSubset = (subset) => {
        held.set(subset, (held.get(subset) ?? 0) + 1);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            held.set(subset, (held.get(subset) ?? 1) - 1);
        };
    };
    return { watch, held: (subset) => held.get(subset) ?? 0 };
}

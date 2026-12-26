/**
 * The bounded "recently seen" stamp maps behind the realtime patch path.
 *
 * Extracted from contexts/DataContext.tsx and kept pure — no React, no imports — for
 * the reason lib/db/reorder.ts gives for living in its own module: the invariant is
 * an algorithm, and an algorithm should be testable without mounting a provider.
 *
 * WHAT THEY GUARD. `recentEntityPatchesRef` dedupes repeat id-ful patches inside a
 * short window; `recentEntityDeletesRef` holds tombstones so a by-id read that is
 * already in flight cannot re-insert a row a delete hint has since retracted. Neither
 * had any eviction: the only delete anywhere was the single tombstone retraction, so
 * both grew for the life of the tab — and the id half of every key comes off a PUBLIC
 * channel, so the key SPACE is attacker-chosen.
 */

/**
 * Stamp `key` with `now`, keeping the map's iteration order in AGE order.
 *
 * The delete-then-set is the whole point. `Map.set` on an EXISTING key updates the
 * value but KEEPS the key's original position, so a re-stamped key ends up early in
 * iteration order carrying a late timestamp — and pruneStampMap's early exit then
 * stops on it and never reaches the dead keys behind it. Deleting first moves the key
 * to the back, which is what makes "insertion order is age order" true rather than
 * merely usually true.
 */
export function stampKey(map: Map<string, number>, key: string, now: number): void {
    map.delete(key);
    map.set(key, now);
}

/**
 * Evict by TTL, then by size.
 *
 * Pruned on WRITE, never on a timer — a timer on a background tab is exactly what the
 * idle-disconnect work exists to avoid, and a map nobody is writing to is not growing.
 *
 * The size cap is the backstop for a burst that never ages out, and it is what was
 * holding the bound on its own while a re-stamped key could stall the sweep.
 */
export function pruneStampMap(map: Map<string, number>, ttlMs: number, max: number, now: number): void {
    for (const [k, at] of map) {
        if (now - at < ttlMs) break;
        map.delete(k);
    }
    if (map.size <= max) return;
    for (const k of map.keys()) {
        if (map.size <= max) break;
        map.delete(k);
    }
}

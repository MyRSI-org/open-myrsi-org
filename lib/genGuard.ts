/**
 * Generation guard for client state that has TWO unsynchronised writers.
 *
 * DataContext writes the same arrays from two paths that never reconcile:
 *
 *   * `patchEntityById` merges ONE row with last-write-wins, comparing updatedAt
 *     (contexts/DataContext.tsx lwwUpsert).
 *   * `fetchDataSubset` REPLACES THE WHOLE ARRAY with whatever response resolves
 *     last — and never consults updatedAt at all.
 *
 * So a slow bundle read that started BEFORE a realtime patch can land AFTER it and
 * overwrite it with its own older snapshot. The LWW comparison is real but only one
 * of the two writers uses it. Concretely: a staff member's tab is backgrounded for
 * 30s, the visibility resync fires a bundle fetch, an operation is edited while
 * that fetch is in flight, the patch lands first and the bundle then reverts it.
 * A deleted member can resurrect the same way, because the delete tombstone
 * protects the patch path and not the bundle path.
 *
 * WHAT THIS GUARD ACTUALLY ORDERS — read this before assuming the race above is
 * closed, because an earlier version of this comment implied it was.
 *
 * `begin()` is called ONLY from fetchDataSubset. This guard therefore orders BUNDLE
 * WRITERS AGAINST EACH OTHER — two overlapping fetches of the same subset — and
 * nothing else. `patchEntityById` / `lwwUpsert` do not participate: the
 * patch-vs-bundle case above is lib/rowReads.ts's, for the slices an act settles on
 * by its row (requests, operations, the roster).
 *
 * A generation orders WHOLE-ARRAY writers; a patch is a ROW writer. Making patches
 * take a generation would mean one patched row INVALIDATES the entire in-flight
 * bundle — `tryApply` returns false and the bundle's write is dropped with nothing to
 * re-issue it. One unrelated edit landing during the visibility resync would discard
 * the resync: a stale ROW traded for a silently dropped RECOVERY FETCH, which is
 * strictly worse and invisible. So the bundle lands, and only the rows read by id
 * since it began stand over it.
 *
 * Usage — take a generation BEFORE the await, apply only if still current:
 *
 *     const gen = guard.begin('operations');
 *     const data = await fetch();
 *     if (guard.tryApply('operations', gen)) setOperations(data.operations);
 *
 * Pure and dependency-free so it can be unit-tested without React.
 */
export interface GenerationGuard {
    /** Claim the next generation for `key`. Call immediately before the await. */
    begin(key: string): number;
    /**
     * May a write holding `gen` still apply?
     *
     * True only if no later begin() has happened for that key since. A stale
     * writer is rejected — and stays rejected, so a slow response cannot win by
     * arriving twice.
     */
    tryApply(key: string, gen: number): boolean;
    /** Current generation for a key, for assertions. */
    current(key: string): number;
    /** Forget every key. */
    reset(): void;
}

export function createGenerationGuard(): GenerationGuard {
    const gens = new Map<string, number>();
    return {
        begin(key) {
            const next = (gens.get(key) ?? 0) + 1;
            gens.set(key, next);
            return next;
        },
        tryApply(key, gen) {
            // Strict equality, not >=: only the MOST RECENT begin may write. Two
            // concurrent fetches both finishing means the older one is discarded
            // even if it resolves second, which is the entire point.
            return (gens.get(key) ?? 0) === gen;
        },
        current(key) {
            return gens.get(key) ?? 0;
        },
        reset() {
            gens.clear();
        },
    };
}

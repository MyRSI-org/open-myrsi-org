// The outside feeds this process fetches at once, whoever asked (an officer's Sync, the scheduled pull). Each fetch holds up
// to its answer's bytes and the parse of them, so the count in flight is what bounds the memory every tenant shares. A caller
// waits for a place no longer than its own deadline, then gives up in its own words. One org holds at most FEED_FETCH_PER_ORG
// of the places: a place that comes free goes to the first caller waiting whose org is under its share, so one org's slow
// feeds, Synced back to back, never queue ahead of every other org's fetches.

/** Outside feed fetches in flight at once, in this process. */
export const FEED_FETCH_SLOTS = 4;
/** Of those, the most one org holds at once. */
export const FEED_FETCH_PER_ORG = 2;

export interface SlotGate {
    /** A place, or null when none came free before `untilMs`. Call the release once, when the work is done. */
    acquire(untilMs: number, key: string): Promise<(() => void) | null>;
    /** Places in use now (tests and the log). */
    inUse(): number;
    /** Places one key holds now. */
    heldBy(key: string): number;
}

interface Waiter { key: string; take: () => boolean; settled: () => boolean }

export function createSlotGate(size: number, perKey: number = size): SlotGate {
    let used = 0;
    const byKey = new Map<string, number>();
    const waiting: Waiter[] = [];
    const heldBy = (key: string) => byKey.get(key) ?? 0;
    const room = (key: string) => used < size && heldBy(key) < perKey;
    const take = (key: string) => { used += 1; byKey.set(key, heldBy(key) + 1); };
    // Hand free places to the callers still waiting, first come first, passing over one that gave up or whose key holds its share.
    const pump = () => {
        for (let i = 0; i < waiting.length && used < size;) {
            const w = waiting[i];
            if (w.settled()) { waiting.splice(i, 1); continue; }
            if (heldBy(w.key) < perKey && w.take()) { waiting.splice(i, 1); continue; }
            i += 1;
        }
    };
    const releaser = (key: string): (() => void) => {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            used -= 1;
            const n = heldBy(key) - 1;
            if (n > 0) byKey.set(key, n); else byKey.delete(key);
            pump();
        };
    };
    return {
        inUse: () => used,
        heldBy,
        acquire(untilMs: number, key: string) {
            if (room(key)) { take(key); return Promise.resolve(releaser(key)); }
            const wait = untilMs - Date.now();
            if (wait <= 0) return Promise.resolve(null);
            return new Promise((resolve) => {
                let settled = false;
                const timer = setTimeout(() => { settled = true; resolve(null); }, wait);
                waiting.push({
                    key,
                    settled: () => settled,
                    take: () => {
                        if (settled) return false;
                        settled = true;
                        clearTimeout(timer);
                        take(key);
                        resolve(releaser(key));
                        return true;
                    },
                });
            });
        },
    };
}

/** The process's one gate on outside feed fetches. */
export const feedFetchGate: SlotGate = createSlotGate(FEED_FETCH_SLOTS, FEED_FETCH_PER_ORG);

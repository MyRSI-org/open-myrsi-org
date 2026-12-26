import { useSyncExternalStore } from 'react';

// How many drawn places are waiting on code of their own right now (lib/preloadable.tsx counts each one that draws its
// fallback). The shell's 2px bar (components/shared/ui/surface/RouteSkeleton.tsx RouteLoadingBar) shows while any is.
let waiting = 0;
const listeners = new Set<() => void>();

function tell(): void {
    for (const listener of [...listeners]) listener();
}

/** A place started waiting; the returned function ends that wait (once). */
export function beginChunkWait(): () => void {
    waiting += 1;
    tell();
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        waiting -= 1;
        tell();
    };
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const read = (): boolean => waiting > 0;
const readServer = (): boolean => false;

/** True while any drawn place is waiting on its code. */
export function useChunkPending(): boolean {
    return useSyncExternalStore(subscribe, read, readServer);
}

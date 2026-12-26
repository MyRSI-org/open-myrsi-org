import { createContext, use, useSyncExternalStore } from 'react';

/**
 * Which subsets have a read out, apart from the useData() value. DataProvider writes this store as each read starts and
 * ends; it never sets React state for it, so a fetch starting or ending re-renders nothing but the readers of that
 * subset's flag. A screen says "Syncing" from useIsFetching(subset) alone.
 */
export interface FetchingStore {
    isFetching: (subset: string) => boolean;
    subscribe: (onChange: () => void) => () => void;
    set: (subset: string, on: boolean) => void;
}

export function createFetchingStore(): FetchingStore {
    const on = new Set<string>();
    const listeners = new Set<() => void>();
    return {
        isFetching: (subset) => on.has(subset),
        subscribe: (onChange) => {
            listeners.add(onChange);
            return () => { listeners.delete(onChange); };
        },
        set: (subset, value) => {
            if (on.has(subset) === value) return;
            if (value) on.add(subset); else on.delete(subset);
            for (const l of [...listeners]) l();
        },
    };
}

export const FetchingContext = createContext<FetchingStore | null>(null);

const NOTHING_OUT: FetchingStore = createFetchingStore();

/** Whether a read of `subset` is out now (its raw name, as fetchDataSubset was asked). False outside a DataProvider. */
export function useIsFetching(subset: string): boolean {
    const store = use(FetchingContext) ?? NOTHING_OUT;
    return useSyncExternalStore(store.subscribe, () => store.isFetching(subset));
}

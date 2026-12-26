import { use, useSyncExternalStore } from 'react';
import type { DataContextType } from '../types';
import { useData } from './DataContext';
import { DataFieldContext } from './dataFieldContext';

/**
 * One field of the useData() value, re-rendering only when that field changes (not on every slice's change). For the
 * always-mounted shell; a page that reads many slices keeps useData().
 */
export function useDataField<K extends keyof DataContextType>(key: K): DataContextType[K] {
    const store = use(DataFieldContext);
    if (store === null) {
        // No store above: a screen test that mocks useData (the real DataProvider always gives one). A tree never gains or
        // loses the provider, so the branch is fixed for its life.
        // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
        return useData()[key];
    }
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
    return useSyncExternalStore(store.subscribe, () => store.get()[key]);
}

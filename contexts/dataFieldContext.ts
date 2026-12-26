import { createContext } from 'react';
import type { DataContextType } from '../types';

/**
 * The useData() value as a store, for the shell (Header, Sidebar, the bell, Jump to, AddressableRecords, DashboardApp),
 * which is always mounted and reads a few fields of it. DataProvider gives one store for the tree's life: it stages each
 * new value as it renders (a reader that renders in the same pass reads it, so the boot's address is judged on the bundle
 * that pass carries, never one commit late) and publishes it after commit, when every reader whose field changed
 * re-renders; useDataField(key) re-renders only when that field changes. Its own module so a screen test that mocks
 * DataContext still reaches it.
 */
export interface DataFieldStore {
    get: () => DataContextType;
    subscribe: (onChange: () => void) => () => void;
    /** Takes the value a render computed; tells no reader (a render must not schedule another component's update). */
    stage: (value: DataContextType) => void;
    /** After commit: tells every reader, when the value differs from the one last published. */
    publish: () => void;
    /** Stage and publish at once (a screen test's own store). */
    set: (value: DataContextType) => void;
}

export function createDataFieldStore(initial: DataContextType): DataFieldStore {
    let current = initial;
    let published = initial;
    const listeners = new Set<() => void>();
    const publish = () => {
        if (current === published) return;
        published = current;
        for (const l of [...listeners]) l();
    };
    return {
        get: () => current,
        subscribe: (onChange) => {
            listeners.add(onChange);
            return () => { listeners.delete(onChange); };
        },
        stage: (value) => { current = value; },
        publish,
        set: (value) => {
            current = value;
            publish();
        },
    };
}

export const DataFieldContext = createContext<DataFieldStore | null>(null);

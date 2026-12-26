import { useCallback, useState } from 'react';

/**
 * The viewer's own vote, or their own withdrawal, holds the record's stage verbs from its press until it has answered and the
 * read behind it has ended: a stage the server moved first would refuse it, and decide the record without it. `hold` runs the
 * act with the read it must reconcile by.
 */
export function useOwnActHold(read: () => Promise<void>): { held: boolean; hold: <T>(act: (reconcile: () => Promise<void>) => Promise<T>) => Promise<T> } {
    // Counted: a refused act's read never frees the verbs under the one pressed after it.
    const [out, setOut] = useState(0);
    const hold = useCallback(async <T,>(act: (reconcile: () => Promise<void>) => Promise<T>): Promise<T> => {
        setOut((n) => n + 1);
        let behind: Promise<void> = Promise.resolve();
        const free = () => setOut((n) => n - 1);
        try {
            return await act(() => { behind = read(); return behind; });
        } finally {
            void behind.then(free, free);
        }
    }, [read]);
    return { held: out > 0, hold };
}

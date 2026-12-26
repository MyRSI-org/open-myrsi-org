import { useCallback, useState } from 'react';

/**
 * A list's exact counts, held from its FIRST page (a cursor page carries none) under the filter they were counted for
 * (`key`: the search, and the elections' office). They show only while that filter is the list's own, so a new search
 * never shows the last search's numbers while its first page is out; a first page that failed holds null (no number
 * drawn, never a 0).
 */
export function useHeldCounts<T>(key: string): { counts: T | null; hold: (key: string, counts: T | null) => void } {
    const [held, setHeld] = useState<{ key: string; counts: T | null } | null>(null);
    const hold = useCallback((k: string, counts: T | null) => setHeld({ key: k, counts }), []);
    return { counts: held && held.key === key ? held.counts : null, hold };
}

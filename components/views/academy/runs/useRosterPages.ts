import { useCallback, useState } from 'react';

interface PagesState {
    /** The cursor of each page up to the one on screen (page 1's is none). */
    shown: Array<string | null>;
    /** A move whose page has not landed yet: the cursors it would show. */
    asked: Array<string | null> | null;
    /** A move whose read failed, kept for Try again. */
    missed: Array<string | null> | null;
}
const top = (c: ReadonlyArray<string | null>): string | null => c[c.length - 1] ?? null;

/**
 * The roster's pages: Previous goes back and Next reads on, and the page number moves only when that page's read lands. A
 * failed read steps back to the page on screen and says so (`missed`, Try again), never the last page's learners under the
 * new number. `settle` is the read's answer for `after` (useAcademyRecord's onSettled).
 */
export function useRosterPages() {
    const [s, setS] = useState<PagesState>({ shown: [null], asked: null, missed: null });
    const settle = useCallback((after: string | null, ok: boolean) => setS((p) => {
        if (p.asked === null || top(p.asked) !== after) return p;
        return ok ? { shown: p.asked, asked: null, missed: null } : { shown: p.shown, asked: null, missed: p.asked };
    }), []);
    return {
        page: s.shown.length,
        after: top(s.asked ?? s.shown),
        moving: s.asked !== null,
        missed: s.missed !== null,
        older: (next: string) => setS((p) => ({ ...p, asked: [...p.shown, next], missed: null })),
        newer: () => setS((p) => (p.shown.length > 1 ? { ...p, asked: p.shown.slice(0, -1), missed: null } : p)),
        retry: () => setS((p) => (p.missed ? { ...p, asked: p.missed, missed: null } : p)),
        settle,
    };
}
export type RosterPages = ReturnType<typeof useRosterPages>;

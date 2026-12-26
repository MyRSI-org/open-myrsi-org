import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Work written on the course workspace and not saved, by key; a lesson body (Build's panel, so it goes with the phase) or
 * the decision bar's note (the header, so it goes only with the page). Leaving with any of it asks the discard question
 * first: a phase tab, Submit for review or Archive it (both take Build out of edit, and the opened row with it) while a
 * lesson body is unsaved, the crumb while anything is. A body in a row of the outline once sat in a dialog that could not
 * be left unasked; the row keeps that promise.
 */
export type UnsavedScope = 'phase' | 'page';

export interface UnsavedWork {
    /** Marks a key written and not saved (or no longer). */
    mark: (key: string, dirty: boolean, scope: UnsavedScope) => void;
    /** Goes now when nothing would be lost by leaving `scope`; otherwise asks first and goes only on Discard. */
    leave: (scope: UnsavedScope, go: () => void) => void;
}

const NONE: UnsavedWork = { mark: () => undefined, leave: (_scope, go) => { go(); } };
const UnsavedWorkContext = createContext<UnsavedWork>(NONE);

export const UnsavedWorkProvider = UnsavedWorkContext.Provider;

/** The workspace's own record of unsaved work, provided to its body through `UnsavedWorkProvider`. */
export function useUnsavedWorkRoot(): UnsavedWork {
    const held = useRef(new Map<string, UnsavedScope>());
    const discardQuestion = useDiscardQuestion();
    const mark = useCallback((key: string, dirty: boolean, scope: UnsavedScope) => {
        if (dirty) held.current.set(key, scope);
        else held.current.delete(key);
    }, []);
    const leave = useCallback((scope: UnsavedScope, go: () => void) => {
        // Leaving the page loses everything unsaved; leaving a phase loses only what its panel holds.
        const lost = [...held.current.values()].some((s) => scope === 'page' || s === 'phase');
        if (!lost) { go(); return; }
        void discardQuestion().then((discard) => { if (discard) go(); });
    }, [discardQuestion]);
    return useMemo(() => ({ mark, leave }), [mark, leave]);
}

export function useUnsavedWork(): UnsavedWork {
    return useContext(UnsavedWorkContext);
}

import type React from 'react';
import { useCallback } from 'react';
import { useNavActions } from '../../../contexts/useNavActions';
import { NEEDS_YOU_VIEW } from '../../../lib/addressable';

/** The Needs-you page's real address: a door opens it in place, or in a new tab, or is copied as itself (lib/addressable.ts). */
export const NEEDS_YOU_HREF = `?view=${NEEDS_YOU_VIEW}`;

/**
 * A door to the Needs-you page (the bell's See all, Home's count): a plain click opens the page in place after `before` (the
 * bell closes its panel first); a modified click keeps the browser's (a new tab, a new window).
 */
export function useNeedsYouDoor(before?: () => void): (e: React.MouseEvent) => void {
    const { setActiveView } = useNavActions();
    return useCallback((e: React.MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        before?.();
        setActiveView(NEEDS_YOU_VIEW);
    }, [before, setActiveView]);
}

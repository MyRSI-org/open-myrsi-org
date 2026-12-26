import type React from 'react';
import { useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';

/**
 * The Academy record screens' writes: one at a time, a toast in its words (the server's refusal verbatim, or a generic
 * retry line), then the record read again; and a link to another Academy place that is a real address
 * (lib/academyLinks.ts) yet opens in place on a plain click.
 */
/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

/** Said when a press lands while another write on the page is still going through (nothing is sent). */
export const ONE_AT_A_TIME = 'Wait for the last change to go through, then try again.';

export function useRecordAct(reload: () => void) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    // The guard reads a ref, not the render's `busy`: a write chained off the settling of another (a queued reorder) runs
    // before React draws `busy` back to null, and must not be refused by a value already stale.
    const busyRef = useRef<string | null>(null);
    /** `done`: the toast's words, or built from the server's answer (a count it read back). */
    const run = async (key: string, action: string, payload: Record<string, unknown>, done: string | ((answer: unknown) => string)): Promise<boolean> => {
        if (busyRef.current !== null) {
            addToast(ONE_AT_A_TIME, null, '', { variant: 'info' });
            return false;
        }
        busyRef.current = key;
        setBusy(key);
        try {
            const answer: unknown = await rpcAction(action, payload);
            addToast(typeof done === 'function' ? done(answer) : done, null, '', { variant: 'success' });
            reload();
            return true;
        } catch (err) {
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
            return false;
        } finally {
            busyRef.current = null;
            setBusy(null);
        }
    };
    return { busy, run };
}

/** A plain click opens the place in the app; a modified or middle click keeps the browser's own way with the address. */
export function placeClick(open: () => void) {
    return (e: React.MouseEvent) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open();
    };
}

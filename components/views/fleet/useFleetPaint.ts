import { useCallback, useRef, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { usePendingAct, type PendingActResult } from '../../shared/ui/surface/usePendingAct';
import type { BerthWarning } from '../../../lib/fleet/sizes';
import { berthWarningWords } from './useFleetAct';
import { paintOfAct, type HullPaint } from './hull/hullPaint';

/**
 * Acts whose result lands off the screen they are made on: the one place a success is still said in a toast (the plan's
 * toast rule). Ask to pledge reaches the owner; Remove leaves the record.
 */
const OFF_SCREEN = new Set(['fleet:ask_claim', 'fleet:remove_ship']);

export type FleetRun = (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;

export interface FleetPaint {
    /** Every painted key and its paint (null: an act in flight that paints nothing). */
    pending: ReadonlyMap<string, HullPaint | null>;
    /** The server's words for a key whose last act was refused, until its next act on that key. */
    refusals: ReadonlyMap<string, string>;
    /**
     * Paints the act (`paintOfAct`) and sends it; the read reloads once after the write settles (always a fresh read). The
     * answer's berth warning comes back with it, for the place the act was made.
     */
    paint: (action: string, payload: Record<string, unknown>, berth?: HullPaint['berth']) => Promise<PendingActResult & { warning?: string | null }>;
    /** The act-and-close a painting dialog runs: it paints, sends, and closes at once (a refusal is said where the paint was). */
    paintNow: FleetRun;
    /**
     * A dialog's act that paints nothing (a decision or a create): it waits for the answer; a refusal is the dialog's own
     * `refusal` line (a toast is inert under an open dialog), a success says nothing unless its result is off screen.
     */
    run: FleetRun;
    /** `run` for a dialog that reads the answer itself: the answer, or null with the refusal in `dialogRefusal`. */
    runValue: <T>(action: string, payload: Record<string, unknown>) => Promise<T | null>;
    /** The words `run` last got back, for the open dialog; cleared as the next act starts or a dialog closes. */
    dialogRefusal: string | null;
    /**
     * The open dialog closed: its refusal goes, and an answer still out for it is that dialog's alone (a refusal that lands
     * after it closed is a toast in the server's words, never a line in the next dialog opened).
     */
    dialogClosed: () => void;
    /** A band's act that paints nothing (no dialog open): a refusal is a toast in the server's words. */
    bandRun: FleetRun;
    /** An act that paints nothing is in flight (a dialog's or a band's button spins). */
    waiting: (action?: string) => boolean;
}

const actKey = (action: string) => `act:${action}`;

/**
 * Fleet's acts through the kit's `usePendingAct` in place of `useFleetAct`'s toast-and-reload; the result paints over the
 * screen's read at once and holds until the next read lands; a refusal takes the paint back with the server's words. No
 * success toast where the result shows. `reload` is the screen's read (always a fresh read); `landed` hears each act the
 * server took (a second read the act changes, such as the berths' counts after a move).
 */
export function useFleetPaint(slice: unknown, reload: () => void, berthWarnings: 'return' | 'toast' = 'return', landed?: (action: string) => void): FleetPaint {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const pa = usePendingAct<HullPaint | null>({ slice, send: rpcAction });
    const [dialogRefusal, setDialogRefusal] = useState<string | null>(null);
    // Each dialog opening is its own: closing one moves this on, so an answer for a dialog already closed is told apart.
    const opening = useRef(0);
    const { act } = pa;

    // `inPlace`: the act was made where its answer's berth warning can be said (the record's berth pick); from anywhere else
    // (a dialog that closed, a band) the warning is a toast, as it was.
    const send = useCallback(async (action: string, payload: Record<string, unknown>, berth: HullPaint['berth'] | undefined, inPlace: boolean) => {
        const painted = paintOfAct(action, payload, berth);
        const res = await act({ key: painted?.key ?? actKey(action), paint: painted?.paint ?? null, action, payload, reconcile: reload });
        if (!res.ok) return res;
        landed?.(action);
        const warning = berthWarningWords((res.value as { warnings?: BerthWarning[] } | null)?.warnings);
        if (warning && (berthWarnings === 'toast' || !inPlace)) addToast('Moved', null, '', { variant: 'warning', description: warning });
        return { ...res, warning };
    }, [act, reload, addToast, berthWarnings, landed]);
    const paint = useCallback((action: string, payload: Record<string, unknown>, berth?: HullPaint['berth']) => send(action, payload, berth, true), [send]);

    const paintNow = useCallback<FleetRun>((action, payload) => {
        void send(action, payload, undefined, false);
        return Promise.resolve(true);
    }, [send]);

    // A refusal for the dialog still open is its line; for one closed while the act was out, a toast.
    const refuseDialog = useCallback((seq: number, words: string) => {
        if (seq === opening.current) setDialogRefusal(words);
        else addToast('That did not go through', null, '', { variant: 'error', description: words });
    }, [addToast]);

    const run = useCallback<FleetRun>(async (action, payload, done) => {
        const seq = opening.current;
        setDialogRefusal(null);
        const res = await send(action, payload, undefined, false);
        if (!res.ok) { refuseDialog(seq, res.words); return false; }
        if (OFF_SCREEN.has(action)) addToast(done, null, '', { variant: 'success' });
        return true;
    }, [send, addToast, refuseDialog]);

    const runValue = useCallback(async <T,>(action: string, payload: Record<string, unknown>): Promise<T | null> => {
        const seq = opening.current;
        setDialogRefusal(null);
        const res = await send(action, payload, undefined, false);
        if (!res.ok) { refuseDialog(seq, res.words); return null; }
        return res.value as T;
    }, [send, refuseDialog]);

    const bandRun = useCallback<FleetRun>(async (action, payload, done) => {
        const res = await send(action, payload, undefined, false);
        if (!res.ok) { addToast('That did not go through', null, '', { variant: 'error', description: res.words }); return false; }
        if (OFF_SCREEN.has(action)) addToast(done, null, '', { variant: 'success' });
        return true;
    }, [send, addToast]);

    const waiting = (action?: string) => (action ? pa.pending.has(actKey(action)) : [...pa.pending.keys()].some((k) => k.startsWith('act:')));
    const dialogClosed = useCallback(() => { opening.current += 1; setDialogRefusal(null); }, []);
    return { pending: pa.pending, refusals: pa.refusals, paint, paintNow, run, runValue, dialogRefusal, dialogClosed, bandRun, waiting };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../contexts/DataContext';
import type { EamReach } from '../../types';
import { EAM_ACTIONS } from '../../lib/eam';
import { EAM_UPDATE_WINDOW_EVENT, RECONNECTED_WINDOW_EVENT, pickEamReach } from '../views/broadcasts/eamModel';
import { useEamSignals } from '../views/broadcasts/useKeysetList';

/**
 * The composer's reach, stated before sending: `broadcast:eam_reach`, counts only (nobody is named
 * before sending), on the one sender permission (the server's gate).
 *
 *   - read once when the composer opens, never per keystroke; `retry()` reads again ("Count again");
 *   - read again (debounced) when the realtime layer says an emergency message changed or the socket
 *     came back, so the merge and rate lines follow a send made elsewhere;
 *   - a refresh keeps the last answer on screen until the new one lands; a read that failed, or an
 *     answer that is not a reach, is `failed` — never a guessed zero. A failure never blocks the
 *     send (the composer draws a plain Send): an emergency is not held up by a count.
 */
export type EamReachStatus = 'loading' | 'ready' | 'failed';

export interface EamReachRead {
    status: EamReachStatus;
    reach: EamReach | null;
    retry: () => void;
}

/** A send elsewhere arrives as a burst (the thread, its fan-out); one re-read covers it. */
const SIGNAL_DEBOUNCE_MS = 1_000;
const SIGNALS = [EAM_UPDATE_WINDOW_EVENT, RECONNECTED_WINDOW_EVENT] as const;

/** The newest answer (null = failed or unreadable), and the last good one a later failure does not erase. */
interface Settled { nonce: number; reach: EamReach | null; lastGood: EamReach | null }

/**
 * @param active false once the count is no longer on screen (the composer has sent and shows who
 *   didn't get it): no further reads, and the realtime signals are ignored.
 * @param The live operation the composer sends from, so its allied guests are counted too.
 */
export function useEamReach(active = true, operationId?: string): EamReachRead {
    const { rpcAction } = useData();
    const [nonce, setNonce] = useState(0);
    const [settled, setSettled] = useState<Settled | null>(null);
    const retry = useCallback(() => setNonce((n) => n + 1), []);
    // Read through a ref: a re-read is asked for (open, Count again, a realtime signal), never
    // caused by the caller handing a new function.
    const rpcRef = useRef(rpcAction);
    useEffect(() => { rpcRef.current = rpcAction; });

    useEffect(() => {
        if (!active) return undefined;
        let cancelled = false;
        const land = (reach: EamReach | null) => {
            if (cancelled) return;
            setSettled((prev) => ({ nonce, reach, lastGood: reach ?? prev?.lastGood ?? null }));
        };
        Promise.resolve()
            .then(() => rpcRef.current(EAM_ACTIONS.reach, operationId ? { operationId } : {}))
            .then((raw: unknown) => land(pickEamReach(raw)), () => land(null));
        return () => { cancelled = true; };
    }, [nonce, active, operationId]);

    const activeRef = useRef(active);
    useEffect(() => { activeRef.current = active; }, [active]);
    const onSignal = useCallback(() => { if (activeRef.current) retry(); }, [retry]);
    useEamSignals(onSignal, SIGNALS, SIGNAL_DEBOUNCE_MS);

    // A count already on screen stays while a re-read is out, and when a background re-read fails:
    // it was true moments ago, and flipping the composer to "couldn't count" mid-message helps nobody.
    const shown = settled?.reach ?? settled?.lastGood ?? null;
    if (shown !== null) return { status: 'ready', reach: shown, retry };
    if (settled === null || settled.nonce !== nonce) return { status: 'loading', reach: null, retry };
    return { status: 'failed', reach: null, retry };
}

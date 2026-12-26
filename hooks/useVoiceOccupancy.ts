import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    readStamp,
    voiceView,
    type VoiceCarrier,
    type VoiceClientFailure,
    type VoiceHookState,
    type VoiceRead,
    type VoiceView,
} from '../lib/occupancy';

/**
 * Polls one voice read (`starcomms:status` or `starcomms:roster`; LiveKit's own read is the Dispatch
 * board's comms:board, hooks/useCommsBoard.ts) and says what the screen may claim. The rules, each
 * one a lie the old per-view loops told.
 *
 *   - one request at a time: the next poll is scheduled when the last one SETTLES
 *     (`setTimeout` chaining), so a slow carrier never stacks requests behind a fixed interval;
 *   - it keeps ONLY the latest answer and the time this tab received it. There is no held
 *     "last good" reading: when LiveKit or Star Comms cannot be read, or our own call fails,
 *     the screen says unavailable and shows no counts.
 *   - our own call failing (network, 5xx, 429, any refusal that is not about the viewer) is
 *     unavailable in MyRSI's words; 401 / 403 means the viewer lost the permission (or the
 *     module was switched off): polling STOPS and the view is `hidden`;
 *   - while an answer is on screen, one stamped older than it is dropped, so two replicas
 *     disagreeing can never walk the screen back in time. Once our own call has failed nothing
 *     is on screen to walk back from, and the next valid answer replaces the failure whatever
 *     its stamp;
 *   - `refresh()` while a poll is in flight asks again the moment that poll settles (the
 *     in-flight answer may predate the move or toggle the caller just made);
 *   - a live answer turns "as of" once it is older than `staleAfterMs` on THIS tab's clock,
 *     with a timer at that boundary so the change is not left to the next render.
 *
 * `pauseWhenHidden` stops scheduling while the tab is hidden and asks again the moment it is
 * visible (Star Comms' existing behaviour). The first ask runs on a 0 ms timer, never in the
 * effect body.
 */
export interface UseVoiceOccupancyOptions<R extends VoiceRead> {
    action: 'starcomms:status' | 'starcomms:roster';
    rpc: (action: string, payload: Record<string, never>) => Promise<unknown>;
    /** The landing guard for this action (lib/occupancy.ts); null ⇒ unreadable. */
    parse: (raw: unknown) => R | null;
    carrier: VoiceCarrier;
    intervalMs: number;
    staleAfterMs: number | null;
    enabled: boolean;
    pauseWhenHidden?: boolean;
}

export interface VoiceOccupancy<R extends VoiceRead> {
    view: VoiceView<R>;
    /** A poll is in flight. */
    refreshing: boolean;
    /** Ask now; while a poll is in flight, ask again as soon as it settles. A no-op after a 401/403 or when disabled. */
    refresh: () => void;
}

const IDLE = { status: 'idle' } as const;
const HIDDEN = { kind: 'hidden' } as const;

/** The HTTP status `services/apiService.ts` puts on a failed RPC's error; null for a network failure. */
function httpStatusOf(e: unknown): number | null {
    if (typeof e !== 'object' || e === null || !('status' in e)) return null;
    const status = (e as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
}

export function useVoiceOccupancy<R extends VoiceRead>(opts: UseVoiceOccupancyOptions<R>): VoiceOccupancy<R> {
    const { action, rpc, parse, carrier, intervalMs, staleAfterMs, enabled, pauseWhenHidden = false } = opts;
    const [state, setState] = useState<VoiceHookState<R>>(IDLE);
    // This tab's clock for the live / as-of decision: set at each receipt and at the stale boundary.
    const [clock, setClock] = useState(() => Date.now());
    const [refreshing, setRefreshing] = useState(false);

    const rpcRef = useRef(rpc);
    const parseRef = useRef(parse);
    const triggerRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        rpcRef.current = rpc;
        parseRef.current = parse;
    }, [rpc, parse]);

    useEffect(() => {
        if (!enabled) return undefined;
        let cancelled = false;
        let denied = false;
        let inFlight = false;
        // refresh() arrived while a poll was in flight: poll again the moment it settles.
        let pending = false;
        let timer: number | null = null;
        // The server stamp of the answer ON SCREEN; null while none is (nothing yet, our own
        // failure, or a "not set up" answer, which has no stamp). Only an answer on screen can be
        // walked back from, so only it makes an older answer stale.
        let shown: number | null = null;
        const hidden = () => pauseWhenHidden && document.visibilityState === 'hidden';

        const fail = (failure: VoiceClientFailure) => {
            shown = null;
            setState({ status: 'failed', failure });
        };

        const land = (raw: unknown) => {
            const read = parseRef.current(raw);
            if (read === null) {
                fail('rpc_unreadable');
                return;
            }
            const stamp = readStamp(read);
            if (stamp !== null && shown !== null && stamp < shown) return;
            shown = stamp;
            const receivedAt = Date.now();
            setClock(receivedAt);
            setState({ status: 'answered', read, receivedAt });
        };

        const schedule = () => {
            if (cancelled || denied || hidden()) return;
            timer = window.setTimeout(poll, intervalMs);
        };

        const poll = async () => {
            timer = null;
            if (cancelled || denied || inFlight) return;
            inFlight = true;
            setRefreshing(true);
            try {
                const raw = await rpcRef.current(action, {});
                if (!cancelled) land(raw);
            } catch (e) {
                if (!cancelled) {
                    const status = httpStatusOf(e);
                    if (status === 401 || status === 403) {
                        denied = true;
                        setState({ status: 'denied' });
                    } else {
                        fail('rpc_failed');
                    }
                }
            } finally {
                inFlight = false;
                if (!cancelled) {
                    setRefreshing(false);
                    const again = pending && !denied && !hidden();
                    pending = false;
                    if (again) void poll();
                    else schedule();
                }
            }
        };

        const trigger = () => {
            if (cancelled || denied) return;
            if (inFlight) {
                pending = true;
                return;
            }
            if (timer !== null) {
                window.clearTimeout(timer);
                timer = null;
            }
            void poll();
        };
        triggerRef.current = trigger;

        const onVisibility = () => {
            if (document.visibilityState === 'visible') trigger();
            else if (timer !== null) {
                window.clearTimeout(timer);
                timer = null;
            }
        };
        if (pauseWhenHidden) document.addEventListener('visibilitychange', onVisibility);

        timer = window.setTimeout(poll, 0);

        return () => {
            cancelled = true;
            if (timer !== null) window.clearTimeout(timer);
            if (pauseWhenHidden) document.removeEventListener('visibilitychange', onVisibility);
            triggerRef.current = null;
            // A disabled or re-keyed loop shows nothing it read before: the next answer starts clean.
            setState(IDLE);
            setRefreshing(false);
        };
    }, [action, enabled, intervalMs, pauseWhenHidden]);

    // Wake at the stale boundary so a live reading turns "as of" on time, not at the next render.
    useEffect(() => {
        if (staleAfterMs === null || state.status !== 'answered') return undefined;
        const { read, receivedAt } = state;
        if (read.configured === false || read.source !== 'live') return undefined;
        const due = Math.max(0, receivedAt + staleAfterMs + 1 - Date.now());
        const t = window.setTimeout(() => setClock(Date.now()), due);
        return () => window.clearTimeout(t);
    }, [state, staleAfterMs]);

    const refresh = useCallback(() => {
        triggerRef.current?.();
    }, []);

    const view = useMemo<VoiceView<R>>(
        () => (enabled ? voiceView(state, { carrier, now: clock, staleAfterMs }) : HIDDEN),
        [enabled, state, carrier, clock, staleAfterMs],
    );

    return { view, refreshing, refresh };
}

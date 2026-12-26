import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CarrierFailure, CommsBoardRead, DiscordVoiceRead, RadioStatusRead } from '../types';
import { parseCommsBoardRead } from '../lib/commsVoice';
import {
    DISPATCH_POLL_MS,
    DISPATCH_STALE_MS,
    occupancyFreshness,
    readStamp,
    unavailableSentence,
    type LiveRead,
    type VoiceClientFailure,
} from '../lib/occupancy';

/**
 *   - one request at a time: the next poll is scheduled when the last one settles;
 *   - only the LATEST answer is kept, with the time THIS tab received it. Nothing is held over when our own call
 *     fails or the answer cannot be read: the board says so in MyRSI's words and shows no rows, no counts;
 *   - 401 / 403 means the viewer lost Dispatch (or the namespace): polling stops and the view is `hidden`;
 *   - while an answer is on screen, one stamped older than it (LiveKit's `asOf` / `checkedAt`) is dropped, so two
 *     replicas disagreeing never walk the board back in time;
 *   - LiveKit's reading inside the answer is live for DISPATCH_STALE_MS on this tab's clock, then "as of" — with a
 *     timer at that boundary, so the change is not left to the next render;
 *   - `refresh()` while a poll is in flight asks again the moment it settles (a move's answer may predate it);
 *   - a hidden tab stops asking and asks at once when it is shown again.
 *
 * Every five seconds while LiveKit is set up (canvas 1g "LIVE · 5S"); once an answer says it is not, the board
 * holds only written-down nets, which change on an edit, so it asks once a minute until LiveKit appears.
 */

/** The board's quiet cadence: LiveKit is not set up, so only written-down nets (edited, not live) are on it. */
export const BOARD_QUIET_POLL_MS = 60_000;

/** LiveKit's part of an answer, as the LiveKit group may claim it. */
export type BoardLiveKitView =
    | { kind: 'unconfigured' }
    | { kind: 'unavailable'; code: CarrierFailure; sentence: string }
    | { kind: 'reading'; freshness: 'live' | 'as-of'; receivedAt: number; read: LiveRead<RadioStatusRead> };

/**
 * Discord's part of an answer: off (the bot is off, nothing is claimed), unavailable (no count, no people), or a reading that is live for
 * DISPATCH_STALE_MS on this tab's clock and then "as of", as LiveKit's is.
 */
export type BoardDiscordView =
    | { kind: 'off' }
    | { kind: 'unavailable'; reason: 'lost' | 'unread'; checkedAt: string }
    | { kind: 'reading'; freshness: 'live' | 'as-of'; receivedAt: number };

export type CommsBoardView =
    | { kind: 'hidden' }
    | { kind: 'loading' }
    | { kind: 'failed'; code: VoiceClientFailure; sentence: string }
    | { kind: 'board'; read: CommsBoardRead; receivedAt: number; livekit: BoardLiveKitView; discord: BoardDiscordView };

type BoardState =
    | { status: 'idle' }
    | { status: 'answered'; read: CommsBoardRead; receivedAt: number }
    | { status: 'failed'; failure: VoiceClientFailure }
    | { status: 'denied' };

export interface UseCommsBoardOptions {
    rpc: (action: string, payload: Record<string, never>) => Promise<unknown>;
    /** False while the board is not on screen (the MDT tab): nothing is asked. */
    enabled: boolean;
}

export interface CommsBoardPoll {
    view: CommsBoardView;
    /** A poll is in flight. */
    refreshing: boolean;
    /** Ask now; while a poll is in flight, ask again as soon as it settles. A no-op after a 401/403 or when disabled. */
    refresh: () => void;
}

const IDLE = { status: 'idle' } as const;
const HIDDEN = { kind: 'hidden' } as const;

/** The HTTP status services/apiService.ts puts on a failed RPC's error; null for a network failure. */
function httpStatusOf(e: unknown): number | null {
    if (typeof e !== 'object' || e === null || !('status' in e)) return null;
    const status = (e as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
}

/** LiveKit's three answers inside a board answer, as the LiveKit group may state them on THIS tab's clock. */
export function boardLiveKitView(read: CommsBoardRead, receivedAt: number, now: number): BoardLiveKitView {
    const f = occupancyFreshness(read.livekit, { receivedAt, now, staleAfterMs: DISPATCH_STALE_MS });
    if (f.state === 'unconfigured') return { kind: 'unconfigured' };
    if (f.state === 'unavailable') return { kind: 'unavailable', code: f.reason, sentence: unavailableSentence('livekit', f.reason) };
    return { kind: 'reading', freshness: f.state, receivedAt, read: read.livekit as LiveRead<RadioStatusRead> };
}

/** Discord's answer inside a board answer, on THIS tab's clock. */
export function boardDiscordView(read: DiscordVoiceRead, receivedAt: number, now: number): BoardDiscordView {
    if (read.configured === false) return { kind: 'off' };
    if (read.source === 'unavailable') return { kind: 'unavailable', reason: read.reason, checkedAt: read.checkedAt };
    return { kind: 'reading', freshness: now - receivedAt <= DISPATCH_STALE_MS ? 'live' : 'as-of', receivedAt };
}

/** The hook's state as the board's view. Our own failure reads in MyRSI's words, never as an empty board. */
export function commsBoardView(state: BoardState, now: number): CommsBoardView {
    switch (state.status) {
        case 'idle':
            return { kind: 'loading' };
        case 'denied':
            return HIDDEN;
        case 'failed':
            return { kind: 'failed', code: state.failure, sentence: unavailableSentence('livekit', state.failure) };
        case 'answered':
            return {
                kind: 'board',
                read: state.read,
                receivedAt: state.receivedAt,
                livekit: boardLiveKitView(state.read, state.receivedAt, now),
                discord: boardDiscordView(state.read.discord, state.receivedAt, now),
            };
    }
}

export function useCommsBoard({ rpc, enabled }: UseCommsBoardOptions): CommsBoardPoll {
    const [state, setState] = useState<BoardState>(IDLE);
    // This tab's clock for live vs as-of: set at each receipt and at the stale boundary.
    const [clock, setClock] = useState(() => Date.now());
    const [refreshing, setRefreshing] = useState(false);

    const rpcRef = useRef(rpc);
    const triggerRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        rpcRef.current = rpc;
    }, [rpc]);

    useEffect(() => {
        if (!enabled) return undefined;
        let cancelled = false;
        let denied = false;
        let inFlight = false;
        let pending = false;
        let timer: number | null = null;
        // The server stamp of the answer ON SCREEN (LiveKit's asOf / checkedAt); null while none is.
        let shown: number | null = null;
        // Once an answer says neither LiveKit nor Discord is watched, only written-down nets are on the board: ask slowly.
        let quiet = false;
        const hidden = () => document.visibilityState === 'hidden';

        const fail = (failure: VoiceClientFailure) => {
            shown = null;
            quiet = false;
            setState({ status: 'failed', failure });
        };

        const land = (raw: unknown) => {
            const read = parseCommsBoardRead(raw);
            if (read === null) {
                fail('rpc_unreadable');
                return;
            }
            const stamp = readStamp(read.livekit);
            if (stamp !== null && shown !== null && stamp < shown) return;
            shown = stamp;
            quiet = read.livekit.configured === false && read.discord.configured === false;
            const receivedAt = Date.now();
            setClock(receivedAt);
            setState({ status: 'answered', read, receivedAt });
        };

        const schedule = () => {
            if (cancelled || denied || hidden()) return;
            timer = window.setTimeout(poll, quiet ? BOARD_QUIET_POLL_MS : DISPATCH_POLL_MS);
        };

        const poll = async () => {
            timer = null;
            if (cancelled || denied || inFlight) return;
            inFlight = true;
            setRefreshing(true);
            try {
                const raw = await rpcRef.current('comms:board', {});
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
        document.addEventListener('visibilitychange', onVisibility);

        timer = window.setTimeout(poll, 0);

        return () => {
            cancelled = true;
            if (timer !== null) window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
            triggerRef.current = null;
            // A disabled loop shows nothing it read before: the next answer starts clean.
            setState(IDLE);
            setRefreshing(false);
        };
    }, [enabled]);

    // Wake at the stale boundary so LiveKit's and Discord's readings turn "as of" on time, not at the next render.
    useEffect(() => {
        if (state.status !== 'answered') return undefined;
        const { read, receivedAt } = state;
        const liveKitLive = read.livekit.configured === true && read.livekit.source === 'live';
        const discordLive = read.discord.configured === true && read.discord.source === 'live';
        if (!liveKitLive && !discordLive) return undefined;
        const due = Math.max(0, receivedAt + DISPATCH_STALE_MS + 1 - Date.now());
        const t = window.setTimeout(() => setClock(Date.now()), due);
        return () => window.clearTimeout(t);
    }, [state]);

    const refresh = useCallback(() => {
        triggerRef.current?.();
    }, []);

    const view = useMemo<CommsBoardView>(() => (enabled ? commsBoardView(state, clock) : HIDDEN), [enabled, state, clock]);

    return { view, refreshing, refresh };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RsiCheckResult } from '../services/apiService';

// =============================================================================
// useRsiWatch — verification without a button.
// =============================================================================
// The person's job is to paste a code into their RSI bio. "I have done it" is not information
// the app needs — it can look. This hook is the looking: one read of the profile on a cadence,
// serialised (never two in flight), moving on by itself the moment the code appears.
//
// Generic over the probe so the same watcher drives the pre-session journey (auth:check_rsi
// through SessionContext.checkRsi) and the handle change (user:check_rsi_update). The probe
// answers one of FOUR honest states plus the server gate's "not yet" (`throttled`, which is not
// a look and not an attempt — the hook simply reschedules at the gate's word). A THROWN 429
// (the IP limiter's word for the same thing, from a venue of members behind one address) takes
// that same path — never the error line, never an attempt.
//
// Cadence (the brief's numbers): every 8 s; 30 s while RSI is unreachable (waiting on them, not
// hammering them); 20 s once 40 attempts have passed (~5 min — the person has probably walked away).
// A look that falls due while the tab is hidden is not taken and nothing is scheduled after it: a tab
// that comes back to the foreground looks at once. `found` stops the loop and awaits `onFound` ONCE;
// if that commit fails, its message is shown and the watching resumes.
//
// `code_absent` is the profile loading WITHOUT the code — true from the first second, before
// the person has even copied it. The canvases keep the strip in WATCHING through the early
// looks and only escalate to NOT IN THE BIO YET once it has plausibly been long enough to
// have pasted it: `codeAbsentAfterAttempts` (default 8 looks ≈ a minute, the time RSI itself
// takes to publish a bio edit). The other states surface at once — a missing handle is a
// spelling problem now, and unreachable must never look like a failure.
//
// `Date.now()` is read only inside the timer/probe callbacks (render stays pure); every timer
// and the visibility listener are cleared on disable/unmount.

export type RsiWatchPhase = 'idle' | 'watching' | 'found' | 'code_absent' | 'handle_not_found' | 'rsi_unreachable';

export interface RsiWatchOptions {
    /** One look at the profile. Throws → `error` is shown and the watching continues. */
    check: () => Promise<RsiCheckResult>;
    /** The commit, awaited once on `found` (finalize / verify-update). A throw resumes watching with its message. */
    onFound: () => Promise<void>;
    /** False parks the watcher (`phase: 'idle'`, no timers). Flipping true resets and looks at once. */
    enabled: boolean;
    intervalMs?: number;
    unreachableIntervalMs?: number;
    slowAfterAttempts?: number;
    slowIntervalMs?: number;
    codeAbsentAfterAttempts?: number;
}

export interface RsiWatch {
    phase: RsiWatchPhase;
    /** A look is in flight. */
    checking: boolean;
    /** Epoch ms of the last completed look (whatever it answered). */
    lastCheckedAt: number | null;
    /** Epoch ms of the last look RSI ANSWERED (found / code_absent / handle_not_found) — the unreachable strip's "last successful check". */
    lastReachedAt: number | null;
    /** Epoch ms of the next scheduled look; null while one is in flight, after `found`, or while a hidden tab waits to be shown. */
    nextAt: number | null;
    /** Completed looks (throttled replies are not counted). */
    attempt: number;
    /** A probe failure or a failed `onFound`, in words. Cleared by the next answered look. */
    error: string | null;
    /** Look now. Ignored while a look is in flight or after `found`. */
    checkNow: () => void;
}

export const RSI_WATCH_INTERVAL_MS = 8_000;
export const RSI_WATCH_UNREACHABLE_INTERVAL_MS = 30_000;
export const RSI_WATCH_SLOW_AFTER_ATTEMPTS = 40;
export const RSI_WATCH_SLOW_INTERVAL_MS = 20_000;
export const RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS = 8;
/** A `throttled` reply (or a 429) is never rescheduled tighter than this. */
const MIN_RESCHEDULE_MS = 1_000;
/** A 429 with no `retryAfterMs` of its own backs off this long — a shared IP's bucket refills within the minute. */
export const RSI_WATCH_THROTTLE_BACKOFF_MS = 15_000;

/**
 * A thrown probe that is a THROTTLE, not a failure: an HTTP 429 (the limiter's word), or any
 * error carrying a `retryAfterMs`. Answers how long to wait, or null for a real failure. A
 * throttle is us waiting, not the person failing — it is never shown as an error and never
 * counted as an attempt.
 */
export function throttleOf(e: unknown): { retryAfterMs: number } | null {
    if (typeof e !== 'object' || e === null) return null;
    const { status, retryAfterMs } = e as { status?: unknown; retryAfterMs?: unknown };
    const explicit = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) ? retryAfterMs : null;
    if (status === 429) return { retryAfterMs: explicit ?? RSI_WATCH_THROTTLE_BACKOFF_MS };
    if (explicit !== null) return { retryAfterMs: explicit };
    return null;
}

interface WatchState {
    phase: RsiWatchPhase;
    checking: boolean;
    lastCheckedAt: number | null;
    lastReachedAt: number | null;
    nextAt: number | null;
    attempt: number;
    error: string | null;
}

const INITIAL: WatchState = {
    phase: 'watching',
    checking: false,
    lastCheckedAt: null,
    lastReachedAt: null,
    nextAt: null,
    attempt: 0,
    error: null,
};

const messageOf = (e: unknown, fallback: string): string =>
    e instanceof Error && e.message ? e.message : fallback;

export function useRsiWatch({
    check,
    onFound,
    enabled,
    intervalMs = RSI_WATCH_INTERVAL_MS,
    unreachableIntervalMs = RSI_WATCH_UNREACHABLE_INTERVAL_MS,
    slowAfterAttempts = RSI_WATCH_SLOW_AFTER_ATTEMPTS,
    slowIntervalMs = RSI_WATCH_SLOW_INTERVAL_MS,
    codeAbsentAfterAttempts = RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS,
}: RsiWatchOptions): RsiWatch {
    const [state, setState] = useState<WatchState>(INITIAL);
    // The latest probe/commit without re-arming the loop when a caller passes fresh closures.
    const checkRef = useRef(check);
    const onFoundRef = useRef(onFound);
    useEffect(() => {
        checkRef.current = check;
        onFoundRef.current = onFound;
    }, [check, onFound]);
    const checkNowRef = useRef<() => void>(() => {});

    useEffect(() => {
        if (!enabled) return;
        let disposed = false;
        let inFlight = false;
        let settled = false;
        let attempt = 0;
        let codeAbsentLooks = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const clearTimer = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        };
        const cadence = () => (attempt >= slowAfterAttempts ? slowIntervalMs : intervalMs);
        const schedule = (delayMs: number, now: number) => {
            clearTimer();
            if (disposed || settled) return;
            timer = setTimeout(() => {
                timer = null;
                // A hidden tab looks no more. Nothing is scheduled; the visibility listener looks the moment it is shown.
                if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                    setState((s) => ({ ...s, nextAt: null }));
                    return;
                }
                void run();
            }, delayMs);
            setState((s) => ({ ...s, nextAt: now + delayMs }));
        };

        const run = async (): Promise<void> => {
            if (disposed || inFlight || settled) return;
            inFlight = true;
            clearTimer();
            setState((s) => ({ ...s, checking: true, nextAt: null }));

            let result: RsiCheckResult | null = null;
            let failure: string | null = null;
            try {
                result = await checkRef.current();
            } catch (e) {
                // A 429 is the limiter's "not yet", the same word as the server gate's `throttled`
                // reply — so it takes the same path: no attempt, no error, a reschedule at its word.
                const throttle = throttleOf(e);
                if (throttle) result = { status: 'throttled', retryAfterMs: throttle.retryAfterMs };
                else failure = messageOf(e, 'The check did not complete. Trying again.');
            }
            if (disposed) return;
            inFlight = false;
            const now = Date.now();

            if (result === null) {
                attempt += 1;
                setState((s) => ({ ...s, checking: false, attempt, lastCheckedAt: now, error: failure }));
                schedule(cadence(), now);
                return;
            }
            if (result.status === 'throttled') {
                setState((s) => ({ ...s, checking: false }));
                schedule(Math.max(result.retryAfterMs, MIN_RESCHEDULE_MS), now);
                return;
            }

            attempt += 1;
            if (result.status === 'found') {
                settled = true;
                setState((s) => ({ ...s, checking: false, attempt, lastCheckedAt: now, lastReachedAt: now, nextAt: null, phase: 'found', error: null }));
                try {
                    await onFoundRef.current();
                } catch (e) {
                    if (disposed) return;
                    // The commit failed (a transient server fault): say so and keep looking —
                    // the next found answer tries the commit again.
                    settled = false;
                    const later = Date.now();
                    setState((s) => ({ ...s, phase: 'watching', error: messageOf(e, 'Could not finish. Trying again.') }));
                    schedule(cadence(), later);
                }
                return;
            }
            if (result.status === 'rsi_unreachable') {
                setState((s) => ({ ...s, checking: false, attempt, lastCheckedAt: now, phase: 'rsi_unreachable', error: null }));
                schedule(unreachableIntervalMs, now);
                return;
            }
            if (result.status === 'handle_not_found') {
                setState((s) => ({ ...s, checking: false, attempt, lastCheckedAt: now, lastReachedAt: now, phase: 'handle_not_found', error: null }));
                schedule(cadence(), now);
                return;
            }
            // code_absent — the profile loaded, the code is not in it (yet).
            codeAbsentLooks += 1;
            const phase: RsiWatchPhase = codeAbsentLooks >= codeAbsentAfterAttempts ? 'code_absent' : 'watching';
            setState((s) => ({ ...s, checking: false, attempt, lastCheckedAt: now, lastReachedAt: now, phase, error: null }));
            schedule(cadence(), now);
        };

        checkNowRef.current = () => { void run(); };
        const onVisibility = () => {
            if (document.visibilityState === 'visible') void run();
        };
        document.addEventListener('visibilitychange', onVisibility);
        // Reset and take the first look on the next tick — a state write belongs in a timer or
        // an event, never in the effect body itself.
        timer = setTimeout(() => {
            setState(INITIAL);
            void run();
        }, 0);

        return () => {
            disposed = true;
            clearTimer();
            document.removeEventListener('visibilitychange', onVisibility);
            checkNowRef.current = () => {};
        };
    }, [enabled, intervalMs, unreachableIntervalMs, slowAfterAttempts, slowIntervalMs, codeAbsentAfterAttempts]);

    const checkNow = useCallback(() => { checkNowRef.current(); }, []);

    return {
        phase: enabled ? state.phase : 'idle',
        checking: state.checking,
        lastCheckedAt: state.lastCheckedAt,
        lastReachedAt: state.lastReachedAt,
        nextAt: state.nextAt,
        attempt: state.attempt,
        error: state.error,
        checkNow,
    };
}

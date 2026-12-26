// The browser's reader of the live relay: one org stream per tab on GET /api/live, read with `fetch` and a stream
// reader rather than EventSource (which gives up silently on a 401 or a 503, cannot see the status and cannot send a
// header). It imports only the wire (lib/liveWire.ts), so the browser program holds no server code through it.
//
// States: `connecting`, `open`, `closed`, `degraded`. A failed open (a 200 that is not an event stream, or that ends before
// `ready`, is one) retries with full-jitter backoff (1 s, then 2 s, `Retry-After` honoured); three in a row, no `ready`
// within 10 s of asking (a buffering proxy, or one that holds the headers too) or `end` `replaced` drop the tab into
// degraded mode, which re-reads the hot subsets while visible on a widening interval and tries the stream again about
// every 2 minutes and on focus, so a broken relay shows late data, never frozen data. The network coming back (`online`)
// asks at once, waiting or degraded.
// A 401 or 403, or `end` for the session, stops and hands over to the session layer; a 503 PLATFORM_CLOSED or `closed`
// goes to the platform signal. No byte for 60 s is a stall and reconnects. A tab hidden for 5 minutes closes its stream
// and opens it again on return. Every reopen after a drop, a stop for the session or a close, and every `resync`, runs the
// recovery after a random 0 to 3 s. `heldSince` tells the tab's return whether the stream held while it was away (open on
// the same `ready`, nothing owed, no gap in its bytes over the heartbeat and a margin), so a return reads only when it did not.
// `takeReturnRead` lets a return after the hidden close leave its read to the reopen's recovery (read once, after `ready`, so
// no write between the read and the stream is missed); a reopen that fails or goes degraded first reads once in its place.
//
// The op board opens its own stream on GET /api/live/board/<op> with the same client (`path`): it never takes the tab's
// slot (liveState and the network line read the org stream only), and the door's refusal reaches it with its words
// (`refusals`, the board adding the dispatcher's 404 and 409 to the 401 and 403 every stream stops on).

import {
    LIVE_HEADER, LIVE_HEADER_VALUE, LIVE_HEARTBEAT_MS, LIVE_PATH, parseFrame,
    type LiveEndReason,
} from './liveWire.js';

export type LiveState = 'connecting' | 'open' | 'closed' | 'degraded';
/** What the realtime-health beacon is told (lib/realtimeHealth.ts). */
export type LiveHealthStatus = 'STREAM_ERROR' | 'STREAM_STALLED' | 'DEGRADED';
/** A signal as DataCore's handlers have always taken it: `{ payload }`. */
export interface LiveMessage { payload: Record<string, unknown> }
export type LiveHandler = (message: LiveMessage) => void;
/** Why the stream stopped for the session: the door's 401 or 403, or an `end` that is not `replaced`. */
export type LiveSessionEnd = 'unauthorised' | 'forbidden' | Exclude<LiveEndReason, 'replaced'>;
/** The statuses every stream stops on rather than retries. */
export const LIVE_REFUSALS: readonly number[] = [401, 403];

/** Failed opens in a row before degraded mode. */
export const LIVE_FAILED_OPENS_TO_DEGRADE = 3;
/**
 * Backoff: full jitter under a ceiling that starts at 1 s and doubles with each failed open. The last open before degraded
 * mode waits under the highest it reaches (2 s); from there degraded mode's own retry takes over.
 */
export const LIVE_BACKOFF_BASE_MS = 1_000;
export const LIVE_BACKOFF_MAX_MS = LIVE_BACKOFF_BASE_MS * 2 ** (LIVE_FAILED_OPENS_TO_DEGRADE - 2);
/** The network coming back (`online`) asks at once, at most this often: a flapping connection is no storm of opens. */
export const LIVE_ONLINE_SPACING_MS = 10_000;
/** After `reconnect` (the server is restarting): come back after a random 0 to 10 s. */
export const LIVE_RECONNECT_SPREAD_MS = 10_000;
/** The resync after a reopen or a `resync` waits a further random 0 to 3 s (the herd after a deploy). */
export const LIVE_RESYNC_SPREAD_MS = 3_000;
/** No `ready` within this of asking (a buffering proxy, headers held, a hung door): degraded mode. */
export const LIVE_READY_DEADLINE_MS = 10_000;
/** No byte for this long is a stall: the stream is dropped and opened again. */
export const LIVE_STALL_MS = 60_000;
/** A hidden tab closes its stream after this, and opens it again on return. */
export const LIVE_HIDDEN_CLOSE_MS = 5 * 60_000;
/** After the stream stopped for the session and the session layer found it alive, the stream opens again this much later. */
export const LIVE_SESSION_RECHECK_MS = 60_000;
/** Degraded mode tries the stream again this often, jittered by a fifth (and on focus). */
export const LIVE_DEGRADED_RETRY_MS = 2 * 60_000;
/**
 * A stream held while the tab was away only if no two bytes, nor the last byte and now, lay further apart than this: the
 * server's heartbeat (25 s) and a margin. A tab whose page was frozen or whose laptop slept reads a longer gap.
 */
export const LIVE_HELD_GAP_MS = LIVE_HEARTBEAT_MS + 10_000;

/** Degraded mode's re-read interval after `elapsedMs` in it: 30 s for 2 minutes, 60 s to 10 minutes, then 120 s. */
export function degradedIntervalMs(elapsedMs: number): number {
    if (elapsedMs < 2 * 60_000) return 30_000;
    if (elapsedMs < 10 * 60_000) return 60_000;
    return 120_000;
}

/** Each degraded interval, and the degraded retry, jittered by a fifth either way. */
export function jitterFifth(ms: number, random: () => number): number {
    return Math.round(ms * (0.8 + 0.4 * random()));
}

/** The full-jitter delay before the next open after `failures` failed opens in a row (1 or more). */
export function backoffDelayMs(failures: number, random: () => number, retryAfterMs = 0): number {
    const ceiling = Math.min(LIVE_BACKOFF_MAX_MS, LIVE_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1));
    return Math.max(Math.round(random() * ceiling), retryAfterMs);
}

/** What the door answers an open with. */
const EVENT_STREAM_RE = /^text\/event-stream\b/i;

/** `Retry-After` in seconds (the only form the door sends), else 0. */
function retryAfterOf(res: Response): number {
    const raw = res.headers.get('retry-after');
    const s = raw === null ? NaN : Number(raw);
    return Number.isFinite(s) && s > 0 ? Math.min(s, 300) * 1000 : 0;
}

export interface LiveClientOptions {
    /** The stream's path (the org stream by default). */
    path?: string;
    /** Headers beside the live header, if a caller needs any. The session is the cookie, which rides as always (no page sends a bearer). */
    headers?: () => Record<string, string>;
    /** The hot-subset resync, run after the 0 to 3 s spread on every reopen after a drop and on every `resync`. */
    onRecover: () => void;
    /** A degraded round: re-read the hot subsets (only called while the tab is visible). */
    onDegradedRead: () => void;
    /**
     * The tab's return read, run once in place of the reopen's recovery when a return handed its read over (takeReturnRead)
     * and the reopen failed, went degraded, was refused at the door or ended for the session before `ready`. Absent:
     * takeReturnRead always answers false.
     */
    onReturnRead?: () => void;
    /** Statuses at the door that stop the stream rather than retry (LIVE_REFUSALS by default; a 401 is 'unauthorised'). */
    refusals?: readonly number[];
    /** The stream stopped for the session: the session layer decides (a dead session signs out). `words` is the door's
     *  refusal message when it answered one in JSON. */
    onSessionEnd: (why: LiveSessionEnd, words?: string) => void;
    /** The platform closed: the closed answer (503 PLATFORM_CLOSED, or the `closed` control's data). */
    onPlatformClosed: (answer: unknown) => void;
    onHealth?: (status: LiveHealthStatus) => void;
    onState?: (state: LiveState) => void;
    /** Seams for the tests. */
    fetch?: typeof fetch;
    random?: () => number;
}

export interface LiveClient {
    /** Register a signal handler; returns the unregister. */
    on(event: string, handler: LiveHandler): () => void;
    /**
     * Open the stream (a no-op while one is open, opening or degraded). `recover`: its first `ready` runs the recovery (the
     * tab stood behind the closed page, so what it booted with is old).
     */
    start(opts?: { recover?: boolean }): void;
    /** Close for good: no reconnect, no timer, no listener. */
    stop(): void;
    state(): LiveState;
    /**
     * Whether the stream has held since `sinceMs` (the tab hid): open on the same `ready` since before then, no drop, degraded
     * round or recovery owed, and no gap between its bytes (the last one and now included) over LIVE_HELD_GAP_MS. Every
     * signal sent since then has reached the tab, so a return need not read again. Anything else, or any doubt: false.
     */
    heldSince(sinceMs: number): boolean;
    /**
     * The tab is back and its stream was closed while hidden (the 5-minute close) and has not come up again: the reopen's
     * recovery will read the hot subsets after `ready`, so the return need not read them first. True hands the return's read
     * to the stream: the next `ready` recovers, and a reopen that fails, goes degraded, is refused at the door or ends for the
     * session before it runs onReturnRead once (a platform close reads nothing: the closed page stands).
     * False (the stream did not close while hidden, it is already back, it is stopped, or no onReturnRead): the return reads.
     */
    takeReturnRead(): boolean;
}

let currentClient: LiveClient | null = null;

/** The tab's org stream state; null where no stream runs (the portal). */
export function liveState(): LiveState | null {
    return currentClient ? currentClient.state() : null;
}

/**
 * The report sheet's network line (lib/support/envelope.ts SUPPORT_REALTIME_STATES): an open stream is connected;
 * degraded (late reads, no stream) and closed are disconnected; no stream at all says nothing, never a fault.
 */
export function liveNetworkLine(): 'connected' | 'connecting' | 'disconnected' | null {
    const state = liveState();
    if (state === 'open') return 'connected';
    if (state === 'connecting') return 'connecting';
    return state ? 'disconnected' : null;
}

export function createLiveClient(opts: LiveClientOptions): LiveClient {
    const path = opts.path ?? LIVE_PATH;
    // Only the org stream is the tab's: a board stream never moves the network line.
    const isOrgStream = path === LIVE_PATH;
    const refusals = opts.refusals ?? LIVE_REFUSALS;
    const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    const random = opts.random ?? Math.random;
    const handlers = new Map<string, Set<LiveHandler>>();

    let state: LiveState = 'closed';
    let running = false;          // started and not stopped
    let attempt: AbortController | null = null;
    let failures = 0;             // failed opens in a row
    let everOpen = false;         // a ready has been seen (so the next ready is a recovery)
    let dropped = false;          // the stream was lost since the last ready
    let degradedSince: number | null = null;
    let idleClosed = false;       // closed by the hidden-tab timer
    let owesRecovery = false;     // stopped by a close or for the session, or started where a close stood: the next ready recovers
    let readySeen = false;        // this attempt's `ready` has come
    let notBefore = 0;            // the door's Retry-After: `online` never asks sooner
    let onlineAskedAt = 0;        // the last ask `online` made
    let healthSaid = false;       // DEGRADED told once per stay
    let openedAtMs: number | null = null; // this open's `ready`; null while not open
    let lastByteAtMs = 0;         // the last bytes read
    let longGapAtMs = -Infinity;  // the last bytes that came after a gap over LIVE_HELD_GAP_MS (heldSince)
    let returnReopen = false;     // closed by the hidden-tab timer and not up again: its recovery can be the return's read
    let returnTaken = false;      // a return handed its read to that recovery (takeReturnRead): a failed reopen reads for it
    const timers = { backoff: 0, ready: 0, stall: 0, resync: 0, degradedRead: 0, degradedRetry: 0, hidden: 0 };
    type TimerKey = keyof typeof timers;

    const clear = (k: TimerKey) => { if (timers[k]) { clearTimeout(timers[k]); timers[k] = 0; } };
    const arm = (k: TimerKey, ms: number, fn: () => void) => {
        clear(k);
        timers[k] = setTimeout(() => { timers[k] = 0; fn(); }, ms) as unknown as number;
    };
    const setState = (s: LiveState) => {
        if (state === s) return;
        state = s;
        try { opts.onState?.(s); } catch { /* a listener's fault never stops the stream */ }
    };
    const health = (s: LiveHealthStatus) => { try { opts.onHealth?.(s); } catch { /* diagnostic only */ } };
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

    const abortAttempt = () => {
        const a = attempt;
        attempt = null;
        openedAtMs = null;
        clear('ready');
        clear('stall');
        if (a) { try { a.abort(); } catch { /* already gone */ } }
    };

    const scheduleRecovery = () => {
        // The recovery reads the hot subsets: a return that handed its read over is served by it.
        returnReopen = false;
        returnTaken = false;
        arm('resync', Math.round(random() * LIVE_RESYNC_SPREAD_MS), () => {
            try { opts.onRecover(); } catch { /* the reads report their own faults */ }
        });
    };

    // The reopen a return handed its read to failed, went degraded or stopped for the session before `ready`: the return's
    // read runs once now, as it would have on return (the stream's own recovery, when it comes up, reads again: a failure
    // path, as before).
    const returnReadInstead = () => {
        returnReopen = false;
        if (!returnTaken) return;
        returnTaken = false;
        try { opts.onReturnRead?.(); } catch { /* the reads report their own faults */ }
    };

    // ---- degraded mode ----
    const scheduleDegradedRead = () => {
        if (degradedSince === null) return;
        const elapsed = Date.now() - degradedSince;
        arm('degradedRead', jitterFifth(degradedIntervalMs(elapsed), random), () => {
            if (degradedSince === null) return;
            if (visible()) { try { opts.onDegradedRead(); } catch { /* the reads report their own faults */ } }
            scheduleDegradedRead();
        });
    };
    const scheduleDegradedRetry = () => {
        arm('degradedRetry', jitterFifth(LIVE_DEGRADED_RETRY_MS, random), () => {
            if (degradedSince === null || !running) return;
            if (!attempt && visible()) open();
            scheduleDegradedRetry();
        });
    };
    const enterDegraded = () => {
        abortAttempt();
        clear('backoff');
        dropped = true;
        returnReadInstead();
        if (degradedSince === null) {
            degradedSince = Date.now();
            scheduleDegradedRead();
            scheduleDegradedRetry();
        }
        setState('degraded');
        if (!healthSaid) { healthSaid = true; health('DEGRADED'); }
    };
    const leaveDegraded = () => {
        degradedSince = null;
        healthSaid = false;
        clear('degradedRead');
        clear('degradedRetry');
    };

    // ---- failures and drops ----
    const failedOpen = (retryAfterMs = 0) => {
        abortAttempt();
        if (!running) return;
        failures += 1;
        dropped = true;
        notBefore = retryAfterMs > 0 ? Date.now() + retryAfterMs : 0;
        returnReadInstead();
        if (degradedSince !== null) { setState('degraded'); return; } // the 2-minute retry, focus and online try again
        if (failures >= LIVE_FAILED_OPENS_TO_DEGRADE) { enterDegraded(); return; }
        setState('connecting');
        arm('backoff', backoffDelayMs(failures, random, retryAfterMs), open);
    };
    const lostStream = (delayMs: number) => {
        abortAttempt();
        if (!running) return;
        dropped = true;
        returnReadInstead();
        if (degradedSince !== null) { setState('degraded'); return; }
        setState('connecting');
        arm('backoff', delayMs, open);
    };
    const stopForSession = (why: LiveSessionEnd, words?: string) => {
        abortAttempt();
        // A reopen a return handed its read to, refused at the door or ended: the return's read runs now, as it would have
        // on return, before the session layer decides (a close goes to the closed page instead, and reads nothing).
        returnReadInstead();
        haltAll();
        owesRecovery = true; // the session check may start it again: the signals in between are read back
        setState('closed');
        try { opts.onSessionEnd(why, words); } catch { /* the session layer reports its own faults */ }
    };
    const stopForClose = (answer: unknown) => {
        abortAttempt();
        haltAll();
        owesRecovery = true;
        setState('closed');
        try { opts.onPlatformClosed(answer); } catch { /* the shell reports its own faults */ }
    };
    const haltAll = () => {
        running = false;
        // Stopped for the session, a close or for good: the session layer or the closed page decides; a start again recovers.
        returnReopen = false;
        returnTaken = false;
        leaveDegraded();
        for (const k of Object.keys(timers) as TimerKey[]) clear(k);
    };

    // ---- a frame ----
    const onFrame = (json: string, mine: AbortController) => {
        const frame = parseFrame(json);
        if (!frame || attempt !== mine) return;
        if ('control' in frame) {
            switch (frame.control) {
                case 'ready': {
                    clear('ready');
                    failures = 0;
                    readySeen = true;
                    const recovering = (everOpen && dropped) || degradedSince !== null || owesRecovery;
                    owesRecovery = false;
                    returnReopen = false; // up again: a later return reads for itself (a taken one recovers just below)
                    everOpen = true;
                    dropped = false;
                    idleClosed = false;
                    leaveDegraded();
                    openedAtMs = Date.now();
                    longGapAtMs = -Infinity;
                    setState('open');
                    if (recovering) scheduleRecovery();
                    return;
                }
                case 'resync': scheduleRecovery(); return;
                case 'reconnect': lostStream(Math.round(random() * LIVE_RECONNECT_SPREAD_MS)); return;
                case 'closed': stopForClose(frame.data ?? null); return;
                case 'end': {
                    const reason = frame.data?.reason;
                    if (reason === 'replaced') { failures = 0; enterDegraded(); return; }
                    const why: LiveSessionEnd = reason === 'signed_out' || reason === 'revoked' || reason === 'expired' ? reason : 'access';
                    stopForSession(why);
                    return;
                }
            }
            return;
        }
        const set = handlers.get(frame.event);
        if (!set) return;
        for (const h of [...set]) {
            try { h({ payload: frame.payload }); } catch (e) { console.warn('[Live] handler failed', frame.event, e); }
        }
    };

    // ---- the open ----
    const open = (): void => {
        if (!running || attempt) return;
        clear('backoff');
        const mine = new AbortController();
        attempt = mine;
        readySeen = false;
        if (degradedSince === null) setState('connecting');
        // `ready` must come within the deadline of ASKING, not of the headers: a proxy that holds the whole response, its
        // headers too, or a door hung on a slow admission read leaves the fetch pending, and the tab goes degraded (the
        // attempt aborted) rather than wait on it for ever.
        arm('ready', LIVE_READY_DEADLINE_MS, () => { if (attempt === mine) { failures = 0; enterDegraded(); } });
        void (async () => {
            let res: Response;
            try {
                res = await doFetch(path, {
                    method: 'GET',
                    headers: { ...(opts.headers?.() ?? {}), [LIVE_HEADER]: LIVE_HEADER_VALUE, Accept: 'text/event-stream' },
                    credentials: 'same-origin',
                    cache: 'no-store',
                    signal: mine.signal,
                });
            } catch {
                if (attempt !== mine) return;
                health('STREAM_ERROR');
                failedOpen();
                return;
            }
            if (attempt !== mine) return;
            if (refusals.includes(res.status)) {
                let words: string | undefined;
                try {
                    const body = await res.clone().json() as { message?: unknown } | null;
                    if (typeof body?.message === 'string' && body.message) words = body.message.slice(0, 300);
                } catch { /* not JSON */ }
                if (attempt !== mine) return;
                stopForSession(res.status === 401 ? 'unauthorised' : 'forbidden', words);
                return;
            }
            if (!res.ok || !res.body) {
                if (res.status === 503) {
                    let body: unknown = null;
                    try { body = await res.clone().json(); } catch { /* not JSON */ }
                    if (attempt !== mine) return;
                    if ((body as { code?: unknown } | null)?.code === 'PLATFORM_CLOSED') { stopForClose(body); return; }
                }
                health('STREAM_ERROR');
                failedOpen(retryAfterOf(res));
                return;
            }
            // A 200 that is no event stream (a proxy's page, the app's own index.html) is a failed open, never a stream.
            if (!EVENT_STREAM_RE.test(res.headers.get('content-type') ?? '')) {
                health('STREAM_ERROR');
                failedOpen();
                return;
            }
            // The headers came: `ready` is still due within the deadline armed at the ask, and a byte at least every minute.
            const bumpStall = () => arm('stall', LIVE_STALL_MS, () => {
                if (attempt !== mine) return;
                health('STREAM_STALLED');
                lostStream(backoffDelayMs(1, random));
            });
            bumpStall();
            lastByteAtMs = Date.now();
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (attempt !== mine) { try { await reader.cancel(); } catch { /* gone */ } return; }
                    if (done) break;
                    bumpStall();
                    const at = Date.now();
                    if (at - lastByteAtMs > LIVE_HELD_GAP_MS) longGapAtMs = at;
                    lastByteAtMs = at;
                    buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
                    let cut: number;
                    while ((cut = buffer.indexOf('\n\n')) !== -1) {
                        const block = buffer.slice(0, cut);
                        buffer = buffer.slice(cut + 2);
                        const data = block.split('\n')
                            .filter(l => l.startsWith('data:'))
                            .map(l => l.slice(5).replace(/^ /, ''))
                            .join('\n');
                        if (data) onFrame(data, mine);
                        if (attempt !== mine) return;
                    }
                }
            } catch {
                if (attempt !== mine) return;
            }
            if (attempt !== mine) return;
            // Ended before `ready`: it never opened, so it counts as a failed open (three in a row: degraded), never a loop
            // of immediate reopens.
            if (!readySeen) {
                health('STREAM_ERROR');
                failedOpen();
                return;
            }
            // The server closed the stream without a word: open again soon.
            lostStream(backoffDelayMs(1, random));
        })();
    };

    // ---- the tab's visibility and focus ----
    const onVisibility = () => {
        if (!running) return;
        if (document.visibilityState === 'hidden') {
            arm('hidden', LIVE_HIDDEN_CLOSE_MS, () => {
                if (!running) return;
                // A degraded tab's rounds stop too; on return it opens the stream afresh and resyncs when it comes up.
                if (degradedSince !== null) everOpen = true;
                leaveDegraded();
                idleClosed = true;
                dropped = true;
                returnReopen = true;
                abortAttempt();
                clear('backoff');
                setState('closed');
            });
            return;
        }
        clear('hidden');
        if (idleClosed) { idleClosed = false; open(); return; }
        if (degradedSince !== null && !attempt) open();
    };
    const onFocus = () => {
        if (running && degradedSince !== null && !attempt) open();
    };
    // The network came back: ask now rather than wait out the backoff or the 2 minutes. Never over an attempt already out,
    // a Retry-After still running, a tab closed while hidden, or twice in LIVE_ONLINE_SPACING_MS.
    const onOnline = () => {
        if (!running || attempt || idleClosed || (degradedSince !== null && !visible())) return;
        const nowMs = Date.now();
        if (nowMs < notBefore || nowMs - onlineAskedAt < LIVE_ONLINE_SPACING_MS) return;
        onlineAskedAt = nowMs;
        open();
    };
    let listening = false;
    const listen = (on: boolean) => {
        if (typeof document === 'undefined' || typeof window === 'undefined' || listening === on) return;
        listening = on;
        if (on) {
            document.addEventListener('visibilitychange', onVisibility);
            window.addEventListener('focus', onFocus);
            window.addEventListener('online', onOnline);
        } else {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('online', onOnline);
        }
    };

    const client: LiveClient = {
        on(event, handler) {
            let set = handlers.get(event);
            if (!set) { set = new Set(); handlers.set(event, set); }
            set.add(handler);
            return () => { handlers.get(event)?.delete(handler); };
        },
        start(startOpts) {
            if (running) return;
            running = true;
            failures = 0;
            if (startOpts?.recover) owesRecovery = true;
            if (isOrgStream) currentClient = client;
            listen(true);
            open();
            if (!visible()) onVisibility();
        },
        stop() {
            abortAttempt();
            haltAll();
            listen(false);
            setState('closed');
            if (currentClient === client) currentClient = null;
        },
        state: () => state,
        heldSince(sinceMs) {
            const nowMs = Date.now();
            return running && state === 'open' && attempt !== null && openedAtMs !== null && openedAtMs <= sinceMs
                && !dropped && !owesRecovery && degradedSince === null && timers.resync === 0
                && longGapAtMs < sinceMs && nowMs - lastByteAtMs <= LIVE_HELD_GAP_MS;
        },
        takeReturnRead() {
            if (!running || !returnReopen || !opts.onReturnRead) return false;
            returnTaken = true;
            // The reopen's `ready` recovers whatever the stream saw before the hide (a stream that never came up included).
            owesRecovery = true;
            return true;
        },
    };
    return client;
}

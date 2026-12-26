/**
 * Trailing-edge cooldown for realtime-driven refetches.
 *
 * The org realtime channels are PUBLIC topics: the anon key and the org UUID are
 * both served unauthenticated, so anyone can publish to them, and every broadcast
 * handler ultimately turns into a server fetch. This is the choke point where a
 * forged event becomes real load, which is why the bound lives in its own module
 * with its own tests rather than inline in a React context.
 *
 * COALESCE, NEVER DROP. A suppressed call is re-issued once the window closes, so
 * the last event of a legitimate burst still lands. A plain drop would lose it —
 * which is how a rate limit turns into a correctness bug: the final edit in a
 * rapid sequence is exactly the one whose state you must not miss.
 *
 * Time is injected rather than read from Date.now() so the behaviour is testable
 * without fake timers for the admit/suppress decision itself.
 */
export interface TrailingCooldown {
    /**
     * Should this call run right now?
     *
     * Returns true when the key is outside its window (and records the run).
     * Returns false when inside it, having scheduled `run` to fire once at the end
     * of the window — repeated calls inside one window collapse into that single
     * trailing invocation, always carrying the MOST RECENT arguments.
     */
    admit(key: string, now: number, run: () => void): boolean;
    /**
     * Queue a coalesced follow-up WITHOUT admitting anything and without consuming
     * budget. For a caller that has already decided to suppress this call for its
     * own reasons (a global budget, say) but still owes the trailing reconcile.
     */
    defer(key: string, now: number, run: () => void): void;
    /**
     * A second try at a read of this key that failed (lib/readRetry.ts): 0, and the caller runs it now; else how many
     * milliseconds until it may ask again, nothing having run. A free window admits it as it would any call. A trailing call
     * owed is the retry: it waits for that one to have run. `early` (the key's own read spent this window and bought nothing):
     * it is the NEXT window's call, made now, so that window is spent and what follows waits for its end. Once: a window
     * already borrowed from lends nothing. So calls and second tries together are one a window, plus one at most.
     */
    again(key: string, now: number, early: boolean): number;
    /** Cancel every pending trailing call. Call on unmount. */
    dispose(): void;
    /** Pending trailing keys — for assertions and diagnostics. */
    pending(): string[];
}

export function createTrailingCooldown(
    windowMs: number,
    schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
    cancel: (t: ReturnType<typeof setTimeout>) => void = clearTimeout,
    opts: { burst?: number } = {},
): TrailingCooldown {
    // How many calls a key may make INSIDE one window before suppression starts.
    // Defaults to 1, which is exactly the original one-per-window behaviour.
    const burst = Math.max(1, opts.burst ?? 1);
    const windows = new Map<string, { startedAt: number; used: number }>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    // The latest suppressed callback per key. Overwritten on each suppressed call so
    // the trailing invocation uses the freshest arguments, not the stalest.
    const pendingRun = new Map<string, () => void>();

    /** The suppressed branch: coalesce into one trailing call at window end. */
    const queue = (key: string, startedAt: number, now: number, run: () => void) => {
        pendingRun.set(key, run);
        if (!timers.has(key)) {
            const wait = Math.max(0, windowMs - (now - startedAt));
            timers.set(key, schedule(() => {
                timers.delete(key);
                const queued = pendingRun.get(key);
                pendingRun.delete(key);
                // The trailing call is itself a run: open a fresh window and count it,
                // so a steady flood cannot ratchet past one call per window.
                windows.set(key, { startedAt: startedAt + windowMs, used: 1 });
                queued?.();
            }, wait));
        }
    };

    return {
        admit(key, now, run) {
            const w = windows.get(key);
            if (!w || now - w.startedAt >= windowMs) {
                windows.set(key, { startedAt: now, used: 1 });
                return true;
            }
            if (w.used < burst) {
                w.used++;
                return true;
            }
            queue(key, w.startedAt, now, run);
            return false;
        },
        defer(key, now, run) {
            const w = windows.get(key);
            // No live window: open a SPENT one so the next admit() is suppressed too,
            // and time the trailing call from now.
            const startedAt = (!w || now - w.startedAt >= windowMs) ? now : w.startedAt;
            if (!w || now - w.startedAt >= windowMs) windows.set(key, { startedAt: now, used: burst });
            queue(key, startedAt, now, run);
        },
        again(key, now, early) {
            const w = windows.get(key);
            const left = w ? w.startedAt + windowMs - now : 0;
            if (timers.has(key)) return Math.max(1, left);
            if (!w || left <= 0) {
                windows.set(key, { startedAt: now, used: burst });
                return 0;
            }
            if (!early || w.startedAt > now) return left;
            windows.set(key, { startedAt: w.startedAt + windowMs, used: burst });
            return 0;
        },
        dispose() {
            for (const t of timers.values()) cancel(t);
            timers.clear();
            pendingRun.clear();
            windows.clear();
        },
        pending() {
            return [...timers.keys()];
        },
    };
}

/**
 * A fixed-window counter. Answers yes/no and nothing else.
 *
 * Deliberately has NO trailing callback, unlike createTrailingCooldown: a single
 * global callback could only re-issue the LAST suppressed domain and would silently
 * drop every other domain touched in the same window. The caller owes the coalesced
 * follow-up, per key, which is what the patch gate hands to the per-subset cooldown
 * via defer().
 */
export interface WindowBudget {
    take(now: number): boolean;
    reset(): void;
}

export function createWindowBudget(windowMs: number, max: number): WindowBudget {
    let startedAt = -Infinity;
    let used = 0;
    return {
        take(now) {
            if (now - startedAt >= windowMs) { startedAt = now; used = 1; return true; }
            if (used < max) { used++; return true; }
            return false;
        },
        reset() { startedAt = -Infinity; used = 0; },
    };
}

/**
 * A queue of DISTINCT ids, for a relay whose every record must reach its reader (an operation alert: each is its own
 * message, so a trailing call carrying the latest id would lose the ones between). `perWindow` pass at once; the rest wait
 * and pass `perWindow` a window, in the order they came. An id passes once: one waiting, or among the last 64 passed, is
 * dropped. Past `cap` waiting the oldest leaves, so the newest is always told. Every flood, whatever its ids, still costs
 * `perWindow` a window.
 */
export interface DistinctQueue {
    push(id: string, pass: () => void): void;
    dispose(): void;
}

const DISTINCT_REMEMBERED = 64;

export function createDistinctQueue(
    windowMs: number,
    perWindow: number,
    cap: number,
    now: () => number = () => Date.now(),
    schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
    cancel: (t: ReturnType<typeof setTimeout>) => void = clearTimeout,
): DistinctQueue {
    const waiting = new Map<string, () => void>();
    const passed = new Set<string>();
    let startedAt = -Infinity;
    let used = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tell = (id: string, pass: () => void) => {
        used++;
        passed.add(id);
        if (passed.size > DISTINCT_REMEMBERED) passed.delete(passed.values().next().value as string);
        pass();
    };
    const arm = (ms: number) => {
        timer = schedule(() => {
            timer = null;
            startedAt = now();
            used = 0;
            for (const [id, pass] of [...waiting].slice(0, perWindow)) {
                waiting.delete(id);
                tell(id, pass);
            }
            if (waiting.size > 0) arm(windowMs);
        }, ms);
    };

    return {
        push(id, pass) {
            if (passed.has(id) || waiting.has(id)) return;
            const at = now();
            if (timer === null && at - startedAt >= windowMs) { startedAt = at; used = 0; }
            if (used < perWindow) { tell(id, pass); return; }
            if (waiting.size >= cap) waiting.delete(waiting.keys().next().value as string);
            waiting.set(id, pass);
            if (timer === null) arm(Math.max(0, windowMs - (at - startedAt)));
        },
        dispose() {
            if (timer !== null) cancel(timer);
            timer = null;
            waiting.clear();
            passed.clear();
            startedAt = -Infinity;
            used = 0;
        },
    };
}

/**
 * The org-wide herd. One id-less signal that sends every tab of an org to re-read `main` (a settings save, a module switch, a
 * structure save, a bulk member change) used to land every tab's read in the same second: 200 tabs, 200 `main`s at once. Each
 * tab waits a random 0 to HERD_SPREAD_MS before its read, so the same reads arrive over two seconds. Only those unforced,
 * id-less reads wait: a member's own save, a forced read, a return or reconnect resync and an id-ful read stay immediate. A
 * tab is late, never frozen: the read still runs, once, through the cooldown as before.
 */
export const HERD_SPREAD_MS = 2_000;

/** This tab's wait before a herd read, from `random` (Math.random in the app; a fixed value in a test). */
export const herdSpreadMs = (random: () => number): number => Math.floor(Math.min(Math.max(random(), 0), 0.999_999) * HERD_SPREAD_MS);

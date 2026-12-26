// A signal's read that failed is asked again. A signal fires once: a 429 or a 5xx on the read it asked for used to leave the
// tab stale, with nothing to say so, until the next signal.
//
// Bounds (the app's own rate limit is why a 429 exists, so a retry must never be a second storm): one waiting retry a key,
// which keeps its time whatever fails after it; a full jitter of 2 to 6 s, the server's Retry-After honoured to 60 s, at most
// two in a row; run only as the key's own cooldown allows (lib/realtimeCooldown.ts `again`), so retries and signals together
// read a key no more often than signals alone may; and only for a failure: an answer (401, 403, 404, 410, any other 4xx, a
// closed platform) is never asked again. Pure: the caller's clock, stream and reads.

export const READ_RETRY_MIN_MS = 2_000;
export const READ_RETRY_MAX_MS = 6_000;
/** The longest Retry-After a retry waits for (the limiter's own window). */
export const READ_RETRY_AFTER_MAX_MS = 60_000;
/** Retries in a row for one key (a signal's read starts a row, a landing ends it); after them the next signal or recovery reads. */
export const READ_RETRIES_IN_A_ROW = 2;
/** A key's own retry is made early (ahead of its window) once, then not again until a read lands or this long has passed. */
export const READ_RETRY_EARLY_EVERY_MS = 60_000;

/** What services/apiService.ts puts on a read's error beside its words. */
export interface ReadFailure {
    status?: number;
    /** The server's Retry-After, in milliseconds; absent when it sent none. */
    retryAfterMs?: number;
    /** The platform is closed (503 PLATFORM_CLOSED): the closed page has the tab. */
    closed?: boolean;
}

/** A response's `Retry-After` in milliseconds (the seconds form, the only one our server sends), else 0. */
export function retryAfterMsOf(response: { headers?: { get(name: string): string | null } }): number {
    const raw = response.headers?.get?.('Retry-After') ?? null;
    const s = raw === null ? NaN : Number(raw);
    return Number.isFinite(s) && s > 0 ? s * 1000 : 0;
}

const factsOf = (error: unknown): ReadFailure => (error !== null && typeof error === 'object' ? error as ReadFailure : {});

/** A failure worth asking again: the network or an unreadable answer (no status), a timeout, the rate limit, the server's fault. */
export function isRetryableRead(error: unknown): boolean {
    const { status, closed } = factsOf(error);
    if (closed === true) return false;
    if (typeof status !== 'number') return true;
    return status === 408 || status === 429 || status >= 500;
}

/** The jitter: 0 to 4 s, so tabs told one instant never ask together. */
export const readRetrySpreadMs = (random: () => number): number => Math.round(random() * (READ_RETRY_MAX_MS - READ_RETRY_MIN_MS));

/** The server's Retry-After, to 60 s; 0 when it sent none. */
function toldMsOf(error: unknown): number {
    const { retryAfterMs } = factsOf(error);
    return typeof retryAfterMs === 'number' && retryAfterMs > 0 ? Math.min(retryAfterMs, READ_RETRY_AFTER_MAX_MS) : 0;
}

/** 2 to 6 s; with a Retry-After, that wait (to 60 s) and the spread on top. */
export function readRetryDelayMs(error: unknown, random: () => number): number {
    return Math.max(toldMsOf(error), READ_RETRY_MIN_MS) + readRetrySpreadMs(random);
}

// What a key still owes the signals it heard. A generation (lib/genGuard.ts) says which read BEGAN last; a signal is answered
// by one that LANDED. A newer read that failed answers nothing, so its having begun is no reason to forget the signal.

let heard = 0;
/** One order for the signals DataCore folds into a later read and the reads that begin (DataContext): a read that began before
 *  a signal was heard may not carry what the signal says, so it never answers it (the 2 s dedupe never drops that read). */
export const readOrder = (): number => (heard += 1);

/** `no`: nothing. `out`: a read, and the newest one is on its way and would answer it. `yes`: a read, and none is. */
export type ReadOwed = 'no' | 'out' | 'yes';

export interface ReadLedger {
    /** Read `gen` of the key began. `signal`: nobody forced it, so a signal (or a recovery) is owed its answer. */
    began(key: string, gen: number, signal: boolean): void;
    /** It landed, or the server answered it in words (a refusal): the key owes nothing up to it. */
    landed(key: string, gen: number): void;
    /** It failed: no longer on its way. (One thrown away is never the newest, the only one whose being out counts.) */
    settled(key: string, gen: number): void;
    /** A signal is owed a read no older than `gen`. */
    owe(key: string, gen: number): ReadOwed;
    owed(key: string): ReadOwed;
}

export function createReadLedger(): ReadLedger {
    const rows = new Map<string, { newest: number; out: boolean; landed: number; owed: number }>();
    const row = (key: string) => {
        let r = rows.get(key);
        if (!r) { r = { newest: 0, out: false, landed: 0, owed: 0 }; rows.set(key, r); }
        return r;
    };
    const owed = (key: string): ReadOwed => {
        const r = row(key);
        if (r.owed <= r.landed) return 'no';
        return r.out && r.newest >= r.owed ? 'out' : 'yes';
    };
    return {
        began(key, gen, signal) {
            const r = row(key);
            r.newest = gen;
            r.out = true;
            if (signal) r.owed = Math.max(r.owed, gen);
        },
        landed(key, gen) { const r = row(key); r.landed = Math.max(r.landed, gen); },
        settled(key, gen) { const r = row(key); if (r.newest === gen) r.out = false; },
        owe(key, gen) { const r = row(key); r.owed = Math.max(r.owed, gen); return owed(key); },
        owed,
    };
}

/** `go`: read now. `wait`: the tab is hidden; nothing is read until it is shown. `never`: no stream, whose recovery reads. */
export type ReadRetryVerdict = 'go' | 'wait' | 'never';

/** The read that failed, as its caller knows it. */
export interface FailedRead {
    /** What the key still owes, asked again when the retry falls due. */
    owed: () => ReadOwed;
    /** The key's own read failed (its window bought nothing), not a by-id patch of one of its rows. */
    own: boolean;
    /** A signal's or a recovery's read, not a retry: its row of retries starts here. */
    fresh: boolean;
}

export interface ReadRetryAsk extends FailedRead {
    /** Whether a read may run now, asked when the read failed and again when the retry falls due. */
    verdict: () => ReadRetryVerdict;
    /** Runs the read (0), or answers how many milliseconds until it may: nothing was run. `early`: ahead of its window. */
    run: (early: boolean) => number;
}

export interface ReadRetries {
    /** A read failed. True when a retry now stands for it. */
    failed(key: string, error: unknown, ask: ReadRetryAsk): boolean;
    /** A read of the key landed: the row of retries is over. */
    landed(key: string): void;
    /** Cancel every waiting retry (the provider leaving). */
    dispose(): void;
    /** Keys with a retry waiting, for assertions. */
    waiting(): string[];
}

interface WaitingRetry {
    timer: ReturnType<typeof setTimeout> | undefined;
    due: number;
    armedAt: number;
    own: boolean;
    ask: ReadRetryAsk;
}

export function createReadRetries(
    random: () => number = Math.random,
    schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
    cancel: (t: ReturnType<typeof setTimeout>) => void = clearTimeout,
    now: () => number = () => Date.now(),
): ReadRetries {
    const waiting = new Map<string, WaitingRetry>();
    const used = new Map<string, number>();
    const earlyAt = new Map<string, number>();

    const hold = (key: string, w: WaitingRetry, ms: number) => {
        w.due = now() + ms;
        w.timer = schedule(() => fire(key, w), ms);
        waiting.set(key, w);
    };
    const fire = (key: string, w: WaitingRetry) => {
        waiting.delete(key);
        const verdict = w.ask.verdict();
        const owed = w.ask.owed();
        if (verdict === 'never' || owed === 'no') { used.delete(key); return; }
        // Hidden, or a newer read is on its way (it may fail too): asked again, never dropped.
        if (verdict === 'wait' || owed === 'out') { hold(key, w, readRetryDelayMs(null, random)); return; }
        const before = used.get(key) ?? 0;
        // Counted before it runs: a read that fails in the same turn finds its own place in the row.
        used.set(key, before + 1);
        const early = w.own && now() - (earlyAt.get(key) ?? -Infinity) >= READ_RETRY_EARLY_EVERY_MS;
        const ms = w.ask.run(early);
        if (ms <= 0) {
            if (early) earlyAt.set(key, now());
            return;
        }
        // Not yet: the key was read since, or is about to be. A wait of its own, and no place in the row.
        used.set(key, before);
        w.armedAt = now();
        hold(key, w, ms);
    };

    return {
        failed(key, error, ask) {
            if (!isRetryableRead(error)) return false;
            if (ask.fresh) used.delete(key);
            const w = waiting.get(key);
            if (w) {
                // It keeps its time: failures closer together than the spread would push it out for ever. Only the server's own
                // Retry-After moves it out (to 60 s from when it was armed), and a read of the key itself that failed since,
                // by what leaves 2 s after it.
                const at = now();
                let due = w.due;
                if (toldMsOf(error) > 0) due = Math.max(due, Math.min(at + readRetryDelayMs(error, random), w.armedAt + READ_RETRY_AFTER_MAX_MS));
                if (ask.own) due = Math.max(due, at + READ_RETRY_MIN_MS);
                w.own = w.own || ask.own;
                w.ask = ask;
                if (due > w.due) {
                    if (w.timer !== undefined) cancel(w.timer);
                    hold(key, w, due - at);
                }
                return true;
            }
            // No stream holds nothing (the recovery reads); a hidden tab arms it, and it waits until the tab is shown.
            if ((used.get(key) ?? 0) >= READ_RETRIES_IN_A_ROW || ask.verdict() === 'never') return false;
            hold(key, { timer: undefined, due: 0, armedAt: now(), own: ask.own, ask }, readRetryDelayMs(error, random));
            return true;
        },
        landed(key) { used.delete(key); earlyAt.delete(key); },
        dispose() {
            for (const w of waiting.values()) if (w.timer !== undefined) cancel(w.timer);
            waiting.clear();
            used.clear();
            earlyAt.clear();
        },
        waiting() { return [...waiting.keys()]; },
    };
}

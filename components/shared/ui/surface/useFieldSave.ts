import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { refusalWords } from './refusalWords';
import { useFieldSaveGroupMember } from './fieldSaveGroup';

/** Where one field's save stands, for its `SaveLine`. */
export type FieldSaveState =
    | { status: 'idle' }
    | { status: 'saving' }
    | { status: 'saved'; at: number }
    | { status: 'failed'; words: string }
    | { status: 'stale'; words: string };

/** The pause after the last keystroke before a field sends. */
export const FIELD_SAVE_DELAY = 800;

/** How long "Saved 14 s ago" stays beside the field. */
export const SAVED_SHOWN_MS = 60_000;

/**
 * The line's words (People Ops interviews' `saveWords`): "Saving", "Saved just now", "Saved 14 s ago" for a minute and then
 * nothing, a failed save as "Not saved." with the server's words, a refused compare-and-set in the server's words.
 */
export function saveLineWords(s: FieldSaveState, now: number): string | null {
    switch (s.status) {
        case 'idle': return null;
        case 'saving': return 'Saving';
        case 'saved': {
            const secs = Math.max(0, Math.floor((now - s.at) / 1000));
            if (secs * 1000 >= SAVED_SHOWN_MS) return null;
            return secs < 2 ? 'Saved just now' : `Saved ${secs} s ago`;
        }
        case 'failed': return `Not saved. ${s.words}`;
        case 'stale': return s.words;
    }
}

/** One write of the field's value, with the compare-and-set token the field last read or saved (undefined: none yet). */
export type FieldSend<T> = (value: T, token: string | undefined) => Promise<unknown>;

export interface FieldSaveOptions {
    /**
     * Which record the field edits (its id). When it changes, what waits for the record left goes at once to that record's
     * send with its token, and the field starts clean on the new one: nothing typed for one record is written to another.
     */
    record?: string | number | null;
    /** The pause before a keystroke sends; 800 ms. */
    delay?: number;
    /** The compare-and-set token the record was read with. A new read's token replaces the one held. */
    token?: string | null;
    /** The token in a write's answer; by default its string `updatedAt`. */
    tokenOf?: (result: unknown) => string | null | undefined;
    /** A refused compare-and-set (the line offers Reload, not Try again); by default a code ending STALE, CHANGED or CONFLICT. */
    isStale?: (err: unknown) => boolean;
    /** The clock the saved line is stamped with (tests pass their own). */
    clock?: () => number;
}

export interface FieldSave<T> {
    state: FieldSaveState;
    /** True from a change until that value is saved: waiting, in flight, failed or refused. */
    held: boolean;
    /** A keystroke: sends after the pause, the pause restarting with each one. */
    change: (value: T) => void;
    /** A keystroke that sends only when the field is left, Enter is pressed or it unmounts (a number as it is typed). */
    hold: (value: T) => void;
    /**
     * What waits is withdrawn (the box no longer holds a value that can be sent), the pause's or one queued behind a write in
     * flight; `held` stays.
     */
    drop: () => void;
    /** Enter, a pick or a parsed number: sends now. */
    commit: (value: T) => void;
    /** Leaving the field: what waits goes now. */
    flush: () => void;
    /** Try again: the latest value, now. */
    retry: () => void;
    /** After a reload: nothing waits, the line is empty. */
    reset: () => void;
    /**
     * Resolves once no write of the field is in flight, a value queued behind it having gone too (one waiting for the pause is
     * not counted: `flush` first). A write that must follow everything the field holds waits on it.
     */
    settled: () => Promise<void>;
}

/**
 * One record's writes. A value carries the send it was typed against, so a send handed in for another record never writes
 * it. The token is the record's own: the one it was read with, then the one each save returns.
 */
interface Session<T> {
    record: string | number | null | undefined;
    send: FieldSend<T>;
    token: string | undefined;
    /** The token prop last taken; a new read replaces the held token only when this changes. */
    tokenProp: string | null | undefined;
    latest: { value: T; send: FieldSend<T> } | null;
    /** A value waits: for the pause (`timer`) or for the field to be left. */
    waiting: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    inFlight: boolean;
    queued: boolean;
    /** Bumped by reset: a write already under way lands without touching the line. */
    epoch: number;
    /** `settled` callers, told once the write in flight and anything queued behind it are done. */
    idle: Array<() => void>;
}

function newSession<T>(record: Session<T>['record'], send: FieldSend<T>, token: string | null | undefined): Session<T> {
    return { record, send, token: token ?? undefined, tokenProp: token, latest: null, waiting: false, timer: null, inFlight: false, queued: false, epoch: 0, idle: [] };
}

function clearTimer<T>(s: Session<T>) {
    if (s.timer !== null) { clearTimeout(s.timer); s.timer = null; }
}

const defaultTokenOf = (result: unknown): string | undefined => {
    const t = result !== null && typeof result === 'object' ? (result as { updatedAt?: unknown }).updatedAt : undefined;
    return typeof t === 'string' ? t : undefined;
};

const defaultIsStale = (err: unknown): boolean => {
    const code = err instanceof Error ? (err as Error & { code?: unknown }).code : undefined;
    return typeof code === 'string' && /(^|_)(STALE|CHANGED|CONFLICT)$/.test(code);
};

/**
 * A field that saves itself (lifted from `peopleOps/interviews/InterviewProtocol.tsx`). A keystroke waits `delay`; leaving
 * the field, Enter, unmounting or moving to another record sends what waits at once. One write is in flight per field: a
 * value typed while it runs waits behind it, and only the latest goes, so what is saved is what was typed last. Each write
 * carries the compare-and-set token the field last read or saved for its record. A refused write keeps the value (`held`),
 * drops anything waiting and says so: Try again (`retry`) for a failure, Reload for a refused compare-and-set.
 */
export function useFieldSave<T>(send: FieldSend<T>, options: FieldSaveOptions = {}): FieldSave<T> {
    const { record, delay = FIELD_SAVE_DELAY, token, tokenOf = defaultTokenOf, isStale = defaultIsStale, clock = Date.now } = options;
    const [state, setState] = useState<FieldSaveState>({ status: 'idle' });
    const [held, setHeld] = useState(false);
    // Another record starts with an empty line (its session is swapped in at commit, below).
    const [lineRecord, setLineRecord] = useState(record);
    if (!Object.is(lineRecord, record)) {
        setLineRecord(record);
        setHeld(false);
        setState({ status: 'idle' });
    }
    const tokenOfRef = useRef(tokenOf);
    const isStaleRef = useRef(isStale);
    const clockRef = useRef(clock);
    const [first] = useState(() => newSession(record, send, token));
    const liveRef = useRef<Session<T>>(first);
    // Records left with a write under way, until it settles: coming back to one picks its session up again.
    const parkedRef = useRef(new Map<Session<T>['record'], Session<T>>());

    const run = useCallback(async (s: Session<T>): Promise<void> => {
        if (s.inFlight) { s.queued = true; return; }
        s.inFlight = true;
        const epoch = s.epoch;
        // Only the record on screen speaks on the line; a record left still sends its last words.
        const speaks = () => liveRef.current === s && s.epoch === epoch;
        try {
            for (;;) {
                const entry = s.latest;
                if (!entry) return;
                if (speaks()) setState({ status: 'saving' });
                try {
                    // Called as a plain function: tests/realtimeBrowserChannels refuses any `.send(` in the browser program.
                    const { send: write, value } = entry;
                    const result = await write(value, s.token);
                    const next = tokenOfRef.current(result);
                    if (next) s.token = next;
                } catch (err) {
                    s.queued = false;
                    if (!speaks()) return;
                    setState(isStaleRef.current(err)
                        ? { status: 'stale', words: refusalWords(err, 'Changed by someone else.') }
                        : { status: 'failed', words: refusalWords(err, 'Check your connection and try again.') });
                    return;
                }
                if (s.epoch !== epoch) return;
                // What was typed while this write ran goes next, the latest value only.
                if (s.queued) { s.queued = false; continue; }
                if (speaks()) {
                    setHeld(s.waiting);
                    setState({ status: 'saved', at: clockRef.current() });
                }
                return;
            }
        } finally {
            s.inFlight = false;
            if (liveRef.current !== s && parkedRef.current.get(s.record) === s) parkedRef.current.delete(s.record);
            for (const done of s.idle.splice(0)) done();
        }
    }, []);

    useLayoutEffect(() => {
        tokenOfRef.current = tokenOf;
        isStaleRef.current = isStale;
        clockRef.current = clock;
        let s = liveRef.current;
        if (!Object.is(s.record, record)) {
            // Another record: what waits for the one left goes to it now (off the line), and the field starts clean. A record
            // left with a write under way keeps its session until that write settles, and coming back picks it up: one write is
            // in flight per record, the next waits behind it and goes with the token that write returns.
            const left = s;
            const parked = parkedRef.current;
            const back = parked.get(record);
            parked.delete(record);
            s = back ?? newSession(record, send, token);
            liveRef.current = s;
            if (left.waiting) { clearTimer(left); left.waiting = false; void run(left); }
            if (left.inFlight) parked.set(left.record, left);
        }
        s.send = send;
        if (token != null && token !== s.tokenProp) s.token = token;
        s.tokenProp = token;
    });

    const stage = useCallback((value: T) => {
        const s = liveRef.current;
        s.latest = { value, send: s.send };
        s.waiting = true;
        setHeld(true);
        clearTimer(s);
        return s;
    }, []);

    const change = useCallback((value: T) => {
        const s = stage(value);
        s.timer = setTimeout(() => { s.timer = null; s.waiting = false; void run(s); }, delay);
    }, [delay, run, stage]);

    const hold = useCallback((value: T) => { stage(value); }, [stage]);

    const drop = useCallback(() => {
        const s = liveRef.current;
        clearTimer(s);
        s.waiting = false;
        // A value queued behind the write in flight is withdrawn too: once the box fails its check, nothing it held goes.
        s.queued = false;
    }, []);

    const commit = useCallback((value: T) => {
        const s = stage(value);
        s.waiting = false;
        void run(s);
    }, [run, stage]);

    const flush = useCallback(() => {
        const s = liveRef.current;
        if (!s.waiting) return;
        clearTimer(s);
        s.waiting = false;
        void run(s);
    }, [run]);

    const retry = useCallback(() => {
        const s = liveRef.current;
        clearTimer(s);
        s.waiting = false;
        void run(s);
    }, [run]);

    const reset = useCallback(() => {
        const s = liveRef.current;
        clearTimer(s);
        s.epoch += 1;
        s.latest = null;
        s.waiting = false;
        s.queued = false;
        setHeld(false);
        setState({ status: 'idle' });
    }, []);

    const settled = useCallback((): Promise<void> => {
        const s = liveRef.current;
        if (!s.inFlight) return Promise.resolve();
        return new Promise<void>((resolve) => { s.idle.push(resolve); });
    }, []);

    // Unmounting sends what waits: closing a row never drops the last value typed.
    useEffect(() => () => {
        const s = liveRef.current;
        if (!s.waiting) return;
        clearTimer(s);
        s.waiting = false;
        void run(s);
    }, [run]);

    // In a row closed by one Done (`useDoneOnceSaved`): what it holds, whether its save was refused, and its flush.
    useFieldSaveGroupMember(held, state.status === 'failed' || state.status === 'stale', flush);

    return { state, held, change, hold, drop, commit, flush, retry, reset, settled };
}

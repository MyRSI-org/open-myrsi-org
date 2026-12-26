import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { refusalWords } from './refusalWords';

/**
 * How the screen reads again after an act: the read's own `reload`, or a bundle slice by name, which the hook always reads
 * with `{ force: true }` (unforced, `fetchDataSubset` returns without reading inside 2 s of the slice's last fetch, and for a
 * lazy slice not yet loaded).
 */
export type PendingReconcile = (() => unknown) | { subset: string };

export interface PendingActRequest<P> {
    /** The row or record the act is on. A second act on the same key waits for the first. */
    key: string;
    /** What the screen shows for `key` from the press until the read after the write. */
    paint: P;
    action: string;
    payload: Record<string, unknown>;
    reconcile: PendingReconcile;
}

export type PendingActResult = { ok: true; value: unknown } | { ok: false; words: string };

export interface PendingActOptions {
    /** The read the paint lies over: its `state`, or the bundle slice's array. A new object is a new read. */
    slice: unknown;
    /** The screen's `rpcAction`. */
    send: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    /** `fetchDataSubset`, for a `{ subset }` reconcile. */
    fetchDataSubset?: (subset: string, options: { force: true }) => unknown;
    /** The refusal's words when the server gave none. */
    fallback?: string;
    /**
     * 'read', for a slice that OTHER rows' reads land too: the reconcile's promise is the key's own read (it resolves once that
     * read landed), and the paint stands through every slice before it. Default 'slice': the first new slice after the write.
     */
    settlesOn?: 'slice' | 'read';
}

export interface PendingAct<P> {
    act: (request: PendingActRequest<P>) => Promise<PendingActResult>;
    /** Every painted key and its paint. */
    pending: ReadonlyMap<string, P>;
    /** The paint for `key` while one is held, otherwise the read's own value. */
    shown: <T>(key: string, read: T) => T | P;
    /** The server's words for a key whose last act was refused, until its next act. */
    refusals: ReadonlyMap<string, string>;
}

interface Overlay<P> { paint: P; settled: boolean }

/**
 * Paint first, reconcile after (lifted from `academy/runs/useAttendanceMarks.ts`). An act paints its result over the screen's
 * read at once, sends through `rpcAction`, then reads again. The paint goes with the first NEW slice after the write settled,
 * never when the read's promise resolves: a superseded read resolves without applying and would put the old slice back on
 * screen. With `settlesOn: 'read'` it goes once the key's own read has resolved AND a new slice has landed since the answer,
 * so another row's read landing first never takes it. A refusal takes the paint back, drops what waits behind it on that key,
 * reads again and returns the server's words for the row (`refusalWords`). One act at a time per key: a second waits for the
 * first.
 */
export function usePendingAct<P>({ slice, send, fetchDataSubset, fallback = "That didn't go through. Try again.", settlesOn = 'slice' }: PendingActOptions): PendingAct<P> {
    const [overlay, setOverlay] = useState<ReadonlyMap<string, Overlay<P>>>(() => new Map());
    const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(() => new Map());
    const [seenSlice, setSeenSlice] = useState(slice);
    if (seenSlice !== slice) {
        setSeenSlice(slice);
        if ([...overlay.values()].some((o) => o.settled)) setOverlay(new Map([...overlay].filter(([, o]) => !o.settled)));
    }

    const sendRef = useRef(send);
    const fetchRef = useRef(fetchDataSubset);
    const fallbackRef = useRef(fallback);
    const settlesOnRef = useRef(settlesOn);
    const sliceRef = useRef(slice);
    useLayoutEffect(() => {
        sendRef.current = send;
        fetchRef.current = fetchDataSubset;
        fallbackRef.current = fallback;
        settlesOnRef.current = settlesOn;
        sliceRef.current = slice;
    });
    // Per key: the chain acts wait on, how many are queued or running, and the refusal generation (a refusal bumps it, so
    // what waited behind the refused act is dropped with the refusal's words).
    const chains = useRef(new Map<string, Promise<unknown>>());
    const counts = useRef(new Map<string, number>());
    const gens = useRef(new Map<string, { gen: number; words: string }>());
    // The presses on a key, so the read of one act never settles the paint of a later one.
    const presses = useRef(new Map<string, number>());

    const reconcileNow = useCallback((r: PendingReconcile): Promise<unknown> => {
        try {
            const out = typeof r === 'function' ? r() : fetchRef.current?.(r.subset, { force: true });
            if (out instanceof Promise) return out.catch(() => undefined);
        } catch {
            // The read reports its own failure.
        }
        return Promise.resolve();
    }, []);

    const act = useCallback((request: PendingActRequest<P>): Promise<PendingActResult> => {
        const { key, paint, action, payload, reconcile } = request;
        const leave = (k: string): number => {
            const left = (counts.current.get(k) ?? 1) - 1;
            if (left <= 0) { counts.current.delete(k); chains.current.delete(k); } else counts.current.set(k, left);
            return Math.max(left, 0);
        };
        if (typeof reconcile !== 'function' && !fetchRef.current) throw new Error('usePendingAct: a { subset } reconcile needs fetchDataSubset');
        const gen = gens.current.get(key)?.gen ?? 0;
        counts.current.set(key, (counts.current.get(key) ?? 0) + 1);
        const press = (presses.current.get(key) ?? 0) + 1;
        presses.current.set(key, press);
        setOverlay((p) => new Map(p).set(key, { paint, settled: false }));
        setRefusals((p) => { if (!p.has(key)) return p; const n = new Map(p); n.delete(key); return n; });
        const prev = chains.current.get(key) ?? Promise.resolve();
        const run = prev.then(async (): Promise<PendingActResult> => {
            const refused = gens.current.get(key);
            if ((refused?.gen ?? 0) !== gen) { leave(key); return { ok: false, words: refused?.words ?? fallbackRef.current }; }
            try {
                const value = await sendRef.current(action, payload);
                if (leave(key) === 0) {
                    const settle = () => setOverlay((p) => { const o = p.get(key); return o ? new Map(p).set(key, { ...o, settled: true }) : p; });
                    if (settlesOnRef.current === 'slice') {
                        settle();
                        void reconcileNow(reconcile);
                    } else {
                        const answered = sliceRef.current;
                        void reconcileNow(reconcile).then(() => {
                            if (presses.current.get(key) !== press) return;
                            // Nothing landed yet (the read was superseded, or failed): the next slice takes it.
                            if (sliceRef.current === answered) settle();
                            else setOverlay((p) => { if (!p.has(key)) return p; const n = new Map(p); n.delete(key); return n; });
                        });
                    }
                }
                return { ok: true, value };
            } catch (err) {
                const words = refusalWords(err, fallbackRef.current);
                gens.current.set(key, { gen: gen + 1, words });
                leave(key);
                setOverlay((p) => { if (!p.has(key)) return p; const n = new Map(p); n.delete(key); return n; });
                setRefusals((p) => new Map(p).set(key, words));
                void reconcileNow(reconcile);
                return { ok: false, words };
            }
        });
        chains.current.set(key, run);
        return run;
    }, [reconcileNow]);

    const pending = useMemo(() => new Map([...overlay].map(([k, o]) => [k, o.paint] as const)), [overlay]);
    const shown = <T,>(key: string, read: T): T | P => (overlay.has(key) ? (overlay.get(key) as Overlay<P>).paint : read);
    return { act, pending, shown, refusals };
}

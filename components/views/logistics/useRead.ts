import { useCallback, useEffect, useRef, useState } from 'react';
import { useMemoryOf } from '../../../hooks/useReadMemory';
import type { RememberAsk } from '../../../lib/readMemory';

/**
 * One read's state as a panel draws it: loading (nothing known yet), ok (with the instant it was true), or
 * unavailable (it failed: never an empty list, never a zero). A reload keeps the last good answer on screen until the
 * new one lands, so a live refresh never flashes the panel empty. `remembered` marks the answer a page came back to
 * (lib/readMemory.ts): drawn as Refreshing until its read lands, and no act, form or address runs off it.
 */
export type ReadState<T> =
    | { status: 'loading' }
    | { status: 'ok'; data: T; at: number; remembered?: true }
    | { status: 'unavailable'; at: number };

export interface Read<T> {
    state: ReadState<T>;
    /** Read again (a realtime signal, a Try again, after a write). */
    reload: () => void;
}

const LOADING = { status: 'loading' } as const;

/**
 * `fetcher` runs when `enabled` and again whenever `key` changes; an answer that arrives after a newer read started
 * is dropped. Disabled, the state is `loading` and nothing is read (a panel the viewer cannot see never asks). `ask`
 * names the query where it is ruled in (lib/readMemory.ts): the page then opens on its last answer, `remembered`.
 */
export function useRead<T>(fetcher: () => Promise<T>, enabled: boolean, key = '', ask: RememberAsk | null = null): Read<T> {
    const { recalled, began, kept, failed } = useMemoryOf<T>(ask);
    const [state, setState] = useState<ReadState<T>>(() => (enabled && recalled ? { status: 'ok', data: recalled.data, at: recalled.at, remembered: true } : LOADING));
    const [tick, setTick] = useState(0);
    const fetcherRef = useRef(fetcher);
    useEffect(() => { fetcherRef.current = fetcher; });
    const seq = useRef(0);

    useEffect(() => {
        if (!enabled) return;
        const mine = ++seq.current;
        let live = true;
        const ticket = began();
        fetcherRef.current().then(
            (data) => {
                if (!live || mine !== seq.current) return;
                kept(ticket, data);
                setState({ status: 'ok', data, at: Date.now() });
            },
            (err: unknown) => {
                // Wherever the page is by now: what a refusal refused is not drawn on the way back.
                failed(ticket, err);
                if (!live || mine !== seq.current) return;
                setState({ status: 'unavailable', at: Date.now() });
            },
        );
        return () => { live = false; };
    }, [enabled, key, tick, began, kept, failed]);

    const reload = useCallback(() => setTick((n) => n + 1), []);
    return { state: state.status === 'ok' && state.remembered && recalled === null ? LOADING : state, reload };
}

/** Re-run `onSignal` (debounced) when any of these window events fire: the realtime layer's relays. */
export function useWindowSignals(onSignal: () => void, events: readonly string[], debounceMs = 800): void {
    const signalRef = useRef(onSignal);
    useEffect(() => { signalRef.current = onSignal; });
    const eventsKey = events.join('|');
    useEffect(() => {
        let timer: number | null = null;
        const fire = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => { timer = null; signalRef.current(); }, debounceMs);
        };
        const names = eventsKey.split('|').filter(Boolean);
        for (const name of names) window.addEventListener(name, fire);
        return () => {
            for (const name of names) window.removeEventListener(name, fire);
            if (timer !== null) window.clearTimeout(timer);
        };
    }, [eventsKey, debounceMs]);
}

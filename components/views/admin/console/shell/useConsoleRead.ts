import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../../services/apiService';
import { readOrder } from '../../../../../lib/readRetry';

/**
 * One console read (`/api/query?target=state&subset=…`) and what the page may say about it (a read that
 * failed is never shown as a zero or an empty list).
 *
 *   loading — nothing has arrived for this query yet (a skeleton, never a figure);
 *   ok      — the body, as `land` accepted it; `refreshing` while a newer read is out (the old body stays);
 *   error   — the read failed or its body was not the shape `land` accepts ("Couldn't read this." + Try again).
 *
 * `query` is a subset name, with its own params already encoded (`subsetQuery`); null reads nothing.
 * `refreshKey` re-reads when it changes: the console keys it on the boot-bundle slices the realtime events
 * already refresh (features, roles, settings), so no new realtime path is opened for it. A response that
 * lands after a newer read started, or after the page closed, is dropped.
 */
export type ConsoleReadState<T> =
    | { status: 'loading' }
    /** `begun`: a mark (lib/readRetry.ts `readOrder`) taken as the read began, so a page can tell what it may already hold. */
    | { status: 'ok'; data: T; refreshing: boolean; begun: number }
    | { status: 'error' };

export interface ConsoleRead<T> {
    read: ConsoleReadState<T>;
    /** Read again now (Try again, or after a write). Resolves once that read has landed. */
    retry: () => Promise<void>;
}

/** `subset` with its params (each value URL-encoded): `console_page_meta&page=people.members`. */
export function subsetQuery(subset: string, params?: Record<string, string>): string {
    if (!params) return subset;
    const q = new URLSearchParams(params).toString();
    return q ? `${subset}&${q}` : subset;
}

const LOADING = { status: 'loading' } as const;

export function useConsoleRead<T>(query: string | null, land: (raw: unknown) => T | null, refreshKey?: unknown): ConsoleRead<T> {
    // The state is keyed by the query it answers: a new query shows `loading` at once (derived below),
    // without a state write in the effect, and its first answer replaces the old body.
    const [store, setStore] = useState<{ query: string | null; read: ConsoleReadState<T> }>({ query: null, read: LOADING });
    const [tick, setTick] = useState(0);
    const landRef = useRef(land);
    useEffect(() => { landRef.current = land; });
    const seqRef = useRef(0);
    const waitersRef = useRef<Array<() => void>>([]);
    const settle = useCallback(() => {
        const waiters = waitersRef.current;
        waitersRef.current = [];
        waiters.forEach((w) => w());
    }, []);
    // A page that closes with a retry out never leaves its caller waiting.
    useEffect(() => settle, [settle]);

    useEffect(() => {
        if (query === null) return undefined;
        let cancelled = false;
        const seq = ++seqRef.current;
        void (async () => {
            // A microtask first, so nothing is written in the effect body itself (and a StrictMode re-run
            // cancels this one before it reads).
            await Promise.resolve();
            if (cancelled) return;
            setStore((prev) => (prev.query === query && prev.read.status === 'ok' ? { query, read: { ...prev.read, refreshing: true } } : prev));
            const begun = readOrder();
            let body: T | null;
            try {
                body = landRef.current(await apiService.getStateSubset(query));
            } catch {
                body = null;
            }
            if (cancelled || seq !== seqRef.current) return;
            setStore({ query, read: body === null ? { status: 'error' } : { status: 'ok', data: body, refreshing: false, begun } });
            settle();
        })();
        // A superseded read settles nobody: the read that replaced it does, when it lands.
        return () => { cancelled = true; };
    }, [query, refreshKey, tick, settle]);

    const retry = useCallback(() => new Promise<void>((resolve) => {
        if (query === null) {
            resolve();
            return;
        }
        waitersRef.current.push(resolve);
        setTick((t) => t + 1);
    }), [query]);

    const read: ConsoleReadState<T> = query !== null && store.query === query ? store.read : LOADING;
    return { read, retry };
}

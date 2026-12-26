import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../services/apiService';

/**
 * One treasury read (`/api/query?target=state&subset=finance_…`) and what the page may say about it (a read that
 * failed is never drawn as a zero or an empty list).
 *
 *   loading  nothing has arrived for this query yet (a skeleton, never a figure);
 *   ok       the body, as `land` accepted it; `refreshing` while a newer read is out (the old body stays on screen);
 *   error    the read failed or its body was not the shape `land` accepts ("Couldn't read this." + Try again).
 *
 * `query` is the subset with its params already encoded (`financeQuery`); null reads nothing. `refreshKey` re-reads
 * when it changes: the shell keys it on the finances bundle's slices, which the realtime events already patch, so no
 * new realtime path is opened. A response that lands after a newer read started, or after the page closed, is dropped.
 */
export type FinanceReadState<T> =
    | { status: 'loading' }
    | { status: 'ok'; data: T; refreshing: boolean }
    | { status: 'error' };

export interface FinanceRead<T> {
    read: FinanceReadState<T>;
    /** Read again now (Try again, or after a write). Resolves once that read has landed. */
    retry: () => Promise<void>;
}

/** `subset` with its params, each URL-encoded; empty values are left out. */
export function financeQuery(subset: string, params?: Record<string, string | undefined>): string {
    if (!params) return subset;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, v);
    const s = q.toString();
    return s ? `${subset}&${s}` : subset;
}

const LOADING = { status: 'loading' } as const;

/**
 * `started`: the first read's answer already asked for (the navigation into the page sent it, hooks/pagePrime.ts); only the hook's
 * first read lands it, and only for the query it was started as. Every later read is its own.
 */
export function useFinanceRead<T>(query: string | null, land: (raw: unknown) => T | null, refreshKey?: unknown, started?: Promise<unknown>): FinanceRead<T> {
    const [store, setStore] = useState<{ query: string | null; read: FinanceReadState<T> }>({ query: null, read: LOADING });
    const [tick, setTick] = useState(0);
    const landRef = useRef(land);
    useEffect(() => { landRef.current = land; });
    const seqRef = useRef(0);
    const startedRef = useRef(started ?? null);
    const waitersRef = useRef<Array<() => void>>([]);
    const settle = useCallback(() => {
        const waiters = waitersRef.current;
        waitersRef.current = [];
        waiters.forEach((w) => w());
    }, []);
    useEffect(() => settle, [settle]);

    useEffect(() => {
        if (query === null) return undefined;
        let cancelled = false;
        const seq = ++seqRef.current;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            const first = startedRef.current;
            startedRef.current = null;
            setStore((prev) => (prev.query === query && prev.read.status === 'ok' ? { query, read: { ...prev.read, refreshing: true } } : prev));
            let body: T | null;
            try {
                body = landRef.current(await (first ?? apiService.getStateSubset(query)));
            } catch {
                body = null;
            }
            if (cancelled || seq !== seqRef.current) return;
            setStore({ query, read: body === null ? { status: 'error' } : { status: 'ok', data: body, refreshing: false } });
            settle();
        })();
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

    const read: FinanceReadState<T> = query !== null && store.query === query ? store.read : LOADING;
    // One object per change of read or retry, so a consumer's memo (the shell) holds between renders.
    return useMemo(() => ({ read, retry }), [read, retry]);
}

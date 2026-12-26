import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import type { FinanceMoney, LedgerCursor, LedgerEntry } from '../../../../types';
import type { CursorPage } from '../../../shared/ui';
import { financeQuery } from '../useFinanceRead';
import { landMoney, landMyMoney } from './moneyModel';

/**
 * One member's money (`finance_my` for oneself, `finance_member?id=` for an officer) and the older pages of their
 * entries.
 *
 *   loading  nothing has landed yet (the section draws a skeleton, never a figure);
 *   absent   the server refused or does not know the member (403 / 404: a Client, someone gone, a module that is
 *            off). The section is not drawn at all, so "not yours" and "not there"
 *            look the same; error any other failure: the section says it could not
 *            load, never a zero; ok the body: the figures and the first page of
 *            entries.
 *
 * The entries page with the kit Pager. `loadPage(cursor)` reads the page after a cursor (the section's
 * useCursorPages holds the pages), so this hook holds only the body and its first page.
 *
 * It reads again when a notice about the viewer lands (`app:realtime:notification-update`: confirmed, rejected,
 * paid) and after the section's own writes. A response that lands after a newer read began is dropped.
 */
export type MoneySubject = { self: true } | { self: false; id: number };

export type MoneyReadState<T extends FinanceMoney> =
    | { status: 'loading' }
    | { status: 'absent' }
    | { status: 'error' }
    | { status: 'ok'; data: T };

export interface MoneyRead<T extends FinanceMoney> {
    state: MoneyReadState<T>;
    retry: () => Promise<void>;
    /** The page of entries after `cursor`; throws when it could not be read. */
    loadPage: (cursor: LedgerCursor) => Promise<CursorPage<LedgerEntry, LedgerCursor>>;
}

const subsetOf = (s: MoneySubject, cursor?: LedgerCursor | null): string => {
    const page = cursor ? { before: cursor.before, before_id: cursor.beforeId } : {};
    return s.self ? financeQuery('finance_my', page) : financeQuery('finance_member', { id: String(s.id), ...page });
};

const LOADING = { status: 'loading' } as const;

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

export function useMoneyRead<T extends FinanceMoney>(subject: MoneySubject | null): MoneyRead<T> {
    const key = subject ? (subject.self ? 'self' : `m${subject.id}`) : null;
    const subjectRef = useRef(subject);
    useEffect(() => { subjectRef.current = subject; });
    const [store, setStore] = useState<{ key: string | null; state: MoneyReadState<T> }>({ key: null, state: LOADING });
    const [tick, setTick] = useState(0);
    const seq = useRef(0);
    const waiters = useRef<Array<() => void>>([]);
    const settle = useCallback(() => {
        const w = waiters.current;
        waiters.current = [];
        w.forEach((f) => f());
    }, []);
    useEffect(() => settle, [settle]);

    useEffect(() => {
        const s = subjectRef.current;
        if (key === null || !s) return undefined;
        let cancelled = false;
        const mine = ++seq.current;
        void (async () => {
            let next: MoneyReadState<T>;
            try {
                const raw = await apiService.getStateSubset(subsetOf(s));
                const body = (s.self ? landMyMoney(raw) : landMoney(raw)) as T | null;
                next = body ? { status: 'ok', data: body } : { status: 'error' };
            } catch (err) {
                const status = statusOf(err);
                next = status === 403 || status === 404 ? { status: 'absent' } : { status: 'error' };
            }
            if (cancelled || mine !== seq.current) return;
            setStore({ key, state: next });
            settle();
        })();
        return () => { cancelled = true; };
    }, [key, tick, settle]);

    // A notice about the viewer (their claim confirmed or turned down, a payout sent) re-reads the figures.
    useEffect(() => {
        if (key === null) return undefined;
        const again = () => setTick((t) => t + 1);
        window.addEventListener('app:realtime:notification-update', again);
        return () => window.removeEventListener('app:realtime:notification-update', again);
    }, [key]);

    const retry = useCallback(() => new Promise<void>((resolve) => {
        if (key === null) {
            resolve();
            return;
        }
        waiters.current.push(resolve);
        setTick((t) => t + 1);
    }), [key]);

    const state: MoneyReadState<T> = key !== null && store.key === key ? store.state : LOADING;

    const loadPage = useCallback(async (cursor: LedgerCursor): Promise<CursorPage<LedgerEntry, LedgerCursor>> => {
        const s = subjectRef.current;
        if (!s) throw new Error('No member to read.');
        const body = landMoney(await apiService.getStateSubset(subsetOf(s, cursor)));
        if (!body || body.entries.state !== 'ok') throw new Error('The entries did not arrive.');
        return { rows: body.entries.data.rows, next: body.entries.data.next };
    }, []);

    return useMemo(() => ({ state, retry, loadPage }), [state, retry, loadPage]);
}

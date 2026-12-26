import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * A keyset-paged list read from the server: the log (`eam_log?before=`) and who didn't get one
 * message (`eam_delivery?id=&after=`). What it promises the screens.
 *
 *   - the first page on mount, and again whenever `key` changes (a new list: nothing of the old
 *     one stays on screen, not even for a frame);
 *   - `more()` appends the page after the last one, from the cursor the server wrote; one at a time;
 *   - `reload()` reads AGAIN every page on screen, from the start, chaining each cursor (a list that
 *     moves — a member acknowledging, a new thread — is re-read whole, never patched page by page),
 *     and keeps what is on screen until the new pages land: no skeleton flash, no list that shrinks
 *     back to page one under the reader;
 *   - only the newest WALK lands, and nothing lands after the screen has gone. A `more` never
 *     cancels a walk (the delivery panel's 10 s poll re-arms only when a walk settles, so a "Show
 *     more" pressed while a re-read is out must never stop it); a walk that lands after a `more`
 *     added a page while it was out walks again at the new length (its pages are one short, and
 *     landing them would take the reader's page away); a `more` that answers after a walk replaced
 *     the pages it followed reads the page after what is on screen now (a page chained from a list
 *     that is gone could skip a row);
 *   - a failure is said: `error` when nothing could be read, `refreshFailed` / `moreFailed` when a
 *     list is on screen and a later read failed — the list stays, and the screen says it may be old.
 *
 * `fetchPage` throws on a failed or unreadable read (components/views/broadcasts/eamReads.ts); it
 * is read through a ref, so a caller may pass a fresh closure each render.
 */
export interface KeysetListState<P> {
    status: 'loading' | 'ready' | 'error';
    pages: readonly P[];
    loadingMore: boolean;
    moreFailed: boolean;
    refreshFailed: boolean;
    /** When the last full read finished (landed or failed), on this tab's clock; null before the first. */
    walkedAt: number | null;
    /**
     * What the read behind `error` threw (null otherwise), so a screen can tell the server's one
     * "no longer available" (eamReads.ts EamGoneError) from a read that may succeed if tried again.
     */
    failure: unknown;
}

export interface KeysetList<P> extends KeysetListState<P> {
    /** Read every page on screen again, from the start. */
    reload: () => void;
    /** The page after the last one. A no-op at the end of the list or while one is coming. */
    more: () => void;
    /** After `error`: back to loading, and read again. */
    retry: () => void;
}

interface Held<P> extends KeysetListState<P> { key: string }

const fresh = <P,>(key: string): Held<P> => ({
    key, status: 'loading', pages: [], loadingMore: false, moreFailed: false, refreshFailed: false, walkedAt: null, failure: null,
});

export function useKeysetList<P>(
    key: string,
    fetchPage: (cursor: string | null) => Promise<P>,
    nextOf: (page: P) => string | null,
): KeysetList<P> {
    const [held, setHeld] = useState<Held<P>>(() => fresh<P>(key));
    const [nonce, setNonce] = useState(0);
    // A new list (another message's delivery): reset during render, so the old rows never paint.
    if (held.key !== key) setHeld(fresh<P>(key));

    const fetchRef = useRef(fetchPage);
    const nextRef = useRef(nextOf);
    useEffect(() => {
        fetchRef.current = fetchPage;
        nextRef.current = nextOf;
    });

    // What is on screen and which list it belongs to: the walk's length and the next cursor. Always
    // REPLACED, never mutated, so a read can tell whether the pages it followed are still the ones shown.
    const shownRef = useRef<{ key: string; pages: readonly P[] }>({ key, pages: [] });
    // Every walk takes a number; only the newest may land. A `more` takes none (it never cancels a walk).
    const walkSeqRef = useRef(0);
    const aliveRef = useRef(true);
    const moreBusyRef = useRef(false);

    useEffect(() => {
        const seq = ++walkSeqRef.current;
        let cancelled = false;
        const base = shownRef.current;
        const walk = base.key === key ? Math.max(1, base.pages.length) : 1;
        const stale = () => cancelled || !aliveRef.current || seq !== walkSeqRef.current;
        void (async () => {
            const pages: P[] = [];
            let cursor: string | null = null;
            try {
                for (let i = 0; i < walk; i += 1) {
                    const page: P = await fetchRef.current(cursor);
                    pages.push(page);
                    cursor = nextRef.current(page);
                    if (cursor === null) break;
                }
            } catch (failure) {
                if (stale()) return;
                const at = Date.now();
                setHeld((h) => {
                    if (h.key !== key) return h;
                    return h.pages.length > 0
                        ? { ...h, refreshFailed: true, loadingMore: false, walkedAt: at }
                        : { ...h, status: 'error', loadingMore: false, walkedAt: at, failure };
                });
                return;
            }
            if (stale()) return;
            if (shownRef.current !== base && shownRef.current.key === key) {
                // A "Show more" added a page while this walk was out: walk again at the new length.
                setNonce((n) => n + 1);
                return;
            }
            shownRef.current = { key, pages };
            const at = Date.now();
            setHeld((h) => (h.key !== key ? h : {
                key, status: 'ready', pages, loadingMore: false, moreFailed: false, refreshFailed: false, walkedAt: at, failure: null,
            }));
        })();
        return () => { cancelled = true; };
    }, [key, nonce]);

    // Gone: whatever answers later lands nowhere.
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);

    const reload = useCallback(() => setNonce((n) => n + 1), []);

    const retry = useCallback(() => {
        setHeld((h) => ({ ...h, status: h.pages.length > 0 ? h.status : 'loading', refreshFailed: false, failure: null }));
        setNonce((n) => n + 1);
    }, []);

    const more = useCallback(() => {
        if (moreBusyRef.current) return;
        // The page after what is on screen; read again from the new last page when a walk replaced
        // the pages this one followed before it answered.
        const read = (): void => {
            const base = shownRef.current;
            const forKey = base.key;
            const last = base.pages[base.pages.length - 1];
            const cursor = last === undefined ? null : nextRef.current(last);
            if (cursor === null) {
                // Nothing after what is shown (a walk may have brought the end on screen meanwhile).
                moreBusyRef.current = false;
                setHeld((h) => (h.key !== forKey ? h : { ...h, loadingMore: false, moreFailed: false }));
                return;
            }
            moreBusyRef.current = true;
            setHeld((h) => (h.key !== forKey ? h : { ...h, loadingMore: true, moreFailed: false }));
            fetchRef.current(cursor).then(
                (page) => {
                    if (!aliveRef.current) { moreBusyRef.current = false; return; }
                    if (shownRef.current !== base) {
                        if (shownRef.current.key === forKey) { read(); return; }
                        moreBusyRef.current = false;
                        return;
                    }
                    moreBusyRef.current = false;
                    const pages = [...base.pages, page];
                    shownRef.current = { key: forKey, pages };
                    setHeld((h) => (h.key !== forKey ? h : { ...h, pages, loadingMore: false }));
                },
                () => {
                    moreBusyRef.current = false;
                    if (!aliveRef.current || shownRef.current.key !== forKey) return;
                    setHeld((h) => (h.key !== forKey ? h : { ...h, loadingMore: false, moreFailed: true }));
                },
            );
        };
        read();
    }, []);

    return {
        status: held.status, pages: held.pages, loadingMore: held.loadingMore, moreFailed: held.moreFailed,
        refreshFailed: held.refreshFailed, walkedAt: held.walkedAt, failure: held.failure, reload, more, retry,
    };
}

const subscribeVisibility = (onChange: () => void): (() => void) => {
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
};
const readVisible = (): boolean => document.visibilityState === 'visible';

/** Whether this tab is on screen (Page Visibility), re-rendering when it changes. */
export function useDocumentVisible(): boolean {
    return useSyncExternalStore(subscribeVisibility, readVisible, () => true);
}

/**
 * Calls `onSignal` (debounced) when the realtime layer says an emergency message changed or the
 * socket came back: the window events DataCoreContext relays. Ids only ride those events; the
 * caller re-reads through its own gated read.
 */
export function useEamSignals(onSignal: () => void, events: readonly string[], debounceMs: number): void {
    const signalRef = useRef(onSignal);
    useEffect(() => { signalRef.current = onSignal; });
    const eventsKey = events.join('|');
    useEffect(() => {
        let timer: number | null = null;
        const fire = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => {
                timer = null;
                signalRef.current();
            }, debounceMs);
        };
        const names = eventsKey.split('|').filter(Boolean);
        for (const name of names) window.addEventListener(name, fire);
        return () => {
            for (const name of names) window.removeEventListener(name, fire);
            if (timer !== null) window.clearTimeout(timer);
        };
    }, [eventsKey, debounceMs]);
}

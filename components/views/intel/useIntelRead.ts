import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import apiService from '../../../services/apiService';
import { holdIntelRead } from '../../../lib/capture/heldClassified';

/**
 * One read of an Intelligence subset (a file, the watch board, the live bulletins), landed through its shape check. A read
 * on its way is `loading`; one that failed (or answered something that is not its shape) is `error`, keeping what was
 * shown, never an empty or a 0. A new query reads again from scratch; `reread` reads again in place (a realtime signal,
 * after a write); `retry` reads again after a failure. The named window events read again in place, when `accept` takes
 * them.
 */
export interface IntelRead<T> {
    status: 'loading' | 'ready' | 'error';
    data: T | null;
    error: unknown;
    reread: () => void;
    retry: () => void;
}

interface Held<T> { status: 'loading' | 'ready' | 'error'; data: T | null; error: unknown; query: string }

export function useIntelRead<T>(query: string, land: (data: unknown) => T | null, opts: { events?: readonly string[]; accept?: (ev: Event) => boolean } = {}): IntelRead<T> {
    const [nonce, setNonce] = useState(0);
    const [held, setHeld] = useState<Held<T>>({ status: 'loading', data: null, error: null, query });
    // A new query drops what the old one read, during render (no flash of the old answer under the new ask).
    if (held.query !== query) setHeld({ status: 'loading', data: null, error: null, query });
    const landRef = useRef(land);
    const acceptRef = useRef(opts.accept);
    useLayoutEffect(() => { landRef.current = land; acceptRef.current = opts.accept; });

    useEffect(() => {
        let live = true;
        apiService.getStateSubset(query)
            .then((raw: unknown) => {
                const data = landRef.current(raw);
                if (data === null) throw new Error('an answer that is not this read');
                // The handles and titles it landed join the report picture's classified net.
                holdIntelRead(query, raw);
                if (live) setHeld({ status: 'ready', data, error: null, query });
            })
            .catch((error: unknown) => { if (live) setHeld((h) => ({ ...h, status: 'error', error })); });
        return () => { live = false; };
    }, [query, nonce]);

    const reread = useCallback(() => setNonce((n) => n + 1), []);
    const retry = useCallback(() => { setHeld((h) => ({ ...h, status: 'loading' })); setNonce((n) => n + 1); }, []);

    const events = (opts.events ?? []).join('|');
    useEffect(() => {
        if (events === '') return undefined;
        const names = events.split('|');
        const on = (ev: Event) => { if (!acceptRef.current || acceptRef.current(ev)) setNonce((n) => n + 1); };
        for (const n of names) window.addEventListener(n, on);
        return () => { for (const n of names) window.removeEventListener(n, on); };
    }, [events]);

    return { status: held.status, data: held.data, error: held.error, reread, retry };
}

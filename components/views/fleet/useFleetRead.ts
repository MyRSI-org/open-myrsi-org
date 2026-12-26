import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../services/apiService';
import { useMemoryOf } from '../../../hooks/useReadMemory';
import { isRuledIn } from '../../../lib/readMemory';

/**
 * One Fleet read (`/api/query?target=state&subset=fleet_…`) as a page draws it.
 *
 *   loading      nothing has arrived yet: a skeleton, never a figure;
 *   ok           the body, as `land` accepted it (the last good body stays on screen while a newer read is out);
 *   unavailable  the read failed, or answered a shape `land` refuses: one line and Try again, never a zero or an empty list;
 *   missing      the server said 404 (the hull record's one answer for missing, foreign, private and retired-not-yours).
 *
 * It reads again whenever Fleet's realtime signal arrives (`app:realtime:fleet-update`, ids only, relayed through the
 * cooldown in DataCoreContext), so a hull changed elsewhere is re-read through the same gated path. That signal rides
 * the STAFF channel, which a member holding only fleet:manage_own never joins; so it also reads again when the tab comes
 * back into view (an officer's booking request or damage report on their hull is there when they look). An answer that
 * lands after a newer read started, or after the page closed, is dropped.
 *
 * `remembered` marks the answer a page came back to (lib/readMemory.ts), ok and drawn as Refreshing until its read lands.
 */
export const FLEET_UPDATE_EVENT = 'app:realtime:fleet-update';

/** One loading state for every read and render: a screen that paints over a read (usePendingAct) sees a new read only when one lands. */
const LOADING = { status: 'loading' } as const;

export type FleetReadState<T> =
    | { status: 'loading' }
    | { status: 'ok'; data: T; remembered?: true }
    | { status: 'unavailable' }
    | { status: 'missing' };

export interface FleetRead<T> {
    state: FleetReadState<T>;
    reload: () => void;
}

/** `subset` with its params, each URL-encoded. */
export function fleetQuery(subset: string, params?: Record<string, string | number | undefined>): string {
    if (!params) return subset;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    const s = q.toString();
    return s ? `${subset}&${s}` : subset;
}

/**
 * `hears`: which realtime signals read this again, by the relay's detail (the ids alone); absent, every one. A diagram's
 * canvas hears its own `{ diagramId }` and the id-less hull and group signals, never another diagram's. `remember`: the
 * screen opens on the subset's last answer, where it is ruled in, and marks it.
 */
export function useFleetRead<T>(query: string | null, land: (raw: unknown) => T | null, hears?: (detail: unknown) => boolean, remember = false): FleetRead<T> {
    const { recalled, began, kept, failed } = useMemoryOf<T>(query !== null && isRuledIn(query) ? { query } : null, remember);
    const [store, setStore] = useState<{ query: string | null; state: FleetReadState<T> }>(() => (
        recalled ? { query, state: { status: 'ok', data: recalled.data, remembered: true } } : { query: null, state: LOADING }
    ));
    const [tick, setTick] = useState(0);
    const landRef = useRef(land);
    const hearsRef = useRef(hears);
    useEffect(() => { landRef.current = land; hearsRef.current = hears; });
    const seqRef = useRef(0);

    useEffect(() => {
        if (query === null) return undefined;
        let cancelled = false;
        const seq = ++seqRef.current;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            const ticket = began();
            let next: FleetReadState<T>;
            let failure: unknown = null;
            try {
                const body = landRef.current(await apiService.getStateSubset(query));
                next = body === null ? { status: 'unavailable' } : { status: 'ok', data: body };
            } catch (err) {
                failure = err;
                next = (err as { status?: number } | null)?.status === 404 ? { status: 'missing' } : { status: 'unavailable' };
            }
            // Wherever the page is by now: what a refusal refused is not drawn on the way back.
            if (next.status !== 'ok') failed(ticket, failure);
            if (cancelled || seq !== seqRef.current) return;
            if (next.status === 'ok') kept(ticket, next.data);
            setStore({ query, state: next });
        })();
        return () => { cancelled = true; };
    }, [query, tick, began, kept, failed]);

    // Fleet changed somewhere (a hull, a group, a berth): read again through the gated path.
    useEffect(() => {
        if (query === null) return undefined;
        const on = (e: Event) => { if (!hearsRef.current || hearsRef.current((e as CustomEvent).detail)) setTick((t) => t + 1); };
        window.addEventListener(FLEET_UPDATE_EVENT, on);
        return () => window.removeEventListener(FLEET_UPDATE_EVENT, on);
    }, [query]);

    // Back into view: read again (the member's half hears no staff-channel signal).
    useEffect(() => {
        if (query === null) return undefined;
        const on = () => { if (document.visibilityState === 'visible') setTick((t) => t + 1); };
        document.addEventListener('visibilitychange', on);
        return () => document.removeEventListener('visibilitychange', on);
    }, [query]);

    const reload = useCallback(() => setTick((t) => t + 1), []);
    const mine: FleetReadState<T> = query !== null && store.query === query ? store.state : LOADING;
    const state: FleetReadState<T> = mine.status === 'ok' && mine.remembered && recalled === null ? LOADING : mine;
    return { state, reload };
}

/** A block of a Fleet read (`{ status: 'ok', … } | { status: 'unavailable' }`), checked. */
export const isBlock = (v: unknown): v is { status: string } => !!v && typeof v === 'object' && typeof (v as { status?: unknown }).status === 'string';

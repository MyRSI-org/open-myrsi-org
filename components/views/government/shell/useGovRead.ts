import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { createHandover } from '../../../../lib/handover';
import { readOrder } from '../../../../lib/readRetry';

/**
 *   loading nothing has landed yet; gone the server's ONE 404 (missing, another org's, or never there): the page leaves
 *   for its list; error any other failure, or an answer without the shape the screen reads: the page says it could not
 *   be read; ok the answer, kept on screen while a re-read runs (a realtime tick never flashes a skeleton).
 *
 * A RE-read that fails keeps the answer on screen and says so (`stale`, until a later read lands), so a page never passes
 * an older answer off as current after a write it just made. It reads again on `reload()` and on a Government relay the
 * caller's `relay` accepts (no kind always does: the coalesced relay names nothing). A response that lands after a newer
 * read began is dropped. `subset` null reads nothing (the caller cannot read it).
 */
export type GovReadState<T> =
    | { status: 'loading' }
    | { status: 'gone' }
    | { status: 'error' }
    | { status: 'ok'; data: T };

export interface GovRead<T> {
    state: GovReadState<T>;
    reloading: boolean;
    stale: boolean;
    reload: () => Promise<void>;
}

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/**
 * A strict read started before the screen that shows it is on screen. The first read of that subset by `useGovRead` takes it as
 * its own (once; `lib/handover.ts`: one at a time, 10 s at most). A Government change heard before it is taken drops it, as
 * does its starter leaving: the screen then reads for itself, so it never lands an answer older than a change it heard. The
 * answer itself is the same read with the same gate; only when it was sent moves.
 */
const primed = createHandover<Promise<unknown>>();

/**
 * Starts `subset`'s read for the screen that will show it (or holds `started`, the same read the navigation into the page already
 * sent, hooks/pagePrime.ts); the returned function drops it if nothing took it yet.
 */
export function primeGovRead(subset: string, started?: Promise<unknown>): () => void {
    const raw = started ?? apiService.getStateSubset(subset);
    // Taken or not, a failure here is never an unhandled rejection: the taker lands it as its own error.
    raw.catch(() => undefined);
    const drop = () => primed.drop(subset);
    primed.give(subset, raw, () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, drop));
    window.addEventListener(GOVERNMENT_UPDATE_EVENT, drop);
    return drop;
}

/** The mark taken just before each answer's read went out (lib/readRetry.ts `readOrder`), by the answer. */
const begunOf = new WeakMap<object, number>();
/** When the read that answered `data` began, for a page that draws its own saves over it; 0 for one started elsewhere. */
export const govReadBegun = (data: unknown): number => (typeof data === 'object' && data !== null ? begunOf.get(data) ?? 0 : 0);

/** One read, as the state it lands (never throws). `started`: the same read, already sent (a primed one). */
export async function fetchGovRead<T>(subset: string, land: (raw: unknown) => T | null, started?: Promise<unknown>): Promise<GovReadState<T>> {
    try {
        // A read started elsewhere has no mark of its own.
        const begun = started ? undefined : readOrder();
        const landed = land(await (started ?? apiService.getStateSubset(subset)));
        if (landed === null) return { status: 'error' };
        if (begun !== undefined && typeof landed === 'object') begunOf.set(landed, begun);
        return { status: 'ok', data: landed };
    } catch (err) {
        return statusOf(err) === 404 ? { status: 'gone' } : { status: 'error' };
    }
}

export function useGovRead<T>(
    subset: string | null,
    land: (raw: unknown) => T | null,
    relay: (detail: GovernmentUpdateDetail) => boolean = () => true,
): GovRead<T> {
    const [store, setStore] = useState<{ key: string | null; state: GovReadState<T>; stale: boolean }>({ key: subset, state: { status: 'loading' }, stale: false });
    const [reloading, setReloading] = useState(false);
    const seq = useRef(0);
    const landRef = useRef(land);
    const relayRef = useRef(relay);
    useEffect(() => { landRef.current = land; relayRef.current = relay; });

    // Lands a read unless a newer one began. A failed RE-read keeps the answer on screen, marked stale; only a first read
    // lands an error.
    const put = useCallback((mine: number, next: GovReadState<T>) => {
        if (mine !== seq.current) return;
        setReloading(false);
        setStore((s) => (next.status === 'error' && s.key === subset && s.state.status === 'ok' ? { ...s, stale: true } : { key: subset, state: next, stale: false }));
    }, [subset]);

    const reload = useCallback(async () => {
        if (subset === null) return;
        const mine = ++seq.current;
        setReloading(true);
        put(mine, await fetchGovRead(subset, (raw) => landRef.current(raw)));
    }, [subset, put]);

    useEffect(() => {
        if (subset === null) return;
        const mine = ++seq.current;
        // The first read takes a primed one where its shell started it; a reload never does.
        void fetchGovRead(subset, (raw) => landRef.current(raw), primed.take(subset) ?? undefined).then((next) => put(mine, next));
    }, [subset, put]);

    useEffect(() => {
        if (subset === null) return undefined;
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || relayRef.current(d)) void reload();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [subset, reload]);

    const mine = store.key === subset;
    return { state: mine ? store.state : { status: 'loading' }, reloading: mine && reloading, stale: mine && store.stale, reload };
}

/** A block of a read, landed only when it has the `ok | unavailable` shape (anything else is unavailable, never data). */
export function isGovBlock(v: unknown): v is { state: 'ok'; data: unknown } | { state: 'unavailable' } {
    if (!v || typeof v !== 'object') return false;
    const b = v as { state?: unknown; data?: unknown };
    return b.state === 'unavailable' || (b.state === 'ok' && 'data' in b);
}

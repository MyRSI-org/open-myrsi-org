import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';

/**
 *   loading nothing has landed yet; gone the server's ONE 404 (missing, another org's, or a draft that is not yours):
 *   the page leaves for its list; error any other failure: the page says it could not be read, never "gone"; ok the
 *   record, kept on screen while a re-read runs (a realtime tick never flashes a skeleton).
 *
 * A RE-read that fails keeps the record on screen and says so (`stale` until a later read lands): the page never passes
 * off an older answer as the current one after a write it just made. It reads again on a Government relay the caller's
 * `relayed` accepts (its own record, a record it links, or a relay that names nothing), and on `reload()` after the
 * page's own writes. A response that lands after a newer read began is dropped.
 */
export type GovRecordState<T> =
    | { status: 'loading' }
    | { status: 'gone' }
    | { status: 'error' }
    | { status: 'ok'; record: T };

export interface GovRecordRead<T> {
    state: GovRecordState<T>;
    reloading: boolean;
    stale: boolean;
    reload: () => Promise<void>;
}

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

export function useGovRecord<T>(
    // A court case and a judgment read the same way (their reader decides; ONE 404 for everyone else).
    subset: 'gov_bill' | 'gov_motion' | 'gov_order' | 'gov_case' | 'gov_judgment',
    id: string,
    land: (raw: unknown, id: string) => T | null,
    relayed: (detail: GovernmentUpdateDetail, record: T | null) => boolean,
    // A court case and a judgment show no office, so a `structure` relay (an office or branch edited) does not re-read
    // them.
    opts: { onStructure?: boolean } = {},
): GovRecordRead<T> {
    const [store, setStore] = useState<{ id: string; state: GovRecordState<T>; stale: boolean }>({ id, state: { status: 'loading' }, stale: false });
    const [reloading, setReloading] = useState(false);
    const seq = useRef(0);
    const landRef = useRef(land);
    const relayRef = useRef(relayed);
    const recordRef = useRef<T | null>(null);
    const onStructure = opts.onStructure !== false;
    useEffect(() => { landRef.current = land; relayRef.current = relayed; });

    const fetchOne = useCallback(async (): Promise<GovRecordState<T>> => {
        try {
            const landed = landRef.current(await apiService.getStateSubset(`${subset}&id=${encodeURIComponent(id)}`), id);
            return landed ? { status: 'ok', record: landed } : { status: 'error' };
        } catch (err) {
            return statusOf(err) === 404 ? { status: 'gone' } : { status: 'error' };
        }
    }, [subset, id]);

    // Lands a read unless a newer one began. A failed RE-read keeps the record on screen, marked stale.
    const put = useCallback((mine: number, next: GovRecordState<T>) => {
        if (mine !== seq.current) return;
        setReloading(false);
        setStore((s) => (next.status === 'error' && s.id === id && s.state.status === 'ok' ? { ...s, stale: true } : { id, state: next, stale: false }));
    }, [id]);

    const reload = useCallback(async () => {
        const mine = ++seq.current;
        setReloading(true);
        put(mine, await fetchOne());
    }, [fetchOne, put]);

    useEffect(() => {
        const mine = ++seq.current;
        void fetchOne().then((next) => put(mine, next));
    }, [fetchOne, put]);

    const record = store.id === id && store.state.status === 'ok' ? store.state.record : null;
    useEffect(() => { recordRef.current = record; }, [record]);

    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || (onStructure && d.kind === 'structure') || relayRef.current(d, recordRef.current)) void reload();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [reload, onStructure]);

    const mine = store.id === id;
    return { state: mine ? store.state : { status: 'loading' }, reloading, stale: mine && store.stale, reload };
}

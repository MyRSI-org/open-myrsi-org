import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useWarehouse } from '../../../contexts/WarehouseContext';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import type { WarehouseCatalogItem, WarehouseOverview, WarehouseRequest, WarehouseStock } from '../../../types';
import { STOCK_READ_CAP } from './warehouseModel';

export type WarehouseStatus = 'loading' | 'ok' | 'unavailable';

export interface WarehouseData {
    status: WarehouseStatus;
    /** The org-wide figures (one SQL aggregate): exact, uncut. Null until read. */
    overview: WarehouseOverview | null;
    catalog: WarehouseCatalogItem[];
    stock: WarehouseStock[];
    /** Open asks (pending and approved). */
    requests: WarehouseRequest[];
    /** The stock read stopped short of the org's lines (it holds at most 1,000). */
    stockCut: boolean;
    reload: () => void;
}

const OVERVIEW_DEBOUNCE_MS = 600;
/** No bundle has landed: the lists on screen are the provider's empty ones. */
const NO_BUNDLE = Object.freeze({ stock: 0, requests: 0, catalog: 0 });

/**
 * The bundle answered without rows the aggregate counts: it failed (its fetch swallows errors). Asked only of a pair
 * read together in one load, never of a live patch against an older overview (fulfilling the last open ask empties
 * the list before the aggregate is re-read).
 */
export function bundleMissed(
    ov: Pick<WarehouseOverview, 'totalStocks' | 'openRequestCount' | 'catalogueCount'>,
    got: { stock: number; requests: number; catalog: number },
): boolean {
    return (ov.totalStocks > 0 && got.stock === 0)
        || (ov.openRequestCount > 0 && got.requests === 0)
        || (ov.catalogueCount > 0 && got.catalog === 0);
}

/**
 * Warehouse's data, honestly. The three lists live in WarehouseContext, kept live by the staff channel's warehouse:*
 * patches once the bundle has been read with `force` (refreshWarehouse). That read swallows a failure, so the page also
 * reads the overview aggregate, beside it: if that fails the page says Unavailable, and if the overview counts lines,
 * open asks or catalogue lines the same load's bundle came back without, the bundle failed and the page says so too,
 * never an empty warehouse and never a first-run invitation to add duplicates. The verdict is asked of the bundle's own
 * lengths as it landed (refreshWarehouse's answer), never of the lists a render commits later.
 */
export function useWarehouseData(enabled: boolean): WarehouseData {
    const { rpcAction } = useData();
    const { refreshWarehouse, warehouseCatalog, warehouseStock, warehouseRequests } = useWarehouse();
    useWatchSubset('warehouse', enabled);
    const [overview, setOverview] = useState<WarehouseOverview | null>(null);
    const [status, setStatus] = useState<WarehouseStatus>('loading');
    const [bundleFailed, setBundleFailed] = useState(false);
    const seq = useRef(0);

    const readOverview = useCallback(async (): Promise<WarehouseOverview> => {
        const ov = await rpcAction('warehouse:get_overview', {}) as WarehouseOverview | null;
        if (!ov || typeof ov.totalStocks !== 'number') throw new Error('overview');
        return ov;
    }, [rpcAction]);

    // The effect's read sets state only once it lands; a Try again shows loading first (an event, not an effect).
    const load = useCallback(() => {
        const mine = ++seq.current;
        void (async () => {
            try {
                // The bundle and the aggregate together: one wave, and a failed aggregate is the page's Unavailable.
                const [landed, ov] = await Promise.all([refreshWarehouse(), readOverview()]);
                if (mine !== seq.current) return;
                // The verdict comes from this load's pair alone (no bundle landed yet is three empty lists); a live patch
                // later never re-asks it.
                setBundleFailed(bundleMissed(ov, landed ?? NO_BUNDLE));
                setOverview(ov);
                setStatus('ok');
            } catch {
                if (mine === seq.current) setStatus('unavailable');
            }
        })();
    }, [refreshWarehouse, readOverview]);

    useEffect(() => { if (enabled) load(); }, [enabled, load]);
    const retry = useCallback(() => {
        // A failed bundle's Try again shows loading, never the empty lists it left behind.
        if (bundleFailed) { setBundleFailed(false); setStatus('loading'); } else setStatus((s) => (s === 'ok' ? s : 'loading'));
        load();
    }, [load, bundleFailed]);

    // A live patch moved the lists: re-read the aggregate (debounced) so its exact figures follow them.
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        if (!enabled || status !== 'ok') return;
        const t = window.setTimeout(() => {
            readOverview().then((ov) => setOverview(ov), () => undefined);
        }, OVERVIEW_DEBOUNCE_MS);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on the lists' identity only
    }, [warehouseStock, warehouseRequests]);

    return {
        status: status === 'ok' && bundleFailed ? 'unavailable' : status,
        overview,
        catalog: warehouseCatalog,
        stock: warehouseStock,
        requests: warehouseRequests,
        // Only a read that filled its cap can have stopped short; a shorter list is the whole of it, whatever a stale
        // aggregate still counts while a live patch lands.
        stockCut: overview !== null && warehouseStock.length >= STOCK_READ_CAP && overview.totalStocks > warehouseStock.length,
        reload: retry,
    };
}

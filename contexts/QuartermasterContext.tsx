// QuartermasterContext owns the QM domain slices (overview, catalog,
// locations, issuances, memberRecords, lowStock) that previously lived as
// LOCAL component state inside QuartermasterView — which six-RPC'd its slices
// and ran its OWN org-channel realtime subscription (a duplicate of DataCore's
// singleton `db-changes-{orgId}` channel) routing qm:* broadcasts to per-slice
// refreshers. Phase 4 moves that routing into DataCoreContext with id-ful
// single-row patches for catalog/locations/issuances.
//
// Provider order: DataCoreProvider > … > AnnouncementsProvider >
// FinancesProvider > QuartermasterProvider > DataProvider. QM must mount
// OUTSIDE Data so DataContext can call useQuartermaster() inside its body and
// route Phase-4 targeted patches through the setters below.
//
// State slices owned here (6):
//   qmOverview, qmCatalog, qmLocations, qmIssuances, qmMemberRecords, qmLowStock
//
// NOT owned here: the paginated/filtered armory inventory list — QmArmoryTab
// self-fetches it (qm:list_inventory) and re-pulls on the
// 'app:realtime:qm-armory-refresh' window event DataCore dispatches on
// inventory/issuance broadcasts (the qty aggregation lives server-side; a
// paginated, filter-scoped list is not a patchable slice).
//
// Slice loading is two-stage to preserve the view's lazy tabs:
//   'quartermaster'  (mount)  → qmOverview, qmCatalog, qmLocations, qmLowStock
//   'qm_issuances'   (tab)    → qmIssuances, qmMemberRecords
// plus aggregate refetch subsets 'qm_stock_health' / 'qm_member_records' used
// by the realtime handlers (derived slices that can't be patched by id).
//
// Feature gating: quartermaster is feature-gated per-org via
// orgMeta.features.quartermaster.enabled (DataCoreContext
// quartermasterEnabledRef, mirrored in by DataContext via registerFeatureFlags).
//
// PLACES. The org's place list is org-level, outside every module switch:
// Quartermaster, Warehouse and Marketplace all read it. It lives here because
// this context already owned the location list and a new provider would need a
// change to the provider tree (DashboardApp) that belongs to. It is NOT gated
// on the quartermaster flag: the `places` subset is read with `org:places:view`
// alone, and DataCore's `places_update` handler never checks
// quartermasterEnabledRef.
//
//   places        what the last load returned. Archived places are present only
//                 when a places manager asked for them; every picker filters
//                 through activePlaces().
//   placesStatus  'idle' until the first load lands, 'error' when the first load
//                 failed or answered nothing readable. A failed REFRESH keeps the last good list ('ready').
//   placesArchivedCount  archived places the org holds (a count, never names).
//                 QM's first-run keys on active + archived, so an org whose
//                 places are all archived keeps its tabs.

import React, { createContext, useCallback, use, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import {
    QmOverview, QmCatalogItem, QmLocation, QmIssuance, QmMemberRecord, QmLowStockRow, OrgPlace,
} from '../types';

export type {
    QmOverview,
    QmCatalogItem,
    QmLocation,
    QmIssuance,
    QmMemberRecord,
    QmLowStockRow,
    OrgPlace,
} from '../types';

export type PlacesStatus = 'idle' | 'ready' | 'error';

/** The org's kit catalogue: an empty list is the org's only once it has landed. A failed refresh keeps the last good one ('ready'). */
export type QmCatalogStatus = 'loading' | 'ready' | 'error';

/** What a `places` read asks for beyond the active list. The server honours both only for a
 *  caller holding org:places:manage; DataContext remembers each for the realtime refetch. */
export interface PlacesReadOptions {
    /** Archived places too. */
    includeArchived?: boolean;
    /** What sits at each place: an org-wide scan. Only the places panel asks for it. */
    withUsage?: boolean;
}

export interface PlacesState {
    places: OrgPlace[];
    status: PlacesStatus;
    archivedCount: number;
}

const INITIAL_PLACES: PlacesState = { places: [], status: 'idle', archivedCount: 0 };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Normalise a `places` subset response. The server answers `{ places, archivedCount? }`;
 * a bare array is accepted too. Anything else is malformed and returns null, so the
 * caller keeps the last good list rather than blanking every picker.
 *
 * archivedCount: the server's number when it sends one, else the archived rows present
 * (a manager's load carries them; a viewer's carries none, so 0).
 */
export function readPlacesPayload(data: unknown): { places: OrgPlace[]; archivedCount: number } | null {
    const rows = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.places) ? data.places : null;
    if (!rows) return null;
    const places = rows.filter((r): r is OrgPlace => isRecord(r) && typeof r.id === 'number' && typeof r.name === 'string');
    const counted = isRecord(data) && typeof data.archivedCount === 'number' && Number.isFinite(data.archivedCount)
        ? Math.max(0, Math.trunc(data.archivedCount))
        : null;
    const archivedCount = counted ?? places.filter(p => !!p.archivedAt).length;
    return { places, archivedCount };
}

/** The places a picker may offer: never an archived one. History renders keep their own embeds. */
export function activePlaces<T extends { archivedAt?: string | null }>(places: readonly T[]): T[] {
    return places.filter(p => !p.archivedAt);
}

export interface QuartermasterContextValue {
    // --- State slices (6) ---
    qmOverview: QmOverview | null;
    qmCatalog: QmCatalogItem[];
    /** Whether `qmCatalog` has landed: until 'ready' an empty list says nothing about the org. */
    qmCatalogStatus: QmCatalogStatus;
    qmLocations: QmLocation[];
    qmIssuances: QmIssuance[];
    qmMemberRecords: QmMemberRecord[];
    qmLowStock: QmLowStockRow[];

    // --- State setters (DataContext is INSIDE Quartermaster; it consumes
    //     these via useQuartermaster() for Phase-4 targeted patches). ---
    setQmOverview: React.Dispatch<React.SetStateAction<QmOverview | null>>;
    setQmCatalog: React.Dispatch<React.SetStateAction<QmCatalogItem[]>>;
    setQmLocations: React.Dispatch<React.SetStateAction<QmLocation[]>>;
    setQmIssuances: React.Dispatch<React.SetStateAction<QmIssuance[]>>;
    setQmMemberRecords: React.Dispatch<React.SetStateAction<QmMemberRecord[]>>;
    setQmLowStock: React.Dispatch<React.SetStateAction<QmLowStockRow[]>>;

    // --- Refresh (mount bundle + tab-lazy issuances bundle) ---
    refreshQuartermaster: () => Promise<void> | void;
    refreshQmIssuances: () => Promise<void> | void;

    // --- Refresh registration (DataContext registers its canonical
    //     fetchDataSubset wrappers here on mount). ---
    registerRefreshQuartermaster: (fn: (opts?: { onFailed?: () => void }) => Promise<void> | void) => () => void;
    registerRefreshQmIssuances: (fn: () => Promise<void> | void) => () => void;

    // --- Places (org-level, no module gate — see the header) ---
    places: OrgPlace[];
    placesStatus: PlacesStatus;
    placesArchivedCount: number;
    /** Forced reload of the `places` subset. `includeArchived` and `withUsage` are each
     *  remembered for later realtime refetches (the last explicit answer wins). Pass
     *  `withUsage: true` only from the places panel and `false` from everywhere else. */
    refreshPlaces: (opts?: PlacesReadOptions) => Promise<void> | void;
    registerRefreshPlaces: (fn: (opts?: PlacesReadOptions) => Promise<void> | void) => () => void;
    /** DataContext lands a `places` response here (after its generation check). */
    landPlaces: (data: unknown) => void;
    /** DataContext reports a failed `places` read here. */
    failPlaces: () => void;
}

const QuartermasterContext = createContext<QuartermasterContextValue | null>(null);

export const QuartermasterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { registerSliceSetter } = useDataCore();

    // --- 6 state slices ---
    const [qmOverview, setQmOverview] = useState<QmOverview | null>(null);
    const [qmCatalog, setQmCatalog] = useState<QmCatalogItem[]>([]);
    const [qmCatalogStatus, setQmCatalogStatus] = useState<QmCatalogStatus>('loading');
    const [qmLocations, setQmLocations] = useState<QmLocation[]>([]);
    const [qmIssuances, setQmIssuances] = useState<QmIssuance[]>([]);
    const [qmMemberRecords, setQmMemberRecords] = useState<QmMemberRecord[]>([]);
    const [qmLowStock, setQmLowStock] = useState<QmLowStockRow[]>([]);

    // --- Refresh-callback registration plumbing (same pattern as
    //     WarehouseContext / FinancesContext) ---
    const refreshQuartermasterRef = useRef<((opts?: { onFailed?: () => void }) => Promise<void> | void) | null>(null);
    const refreshQmIssuancesRef = useRef<(() => Promise<void> | void) | null>(null);

    const registerRefreshQuartermaster = useCallback((fn: (opts?: { onFailed?: () => void }) => Promise<void> | void) => {
        refreshQuartermasterRef.current = fn;
        return () => {
            if (refreshQuartermasterRef.current === fn) refreshQuartermasterRef.current = null;
        };
    }, []);

    const registerRefreshQmIssuances = useCallback((fn: () => Promise<void> | void) => {
        refreshQmIssuancesRef.current = fn;
        return () => {
            if (refreshQmIssuancesRef.current === fn) refreshQmIssuancesRef.current = null;
        };
    }, []);

    const qmAskRef = useRef(0);
    const refreshQuartermaster = useCallback(async () => {
        const fn = refreshQuartermasterRef.current;
        if (!fn) return;
        const ask = ++qmAskRef.current;
        setQmCatalogStatus((s) => (s === 'error' ? 'loading' : s));
        await fn({ onFailed: () => setQmCatalogStatus((s) => (s === 'ready' ? s : 'error')) });
        // An answer without the catalogue is a failed read: the newest ask ends the wait either way.
        if (ask === qmAskRef.current) setQmCatalogStatus((s) => (s === 'loading' ? 'error' : s));
    }, []);

    const refreshQmIssuances = useCallback(async () => {
        const fn = refreshQmIssuancesRef.current;
        if (fn) await fn();
    }, []);

    // --- Places ---
    const [placesState, setPlacesState] = useState<PlacesState>(INITIAL_PLACES);
    const refreshPlacesRef = useRef<((opts?: PlacesReadOptions) => Promise<void> | void) | null>(null);

    const registerRefreshPlaces = useCallback((fn: (opts?: PlacesReadOptions) => Promise<void> | void) => {
        refreshPlacesRef.current = fn;
        return () => {
            if (refreshPlacesRef.current === fn) refreshPlacesRef.current = null;
        };
    }, []);

    const refreshPlaces = useCallback(async (opts?: PlacesReadOptions) => {
        const fn = refreshPlacesRef.current;
        if (fn) await fn(opts);
    }, []);

    const landPlaces = useCallback((data: unknown) => {
        const read = readPlacesPayload(data);
        if (!read) {
            // An answer that is not a places list is a failed read: the last good list stays, a first one is told as failed.
            setPlacesState(prev => (prev.status === 'ready' ? prev : { ...prev, status: 'error' }));
            return;
        }
        setPlacesState({ places: read.places, status: 'ready', archivedCount: read.archivedCount });
    }, []);

    const failPlaces = useCallback(() => {
        setPlacesState(prev => (prev.status === 'ready' ? prev : { ...prev, status: 'error' }));
    }, []);

    // --- Slice-setter registration (Phase 0b plumbing) ---
    // qmOverview is a nullable single object → `!== undefined` so the
    // single-slice qm_stock_health response can land without the other keys.
    useEffect(() => {
        const unregs = [
            registerSliceSetter('qmOverview', (data: any) => {
                if (data.qmOverview !== undefined) setQmOverview(data.qmOverview);
            }),
            registerSliceSetter('qmCatalog', (data: any) => {
                if (Array.isArray(data.qmCatalog)) { setQmCatalog(data.qmCatalog); setQmCatalogStatus('ready'); }
            }),
            registerSliceSetter('qmLocations', (data: any) => {
                if (data.qmLocations) setQmLocations(data.qmLocations);
            }),
            registerSliceSetter('qmIssuances', (data: any) => {
                if (data.qmIssuances) setQmIssuances(data.qmIssuances);
            }),
            registerSliceSetter('qmMemberRecords', (data: any) => {
                if (data.qmMemberRecords) setQmMemberRecords(data.qmMemberRecords);
            }),
            registerSliceSetter('qmLowStock', (data: any) => {
                if (data.qmLowStock) setQmLowStock(data.qmLowStock);
            }),
        ];
        return () => { unregs.forEach((u) => u()); };
    }, [registerSliceSetter]);

    const value = useMemo<QuartermasterContextValue>(() => ({
        // State
        qmOverview, qmCatalog, qmCatalogStatus, qmLocations, qmIssuances, qmMemberRecords, qmLowStock,
        // Setters
        setQmOverview, setQmCatalog, setQmLocations, setQmIssuances, setQmMemberRecords, setQmLowStock,
        // Refresh + registration
        refreshQuartermaster, refreshQmIssuances,
        registerRefreshQuartermaster, registerRefreshQmIssuances,
        // Places
        places: placesState.places,
        placesStatus: placesState.status,
        placesArchivedCount: placesState.archivedCount,
        refreshPlaces, registerRefreshPlaces, landPlaces, failPlaces,
    }), [
        qmOverview, qmCatalog, qmCatalogStatus, qmLocations, qmIssuances, qmMemberRecords, qmLowStock,
        refreshQuartermaster, refreshQmIssuances,
        registerRefreshQuartermaster, registerRefreshQmIssuances,
        placesState, refreshPlaces, registerRefreshPlaces, landPlaces, failPlaces,
    ]);

    return <QuartermasterContext value={value}>{children}</QuartermasterContext>;
};

export const useQuartermaster = (): QuartermasterContextValue => {
    const ctx = use(QuartermasterContext);
    if (!ctx) throw new Error('useQuartermaster must be used within a QuartermasterProvider');
    return ctx;
};

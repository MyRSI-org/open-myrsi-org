// GovernmentContext owns the government domain slices (governmentConfig,
// governmentBranches, governmentPositions, governmentPositionHolders,
// governmentElections, governmentFloor, governmentsFeatureConfig) that were
// previously embedded in DataContext. The bundle's bills and motions are gone
// (every Government page reads its own strict subset); `governmentFloor` carries
// the header's three counts, exact. This is Phase 3i of the context refactor — a
// behavior-preserving extraction and the LAST Phase 3 extraction. The shim
// invariant was: useData() still exposes every government field it carried
// before the extraction, with identical names and types; `governmentFloor` is
// read through useGovernment() only.
//
// Provider order: DataCoreProvider > MembersProvider > ConfigProvider >
// OperationsProvider > IntelProvider > HRProvider > WarehouseProvider >
// FleetProvider > GovernmentProvider > DataProvider.
// Government must mount OUTSIDE Data so DataContext can call useGovernment()
// inside its body and re-expose the government fields on its own context value.
// It mounts INSIDE FleetProvider for sibling ordering consistency with the
// other Phase 3 domain providers.
//
// State slices owned here (7):
//   governmentConfig, governmentBranches, governmentPositions,
//   governmentPositionHolders, governmentElections, governmentFloor,
//   governmentsFeatureConfig
//
// Note: governmentConfig is `GovernmentConfig | null` (per-org config that may
// not exist). governmentsFeatureConfig is the FEATURE flag config with a
// default of `{ enabled: false }`. The server payload field names are:
//   data.governmentsConfig  → setGovernmentsFeatureConfig (FEATURE config)
//   data.governmentConfig   → setGovernmentConfig          (per-org config, null-valid)
// — note the field-name mismatch between "governmentsConfig" (server) and
// "governmentsFeatureConfig" (state). Preserved here line-for-line to match the
// existing DataContext behavior.
//
// Methods owned here:
//   refreshGovernment — exposed for government-internal use after CRUD operations.
//   Currently there are NO local government CRUD methods here; government
//   mutations come through other action paths (government views call apiService
//   directly, and the slice updates come via realtime broadcast +
//   fetchDataSubset('government')). refreshGovernment is also defined locally in
//   DataContext and registered with Government via registerRefreshGovernment so
//   future government-owned CRUD methods can chain post-RPC refreshes without
//   depending on useData() (which would create a context cycle — Government is
//   mounted OUTSIDE Data). Matches the pattern used by Members / Config /
//   Operations / Intel / HR / Warehouse / Fleet / Alliances.
//
// Realtime / state hydration: Government registers EIGHT slice setters with
// DataCore — one per top-level field. Like Warehouse, Fleet, and Alliances (and
// unlike HR which nests under data.hr.*), the government server payload puts
// these fields at the top level. The setters mirror the original DataContext
// fetchDataSubset('government') inline assignments line-for-line, including the
// `!== undefined` check on governmentConfig (because null IS a valid value for
// that slice — see preservation note in the slice-setter useEffect below).
//
// Cross-context dependency: governmentsFeatureConfig is read by DataContext to
// set `governmentsEnabled` via registerFeatureFlags. After move, DataContext
// destructures it from useGovernment() and continues to call registerFeatureFlags
// as before. The useEffect that watches governmentsFeatureConfig and calls
// registerFeatureFlags continues to work — it just reads the destructured value.
// The realtime channel only registers the government_update handler when the
// flag is on; that gating lives in DataCoreContext (governmentsEnabledRef) and
// doesn't change.
//
// Cross-context optimistic updates: DataContext's optimisticUpdate has NO
// branches for government tables currently — confirmed by inspection. If
// government-specific optimistic updates land later, they should be added as new
// branches in DataContext.optimisticUpdate and use setters destructured from
// useGovernment() (matching the HR / Operations pattern).

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import {
    GovernmentConfig, GovernmentBranch, GovernmentPosition, GovernmentPositionHolder,
    GovernmentElection, GovernmentsFeatureConfig,
} from '../types';
import type { GovernmentFloorCounts } from '../lib/governmentReads';
import type { GovernmentJustice } from '../lib/justiceReads';
import { chamberLayoutsOf, type ChamberLayout } from '../lib/governmentSwitch';

// Re-exports — see types/government.ts for the canonical list. Mirrors the
// MembersContext / ConfigContext / OperationsContext / IntelContext /
// HRContext / WarehouseContext / FleetContext / AlliancesContext convention so
// domain consumers can import either from '../contexts/GovernmentContext' or
// '../types/government' interchangeably during the migration.
export type {
    GovernmentConfig,
    GovernmentBranch,
    GovernmentPosition,
    GovernmentPositionHolder,
    GovernmentElection,
    GovernmentLegislation,
    GovernmentMotion,
    GovernmentsFeatureConfig,
} from '../types';

export interface GovernmentContextValue {
    // --- State slices (7) ---
    governmentConfig: GovernmentConfig | null;
    governmentBranches: GovernmentBranch[];
    governmentPositions: GovernmentPosition[];
    governmentPositionHolders: GovernmentPositionHolder[];
    governmentElections: GovernmentElection[];
    /** The header's Elections, Legislation and Motions counts (null each; not read, or the read failed. */
    governmentFloor: GovernmentFloorCounts;
    governmentsFeatureConfig: GovernmentsFeatureConfig;
    /** The bundle's per-viewer Justice keys (each null when unread, never false for "could not tell"). */
    governmentJustice: GovernmentJustice;
    /**
     * The government chamber: each chamber's layout by branch id; a chamber not in it reads as hemicycle. Undefined until
     * a government bundle has landed (the console's Chambers waits for it; the bill page draws hemicycle).
     */
    governmentChamberLayouts?: Readonly<Record<string, ChamberLayout>>;

    // --- State setters (exposed so DataContext / future government CRUD can
    //     write through to the canonical state without going through the
    //     slice-setter registry). DataContext is INSIDE Government, so it
    //     consumes these via useGovernment() if it ever needs to. ---
    setGovernmentConfig: React.Dispatch<React.SetStateAction<GovernmentConfig | null>>;
    setGovernmentBranches: React.Dispatch<React.SetStateAction<GovernmentBranch[]>>;
    setGovernmentPositions: React.Dispatch<React.SetStateAction<GovernmentPosition[]>>;
    setGovernmentPositionHolders: React.Dispatch<React.SetStateAction<GovernmentPositionHolder[]>>;
    setGovernmentElections: React.Dispatch<React.SetStateAction<GovernmentElection[]>>;
    setGovernmentFloor: React.Dispatch<React.SetStateAction<GovernmentFloorCounts>>;
    setGovernmentsFeatureConfig: React.Dispatch<React.SetStateAction<GovernmentsFeatureConfig>>;

    // --- Refresh ---
    /** `started`: the bundle's read already sent by the navigation into the page (hooks/pagePrime.ts), landed as this one. */
    refreshGovernment: (opts?: { started?: Promise<unknown> }) => Promise<void> | void;
    /** The bundle, unless something on this page has asked for it already (components/layout/ShellGovernment.tsx). */
    readGovernmentOnce: () => void;

    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshGovernment`
     *  callback is defined. Future government-owned CRUD methods will invoke
     *  the registered fn after their RPC completes so consumers see the new
     *  state without waiting for a realtime broadcast (websocket-reconnect
     *  fallback, same intent as the existing chained fetchDataSubset('government')
     *  pattern). */
    registerRefreshGovernment: (fn: (opts?: { started?: Promise<unknown> }) => Promise<void> | void) => () => void;
}

const GovernmentContext = createContext<GovernmentContextValue | null>(null);

/** Nothing read yet. */
const NO_JUSTICE: GovernmentJustice = Object.freeze({ involvedOpen: null, mayRefer: null });
const flagOrNull = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
/** The bundle's Justice keys as the shell may read them: each a boolean, or null (never a guess). */
export function justiceOf(raw: unknown): GovernmentJustice {
    if (!raw || typeof raw !== 'object') return NO_JUSTICE;
    const j = raw as Record<string, unknown>;
    return { involvedOpen: flagOrNull(j.involvedOpen), mayRefer: flagOrNull(j.mayRefer) };
}

/** Nothing counted yet. */
const NO_FLOOR: GovernmentFloorCounts = Object.freeze({ elections: null, bills: null, motions: null });
const countOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
/** The bundle's floor as the header may draw it: each a whole count, or null. */
export function floorOf(raw: unknown): GovernmentFloorCounts {
    if (!raw || typeof raw !== 'object') return NO_FLOOR;
    const f = raw as Record<string, unknown>;
    return { elections: countOrNull(f.elections), bills: countOrNull(f.bills), motions: countOrNull(f.motions) };
}

export const GovernmentProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { registerSliceSetter } = useDataCore();

    // --- 7 state slices ---
    const [governmentConfig, setGovernmentConfig] = useState<GovernmentConfig | null>(null);
    const [governmentBranches, setGovernmentBranches] = useState<GovernmentBranch[]>([]);
    const [governmentPositions, setGovernmentPositions] = useState<GovernmentPosition[]>([]);
    const [governmentPositionHolders, setGovernmentPositionHolders] = useState<GovernmentPositionHolder[]>([]);
    const [governmentElections, setGovernmentElections] = useState<GovernmentElection[]>([]);
    const [governmentFloor, setGovernmentFloor] = useState<GovernmentFloorCounts>(NO_FLOOR);
    const [governmentsFeatureConfig, setGovernmentsFeatureConfig] = useState<GovernmentsFeatureConfig>({ enabled: false });
    const [governmentJustice, setGovernmentJustice] = useState<GovernmentJustice>(NO_JUSTICE);
    // Unread (undefined) until a government bundle lands: "not read" is never "none chosen".
    const [governmentChamberLayouts, setGovernmentChamberLayouts] = useState<Readonly<Record<string, ChamberLayout>> | undefined>(undefined);

    // --- Refresh-callback registration plumbing ---
    // DataContext defines refreshGovernment and registers it here on mount;
    // future government-owned CRUD methods will call the registered fn via ref
    // to avoid re-creating callbacks on every Data render. Same pattern as
    // MembersContext / ConfigContext / OperationsContext / IntelContext /
    // HRContext / WarehouseContext / FleetContext / AlliancesContext.
    const refreshGovernmentRef = useRef<((opts?: { started?: Promise<unknown> }) => Promise<void> | void) | null>(null);

    const registerRefreshGovernment = useCallback((fn: (opts?: { started?: Promise<unknown> }) => Promise<void> | void) => {
        refreshGovernmentRef.current = fn;
        return () => {
            if (refreshGovernmentRef.current === fn) refreshGovernmentRef.current = null;
        };
    }, []);

    const askedRef = useRef(false);
    const refreshGovernment = useCallback(async (opts?: { started?: Promise<unknown> }) => {
        const fn = refreshGovernmentRef.current;
        if (!fn) return;
        askedRef.current = true;
        await fn(opts?.started ? { started: opts.started } : undefined);
    }, []);
    const readGovernmentOnce = useCallback(() => {
        if (!askedRef.current) void refreshGovernment().catch(() => undefined);
    }, [refreshGovernment]);

    // --- Slice-setter registration (Phase 0b plumbing) ---
    // Register SEVEN slice setters keyed by their data-payload field name.
    // Like Warehouse, Fleet, and Alliances (and unlike HR which nests under
    // data.hr.*), the government server payload puts these fields at the top
    // level. Seven separate setters mirror the original DataContext
    // fetchDataSubset('government') inline assignments line-for-line:
    //
    //   if (data.governmentsConfig) setGovernmentsFeatureConfig(data.governmentsConfig);
    //   if (data.governmentConfig !== undefined) setGovernmentConfig(data.governmentConfig);
    //   if (data.governmentBranches) setGovernmentBranches(data.governmentBranches);
    //   if (data.governmentPositions) setGovernmentPositions(data.governmentPositions);
    //   if (data.governmentPositionHolders) setGovernmentPositionHolders(data.governmentPositionHolders);
    //   if (data.governmentElections) setGovernmentElections(data.governmentElections);
    //   if (data.governmentFloor) setGovernmentFloor(floorOf(data.governmentFloor));
    //
    // Note the field-name mapping for the FEATURE config: server payload uses
    // "governmentsConfig" but the state slice name is "governmentsFeatureConfig".
    // The setter is keyed under 'governmentsConfig' (server payload key) so the
    // applyStateData(data) fan-out matches the existing DataContext behavior at
    // both the 'government' subset-fetch path AND the setStateFromData
    // (data.governmentsConfig) bulk-state path.
    //
    // Note the `!== undefined` check on governmentConfig: null IS a valid value
    // for that slice (an org that hasn't configured a government yet), so the
    // setter must run when the server explicitly sends null. Preserved here
    // line-for-line.
    useEffect(() => {
        const unregFeature = registerSliceSetter('governmentsConfig', (data: any) => {
            if (data.governmentsConfig) setGovernmentsFeatureConfig(data.governmentsConfig);
        });
        const unregConfig = registerSliceSetter('governmentConfig', (data: any) => {
            if (data.governmentConfig !== undefined) setGovernmentConfig(data.governmentConfig);
        });
        const unregBranches = registerSliceSetter('governmentBranches', (data: any) => {
            if (data.governmentBranches) setGovernmentBranches(data.governmentBranches);
        });
        const unregPositions = registerSliceSetter('governmentPositions', (data: any) => {
            if (data.governmentPositions) setGovernmentPositions(data.governmentPositions);
        });
        const unregPositionHolders = registerSliceSetter('governmentPositionHolders', (data: any) => {
            if (data.governmentPositionHolders) setGovernmentPositionHolders(data.governmentPositionHolders);
        });
        const unregElections = registerSliceSetter('governmentElections', (data: any) => {
            if (data.governmentElections) setGovernmentElections(data.governmentElections);
        });
        // Only a number is a count; anything else lands as not counted (null).
        const unregFloor = registerSliceSetter('governmentFloor', (data: any) => {
            if (data.governmentFloor !== undefined) setGovernmentFloor(floorOf(data.governmentFloor));
        });
        // The viewer's Justice keys (the Justice section's involvedOpen, Refer a case's mayRefer).
        const unregJustice = registerSliceSetter('governmentJustice', (data: any) => {
            if (data.governmentJustice !== undefined) setGovernmentJustice(justiceOf(data.governmentJustice));
        });
        // The chamber layouts, landed only as a branch id to one of the four words. null is a read the server could not
        // make: it lands nothing, so the slice stays unread (the console says Couldn't read) or keeps the map already
        // landed, never "none chosen".
        const unregLayouts = registerSliceSetter('governmentChamberLayouts', (data: any) => {
            const raw = data.governmentChamberLayouts;
            if (raw !== undefined && raw !== null) setGovernmentChamberLayouts(chamberLayoutsOf(raw));
        });
        return () => {
            unregLayouts();
            unregJustice();
            unregFeature();
            unregConfig();
            unregBranches();
            unregPositions();
            unregPositionHolders();
            unregElections();
            unregFloor();
        };
    }, [registerSliceSetter]);

    const value = useMemo<GovernmentContextValue>(() => ({
        // State
        governmentConfig, governmentBranches, governmentPositions, governmentPositionHolders,
        governmentElections, governmentFloor, governmentsFeatureConfig, governmentJustice, governmentChamberLayouts,
        // Setters
        setGovernmentConfig, setGovernmentBranches, setGovernmentPositions, setGovernmentPositionHolders,
        setGovernmentElections, setGovernmentFloor, setGovernmentsFeatureConfig,
        // Refresh + registration
        refreshGovernment,
        readGovernmentOnce,
        registerRefreshGovernment,
    }), [
        governmentConfig, governmentBranches, governmentPositions, governmentPositionHolders,
        governmentElections, governmentFloor, governmentsFeatureConfig, governmentJustice, governmentChamberLayouts,
        refreshGovernment,
        readGovernmentOnce,
        registerRefreshGovernment,
    ]);

    return <GovernmentContext value={value}>{children}</GovernmentContext>;
};

export const useGovernment = (): GovernmentContextValue => {
    const ctx = use(GovernmentContext);
    if (!ctx) throw new Error('useGovernment must be used within a GovernmentProvider');
    return ctx;
};

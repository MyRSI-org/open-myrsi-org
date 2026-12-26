// IntelContext owns the live bulletins the interim adapter (lib/intelLegacyFeed.ts) lands (Intelligence's header count, the
// toast, the action list), plus the bulletin delete and refreshIntel. useData() re-exposes them under the same names. The
// Index's figures are Intelligence's own read (components/views/intel/shell/useIndexFigures.ts).
//
// Provider order: DataCoreProvider > MembersProvider > ConfigProvider >
// OperationsProvider > IntelProvider > DataProvider. Intel must mount OUTSIDE
// Data so DataContext can call useIntel() inside its body and re-expose the
// Intel fields on its own context value.
//
// DataContext owns fetchDataSubset('intel') and writes through the setters here; it registers its refreshIntel via
// registerRefreshIntel so the bulletin delete can chain a refresh. The v15 target index, the data version, the bulletin
// create and the report delete had no reader left and went in.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import type { IntelBulletin } from '../types';

// Re-exports — see types/intel.ts for the canonical list. Mirrors the
// MembersContext / ConfigContext / OperationsContext convention so domain
// consumers can import either from '../contexts/IntelContext' or
// '../types/intel' interchangeably during the migration.
export type {
    IntelBulletin,
    HydratedIntelligenceReport,
} from '../types';
export { IntelThreatLevel } from '../types';

export interface IntelContextValue {
    // --- State slices ---
    activeBulletins: IntelBulletin[];

    // --- State setter (exposed for DataContext's fetchDataSubset('intel')
    //     branch which still owns the subset-fetch dispatch table; it writes
    //     through this setter so the fetched payload lands in canonical
    //     state. Same approach as Operations.setOpsOperations. ---
    setActiveBulletins: React.Dispatch<React.SetStateAction<IntelBulletin[]>>;

    // --- The bulletin delete: no screen calls it since the action list's bulletin opens the Bulletins page; it goes
    //     with the interim feed (lib/intelLegacyFeed.ts). ---
    deleteBulletin: (id: string) => Promise<void>;
    refreshIntel: () => Promise<void> | void;

    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshIntel` callback
     *  is defined. Intel's bulletin CRUD methods invoke the registered fn after
     *  their RPC completes so consumers see the new state without waiting for a
     *  realtime broadcast (websocket-reconnect fallback, same intent as the
     *  existing chained fetchDataSubset('intel') pattern). */
    registerRefreshIntel: (fn: () => Promise<void> | void) => () => void;
}

/**
 * The live bulletins before the server has sent any: an empty list that is not a reading, told from a real "none live"
 * by identity, so a board never says "all channels clear" for a read that has not landed or failed.
 */
export const ACTIVE_BULLETINS_UNREAD: IntelBulletin[] = Object.freeze([]) as unknown as IntelBulletin[];

const IntelContext = createContext<IntelContextValue | null>(null);

export const IntelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction, registerSliceSetter } = useDataCore();

    // --- State slices ---
    const [activeBulletins, setActiveBulletins] = useState<IntelBulletin[]>(ACTIVE_BULLETINS_UNREAD);

    // --- Bulletin expiry sweep (Phase 4) --- Bulletin expiry: a bulletin passes its expires_at before the server's
    // intel_tick files it (every five minutes; it never deletes one). Indefinite bulletins carry a year-9999
    // expires_at and never match.
    useEffect(() => {
        const timer = setInterval(() => {
            const now = Date.now();
            setActiveBulletins(prev => {
                const next = prev.filter(b => !b.expiresAt || new Date(b.expiresAt).getTime() > now);
                return next.length === prev.length ? prev : next;
            });
        }, 60_000);
        return () => clearInterval(timer);
    }, []);

    // --- Refresh-callback registration plumbing ---
    // DataContext defines refreshIntel and registers it here on mount;
    // Intel's bulletin CRUD methods call the registered fn via ref to avoid
    // re-creating callbacks on every Data render. Same pattern as
    // MembersContext / ConfigContext / OperationsContext.
    const refreshIntelRef = useRef<(() => Promise<void> | void) | null>(null);

    const registerRefreshIntel = useCallback((fn: () => Promise<void> | void) => {
        refreshIntelRef.current = fn;
        return () => {
            if (refreshIntelRef.current === fn) refreshIntelRef.current = null;
        };
    }, []);

    const refreshIntel = useCallback(async () => {
        const fn = refreshIntelRef.current;
        if (fn) await fn();
    }, []);

    // --- Slice-setter registration (Phase 0b plumbing) --- Each setter applies
    // its slice of a bulk-state payload. When DataContext (or any caller)
    // invokes applyStateData(data) on DataCore, every registered setter runs
    // — populating Intel state from the response of a 'main' / 'intel' subset
    // fetch.
    useEffect(() => {
        const cleanups = [
            registerSliceSetter('activeBulletins', (data: any) => { if (data.activeBulletins) setActiveBulletins(data.activeBulletins); }),
        ];
        return () => cleanups.forEach(unreg => unreg());
    }, [registerSliceSetter]);

    // --- The bulletin delete ---
    // Same RPC action, payload shape and post-call refresh as the original; it calls
    // refreshIntel() (which dispatches through the DataContext-registered fn)
    // instead of an in-scope fetchDataSubset('intel') — semantically equivalent.
    const deleteBulletin = useCallback((id: string) =>
        rpcAction('intel:delete_bulletin', { bulletinId: id }).then(() => { void refreshIntel(); }),
    [rpcAction, refreshIntel]);

    const value = useMemo<IntelContextValue>(() => ({
        // State
        activeBulletins,
        // Setter (consumed by DataContext.fetchDataSubset('intel'))
        setActiveBulletins,
        // Delete + refresh
        deleteBulletin, refreshIntel,
        // Refresh registration
        registerRefreshIntel,
    }), [
        activeBulletins,
        deleteBulletin, refreshIntel,
        registerRefreshIntel,
    ]);

    return <IntelContext value={value}>{children}</IntelContext>;
};

/** The live bulletins the store holds, or null outside the provider (the report picture's classified net reads it). */
export const useHeldBulletins = (): IntelBulletin[] | null => use(IntelContext)?.activeBulletins ?? null;

export const useIntel = (): IntelContextValue => {
    const ctx = use(IntelContext);
    if (!ctx) throw new Error('useIntel must be used within an IntelProvider');
    return ctx;
};

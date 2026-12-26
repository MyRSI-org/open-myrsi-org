// FinancesContext owns the org-treasury domain slices (overview, accounts,
// ledger) that previously lived as LOCAL component state inside FinancesView
// (which triple-RPC'd finance:get_overview / list_accounts / list_ledger and
// ran its OWN org-channel realtime subscription that full-refreshed on every
// finances:* broadcast — the N+1 amplification Phase 4 eliminates, plus a
// channel-name collision with DataCore's singleton `db-changes-{orgId}`).
//
// Provider order: DataCoreProvider > … > RequestsProvider >
// AnnouncementsProvider > FinancesProvider > DataProvider. Finances must mount
// OUTSIDE Data so DataContext can call useFinances() inside its body and route
// Phase-4 targeted patches (lwwUpsert / delete) through the setters below.
//
// State slices owned here (6): financesOverview, treasuryAccounts,
// treasuryLedger, treasuryPending, treasuryReceivables (they arrive only with
// the full 'finances' bundle and are never patched by id — the desk keeps them
// live against treasuryLedger, see lib/ledgerSourceLine.ts), treasuryReadyOps
// (the same bundle, the same rule).
//
// Feature gating: finances is feature-gated per-org via
// orgMeta.features.finances.enabled. The realtime channel only registers
// finances:* broadcast listeners when the flag is on (DataCoreContext
// financesEnabledRef, mirrored in by DataContext via registerFeatureFlags).
// The slice setters here fire regardless — they just won't be invoked if the
// feature is off and the 'finances' subset is never fetched.
//
// Realtime / state hydration: Finances registers FIVE slice setters with
// DataCore keyed by their data-payload field name (the finances server payload
// puts them at the top level, like Warehouse/Fleet/Alliances). When
// applyStateData(data) runs on a 'finances' / 'finances_overview' subset
// response, the registered setters populate this state. financesOverview is a
// single derived object (not an array) — it checks `!== undefined` so the
// single-slice overview refetch can land without the other keys present.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import {
    FinancesOverview, TreasuryAccount, LedgerEntry, LedgerEntryPage, ReadyToSettlePage, ReadyToSettleOp,
} from '../types';

export type {
    FinancesOverview,
    TreasuryAccount,
    LedgerEntry,
    LedgerEntryPage,
    ReadyToSettlePage,
} from '../types';

/**
 * A `LedgerEntryPage` off the wire, or null when the value is anything else (a server that does
 * not send the key yet, or a malformed payload). Null means "not loaded", never "nothing pending".
 */
export function toLedgerEntryPage(value: unknown): LedgerEntryPage | null {
    if (!value || typeof value !== 'object') return null;
    const { entries, total } = value as { entries?: unknown; total?: unknown };
    if (!Array.isArray(entries) || typeof total !== 'number' || !Number.isFinite(total)) return null;
    return { entries: entries as LedgerEntry[], total: Math.max(total, entries.length) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The ready-to-settle list off the wire, rebuilt field by field, or null when the value is anything else (a server that
 * does not send it, a reader who is not a treasurer, a malformed payload). Null means "not loaded / not yours", never
 * "nothing is ready"; a row that is not an operation's shape makes the whole list null rather than a short one.
 */
export function toReadyToSettlePage(value: unknown): ReadyToSettlePage | null {
    if (!isRecord(value) || !Array.isArray(value.ops) || typeof value.total !== 'number' || !Number.isInteger(value.total) || value.total < 0) return null;
    const ops: ReadyToSettleOp[] = [];
    for (const o of value.ops) {
        if (!isRecord(o) || typeof o.id !== 'string' || typeof o.name !== 'string' || typeof o.settleReadyAt !== 'string'
            || typeof o.tracksUec !== 'boolean' || (o.totalUec !== null && typeof o.totalUec !== 'number') || typeof o.totalCosts !== 'number') return null;
        ops.push({ id: o.id, name: o.name, settleReadyAt: o.settleReadyAt, tracksUec: o.tracksUec, totalUec: o.totalUec as number | null, totalCosts: o.totalCosts });
    }
    // The rows and the count are the server's (its ready rule runs operationHasMoney in SQL): never re-decided here, so
    // the list and its badge always agree.
    return { ops, total: Math.max(value.total, ops.length) };
}

export interface FinancesContextValue {
    // --- State slices (6) ---
    financesOverview: FinancesOverview | null;
    treasuryAccounts: TreasuryAccount[];
    treasuryLedger: LedgerEntry[];
    /** Every pending entry, oldest first, capped with an exact total. Null until the bundle lands. */
    treasuryPending: LedgerEntryPage | null;
    /** Money a module expects to come in (status `receivable`), oldest first, capped. The desk's (finance:approve). */
    treasuryReceivables: LedgerEntryPage | null;
    /** The operations ready to settle that this treasurer may open, oldest first, capped. Null for anyone else. */
    treasuryReadyOps: ReadyToSettlePage | null;

    // --- State setters (DataContext is INSIDE Finances; it consumes these via
    //     useFinances() for Phase-4 targeted single-row patches). ---
    setFinancesOverview: React.Dispatch<React.SetStateAction<FinancesOverview | null>>;
    setTreasuryAccounts: React.Dispatch<React.SetStateAction<TreasuryAccount[]>>;
    setTreasuryLedger: React.Dispatch<React.SetStateAction<LedgerEntry[]>>;

    // --- Refresh ---
    /** `started`: the bundle's read already sent by the navigation into the page (hooks/pagePrime.ts), landed as this one. */
    refreshFinances: (opts?: { started?: Promise<unknown> }) => Promise<void> | void;

    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshFinances`
     *  callback (the canonical fetchDataSubset('finances', { force: true })
     *  wrapper) is defined. FinancesView chains this after its mutations so
     *  consumers see fresh state without waiting for a realtime broadcast. */
    registerRefreshFinances: (fn: (opts?: { started?: Promise<unknown> }) => Promise<void> | void) => () => void;
}

const FinancesContext = createContext<FinancesContextValue | null>(null);

export const FinancesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { registerSliceSetter } = useDataCore();

    // --- 6 state slices ---
    const [financesOverview, setFinancesOverview] = useState<FinancesOverview | null>(null);
    const [treasuryAccounts, setTreasuryAccounts] = useState<TreasuryAccount[]>([]);
    const [treasuryLedger, setTreasuryLedger] = useState<LedgerEntry[]>([]);
    const [treasuryPending, setTreasuryPending] = useState<LedgerEntryPage | null>(null);
    const [treasuryReceivables, setTreasuryReceivables] = useState<LedgerEntryPage | null>(null);
    const [treasuryReadyOps, setTreasuryReadyOps] = useState<ReadyToSettlePage | null>(null);

    // --- Refresh-callback registration plumbing ---
    // Same pattern as MembersContext / WarehouseContext / AlliancesContext:
    // DataContext defines refreshFinances and registers it here on mount.
    const refreshFinancesRef = useRef<((opts?: { started?: Promise<unknown> }) => Promise<void> | void) | null>(null);

    const registerRefreshFinances = useCallback((fn: (opts?: { started?: Promise<unknown> }) => Promise<void> | void) => {
        refreshFinancesRef.current = fn;
        return () => {
            if (refreshFinancesRef.current === fn) refreshFinancesRef.current = null;
        };
    }, []);

    const refreshFinances = useCallback(async (opts?: { started?: Promise<unknown> }) => {
        const fn = refreshFinancesRef.current;
        if (fn) await fn(opts?.started ? { started: opts.started } : undefined);
    }, []);

    // --- Slice-setter registration (Phase 0b plumbing) ---
    // financesOverview is nullable-by-design and a single object, so it keys on
    // `!== undefined` (the 'finances_overview' single-slice response carries
    // ONLY this field; the accounts/ledger setters must not clear on it).
    useEffect(() => {
        const unregOverview = registerSliceSetter('financesOverview', (data: any) => {
            if (data.financesOverview !== undefined) setFinancesOverview(data.financesOverview);
        });
        const unregAccounts = registerSliceSetter('treasuryAccounts', (data: any) => {
            if (data.treasuryAccounts) setTreasuryAccounts(data.treasuryAccounts);
        });
        const unregLedger = registerSliceSetter('treasuryLedger', (data: any) => {
            if (data.treasuryLedger) setTreasuryLedger(data.treasuryLedger);
        });
        // Only the full 'finances' bundle carries these three (and `finances_ready` the ready list
        // alone); every other response leaves them as they are.
        const unregPending = registerSliceSetter('treasuryPending', (data: any) => {
            if (data.treasuryPending !== undefined) setTreasuryPending(toLedgerEntryPage(data.treasuryPending));
        });
        const unregReceivables = registerSliceSetter('treasuryReceivables', (data: any) => {
            if (data.treasuryReceivables !== undefined) setTreasuryReceivables(toLedgerEntryPage(data.treasuryReceivables));
        });
        const unregReadyOps = registerSliceSetter('treasuryReadyOps', (data: any) => {
            if (data.treasuryReadyOps !== undefined) setTreasuryReadyOps(toReadyToSettlePage(data.treasuryReadyOps));
        });
        return () => {
            unregOverview();
            unregAccounts();
            unregLedger();
            unregPending();
            unregReceivables();
            unregReadyOps();
        };
    }, [registerSliceSetter]);

    const value = useMemo<FinancesContextValue>(() => ({
        // State
        financesOverview, treasuryAccounts, treasuryLedger, treasuryPending, treasuryReceivables, treasuryReadyOps,
        // Setters
        setFinancesOverview, setTreasuryAccounts, setTreasuryLedger,
        // Refresh + registration
        refreshFinances,
        registerRefreshFinances,
    }), [
        financesOverview, treasuryAccounts, treasuryLedger, treasuryPending, treasuryReceivables, treasuryReadyOps,
        refreshFinances,
        registerRefreshFinances,
    ]);

    return <FinancesContext value={value}>{children}</FinancesContext>;
};

export const useFinances = (): FinancesContextValue => {
    const ctx = use(FinancesContext);
    if (!ctx) throw new Error('useFinances must be used within a FinancesProvider');
    return ctx;
};

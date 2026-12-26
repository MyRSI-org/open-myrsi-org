// OperationsContext owns the Operations domain slices and template/refresh
// methods that were previously embedded in DataContext. This is Phase 3c of
// the context refactor — a behavior-preserving extraction. The shim invariant
// is: useData() still exposes every Operations field with identical names and
// types, so the 220 consumer files that import useData() continue to work
// without changes.
//
// Provider order: DataCoreProvider > MembersProvider > ConfigProvider >
// OperationsProvider > DataProvider. Operations must mount OUTSIDE Data so
// DataContext can call useOperations() inside its body and re-expose the
// Operations fields on its own context value.
//
// State slices owned here (2):
//   operations, operationTemplates
//
// (radioChannels was originally listed for this phase but Phase 3b moved it
// into ConfigContext alongside the other admin-managed reference data — so
// it's NOT owned here. Sourced from useConfig() at the DataContext layer.)
//
// Methods owned here (5 templates + 1 refresh helper):
//   createOperationTemplate, updateOperationTemplate, deleteOperationTemplate,
//   extractTemplateFromOperation, importOperationTemplate
//   refreshOperations
//
// Phase 4a landed the full operation-CRUD surface (create, update, status
// changes, participant management, payouts, readiness, timeline, RSVP) into
// this context — see the "Operation CRUD methods" block below. Consumers
// migrated to useOperations() in Phase 4b.
//
// Realtime / state hydration: Operations registers a slice setter with
// DataCore for each of its slices (Phase 0b plumbing). When DataContext
// calls applyStateData(data) after fetching the 'main' / 'operations'
// subset, those registered setters fire and populate Operations's local
// state.
//
// Refresh callbacks: the 5 template methods chain fetchDataSubset('operations')
// after their RPC succeeds (templates ship in the operations subset bundle).
// Since Operations lives OUTSIDE Data, it can't read useData() directly
// (would cycle). Instead, DataContext registers its refreshOperations
// with Operations at mount via registerRefreshOperations, and Operations's
// methods call it via ref after the RPC completes. Same registration pattern as MembersContext (Phase 3a)
// and ConfigContext (Phase 3b).
//
// Cross-context optimistic updates: DataContext's optimisticUpdate has
// an 'operations' branch that writes to setOperations. That setter lives
// here and is exposed on the context value; DataContext destructures it.
// Matches the MembersContext approach (setRanks / setUnits exposed for the
// same reason).

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import {
    HydratedOperation, OperationTemplate, OperationTemplatePayload, OperationOrderSection, OperationsConfig,
    OperationPayoutMode, type ReadEntityNow, type ListMeta,
} from '../types';
import { pickOperationsWindow, type OperationsWindow } from '../lib/operations/listWindow';
import { pickListMeta } from '../lib/listMeta';
import type { MakeSeriesAnswer, StopSeriesAnswer, UpdateSeriesAnswer } from '../lib/opSeries';
import { debriefLockDaysOf } from '../lib/operations/phase';
import { operationPageOpen } from '../lib/operations/openPage';
import { hullAllowancePercentOf, seatRolesOf } from '../lib/operations/splitBasis';

/**
 * The org's operations settings as the bundle carries them (`operationsConfig`, rebuilt by the server's
 * stripSecrets to `{ debriefLockDays, seatRoles, hullAllowancePercent }`, and only for operations:view holders
 * with Operations on). Anything else lands as nothing: the window is the server's default until a real one
 * arrives. The seat roles and the allowance land only as the server sent them; one it left out (stored out of its
 * shape) or one out of shape here stays OUT, "couldn't read", never [] or 0 in its place.
 */
export function pickOperationsConfig(raw: unknown): OperationsConfig | null {
    if (!raw || typeof raw !== 'object') return null;
    const v = raw as { debriefLockDays?: unknown; seatRoles?: unknown; hullAllowancePercent?: unknown };
    if (typeof v.debriefLockDays !== 'number') return null;
    const out: OperationsConfig = { debriefLockDays: debriefLockDaysOf(v.debriefLockDays) };
    const seatRoles = v.seatRoles === undefined ? null : seatRolesOf(v.seatRoles);
    if (seatRoles !== null) out.seatRoles = seatRoles;
    const percent = v.hullAllowancePercent === undefined ? null : hullAllowancePercentOf(v.hullAllowancePercent);
    if (percent !== null) out.hullAllowancePercent = percent;
    return out;
}

/**
 * The server sends a PIN operation the viewer is off the roster of as a seven-key stub
 * (OperationStub: id, status, type, the window, isSpecial, withheld 'code'). The list keeps one
 * type: the stub is filled out with INERT defaults (no name, empty arrays) so a consumer that maps a
 * roster never reads a missing array, and `withheld: 'code'` stays so the screens can tell. A full
 * operation passes through untouched.
 */
export function fillOperationStub(op: HydratedOperation): HydratedOperation {
    if ((op as { withheld?: unknown }).withheld !== 'code') return op;
    return {
        name: '',
        ownerId: 0,
        owner: undefined as unknown as HydratedOperation['owner'],
        description: '',
        tracksUec: false,
        totalUec: 0,
        totalCosts: 0,
        payoutMode: 'equal',
        createdAt: '',
        updatedAt: '',
        clearanceLevel: 0,
        isTraining: false,
        limitingMarkers: [],
        participants: [],
        log: [],
        isJoint: false,
        commsPlan: [],
        // The stub carries only its seven keys at run time; typed as the full record, the spread would
        // shadow every default above, so it is spread as what it really is: a part of one.
        ...(op as Partial<HydratedOperation>),
        id: op.id,
        status: op.status,
        type: op.type,
        isSpecial: true,
        withheld: 'code',
    };
}

const fillOperations = (ops: HydratedOperation[]): HydratedOperation[] => ops.map(fillOperationStub);

// Re-exports — see types/operations.ts for the canonical list. Mirrors the
// ConfigContext convention so domain consumers can import either from
// '../contexts/OperationsContext' or '../types/operations' interchangeably
// during the migration.
export type {
    HydratedOperation,
    HydratedOperationTeam,
    HydratedOperationPosition,
    OperationTemplate,
    OperationTemplatePayload,
} from '../types';

export interface OperationsContextValue {
    // --- State slices (2) ---
    operations: HydratedOperation[];
    operationTemplates: OperationTemplate[];

    // --- State setters (exposed for DataContext's optimisticUpdate branch
    //     that handles 'operations'; DataContext is INSIDE Operations, so it
    //     consumes these setters via useOperations().) ---
    setOperations: React.Dispatch<React.SetStateAction<HydratedOperation[]>>;
    setOperationTemplates: React.Dispatch<React.SetStateAction<OperationTemplate[]>>;
    /**
     * True when the server's last operations read FAILED — the payload said so (`operationsUnread`), or carried the slice (`operationTemplates`)
     * without `operations`. The board then says "Couldn't load operations." and offers Retry, never "No operations yet." False once a read lands
     * the list.
     */
    operationsUnavailable: boolean;
    /**
     * True once a read has LANDED the list (the boot, or an `operations` subset read). An empty list
     * is "No operations yet." only then: a refresh that failed on the way (fetchDataSubset logs and
     * swallows it) lands nothing, and the board says it could not load instead.
     */
    operationsLoaded: boolean;
    /**
     * Whether `operationTemplates` has landed: an operations read that came back without it is a template read that
     * failed, so none held is "No templates yet." only once 'ok'. A list held over a failed refresh stays 'ok'.
     */
    operationTemplatesRead: 'reading' | 'ok' | 'failed';
    /**
     * The templates' window, landed with them (`pickListMeta`): the read is capped, so a count of the templates held is
     * theirs only when this says it held them all (`isKnownComplete`); null is "not known to be complete".
     */
    operationTemplatesMeta?: ListMeta | null;
    /**
     * How far the landed list reaches (lib/operations/listWindow.ts): it lands only with the list, and is null when the
     * payload said nothing usable about it, so a count over the list is "could not tell" (the calendar's Your month).
     */
    operationsWindow?: OperationsWindow | null;
    /** DataContext's fetchDataSubset('operations') branch lands the list (or its absence) through this. */
    landOperations: (data: { operations?: unknown; operationsUnread?: unknown; operationTemplates?: unknown } | null | undefined) => void;
    /**
     * The org's debrief window, from the boot / `main` settings (`operationsConfig`). Null until a payload
     * carries one — the org never set it, or this viewer is not sent it — when the server's default (14
     * days) applies.
     */
    operationsConfig: OperationsConfig | null;

    // --- Template methods (5) ---
    createOperationTemplate: (data: { name: string; description?: string; payload: OperationTemplatePayload }) => Promise<OperationTemplate>;
    updateOperationTemplate: (id: number, updates: { name?: string; description?: string; payload?: OperationTemplatePayload }) => Promise<OperationTemplate>;
    deleteOperationTemplate: (id: number) => Promise<void>;
    extractTemplateFromOperation: (operationId: string) => Promise<OperationTemplatePayload>;
    importOperationTemplate: (data: { name: string; description?: string; payload: OperationTemplatePayload }) => Promise<OperationTemplate>;

    // --- Operation CRUD methods (Phase 4a — moved from SessionContext) ---
    createOperation: (data: any) => Promise<any>;
    deleteOperation: (id: string) => Promise<void>;
    updateOperationStatus: (id: string, status: string) => Promise<void>;
    updateOperationDetails: (id: string, updates: any) => Promise<any>;
    /** A published operation becomes the first of a series. */
    makeSeries: (id: string, rule: { everyWeeks: number; occurrences: number; timeZone: string }) => Promise<MakeSeriesAnswer>;
    /** The brief of the series this operation is in, compared on its rev; every future unbroken instance follows through the op's own writer. */
    updateSeries: (id: string, rev: number, updates: Record<string, unknown>) => Promise<UpdateSeriesAnswer>;
    /** Stop the series this operation is in: the instances still to come go through the one delete path. */
    stopSeries: (id: string) => Promise<StopSeriesAnswer>;
    joinOperation: (id: string, code?: string) => Promise<void>;
    joinOperationWithShip: (id: string, opts: { joinCode?: string; roleRequested?: string; shipUtilized?: string; shipId?: number; userShipId?: number }) => Promise<void>;
    leaveOperation: (id: string) => Promise<void>;
    addOperationParticipant: (opId: string, userId: number) => Promise<void>;
    updateOperationParticipant: (opId: string, userId: number, data: any) => Promise<void>;
    removeOperationParticipant: (opId: string, userId: number) => Promise<void>;
    addOperationUec: (opId: string, amount: number, reason: string) => Promise<void>;
    addOperationCost: (opId: string, amount: number, category: string, description?: string) => Promise<void>;
    setOperationPayoutMode: (opId: string, mode: OperationPayoutMode) => Promise<void>;
    setOperationPayoutSplits: (opId: string, splits: Array<{ userId: number; percent: number }>) => Promise<void>;
    /** The paid mark by hand (operation:set_payout_paid): host staff, only while Finances is off. */
    setPayoutPaid: (opId: string, targetUserId: number, paid: boolean) => Promise<void>;
    toggleParticipantReady: (opId: string) => Promise<void>;
    updateParticipantLiveStatus: (opId: string, liveStatus: string) => Promise<void>;
    resetOperationReadiness: (opId: string) => Promise<void>;
    addOperationTimelineEntry: (opId: string, entry: string) => Promise<void>;
    rsvpOperation: (opId: string, rsvpStatus: string, shipId?: number, userShipId?: number) => Promise<void>;

    // --- seats, hulls, RUN, deputies and the debrief (each refreshes the operation: settleOperation) ---
    /** Claim (or move to) a seat. `joinCode` only for a PIN operation the viewer sees as a stub. */
    claimSeat: (opId: string, slotId: number, joinCode?: string, opts?: { acceptUncertified?: boolean }) => Promise<{ slotId: number; movedFrom: number | null }>;
    /** Before go-live: leave (the roster row goes). During RUN: only the seat goes. */
    releaseSeat: (opId: string) => Promise<{ left: boolean; slotId?: number | null }>;
    /** The commander's override (staff or a deputy): seat / unseat someone. */
    assignSeat: (opId: string, slotId: number, targetUserId: number) => Promise<{ slotId: number; movedFrom: number | null }>;
    unassignSeat: (opId: string, targetUserId: number) => Promise<{ slotId: number | null }>;
    bringHull: (opId: string, slotId: number, userShipId: number) => Promise<{ bookingId: string }>;
    withdrawHull: (opId: string, slotId: number) => Promise<{ ended: boolean }>;
    setElementStatus: (opId: string, slotId: number, liveStatus: string | null) => Promise<void>;
    advancePhase: (opId: string) => Promise<{ completedId: number | null; openedId: number }>;
    nudge: (opId: string, targetUserIds: number[]) => Promise<{ nudged: number[] }>;
    issueOrder: (opId: string, section: OperationOrderSection, text: string) => Promise<void>;
    grantRun: (opId: string, targetUserId: number) => Promise<{ granted: boolean }>;
    revokeRun: (opId: string, targetUserId: number) => Promise<{ revoked: boolean }>;
    saveDebrief: (opId: string, text: string) => Promise<void>;
    /** A debrief action on a named person; with `entryId` it reassigns an existing one. */
    addAction: (opId: string, input: { text?: string; assigneeId: number; entryId?: number }) => Promise<{ id: number }>;
    completeAction: (opId: string, entryId: number) => Promise<{ done: boolean }>;
    addContribution: (opId: string, input: { category?: 'observation' | 'sustain' | 'improve'; content: string }) => Promise<{ id: number }>;
    deleteContribution: (opId: string, entryId: number) => Promise<void>;
    /**
     * One operation's row read by its id now and landed in the list; a read that failed reads the list. Never rejects. For an
     * act a screen sends itself (an answer, a live status): the read its paint is held for.
     */
    readOperationNow: (opId: string) => Promise<void>;


    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshOperations`
     *  callback is defined. Operations's template methods invoke the registered
     *  fn after their RPC completes so consumers see the new state without
     *  waiting for a realtime broadcast (websocket-reconnect fallback, same
     *  intent as the existing chained fetchDataSubset('operations') pattern). */
    registerRefreshOperations: (fn: () => Promise<void> | void) => () => void;
    /** DataContext registers its by-id door here (readEntityNow). */
    registerReadEntityNow: (fn: ReadEntityNow) => () => void;
}

const OperationsContext = createContext<OperationsContextValue | null>(null);

export const OperationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction, registerSliceSetter } = useDataCore();

    // --- State slices ---
    const [operations, setOperations] = useState<HydratedOperation[]>([]);
    // Every write from outside into the list fills a PIN stub out (fillOperationStub): the realtime
    // patcher and DataContext's optimistic updates are handed this setter, never the raw one.
    const setOperationsFilled = useCallback<React.Dispatch<React.SetStateAction<HydratedOperation[]>>>((action) => {
        setOperations((prev) => fillOperations(typeof action === 'function' ? action(prev) : action));
    }, []);
    const [operationTemplates, setOperationTemplates] = useState<OperationTemplate[]>([]);
    const [operationTemplatesRead, setOperationTemplatesRead] = useState<'reading' | 'ok' | 'failed'>('reading');
    const [operationTemplatesMeta, setOperationTemplatesMeta] = useState<ListMeta | null>(null);
    const [operationsUnavailable, setOperationsUnavailable] = useState(false);
    const [operationsWindow, setOperationsWindow] = useState<OperationsWindow | null>(null);
    const [operationsLoaded, setOperationsLoaded] = useState(false);
    const [operationsConfig, setOperationsConfig] = useState<OperationsConfig | null>(null);

    // The list lands only as a list. A payload that says the read failed (`operationsUnread`), or carried the slice
    // (its templates) without the list, is a FAILED read (the server omits the key, never sends []): the old list stays
    // and the flag says so. A payload without any of them says nothing about operations (`main`, a refused slice). The
    // templates the same: the slice without them is a template read that failed.
    const landOperations = useCallback((data: { operations?: unknown; operationsUnread?: unknown; operationsWindow?: unknown; operationTemplates?: unknown; operationTemplatesMeta?: unknown } | null | undefined) => {
        const unread = data?.operationsUnread === true;
        if (Array.isArray(data?.operationTemplates)) {
            setOperationTemplatesRead('ok');
            setOperationTemplatesMeta(pickListMeta(data.operationTemplatesMeta));
        }
        else if (Array.isArray(data?.operations) || unread) setOperationTemplatesRead((s) => (s === 'ok' ? s : 'failed'));
        if (Array.isArray(data?.operations)) {
            setOperationsFilled(data.operations as HydratedOperation[]);
            setOperationsWindow(pickOperationsWindow(data.operationsWindow));
            setOperationsUnavailable(false);
            setOperationsLoaded(true);
        } else if (data && (unread || 'operationTemplates' in data)) {
            setOperationsUnavailable(true);
        }
    }, [setOperationsFilled]);

    // --- Refresh-callback registration plumbing ---
    // DataContext defines refreshOperations and registers it here
    // on mount; Operations's template methods call the registered
    // fn via ref to avoid re-creating callbacks on every Data render. Same
    // pattern as MembersContext / ConfigContext.
    const refreshOperationsRef = useRef<(() => Promise<void> | void) | null>(null);
    const readEntityRef = useRef<ReadEntityNow | null>(null);

    const registerRefreshOperations = useCallback((fn: () => Promise<void> | void) => {
        refreshOperationsRef.current = fn;
        return () => {
            if (refreshOperationsRef.current === fn) refreshOperationsRef.current = null;
        };
    }, []);

    const registerReadEntityNow = useCallback((fn: ReadEntityNow) => {
        readEntityRef.current = fn;
        return () => { if (readEntityRef.current === fn) readEntityRef.current = null; };
    }, []);

    const refreshOperationsFn = useCallback(async () => {
        const fn = refreshOperationsRef.current;
        if (fn) await fn();
    }, []);

    // One row, by its id, read by a request that starts when this is called (after the act's answer); a read that failed is
    // the list read. Never rejects.
    const readOperationNow = useCallback(async (opId: string): Promise<void> => {
        const read = readEntityRef.current;
        if (read) {
            try {
                await read('operations', opId);
                return;
            } catch {
                // The list read below.
            }
        }
        await refreshOperationsFn();
    }, [refreshOperationsFn]);
    // An act on an operation whose own page is open settles on its row (the page reads its own detail again); one made anywhere
    // else reads the list.
    const settleOperation = useCallback(
        (opId: string): Promise<void> => (operationPageOpen(opId) ? readOperationNow(opId) : refreshOperationsFn()),
        [readOperationNow, refreshOperationsFn],
    );

    // --- Slice-setter registration (Phase 0b plumbing) --- Each setter applies its
    // slice of a bulk-state payload. When DataContext (or any caller) invokes
    // applyStateData(data) on DataCore, every registered setter runs —
    // populating Operations state from the response of a 'main' / 'operations'
    // subset fetch.
    useEffect(() => {
        const cleanups = [
            registerSliceSetter('operations', (data: any) => landOperations(data)),
            registerSliceSetter('operationTemplates', (data: any) => { if (data.operationTemplates) setOperationTemplates(data.operationTemplates); }),
            // The debrief window lands only as itself; a payload without it says nothing about it.
            registerSliceSetter('operationsConfig', (data: any) => {
                const config = pickOperationsConfig(data?.operationsConfig);
                if (config) setOperationsConfig(config);
            }),
        ];
        return () => cleanups.forEach(unreg => unreg());
    }, [registerSliceSetter, landOperations]);

    // --- Template methods (5) ---
    // Mirror the originals 1:1: same RPC action, same payload shape, same
    // post-call refresh. The only structural change is that they call
    // refreshOperationsFn() (registered by DataContext) instead of an in-scope
    // fetchDataSubset('operations') — semantically equivalent.
    const createOperationTemplate = useCallback((data: { name: string; description?: string; payload: OperationTemplatePayload }) =>
        rpcAction('operation:template:create', data).then((tpl) => { void refreshOperationsFn(); return tpl as OperationTemplate; }),
    [rpcAction, refreshOperationsFn]);

    const updateOperationTemplate = useCallback((id: number, updates: { name?: string; description?: string; payload?: OperationTemplatePayload }) =>
        rpcAction('operation:template:update', { id, ...updates }).then((tpl) => { void refreshOperationsFn(); return tpl as OperationTemplate; }),
    [rpcAction, refreshOperationsFn]);

    const deleteOperationTemplate = useCallback((id: number) =>
        rpcAction('operation:template:delete', { id }).then(() => { void refreshOperationsFn(); }),
    [rpcAction, refreshOperationsFn]);

    // Builds a payload from an existing op without persisting; the caller
    // typically follows up with createOperationTemplate to save it. No refresh
    // needed — this is a pure read of the operation's structure.
    const extractTemplateFromOperation = useCallback((operationId: string) =>
        rpcAction('operation:template:from_operation', { operationId }) as Promise<OperationTemplatePayload>,
    [rpcAction]);

    const importOperationTemplate = useCallback((data: { name: string; description?: string; payload: OperationTemplatePayload }) =>
        rpcAction('operation:template:import', data).then((tpl) => { void refreshOperationsFn(); return tpl as OperationTemplate; }),
    [rpcAction, refreshOperationsFn]);

    // --- Operation CRUD methods (Phase 4a) ---
    // Moved verbatim from SessionContext. Semantics preserved 1:1: same RPC
    // action, same payload shape, same post-call refresh, same optimistic
    // updates. The two changes are mechanical:
    //   1. simpleAction(...) → rpcAction(...) — equivalent when no refresh
    //      callback is passed (both resolve to apiService.rpc → res.data,
    //      both log+rethrow on error).
    //   2. refreshOperations() → refreshOperationsFn() — DataContext
    //      registers its fetchDataSubset('operations') callback at mount.
    // For deleteOperation and updateOperationStatus, the optimistic write
    // goes directly through setOperations here instead of routing through
    // DataContext.optimisticUpdate('operations', ...) — which itself just
    // calls setOperations via the cross-context wiring, so the behavior is
    // identical and one indirection layer is removed.

    const createOperation = useCallback((data: any) =>
        rpcAction('operation:create', data).then(async (res) => { await refreshOperationsFn(); return res; }),
    [rpcAction, refreshOperationsFn]);

    const deleteOperation = useCallback((id: string) => {
        setOperations(prev => prev.filter(op => op.id !== id));
        return rpcAction('operation:delete', { operationId: id }).then(() => { void refreshOperationsFn(); });
    }, [rpcAction, refreshOperationsFn]);

    const updateOperationStatus = useCallback((id: string, status: string) => {
        setOperations(prev => prev.map(op => op.id === id ? { ...op, status: status as HydratedOperation['status'] } : op));
        // Refresh on a refusal too: the optimistic status above is wrong when the
        // server refuses (e.g. a joint op hosted by another org), and nothing else
        // would put the real one back.
        return rpcAction('operation:update_status', { operationId: id, status }).then(
            () => { void settleOperation(id); },
            (err: unknown) => { void settleOperation(id); throw err; },
        );
    }, [rpcAction, settleOperation]);

    const updateOperationDetails = useCallback((id: string, updates: any) =>
        rpcAction('operation:update', { operationId: id, updates }).then(async (result) => { await settleOperation(id); return result; }),
    [rpcAction, settleOperation]);

    const makeSeries = useCallback((id: string, rule: { everyWeeks: number; occurrences: number; timeZone: string }) =>
        rpcAction('operation:make_series', { operationId: id, ...rule }).then(async (result) => { await refreshOperationsFn(); return result as MakeSeriesAnswer; }),
    [rpcAction, refreshOperationsFn]);

    const updateSeries = useCallback((id: string, rev: number, updates: Record<string, unknown>) =>
        rpcAction('operation:update_series', { operationId: id, rev, updates }).then(async (result) => { await refreshOperationsFn(); return result as UpdateSeriesAnswer; }),
    [rpcAction, refreshOperationsFn]);

    const stopSeries = useCallback((id: string) =>
        rpcAction('operation:stop_series', { operationId: id }).then(async (result) => { await refreshOperationsFn(); return result as StopSeriesAnswer; }),
    [rpcAction, refreshOperationsFn]);

    const joinOperation = useCallback((id: string, code?: string) =>
        rpcAction('operation:join', { operationId: id, joinCode: code }).then(() => { void settleOperation(id); }),
    [rpcAction, settleOperation]);

    // join_with_role is retired; joining is the PIN entry (operation:join), a seat is claimed.
    const joinOperationWithShip = useCallback((id: string, opts: { joinCode?: string; roleRequested?: string; shipUtilized?: string; shipId?: number; userShipId?: number }) =>
        rpcAction('operation:join', { operationId: id, joinCode: opts.joinCode }).then(() => { void settleOperation(id); }),
    [rpcAction, settleOperation]);

    const leaveOperation = useCallback((id: string) =>
        rpcAction('operation:leave', { operationId: id }).then(() => { void settleOperation(id); }),
    [rpcAction, settleOperation]);

    const addOperationParticipant = useCallback((opId: string, userId: number) =>
        rpcAction('operation:add_participant', { operationId: opId, targetUserId: userId }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const updateOperationParticipant = useCallback((opId: string, userId: number, data: any) =>
        rpcAction('operation:update_participant', { operationId: opId, targetUserId: userId, updates: data }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    // Note: removeOperationParticipant uses the 'operation:leave' RPC with a
    // targetUserId override — mirroring the original SessionContext impl.
    const removeOperationParticipant = useCallback((opId: string, userId: number) =>
        rpcAction('operation:leave', { operationId: opId, targetUserId: userId }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const addOperationUec = useCallback((opId: string, amount: number, reason: string) =>
        rpcAction('operation:add_uec', { operationId: opId, amount, reason }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const addOperationCost = useCallback((opId: string, amount: number, category: string, description?: string) =>
        rpcAction('operation:add_cost', { operationId: opId, amount, category, description }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const setOperationPayoutMode = useCallback((opId: string, mode: OperationPayoutMode) =>
        rpcAction('operation:set_payout_mode', { operationId: opId, mode }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const setOperationPayoutSplits = useCallback((opId: string, splits: Array<{ userId: number; percent: number }>) =>
        rpcAction('operation:set_payout_splits', { operationId: opId, splits }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    // The old paid tick (operation:toggle_payout_paid) stays retired; the mark by hand is its own act, while Finances is off.
    const setPayoutPaid = useCallback((opId: string, targetUserId: number, paid: boolean) =>
        rpcAction('operation:set_payout_paid', { operationId: opId, targetUserId, paid }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const toggleParticipantReady = useCallback((opId: string) =>
        rpcAction('operation:toggle_ready', { operationId: opId }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const updateParticipantLiveStatus = useCallback((opId: string, liveStatus: string) =>
        rpcAction('operation:update_participant_live_status', { operationId: opId, liveStatus }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const resetOperationReadiness = useCallback((opId: string) =>
        rpcAction('operation:reset_readiness', { operationId: opId }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    const addOperationTimelineEntry = useCallback((opId: string, entry: string) =>
        rpcAction('operation:timeline_add', { operationId: opId, entry }).then(() => { void settleOperation(opId); }),
    [rpcAction, settleOperation]);

    // The RSVP is retired.
    const rsvpOperation = useCallback((_opId: string, _rsvpStatus: string, _shipId?: number, _userShipId?: number): Promise<void> =>
        Promise.reject(new Error('Claiming a seat replaced the RSVP. Pick a seat instead.')),
    []);

    // --- seats, hulls, RUN, deputies and the debrief ---
    const after = useCallback(<T,>(opId: string, p: Promise<unknown>): Promise<T> => p.then((r) => { void settleOperation(opId); return r as T; }), [settleOperation]);
    const claimSeat = useCallback((opId: string, slotId: number, joinCode?: string, opts?: { acceptUncertified?: boolean }) =>
        after<{ slotId: number; movedFrom: number | null }>(opId, rpcAction('operation:claim_seat', { operationId: opId, slotId, ...(joinCode ? { joinCode } : {}), ...(opts?.acceptUncertified ? { acceptUncertified: true } : {}) })), [rpcAction, after]);
    const releaseSeat = useCallback((opId: string) =>
        after<{ left: boolean; slotId?: number | null }>(opId, rpcAction('operation:release_seat', { operationId: opId })), [rpcAction, after]);
    const assignSeat = useCallback((opId: string, slotId: number, targetUserId: number) =>
        after<{ slotId: number; movedFrom: number | null }>(opId, rpcAction('operation:assign_slot', { operationId: opId, slotId, targetUserId })), [rpcAction, after]);
    const unassignSeat = useCallback((opId: string, targetUserId: number) =>
        after<{ slotId: number | null }>(opId, rpcAction('operation:remove_slot_assignment', { operationId: opId, targetUserId })), [rpcAction, after]);
    const bringHull = useCallback((opId: string, slotId: number, userShipId: number) =>
        after<{ bookingId: string }>(opId, rpcAction('operation:bring_hull', { operationId: opId, slotId, userShipId })), [rpcAction, after]);
    const withdrawHull = useCallback((opId: string, slotId: number) =>
        after<{ ended: boolean }>(opId, rpcAction('operation:withdraw_hull', { operationId: opId, slotId })), [rpcAction, after]);
    const setElementStatus = useCallback((opId: string, slotId: number, liveStatus: string | null) =>
        after<void>(opId, rpcAction('operation:set_element_status', { operationId: opId, slotId, liveStatus })), [rpcAction, after]);
    const advancePhase = useCallback((opId: string) =>
        after<{ completedId: number | null; openedId: number }>(opId, rpcAction('operation:advance_phase', { operationId: opId })), [rpcAction, after]);
    const nudge = useCallback((opId: string, targetUserIds: number[]) =>
        rpcAction('operation:nudge', { operationId: opId, targetUserIds }) as Promise<{ nudged: number[] }>, [rpcAction]);
    const issueOrder = useCallback((opId: string, section: OperationOrderSection, text: string) =>
        after<void>(opId, rpcAction('operation:issue_order', { operationId: opId, section, text })), [rpcAction, after]);
    const grantRun = useCallback((opId: string, targetUserId: number) =>
        after<{ granted: boolean }>(opId, rpcAction('operation:grant_run', { operationId: opId, targetUserId })), [rpcAction, after]);
    const revokeRun = useCallback((opId: string, targetUserId: number) =>
        after<{ revoked: boolean }>(opId, rpcAction('operation:revoke_run', { operationId: opId, targetUserId })), [rpcAction, after]);
    const saveDebrief = useCallback((opId: string, text: string) =>
        after<void>(opId, rpcAction('operation:save_debrief', { operationId: opId, text })), [rpcAction, after]);
    const addAction = useCallback((opId: string, input: { text?: string; assigneeId: number; entryId?: number }) =>
        after<{ id: number }>(opId, rpcAction('operation:add_action', { operationId: opId, ...input })), [rpcAction, after]);
    const completeAction = useCallback((opId: string, entryId: number) =>
        after<{ done: boolean }>(opId, rpcAction('operation:complete_action', { operationId: opId, entryId })), [rpcAction, after]);
    const addContribution = useCallback((opId: string, input: { category?: 'observation' | 'sustain' | 'improve'; content: string }) =>
        after<{ id: number }>(opId, rpcAction('operation:add_aar_entry', { operationId: opId, data: input })), [rpcAction, after]);
    const deleteContribution = useCallback((opId: string, entryId: number) =>
        after<void>(opId, rpcAction('operation:delete_aar_entry', { operationId: opId, entryId })), [rpcAction, after]);

    const value = useMemo<OperationsContextValue>(() => ({
        // State
        operations, operationTemplates, operationTemplatesRead, operationTemplatesMeta, operationsUnavailable, operationsLoaded, operationsWindow, operationsConfig,
        // Setters (consumed by DataContext.optimisticUpdate)
        setOperations: setOperationsFilled, setOperationTemplates, landOperations,
        // Template methods
        createOperationTemplate, updateOperationTemplate, deleteOperationTemplate,
        extractTemplateFromOperation, importOperationTemplate,
        // Operation CRUD methods (Phase 4a)
        createOperation, deleteOperation, updateOperationStatus, updateOperationDetails, makeSeries, updateSeries, stopSeries,
        joinOperation, joinOperationWithShip,
        leaveOperation, addOperationParticipant, updateOperationParticipant,
        removeOperationParticipant, addOperationUec, addOperationCost,
        setOperationPayoutMode, setOperationPayoutSplits, setPayoutPaid,
        toggleParticipantReady, updateParticipantLiveStatus, resetOperationReadiness,
        addOperationTimelineEntry, rsvpOperation,
        claimSeat, releaseSeat, assignSeat, unassignSeat, bringHull, withdrawHull, setElementStatus,
        advancePhase, nudge, issueOrder, grantRun, revokeRun, saveDebrief, addAction, completeAction,
        addContribution, deleteContribution, readOperationNow,
        // Refresh registration
        registerRefreshOperations, registerReadEntityNow,
    }), [
        operations, operationTemplates, operationTemplatesRead, operationTemplatesMeta, operationsUnavailable, operationsLoaded, operationsWindow, operationsConfig, landOperations, setOperationsFilled,
        createOperationTemplate, updateOperationTemplate, deleteOperationTemplate,
        extractTemplateFromOperation, importOperationTemplate,
        createOperation, deleteOperation, updateOperationStatus, updateOperationDetails, makeSeries, updateSeries, stopSeries,
        joinOperation, joinOperationWithShip,
        leaveOperation, addOperationParticipant, updateOperationParticipant,
        removeOperationParticipant, addOperationUec, addOperationCost,
        setOperationPayoutMode, setOperationPayoutSplits, setPayoutPaid,
        toggleParticipantReady, updateParticipantLiveStatus, resetOperationReadiness,
        addOperationTimelineEntry, rsvpOperation,
        claimSeat, releaseSeat, assignSeat, unassignSeat, bringHull, withdrawHull, setElementStatus,
        advancePhase, nudge, issueOrder, grantRun, revokeRun, saveDebrief, addAction, completeAction,
        addContribution, deleteContribution, readOperationNow,
        registerRefreshOperations, registerReadEntityNow,
    ]);

    return <OperationsContext value={value}>{children}</OperationsContext>;
};

export const useOperations = (): OperationsContextValue => {
    const ctx = use(OperationsContext);
    if (!ctx) throw new Error('useOperations must be used within an OperationsProvider');
    return ctx;
};

/**
 * The org's debrief window alone, null when nothing carried it — and null OUTSIDE the provider too, so
 * Admin › Modules (which needs nothing else from Operations) renders wherever its tab is mounted.
 */
export const useOperationsConfig = (): OperationsConfig | null => use(OperationsContext)?.operationsConfig ?? null;
/** The operations the store holds, or null outside the provider (the report picture's classified net reads it). */
export const useHeldOperations = (): HydratedOperation[] | null => use(OperationsContext)?.operations ?? null;

// RequestsContext owns the service-request domain — the hydratedServiceRequests
// slice (previously in DataContext) plus the 17 request-CRUD methods
// (previously in SessionContext). Phase 4g of the context refactor: combines
// a Phase-3-style state extraction with a Phase-4-style method move.
//
// Provider order:
//   ...> GovernmentProvider > RequestsProvider > DataProvider > AuthProvider
// Requests must mount OUTSIDE Data so DataContext can call useRequests() in
// its body and re-expose hydratedServiceRequests on the useData() value,
// preserving the public API for the 100+ existing useData() consumers.
//
// State slices owned here (3):
//   hydratedServiceRequests
//   requestCounts  — the server's per-tab head counts under the viewer's own scope
//                    ; null until the first fetch requestCountsBehind — a request signal came after the counts were
//                    read, over a window that does not hold every row requestsMeta — the window's provenance { cap,
//                    returned, saturated, oldestIncludedAt, oldestIncludedId }; null until the first fetch
//
// CRUD methods owned here (21):
//   createRequest, createAdHocRequest,
//   cancelRequest, deleteRequest, updateRequestStatus,
//   rateRequest, acceptRequest, refuseRequest,
//   addRequestNote, addCrewNote, addClientNote, triageRequest, adminAcceptAndAssignRequest,
//   dispatchMembers, startMission, completeRequest,
//   addResponder, removeResponder, setLeadResponder,
//   attachOperation, dismissRatingAsk
//
// Side effects: the sounds play on success; a success toast only where the result lands off the screen the act was made on
// (a delete leaves the record, a rating may be sent from the bell). RequestsContext mounts inside both
// NotificationProvider (via UIProvider) and ConfigProvider, so useNotification
// (for addToast/playSound) and useConfig (for brandingConfig sound URLs) are
// available.
//
// Realtime / state hydration: Requests registers a slice setter on 'requests'
// with DataCore. When applyStateData(data) fires (initial state hydrate, any
// 'main'/'requests' subset response, realtime resync), the setter populates
// hydratedServiceRequests.
//
// The `requests` subset lands { requests, counts, _meta }. The rows land where
// they always did; `counts` + `_meta` land beside them through landRequestsCounts
// — from the slice setter when a payload carries `requests`, and from
// DataContext's fetchDataSubset('requests') branch, which bypasses
// applyStateData. Both are shape-checked: the boot bundle spreads every subset
// into one object, so a `_meta` that is not the requests window's must not be
// mistaken for it. A payload without them lands null — the queue then derives its
// counts from the rows it holds rather than pairing new rows with old counts.
//
// Refresh registration: DataContext registers its
// refreshRequests = useCallback(() => fetchDataSubset('requests'), ...)
// here at mount, and its by-id door (readEntityNow) beside it. An act resolves
// after the by-id read of its own row (settleRequest); the list read follows
// once, unawaited, for every act inside LIST_FOLLOW_MS (the two notes apart: their
// screens paint the entry and read the row themselves, settleRequest). A refusal, a
// delete and a failed by-id read read the list. A painted row keeps its paint under
// every read that lands while its act is out (landRows), and a read begun before the
// answer stands aside after it (registerRowAnswered).
//
// Optimistic updates: methods that previously called DataContext's
// optimisticUpdate('service_requests', ...) now write directly through
// setHydratedServiceRequests here. The DataContext optimisticUpdate branch
// is rewired to call this setter via the cross-context destructuring pattern
// (same as setOpsOperations / setOpsWarrants), so external callers of
// optimisticUpdate('service_requests', ...) keep the same effect.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import { useNotification } from './NotificationContext';
import { useConfig } from './ConfigContext';
import type { RpcOptions } from '../services/apiService';
import { HydratedServiceRequest, ServiceRequestStatus, type ReadEntityNow } from '../types';
import { canTransition, REQUEST_TABS, TERMINAL_REQUEST_STATUSES, type RequestCounts } from '../lib/requestStates';
import type { ArrivalDoor } from '../lib/clientThread';
import { REQUEST_ACT_EVENT } from '../lib/requestToastReads';

export type { HydratedServiceRequest } from '../types';
export type { RequestCounts } from '../lib/requestStates';

/**
 * The provenance of the requests window the server returned: the cap it was cut at, how many
 * rows came back, whether the cap was hit, and the filing time of the oldest row included.
 * `saturated` is what makes a tab count honest — past the cap the rows under-count and only
 * the server's head counts can be believed.
 */
export interface RequestsMeta {
    cap: number;
    returned: number;
    saturated: boolean;
    oldestIncludedAt: string | null;
    /** The oldest row's id beside its stamp — together they are the ALL tab's first page cursor. */
    oldestIncludedId: string | null;
}

/** A counts object is the six tab keys, each a number — nothing else is believed. */
const isRequestCounts = (v: unknown): v is RequestCounts =>
    !!v && typeof v === 'object' && REQUEST_TABS.every(t => typeof (v as Record<string, unknown>)[t.key] === 'number');

const isRequestsMeta = (v: unknown): v is RequestsMeta => {
    if (!v || typeof v !== 'object') return false;
    const m = v as Record<string, unknown>;
    return typeof m.cap === 'number' && typeof m.returned === 'number' && typeof m.saturated === 'boolean'
        && (m.oldestIncludedAt === null || typeof m.oldestIncludedAt === 'string')
        && (m.oldestIncludedId === null || typeof m.oldestIncludedId === 'string');
};

export interface RequestsContextValue {
    // --- State slices (3) ---
    hydratedServiceRequests: HydratedServiceRequest[];
    /** The server's per-tab head counts under the viewer's own scope; null until the first fetch. */
    requestCounts: RequestCounts | null;
    /** The window's provenance; null until the first fetch. */
    requestsMeta: RequestsMeta | null;
    /**
     * The counts are older than the last request signal, and the window is cut, so the rows cannot stand in for them. Over a
     * whole window the rows are the count and this never moves.
     */
    requestCountsBehind: boolean;
    /** While a screen shows a count over a cut window: a request signal reads the list again, through the realtime cooldown. */
    watchRequestCounts: () => () => void;

    // --- State setter (exposed for DataContext's optimisticUpdate
    //     ('service_requests') branch + fetchDataSubset('requests') handler;
    //     DataContext is INSIDE Requests, so it consumes the setter via
    //     useRequests().) Rows written here keep the paint of an act still out. ---
    setHydratedServiceRequests: React.Dispatch<React.SetStateAction<HydratedServiceRequest[]>>;
    /** DataContext's fetchDataSubset('requests') branch lands `counts` + `_meta` through this
     *  (that branch bypasses applyStateData, so the slice setter never sees its payload). */
    landRequestsCounts: (data: { counts?: unknown; _meta?: unknown; requestCounts?: unknown; requestsMeta?: unknown } | null | undefined, startedAt?: number) => void;

    // --- CRUD methods (21) ---
    /** `door`: the public door the client arrived through, sent once beside the request — attribution the server stores, never authorization. */
    createRequest: (data: any, door?: ArrivalDoor) => Promise<any>;
    createAdHocRequest: (data: any) => Promise<any>;
    /** A dispatch cancel carries the caller's reason; the client's own passes none — the server writes the fixed words. */
    cancelRequest: (id: string, reason?: string) => Promise<void>;
    deleteRequest: (id: string) => Promise<void>;
    /** `reason` is required by the server for a stand-down. Optimistic only for a legal move. */
    updateRequestStatus: (id: string, status: ServiceRequestStatus, notes?: string, report?: any, reason?: string) => Promise<void>;
    rateRequest: (id: string, rating: number, feedback: string) => Promise<void>;
    /** `riskReason`: the request rail's reason, filed with the decision when the caution check reads WATCH or worse. */
    acceptRequest: (id: string, memberId: number, riskReason?: string) => Promise<void>;
    refuseRequest: (id: string, reason: string, riskReason?: string) => Promise<void>;
    /** A mission-log entry; `toClient` makes it a movement the client's thread shows. It reads nothing: the caller's paint reconciles with settleRequest. */
    addRequestNote: (id: string, note: string, toClient?: boolean) => Promise<void>;
    /** A responder's own mission-log entry (the lead's too) on an active request: internal unless `toClient`. The caller settles it, as above. */
    addCrewNote: (id: string, note: string, toClient?: boolean) => Promise<void>;
    /** The client's own "Tell the crew something…" — always visible to them, owner-asserted on the server. The caller settles it, as above. */
    addClientNote: (id: string, note: string) => Promise<void>;
    triageRequest: (id: string, notes: string, urgency: string) => Promise<void>;
    adminAcceptAndAssignRequest: (id: string, leadId: number, notes: string, urgency?: string) => Promise<void>;
    dispatchMembers: (id: string, memberIds: number[]) => Promise<void>;
    startMission: (id: string) => Promise<void>;
    completeRequest: (requestId: string, report: any, userId: number) => Promise<void>;
    /**
     * The console's click / drag assignment. `opts` is the per-call RPC option — the
     * console's page-hide flush passes `{ keepalive: true }` so the write outlives the
     * document; every other caller passes nothing.
     */
    addResponder: (requestId: string, userId: number, opts?: RpcOptions) => Promise<void>;
    /**
     * The console's tasking of an element (`request:task_element`, a solo and a crew the same write), its only home.
     * `opts` as addResponder's: the console's page-hide flush passes `{ keepalive: true }`.
     */
    taskElement: (requestId: string, elementId: string, opts?: RpcOptions) => Promise<void>;
    removeResponder: (requestId: string, userId: number) => Promise<void>;
    /**
     * The ask (module 01: "assigning an off-duty crew produces a request, not an
     * assignment"). Writes ONE action notification to the member (source request/<id>,
     * type `crew_ask`) and no responder row; the member answers with joinRequest /
     * declineAsk, or the ask is withdrawn when the request closes. Resolves to the
     * server's `{ asked }`: `false` means an ask was ALREADY open (nothing new was
     * written) — the Crew dialog reads it to say so instead of "Asked".
     */
    askResponder: (requestId: string, userId: number) => Promise<{ asked: boolean }>;
    /** The asked member joins the crew (self only; the server checks the open ask). */
    joinRequest: (requestId: string) => Promise<void>;
    /** The asked member declines (self only): the ask resolves, the asker is told, nothing else moves. */
    declineAsk: (requestId: string) => Promise<void>;
    setLeadResponder: (requestId: string, userId: number | undefined) => Promise<void>;
    /** A request attaches to an operation (a link), never becomes one. Null detaches. */
    attachOperation: (id: string, operationId: string | null) => Promise<void>;
    /** The one rating ask, dismissed for good on this request. */
    dismissRatingAsk: (id: string) => Promise<void>;
    /**
     * A request this session just changed or filed, read by its id and landed in the list; a read that failed falls back to the
     * list read. Never rejects. What every act here resolves after; the client home awaits it for the request it just sent.
     */
    settleRequest: (id: string) => Promise<void>;

    // --- Refresh registration ---
    /** DataContext registers its refreshRequests callback here at mount. */
    registerRefreshRequests: (fn: () => Promise<void> | void) => () => void;
    /** DataContext registers its by-id door here (readEntityNow): an act settles on the one row it changed. */
    registerReadEntityNow: (fn: ReadEntityNow) => () => void;
    /** DataContext registers the order's mark here (lib/rowReads.ts `answered`): a read begun before an act's answer stands aside for its row. */
    registerRowAnswered: (fn: (id: string) => void) => () => void;
}

/** The request signals DataCore tells the page of; each may move a count a cut window cannot show. */
const REQUEST_SIGNALS = ['app:realtime:new-request', 'app:realtime:request-update', 'app:realtime:request-delete', 'app:realtime:responder-change'] as const;

/** A count still behind asks again at this pace: a signal's read may never land (one held, or one that failed and was not asked again). */
export const COUNTS_AGAIN_MS = 30_000;

/** The list read that follows an act's own by-id read: one for every act inside this window, so the counts and neighbours settle. */
export const LIST_FOLLOW_MS = 1500;
/** The windows the follow may wait out for an act still in flight. Then it reads: a stream of acts, or one that hangs, never holds the list. */
const LIST_FOLLOW_HOLDS = 1;

/** What an act shows on its row from the press to the answer: the row itself when the act moves nothing, null when the row leaves the list. */
type RowPaint = (row: HydratedServiceRequest) => HydratedServiceRequest | null;
interface PaintOut { id: string; paint: RowPaint }

const painted = (rows: HydratedServiceRequest[], paints: readonly PaintOut[]): HydratedServiceRequest[] => {
    if (paints.length === 0) return rows;
    let changed = false;
    const out = rows.flatMap((row) => {
        let next: HydratedServiceRequest | null = row;
        for (const p of paints) if (next && p.id === row.id) next = p.paint(next);
        if (next !== row) changed = true;
        return next ? [next] : [];
    });
    return changed ? out : rows;
};

/** A move the ladder allows from where the row is; from anywhere else the server refuses it, and nothing is painted. */
const moveTo = (status: ServiceRequestStatus, over?: Partial<HydratedServiceRequest>): RowPaint =>
    (r) => (canTransition(r.status, status) ? { ...r, status, ...over } : r);

const RequestsContext = createContext<RequestsContextValue | null>(null);

export const RequestsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction, registerSliceSetter, realtimeRefetch } = useDataCore();
    const { addToast, playSound } = useNotification();
    const { brandingConfig } = useConfig();

    const [hydratedServiceRequests, setHydratedServiceRequests] = useState<HydratedServiceRequest[]>([]);
    const [requestCounts, setRequestCounts] = useState<RequestCounts | null>(null);
    const [requestsMeta, setRequestsMeta] = useState<RequestsMeta | null>(null);

    // Counts + provenance ride beside the rows on the `requests` subset. Anything
    // that is not the six-key / four-key shape lands as null — the queue then
    // counts the rows it holds (honest under the cap) instead of trusting a stray
    // `counts` or `_meta` that another slice put on the same bundle.
    // `startedAt` is when the read was sent: counts read since the last signal are no longer behind it.
    const lastSignalRef = useRef(0);
    const behindRef = useRef(false);
    const wholeRef = useRef(false);
    const countsWatchersRef = useRef(0);
    const [requestCountsBehind, setRequestCountsBehind] = useState(false);
    const setBehind = useCallback((behind: boolean) => {
        behindRef.current = behind;
        setRequestCountsBehind(behind);
    }, []);
    const landRequestsCounts = useCallback((data: { counts?: unknown; _meta?: unknown; requestCounts?: unknown; requestsMeta?: unknown } | null | undefined, startedAt?: number) => {
        // The `requests` subset carries `counts` / `_meta`; the boot bundle carries them under
        // their own names (one flat spread — a generic key could be shadowed by another slice).
        // The NAMED key wins: a generic `_meta` / `counts` riding the same payload is some other
        // slice's, never this window's.
        const counts = data?.requestCounts ?? data?.counts;
        const meta = data?.requestsMeta ?? data?._meta;
        setRequestCounts(isRequestCounts(counts) ? counts : null);
        setRequestsMeta(isRequestsMeta(meta) ? meta : null);
        wholeRef.current = isRequestsMeta(meta) && !meta.saturated;
        if (wholeRef.current || (startedAt !== undefined && startedAt >= lastSignalRef.current)) setBehind(false);
    }, [setBehind]);

    // A signal over a cut window: the counts are behind it until a list read begun since it has landed.
    useEffect(() => {
        const heard = () => {
            if (wholeRef.current) return;
            lastSignalRef.current = Date.now();
            setBehind(true);
            if (countsWatchersRef.current > 0) realtimeRefetch('requests');
        };
        REQUEST_SIGNALS.forEach((name) => window.addEventListener(name, heard));
        return () => REQUEST_SIGNALS.forEach((name) => window.removeEventListener(name, heard));
    }, [realtimeRefetch, setBehind]);
    const watchRequestCounts = useCallback(() => {
        const ask = () => { if (behindRef.current) realtimeRefetch('requests'); };
        countsWatchersRef.current += 1;
        ask();
        const again = setInterval(ask, COUNTS_AGAIN_MS);
        return () => {
            countsWatchersRef.current -= 1;
            clearInterval(again);
        };
    }, [realtimeRefetch]);

    // --- Refresh-callback registration plumbing ---
    const refreshRequestsRef = useRef<(() => Promise<void> | void) | null>(null);
    const readEntityRef = useRef<ReadEntityNow | null>(null);

    const registerRefreshRequests = useCallback((fn: () => Promise<void> | void) => {
        refreshRequestsRef.current = fn;
        return () => { if (refreshRequestsRef.current === fn) refreshRequestsRef.current = null; };
    }, []);
    const registerReadEntityNow = useCallback((fn: ReadEntityNow) => {
        readEntityRef.current = fn;
        return () => { if (readEntityRef.current === fn) readEntityRef.current = null; };
    }, []);
    const rowAnsweredRef = useRef<((id: string) => void) | null>(null);
    const registerRowAnswered = useCallback((fn: (id: string) => void) => {
        rowAnsweredRef.current = fn;
        return () => { if (rowAnsweredRef.current === fn) rowAnsweredRef.current = null; };
    }, []);

    // --- The paints of the acts still out ---
    // Every landing (a list, the boot, a by-id read, the realtime patch) goes through this setter, and the paint of an act not
    // yet answered is laid over what landed: a read begun before the server wrote never takes the press back.
    const paintsOutRef = useRef<readonly PaintOut[]>([]);
    const landRows = useCallback<React.Dispatch<React.SetStateAction<HydratedServiceRequest[]>>>((action) => {
        const paints = paintsOutRef.current;
        setHydratedServiceRequests(prev => painted(typeof action === 'function' ? action(prev) : action, paints));
    }, []);

    // --- The list read that follows the acts ---
    // Acts in flight: the follow waits a window for them, so one read answers for a run of acts.
    const actsInFlightRef = useRef(0);
    const followTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (followTimerRef.current !== null) clearTimeout(followTimerRef.current);
        followTimerRef.current = null;
    }, []);

    // The list now. It answers for every act before it, so a follow still waiting is spent.
    const refreshRequestsFn = useCallback(async () => {
        if (followTimerRef.current !== null) { clearTimeout(followTimerRef.current); followTimerRef.current = null; }
        const fn = refreshRequestsRef.current;
        if (fn) await fn();
    }, []);
    const followList = useCallback(() => {
        const arm = (holds: number) => {
            followTimerRef.current = setTimeout(() => {
                followTimerRef.current = null;
                if (actsInFlightRef.current > 0 && holds > 0) arm(holds - 1);
                else void refreshRequestsFn();
            }, LIST_FOLLOW_MS);
        };
        if (followTimerRef.current === null) arm(LIST_FOLLOW_HOLDS);
    }, [refreshRequestsFn]);

    // The read starts after the act's answer (never the act's own signal's patch, which started before it), and the list follows
    // unawaited. A read that failed is the list read the act used to wait for.
    const settleRequest = useCallback(async (id: string): Promise<void> => {
        const read = readEntityRef.current;
        if (read) {
            try {
                const row = read('requests', id);
                followList();
                await row;
                return;
            } catch {
                // The list read below.
            }
        }
        await refreshRequestsFn();
    }, [followList, refreshRequestsFn]);

    const sendAct = useCallback(async (action: string, payload: unknown, opts?: RpcOptions, paint?: RowPaint) => {
        // What this tab's act moves is its own news (lib/requestToastReads.ts): the act names the request, and an act that shows
        // its result at the press carries its paint, so the staff request toast never tells this tab of the status it leaves.
        const requestId: unknown = (payload as { requestId?: unknown } | null)?.requestId;
        if (typeof requestId === 'string') window.dispatchEvent(new CustomEvent(REQUEST_ACT_EVENT, { detail: paint ? { requestId, paint } : { requestId } }));
        actsInFlightRef.current += 1;
        try {
            return opts === undefined ? await rpcAction(action, payload) : await rpcAction(action, payload, opts);
        } finally {
            actsInFlightRef.current -= 1;
        }
    }, [rpcAction]);
    // An act that shows its result at the press. Its paint lies over every read that lands until the answer; from the answer on,
    // a read that started before it stands aside (a refusal marks nothing: the row is as it was, and rollBack reads the list).
    const sendPainted = useCallback(async (id: string, paint: RowPaint, action: string, payload: unknown) => {
        const out: PaintOut = { id, paint };
        paintsOutRef.current = [...paintsOutRef.current, out];
        setHydratedServiceRequests(prev => painted(prev, [out]));
        try {
            const res = await sendAct(action, payload, undefined, paint);
            rowAnsweredRef.current?.(id);
            return res;
        } finally {
            paintsOutRef.current = paintsOutRef.current.filter(p => p !== out);
        }
    }, [sendAct]);

    // --- Slice-setter registration ---
    useEffect(() => {
        const unreg = registerSliceSetter('requests', (data: any) => {
            // Counts + _meta land only WITH the rows: the boot bundle spreads every
            // subset into one object, and a payload that carries no `requests` (a
            // 'main' refresh, a settings push) says nothing about this window.
            if (data.requests) {
                landRows(data.requests);
                landRequestsCounts(data);
            }
        });
        return unreg;
    }, [registerSliceSetter, landRequestsCounts, landRows]);

    // --- CRUD methods ---
    // An act that shows its result at the press goes through sendPainted, the
    // rest through sendAct; payloads are the SessionContext originals'.

    // The door rides the action payload beside `newRequest` (not inside it — it is not
    // something the client typed): `request:create` accepts `public_page` / `directory`
    // from a client caller and writes `client_home` for anything else. Absent, the payload
    // is exactly what it was.
    const createRequest = useCallback((data: any, door?: ArrivalDoor) =>
        sendAct('request:create', door ? { newRequest: data, door } : { newRequest: data }).then((res) => {
            playSound(brandingConfig.newRequestSoundUrl);
            // Not awaited: the caller reads the filed row by its id (readFiledRequest, or settleRequest on the client home).
            void refreshRequestsFn();
            return res.id;
        }),
    [sendAct, playSound, brandingConfig.newRequestSoundUrl, refreshRequestsFn]);

    const createAdHocRequest = useCallback((data: any) =>
        sendAct('request:create_adhoc', { newRequest: data }).then((res) => {
            playSound(brandingConfig.newRequestSoundUrl);
            void refreshRequestsFn();
            return res.id;
        }),
    [sendAct, playSound, brandingConfig.newRequestSoundUrl, refreshRequestsFn]);

    const cancelRequest = useCallback((id: string, reason?: string) => {
        // A row already closed (the act's own signal may land it before the answer) stays as it closed.
        const paint: RowPaint = (r) => TERMINAL_REQUEST_STATUSES.includes(r.status) ? r
            : { ...r, status: canTransition(r.status, ServiceRequestStatus.Cancelled) ? ServiceRequestStatus.Cancelled : ServiceRequestStatus.Aborted };
        // A dispatch cancel carries the caller's reason; the client's own
        // Cancel passes none and the server writes the fixed words for them.
        return sendPainted(id, paint, 'request:cancel', { requestId: id, ...(reason ? { reason } : {}) }).then(() => settleRequest(id)).catch(async (err: unknown) => {
            // ROLL BACK the optimistic write. cancelServiceRequest now enforces
            // ownership + a status precondition, so a refusal is reachable in normal
            // play for the first time: the client hits Cancel just as a responder
            // accepts, and the server answers "already accepted — ask a dispatcher".
            // Without this the row stays locally 'Cancelled' and the callers swallow
            // the rejection into console.error, so the client is shown a successful
            // cancel over a mission that is still live.
            // The same contract as every other writer's rollBack: refresh, then rethrow so
            // the CALLER toasts — the member detail and the client thread both do, and a
            // toast here as well said "Cancel Failed" twice.
            await refreshRequestsFn();
            throw err;
        });
    }, [sendPainted, settleRequest, refreshRequestsFn]);

    // ROLL BACK an optimistic paint the server refused. The ladder guard
    // (canTransition, lib/db/requests.ts updateRequestStatus) refuses an illegal move
    // and writes NOTHING — so no request_update arrives to correct the row, and a
    // stale slice (the row advanced under another dispatcher) would keep showing a
    // move that never happened. Every optimistic writer below ends in this, the way
    // cancelRequest does: refresh from the server, then rethrow so the caller's
    // toast still fires.
    const rollBack = useCallback(async (err: unknown): Promise<never> => {
        await refreshRequestsFn();
        throw err;
    }, [refreshRequestsFn]);

    const deleteRequest = useCallback((id: string) =>
        sendPainted(id, () => null, 'request:delete', { requestId: id }).then(async () => {
            addToast('Request deleted', null, '', { variant: 'success' });
            await refreshRequestsFn();
        }).catch(rollBack),
    [sendPainted, addToast, refreshRequestsFn, rollBack]);

    const updateRequestStatus = useCallback((id: string, status: ServiceRequestStatus, notes?: string, report?: any, reason?: string) => {
        // Optimistic ONLY for a move the ladder allows (lib/requestStates.ts): the
        // server refuses an illegal one and writes nothing, so painting it here
        // would show a move that never happened until the next refresh.
        return sendPainted(id, moveTo(status), 'request:update_status', { requestId: id, status, notes, report, reason }).then(() => settleRequest(id)).catch(rollBack);
    }, [sendPainted, settleRequest, rollBack]);

    const rateRequest = useCallback((id: string, rating: number, feedback: string) =>
        sendAct('request:rate', { requestId: id, rating, feedback }).then(async () => {
            addToast('Rating sent', null, '', { variant: 'success' });
            await settleRequest(id);
        }),
    [sendAct, addToast, settleRequest]);

    const acceptRequest = useCallback((id: string, memberId: number, riskReason?: string) =>
        sendPainted(id, moveTo(ServiceRequestStatus.Accepted), 'request:accept', { requestId: id, memberId, ...(riskReason !== undefined ? { riskReason } : {}) }).then(async () => {
            playSound(brandingConfig.assignmentSoundUrl);
            await settleRequest(id);
        }).catch(rollBack),
    [sendPainted, playSound, brandingConfig.assignmentSoundUrl, settleRequest, rollBack]);

    const refuseRequest = useCallback((id: string, reason: string, riskReason?: string) =>
        sendPainted(id, moveTo(ServiceRequestStatus.Refused), 'request:refuse', { requestId: id, reason, ...(riskReason !== undefined ? { riskReason } : {}) })
            .then(() => settleRequest(id)).catch(rollBack),
    [sendPainted, settleRequest, rollBack]);

    // A mission-log entry is internal unless the author marks it "to the client" — the flag is sent explicitly
    // (false, not absent) so the server never has to guess the default. The notes resolve at their answer and read
    // nothing: the screens paint the entry over the list (usePendingAct, settlesOn 'read') and reconcile with
    // settleRequest, so the paint goes with the note's OWN read. A list begun before the note was written (an
    // earlier act's follow) never takes it off.
    const addRequestNote = useCallback(async (id: string, note: string, toClient: boolean = false): Promise<void> => {
        await sendAct('request:add_note', { requestId: id, note, toClient });
    }, [sendAct]);

    const addCrewNote = useCallback(async (id: string, note: string, toClient: boolean = false): Promise<void> => {
        await sendAct('request:crew_note', { requestId: id, note, toClient });
    }, [sendAct]);

    const addClientNote = useCallback(async (id: string, note: string): Promise<void> => {
        await sendAct('request:client_note', { requestId: id, note });
    }, [sendAct]);

    const triageRequest = useCallback((id: string, notes: string, urgency: string) =>
        sendPainted(id, moveTo(ServiceRequestStatus.Triaged, { urgency: urgency as HydratedServiceRequest['urgency'] }), 'request:triage', { requestId: id, notes, urgency })
            .then(() => settleRequest(id)).catch(rollBack),
    [sendPainted, settleRequest, rollBack]);

    const adminAcceptAndAssignRequest = useCallback((id: string, leadId: number, notes: string, urgency?: string) =>
        sendPainted(id, moveTo(ServiceRequestStatus.Accepted, urgency ? { urgency: urgency as HydratedServiceRequest['urgency'] } : {}), 'request:admin_accept', { requestId: id, leadResponderId: leadId, notes, urgency }).then(async () => {
            playSound(brandingConfig.assignmentSoundUrl);
            await settleRequest(id);
        }).catch(rollBack),
    [sendPainted, playSound, brandingConfig.assignmentSoundUrl, settleRequest, rollBack]);

    // A crew dispatched onto a row nobody had taken IS the acceptance (the server moves
    // it); a re-dispatch on a row already taken, or a pure clear, moves nothing — paint
    // exactly what the server will do.
    const dispatchMembers = useCallback((id: string, memberIds: number[]) => {
        const paint: RowPaint = memberIds.length > 0 ? moveTo(ServiceRequestStatus.Accepted) : (r) => r;
        return sendPainted(id, paint, 'request:dispatch_members', { requestId: id, memberIds }).then(async () => {
            playSound(brandingConfig.assignmentSoundUrl);
            await settleRequest(id);
        }).catch(rollBack);
    }, [sendPainted, playSound, brandingConfig.assignmentSoundUrl, settleRequest, rollBack]);

    const startMission = useCallback((id: string) =>
        sendPainted(id, moveTo(ServiceRequestStatus.InProgress), 'request:start', { requestId: id }).then(() => settleRequest(id)).catch(rollBack),
    [sendPainted, settleRequest, rollBack]);

    const completeRequest = useCallback((requestId: string, report: any, userId: number) => {
        // The server closes with `report.outcome` when it is a close, else Success —
        // paint the same word, and only when the ladder allows the move from here.
        const outcome: ServiceRequestStatus = TERMINAL_REQUEST_STATUSES.includes(report?.outcome) ? report.outcome : ServiceRequestStatus.Success;
        return sendPainted(requestId, moveTo(outcome), 'request:complete', { requestId, report, userId }).then(() => settleRequest(requestId)).catch(rollBack);
    }, [sendPainted, settleRequest, rollBack]);

    const addResponder = useCallback((requestId: string, userId: number, opts?: RpcOptions) =>
        sendAct('request:add_responder', { requestId, memberId: userId }, opts).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);

    // The board's Tasked moves on the server's own `duty_update { part: 'board' }` (one per tasking).
    const taskElement = useCallback((requestId: string, elementId: string, opts?: RpcOptions) =>
        sendAct('request:task_element', { requestId, elementId }, opts).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);

    // The server's `{ asked }` is handed back after the refresh is dispatched: only an
    // explicit `false` (an ask already open for this member) reads as not-asked. Not awaited: an ask writes no
    // responder row, so the request's own row says nothing new.
    const askResponder = useCallback((requestId: string, userId: number): Promise<{ asked: boolean }> =>
        sendAct('request:ask_responder', { requestId, memberId: userId }).then((res: unknown) => {
            void settleRequest(requestId);
            return { asked: (res as { asked?: unknown } | null | undefined)?.asked !== false };
        }),
    [sendAct, settleRequest]);
    const joinRequest = useCallback((requestId: string) =>
        sendAct('request:join', { requestId }).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);
    const declineAsk = useCallback((requestId: string) =>
        sendAct('request:decline_ask', { requestId }).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);
    const removeResponder = useCallback((requestId: string, userId: number) =>
        sendAct('request:remove_responder', { requestId, memberId: userId }).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);

    const setLeadResponder = useCallback((requestId: string, userId: number | undefined) =>
        sendAct('request:set_lead', { requestId, memberId: userId }).then(() => settleRequest(requestId)),
    [sendAct, settleRequest]);

    // A link, never a copy. No optimistic write — the server asserts the
    // operation is the org's own before it links, and a refused id painted here
    // would show a link that never existed until the next refresh.
    const attachOperation = useCallback((id: string, operationId: string | null) =>
        sendAct('request:attach_operation', { requestId: id, operationId }).then(() => settleRequest(id)),
    [sendAct, settleRequest]);

    // Asked once, dismissed for good — a server flag, so the ask stays gone on
    // every device. Painted first so the bell drops the item on the click, rolled
    // back (a refresh) when the server refuses.
    const dismissRatingAsk = useCallback((id: string) => {
        const dismissedAt = new Date().toISOString();
        const paint: RowPaint = (r) => r.ratingDismissedAt ? r : { ...r, ratingDismissedAt: dismissedAt };
        return sendPainted(id, paint, 'request:dismiss_rating', { requestId: id }).then(() => settleRequest(id)).catch(rollBack);
    }, [sendPainted, settleRequest, rollBack]);

    const value = useMemo<RequestsContextValue>(() => ({
        hydratedServiceRequests, requestCounts, requestsMeta, requestCountsBehind, watchRequestCounts,
        setHydratedServiceRequests: landRows, landRequestsCounts,
        createRequest, createAdHocRequest,
        cancelRequest, deleteRequest, updateRequestStatus,
        rateRequest, acceptRequest, refuseRequest,
        addRequestNote, addCrewNote, addClientNote, triageRequest, adminAcceptAndAssignRequest,
        dispatchMembers, startMission, completeRequest,
        addResponder, taskElement, removeResponder, setLeadResponder, askResponder, joinRequest, declineAsk,
        attachOperation, dismissRatingAsk, settleRequest,
        registerRefreshRequests, registerReadEntityNow, registerRowAnswered,
    }), [
        hydratedServiceRequests, requestCounts, requestsMeta, requestCountsBehind, watchRequestCounts, landRows, landRequestsCounts,
        createRequest, createAdHocRequest,
        cancelRequest, deleteRequest, updateRequestStatus,
        rateRequest, acceptRequest, refuseRequest,
        addRequestNote, addCrewNote, addClientNote, triageRequest, adminAcceptAndAssignRequest,
        dispatchMembers, startMission, completeRequest,
        addResponder, taskElement, removeResponder, setLeadResponder, askResponder, joinRequest, declineAsk,
        attachOperation, dismissRatingAsk, settleRequest,
        registerRefreshRequests, registerReadEntityNow, registerRowAnswered,
    ]);

    return <RequestsContext value={value}>{children}</RequestsContext>;
};

export const useRequests = (): RequestsContextValue => {
    const ctx = use(RequestsContext);
    if (!ctx) throw new Error('useRequests must be used within a RequestsProvider');
    return ctx;
};

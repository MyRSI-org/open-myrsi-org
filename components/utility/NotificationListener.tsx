import React, { useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useConfig } from '../../contexts/ConfigContext';
import { ServiceRequestStatus } from '../../types';
import { holdsRequestBoardPerm } from '../../lib/db/requestScope';
import { permissionSatisfied } from '../../lib/permissionImplications';
import { useNotification } from '../../contexts/NotificationContext';
import { debugLog } from '../../lib/debugLog';
import { BULLETIN_UPDATE_EVENT, isOwnBulletin, type BulletinUpdateDetail } from '../../lib/intelRealtime';
import { usePersistentNotificationsIfAny } from '../../contexts/PersistentNotificationsContext';
import { isClientMovementNotice } from '../../lib/requestStates';
import { REQUEST_ACT_EVENT, REQUEST_LIST_READ_EVENT, REQUEST_ROW_READ_EVENT, requestReadOrder, type RequestListRead, type RequestRowRead } from '../../lib/requestToastReads';
import type { HydratedServiceRequest, PersistentNotification } from '../../types';

/** How long a raised bulletin waits for this reader's own gated re-read to carry it before the toast is dropped. */
const BULLETIN_TOAST_WAIT_MS = 60_000;
/** How long a request's update waits for this reader's own re-read of the request before nothing is said. */
const REQUEST_TOAST_WAIT_MS = 30_000;

const topNoticeId = (rows: readonly PersistentNotification[]): number => rows.reduce((top, n) => Math.max(top, n.id), 0);


// Architectural note: this component hears the org's signals as window
// CustomEvents that DataCoreContext re-emits from the tab's one live stream.
// It opens no stream of its own.
const NotificationListener: React.FC = () => {
    const { currentUser } = useAuth();
    const { hydratedServiceRequests, activeBulletins } = useData();
    const { brandingConfig } = useConfig();
    const { addToast, playSound } = useNotification();

    // Use refs to avoid stale closure issues
    const currentUserRef = useRef(currentUser);
    const addToastRef = useRef(addToast);
    const playSoundRef = useRef(playSound);
    const brandingConfigRef = useRef(brandingConfig);
    const hydratedRequestsRef = useRef(hydratedServiceRequests);
    // A raised bulletin is announced only once THIS reader's own clearance-gated re-read carries it (the relay reaches every
    // intel:view holder, cleared or not, so a toast on the relay alone would tell a reader below the bulletin's level that it
    // exists and when it was raised). Pending ids wait here; the live-bulletins slice settles them.
    const activeBulletinsRef = useRef(activeBulletins);
    const pendingBulletinsRef = useRef(new Map<string, number>());
    const announceBulletinsRef = useRef<() => void>(() => {});
    // Security stage 3 (question 2): `request_update` names its request alone. The staff toast waits for this reader's own
    // read of the request that began after the signal came, by its id or in the requests list that carries it (the patch gate
    // folds a busy minute's by-id reads into the list; lib/requestToastReads.ts), and compares the status it carries
    // with the one held when the signal came; a request this tab did not hold then is not toasted. `since` is the signal still
    // unsettled, `latest` the last one heard, `at` when, for the wait.
    const pendingRequestsRef = useRef(new Map<string, { before: string; since: number; latest: number; at: number; own?: string }>());
    // The 16.0.6 review: `new_request` names its request alone, on the staff streams. The toast waits for this reader's own
    // read of the request begun after the signal came (by its id or in the list that carries it), and reads the service type
    // and the requester off it; a request this reader cannot read is never toasted. `since` is the signal's place in
    // requestReadOrder's order, `at` when it came, for the wait.
    const pendingNewRequestsRef = useRef(new Map<string, { since: number; at: number }>());

    useEffect(() => { currentUserRef.current = currentUser; }, [currentUser]);
    useEffect(() => { addToastRef.current = addToast; }, [addToast]);
    useEffect(() => { playSoundRef.current = playSound; }, [playSound]);
    useEffect(() => { brandingConfigRef.current = brandingConfig; }, [brandingConfig]);
    useEffect(() => { hydratedRequestsRef.current = hydratedServiceRequests; }, [hydratedServiceRequests]);
    useEffect(() => { activeBulletinsRef.current = activeBulletins; announceBulletinsRef.current(); }, [activeBulletins]);

    // The request's client's one in-app tell: the status writer's notice, toasted when its row lands in this member's
    // inbox, once per row (each move writes one row), in its own words, with the assignment sound. What the inbox
    // already held when it first loaded is not news. The relays below never toast the client, so a move or a responder
    // change reaches them here or not at all.
    const inbox = usePersistentNotificationsIfAny();
    const inboxRows = inbox?.notifications;
    const inboxLoaded = inbox?.loaded ?? false;
    const inboxMarkRef = useRef<{ uid: number; seen: number | null; staleRows: readonly PersistentNotification[] | null } | null>(null);
    useEffect(() => {
        const uid = currentUser?.id;
        if (uid == null || !inboxLoaded || !inboxRows) return;
        let mark = inboxMarkRef.current;
        if (!mark || mark.uid !== uid) {
            // Another member in this tab: the list in hand is the last member's until their own read lands.
            mark = { uid, seen: null, staleRows: mark ? inboxRows : null };
            inboxMarkRef.current = mark;
        }
        if (mark.seen === null) {
            if (inboxRows !== mark.staleRows) mark.seen = topNoticeId(inboxRows);
            return;
        }
        const since = mark.seen;
        const fresh = inboxRows
            .filter((n) => n.id > since && !n.readAt && isClientMovementNotice(n))
            .sort((a, b) => a.id - b.id);
        mark.seen = Math.max(since, topNoticeId(inboxRows));
        if (fresh.length === 0) return;
        const soundUrl = brandingConfigRef.current?.assignmentSoundUrl;
        fresh.forEach((n, i) => {
            const requestId = typeof n.metadata?.requestId === 'string' ? n.metadata.requestId : undefined;
            addToastRef.current(
                n.title,
                <i className="fa-solid fa-satellite-dish"></i>,
                'bg-accent-soft text-accent border-accent-line',
                { description: n.body || undefined, requestId, silent: !!soundUrl || i > 0 }
            );
        });
        if (soundUrl) playSoundRef.current(soundUrl);
    }, [inboxRows, inboxLoaded, currentUser?.id]);

    // --- Window-event listeners for DataContext-relayed broadcasts ---
    useEffect(() => {
        if (!currentUser) return;

        // Gate on the BOARD PERMISSIONS, never on the derived tier.
        //
        // The old test here was `role === Member || Dispatcher || Admin`, i.e. "not
        // a Client". `role` is not stored — inferUserRoleTier derives it from a
        // handful of permissions, so that test was really:
        //
        //     admin:access OR request:dispatch OR request:triage
        //       OR request:accept OR user:toggle_duty
        //
        // Three of those five are not board permissions at all. A role customised to
        // drop the request:* set but keep user:toggle_duty still resolved to Member,
        // and admin:access — a seeded DISPATCHER default — resolved to Admin. Either
        // one was toasted for every new request in the org, naming its service type,
        // and for every status change on requests they have no part in and cannot
        // open. A widening dressed as a narrowing, which is exactly why the rule
        // exists.
        //
        // holdsRequestBoardPerm is the perm half of the server's board rule
        // (lib/db/requestScope.ts canReadRequestBoard, which also refuses the Client
        // role id; a Client's resolved set holds no board perm), so the toast fires
        // for the people who can already see the request it refers to. The module is
        // dependency-free by design — it exists so both halves can import it without a
        // cycle — so it is safe in the browser bundle. Evaluated at EVENT time, not
        // captured. Every other piece of live state in these handlers is read through
        // a ref for exactly this reason; isStaff was the one value left as a closure
        // capture, and the effect's deps are only [currentUser?.id,
        // currentUser?.organizationId] — so a mid-session permission change, which
        // SessionContext applies by merging a fresh user_detail into currentUser
        // WITHOUT changing its id, did not re-scope these toasts until the next
        // reload. A promoted member kept missing staff toasts; a demoted one kept
        // receiving them.
        const boardReader = () => holdsRequestBoardPerm(currentUserRef.current);

        debugLog("NotificationListener: Initializing for", currentUser.name, "isStaff:", boardReader());

        const pendingNew = pendingNewRequestsRef.current;
        const onNewRequest = (e: Event) => {
            const id: unknown = ((e as CustomEvent).detail as { id?: unknown } | null)?.id;
            debugLog("NotificationListener: new_request event received", { id, isStaff: boardReader() });
            if (typeof id !== 'string' || !boardReader()) return;
            const now = Date.now();
            for (const [rid, p] of [...pendingNew]) if (now - p.at > REQUEST_TOAST_WAIT_MS) pendingNew.delete(rid);
            if (!pendingNew.has(id)) pendingNew.set(id, { since: requestReadOrder(), at: now });
        };

        // A read begun after the signal settles it: a request the reader reads (never one they raised themselves) is toasted
        // once, with the service type the read carries; a request the read does not carry (null) is let go unsaid.
        const settleNewRequest = (read: RequestRowRead) => {
            const waiting = pendingNew.get(read.requestId);
            if (!waiting || read.began < waiting.since) return;
            pendingNew.delete(read.requestId);
            if (Date.now() - waiting.at > REQUEST_TOAST_WAIT_MS || read.status === null) return;
            const user = currentUserRef.current;
            if (!boardReader() || !user || read.clientId === user.id) return;
            debugLog("NotificationListener: SHOWING TOAST for staff new request");
            const serviceType = typeof read.serviceType === 'string' && read.serviceType ? read.serviceType : 'Unknown';
            addToastRef.current(
                `New Priority Request: ${serviceType}`,
                <i className="fa-solid fa-satellite-dish"></i>,
                'bg-accent-soft text-accent',
                { requestId: read.requestId, silent: true }
            );
            const config = brandingConfigRef.current;
            if (config?.newRequestSoundUrl) playSoundRef.current(config.newRequestSoundUrl);
        };

        // Toast each pending bulletin the reader's own read now carries; drop one that waited too long (never cleared, or
        // gone before the read landed). Nothing is said about a bulletin the reader cannot read.
        const pending = pendingBulletinsRef.current;
        const announceBulletins = () => {
            if (pending.size === 0) return;
            const landed = new Set((activeBulletinsRef.current ?? []).map((b) => String(b.id).toLowerCase()));
            const now = Date.now();
            for (const [id, since] of [...pending]) {
                if (landed.has(id)) {
                    pending.delete(id);
                    addToastRef.current(
                        'New intel bulletin',
                        <i className="fa-solid fa-satellite-dish"></i>,
                        'bg-accent-soft text-accent',
                        { silent: true }
                    );
                    const config = brandingConfigRef.current;
                    if (config?.newRequestSoundUrl) playSoundRef.current(config.newRequestSoundUrl);
                } else if (now - since > BULLETIN_TOAST_WAIT_MS) {
                    pending.delete(id);
                }
            }
        };
        announceBulletinsRef.current = announceBulletins;

        const onBulletinUpdate = (e: Event) => {
            const bulletinData = (e as CustomEvent).detail;
            const user = currentUserRef.current;

            // The relay is rebuilt from the bulletin's id and what happened to it (lib/intelRealtime.ts); it carries no author (that
            // would tell every staff socket who raised it). The raising tab skips its own: it counts a raise as its own from the
            // moment it asks until the answer names the bulletin (lib/intelRealtime.ts). A relay that names no bulletin (a coalesced
            // burst) has nothing to check against the reader's read: no toast. Who reads Intelligence is the resolved set through
            // the ladder (a Manage or Verify holder reads it too), never a raw grant.
            const detail = bulletinData as BulletinUpdateDetail | null;
            if (detail?.kind === 'raised' && detail.bulletinId) {
                const perms: string[] = (user as { permissions?: string[] } | null)?.permissions || [];
                if (!permissionSatisfied(perms, 'intel:view')) return;
                if (isOwnBulletin(detail.bulletinId)) return;
                pending.set(detail.bulletinId.toLowerCase(), Date.now());
                announceBulletins();
            }
        };

        // Staff attention toasts: terminal-state changes dispatch needs to see (Cancelled/Failed/Refused) plus completion confirmation, read
        // off this reader's own read of the request (by its id, or the list), never off the signal and never off a change to the list (this
        // tab's own paint is one). A request this tab acts on is let go: what its act moves is its own news, and its own signal's read then
        // moves nothing from its paint. The request's own client is never toasted here: the status writer's notice is their one tell, once per
        // step and in their words; a staff member who OWNS the request is its client too.
        const pendingRequests = pendingRequestsRef.current;
        const toastRequestMove = (id: string, status: string, clientId: number | null | undefined) => {
            const user = currentUserRef.current;
            if (!boardReader() || (user && clientId === user.id)) return;
            const config = brandingConfigRef.current;
            if (status === ServiceRequestStatus.Cancelled || status === ServiceRequestStatus.Failed || status === ServiceRequestStatus.Refused) {
                addToastRef.current(
                    `Request ${status}`,
                    <i className="fa-solid fa-triangle-exclamation"></i>,
                    'bg-risk/10 text-risk border-risk/50',
                    { description: 'A service request requires attention.', requestId: id, silent: true, variant: 'warning' }
                );
                if (config?.newRequestSoundUrl) playSoundRef.current(config.newRequestSoundUrl);
            } else if (status === ServiceRequestStatus.Success) {
                addToastRef.current(
                    `Request Completed`,
                    <i className="fa-solid fa-circle-check"></i>,
                    'bg-ok/10 text-ok border-ok/50',
                    { description: 'A service request has been completed successfully.', requestId: id, silent: true }
                );
                if (config?.assignmentSoundUrl) playSoundRef.current(config.assignmentSoundUrl);
            }
        };

        const onRequestUpdate = (e: Event) => {
            const requestId: unknown = ((e as CustomEvent).detail as { requestId?: unknown } | null)?.requestId;
            debugLog("NotificationListener: request_update event received", { requestId });
            if (typeof requestId !== 'string' || !boardReader()) return;
            const now = Date.now();
            for (const [id, p] of [...pendingRequests]) if (now - p.at > REQUEST_TOAST_WAIT_MS) pendingRequests.delete(id);
            const order = requestReadOrder();
            const waiting = pendingRequests.get(requestId);
            if (waiting) { waiting.latest = order; waiting.at = now; return; }
            const held = ((hydratedRequestsRef.current ?? []) as Array<{ id: string; status: string }>).find((r) => r.id === requestId);
            if (!held) return;
            pendingRequests.set(requestId, { before: held.status, since: order, latest: order, at: now });
        };

        // A read that began before the signal may not carry its move: it settles nothing. One that began after the first signal
        // still waiting but before the last carries the first: it says so, and the request waits for a read begun after the last.
        // A by-id read and the list settle alike; a request the list does not carry (a cut window) waits on.
        const settleRequestRead = (read: RequestRowRead) => {
            const waiting = pendingRequests.get(read.requestId);
            if (!waiting || read.began < waiting.since) return;
            if (Date.now() - waiting.at > REQUEST_TOAST_WAIT_MS) { pendingRequests.delete(read.requestId); return; }
            if (read.status !== null && read.status !== waiting.before && read.status !== waiting.own) {
                const held = ((hydratedRequestsRef.current ?? []) as Array<{ id: string; clientId?: number }>).find((r) => r.id === read.requestId);
                toastRequestMove(read.requestId, read.status, read.clientId ?? held?.clientId);
            }
            if (read.status === null || read.began > waiting.latest) pendingRequests.delete(read.requestId);
            else { waiting.before = read.status; waiting.since = waiting.latest; }
        };
        const onRequestRowRead = (e: Event) => {
            const read = (e as CustomEvent).detail as RequestRowRead | null;
            if (!read) return;
            settleNewRequest(read);
            settleRequestRead(read);
        };
        const onRequestListRead = (e: Event) => {
            const list = (e as CustomEvent).detail as RequestListRead | null;
            if (!list || (pendingRequests.size === 0 && pendingNew.size === 0)) return;
            for (const row of list.rows) {
                const read: RequestRowRead = { requestId: row.id, began: list.began, status: row.status, clientId: row.clientId, serviceType: row.serviceType ?? null };
                if (pendingNew.has(row.id)) settleNewRequest(read);
                if (pendingRequests.has(row.id)) settleRequestRead(read);
            }
        };

        // A request still waiting when this tab acts on it stays waiting: a move another tab made first is still news when a read
        // begun after its signal lands. What this tab's own act leaves (the status its paint shows) is never toasted; an act that
        // moves no status changes nothing, and one that takes the request away lets it go.
        const onRequestAct = (e: Event) => {
            const detail = (e as CustomEvent).detail as { requestId?: unknown; paint?: unknown } | null;
            const requestId = detail?.requestId;
            if (typeof requestId !== 'string') return;
            const waiting = pendingRequests.get(requestId);
            if (!waiting || typeof detail?.paint !== 'function') return;
            const held = ((hydratedRequestsRef.current ?? []) as HydratedServiceRequest[]).find((r) => r.id === requestId);
            if (!held) return;
            const left = (detail.paint as (row: HydratedServiceRequest) => HydratedServiceRequest | null)(held);
            if (left === null) pendingRequests.delete(requestId);
            else waiting.own = left.status;
        };

        window.addEventListener('app:realtime:new-request', onNewRequest);
        window.addEventListener(BULLETIN_UPDATE_EVENT, onBulletinUpdate);
        window.addEventListener('app:realtime:request-update', onRequestUpdate);
        window.addEventListener(REQUEST_ROW_READ_EVENT, onRequestRowRead);
        window.addEventListener(REQUEST_LIST_READ_EVENT, onRequestListRead);
        window.addEventListener(REQUEST_ACT_EVENT, onRequestAct);

        return () => {
            announceBulletinsRef.current = () => {};
            pending.clear();
            pendingRequests.clear();
            pendingNew.clear();
            window.removeEventListener('app:realtime:new-request', onNewRequest);
            window.removeEventListener(BULLETIN_UPDATE_EVENT, onBulletinUpdate);
            window.removeEventListener('app:realtime:request-update', onRequestUpdate);
            window.removeEventListener(REQUEST_ROW_READ_EVENT, onRequestRowRead);
            window.removeEventListener(REQUEST_LIST_READ_EVENT, onRequestListRead);
            window.removeEventListener(REQUEST_ACT_EVENT, onRequestAct);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: keyed on user identity (id + organizationId) to scope listeners per session; whole-object dep would re-mount on every profile field change.
    }, [currentUser?.id, currentUser?.organizationId]);

    // Responder change awareness for peer staff already on the request (never its
    // client). Self-assignment toasts live in AuthContext; here we only fire when
    // the affected user is someone *else*.
    //
    // Now driven by the `responder_change` signal relayed by DataCoreContext
    // as a window event — nothing of its own to open.
    useEffect(() => {
        if (!currentUser) return;

        const onResponderChange = (e: Event) => {
            const detail = (e as CustomEvent).detail as { requestId?: string; userId?: number; action?: 'assigned' | 'unassigned' } | undefined;
            if (!detail || !detail.requestId || detail.action === undefined) return;

            const user = currentUserRef.current;
            const toast = addToastRef.current;
            const sound = playSoundRef.current;
            const config = brandingConfigRef.current;
            const requests = hydratedRequestsRef.current;

            if (!user || detail.userId === user.id) return; // self-toast lives in AuthContext

            const matchingRequest = requests.find((r: any) => r.id === detail.requestId);
            if (!matchingRequest) return;

            // The request's client is never told about a responder joining or leaving; only a peer already on the
            // request hears of it.
            if (matchingRequest.clientId === user.id) return;
            if (!matchingRequest.assignedMemberIds?.includes(user.id)) return;

            if (detail.action === 'assigned') {
                toast(`New responder added to your mission`, <i className="fa-solid fa-user-plus"></i>, 'bg-ok/10 text-ok border-ok/50', { requestId: detail.requestId, silent: true });
                if (config?.assignmentSoundUrl) sound(config.assignmentSoundUrl);
            } else if (detail.action === 'unassigned') {
                toast(`Teammate off your mission`, <i className="fa-solid fa-user-minus"></i>, 'bg-warn/10 text-warn border-warn/50', { requestId: detail.requestId, silent: true });
                if (config?.assignmentSoundUrl) sound(config.assignmentSoundUrl);
            }
        };

        window.addEventListener('app:realtime:responder-change', onResponderChange);
        return () => window.removeEventListener('app:realtime:responder-change', onResponderChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: same per-session-scoping pattern as the listener effect above.
    }, [currentUser?.id, currentUser?.organizationId]);

    return null;
};

export default NotificationListener;

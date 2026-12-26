

import { BadRequest } from '../../api/actions/badRequest.js';
import { ServiceRequest, ServiceRequestStatus, UrgencyLevel, HydratedServiceRequest } from '../../types.js';
import type { QueuedReason, RequestDoor } from '../../types.js';
import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles } from './common.js';
import type { Tables } from './rows.js';
import { assertIdsInOrg } from './assertIds.js';
import { RenderableDenial, SecurityDenial, isOpaqueServerError } from '../errors.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { userHoldsPermission } from './permissionHolders.js';
import { memberByRsiHandle } from './users.js';
import { toServiceRequest } from './mappers.js';
import { moveClientReputation, REPUTATION_BUSY_WORDS } from './reputationMoves.js';
import { withShortLease } from './shortLease.js';
import { readRequestFacts } from './opSignal.js';
import { liveHub } from '../live/hub.js';
// Direct import, never via the lib/db.js barrel (the rule api/actions/finances.ts records):
// tests that mock the barrel must still reach the real reading, and a barrel import here
// would be a cycle (lib/db.ts re-exports this file).
import { getDutyReading, readDutySettings } from './duty.js';
// Tasking an element. A cycle by design (dutyCrews' joinCrew calls addJoinerToCrewTaskings below); each side calls
// the other only inside functions, never at load.
import { assertElementInOrg, signalDuty } from './dutyCrews.js';
import { modeAtLeast } from '../duty.js';
import { CREW_WORDS } from '../dutyCrew.js';
import {
    ACTIVE_REQUEST_STATUSES, COMPLETED_STATUSES, CLIENT_CANCELLABLE, CLIENT_STAND_DOWN_REASON,
    STAND_DOWN_REASON_MAX, canTransition, needsReason, isActiveStatus, isTerminalStatus, CLIENT_MOVEMENT_NOTICE,
} from '../requestStates.js';
import { clampRating, REQUEST_LOCK_FLOOR, REQUEST_LOCK_WORDS } from '../reputation.js';
// The ONE place this module writes money (a completed job's fee on the treasury desk).
import { bookRequestFee, requestFeeLineExists, REQUEST_FEE_KEEPS_REQUEST_WORDS, storedFeeFigureOf } from './requestFee.js';

// Confirm every assigned user id belongs to the caller's org before linking it to a
// request (request_responders / lead_responder_id). memberIds are client-supplied and
// NOT forced by the dispatcher; without this a dispatcher could attach (and push-notify
// + surface via the responder embed) an arbitrary cross-org user — an identity oracle.
//
// Delegates to the shared assertIdsInOrg (lib/db/assertIds.ts), which refuses a
// non-id rather than dropping it and returns the validated set — see the contract
// there for why both halves matter. null/undefined stay legal: they are the "no
// member" value on the optional-id callers (setLeadResponder's clear, an absent lead).
async function assertMembersInOrg(memberIds: Array<unknown>, organizationId: string): Promise<number[]> {
    return assertIdsInOrg('users', memberIds, organizationId, {
        fn: 'assertMembersInOrg',
        message: 'Assigned member does not belong to this organization.',
        field: 'memberId',
    });
}
import { sendPushToStaff } from '../push.js';
import { createNotification, notify, resolveNotifications } from './notifications.js';
import { closeNetRoom } from './commsVoice.js';
import { signalCutOff } from './commsCutSignal.js';
import { roomForRequest } from '../commsNets.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { REQUEST_PARTY_INFO_MAX, REQUEST_PARTY_HANDLES_MAX, REQUEST_PARTY_WORDS, partyHandleOf, partyHandlesOf } from '../requestParty.js';
import { log as baseLog } from '../log.js';
// What a movement writes to Intelligence (the decision record, the positive half). Outside the barrel.
import { afterRequestMove, afterRequestRated, type RequestCaution } from './requestIntel.js';
import { partnerStampAtFiling } from './alliances/priority.js';
import { operationIdsReaderMaySee } from './opLinkVisibility.js';
import type { OperationReader } from '../operations/projection.js';
export type { RequestCaution } from './requestIntel.js';

const log = baseLog.child({ module: 'db.requests' });

/**
 * Every row about ONE request links to that record, never to the module front page —
 * the 1c address (`lib/addressable.ts`). The spine validates the shape
 * (isNotificationLink), and the bell resolves it through the gated by-id fetcher.
 */
const requestAddress = (requestId: string): string => `?view=request-detail&request=${requestId}`;

// Completion report passed to completeRequest. Mirrors the RPC payload shape in
// api/actions/requests.ts (lib/db cannot import from the action layer — wrong
// dependency direction), and is a superset of updateRequestStatus's report arg.
interface RequestReport {
    notes?: string;
    uecEarned?: number;
    medigelConsumed?: number;
    clientReputationChange?: number;
    outcome?: string;
    /** The stand-down reason when the outcome is Aborted — required there, ignored otherwise. */
    reason?: string;
}

/** The staff note-only bound; the client's "tell the crew" note is tighter (CLIENT_NOTE_MAX). */
const STAFF_NOTE_MAX = 4000;
/** The client's "Tell the crew something…" note (4b) — bounded so the thread never becomes a message channel. */
const CLIENT_NOTE_MAX = 1000;
/**
 * How many notes one client's request holds, and how many a client sends in an hour across their requests. Every note is a
 * history row each read of the request (the board's window included) carries, so the thread stays bounded.
 */
export const CLIENT_NOTES_PER_REQUEST_MAX = 20;
export const CLIENT_NOTES_PER_HOUR_MAX = 30;
const CLIENT_NOTES_HOUR_MS = 60 * 60_000;
export const CLIENT_NOTES_FULL_WORDS = 'This request holds as many of your notes as it can. The crew will reach you here.';
export const CLIENT_NOTES_PACE_WORDS = 'You have sent a lot of notes this hour. Try again later.';
export const CLIENT_NOTES_UNREAD_WORDS = "Couldn't send your note. Try again.";
/**
 * A responder's own notes (request:crew_note) are bounded as the client's are, with more room: a crew logs its work. Every entry
 * they wrote on the request counts, internal or to the client.
 */
export const CREW_NOTES_PER_REQUEST_MAX = 40;
export const CREW_NOTES_PER_HOUR_MAX = 60;
export const CREW_NOTES_FULL_WORDS = 'This request holds as many of your entries as it can. Ask a dispatcher to add this one.';
export const CREW_NOTES_PACE_WORDS = 'You have logged a lot of entries this hour. Try again later.';
export const CREW_NOTES_UNREAD_WORDS = "Couldn't log your entry. Try again.";
const FEEDBACK_MAX = 2000;

/** A tasking refused on a closed request (the words joinRequest's refusal reads). */
const REQUEST_CLOSED_WORDS = 'This request is closed.';
/** Active requests one crew answers at once: a handful; the cap bounds the joiner's read. */
const TASKINGS_PER_CREW_CAP = 100;

// `request_update { requestId }` and nothing else: it names no status, client or actor. Every reader re-reads the request
// through its own gated read (DataCoreContext's patch; the staff toast reads the status off that read,
// NotificationListener). broadcastToOrg shapes it so whatever an emitter passes (lib/db/opSignal.ts), and the hub hands it
// only to the streams whose member reads the request (the board, its requester, its crew; lib/liveWire.ts
// REQUEST_ADDRESSED_EVENTS), by the request's rows read at the publish.
function broadcastRequestUpdate(requestId: string, organizationId?: string): Promise<void> {
    return broadcastToOrg(organizationId, 'request_update', { requestId });
}

// Notify clients that a user was added to or removed from a request's responder
// list. Replaces a postgres_changes INSERT listener that went silent when
// `request_responders` was dropped from the supabase_realtime publication.
// Without this, no in-app toast/sound fires when someone is assigned or
// unassigned — only push notifications.
function broadcastResponderChange(requestId: string, userId: number, action: 'assigned' | 'unassigned', organizationId?: string) {
    broadcastToOrg(organizationId, 'responder_change', { requestId, userId, action });
}

const generateRequestId = () => `SR-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

/**
 * Reputation floor for raising a service request. Mirrors the threshold the UI
 * has always shown (CreateRequestModal / DashboardView, `reputation <= 10`).
 */
const MIN_REQUEST_REPUTATION = REQUEST_LOCK_FLOOR;

/** The floor's words while the Client role cannot be told: fail closed, said plainly. */
export const REQUEST_FLOOR_UNCHECKED_WORDS = "Couldn't check just now.";

/**
 * A client at or below the reputation floor may not have a request raised for
 * them. Until now this restriction existed ONLY in two React components, so it
 * was never a boundary at all — anyone reaching the RPC directly walked straight
 * past it, and the "reduce their rep to zero" workflow orgs were using as a ban
 * did nothing to a determined caller.
 *
 * Fails CLOSED on a missing row: an unresolvable client is not a client we can
 * clear, and the alternative is a lookup failure quietly re-opening the gate.
 *
 * The floor is a CLIENT rule, decided by the system Client ROLE ID. A member who files a request is
 * never refused on a score: nothing lowers a member's reputation any more (completeRequest) and no
 * staff path can raise it, so a floor on a member would be a lock with no key.
 *
 * While the Client role id cannot be told, the floor still holds. A subject at or under it is
 * refused in REQUEST_FLOOR_UNCHECKED_WORDS (a Client cannot be told from a member then, and an
 * unknown never re-opens the gate); one over it files as before.
 */
async function assertClientMayRaiseRequest(clientId: number, organizationId: string): Promise<void> {
    const { data, error } = await supabase.from('users')
        .select('reputation, role_id')
        .eq('id', clientId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to verify client reputation' });
    if (!data) {
        throw new SecurityDenial('Client not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, clientId },
        });
    }
    if ((data.reputation ?? 0) > MIN_REQUEST_REPUTATION) return;
    const clientRoleId = await clientRoleIdFor(organizationId);
    if (clientRoleId === null) {
        log.warn('request floor: the Client role could not be told; a subject at or under the floor is refused', { organizationId, clientId });
        throw new Error(REQUEST_FLOOR_UNCHECKED_WORDS);
    }
    if (data.role_id !== clientRoleId) return;
    throw new SecurityDenial(REQUEST_LOCK_WORDS, {
        auditEvent: 'authz.reputation_floor.denied',
        fields: { organizationId, clientId },
    });
}

/**
 * The org's system Client ROLE ID, or null when it cannot be told (the reading
 * lib/db/users.ts clientRoleIdFor takes). Reputation is a CLIENT object: decided
 * by the role ID, never the derived tier or a role name.
 */
async function clientRoleIdFor(organizationId: string): Promise<number | null> {
    const id = (await getSystemRoles(organizationId))?.client?.id;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The ONE on-duty reading, taken once at filing. Nobody who can answer ⇒ the row is
 * FILED with a reason and READS as QUEUED (lib/requestStates.ts requestWord). The
 * status stays Submitted — QUEUED is a facet of FILED, not an enum value. `duty_off`
 * (the org does not run shifts) beats `no_units`, since an org with duty off always
 * counts zero and the copy differs. The org's fault, never the client's — which is why
 * it is stored, not merely warned about.
 */
async function queuedReasonAtFiling(organizationId: string): Promise<QueuedReason | null> {
    const reading = await getDutyReading(organizationId);
    // A reading that FAILED is not a reading of zero: the reason is stored on the row as
    // the org's fault, so it is written only from something the app actually observed.
    if (reading.unknown) return null;
    if (reading.mode === 'off') return 'duty_off';
    if (reading.onDutyCount === 0) return 'no_units';
    return null;
}

/**
 * Triage IS owed work, so the "new request" notice is an ACTION row keyed to the
 * request. Its resolve pair lives in every completing handler of api/actions/requests.ts
 * (`resolveNotifications({ source: 'request', sourceId })` after triage / accept /
 * dispatch / refuse / cancel / delete) — an action written without its resolve path is a
 * permanent badge item. Body GENERIC: the client's location and description are request
 * content the gated detail read holds. The actor is excluded after audience resolution
 * (the client filing it, or the member logging it).
 */
function triageActionNotice(requestId: string, actorUserId: number) {
    return {
        kind: 'action' as const,
        category: 'work' as const,
        source: 'request',
        sourceId: requestId,
        link: requestAddress(requestId),
        excludeUserIds: [actorUserId],
    };
}

/** Said when whether the client already has a request open could not be told. Nothing was filed. */
export const FILING_UNCHECKED_WORDS = "We couldn't check whether you already have a request open. Try again.";
/** Said while this client's last filing is still going in. */
export const FILING_BUSY_WORDS = 'Your last request is still going in. Try again in a moment.';

/** The client's requests still open in this org, counted by the database. */
const openRequestsOf = (organizationId: string, userId: number) => Promise.resolve(supabase.from('service_requests')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('client_id', userId)
    .in('status', ACTIVE_REQUEST_STATUSES));

/** One open request a client. A count that failed, or that did not come, is not "none". */
function assertNoOpenRequest({ count, error }: { count: number | null; error: unknown }): void {
    if (error || count === null || count === undefined) throw new Error(FILING_UNCHECKED_WORDS, { cause: error ?? undefined });
    if (count > 0) throw new Error('Action Blocked: You already have an active service request in progress.');
}

/** A filing's party refused in words, 400, before any read or write. */
function partyRefused(words: string, organizationId: string): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'requests.party.refused', outcome: 'refused', clientCode: 'REQUEST_PARTY', httpStatus: 400, fields: { organizationId },
    });
}

/**
 * The party a filing names: the status as text, stripped of markup, REQUEST_PARTY_INFO_MAX characters at most (blank is
 * none), and the other handles through partyHandlesOf (RSI-handle-shaped, de-duplicated, REQUEST_PARTY_HANDLES_MAX at most).
 * Every board read carries both, so anything past them is refused in words, never stored.
 */
function filingPartyOf(req: Partial<ServiceRequest>, organizationId: string): { party_info: string | null; secondary_client_handles: string[] } {
    const raw: unknown = req.partyInfo;
    if (raw !== undefined && raw !== null && typeof raw !== 'string') throw partyRefused(REQUEST_PARTY_WORDS.infoText, organizationId);
    const info = stripHtml(raw, REQUEST_PARTY_INFO_MAX + 1);
    if ([...info].length > REQUEST_PARTY_INFO_MAX) throw partyRefused(REQUEST_PARTY_WORDS.infoLong, organizationId);
    const handles = partyHandlesOf(req.secondaryClientHandles);
    if ('problem' in handles) throw partyRefused(handles.problem, organizationId);
    return { party_info: info || null, secondary_client_handles: handles.handles };
}

export async function createServiceRequest(req: Partial<ServiceRequest>, userId: number, organizationId: string | undefined, door: RequestDoor): Promise<HydratedServiceRequest> {
    // Fail closed: the insert below writes organization_id, so a missing org
    // would file a NULL-org request that no tenant read can see or manage.
    // (Mirrors createAdHocServiceRequest, which already guards this way.)
    if (!organizationId) throw new Error('createServiceRequest: organizationId is required');
    const party = filingPartyOf(req, organizationId);

    // The four reads below start together and are judged in this order, each failing as it would alone: the floor, the
    // request already open, the queued reason, the partner stamp. A refusal leaves at once; whatever a later read answers
    // then has no reader, so its failure is held. Nothing is written until all four have answered. On THIS path the caller IS
    // the client (client_id is the dispatcher-forced userId), so the actor's own reputation is the right thing to gate on.
    const floor = assertClientMayRaiseRequest(userId, organizationId);
    const offered = offeredServiceTypeOf(req.serviceType, organizationId);

    // Check for existing active requests — ORG-SCOPED. Unscoped, this counted the
    // caller's active requests in EVERY tenant, so a member of two orgs with an
    // open request in one was blocked from raising one in the other, and the
    // count itself crossed the tenant boundary. A QUEUED row is still active
    // (Submitted) — the shared set, not a local literal, says so.
    const activeRequests = openRequestsOf(organizationId, userId);
    const queued = queuedReasonAtFiling(organizationId);
    // The client's partner mark, stamped while our priority grant to that partner is in force; never fails the filing.
    const stamped = partnerStampAtFiling(organizationId, userId);
    for (const read of [offered, activeRequests, queued, stamped]) read.catch(() => undefined);

    await floor;
    assertNoOpenRequest(await activeRequests);
    const serviceType = await offered;

    const queuedReason = await queued;
    const partnerStamp = await stamped;

    const id = generateRequestId();
    const safeLocation = stripHtmlSingleLine(req.location, 200);
    const safeDescription = stripHtml(req.description, 4000);
    // Counted again and written as this client's only filing here, so two sent at once are one request. A hold that could not
    // be had refuses: nothing is filed on a count nobody holds.
    const filing = await withShortLease(`request-filing:${organizationId}:${userId}`, async () => {
        const again = await openRequestsOf(organizationId, userId);
        assertNoOpenRequest(again);
        return supabase.from('service_requests').insert({
            id,
            client_id: userId,
            organization_id: organizationId,
            service_type: serviceType,
            location: safeLocation,
            description: safeDescription,
            urgency: req.urgency,
            threat_level: req.threatLevel,
            ...party,
            status: ServiceRequestStatus.Submitted,
            // The door is stored on the record; the queued reason, or null.
            door,
            queued_reason: queuedReason,
            ...(partnerStamp ?? {}),
        }).select('id, client_id, unregistered_client_rsi_handle, service_type, location, description, status, urgency, threat_level, lead_responder_id, created_at, updated_at, uec_earned, medigel_consumed, client_rating, client_feedback, rated, party_info, secondary_client_handles, door, queued_reason').single();
    });
    if (!filing.held) throw new Error(filing.why === 'busy' ? FILING_BUSY_WORDS : FILING_UNCHECKED_WORDS);
    const { data, error } = filing.value;

    if (!error) {
        // The filing is a movement the client's thread shows. No note: the word
        // ("Needs triage" / "Queued") is derived from the row, never stored as prose.
        await supabase.from('status_history').insert({
            request_id: id, status: ServiceRequestStatus.Submitted, updated_by: userId, note: null, client_visible: true,
        });

        // Notify Staff (best-effort; only when org-scoped — never an unscoped fan-out).
        // The ACTION row (see triageActionNotice) — its resolve is in the action layer.
        const urgencyIcon = req.urgency === UrgencyLevel.Critical ? '🔴' : req.urgency === UrgencyLevel.High ? '🟠' : '🔵';
        if (organizationId) {
            void sendPushToStaff({
                title: `${urgencyIcon} New Request: ${serviceType}`,
                body: `A new ${serviceType} request has come in.`,
                tag: 'new-request',
                data: { url: '/requests', requestId: id },
                notice: triageActionNotice(id, userId),
            }, organizationId).catch((err: unknown) => log.warn('createServiceRequest: staff notification failed', { organizationId, requestId: id, err }));
        }
    }

    handleSupabaseError({ error, message: 'Failed to create request' });
    if (!data) throw new Error('Failed to create request');
    return toServiceRequest(data as unknown as Parameters<typeof toServiceRequest>[0]);
}

/** A request's service type that is not one of this org's (another org's, none, or not a name). */
export const SERVICE_TYPE_UNKNOWN_WORDS = 'Choose a service type this organisation offers.';
/**
 * Security stage 1: the service type a filing names is one of THIS org's service types, by its stored name
 * (service_requests.service_type holds the name). Another org's name, a name no org has, and a value that is not a name
 * (an array, an object, a blank) are refused alike before anything is written; the name stored is the one checked.
 */
async function serviceTypeOfOrg(serviceType: unknown, organizationId: string): Promise<string> {
    const refuse = (): RenderableDenial => new RenderableDenial(SERVICE_TYPE_UNKNOWN_WORDS, {
        auditEvent: 'requests.service_type.refused', outcome: 'refused', clientCode: 'SERVICE_TYPE_UNKNOWN', httpStatus: 400,
        fields: { organizationId },
    });
    if (typeof serviceType !== 'string' || serviceType.trim() === '' || serviceType.length > 200) throw refuse();
    const { data, error } = await supabase.from('service_types').select('id')
        .eq('organization_id', organizationId).eq('name', serviceType).limit(1);
    handleSupabaseError({ error, message: "The service type couldn't be checked. Nothing was filed." });
    if (!Array.isArray(data) || data.length === 0) throw refuse();
    return serviceType;
}

/** The longest service type name request:create reads for. */
const OFFERED_TYPE_NAME_BACKSTOP = 1000;
/** request:create's words for a service type of ours that the new-request form does not offer (hidden in the console). */
export const SERVICE_TYPE_NOT_OFFERED_WORDS = "That service isn't offered at the moment. Choose another.";
/**
 * request:create (the client's door, and a member filing for themselves): the service type is one of THIS org's, by its stored
 * name, and offered on the new-request form (`is_active` true, as both forms list it). Another org's name, a name no org has
 * and a value that is not a name answer the one 404 alike; a hidden type of ours is refused in words. A failed read refuses.
 */
async function offeredServiceTypeOf(serviceType: unknown, organizationId: string): Promise<string> {
    // The exact-name read bounds it (one saved before may be longer and is still offered); the backstop only keeps a name
    // nobody could have saved out of the read's address.
    if (typeof serviceType !== 'string' || serviceType.trim() === '' || serviceType.length > OFFERED_TYPE_NAME_BACKSTOP) throw recordGoneDenial(organizationId);
    // An offered row first: where a hidden type shares its name (no (organization_id, name) key yet), the offered one files.
    const { data, error } = await supabase.from('service_types').select('is_active')
        .eq('organization_id', organizationId).eq('name', serviceType)
        .order('is_active', { ascending: false, nullsFirst: false }).limit(1);
    handleSupabaseError({ error, message: "The service type couldn't be checked. Nothing was filed." });
    const row = Array.isArray(data) ? (data[0] as { is_active?: boolean | null } | undefined) : undefined;
    if (!row) throw recordGoneDenial(organizationId);
    if (row.is_active !== true) {
        throw new RenderableDenial(SERVICE_TYPE_NOT_OFFERED_WORDS, {
            auditEvent: 'requests.service_type.refused', outcome: 'refused', clientCode: 'SERVICE_TYPE_NOT_OFFERED', httpStatus: 400,
            fields: { organizationId },
        });
    }
    return serviceType;
}

/** The ad-hoc door's words when the client's handle cannot be resolved to one member or to nobody. */
export const ADHOC_HANDLE_UNCHECKED_MESSAGE = "The client's RSI handle couldn't be checked. Try again.";
export const ADHOC_HANDLE_AMBIGUOUS_MESSAGE = "More than one member has that RSI handle, so it can't be matched to one of them.";

export async function createAdHocServiceRequest(req: Partial<ServiceRequest>, userId: number, organizationId?: string, door: RequestDoor = 'logged_by_member'): Promise<HydratedServiceRequest> {
    // Fail closed: without an org the handle lookup would match a same-handle user
    // in ANOTHER tenant (wrong client_id link) and the request would insert NULL-org.
    if (!organizationId) throw new Error('createAdHocServiceRequest: organizationId is required');
    const party = filingPartyOf(req, organizationId);
    const serviceType = await serviceTypeOfOrg(req.serviceType, organizationId);
    const id = generateRequestId();

    // Escaped: this resolves client_id, so a '_'-pattern would attribute the request — and its UEC, rating and history — to
    // an arbitrary member. A blank handle looks nobody up: a deleted member's handle is '', and so is a returning member's
    // until they add it again, so a blank lookup would attach the walk-in to whichever one such row the org holds. Deleted
    // rows are skipped: a departed member's handle (including one kept from before v16) never links new work. The one live
    // member beside a departed row with the same handle is the client. A lookup that failed, or that matched two live
    // members (no unique index on rsi_handle), is not "nobody": filing unlinked would skip the client's reputation floor
    // below, so the request is refused in words instead.
    const clientHandle = (req.unregisteredClientRsiHandle || '').trim();
    let existingUser: { id: number } | null = null;
    if (clientHandle) {
        const found = await memberByRsiHandle<{ id: number }>(organizationId, clientHandle, 'id');
        if (!found.ok) {
            log.warn('createAdHocServiceRequest: the client handle lookup failed', { organizationId, code: found.code });
            throw new Error(ADHOC_HANDLE_UNCHECKED_MESSAGE);
        }
        if (found.ambiguous) throw new Error(ADHOC_HANDLE_AMBIGUOUS_MESSAGE);
        existingUser = found.row;
    }

    // The gate targets the CLIENT, not the actor. An ad-hoc request is raised BY
    // staff FOR someone else, so checking `userId` here would gate the dispatcher's
    // own reputation — the wrong person entirely, and it would let a low-reputation
    // client get a request filed simply by asking a member to do it.
    //
    // An UNREGISTERED handle resolves to no user row and therefore has no
    // reputation to weigh; those stay allowed, exactly as before. That is the
    // point of the ad-hoc path — taking a job for a walk-in who has no account.
    //
    // The three reads start together (as the client's door's four do) and are judged in this order, each failing as it would
    // alone: the client's floor, the queued reason, the partner stamp. Nothing is written until all three have answered.
    const floor = existingUser?.id ? assertClientMayRaiseRequest(existingUser.id, organizationId) : Promise.resolve();
    // A walk-in logged with nobody on shift is queued too.
    const queued = queuedReasonAtFiling(organizationId);
    // A registered client's partner mark, as at the client's own door.
    const stamped = partnerStampAtFiling(organizationId, existingUser?.id);
    for (const read of [queued, stamped]) read.catch(() => undefined);

    await floor;
    const queuedReason = await queued;
    const partnerStamp = await stamped;

    const { data, error } = await supabase.from('service_requests').insert({
        id,
        client_id: existingUser?.id,
        organization_id: organizationId,
        unregistered_client_rsi_handle: stripHtmlSingleLine(req.unregisteredClientRsiHandle, 100),
        service_type: serviceType,
        location: stripHtmlSingleLine(req.location, 200),
        description: stripHtml(req.description, 4000),
        urgency: req.urgency,
        threat_level: req.threatLevel,
        ...party,
        status: ServiceRequestStatus.Submitted,
        door,
        queued_reason: queuedReason,
        ...(partnerStamp ?? {}),
    }).select('id, client_id, unregistered_client_rsi_handle, service_type, location, description, status, urgency, threat_level, lead_responder_id, created_at, updated_at, uec_earned, medigel_consumed, client_rating, client_feedback, rated, party_info, secondary_client_handles, door, queued_reason').single();

    if (!error) {
        await supabase.from('status_history').insert({
            request_id: id, status: ServiceRequestStatus.Submitted, updated_by: userId, note: null, client_visible: true,
        });

        // Notify Staff — generic body (the walk-in's RSI handle and location fanned to
        // every staff member is request content). The same ACTION row as the client door.
        void sendPushToStaff({
            title: `📝 Ad-Hoc Request Logged`,
            body: 'A new ad-hoc request has been logged.',
            tag: 'new-request',
            data: { url: '/requests', requestId: id },
            notice: triageActionNotice(id, userId),
        }, organizationId).catch((err: unknown) => log.warn('createAdHocServiceRequest: staff notification failed', { organizationId, requestId: id, err }));
    }
    handleSupabaseError({ error, message: 'Failed to create ad-hoc request' });
    if (!data) throw new Error('Failed to create ad-hoc request');
    return toServiceRequest(data as unknown as Parameters<typeof toServiceRequest>[0]);
}

export async function addRequestPartyMember(requestId: string, rawHandle: unknown, organizationId?: string) {
    if (!organizationId) throw new Error('addRequestPartyMember: organizationId is required');
    // The filing's rule: an RSI-handle-shaped name, and the party REQUEST_PARTY_HANDLES_MAX at most.
    const handle = partyHandleOf(rawHandle);
    if (handle === null) throw partyRefused(REQUEST_PARTY_WORDS.handleShape, organizationId);

    const { data, error: readError } = await supabase.from('service_requests').select('secondary_client_handles')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // A read that failed is an error, never a denial (as removeRequestPartyMember: no cross-org record for a probe that never happened).
    handleSupabaseError({ error: readError, message: 'Failed to read the request' });
    if (!data) {
        throw new SecurityDenial('Request not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId },
        });
    }
    const currentHandles: string[] = data.secondary_client_handles || [];
    if (!currentHandles.some(h => h.toLowerCase() === handle.toLowerCase())) {
        if (currentHandles.length >= REQUEST_PARTY_HANDLES_MAX) throw partyRefused(REQUEST_PARTY_WORDS.handlesMany, organizationId);
        const newHandles = [...currentHandles, handle];
        const { error } = await supabase.from('service_requests').update({ secondary_client_handles: newHandles })
            .eq('id', requestId)
            .eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to add party member' });
        await broadcastRequestUpdate(requestId, organizationId);
    }
}

export async function removeRequestPartyMember(requestId: string, rawHandle: unknown, organizationId?: string) {
    if (!organizationId) throw new Error('removeRequestPartyMember: organizationId is required');
    // Any stored spelling can be taken off (a party named before the filing's rule), but only a name: never a non-string.
    if (typeof rawHandle !== 'string' || rawHandle.trim().length === 0 || rawHandle.length > 200) throw partyRefused(REQUEST_PARTY_WORDS.handleShape, organizationId);
    const handle = rawHandle.trim();

    const { data, error: readError } = await supabase.from('service_requests').select('secondary_client_handles')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // A read that failed is an error, never a denial (that wrote a cross-org record for a probe that never happened).
    handleSupabaseError({ error: readError, message: 'Failed to read the request' });
    if (!data) {
        throw new SecurityDenial('Request not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId },
        });
    }
    const currentHandles: string[] = data.secondary_client_handles || [];
    const newHandles = currentHandles.filter(h => h.toLowerCase() !== handle.toLowerCase());
    // A handle not in the party is the one 404, as the crew's own remove answers: nothing written, nothing signalled.
    if (newHandles.length === currentHandles.length) throw recordGoneDenial(organizationId, { requestId: auditId(requestId) });

    const { error } = await supabase.from('service_requests').update({ secondary_client_handles: newHandles })
        .eq('id', requestId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to remove party member' });
    await broadcastRequestUpdate(requestId, organizationId);
}

/**
 * The client's notice for a movement: one per step their My requests shows them, in the words it shows
 * (lib/clientThread.ts: seen, accepted, on the way, completed, could not complete, stood down), with the deep link
 * doing the work. Generic: the status and "your request", never a responder, a reason or an amount (the stand-down
 * reason is on the ROW, stood_down_reason, read behind the link). Null for a move that is no step to the client: a
 * re-triage (Triaged to Triaged, a new urgency) moves nothing they see.
 */
export function clientMovementNotice(from: ServiceRequestStatus, next: ServiceRequestStatus): { title: string; body: string } | null {
    if (from === next) return null;
    switch (next) {
        case ServiceRequestStatus.Triaged: return { title: 'Request seen', body: 'Your request has been seen.' };
        case ServiceRequestStatus.Accepted: return { title: 'Request accepted', body: 'Your request was accepted.' };
        case ServiceRequestStatus.InProgress: return { title: 'Crew on the way', body: 'A crew is on the way for your request.' };
        case ServiceRequestStatus.Success: return { title: 'Request completed', body: 'Your request was completed.' };
        case ServiceRequestStatus.Failed:
        case ServiceRequestStatus.GameError: return { title: 'Request not completed', body: 'The crew could not complete your request.' };
        default: return needsReason(next) ? { title: 'Request stood down', body: 'Your request was stood down.' } : null;
    }
}

/**
 *   1. the current status is read IN-ORG first — a foreign id is a SecurityDenial, never
 *      a silent zero-row update, and the read is the guard's `from`.
 *   2. the transition guard: `canTransition(from, next)` (lib/requestStates.ts — the same
 *      table the modal's menu reads) else `Cannot move a request from X to Y`, BEFORE any
 *      write. `request:update_status` used to accept any string; the enum column then
 *      rejected junk with an opaque 22P02, but a legal word out of order (Success on a
 *      Submitted row) went straight in;
 *   3. a stand-down (Cancelled / Refused / Aborted) REQUIRES a reason — trimmed,
 *      tag-stripped, ≤ STAND_DOWN_REASON_MAX — stored on the row for the client to read (3d
 *      "never stand down without a reason, or silently"). A plain Error: a missing reason is
 *      a state refusal the caller can fix, not an authorization event.
 *   4. the stamps, server-derived and never through the `updates` bag: `triaged_at`
 *      on Triaged, `accepted_at` on the FIRST acceptance only, `closed_at` on any
 *      terminal; `queued_reason` is cleared by Triaged / Accepted.
 *   5. one `client_visible: true` history row, the generic client notice on EVERY
 *      movement (except one the client made themselves), and the id-only broadcast.
 *   6. After the move and never able to fail it (lib/db/requestIntel.ts
 *      afterRequestMove): a move into Accepted or Refused by an actor
 *      (`caution.actor`, the dispatcher's payload.user) whose own caution check reads
 *      WATCH or worse files one weightless decision record with `caution.riskReason`;
 *      a completed close or a refusal recomputes the client's subject.
 *
 * `withMove` (acceptRequest's responder row, its one caller) runs once the compare-and-set has landed and before anything
 * is stamped, written or told. When it throws, the move is put back (putBackMove) and its error thrown: nobody is told of
 * a move that did not hold, and the request is left as it was for the same press to try again. A move that stands although
 * its work failed (a crew stands on the request, or the crew could not be read, before the put-back or after it) is a landed
 * move: everything above goes out (the stamps, the movement row, the notice, the broadcast, afterRequestMove), then
 * RequestMoveStood is thrown with the work's failure, for the caller to say what its own part came to.
 *
 * The quiet loser: when the same move had already landed by another writer, the words this call carried (its staff note, its
 * stand-down reason) are kept as hidden notes on the request whose move landed, never shown to the client (keepLosersWords).
 * `losersWords: 'drop'` is for a caller that tells its member nothing was saved (completeRequest).
 */
export async function updateRequestStatus(requestId: string, status: string, userId: number, notes?: string, report?: { uecEarned?: number; medigelConsumed?: number }, updates?: Record<string, unknown>, organizationId?: string, reason?: string, caution?: RequestCaution, withMove?: () => Promise<void>, losersWords: 'keep' | 'drop' = 'keep') {
    if (!organizationId) throw new Error('updateRequestStatus: organizationId is required');

    // (1) The current row, in-org. null = "not ours" → refuse before any side-effect: a
    // foreign requestId would otherwise write a cross-tenant status_history row, leak
    // client_id/service_type here, and emit a phantom request_update broadcast.
    const { data: current, error: readErr } = await supabase.from('service_requests')
        .select('status, client_id, service_type, queued_reason')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load request' });
    if (!current) {
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId },
        });
    }

    // (2) The guard. `status` arrives as a string from request:update_status; the table
    // only knows the ten enum words, so junk is refused here too (no 22P02 leak).
    const from = current.status as ServiceRequestStatus;
    const queuedBefore = current.queued_reason ?? null;
    const next = status as ServiceRequestStatus;
    if (!canTransition(from, next)) {
        throw new Error(`${LADDER_REFUSAL_PREFIX}${from} to ${next}`);
    }

    // (3) The reason rule.
    let stoodDownReason: string | null = null;
    if (needsReason(next)) {
        stoodDownReason = stripHtml(reason, STAND_DOWN_REASON_MAX);
        if (!stoodDownReason) throw new Error('A stand-down needs a reason');
    }

    // Allowlist instead of spreading an arbitrary client blob (mass-assignment guard).
    // `urgency` (request:triage) is the ONLY field this bag carries — and the
    // comment saying so was previously wrong, which is what hid a real bug:
    // acceptRequest and adminAcceptAndAssignRequest both passed
    // `lead_responder_id` through here, where it was silently dropped, so the
    // lead was never written on either accept path (and the dispatcher's
    // isRequestLead ownership bypass was dead for those requests). They now use
    // the dedicated path — see claimLeadResponderIfUnset.
    //
    // Do NOT widen this allowlist to lead_responder_id: it is privilege-bearing,
    // and this bag is fed from client-supplied action payloads. The stamps below are
    // server-derived from `next`, never read from the bag.
    const now = new Date().toISOString();
    const updateData: Record<string, unknown> = { status: next, updated_at: now };
    if (updates && typeof updates.urgency !== 'undefined') updateData.urgency = updates.urgency;
    if (report) {
        if (report.uecEarned !== undefined) updateData.uec_earned = report.uecEarned;
        if (report.medigelConsumed !== undefined) updateData.medigel_consumed = report.medigelConsumed;
    }
    // (4) The stamps.
    if (next === ServiceRequestStatus.Triaged) {
        updateData.queued_reason = null;
    }
    if (next === ServiceRequestStatus.Accepted) {
        updateData.queued_reason = null;
    }
    if (isTerminalStatus(next)) updateData.closed_at = now;
    if (stoodDownReason !== null) updateData.stood_down_reason = stoodDownReason;

    // CRITICAL: Enforce Tenant Isolation (Service Role Bypass Prevention). Compare-and-set on the status the guard read:
    // two writers that read the same row (two Accepts, a stand-down beside a Launch) land ONE move, and only the writer
    // whose move landed writes the movement row, tells the client and broadcasts.
    const { data: landed, error } = await supabase.from('service_requests').update(updateData)
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .eq('status', from)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update request status' });
    if (!Array.isArray(landed) || landed.length === 0) {
        const { data: moved, error: rereadErr } = await supabase.from('service_requests')
            .select('status, stood_down_reason')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: rereadErr, message: 'Failed to load request' });
        // Gone between the read and the write (deleted, or purged): said so, never a ladder refusal from the status it had.
        if (!moved) throw new Error(REQUEST_GONE_WORDS);
        const now = (moved as { status?: ServiceRequestStatus }).status ?? from;
        // The same move, landed by the other writer: it wrote the row, told the client and broadcast. Nothing twice, and
        // `false` (the dispatcher's "nothing was done") so a caller adds nothing of its own on top (a second reputation change).
        if (now === next) {
            if (losersWords === 'keep') {
                const landedReason = (moved as { stood_down_reason?: string | null }).stood_down_reason ?? null;
                await keepLosersWords(requestId, organizationId, next, userId, [
                    stripHtml(notes, STAFF_NOTE_MAX),
                    stoodDownReason !== null && stoodDownReason !== landedReason ? stoodDownReason : '',
                ]);
            }
            return false;
        }
        throw new Error(`${LADDER_REFUSAL_PREFIX}${now} to ${next}`);
    }

    // The work that must hold with the move (see the doc comment): before the stamps, the movement row, the client's notice and
    // the broadcast, so a failure there puts back a move nobody has heard of.
    let stood: { err: unknown; crewSeen: boolean } | null = null;
    if (withMove) {
        try {
            await withMove();
        } catch (err) {
            const stands = await putBackMove(requestId, organizationId, { from, next, stamp: now, queuedReason: queuedBefore, forward: updateData });
            if (!stands) throw err;
            stood = { err, crewSeen: stands === 'crew' };
        }
    }

    // Leaving the open set closes the request's net — its leases go and LiveKit drops whoever is
    // still in the room. After the org-scoped write (the row was read in this org above), never
    // awaited, and closeNetRoom never throws: a LiveKit that is down never fails the status write.
    // Covers completeRequest and cancelServiceRequest too.
    if (isActiveStatus(from) && !isActiveStatus(next)) void closeNetRoom(organizationId, roomForRequest(String(requestId)));

    // The stamps and the movement row go together, the note after the movement so it reads behind it; every write's error
    // is looked at, each alone.
    //
    // accepted_at is written ONCE. A compare-and-swap on null rather than a field in the
    // update above, so a row that already carries its first acceptance (the 003 back-fill, or
    // any future same-status write) keeps it — the pickup clock never restarts.
    const acceptStamp = next === ServiceRequestStatus.Accepted
        ? supabase.from('service_requests')
            .update({ accepted_at: now })
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .is('accepted_at', null)
        : null;
    // The same for triaged_at: the first triage stands, a re-triage (new urgency) keeps it.
    // An acceptance straight from FILED (a crew's Accept, the console's "Assign lead") is
    // a triage too — the row was looked at and taken — so it stamps the same column when
    // no triage came first; a row triaged and then accepted keeps its earlier stamp.
    const triageStamp = next === ServiceRequestStatus.Triaged || next === ServiceRequestStatus.Accepted
        ? supabase.from('service_requests')
            .update({ triaged_at: now })
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .is('triaged_at', null)
        : null;
    // (5) The movement row — and, apart from it, the words that rode along. The movement
    // is the client's (they read every step); the free text a member typed while making it
    // (the triage note, the after-action report, "Low reputation") is NOT. So the movement
    // row carries no note and is visible, and the note, when there is one, is its own
    // hidden row behind it, sanitised at the same boundary as every other
    // status_history.note (addRequestNote's). A member who wants the client to read
    // something writes it with "Visible to the client" — an explicit choice, never a side
    // effect of moving the row.
    const movementRow = supabase.from('status_history').insert({
        request_id: requestId, status: next, updated_by: userId, note: null, client_visible: true,
    });
    const [acceptWrote, triageWrote, movementWrote] = await Promise.all([acceptStamp, triageStamp, movementRow]);
    // The move has landed. A history row that could not be written is said in the log and the move goes on to be told, as it
    // always did (a member told it failed would press again into a ladder refusal); a stamp that could not be written fails the
    // call as it always did, once every write has answered.
    if (movementWrote?.error) log.warn('updateRequestStatus: the movement row could not be written', { organizationId, requestId, code: movementWrote.error.code });
    handleSupabaseError({ error: acceptWrote?.error ?? null, message: 'Failed to stamp acceptance' });
    handleSupabaseError({ error: triageWrote?.error ?? null, message: 'Failed to stamp triage' });
    const internalNote = stripHtml(notes, STAFF_NOTE_MAX);
    if (internalNote) {
        const noteWrote = await supabase.from('status_history').insert({
            request_id: requestId, status: next, updated_by: userId, note: internalNote, client_visible: false,
        });
        if (noteWrote?.error) log.warn('updateRequestStatus: the staff note could not be written', { organizationId, requestId, code: noteWrote.error.code });
    }

    // The client is told on every step someone ELSE made, once (the compare-and-set above). Their own stand-down
    // (cancelServiceRequest by the owner) is not news to them. Through notify() (createNotification is its one-member wrapper):
    // fyi, about_me (their own record; push on by default), the row and its push the same generic words. A departed client is
    // dropped by notify()'s audience (deleted_at); a Client is kept (only the org voice drops one). The move's signal leaves
    // first: a list read begun after the status write that landed while the notice was still being written left the toast's
    // `before` at the new status, so the move never toasted.
    await broadcastRequestUpdate(requestId, organizationId);
    const movement = clientMovementNotice(from, next);
    if (current.client_id && current.client_id !== userId && movement) {
        // The marks are shared with the open app, which toasts a new row carrying them (isClientMovementNotice).
        await createNotification(organizationId, current.client_id, {
            type: CLIENT_MOVEMENT_NOTICE.type,
            kind: CLIENT_MOVEMENT_NOTICE.kind,
            title: movement.title,
            body: movement.body,
            link: requestAddress(requestId),
            metadata: { requestId },
            category: CLIENT_MOVEMENT_NOTICE.category,
            source: CLIENT_MOVEMENT_NOTICE.source,
            sourceId: requestId,
        }).catch((err: unknown) => log.warn('updateRequestStatus: the client notice failed', { organizationId, requestId, err }));
    }

    // A completion with aUEC earned above zero books the fee on the treasury desk, a receivable, once
    // (lib/db/requestFee.ts). The move stands whatever booking comes to: a failure is logged, never thrown.
    if (!stood && COMPLETED_STATUSES.includes(next)) {
        // The figure this move wrote, else the one an earlier move left on the row.
        const figure = report?.uecEarned !== undefined ? Promise.resolve<unknown>(report.uecEarned) : storedFeeFigureOf(organizationId, requestId);
        await figure
            .then((amount) => bookRequestFee({ organizationId, requestId, amount, actorUserId: userId, clientUserId: current.client_id ?? null }))
            .then((fee) => { if (fee === 'no_account' || fee === 'account_unusable') log.info('the fee of a completed job was not booked', { organizationId, requestId, fee }); })
            .catch((err: unknown) => log.warn('updateRequestStatus: the fee was not booked', { organizationId, requestId, err }));
    }

    // (6) Intelligence: never refuses, never throws.
    await afterRequestMove(organizationId, { requestId, next, caution });
    if (stood) {
        // Only our own refusal words reach the caller: an engine's or a database's message (a TypeError, a PostgREST error) is
        // the generic sentence, the original kept as the cause for the log. The opacity check would see only our wrapper.
        const words = stood.err instanceof Error && !isOpaqueServerError(stood.err) ? stood.err.message : 'Failed to update request status';
        throw new RequestMoveStood(words, stood.crewSeen, stood.err);
    }
    return undefined;
}

/**
 * The request moved and everything a landed move does went out, but the caller's own part of it failed (updateRequestStatus's
 * `withMove`, acceptRequest's responder row). The message is the caller's refusal. `requestMoved` is the mark the action
 * layer reads (api/actions/requests.ts movedAnyway, never `instanceof`, so a test's mocked barrel cannot break it): the move resolves the
 * request's owed work as any landed move does. `crewSeen`: a crew was read on the request (false when the crew read failed).
 */
export class RequestMoveStood extends Error {
    readonly requestMoved = true as const;
    constructor(message: string, readonly crewSeen: boolean, cause?: unknown) {
        super(message, { cause });
        this.name = 'RequestMoveStood';
    }
}

/** A request removed between the status writer's read and its write. */
export const REQUEST_GONE_WORDS = 'This request no longer exists.';
/** A completion whose close another writer landed first: its report (notes, earnings, the client's reputation) was not written. */
export const REQUEST_CLOSED_FIRST_WORDS = 'This request was already closed. Your report was not saved.';

/**
 * The quiet loser's words: a triage note or stand-down reason whose move another writer landed first is kept as a HIDDEN
 * note (client_visible false, the staff-only kind addRequestNote writes) on that request, at the status that landed, under
 * its own author. The request was read in this org by the caller. Words already on the record are not written twice (the
 * same press sent twice). Never fails the caller: a write that fails is logged.
 */
async function keepLosersWords(requestId: string, organizationId: string, status: ServiceRequestStatus, userId: number, words: string[]): Promise<void> {
    for (const note of words) {
        if (!note) continue;
        try {
            const { data: same } = await supabase.from('status_history')
                .select('id')
                .eq('request_id', requestId)
                .eq('client_visible', false)
                .eq('note', note)
                .limit(1);
            if (Array.isArray(same) && same.length > 0) continue;
            const { error } = await supabase.from('status_history').insert({
                request_id: requestId, status, updated_by: userId, note, client_visible: false,
            });
            if (error) log.warn('updateRequestStatus: the words of a quiet loser could not be kept', { organizationId, requestId, code: error.code });
        } catch (err) {
            log.warn('updateRequestStatus: the words of a quiet loser could not be kept', { organizationId, requestId, kind: err instanceof Error ? err.name : typeof err });
        }
    }
}

/**
 * Put back a move whose `withMove` work failed (updateRequestStatus): to `from`, with the queued reason it cleared, on a
 * compare-and-set that holds only while the row is exactly as this move left it (the status it moved to and the `updated_at`
 * it stamped, so another writer's move since is never undone), and only when nobody stands on the request (a crew placed in
 * the gap IS the acceptance, so the move then stands).
 *
 * The crew is read before the put-back AND after it, because a crew writer (an add, a dispatch, a tasking, a join) may place
 * its rows after the first read and decide its own move on a status read taken before the put-back lands (Accepted, so no move
 * of its own). Write first, read second on both sides: the writer reads the status after its rows (crewDecisionStatus), and a
 * put-back that landed reads the crew after its write. Whichever comes second sees the other: a crew read after the put-back
 * moves the request forward again here (the move's own fields, a compare-and-set on the status it was put back to, so a writer
 * that moved it on since keeps its move and tells the client itself); a writer that reads the status after the put-back finds
 * the FILED / TRIAGED row and moves it. When both move, one compare-and-set lands and the client is told once.
 *
 * Answers why the move stands, for the caller to finish it as a landed move: `'crew'` (somebody stands on the request) or
 * `'unread'` (a crew read failed; logged), whether the move was never put back or was put back and moved forward again. null
 * when the move stays put back (nobody on it after the write: the id-only request_update goes out, so a view that read the move
 * in the gap reads it back), or could not be put back or moved forward (another writer's move since, or a write failed;
 * logged): the caller's failure is then thrown and nobody is told by this move. Never throws itself.
 */
async function putBackMove(requestId: string, organizationId: string, m: { from: ServiceRequestStatus; next: ServiceRequestStatus; stamp: string; queuedReason: string | null; forward: Record<string, unknown> }): Promise<'crew' | 'unread' | null> {
    const before = await readCrewOnRequest(requestId, organizationId);
    if (before !== 'none') return before;
    let back = false;
    try {
        const { data, error } = await supabase.from('service_requests')
            .update({ status: m.from, queued_reason: m.queuedReason, updated_at: new Date().toISOString() })
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .eq('status', m.next)
            .eq('updated_at', m.stamp)
            .select('id');
        back = !error && Array.isArray(data) && data.length > 0;
        if (!back) log.warn('updateRequestStatus: the move could not be put back', { organizationId, requestId, code: error?.code });
    } catch (err) {
        log.warn('updateRequestStatus: the move could not be put back', { organizationId, requestId, kind: err instanceof Error ? err.name : typeof err });
    }
    if (!back) return null;
    const after = await readCrewOnRequest(requestId, organizationId);
    if (after === 'none') {
        await broadcastRequestUpdate(requestId, organizationId);
        return null;
    }
    try {
        const { data, error } = await supabase.from('service_requests')
            .update({ ...m.forward, updated_at: new Date().toISOString() })
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .eq('status', m.from)
            .select('id');
        if (!error && Array.isArray(data) && data.length > 0) return after;
        log.warn('updateRequestStatus: a crew stands on a move put back, and another writer moved it on', { organizationId, requestId, code: error?.code });
    } catch (err) {
        log.warn('updateRequestStatus: a crew stands on a move put back, and it could not be moved forward', { organizationId, requestId, kind: err instanceof Error ? err.name : typeof err });
    }
    return null;
}

/** Whether anyone stands on the request (putBackMove): `'unread'` when the read fails (logged). Never throws. */
async function readCrewOnRequest(requestId: string, organizationId: string): Promise<'crew' | 'none' | 'unread'> {
    try {
        const { data, error } = await supabase.from('request_responders')
            .select('user_id')
            .eq('request_id', requestId)
            .limit(1);
        if (error) throw error;
        if (Array.isArray(data)) return data.length > 0 ? 'crew' : 'none';
        log.warn('updateRequestStatus: the crew could not be read, the move stands', { organizationId, requestId });
    } catch (err) {
        log.warn('updateRequestStatus: the crew could not be read, the move stands', { organizationId, requestId, code: (err as { code?: unknown } | null)?.code });
    }
    return 'unread';
}

/** The transition guard's refusal (updateRequestStatus step 2) — a plain Error with a fixed prefix, never a denial. */
const LADDER_REFUSAL_PREFIX = 'Cannot move a request from ';
const isLadderRefusal = (err: unknown): boolean =>
    err instanceof Error && !(err instanceof SecurityDenial) && err.message.startsWith(LADDER_REFUSAL_PREFIX);

/**
 * What a member reads when their Accept (the app's button, a dispatcher's Assign lead, a Claim in Discord, which answers with
 * these words) lands on a request the ladder no longer lets anyone accept: someone took it, it is under way, or it closed.
 * The two accept paths' own refusal, read before any responder row; a plain Error as before, so the bot's second-press look
 * (lib/commsBot/commands.ts heldAfterRefusal) still asks whether the caller holds it.
 */
export function acceptRefusalWords(from: ServiceRequestStatus): string {
    if (isTerminalStatus(from)) return 'This request has closed.';
    if (from === ServiceRequestStatus.InProgress) return 'This request is already under way.';
    return 'Someone has already taken this request.';
}

/** acceptRequest's refusal in acceptRefusalWords (taken, under way, closed), told apart from its other failures (joinRequest). */
const ACCEPT_REFUSALS: ReadonlySet<string> = new Set([ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress, ServiceRequestStatus.Success].map(acceptRefusalWords));
const isAcceptRefusal = (err: unknown): boolean =>
    err instanceof Error && !(err instanceof SecurityDenial) && !(err instanceof RequestMoveStood) && ACCEPT_REFUSALS.has(err.message);

/**
 * The in-org status read the two accept paths take BEFORE touching request_responders:
 * an Accept on a row the ladder does not allow it from (already Accepted, en route,
 * closed) must not leave a half-applied responder row behind when updateRequestStatus
 * then refuses the move. SecurityDenial on a foreign id, as every by-id path here.
 */
async function readStatusInOrg(requestId: string, organizationId: string, userId: number): Promise<ServiceRequestStatus> {
    const { data, error } = await supabase.from('service_requests')
        .select('status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load request' });
    if (!data) {
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId },
        });
    }
    return data.status as ServiceRequestStatus;
}

/**
 * Set lead_responder_id ONLY if the request currently has none.
 *
 * lead_responder_id is PRIVILEGE-BEARING: api/services.ts grants
 * request:add_responder / request:remove_responder to whoever holds it, without
 * the permission.
 *
 * The `.is('lead_responder_id', null)` on the UPDATE is a compare-and-swap: two
 * members accepting at once both read null, and without it the second would
 * overwrite the first's lead.
 *
 * Callers MUST have already asserted requestId and memberId are in the org.
 */
async function claimLeadResponderIfUnset(requestId: string, memberId: number, organizationId: string): Promise<void> {
    const { data: req } = await supabase.from('service_requests')
        .select('lead_responder_id')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (req && !req.lead_responder_id) {
        const { error } = await supabase.from('service_requests')
            .update({ lead_responder_id: memberId })
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .is('lead_responder_id', null);
        handleSupabaseError({ error, message: 'Failed to set lead responder' });
    }
}

/**
 * Drop the lead when the lead is no longer on the responder list.
 *
 * The mirror image of claimLeadResponderIfUnset, and load-bearing for the same
 * reason: lead_responder_id confers the isRequestLead bypass in api/services.ts
 * (request:add_responder / request:remove_responder WITHOUT the permission), so
 * it must not outlive the assignment that justified it.
 * removeResponderFromRequest has always cleared it on the single-remove path;
 * dispatchMembers, which REPLACES the whole responder set, did not — leaving a
 * member dropped by a re-dispatch holding the bypass on a request they are no
 * longer assigned to.
 *
 * `.eq('lead_responder_id', currentLead)` makes the clear a compare-and-swap:
 * if another dispatcher named a new lead between our read and our write, we
 * must not null out THEIR lead.
 *
 * Callers MUST have already asserted requestId is in the org.
 */
async function clearLeadIfNotResponder(requestId: string, responderIds: Set<number>, organizationId: string): Promise<void> {
    const { data: req } = await supabase.from('service_requests')
        .select('lead_responder_id')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    const currentLead = req?.lead_responder_id;
    if (!currentLead || responderIds.has(currentLead)) return;
    const { error } = await supabase.from('service_requests')
        .update({ lead_responder_id: null })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .eq('lead_responder_id', currentLead);
    handleSupabaseError({ error, message: 'Failed to clear lead responder' });
}

export async function acceptRequest(requestId: string, memberId: number, userId: number, organizationId?: string, caution?: RequestCaution) {
    if (!organizationId) throw new Error('acceptRequest: organizationId is required');

    // Verify Org ownership first since the responder row on a child table doesn't check parent org
    // automatically without JOIN RLS or explicit check — and read the status the ladder
    // guard needs, so a refused Accept writes nothing.
    const from = await readStatusInOrg(requestId, organizationId, userId);
    if (!canTransition(from, ServiceRequestStatus.Accepted)) throw new Error(acceptRefusalWords(from));
    await assertMembersInOrg([memberId], organizationId);

    // The compare-and-set FIRST, the responder row inside it (updateRequestStatus's `withMove`). An Accept that loses the
    // status race (another member's Accept, or a dispatcher's add, dispatch, Assign lead or tasking that may have placed this
    // same member) has then written nothing to take back, so it never deletes a row the writer that won kept, and a refused
    // Accept never puts the member on the request either (the bot's look, memberHoldsOpenRequest, reads what the winner left).
    // A row that fails puts the move back before anyone is told (never Accepted with nobody on it, the needs-triage row still
    // owed, the member's retry refused as taken). A move that stands although the row failed (a crew placed in the gap, or a
    // row written whose answer was lost) has been finished as a landed move (RequestMoveStood): this member on the crew is an
    // Accept that landed (the lead claimed below, the action layer resolves); anyone else on it is the taken words, still
    // marked as a move so the needs-triage row resolves. A move that stood because the crew could not be read, on a crew that
    // now reads without this member, writes the row once more (an idempotent upsert): the client has been told "accepted", so
    // the press's own row is what makes that true. A writer that placed this member since the status read has already written
    // the row: the upsert is then a no-op. No note: the movement row says Accepted by itself. A ladder refusal is said in
    // Accept's own words.
    const writeRow = async (): Promise<void> => {
        const { error } = await supabase.from('request_responders').upsert(
            { request_id: requestId, user_id: memberId },
            { onConflict: 'request_id,user_id', ignoreDuplicates: true },
        );
        handleSupabaseError({ error, message: 'Failed to accept request' });
    };
    let landed: false | undefined;
    try {
        landed = await updateRequestStatus(requestId, ServiceRequestStatus.Accepted, userId, undefined, undefined, undefined, organizationId, undefined, caution, writeRow);
    } catch (e) {
        if (!(e instanceof RequestMoveStood)) {
            if (isLadderRefusal(e)) {
                const now = await readStatusInOrg(requestId, organizationId, userId).catch(() => null);
                if (now && !canTransition(now, ServiceRequestStatus.Accepted)) throw new Error(acceptRefusalWords(now), { cause: e });
            }
            throw e;
        }
        let onCrew = await memberOnCrew(requestId, memberId, organizationId);
        if (onCrew === 'absent' && !e.crewSeen) {
            onCrew = await writeRow().then(() => 'on' as const, (err: unknown) => {
                log.warn('acceptRequest: the row failed again on a move that stood', { organizationId, requestId, kind: err instanceof Error ? err.name : typeof err });
                return 'absent' as const;
            });
        }
        if (onCrew !== 'on') {
            throw new RequestMoveStood(e.crewSeen ? acceptRefusalWords(ServiceRequestStatus.Accepted) : e.message, e.crewSeen, e);
        }
        landed = undefined;
    }
    // `false`: another writer's Accept landed first. This press moved nothing and writes nothing.
    if (landed === false) throw new Error(acceptRefusalWords(ServiceRequestStatus.Accepted));

    // SELF-accept only, and only if the request has no lead yet.
    //
    // `memberId` is a TARGET-identity field, so the dispatcher deliberately
    // does not force it to the actor (ACTOR_ID_FIELDS, api/services.ts) —
    // it is whatever the caller put in the payload. request:accept is a
    // Member-level permission, while naming someone else's lead is gated
    // behind request:set_lead / request:dispatch (Dispatcher-only). So
    // claiming the lead for an arbitrary memberId would let any Member hand
    // the isRequestLead bypass — request:add_responder /
    // request:remove_responder without the permission — to any user in the
    // org, including a Client who holds no request-management rights at all.
    //
    // Nothing legitimate is lost: every caller passes the current user
    // (ServiceRequestsView, ServiceRequestDetailView, RequestsContext), and the
    // toast reads "You have accepted this mission."
    //
    // The lead never outlives the row (write first, read second, as the dispatch that drops a member does it): a dispatch
    // replacing the crew since the row went in deletes it and clears a lead that was not claimed yet, then names its own.
    // So the claim is read back against the row: gone, the claim is taken back (a compare-and-set on this member, so a lead
    // anyone named since stands) and no "assigned" signal goes out for a member no longer on the crew. The Accept landed
    // either way, so a take-back that fails is logged, never thrown (a throw here would leave the filed work owed).
    if (memberId === userId) {
        await claimLeadResponderIfUnset(requestId, memberId, organizationId);
        if ((await memberOnCrew(requestId, memberId, organizationId)) === 'absent') {
            const { error: leadErr } = await supabase.from('service_requests')
                .update({ lead_responder_id: null })
                .eq('id', requestId)
                .eq('organization_id', organizationId)
                .eq('lead_responder_id', memberId);
            if (leadErr) log.warn('acceptRequest: the lead of a member dropped from the crew could not be taken back', { organizationId, requestId, code: leadErr.code });
            return;
        }
    }
    broadcastResponderChange(requestId, memberId, 'assigned', organizationId);

    if (memberId !== userId) {
        // Subject: the request (ops_duty — a responder's duty on it). FYI.
        await createNotification(organizationId, memberId, {
            type: 'responder',
            title: 'Mission Assignment',
            body: 'You have been assigned to a service request.',
            link: requestAddress(requestId),
            metadata: { requestId },
            category: 'ops_duty',
            source: 'request',
            sourceId: requestId,
        }).catch(() => { /* best-effort */ });
    }
}

/**
 * Whether this member's responder row is on the request (acceptRequest: after a move that stood although its row failed, and
 * after the lead claim). The request was read in-org by the caller. `'unread'` when the read fails (logged), kept apart from
 * `'absent'`: an unread crew is never taken as landed, and only a crew that read without the member is written to again or has
 * the member's lead taken back.
 */
async function memberOnCrew(requestId: string, memberId: number, organizationId: string): Promise<'on' | 'absent' | 'unread'> {
    try {
        const { data, error } = await supabase.from('request_responders')
            .select('user_id')
            .eq('request_id', requestId)
            .eq('user_id', memberId)
            .limit(1);
        if (error) throw error;
        if (Array.isArray(data)) return data.length > 0 ? 'on' : 'absent';
        log.warn('acceptRequest: the crew could not be read', { organizationId, requestId });
    } catch (err) {
        log.warn('acceptRequest: the crew could not be read', { organizationId, requestId, code: (err as { code?: unknown } | null)?.code });
    }
    return 'unread';
}

/**
 * Whether a member stands on this request's responder rows and the request has not closed: the look a refused Claim takes (lib/commsBot/commands.ts). In-org through the
 * parent, because request_responders has no organization_id of its own. A failed read throws, for the caller to say it could not tell.
 */
export async function memberHoldsOpenRequest(organizationId: string, requestId: string, memberId: number): Promise<boolean> {
    if (!organizationId) throw new Error('memberHoldsOpenRequest: organizationId is required');
    const { data: request, error } = await supabase.from('service_requests')
        .select('status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load request' });
    if (!request || isTerminalStatus(request.status as ServiceRequestStatus)) return false;
    const { data: responder, error: responderError } = await supabase.from('request_responders')
        .select('user_id')
        .eq('request_id', requestId)
        .eq('user_id', memberId)
        .maybeSingle();
    handleSupabaseError({ error: responderError, message: 'Failed to load the responders' });
    return responder !== null;
}

export async function adminAcceptAndAssignRequest(requestId: string, leadResponderId: number, userId: number, notes: string, urgency?: UrgencyLevel, organizationId?: string, caution?: RequestCaution) {
    if (!organizationId) throw new Error('adminAcceptAndAssignRequest: organizationId is required');

    // Verify Org ownership + the ladder guard before the responder upsert (see acceptRequest).
    const from = await readStatusInOrg(requestId, organizationId, userId);
    if (!canTransition(from, ServiceRequestStatus.Accepted)) throw new Error(acceptRefusalWords(from));
    await assertMembersInOrg([leadResponderId], organizationId);
    await assertNoClientResponders(organizationId, [leadResponderId]);

    const { error } = await supabase.from('request_responders').upsert(
        { request_id: requestId, user_id: leadResponderId },
        { onConflict: 'request_id,user_id', ignoreDuplicates: true }
    );

    if (!error) {
        await updateRequestStatus(requestId, ServiceRequestStatus.Accepted, userId, notes, undefined, urgency ? { urgency } : undefined, organizationId, undefined, caution);
        // Unconditional, unlike acceptRequest: here a dispatcher has explicitly
        // NAMED this member as lead, so it overrides any existing lead. Same
        // dedicated path — never the `updates` bag (see claimLeadResponderIfUnset).
        const { error: leadErr } = await supabase.from('service_requests')
            .update({ lead_responder_id: leadResponderId })
            .eq('id', requestId)
            .eq('organization_id', organizationId);
        handleSupabaseError({ error: leadErr, message: 'Failed to set lead responder' });
        broadcastResponderChange(requestId, leadResponderId, 'assigned', organizationId);

        // Notify the lead (skip a self-assignment by an admin acting as lead)
        if (leadResponderId !== userId) {
            // Subject: the request (ops_duty). FYI.
            await createNotification(organizationId, leadResponderId, {
                type: 'responder',
                title: 'Lead Responder Assigned',
                body: 'You have been designated Lead Responder for a service request.',
                link: requestAddress(requestId),
                metadata: { requestId },
                category: 'ops_duty',
                source: 'request',
                sourceId: requestId,
            }).catch(() => { /* best-effort */ });
        }
    }
    handleSupabaseError({ error, message: 'Failed to assign request' });
}

/**
 * A responder's own assessment may nudge a client's reputation, but it is not the
 * audited admin adjustment path — that is admin:user:adjust_reputation. Clamp the
 * DELTA (the old code clamped only the RESULT, so any magnitude worked as a
 * set-to-0 / set-to-100 primitive for any Member).
 */
const MAX_REPUTATION_DELTA = 5;

/**
 * The outcome a completion report may name: one of the shared COMPLETED_STATUSES
 * (Success, or Failed / GameError — a completion with a bad outcome), or Aborted, which
 * is a stand-down and therefore needs the report's `reason` (updateRequestStatus refuses
 * it without one). Cancelled / Refused are not completions — they have their own paths
 * (cancelServiceRequest, request:refuse). An absent outcome is Success, as it always was;
 * anything else is refused rather than quietly rewritten as Success.
 */
function completionOutcome(raw: unknown): ServiceRequestStatus {
    if (raw === undefined || raw === null || raw === '') return ServiceRequestStatus.Success;
    const candidate = raw as ServiceRequestStatus;
    if (COMPLETED_STATUSES.includes(candidate) || candidate === ServiceRequestStatus.Aborted) return candidate;
    throw new Error('That is not a completion outcome.');
}

/** What a completion whose reputation step failed after its outcome landed is told (anything but a busy hold or a denial). */
export const REPUTATION_NOT_CHANGED_WORDS = "The report is saved. The client's reputation was not changed.";

/**
 * A completion's reputation step failed after its outcome landed. The outcome has landed, so what did not is said, and only
 * that, and EVERY such failure carries the `requestMoved` mark, so the action layer resolves the request's owed work and
 * withdraws its asks as for any landed completion: a busy hold is a RequestMoveStood with its own words; a SecurityDenial
 * keeps its class, its words and its one audit record, with the mark set on it; anything else (a failed read, 'Failed to
 * adjust reputation') is a RequestMoveStood saying the report is saved and the reputation was not changed, the original kept
 * as its cause and never shown.
 */
export function completionHeldAfterMove(e: unknown): Error {
    if (e instanceof Error && e.message === REPUTATION_BUSY_WORDS) {
        return new RequestMoveStood(`The report is saved. ${REPUTATION_BUSY_WORDS.replace(' Try again.', '')}`, false, e);
    }
    if (e instanceof SecurityDenial) return Object.assign(e, { requestMoved: true as const });
    if (e instanceof RequestMoveStood) return e;
    return new RequestMoveStood(REPUTATION_NOT_CHANGED_WORDS, false, e);
}

/** Said when whether the member is on the request's crew could not be read. Nothing moved. */
export const REQUEST_CREW_UNCHECKED_WORDS = "We couldn't check the request's crew just now. Try again.";

/**
 * The crew's own acts (start and complete, both Member defaults): a responder on THIS request of this org, or its lead.
 * Dispatch keeps the override (`canDispatch`, the request:dispatch rule) so a stalled request can still be moved. Anyone else
 * is refused (authz.ownership.denied); a crew read that failed refuses in words, never reads as "not on the crew".
 */
async function assertRequestCrewOrDispatch(requestId: string, userId: number, organizationId: string, canDispatch: boolean, words: string): Promise<void> {
    if (canDispatch) return;
    const [{ data: responder, error: responderErr }, { data: reqRow, error: reqErr }] = await Promise.all([
        supabase.from('request_responders').select('user_id')
            .eq('request_id', requestId).eq('user_id', userId).maybeSingle(),
        supabase.from('service_requests').select('lead_responder_id')
            .eq('id', requestId).eq('organization_id', organizationId).maybeSingle(),
    ]);
    if (responderErr || reqErr) throw new Error(REQUEST_CREW_UNCHECKED_WORDS);
    // A responder row counts only on a request of this org (the request read is org-scoped).
    const inOrg = reqRow !== null && reqRow !== undefined;
    const isLead = (reqRow as { lead_responder_id?: number | null } | null)?.lead_responder_id === userId;
    if (!inOrg || (!responder && !isLead)) {
        throw new SecurityDenial(words, {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId, userId },
        });
    }
}

/**
 * request:start: the crew moves an Accepted request to In-Progress ("En route", which tells the client). The crew's rule
 * as completeRequest's: a responder or the lead, or the dispatch override; the ladder and the compare-and-set are
 * updateRequestStatus's.
 */
export async function startRequest(requestId: string, userId: number, organizationId: string | undefined, canDispatch = false) {
    if (!organizationId) throw new Error('startRequest: organizationId is required');
    await assertRequestCrewOrDispatch(requestId, userId, organizationId, canDispatch, 'Only a responder on this request can start it.');
    return updateRequestStatus(requestId, ServiceRequestStatus.InProgress, userId, undefined, undefined, undefined, organizationId);
}

export async function completeRequest(requestId: string, report: RequestReport, userId: number, organizationId?: string, canDispatch = false) {
    if (!organizationId) throw new Error('completeRequest: organizationId is required');

    // Completing is the responders' act. Without this, any holder of
    // request:complete (a Member default) could close ANY request in the org and
    // write a reputation adjustment against its client. Dispatchers/Admins keep
    // the override so a stalled request can still be closed out.
    await assertRequestCrewOrDispatch(requestId, userId, organizationId, canDispatch, 'Only a responder on this request can complete it.');

    // report is an unvalidated client blob: outcome was written verbatim as the
    // request status (and into status_history), so an arbitrary string could be
    // injected into the state machine.
    const outcome = completionOutcome(report.outcome);

    // Another responder's same outcome landed first: theirs moved the client's reputation, so this one moves nothing, and the member
    // is told their report was not written, never a "Mission Completed" over a report that went nowhere.
    if (await updateRequestStatus(requestId, outcome, userId, report.notes, report, undefined, organizationId, report.reason, undefined, undefined, 'drop') === false) {
        throw new Error(REQUEST_CLOSED_FIRST_WORDS);
    }
    // Past here the outcome has landed: whatever fails is thrown with the `requestMoved` mark (completionHeldAfterMove), so the
    // request's owed work still resolves. A read that fails is not "no client": the member is told the reputation was not changed.
    if (!report.clientReputationChange) return;
    try {
        const { data: req, error: reqErr } = await supabase.from('service_requests').select('client_id')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (reqErr) throw new Error('completeRequest: the client could not be read');
        if (req && req.client_id) {
            const { data: user, error: userErr } = await supabase.from('users').select('role_id')
                .eq('id', req.client_id)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (userErr) throw new Error("completeRequest: the client's role could not be read");
            // An outcome moves a CLIENT's reputation only. A member who filed the request keeps
            // theirs. An unknown Client role id writes nothing: a score is never written on a
            // guess.
            const clientRoleId = user ? await clientRoleIdFor(organizationId) : null;
            if (user && clientRoleId !== null && user.role_id === clientRoleId) {
                const delta = Math.max(-MAX_REPUTATION_DELTA, Math.min(MAX_REPUTATION_DELTA,
                    Math.trunc(Number(report.clientReputationChange) || 0)));
                await moveClientReputation(organizationId, req.client_id, delta, clientRoleId, userId, `Mission ${requestId} outcome`);
            }
        }
    } catch (e) {
        throw completionHeldAfterMove(e);
    }
}

/**
 * Stand a service request down.
 *
 * It could also re-transition an already-delivered request, corrupting service
 * history and analytics long after the fact. Its own seeded description is "Cancel
 * Own Request"; the code simply never implemented "own".
 *
 * The OWNING CLIENT may stand down through Accepted; "the crew turns around"; with
 * the fixed reason CLIENT_STAND_DOWN_REASON, never their free text; once the crew
 * is en route it is a dispatcher's call. A DISPATCH stand-down takes the caller's
 * reason and refuses without one (3d "never stand down without a reason"). The
 * stood-down word follows the ladder: Cancelled where the table allows it, Aborted
 * once a crew is en route — both read "Stood down". Both route through
 * updateRequestStatus so the guard, the reason and the stamps apply exactly once.
 *
 * Ad-hoc walk-in requests have a NULL client_id (no account to own them), so they
 * are deliberately dispatch-only to cancel — there is no owner to authorise it.
 */
export async function cancelServiceRequest(requestId: string, userId: number, organizationId?: string, canDispatch = false, reason?: string) {
    if (!organizationId) throw new Error('cancelServiceRequest: organizationId is required');

    const { data: reqRow, error } = await supabase.from('service_requests')
        .select('client_id, status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load request' });
    if (!reqRow) {
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId },
        });
    }

    // OWNERSHIP BEFORE STATUS — deliberately in this order. The reverse turns the
    // action into a status oracle over the whole board: "already closed" vs "not
    // yours" would disclose the state of a request the caller cannot otherwise see.
    // Same reasoning as cancelBlueprintRequest (lib/db/blueprints.ts).
    const isOwner = reqRow.client_id === userId;
    if (!canDispatch && !isOwner) {
        // The words a missing id gets, so another's request id is no oracle.
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId, userId },
        });
    }

    // Terminal for EVERYONE, dispatch included: re-cancelling a closed request
    // rewrites its history and fires a bogus "cancelled" notification at a client
    // whose mission was delivered weeks ago.
    const status = reqRow.status as ServiceRequestStatus;
    if (isTerminalStatus(status)) {
        throw new Error('That request is already closed.');
    }
    if (!canDispatch && !CLIENT_CANCELLABLE.includes(status)) {
        throw new Error('The crew is already on the way. Ask a dispatcher to stand it down.');
    }

    // The reason is derived from OWNERSHIP, not from the permission tier: a dispatcher
    // cancelling their own request is still the client doing it, and gets the client's
    // fixed words; dispatch must give one. Who stood it down is the movement row's
    // updated_by — no fixed note beside it.
    const standDownReason = isOwner ? CLIENT_STAND_DOWN_REASON : reason;

    // KNOWN RACE (accepted, documented): a dispatcher can move the row between this
    // read and the write below. updateRequestStatus re-reads and guards, so the worst
    // case is now a refusal ("Cannot move…"), never a stale transition landing.
    const next = canTransition(status, ServiceRequestStatus.Cancelled) ? ServiceRequestStatus.Cancelled : ServiceRequestStatus.Aborted;
    await updateRequestStatus(requestId, next, userId, undefined, undefined, undefined, organizationId, standDownReason);
}

/** The owner-only read the three client verbs share (rate / dismiss the ask / tell the crew). */
async function readOwnedRequest(requestId: string, clientUserId: number, organizationId: string): Promise<{ client_id: number | null; status: ServiceRequestStatus }> {
    const { data: reqRow, error: selErr } = await supabase.from('service_requests')
        .select('client_id, status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (selErr || !reqRow) {
        throw new SecurityDenial('Request not found or access denied', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId: clientUserId },
        });
    }
    // Ownership BEFORE any status word — the same oracle rule as cancelServiceRequest.
    if (reqRow.client_id !== clientUserId) {
        // The words a missing id gets, so another's request id is no oracle.
        throw new SecurityDenial('Request not found or access denied', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId, userId: clientUserId },
        });
    }
    return { client_id: reqRow.client_id, status: reqRow.status as ServiceRequestStatus };
}

export async function rateRequest(requestId: string, rating: number, feedback: string, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('rateRequest: organizationId is required');

    // A whole star, one to five, decided on the SERVER: the average feeds the org's
    // public standing, so 0 / 6 / 4.7 / 'x' were a standing-inflation primitive, not a
    // rounding question. Input shape first — it discloses nothing about the row.
    const stars = clampRating(rating);
    if (stars === null) throw new Error('A rating is one to five stars');
    const safeFeedback = stripHtml(feedback, FEEDBACK_MAX);

    // Only the request's own client may rate it. The UI restricts the control to
    // the client owner, but that is not a boundary — verify ownership server-side.
    const { status } = await readOwnedRequest(requestId, userId, organizationId);

    // ONE rating, of a job that was DONE. The card offers the ask on a completed request
    // only and once; the server is where that holds — an open request has no outcome to
    // rate, and a second rating is refused, never an overwrite (the average feeds the
    // org's standing, so re-rating was a second inflation primitive). The "not yet rated"
    // half is a compare-and-swap on the row, not a read: two sends racing past the read
    // both land otherwise. `rated` is nullable on old rows, so the swap matches false OR
    // null.
    if (!COMPLETED_STATUSES.includes(status)) throw new Error('Only a completed request can be rated');

    const { data: written, error } = await supabase.from('service_requests')
        .update({ rated: true, client_rating: stars, client_feedback: safeFeedback })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .or('rated.is.null,rated.eq.false')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to rate request' });
    if (!written || written.length === 0) throw new Error('This request has already been rated');
    // A rated job recomputes its client's subject (the positive half). Never throws.
    await afterRequestRated(organizationId, requestId);
}

/**
 * One rating ask at completion, dismissible, gone for good on that request. The
 * dismissal is a SERVER flag, owner-only under request:rate. The first dismissal's time
 * stands (`.is(null)`); a repeat is a harmless no-op.
 */
export async function dismissRatingAsk(requestId: string, clientUserId: number, organizationId?: string) {
    if (!organizationId) throw new Error('dismissRatingAsk: organizationId is required');
    await readOwnedRequest(requestId, clientUserId, organizationId);

    const { error } = await supabase.from('service_requests')
        .update({ rating_dismissed_at: new Date().toISOString() })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .is('rating_dismissed_at', null);
    handleSupabaseError({ error, message: 'Failed to dismiss the rating ask' });
    await broadcastRequestUpdate(requestId, organizationId);
}

/**
 * A staff note on the mission log. A note is an INTERNAL by default (absent from the
 * client's thread; not blurred, not counted); the writer says "to the client" and it
 * becomes a visible entry. The row repeats the current status so the timeline keeps its
 * order; it is a note, not a movement.
 */
export async function addRequestNote(requestId: string, note: string, userId: number, organizationId?: string, toClient = false) {
    if (!organizationId) throw new Error('addRequestNote: organizationId is required');

    const { data, error: selectError } = await supabase.from('service_requests').select('status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (selectError || !data) {
        throw new SecurityDenial('Request not found or access denied', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId },
        });
    }

    const safeNote = stripHtml(note, STAFF_NOTE_MAX);
    if (!safeNote) throw new Error('A note needs some text');

    const { error } = await supabase.from('status_history').insert({
        request_id: requestId, status: data.status, updated_by: userId, note: safeNote, client_visible: toClient === true,
    });
    handleSupabaseError({ error, message: 'Failed to add note' });
    await broadcastRequestUpdate(requestId, organizationId);
}

/**
 * A responder's entry on the mission log (request:crew_note): a responder on THIS request or its lead, while it is active.
 * INTERNAL unless they say "to the client", as addRequestNote; bounded as addClientNote (a count that could not be read
 * refuses, and nothing is written). A request:update holder writes through addRequestNote, on any status.
 */
export async function addCrewNote(requestId: string, note: string, userId: number, organizationId?: string, toClient = false) {
    if (!organizationId) throw new Error('addCrewNote: organizationId is required');

    // The crew BEFORE any status word, so this is no status oracle over a request the caller cannot read.
    await assertRequestCrewOrDispatch(requestId, userId, organizationId, false, 'Only a responder on this request can add to its log.');
    const status = await readStatusInOrg(requestId, organizationId, userId);
    if (!isActiveStatus(status)) throw new BadRequest(REQUEST_CLOSED_WORDS);

    const safeNote = stripHtml(note, STAFF_NOTE_MAX);
    if (!safeNote) throw new BadRequest('A note needs some text');

    const since = new Date(Date.now() - CLIENT_NOTES_HOUR_MS).toISOString();
    const [onRequest, inHour] = await Promise.all([
        supabase.from('status_history').select('id', { count: 'exact', head: true })
            .eq('request_id', requestId).eq('updated_by', userId).not('note', 'is', null),
        supabase.from('status_history').select('id', { count: 'exact', head: true })
            .eq('updated_by', userId).not('note', 'is', null).gte('updated_at', since),
    ]);
    if (onRequest.error || inHour.error || typeof onRequest.count !== 'number' || typeof inHour.count !== 'number') {
        throw new BadRequest(CREW_NOTES_UNREAD_WORDS);
    }
    if (onRequest.count >= CREW_NOTES_PER_REQUEST_MAX) throw new BadRequest(CREW_NOTES_FULL_WORDS);
    if (inHour.count >= CREW_NOTES_PER_HOUR_MAX) throw new BadRequest(CREW_NOTES_PACE_WORDS);

    const { error } = await supabase.from('status_history').insert({
        request_id: requestId, status, updated_by: userId, note: safeNote, client_visible: toClient === true,
    });
    handleSupabaseError({ error, message: 'Failed to add note' });
    await broadcastRequestUpdate(requestId, organizationId);
}

/**
 * The client's "Tell the crew something…" (4b): owner-only (request:create — the same
 * permission that let them file it), active statuses only (a closed thread takes no
 * more), bounded, and ALWAYS visible to the client — it is their own words. Reaches
 * the crew through the same request_update signal the mission log listens to.
 */
export async function addClientNote(requestId: string, note: string, clientUserId: number, organizationId?: string) {
    if (!organizationId) throw new Error('addClientNote: organizationId is required');

    const { status } = await readOwnedRequest(requestId, clientUserId, organizationId);
    if (!isActiveStatus(status)) throw new Error('That request is closed.');

    const safeNote = stripHtml(note, CLIENT_NOTE_MAX);
    if (!safeNote) throw new Error('A note needs some text');

    // The request's notes from this client, and this client's notes in the last hour, each under its bound. A count that
    // could not be read refuses (nothing is written).
    const since = new Date(Date.now() - CLIENT_NOTES_HOUR_MS).toISOString();
    const [onRequest, inHour] = await Promise.all([
        supabase.from('status_history').select('id', { count: 'exact', head: true })
            .eq('request_id', requestId).eq('updated_by', clientUserId).eq('client_visible', true),
        supabase.from('status_history').select('id', { count: 'exact', head: true })
            .eq('updated_by', clientUserId).eq('client_visible', true).gte('updated_at', since),
    ]);
    if (onRequest.error || inHour.error || typeof onRequest.count !== 'number' || typeof inHour.count !== 'number') {
        throw new BadRequest(CLIENT_NOTES_UNREAD_WORDS);
    }
    if (onRequest.count >= CLIENT_NOTES_PER_REQUEST_MAX) throw new BadRequest(CLIENT_NOTES_FULL_WORDS);
    if (inHour.count >= CLIENT_NOTES_PER_HOUR_MAX) throw new BadRequest(CLIENT_NOTES_PACE_WORDS);

    const { error } = await supabase.from('status_history').insert({
        request_id: requestId, status, updated_by: clientUserId, note: safeNote, client_visible: true,
    });
    handleSupabaseError({ error, message: 'Failed to add note' });
    await broadcastRequestUpdate(requestId, organizationId);
}

/** attachOperation's one refusal for an operation that is missing, another org's or hidden from the actor. */
export const ATTACH_OPERATION_NOT_FOUND_WORDS = 'Operation not found in this organization.';
/** attachOperation's refusal for a missing request, and for replacing or clearing a link to an operation the actor may not see. */
export const ATTACH_REQUEST_NOT_FOUND_WORDS = 'Request not found or access denied.';

/**
 * A request ATTACHES to an operation — a link, never a copy, and it keeps its own clock
 * (nothing here touches created_at / accepted_at). `null` detaches.
 *
 * The operation must be THIS org's own (a strict host-org assert), deliberately NOT `verifyOperationAccess`: that helper
 * admits accepted allies of a joint operation, and a request attached to an op whose host org cannot read the request is
 * a link across the tenant boundary. Client-supplied FK value ⇒ asserted in-org BEFORE it is persisted, SecurityDenial on
 * a miss, never a silent no-op. A link already there is replaced or cleared only by an actor who may see its operation.
 */
export async function attachOperation(requestId: string, operationId: string | null, organizationId?: string, actor?: OperationReader | null) {
    if (!organizationId) throw new Error('attachOperation: organizationId is required');
    if (operationId !== null && (typeof operationId !== 'string' || !operationId)) {
        throw new Error('attachOperation: operationId must be an id or null');
    }

    const { data: current, error: currentErr } = await supabase.from('service_requests')
        .select('id, operation_id')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: currentErr, message: 'Failed to load request' });
    if (!current) {
        throw new SecurityDenial(ATTACH_REQUEST_NOT_FOUND_WORDS, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId },
        });
    }
    // The link already there is replaced or cleared only by an actor who may see ITS operation. A reader who may not reads the
    // request as unlinked (opLinkVisibility), so without this an uncleared dispatcher's attach would silently write over a
    // classified link, and anyone with request:update could clear one. Refused in the missing request's words, so the refusal names
    // no operation; a read that failed refuses.
    const linkedNow = typeof (current as { operation_id?: unknown }).operation_id === 'string' ? String((current as { operation_id: string }).operation_id) : null;
    if (linkedNow && linkedNow.toLowerCase() !== (operationId ?? '').toLowerCase()) {
        let mayChange: boolean;
        try {
            mayChange = (await operationIdsReaderMaySee(organizationId, actor, [linkedNow])).has(linkedNow.toLowerCase());
        } catch {
            throw new Error('The linked operation could not be checked, so nothing was changed. Try again.');
        }
        if (!mayChange) {
            throw new SecurityDenial(ATTACH_REQUEST_NOT_FOUND_WORDS, {
                auditEvent: 'authz.operation_hidden.denied',
                fields: { organizationId, requestId, operationId: linkedNow },
            });
        }
    }

    if (operationId !== null) {
        const { data: op, error: opErr } = await supabase.from('operations')
            .select('id')
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: opErr, message: 'Failed to load operation' });
        if (!op) {
            throw new SecurityDenial(ATTACH_OPERATION_NOT_FOUND_WORDS, {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, requestId, operationId },
            });
        }
        // The actor links only an operation they may see (opLinkVisibility, the request reads' own rule), refused in the words a
        // missing one gets, so the link never tells them a hidden operation exists. A read that failed refuses.
        let mayLink: boolean;
        try {
            mayLink = (await operationIdsReaderMaySee(organizationId, actor, [operationId])).has(operationId.toLowerCase());
        } catch {
            throw new Error('The operation could not be checked, so nothing was linked. Try again.');
        }
        if (!mayLink) {
            throw new SecurityDenial(ATTACH_OPERATION_NOT_FOUND_WORDS, {
                auditEvent: 'authz.operation_hidden.denied',
                fields: { organizationId, requestId, operationId },
            });
        }
    }

    // Only over the link that was judged above: a link a colleague wrote in between is never replaced unseen.
    const linkWrite = supabase.from('service_requests')
        .update({ operation_id: operationId })
        .eq('id', requestId)
        .eq('organization_id', organizationId);
    const { data: wrote, error } = await (linkedNow ? linkWrite.eq('operation_id', linkedNow) : linkWrite.is('operation_id', null)).select('id');
    handleSupabaseError({ error, message: 'Failed to attach operation' });
    if (!Array.isArray(wrote) || wrote.length === 0) {
        throw new Error('The request changed while it was being linked, so nothing was changed. Open it again and retry.');
    }
    await broadcastRequestUpdate(requestId, organizationId);
}

/**
 * Replace the responder set. A crew dispatched onto a row nobody had taken IS the
 * acceptance: the row moves to Accepted through updateRequestStatus (the queued reason
 * clears, the pickup clock stops, the client is told, the movement row is written), the
 * same as the console's "Assign lead". Before this the row kept reading "Needs triage" /
 * "Queued — no units were on duty" beside a named crew, counted under needs_triage, and
 * the dispatched member's own Accept then failed on the responders key. A re-dispatch on
 * a row already Accepted or en route moves nothing; a pure clear (an empty set) never does.
 */
export async function dispatchMembers(requestId: string, memberIds: number[], userId: number, organizationId?: string, caution?: RequestCaution) {
    if (!organizationId) throw new Error('dispatchMembers: organizationId is required');

    // Verify Org ownership. The acceptance below is decided on a status read after the crew is written, not this one.
    const { data: current, error: readErr } = await supabase.from('service_requests')
        .select('status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load request' });
    if (!current) {
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, userId },
        });
    }
    // Persist the VALIDATED set, never the caller's raw array — assertIdsInOrg
    // de-duplicates, so a repeated id can no longer insert two request_responders
    // rows for the same user.
    const validMemberIds = await assertMembersInOrg(memberIds, organizationId);
    await assertNoClientResponders(organizationId, validMemberIds);

    // Snapshot the current responder set before mutation so we can emit a
    // precise assigned/unassigned diff afterwards instead of a blanket alert.
    const { data: existingRows, error: existingError } = await supabase.from('request_responders').select('user_id').eq('request_id', requestId);
    handleSupabaseError({ error: existingError, message: 'Failed to load the crew' });
    const existingIds = new Set<number>((existingRows || []).map((r: { user_id: number }) => r.user_id));
    const newIds = new Set<number>(validMemberIds);

    // The write is the DIFF. A responder this dispatch keeps is never off the table, so a renewal or a cut reading in
    // between does not judge them off the crew and off the request's net.
    const droppedIds = [...existingIds].filter((id) => !newIds.has(id));
    const addedIds = validMemberIds.filter((id) => !existingIds.has(id));
    const { error: deleteError } = droppedIds.length > 0
        ? await supabase.from('request_responders').delete().eq('request_id', requestId).in('user_id', droppedIds)
        : { error: null };
    // Whoever this dispatch dropped is off the request's net, at once.
    if (!deleteError) signalCutOff(organizationId, droppedIds, 'responder_removed');

    // The responder set was just replaced, so a lead who is not in the
    // new set has to lose the lead too — otherwise they keep the privilege-bearing
    // isRequestLead bypass on a request they are no longer assigned to. Runs on
    // BOTH branches below (a re-dispatch and a pure clear), and BEFORE
    // claimLeadResponderIfUnset so the first newly-dispatched member is promoted
    // into the vacancy this creates.
    if (!deleteError) await clearLeadIfNotResponder(requestId, newIds, organizationId);

    if (!deleteError && validMemberIds.length > 0) {
        if (addedIds.length > 0) {
            const { error } = await supabase.from('request_responders').insert(addedIds.map(uid => ({ request_id: requestId, user_id: uid })));
            handleSupabaseError({ error, message: 'Failed to dispatch members' });
        }

        // Auto-assign lead if none exists and we just dispatched members
        if (validMemberIds.length > 0) {
            await claimLeadResponderIfUnset(requestId, validMemberIds[0], organizationId);

            // Emit per-user responder_change broadcasts so each affected user
            // gets the right toast (assigned or unassigned), and existing
            // members retained across the dispatch don't get a re-assigned ding.
            // Persist a durable notification for the NEWLY-added members only —
            // never re-notify a responder retained across a re-dispatch, and
            // never self-notify the dispatcher. ONE spine call for all of them
            // (one row each, one emit, one push fan-out — not N of each); the
            // dispatcher is removed by `excludeUserIds`, after audience resolution.
            const newlyAdded: number[] = [];
            for (const uid of validMemberIds) {
                if (!existingIds.has(uid)) {
                    broadcastResponderChange(requestId, uid, 'assigned', organizationId);
                    newlyAdded.push(uid);
                }
            }
            if (newlyAdded.length > 0) {
                // Subject: the request (ops_duty). FYI.
                await notify({
                    organizationId,
                    to: { users: newlyAdded },
                    excludeUserIds: [userId],
                    kind: 'fyi',
                    category: 'ops_duty',
                    source: 'request',
                    sourceId: requestId,
                    type: 'responder',
                    title: 'Unit Dispatched',
                    body: 'You have been assigned to a service request.',
                    link: requestAddress(requestId),
                    metadata: { requestId },
                }).catch((err: unknown) => log.warn('dispatchMembers: notification failed', { organizationId, requestId, err }));
            }
            for (const oldId of existingIds) {
                if (!newIds.has(oldId)) broadcastResponderChange(requestId, oldId, 'unassigned', organizationId);
            }

            // The acceptance (see the doc comment), decided on the status read AFTER the
            // crew is persisted (crewDecisionStatus), never the guard's read above. A
            // member's Accept or a console "Assign lead" landing in the window since must
            // not turn a dispatch that happened into "Dispatch Failed" — the row is
            // Accepted either way and the crew stands: updateRequestStatus re-reads and
            // guards, and its ladder refusal is read here as the same no-move (anything
            // else — a denial, a DB error — still throws). updateRequestStatus broadcasts
            // the request_update itself; the no-move branches broadcast here.
            let moved = false;
            if (canTransition(await crewDecisionStatus(requestId, organizationId), ServiceRequestStatus.Accepted)) {
                try {
                    // `false`: another writer's Accept landed first (it told the client and broadcast); this one moved nothing.
                    moved = (await updateRequestStatus(requestId, ServiceRequestStatus.Accepted, userId, undefined, undefined, undefined, organizationId, undefined, caution)) !== false;
                } catch (err) {
                    if (!isLadderRefusal(err)) throw err;
                    log.warn('dispatchMembers: the row moved under the dispatch; the crew stands', { organizationId, requestId });
                }
            }
            if (!moved) await broadcastRequestUpdate(requestId, organizationId);
        }
    } else if (!deleteError) {
        // memberIds is empty — pure clear. Emit unassigned for everyone who was on the list.
        for (const oldId of existingIds) {
            broadcastResponderChange(requestId, oldId, 'unassigned', organizationId);
        }
        await broadcastRequestUpdate(requestId, organizationId);
    }
}

/**
 * Add ONE responder (the console's click / drag path, the crew modal's on-duty toggle).
 *
 * A crew placed on a FILED / TRIAGED row IS the acceptance; the same rule dispatchMembers
 * applies to the whole set. After the upsert the row moves to Accepted through
 * updateRequestStatus (the queued reason clears, the pickup clock stops, the client is
 * told, the movement row is written); a row already Accepted or en route moves nothing,
 * and a closed row takes the responder as it always did and moves nothing. The id is
 * guarded by an in-org read first (readStatusInOrg); the move is decided on the status
 * read after the row is written (afterRespondersAdded), and only the ladder's own refusal
 * of a race is tolerated (isLadderRefusal — mirror of the dispatchMembers block). Returns
 * `{ moved }` so the action layer can resolve the filed owed work exactly when the row
 * left "needs triage".
 */
export async function addResponderToRequest(requestId: string, memberId: number, userId: number, organizationId?: string, caution?: RequestCaution): Promise<{ moved: boolean }> {
    if (!organizationId) throw new Error('addResponderToRequest: organizationId is required');

    // Verify Org (the status this reads is not what the acceptance is decided on).
    await readStatusInOrg(requestId, organizationId, userId);
    await assertMembersInOrg([memberId], organizationId);
    await assertNoClientResponders(organizationId, [memberId]);

    // Idempotency: if the responder row already existed, the upsert is a no-op
    // and we should not re-broadcast an "assigned" event (would double-toast).
    const { data: existing } = await supabase.from('request_responders').select('user_id').eq('request_id', requestId).eq('user_id', memberId).maybeSingle();
    const wasAlreadyResponder = !!existing;

    const { error } = await supabase.from('request_responders').upsert(
        { request_id: requestId, user_id: memberId },
        { onConflict: 'request_id,user_id', ignoreDuplicates: true }
    );
    handleSupabaseError({ error, message: 'Failed to add responder' });

    // Only signal + notify a genuinely NEW responder (a re-add is a no-op upsert).
    return afterRespondersAdded({
        organizationId, requestId, actorId: userId, lead: memberId,
        added: wasAlreadyResponder ? [] : [memberId], move: true, caution, fn: 'addResponderToRequest',
    });
}

/**
 * The status a crew writer (dispatchMembers, afterRespondersAdded) decides its acceptance on, read AFTER its responder rows
 * are written: write first, read second, the mirror of putBackMove's crew read after its put-back. A put-back landing after
 * this read sees the rows and moves the request forward itself; one that landed before it is read here as the FILED / TRIAGED
 * row it left, which this writer then moves. In-org (the id was guarded before the write); a row gone since is said gone, and
 * a failed read throws (the crew stands; the retry decides again).
 */
async function crewDecisionStatus(requestId: string, organizationId: string): Promise<ServiceRequestStatus> {
    const { data, error } = await supabase.from('service_requests')
        .select('status')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load request' });
    if (!data) throw new Error(REQUEST_GONE_WORDS);
    return data.status as ServiceRequestStatus;
}

/**
 * The after-add half the one-at-a-time writers share (addResponderToRequest, taskElement, an asked member's join onto a
 * request someone took, and a joiner of a tasked crew), after their rows are written and every id in them asserted in this
 * org:
 *   - the lead claimed if the request has none (`lead`, a member just written as a responder; null claims nothing);
 *   - `responder_change` per NEW responder, and the existing responder notice to each (one notify() call for them
 *     all, the same words a one-member add has always sent), never to the actor;
 *   - A member's Accept or a dispatch landing since that read must not turn a crew that stands into a failure:
 *     updateRequestStatus re-reads and guards, and its ladder refusal reads as the same no-move (anything else still
 *     throws). `move` false moves nothing (a joiner rides a tasking that already moved the row). The no-move branch
 *     broadcasts here.
 */
async function afterRespondersAdded(p: {
    organizationId: string; requestId: string; actorId: number; lead: number | null; added: readonly number[];
    move: boolean; caution?: RequestCaution; fn: string;
}): Promise<{ moved: boolean }> {
    const { organizationId, requestId, actorId } = p;
    if (p.lead !== null) await claimLeadResponderIfUnset(requestId, p.lead, organizationId);
    for (const uid of p.added) broadcastResponderChange(requestId, uid, 'assigned', organizationId);
    const told = p.added.filter((uid) => uid !== actorId);
    if (told.length > 0) {
        // Subject: the request (ops_duty). FYI.
        await notify({
            organizationId,
            to: { users: told },
            excludeUserIds: [actorId],
            kind: 'fyi',
            category: 'ops_duty',
            source: 'request',
            sourceId: requestId,
            type: 'responder',
            title: 'Mission Assignment',
            body: 'You have been added as a responder to a service request.',
            link: requestAddress(requestId),
            metadata: { requestId },
        }).catch((err: unknown) => log.warn(`${p.fn}: notification failed`, { organizationId, requestId, err }));
    }

    let moved = false;
    if (p.move && canTransition(await crewDecisionStatus(requestId, organizationId), ServiceRequestStatus.Accepted)) {
        try {
            // `false`: another writer's Accept landed first; the move is theirs, so `moved` never claims it.
            moved = (await updateRequestStatus(requestId, ServiceRequestStatus.Accepted, actorId, undefined, undefined, undefined, organizationId, undefined, p.caution)) !== false;
        } catch (err) {
            if (!isLadderRefusal(err)) throw err;
            log.warn(`${p.fn}: the row moved under the add; the crew stands`, { organizationId, requestId });
        }
    }
    if (!moved) await broadcastRequestUpdate(requestId, organizationId);
    return { moved };
}

// ── Tasking an element (a solo or a crew, one write) ──

/** 031's duty_task_element codes in the console's words. NOT_IN_ORG after the asserts means a race or a forgery. */
function taskRefusal(organizationId: string, requestId: string, userId: number, error: { code?: string; message?: string }): Error {
    const code = error.code === 'P0001' ? error.message : null;
    if (code === 'NOT_LIVE') return new Error(CREW_WORDS.crewGone);
    if (code === 'NOT_IN_ORG') {
        return new SecurityDenial('Request not found or access denied.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId, userId } });
    }
    log.error('taskElement: duty_task_element failed', { organizationId, requestId, code: error.code });
    return new Error(TASK_UNREAD);
}

const TASK_UNREAD = "MyRSI couldn't task that crew just now. Try again.";
/** The word the ask gives a member who cannot accept requests (CANNOT_ACCEPT below), for an element with a Client in it. */
const TASK_CLIENT_IN_ELEMENT = 'They cannot accept requests.';
/** An element's open members, read for the Client check (a crew is a handful; well under PostgREST's ceiling). */
const ELEMENT_MEMBERS_READ_CAP = 100;

/**
 * Nobody on the Client ROLE ID is written as a responder by a tasking. Every move to the Client role leaves the crew
 * (leaveCrewOnDemote), so this holds the line if one did not, and for a demoted Client's own solo: refused in words,
 * nothing written. The element's open members and their role ids read org-scoped; the Client role not placed or a
 * failed read refuses (fail closed).
 */
async function assertNoClientInElement(organizationId: string, elementId: string): Promise<void> {
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number') throw new Error(TASK_UNREAD);
    const { data, error } = await supabase.from('duty_element_members')
        .select('shift:duty_shifts!duty_element_members_shift_fkey(user_id)')
        .eq('organization_id', organizationId)
        .eq('element_id', elementId)
        .is('left_at', null)
        .limit(ELEMENT_MEMBERS_READ_CAP);
    if (error) throw new Error(TASK_UNREAD);
    type ShiftEmbed = { user_id: number } | Array<{ user_id: number }> | null;
    const ids = [...new Set(((data ?? []) as unknown as Array<{ shift: ShiftEmbed }>)
        .map((m) => (Array.isArray(m.shift) ? m.shift[0]?.user_id : m.shift?.user_id))
        .filter((id): id is number => typeof id === 'number'))];
    if (ids.length === 0) return;   // nobody in it: the write itself says the crew stood down
    const { data: clients, error: usersErr } = await supabase.from('users')
        .select('id')
        .eq('organization_id', organizationId)
        .in('id', ids)
        .eq('role_id', clientRoleId)
        .limit(1);
    if (usersErr) throw new Error(TASK_UNREAD);
    if ((clients ?? []).length > 0) throw new Error(TASK_CLIENT_IN_ELEMENT);
}

/** Add responder's and Dispatch's words when the Client check cannot be made (the role not placed, a failed read). */
const RESPONDER_UNCHECKED = "MyRSI couldn't check the crew just now. Try again.";

/**
 * Nobody on the system Client ROLE ID is written as a responder or named lead by Add responder, Dispatch, Assign lead or Set
 * lead (a lead passes the dispatcher's lead bypass for add and remove responder), as a tasking refuses one
 * (assertNoClientInElement): refused in the tasking's words, before anything is written. The ids are already asserted in this
 * org; their role ids read org-scoped. The Client role not placed or a failed read refuses (fail closed).
 */
async function assertNoClientResponders(organizationId: string, memberIds: readonly number[]): Promise<void> {
    if (memberIds.length === 0) return;
    const clientRoleId = await clientRoleIdFor(organizationId);
    if (clientRoleId === null) throw new Error(RESPONDER_UNCHECKED);
    const { data, error } = await supabase.from('users')
        .select('id')
        .eq('organization_id', organizationId)
        .in('id', [...memberIds])
        .eq('role_id', clientRoleId)
        .limit(1);
    if (error) throw new Error(RESPONDER_UNCHECKED);
    if ((data ?? []).length > 0) throw new Error(TASK_CLIENT_IN_ELEMENT);
}

/** The open member of an element who leads it (a solo's one member), or null. Org-scoped on the membership row. */
async function elementLeadUserId(organizationId: string, elementId: string): Promise<number | null> {
    const { data, error } = await supabase.from('duty_element_members')
        .select('shift:duty_shifts!duty_element_members_shift_fkey(user_id)')
        .eq('organization_id', organizationId)
        .eq('element_id', elementId)
        .is('left_at', null)
        .eq('is_lead', true)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the crew' });
    const id = (data as { shift: { user_id: number } | null } | null)?.shift?.user_id;
    return typeof id === 'number' ? id : null;
}

/**
 * `request:task_element` (request:manage_responders): the element (a solo or a crew, the same write) answers the
 * request. Both ids from the wire are asserted in this org first (SecurityDenial), the mode is read strictly (below
 * Elements refused in words), a closed request and a stood-down element are refused in words, nothing written. Then
 * 031's duty_task_element writes every open member's responder row in ONE statement (a member already responding
 * keeps their row, gaining the element and its callsign), and the after-add half runs once for the tasking: the
 * element's lead claimed if the request has none, each new member signalled and told (never the actor), a FILED or
 * TRIAGED row accepted with `caution` passed through. The board's Tasked reads the new rows, so one `duty_update {
 * part: 'board' }` follows.
 */
export async function taskElement(requestId: string, rawElementId: unknown, userId: number, organizationId?: string, caution?: RequestCaution): Promise<{ added: number[]; moved: boolean }> {
    if (!organizationId) throw new Error('taskElement: organizationId is required');
    const from = await readStatusInOrg(requestId, organizationId, userId);
    const el = await assertElementInOrg(organizationId, rawElementId, userId);
    const { mode } = await readDutySettings(organizationId);
    if (!modeAtLeast(mode, 'elements')) throw new Error(CREW_WORDS.noCrews);
    if (!isActiveStatus(from)) throw new Error(REQUEST_CLOSED_WORDS);
    if (el.stood_down_at !== null) throw new Error(CREW_WORDS.crewGone);
    await assertNoClientInElement(organizationId, el.id);

    const { data, error } = await supabase.rpc('duty_task_element', {
        p_org: organizationId, p_request: requestId, p_element: el.id, p_by: userId,
    });
    if (error) throw taskRefusal(organizationId, requestId, userId, error);
    const added = ((data ?? []) as unknown[]).filter((id): id is number => typeof id === 'number');
    const lead = (await elementLeadUserId(organizationId, el.id)) ?? added[0] ?? null;
    const { moved } = await afterRespondersAdded({ organizationId, requestId, actorId: userId, lead, added, move: true, caution, fn: 'taskElement' });
    await signalDuty(organizationId);
    return { added, moved };
}

/**
 * A member who joins a TASKED crew answers its requests too: for each active request a responder row names this crew
 * on, duty_task_element again (the joiner is the one new row) and the after-add half with no move and no lead claim
 * (the tasking made both). The joiner is the actor, so they are signalled and not told. Called by joinCrew after the
 * move; best-effort and logged (the join already stands).
 */
export async function addJoinerToCrewTaskings(organizationId: string, elementId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('addJoinerToCrewTaskings: organizationId is required');
    try {
        const { data, error } = await supabase.from('service_requests')
            .select('id, responders:request_responders!inner(element_id)')
            .eq('organization_id', organizationId)
            .in('status', [...ACTIVE_REQUEST_STATUSES])
            .in('responders.element_id', [elementId])
            .order('id', { ascending: true })
            .limit(TASKINGS_PER_CREW_CAP);
        handleSupabaseError({ error, message: 'Failed to read the crew taskings' });
        for (const req of (data ?? []) as Array<{ id: string }>) {
            const { data: added, error: rpcErr } = await supabase.rpc('duty_task_element', {
                p_org: organizationId, p_request: req.id, p_element: elementId, p_by: userId,
            });
            if (rpcErr) throw taskRefusal(organizationId, req.id, userId, rpcErr);
            const ids = ((added ?? []) as unknown[]).filter((id): id is number => typeof id === 'number');
            await afterRespondersAdded({ organizationId, requestId: req.id, actorId: userId, lead: null, added: ids, move: false, fn: 'addJoinerToCrewTaskings' });
        }
    } catch (err) {
        log.error('a joiner could not be added to the crew taskings', { organizationId, elementId, err });
    }
}

// ── Assigning an off-duty crew produces a request, not an assignment ──

/**
 * The bell's icon key on an ask row and on the answer the asker gets back. The ask rides
 * the request's own subject (source request / sourceId = the request id) beside the filed
 * triage action, and this word is what keeps the two apart: the action layer's group
 * resolve leaves `crew_ask` rows standing on a non-terminal move (`excludeTypes`) and
 * withdraws them only on a terminal close (`types`) — api/actions/requests.ts names the
 * same word, and tests/requestAsk.test.ts executes both ends over the real spine.
 */
export const CREW_ASK_TYPE = 'crew_ask';
const CREW_ASK_ANSWERED_TYPE = 'crew_ask_answered';
/** What the ask says when the request closed under it (`system:request_closed` on the row). */
const ASK_WITHDRAWN_REASON = 'request_closed';
const ASK_WITHDRAWN = 'This ask was withdrawn.';
const CANNOT_ACCEPT = 'They cannot accept requests.';

/**
 * The viewer's OPEN ask for one request — the row askResponder wrote and nobody has
 * resolved. Scoped by org AND user; explicit columns (`metadata` carries `askedBy`, the
 * dispatcher the answer goes back to). Null when there is none.
 */
async function findOpenCrewAsk(organizationId: string, userId: number, requestId: string): Promise<{ id: number; askedBy: number | null } | null> {
    const { data, error } = await supabase.from('notifications')
        .select('id, metadata')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .eq('source', 'request')
        .eq('source_id', requestId)
        .eq('type', CREW_ASK_TYPE)
        .is('resolved_at', null)
        .limit(1)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the crew ask' });
    if (!data) return null;
    const row = data as { id: number; metadata: unknown };
    const metadata = (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)) ? row.metadata as Record<string, unknown> : {};
    const askedBy = metadata.askedBy;
    return {
        id: row.id,
        askedBy: (typeof askedBy === 'number' && Number.isInteger(askedBy) && askedBy > 0) ? askedBy : null,
    };
}

/**
 * Was this member EVER asked to crew this request — a RESOLVED ask row (withdrawn by a
 * terminal close, or already answered)? Same org + user + subject + type scope as the open
 * read, `id` only. It decides what a join or decline with no open ask is: a plain refusal
 * for a member who was asked, the escalation denial for one who never was.
 */
async function wasCrewAskResolved(organizationId: string, userId: number, requestId: string): Promise<boolean> {
    const { data, error } = await supabase.from('notifications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .eq('source', 'request')
        .eq('source_id', requestId)
        .eq('type', CREW_ASK_TYPE)
        .not('resolved_at', 'is', null)
        .limit(1)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the crew ask' });
    return !!data;
}

/** The denial a self-join without an ask earns — the widening request:join must never become. */
function notAskedDenial(organizationId: string, requestId: string, userId: number): SecurityDenial {
    return new SecurityDenial('You were not asked to crew this request.', {
        auditEvent: 'authz.escalation.denied',
        fields: { organizationId, requestId, userId },
    });
}

/**
 * The refusal for an answer that finds no OPEN ask. An ask that WAS there and is now
 * resolved — withdrawn because the request closed, or already answered — is a plain
 * refusal: the member did nothing wrong, and booking them as `authz.escalation.denied`
 * would be a security-audit false positive against an honest member who was asked. A
 * member who was never asked keeps the denial: a self-join with no ask is the widening.
 */
async function noOpenAskRefusal(organizationId: string, requestId: string, userId: number): Promise<Error> {
    if (await wasCrewAskResolved(organizationId, userId, requestId)) return new Error(ASK_WITHDRAWN);
    return notAskedDenial(organizationId, requestId, userId);
}

/**
 * Resolve the member's OWN ask on the request and nothing else of theirs: scope self AND
 * `types: [crew_ask]`, so their copy of the staff "needs triage" action on the same subject
 * is untouched by an answer to the ask.
 */
async function resolveOwnCrewAsk(organizationId: string, requestId: string, userId: number, resolvedBy: { by: 'user'; userId: number } | { by: 'system'; reason: string }): Promise<void> {
    await resolveNotifications({
        organizationId, source: 'request', sourceId: requestId,
        resolvedBy, scope: 'self', userId, types: [CREW_ASK_TYPE],
    });
}

/**
 * Who can be asked: only a member who can ANSWER. request:join and request:decline_ask sit
 * on request:accept, so an ask written to a row that cannot hold it — a Client, a custom
 * role without it — is a permanent action the member can neither resolve nor delete,
 * linking a record they cannot read.
 *
 * The single-member answer, lib/db/permissionHolders.ts userHoldsPermission — the target's
 * role grants read the way the roster hydrates them (the role id comes off the org-scoped,
 * live user row, so the child read is guarded by its parent), resolved, and tested through
 * the ladder like every gate. The org's system Client role is refused by IDENTITY (its
 * default) — a grant the Roles UI cannot make but a repair could miss never admits one. A
 * departed (soft-deleted) member is refused too: notify() would drop them and report
 * `asked: false`, which the Crew dialog reads as "already asked". A failed read throws
 * (HolderLookupUnavailable), so a blip is never an ask.
 */
async function assertCanAnswerAsk(organizationId: string, memberId: number): Promise<void> {
    if (!(await userHoldsPermission(organizationId, memberId, 'request:accept'))) throw new Error(CANNOT_ACCEPT);
}

/**
 * ONE fyi back to the dispatcher who asked, once the member answered. Generic body — it
 * says an answer came, never who or what the request is; the link does the rest. Skipped
 * when the asker is not a live id or is the answerer themselves. Best-effort: the answer
 * already landed.
 */
async function notifyAsker(organizationId: string, requestId: string, askedBy: number | null, answeredBy: number, body: string): Promise<void> {
    if (askedBy === null || askedBy === answeredBy) return;
    await notify({
        organizationId,
        to: { users: [askedBy] },
        kind: 'fyi',
        category: 'ops_duty',
        source: 'request',
        sourceId: requestId,
        type: CREW_ASK_ANSWERED_TYPE,
        title: 'A crew request was answered',
        body,
        link: requestAddress(requestId),
        metadata: { requestId },
    }).catch((err: unknown) => log.warn('crew ask: answer notice failed', { organizationId, requestId, err }));
}

/**
 * Ask an off-duty member to crew a request (module 01: "assigning an off-duty crew produces
 * a request, not an assignment"). Writes NO responder row — ONE action row in the member's
 * inbox (kind action, subject request/<id>, type crew_ask) that joinRequest / declineAsk
 * resolve, with a GENERIC body: no service type, no location, no client (the egress rule).
 *
 * Refusals, in order: a foreign or missing request (SecurityDenial), a closed row, a
 * member outside the org (SecurityDenial), the asker themselves ("Crew yourself with
 * Accept."), a member who cannot answer ("They cannot accept requests." — no
 * request:accept, the Client role, or departed), a member already on the crew. Idempotent
 * while the ask is OPEN: a second ask writes no second row and reports `asked: false`; once
 * answered (or withdrawn by the request closing) a fresh ask writes a fresh row.
 */
export async function askResponder(requestId: string, memberId: number, userId: number, organizationId?: string): Promise<{ asked: boolean }> {
    if (!organizationId) throw new Error('askResponder: organizationId is required');

    const status = await readStatusInOrg(requestId, organizationId, userId);
    if (!isActiveStatus(status)) throw new Error('This request is closed.');
    await assertMembersInOrg([memberId], organizationId);
    if (memberId === userId) throw new Error('Crew yourself with Accept.');
    await assertCanAnswerAsk(organizationId, memberId);

    const { data: onCrew, error: crewErr } = await supabase.from('request_responders')
        .select('user_id')
        .eq('request_id', requestId)
        .eq('user_id', memberId)
        .maybeSingle();
    handleSupabaseError({ error: crewErr, message: 'Failed to load the crew' });
    if (onCrew) throw new Error('Already on the crew.');

    if (await findOpenCrewAsk(organizationId, memberId, requestId)) return { asked: false };

    const { notificationIds } = await notify({
        organizationId,
        to: { users: [memberId] },
        kind: 'action',
        category: 'ops_duty',
        source: 'request',
        sourceId: requestId,
        type: CREW_ASK_TYPE,
        title: 'You were asked to crew a request',
        body: 'A dispatcher asked you to join the crew. Open it to answer.',
        link: requestAddress(requestId),
        metadata: { requestId, askedBy: userId },
    });
    // Honest flag: `asked` is "an ask row now exists". notify() drops a recipient that is
    // no longer a live member and returns empty on spine migration lag — neither wrote one.
    return { asked: notificationIds.length > 0 };
}

/**
 * The asked member joins the crew — self only, and ONLY with an open ask: a join without
 * one is the widening this action must not become (any request:accept holder attaching
 * themselves to any request), so for a member who was never asked it is a SecurityDenial;
 * for one whose ask was withdrawn or already answered it is the plain "This ask was
 * withdrawn." (noOpenAskRefusal).
 *
 * A FILED / TRIAGED row (nobody has taken it) goes through acceptRequest — the responder,
 * the move to Accepted, the lead claim, the client's notice. A row already Accepted or en
 * route takes the responder the way addResponderToRequest does (an idempotent upsert, the
 * lead claim if none, the two signals, the move decided on the status read after the row:
 * none on a row someone holds), and so does a join whose acceptRequest lost the row in the
 * gap (refused as taken or under way, or its move stood on a crew placed in the gap): two
 * asked members answering together both join. A closed row refuses — and first withdraws
 * the member's own ask as the system's `request_closed`, so a stale ask can never pin a
 * badge. Then the member's own ask resolves (scope self, this type only — the other inboxes
 * and their other action rows were not told) and the asker hears back once. Returns `{
 * moved }` so the action layer resolves the filed owed work for the whole group exactly
 * when the row left "needs triage" (the request:accept rule).
 */
export async function joinRequest(requestId: string, userId: number, organizationId?: string, caution?: RequestCaution): Promise<{ moved: boolean }> {
    if (!organizationId) throw new Error('joinRequest: organizationId is required');

    const ask = await findOpenCrewAsk(organizationId, userId, requestId);
    if (!ask) throw await noOpenAskRefusal(organizationId, requestId, userId);

    const status = await readStatusInOrg(requestId, organizationId, userId);
    if (!isActiveStatus(status)) {
        await resolveOwnCrewAsk(organizationId, requestId, userId, { by: 'system', reason: ASK_WITHDRAWN_REASON });
        throw new Error('This request is closed.');
    }

    // Onto a request someone holds, as addResponderToRequest: the row first, then the move decided on the status read after
    // it (none on a row someone holds; a request taken and then put back because its row failed is accepted by this join
    // rather than left in triage with a crew on it).
    const joinOnto = async (): Promise<boolean> => {
        const { error } = await supabase.from('request_responders').upsert(
            { request_id: requestId, user_id: userId },
            { onConflict: 'request_id,user_id', ignoreDuplicates: true }
        );
        handleSupabaseError({ error, message: 'Failed to join the crew' });
        return (await afterRespondersAdded({ organizationId, requestId, actorId: userId, lead: userId, added: [userId], move: true, caution, fn: 'joinRequest' })).moved;
    };

    let moved: boolean;
    if (!canTransition(status, ServiceRequestStatus.Accepted)) {
        moved = await joinOnto();
    } else {
        try {
            await acceptRequest(requestId, userId, userId, organizationId, caution);
            moved = true;
        } catch (err) {
            // Taken in the gap (another asked member's join, an Accept, a dispatch), or this press's move stood on a crew
            // placed in the gap: the ask is to join the crew, so the join goes onto the request as it stands now.
            if (err instanceof RequestMoveStood ? !err.crewSeen : !isAcceptRefusal(err)) throw err;
            const stood = err instanceof RequestMoveStood ? err : null;
            try {
                const now = await readStatusInOrg(requestId, organizationId, userId);
                if (!isActiveStatus(now)) {
                    await resolveOwnCrewAsk(organizationId, requestId, userId, { by: 'system', reason: ASK_WITHDRAWN_REASON });
                    throw new Error('This request is closed.', { cause: err });
                }
                moved = (await joinOnto()) || stood !== null;
            } catch (joinErr) {
                // A move of this press's that stood is still a move: the action layer resolves the filed work on the mark.
                if (!stood || joinErr instanceof SecurityDenial) throw joinErr;
                // Our own words only: an engine, PostgREST or Node error's message never reaches the member.
                const words = joinErr instanceof Error && !isOpaqueServerError(joinErr) ? joinErr.message : 'Failed to join the crew';
                throw new RequestMoveStood(words, stood.crewSeen, joinErr);
            }
        }
    }

    await resolveOwnCrewAsk(organizationId, requestId, userId, { by: 'user', userId });
    await notifyAsker(organizationId, requestId, ask.askedBy, userId, 'Somebody you asked joined the crew.');
    return { moved };
}

/**
 * The asked member declines. Self only, and only with an open ask (the same refusals as a
 * join without one). The ask resolves (scope self, this type only) and the asker hears back
 * once. Nothing else moves: no responder row, no status, no broadcast on the request, and
 * none of the member's OTHER action rows on it.
 */
export async function declineAsk(requestId: string, userId: number, organizationId?: string): Promise<void> {
    if (!organizationId) throw new Error('declineAsk: organizationId is required');

    const ask = await findOpenCrewAsk(organizationId, userId, requestId);
    if (!ask) throw await noOpenAskRefusal(organizationId, requestId, userId);

    await resolveOwnCrewAsk(organizationId, requestId, userId, { by: 'user', userId });
    await notifyAsker(organizationId, requestId, ask.askedBy, userId, 'Somebody you asked declined.');
}

export async function removeResponderFromRequest(requestId: string, memberId: number, organizationId?: string) {
    if (!organizationId) throw new Error('removeResponderFromRequest: organizationId is required');

    // Verify request belongs to caller's org before touching responders (cross-table gate)
    const { count } = await supabase.from('service_requests').select('id', { count: 'exact', head: true }).eq('id', requestId).eq('organization_id', organizationId);
    if (!count) {
        // No actor id here — this handler is not passed one. The dispatcher's audit
        // enrichment supplies actor/IP/org, so the record is still attributable.
        throw new SecurityDenial('Request not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId, memberId },
        });
    }

    const { data: dropped, error } = await supabase.from('request_responders').delete().eq('request_id', requestId).eq('user_id', memberId).select('user_id');
    handleSupabaseError({ error, message: 'Failed to remove responder' });
    // A member who is not on this crew (never was, or taken off meanwhile) is the one 404: nobody is cut off, nothing is signalled.
    assertWroteRow(dropped, organizationId, { requestId: auditId(requestId), memberId: auditId(memberId) });
    await afterOffCrew(requestId, memberId, organizationId);
}

/** What follows a member's responder row going, whoever took it (a removal, a leave): the net, the lead where it names them, the signals. */
async function afterOffCrew(requestId: string, memberId: number, organizationId: string): Promise<void> {
    // Off the crew is off the request's net, at once.
    signalCutOff(organizationId, memberId, 'responder_removed');
    await supabase.from('service_requests').update({ lead_responder_id: null }).eq('id', requestId).eq('organization_id', organizationId).eq('lead_responder_id', memberId);
    broadcastResponderChange(requestId, memberId, 'unassigned', organizationId);
    await broadcastRequestUpdate(requestId, organizationId);
}

/** Said to somebody leaving a crew they are not on (never were, or taken off meanwhile). */
export const NOT_ON_CREW_WORDS = "You're not on this request's crew.";
const CREW_EMPTY_TYPE = 'crew_empty';

/**
 * request:leave_crew: a responder takes THEMSELVES off an active request. `userId` is the dispatcher's own (no member id is
 * read from the payload), so nobody else can be taken off through it, and no permission is asked for: somebody placed on a
 * crew without request:accept can still leave. The status does not move. A request that closed while they were leaving keeps
 * its crew: their row goes back as it stood and the leave is refused, so a finished job's record is never thinned.
 */
export async function leaveRequestCrew(requestId: string, userId: number, organizationId?: string): Promise<void> {
    if (!organizationId) throw new Error('leaveRequestCrew: organizationId is required');

    // The crew BEFORE any status word (a missing id, another org's and one they do not crew are answered alike).
    await assertRequestCrewOrDispatch(requestId, userId, organizationId, false, NOT_ON_CREW_WORDS);
    if (!isActiveStatus(await readStatusInOrg(requestId, organizationId, userId))) throw new BadRequest(REQUEST_CLOSED_WORDS);

    const { data: dropped, error } = await supabase.from('request_responders').delete()
        .eq('request_id', requestId).eq('user_id', userId)
        .select('request_id, user_id, created_at, element_id, crew_callsign');
    handleSupabaseError({ error, message: 'Failed to leave the crew' });
    if (!dropped || dropped.length === 0) throw new BadRequest(NOT_ON_CREW_WORDS);

    const { data: now, error: nowErr } = await supabase.from('service_requests').select('status, lead_responder_id')
        .eq('id', requestId).eq('organization_id', organizationId).maybeSingle();
    if (!nowErr && now && !isActiveStatus(now.status as ServiceRequestStatus)) {
        const { error: backErr } = await supabase.from('request_responders').upsert(dropped, { onConflict: 'request_id,user_id', ignoreDuplicates: true });
        if (!backErr) {
            // Whoever read the request while the row was out reads it again.
            await broadcastRequestUpdate(requestId, organizationId);
            throw new BadRequest(REQUEST_CLOSED_WORDS);
        }
        // Their row is gone for good: they are off it, and the net and the signals follow as for any leave.
        log.warn('leave crew: the request closed meanwhile and the row could not go back', { organizationId, requestId, code: backErr.code });
    }

    await afterOffCrew(requestId, userId, organizationId);

    // Best-effort from here: the leave has landed. An ask of theirs still open on it is answered by the leave.
    await resolveOwnCrewAsk(organizationId, requestId, userId, { by: 'user', userId })
        .catch((err: unknown) => log.warn('leave crew: their open ask was not resolved', { organizationId, requestId, err }));
    const lead = now?.lead_responder_id ?? null;
    if (nowErr || !now || !isActiveStatus(now.status as ServiceRequestStatus) || (lead !== null && lead !== userId)) return;
    await tellCrewEmpty(organizationId, requestId, userId)
        .catch((err: unknown) => log.warn('leave crew: dispatch was not told the crew is empty', { organizationId, requestId, err }));
}

/**
 * The last of the crew left: ONE fyi to those who hold request:dispatch (off the Client role by the audience's own rule), never
 * the leaver. Generic: no name, no reason, nothing of the request. Only on a count that was read, and read as nobody.
 */
async function tellCrewEmpty(organizationId: string, requestId: string, leaverId: number): Promise<void> {
    const { count, error } = await supabase.from('request_responders').select('user_id', { count: 'exact', head: true }).eq('request_id', requestId);
    if (error || count !== 0) return;
    await notify({
        organizationId,
        to: { permission: 'request:dispatch' },
        excludeUserIds: [leaverId],
        kind: 'fyi',
        category: 'ops_duty',
        source: 'request',
        sourceId: requestId,
        type: CREW_EMPTY_TYPE,
        title: 'A request has nobody on it',
        body: 'Its crew has left. Open it to put somebody on.',
        link: requestAddress(requestId),
        metadata: { requestId },
    });
}

/** The open requests a member moved to the Client role is taken off, a page at a time, at most this many pages. */
const DEMOTE_CREW_PAGE = 100;
const DEMOTE_CREW_PAGES_MAX = 10;

/**
 * A member moved to the Client role (each writer of that move calls it, beside its crew leave or, a departure, its shift end)
 * stops leading and crewing the org's open requests: where they are the lead it is cleared (a compare-and-set on them, so a lead named since stands),
 * and their responder rows on open requests go. So neither the isRequestLead door (api/services.ts; request:add_responder
 * and request:remove_responder are refused to a Client by name as well) nor a crew seat outlives the move. A closed request
 * keeps its record. Every write is org-scoped (request_responders through its parent's in-org read), and the signals are
 * the crew writers' own: request_update for each request touched, responder_change and the cut for each crew left.
 * Best-effort: a failed step is logged by its code alone and the steps after it still run; nothing throws past the org guard.
 */
export async function leaveRequestCrewsOnDemote(organizationId: string, userId: number): Promise<{ leadCleared: string[]; crewLeft: string[] }> {
    if (!organizationId) throw new Error('leaveRequestCrewsOnDemote: organizationId is required');
    const leadCleared: string[] = [];
    const crewLeft: string[] = [];
    if (!Number.isInteger(userId) || userId <= 0) return { leadCleared, crewLeft };
    const open = [...ACTIVE_REQUEST_STATUSES];
    const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

    try {
        const { data, error } = await supabase.from('service_requests')
            .update({ lead_responder_id: null })
            .eq('organization_id', organizationId)
            .eq('lead_responder_id', userId)
            .in('status', open)
            .select('id');
        if (error) log.warn('a member moved to the Client role: their leads could not be cleared', { organizationId, userId, code: error.code });
        else for (const r of (data ?? []) as Array<Pick<Tables<'service_requests'>, 'id'>>) leadCleared.push(String(r.id));
    } catch (err) {
        log.warn('a member moved to the Client role: their leads could not be cleared', { organizationId, userId, code: codeOf(err) });
    }

    try {
        for (let page = 0; page < DEMOTE_CREW_PAGES_MAX; page++) {
            const { data, error } = await supabase.from('service_requests')
                .select('id, responders:request_responders!inner(user_id)')
                .eq('organization_id', organizationId)
                .in('status', open)
                .eq('responders.user_id', userId)
                .order('id', { ascending: true })
                .limit(DEMOTE_CREW_PAGE);
            if (error) {
                log.warn('a member moved to the Client role: their crews could not be read', { organizationId, userId, code: error.code });
                break;
            }
            const ids = [...new Set(((data ?? []) as Array<Pick<Tables<'service_requests'>, 'id'>>).map((r) => String(r.id)))];
            if (ids.length === 0) break;
            const { data: dropped, error: dropErr } = await supabase.from('request_responders')
                .delete()
                .eq('user_id', userId)
                .in('request_id', ids)
                .select('request_id');
            if (dropErr) {
                log.warn('a member moved to the Client role: their crew rows could not be dropped', { organizationId, userId, code: dropErr.code });
                break;
            }
            const gone = [...new Set(((dropped ?? []) as Array<Pick<Tables<'request_responders'>, 'request_id'>>).map((r) => String(r.request_id)))];
            crewLeft.push(...gone.filter((id) => !crewLeft.includes(id)));
            // Nothing dropped from a page that read rows (a race): stop rather than read the same page again.
            if (gone.length === 0 || ids.length < DEMOTE_CREW_PAGE) break;
            // The cap reached on a full page: more may remain. Said, never taken for the whole set.
            if (page === DEMOTE_CREW_PAGES_MAX - 1) {
                log.warn('a member moved to the Client role: their crews were left up to the page cap, more may remain', { organizationId, userId, left: crewLeft.length });
            }
        }
    } catch (err) {
        log.warn('a member moved to the Client role: their crews could not be left', { organizationId, userId, code: codeOf(err) });
    }

    try {
        if (crewLeft.length > 0) {
            // Off the crew is off the request's net, at once.
            signalCutOff(organizationId, userId, 'responder_removed');
            for (const id of crewLeft) broadcastResponderChange(id, userId, 'unassigned', organizationId);
        }
        for (const id of new Set([...leadCleared, ...crewLeft])) await broadcastRequestUpdate(id, organizationId);
    } catch (err) {
        log.warn('a member moved to the Client role: a request signal failed', { organizationId, userId, code: codeOf(err) });
    }
    return { leadCleared, crewLeft };
}

export async function setLeadResponder(requestId: string, memberId: number | undefined, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('setLeadResponder: organizationId is required');
    if (memberId) {
        await assertMembersInOrg([memberId], organizationId);
        await assertNoClientResponders(organizationId, [memberId]);
    }

    const { data: wrote, error } = await supabase.from('service_requests').update({ lead_responder_id: memberId || null })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to set lead responder' });
    // Security stage 1 (LOW 5): a request id that matched no row of this org (another org's, or none) is the one 404, and
    // nobody is told they lead it.
    assertWroteRow(wrote, organizationId, { requestId: typeof requestId === 'string' ? requestId : null });

    // Only notify on assign (never on clear), and skip a self-assignment.
    if (memberId && memberId !== userId) {
        // Subject: the request (ops_duty). FYI.
        await createNotification(organizationId, memberId, {
            type: 'responder',
            title: 'Lead Responder Assigned',
            body: 'You are now the Lead Responder for a service request.',
            link: requestAddress(requestId),
            metadata: { requestId },
            category: 'ops_duty',
            source: 'request',
            sourceId: requestId,
        }).catch(() => { /* best-effort */ });
    }
    await broadcastRequestUpdate(requestId, organizationId);
}

export async function deleteServiceRequest(requestId: string, organizationId?: string) {
    if (!organizationId) throw new Error('deleteServiceRequest: organizationId is required');

    // A fee line on the treasury desk names this request (`request:<id>`, append-only, a written-off one too): the
    // request is never deleted from under it, refused in words (409). Only a request of this org is told so; any other id
    // falls through to the delete's ONE 404. A failed read throws: nothing is deleted on a guess.
    if (await requestFeeLineExists(organizationId, requestId)) {
        const { data: own, error: ownError } = await supabase.from('service_requests').select('id')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: ownError, message: 'Failed to delete request' });
        if (own) {
            throw new RenderableDenial(REQUEST_FEE_KEEPS_REQUEST_WORDS, {
                auditEvent: 'requests.delete.refused', outcome: 'refused', clientCode: 'REQUEST_FEE_ON_DESK', httpStatus: 409,
                fields: { organizationId, requestId: auditId(requestId) },
            });
        }
    }

    // Who reads this request (lib/liveWire.ts REQUEST_ADDRESSED_EVENTS): its requester and crew, read while the row stands and
    // only when an open stream of the org is off the board (none: no read). Never throws; null is "could not tell" (every
    // stream off the board hears the delete naming no request).
    const factsBeforeDelete = liveHub.wantsRequestFacts(organizationId) ? await readRequestFacts(organizationId, requestId) : null;

    // .select('id') so the net below closes only when the delete matched a row IN THIS ORG: a request id
    // that is another org's (or already gone) deletes nothing here, and must never reach that room.
    const { data: deleted, error } = await supabase.from('service_requests').delete()
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete request' });
    // Security stage 1 (LOW 4): a delete that matched no row of this org (another org's id, or none) is the one 404: no
    // success, no owed work resolved, no signal.
    assertWroteRow(deleted, organizationId, { requestId: typeof requestId === 'string' ? requestId : null });

    // A deleted request's net closes as a closed one's does — its leases in this org go and LiveKit drops
    // whoever is still in the room. Only after the org-scoped delete is CONFIRMED to have removed the row;
    // never awaited, and closeNetRoom never throws, so LiveKit never fails the delete.
    void closeNetRoom(organizationId, roomForRequest(String(requestId)));

    // Broadcast delete event so its readers' views update immediately (the board's, the requester's and the crew's).
    broadcastToOrg(organizationId, 'request_delete', { requestId }, { requestFactsBeforeDelete: factsBeforeDelete });
}

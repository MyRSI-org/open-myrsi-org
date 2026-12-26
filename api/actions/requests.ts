
import * as db from '../../lib/db.js';
import * as discord from '../../lib/discord.js';
import { broadcastToOrg } from '../../lib/db/common.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must
// still see the real resolve call.
import { resolveNotifications } from '../../lib/db/notifications.js';
import { ServiceRequestStatus, UrgencyLevel } from '../../types.js';
import type { RequestDoor, ServiceRequest, User } from '../../types.js';
import { BadRequest } from './badRequest.js';
import type { RequestCaution } from '../../lib/db/requestIntel.js';
import { isTerminalStatus } from '../../lib/requestStates.js';
import { log as baseLog } from '../../lib/log.js';
import { startPost } from '../../lib/startedPosts.js';
import type { OperationReader } from '../../lib/operations/projection.js';

const log = baseLog.child({ module: 'actions.requests' });

/**
 * The crew ask's row type — the word lib/db/requests.ts writes (CREW_ASK_TYPE) on the
 * request's own subject beside the filed triage action. Named here, not imported, so a
 * test that mocks the barrel still sees the real resolve calls; tests/requestAsk.test.ts
 * executes both ends over the real spine, so the two words cannot drift unseen.
 */
const CREW_ASK_TYPE = 'crew_ask';
/** The resolver an ask reads when the request closed under it (`system:request_closed`). */
const ASK_WITHDRAWN_REASON = 'request_closed';

/**
 * Mission completion report produced by CompleteRequestModal and consumed by
 * db.completeRequest / db.updateRequestStatus. Fields are read off-shape, so
 * everything is optional.
 */
interface RequestReport {
    notes?: string;
    uecEarned?: number;
    medigelConsumed?: number;
    clientReputationChange?: number;
    outcome?: string;
    /** An Aborted completion is a stand-down and carries its reason. */
    reason?: string;
}

/**
 * What the Discord "new request" embed is allowed to know (v16 Discord egress
 * rule: generic with a deep link). The ref, the service type and the urgency —
 * never the client's name or handle, the location, the threat, or a word of
 * what they wrote. All of that is request content the permission-gated detail
 * read holds; the deep link takes a member there.
 */
interface DiscordRequestPayload {
    id: string;
    organizationId: string;
    serviceType?: string;
    urgency?: string;
}

/** The 1c address of a request — the same string lib/db/requests.ts writes on the notice row. */
const requestAddress = (requestId: string): string => `?view=request-detail&request=${requestId}`;

/**
 * What every action that can move a request into Accepted or Refused hands the status writer (lib/db/requestIntel.ts):
 * the acting member as the dispatcher resolved them (payload.user, injected, never the client's) and the request rail's
 * reason (`riskReason`, CLIENT-SUPPLIED free text, never an actor-identity field). The writer files a decision record
 * only when the actor's own caution check reads WATCH or worse, and never refuses a move.
 */
interface CautionFields {
    user?: RequestCaution['actor'];
    riskReason?: unknown;
}
const cautionOf = (p: CautionFields): RequestCaution => ({ actor: p.user, riskReason: p.riskReason });

interface CreateRequestPayload {
    newRequest: Partial<ServiceRequest>;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (PAYLOAD INJECTION), never client-supplied. Read
    // only to tell which DOOR the request came through.
    user?: { roleId?: number | null; permissions?: string[] };
    /**
     * The arrival door the client home stashed when the visitor signed in from the org's
     * public page (`public_page`) or arrived on its address from the directory
     * (`directory`). CLIENT-SUPPLIED and honoured only as one of those two words, only for a
     * Client caller — attribution, never authorization; anything else is the caller's rule.
     */
    door?: unknown;
}

/** The two doors a client may NAME on filing; the other two are the server's own. */
const PUBLIC_REQUEST_DOORS: readonly RequestDoor[] = ['public_page', 'directory'];

const publicDoorOf = (raw: unknown): RequestDoor | null =>
    typeof raw === 'string' && (PUBLIC_REQUEST_DOORS as readonly string[]).includes(raw) ? raw as RequestDoor : null;

interface TriageRequestPayload {
    requestId: string;
    notes?: string;
    urgency?: UrgencyLevel;
    userId: number;
    organizationId: string;
}

interface AdminAcceptRequestPayload extends CautionFields {
    requestId: string;
    leadResponderId: number;
    notes: string;
    urgency?: UrgencyLevel;
    userId: number;
    organizationId: string;
}

interface AcceptRequestPayload extends CautionFields {
    requestId: string;
    memberId: number;
    userId: number;
    organizationId: string;
}

interface StartRequestPayload {
    requestId: string;
    userId: number;
    organizationId: string;
    user?: User;
}

interface CompleteRequestPayload {
    requestId: string;
    report: RequestReport;
    userId: number;
    organizationId: string;
    user?: { permissions?: string[] };
}

/**
 * Dispatch-tier override: may close out a request they are not a responder on.
 *
 * Permission-derived ONLY. The Admin role genuinely holds request:dispatch (it is
 * in GLOBAL_PERMISSIONS and seedNewOrganization / repairDatabase assign Admin the
 * entire permissions table), and Dispatcher holds it via
 * DISPATCHER_DEFAULT_PERMS, so no real tier loses the override.
 */
function canDispatchRequests(user?: { permissions?: string[] }): boolean {
    return !!user?.permissions?.includes('request:dispatch');
}

interface CancelRequestPayload {
    requestId: string;
    userId: number;
    organizationId: string;
    // Carries the dispatch-tier override, exactly as CompleteRequestPayload does.
    // Injected by the dispatcher, not client-supplied.
    user?: { permissions?: string[] };
    // A stand-down ALWAYS carries a reason shown to the client. Dispatch
    // supplies it; the client's own cancel passes none and the db layer writes
    // the fixed CLIENT_STAND_DOWN_REASON.
    reason?: string;
}

interface RateRequestPayload {
    requestId: string;
    rating: number;
    feedback: string;
    userId: number;
    organizationId: string;
}

interface AddNotePayload {
    requestId: string;
    note: string;
    userId: number;
    organizationId: string;
    // A mission-log entry is internal unless the author marks it "to the
    // client" — that is the ONLY way free text reaches the client's thread.
    toClient?: boolean;
}

interface UpdateStatusPayload extends CautionFields {
    requestId: string;
    status: string;
    notes?: string;
    report?: RequestReport;
    userId: number;
    organizationId: string;
    // Required by the db layer when `status` is a stand-down (needsReason —
    // lib/requestStates.ts); stored on the row, shown to the client.
    reason?: string;
}

interface AttachOperationPayload {
    requestId: string;
    // A request ATTACHES to an operation (a link), never becomes one. null
    // detaches. The db layer asserts the op is in the caller's org.
    operationId: string | null;
    userId: number;
    organizationId: string;
    /** The dispatcher's member: the operation must be one they may see. */
    user?: OperationReader | null;
}

interface ClientNotePayload {
    requestId: string;
    note: string;
    userId: number;
    organizationId: string;
}

interface DismissRatingPayload {
    requestId: string;
    userId: number;
    organizationId: string;
}

interface DispatchMembersPayload extends CautionFields {
    requestId: string;
    memberIds: number[];
    userId: number;
    organizationId: string;
}

interface ResponderPayload extends CautionFields {
    requestId: string;
    memberId: number;
    userId: number;
    organizationId: string;
}

/** The element (a solo or a crew) from the wire, asserted in-org by the db layer before it is read through. */
interface TaskElementPayload extends CautionFields {
    requestId: string;
    elementId?: unknown;
    userId: number;
    organizationId: string;
}

/** Both ids from the wire, checked by the db layer before anything is written. */

interface SetLeadPayload {
    requestId: string;
    memberId?: number;
    userId: number;
    organizationId: string;
}

/** The ask. memberId is the off-duty member asked; userId is the asking dispatcher (forced). */
interface AskResponderPayload {
    requestId: string;
    memberId: number;
    userId: number;
    organizationId: string;
}

/** The asked member's answer; self only (userId is dispatcher-forced; the db layer finds THEIR open ask). */
interface AskAnswerPayload extends CautionFields {
    requestId: string;
    userId: number;
    organizationId: string;
}

interface PartyMemberPayload {
    requestId: string;
    handle: unknown;
    organizationId: string;
}

interface RefuseRequestPayload extends CautionFields {
    requestId: string;
    notes?: string;
    // Refused is a stand-down, so it needs a reason. The refuse modal has
    // always sent its text as `notes`; a caller may name it `reason` instead.
    reason?: string;
    userId: number;
    organizationId: string;
}

interface DeleteRequestPayload {
    requestId: string;
    userId: number;
    organizationId: string;
}

/**
 * Triage IS owed work. createServiceRequest / createAdHocServiceRequest
 * (lib/db/requests.ts) write the `request.filed` notice as an ACTION row on the
 * subject request:<id>; this is its resolve path, and the two are one change — an
 * action nobody resolves is a permanent badge item the member cannot delete. EVERY
 * handler that takes the request out of "needs triage" calls it after the db write
 * reported success: triage, either accept, dispatch, refuse, cancel, complete, an
 * arbitrary transition, and delete (a deleted request must not keep owing work).
 * Resolving a subject with no open rows is a no-op, so the callers resolve
 * unconditionally rather than re-reading the previous status.
 *
 * The crew ask (lib/db/requests.ts askResponder) rides the SAME subject, and it has
 * its own lifecycle: an open ask survives every NON-terminal move (a triage or
 * re-triage, another member's accept, a dispatch, an add_responder, another asked
 * member's join — the asked member still has an answer to give) and is withdrawn ONLY
 * by a terminal close (cancel, refuse, delete, complete / abort, a transition to a
 * terminal status), as the system's `request_closed`. So the group resolve is
 * type-aware: the member's work first (`excludeTypes: [crew_ask]` — the filed action
 * and anything else on the subject), then, for a terminal caller, the asks (`types:
 * [crew_ask]`, `system:request_closed`). The member's own answer resolves only their
 * own ask, inside joinRequest / declineAsk.
 *
 * Awaited so the badge is right by the time the response lands, but a resolve
 * failure never fails the mutation — the request already moved.
 */
async function resolveRequestWork(organizationId: string, requestId: string, userId: number, opts?: { terminal?: boolean }): Promise<void> {
    await resolveNotifications({
        organizationId, source: 'request', sourceId: requestId,
        resolvedBy: { by: 'user', userId }, scope: 'group', excludeTypes: [CREW_ASK_TYPE],
    }).catch((err: unknown) => log.warn('request resolve failed', { organizationId, requestId, err }));
    if (opts?.terminal !== true) return;
    await resolveNotifications({
        organizationId, source: 'request', sourceId: requestId,
        resolvedBy: { by: 'system', reason: ASK_WITHDRAWN_REASON }, scope: 'group', types: [CREW_ASK_TYPE],
    }).catch((err: unknown) => log.warn('request ask withdrawal failed', { organizationId, requestId, err }));
}

/**
 * The request moved although the caller's own part failed (lib/db/requests.ts RequestMoveStood, read by its `requestMoved`
 * mark): an Accept whose responder row failed while a crew a dispatcher placed in the gap stood. The move took the request out
 * of "needs triage", so its owed work resolves as for any landed move, and the refusal is still thrown.
 */
const movedAnyway = (err: unknown): boolean =>
    typeof err === 'object' && err !== null && (err as { requestMoved?: unknown }).requestMoved === true;

/** What a filing with no urgency, or a word outside the four, is told (the database would refuse it as a 500). */
export const URGENCY_REQUIRED_WORDS = 'Choose how urgent this is: Low, Medium, High or Critical.';
const URGENCY_LEVELS: ReadonlySet<string> = new Set<string>(Object.values(UrgencyLevel));

/** Both filing doors, before any read or the filing lease: the urgency is one of UrgencyLevel's four words, or the filing is refused in words. */
function assertUrgencyNamed(newRequest: unknown): void {
    const urgency = newRequest !== null && typeof newRequest === 'object' ? (newRequest as { urgency?: unknown }).urgency : undefined;
    if (typeof urgency !== 'string' || !URGENCY_LEVELS.has(urgency)) throw new BadRequest(URGENCY_REQUIRED_WORDS);
}

/** The terminal callers pass this: a closed request owes nobody anything, asks included. */
const TERMINAL = { terminal: true } as const;

/**
 * The absolute deep link for a Discord embed: the org's tenant origin + the
 * request's 1c address. Falls back to the bare address when no origin resolves —
 * a link that opens nothing is still better than a body that says everything.
 */
async function requestDeepLink(organizationId: string, requestId: string): Promise<string> {
    const address = requestAddress(requestId);
    try {
        const origin = await db.getOrgTenantUrl(organizationId);
        return origin ? `${origin.replace(/\/$/, '')}/${address}` : address;
    } catch (err) {
        log.warn('discord deep link: tenant origin unavailable, using the relative address', { organizationId, requestId, err });
        return address;
    }
}

/**
 * What the new-request post reads of the org's settings: the org-wide channel off discordConfig, the name and icon off
 * brandingConfig (`{ name: 'Organization', iconUrl: '' }` when the org has no brandingConfig row). The three fields alone, each by
 * `->` so it keeps its JSON type, never the rest of either blob; both rows answer all three and each is taken off its own row. A
 * read that fails is no channel, as it was.
 */
export async function readNewRequestPostSettings(organizationId: string): Promise<{ globalChannelId: string | null | undefined; branding: { name?: string | null; iconUrl?: string | null } }> {
    const { data: settingsData } = await db.supabase.from('settings')
        .select('key, newRequestChannelId:value->newRequestChannelId, name:value->name, iconUrl:value->iconUrl')
        .eq('organization_id', organizationId).in('key', ['discordConfig', 'brandingConfig']);
    type PostSettingsRow = { key: string; newRequestChannelId?: string | null; name?: string | null; iconUrl?: string | null };
    const settings = ((settingsData ?? []) as PostSettingsRow[]).reduce<Record<string, PostSettingsRow>>((acc, curr) => ({ ...acc, [curr.key]: curr }), {});
    const brandingRow = settings.brandingConfig;
    return {
        globalChannelId: settings.discordConfig?.newRequestChannelId,
        branding: brandingRow ? { name: brandingRow.name, iconUrl: brandingRow.iconUrl } : { name: 'Organization', iconUrl: '' },
    };
}

/**
 * Sends a notification embed to the configured Discord channel for new requests.
 *
 * GENERIC WITH A DEEP LINK (the v16 Discord egress rule). The embed now carries
 * the ref, the service type, the urgency and a link; the member follows the
 * link into the permission-gated detail read for the rest.
 */
async function notifyDiscordNewRequest(request: DiscordRequestPayload) {
    try {
        if (!request.organizationId) {
            log.warn('discord request notification skipped: no organizationId on request');
            return;
        }

        const { globalChannelId, branding } = await readNewRequestPostSettings(request.organizationId);

        // Per-service-type override: route this notification to the channel
        // configured for the matching service_types row. Unset → fall back to
        // the global default. Lookup is best-effort; on failure (column
        // missing pre-migration, or row not found) we silently continue.
        let perTypeChannelId: string | null = null;
        try {
            const serviceTypeName = request.serviceType;
            if (serviceTypeName) {
                const { data: typeRow, error: typeErr } = await db.supabase
                    .from('service_types')
                    .select('discord_channel_id')
                    .eq('organization_id', request.organizationId)
                    .eq('name', serviceTypeName)
                    .maybeSingle();
                if (!typeErr && typeRow?.discord_channel_id) {
                    perTypeChannelId = typeRow.discord_channel_id;
                }
            }
        } catch (lookupErr) {
            log.warn('discord per-type channel lookup failed; falling back to global', { err: lookupErr });
        }

        const channelId = perTypeChannelId || globalChannelId;
        if (!channelId) {
            log.info('discord no channel configured for org', { organizationId: request.organizationId });
            return;
        }
        const routedVia = perTypeChannelId ? 'per-type' : 'global';
        log.info('discord sending new request notification', { routedVia, organizationId: request.organizationId });

        // Ensure no field value is empty/null and respect Discord's 1024-char field value limit
        const safeValue = (val: unknown, fallback: string = 'N/A', maxLength: number = 1024) => {
            if (val === null || val === undefined) return fallback;
            const str = String(val).trim();
            if (str.length === 0) return fallback;
            return str.length > maxLength ? str.substring(0, maxLength - 3) + '...' : str;
        };

        const serviceType = safeValue(request.serviceType, 'Service');
        const urgency = safeValue(request.urgency, 'Normal');
        const link = await requestDeepLink(request.organizationId, request.id);

        const embed = {
            title: 'New service request',
            color: 0x38bdf8, // Sky Blue
            fields: [
                { name: 'Ref', value: safeValue(request.id), inline: true },
                { name: 'Service', value: serviceType, inline: true },
                { name: 'Urgency', value: urgency, inline: true },
                { name: 'Link', value: link },
            ],
            timestamp: new Date().toISOString(),
            footer: {
                text: `${branding.name || 'Organization'} Ops Terminal`,
                ...(branding.iconUrl && branding.iconUrl.startsWith('http') ? { icon_url: branding.iconUrl } : {})
            }
        };

        await discord.sendDiscordChannelMessage(channelId, { embeds: [embed] }, request.organizationId);
    } catch (err) {
        log.error('discord notification failed', { err });
    }
}

/**
 * The post, started and not waited for: the request is filed and on the board already, nothing reads the post's answer,
 * and Discord may take ten seconds to give one. Its own failure is logged once, inside.
 */
function postNewRequestToDiscord(request: DiscordRequestPayload): void {
    startPost('new request', notifyDiscordNewRequest(request));
}

export const requestActions = {
    'request:create': async ({ newRequest, userId, user, organizationId, door: claimedDoor }: CreateRequestPayload) => {
        // One request object, four doors — the door is stored on the row.
        // request:create is both the Client's own form (`client_home`) and a staff
        // member raising one for themselves (`logged_by_member`); the discriminator
        // is the system Client ROLE (isClientCaller), never a role name or a
        // permission a Roles-UI edit could hand out. The ad-hoc door is its own
        // action below. A CLIENT caller may name one of the two public doors
        // (`public_page` / `directory` — the arrival door the client home stashed at
        // sign-in); any other word, or no word, is `client_home`. The member-logged
        // path never reads the claim.
        assertUrgencyNamed(newRequest);
        const door: RequestDoor = (await db.isClientCaller(organizationId, user))
            ? (publicDoorOf(claimedDoor) ?? 'client_home')
            : 'logged_by_member';
        const request = await db.createServiceRequest(newRequest, userId, organizationId, door);

        // The request's id alone, to the staff streams: the board's tabs read the request back through their own gated read;
        // no Client stream hears another member's request raised.
        broadcastToOrg(organizationId, 'new_request', { id: request.id });

        // The embed is generic (ref / service / urgency / deep link) — nothing the
        // client typed and not their name, so no roster read is needed here.
        postNewRequestToDiscord({ id: request.id, organizationId, serviceType: request.serviceType, urgency: request.urgency });
        return request;
    },
    'request:create_adhoc': async ({ newRequest, userId, organizationId }: CreateRequestPayload) => {
        assertUrgencyNamed(newRequest);
        const request = await db.createAdHocServiceRequest(newRequest, userId, organizationId, 'logged_by_member');

        // The id alone (see request:create above).
        broadcastToOrg(organizationId, 'new_request', { id: request.id });

        postNewRequestToDiscord({ id: request.id, organizationId, serviceType: request.serviceType, urgency: request.urgency });
        return request;
    },
    // Every handler below that takes a request out of "needs triage" resolves the
    // filed ACTION after the db write reported success (resolveRequestWork). The
    // db functions throw on refusal, so reaching the resolve means the row moved;
    // an explicit `false` (a status-guarded UPDATE that matched nothing) is the one
    // non-throwing "nothing was done" and is honoured the same way.
    'request:triage': async ({ requestId, notes, urgency, userId, organizationId }: TriageRequestPayload) => {
        const ok: unknown = await db.updateRequestStatus(requestId, ServiceRequestStatus.Triaged, userId, notes, undefined, urgency ? { urgency } : undefined, organizationId);
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId);
        return ok;
    },
    'request:admin_accept': async (p: AdminAcceptRequestPayload) => {
        const { requestId, leadResponderId, notes, urgency, userId, organizationId } = p;
        const ok: unknown = await db.adminAcceptAndAssignRequest(requestId, leadResponderId, userId, notes, urgency, organizationId, cautionOf(p));
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId);
        return ok;
    },
    // memberId is FORCED to the caller. It is a target-identity field the
    // dispatcher does not force, and passing it through let any holder of
    // request:accept (a Member default) attach an arbitrary in-org user —
    // including Clients and Admins — as a responder on any request, firing a
    // notification and push at them. That is request:manage_responders, which is
    // Dispatcher-only. All three UI call sites already send currentUser.id, so
    // this is behaviour-preserving; use request:add_responder to assign others.
    'request:accept': async (p: AcceptRequestPayload) => {
        const { requestId, userId, organizationId } = p;
        let ok: unknown;
        try {
            ok = await db.acceptRequest(requestId, userId, userId, organizationId, cautionOf(p));
        } catch (err) {
            if (movedAnyway(err)) await resolveRequestWork(organizationId, requestId, userId);
            throw err;
        }
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId);
        return ok;
    },
    // The movement row says "En route" by itself; the old 'Mission started.' note would now be a
    // second, hidden row saying the same thing. The crew's act (a responder or the lead), or the
    // dispatch override, as completing is.
    'request:start': ({ requestId, userId, organizationId, user }: StartRequestPayload) =>
        db.startRequest(requestId, userId, organizationId, canDispatchRequests(user)),
    // A completed (or aborted) request owes nobody anything; the filed work resolves and every open crew ask is withdrawn. A
    // completion whose reputation hold was busy after the row moved (RequestMoveStood, `requestMoved`) closed the request all
    // the same: its owed work and its asks resolve as for a landed completion, and the refusal is still thrown.
    'request:complete': async ({ requestId, report, userId, user, organizationId }: CompleteRequestPayload) => {
        let ok: unknown;
        try {
            ok = await db.completeRequest(requestId, report, userId, organizationId, canDispatchRequests(user));
        } catch (err) {
            if (movedAnyway(err)) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
            throw err;
        }
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
        return ok;
    },
    // Dispatch's stand-down carries the caller's reason; the client's own cancel
    // passes none (the db layer writes the fixed CLIENT_STAND_DOWN_REASON). Keyed
    // on the dispatch override, not on who typed a reason — a Member with
    // request:cancel cancelling their own request is the client here.
    'request:cancel': async ({ requestId, userId, organizationId, user, reason }: CancelRequestPayload) => {
        const canDispatch = canDispatchRequests(user);
        const ok: unknown = await db.cancelServiceRequest(requestId, userId, organizationId, canDispatch, canDispatch ? reason : undefined);
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
        return ok;
    },
    'request:rate': ({ requestId, rating, feedback, userId, organizationId }: RateRequestPayload) => db.rateRequest(requestId, rating, feedback, userId, organizationId),
    // Internal unless marked "to the client" — the flag is the author's explicit
    // choice, default off, and it is a boolean or nothing (no truthy strings).
    'request:add_note': ({ requestId, note, toClient, userId, organizationId }: AddNotePayload) => db.addRequestNote(requestId, note, userId, organizationId, toClient === true),
    // A responder's own entry (or the lead's), while the request is active: the db layer asserts the crew. Internal unless they
    // say otherwise, the same boolean rule.
    'request:crew_note': ({ requestId, note, toClient, userId, organizationId }: AddNotePayload) => db.addCrewNote(requestId, note, userId, organizationId, toClient === true),
    // The arbitrary transition. The db layer holds the ladder (allowedTransitions)
    // and the reason rule; this handler only threads the reason through and
    // resolves the filed action — unconditionally, because a move OUT of Submitted
    // is the only one that can have an open row and resolving a subject with none
    // is a no-op (cheaper than re-reading the previous status here). The asks are
    // withdrawn only when the NEW status is terminal — the db layer has already refused
    // a word outside the ladder by the time this reads it.
    'request:update_status': async (p: UpdateStatusPayload) => {
        const { requestId, status, notes, report, reason, userId, organizationId } = p;
        const ok: unknown = await db.updateRequestStatus(requestId, status, userId, notes, report, undefined, organizationId, reason, cautionOf(p));
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, { terminal: isTerminalStatus(status as ServiceRequestStatus) });
        return ok;
    },
    // A crew on the row is the acceptance (dispatchMembers moves a FILED/TRIAGED row to
    // Accepted), so the filed action is earned here; a pure clear (an empty set) takes
    // nothing out of "needs triage" and resolves nothing.
    'request:dispatch_members': async (p: DispatchMembersPayload) => {
        const { requestId, memberIds, userId, organizationId } = p;
        const ok: unknown = await db.dispatchMembers(requestId, memberIds, userId, organizationId, cautionOf(p));
        if (ok !== false && Array.isArray(memberIds) && memberIds.length > 0) await resolveRequestWork(organizationId, requestId, userId);
        return ok;
    },
    // A crew placed on a FILED / TRIAGED row IS the acceptance (the dispatch_members
    // rule, one responder at a time), so the filed action is earned exactly when the db
    // layer reports the row moved; an add onto a row already taken resolves nothing.
    'request:add_responder': async (p: ResponderPayload) => {
        const { requestId, memberId, userId, organizationId } = p;
        const result = await db.addResponderToRequest(requestId, memberId, userId, organizationId, cautionOf(p));
        if (result?.moved) await resolveRequestWork(organizationId, requestId, userId);
        return result;
    },
    'request:remove_responder': ({ requestId, memberId, organizationId }: ResponderPayload) => db.removeResponderFromRequest(requestId, memberId, organizationId),
    // Self only: the member is the dispatcher-forced userId, and a member id in the payload is never read.
    'request:leave_crew': ({ requestId, userId, organizationId }: AskAnswerPayload) => db.leaveRequestCrew(requestId, userId, organizationId),
    // Tasking an element (a solo or a crew, one write). The add_responder rule: the filed owed work is earned
    // exactly when the db layer reports the row moved. Both ids are asserted in-org there.
    'request:task_element': async (p: TaskElementPayload) => {
        const { requestId, elementId, userId, organizationId } = p;
        const result = await db.taskElement(requestId, elementId, userId, organizationId, cautionOf(p));
        if (result?.moved) await resolveRequestWork(organizationId, requestId, userId);
        return result;
    },
    // An off-duty member is ASKED, never assigned: one action row in their inbox and no
    // responder row (db.askResponder). The perm is the crew-management one; the lead
    // bypass in api/services.ts covers add/remove ONLY and is not widened.
    'request:ask_responder': ({ requestId, memberId, userId, organizationId }: AskResponderPayload) =>
        db.askResponder(requestId, memberId, userId, organizationId),
    // The answer, self only. A join onto a row nobody had taken is an acceptance (the
    // request:accept rule): the filed owed work resolves for the whole group when the db
    // layer reports the move. The member's own ask resolves inside the db layer either way.
    'request:join': async (p: AskAnswerPayload) => {
        const { requestId, userId, organizationId } = p;
        let result: Awaited<ReturnType<typeof db.joinRequest>>;
        try {
            result = await db.joinRequest(requestId, userId, organizationId, cautionOf(p));
        } catch (err) {
            if (movedAnyway(err)) await resolveRequestWork(organizationId, requestId, userId);
            throw err;
        }
        if (result?.moved) await resolveRequestWork(organizationId, requestId, userId);
        return result;
    },
    'request:decline_ask': ({ requestId, userId, organizationId }: AskAnswerPayload) =>
        db.declineAsk(requestId, userId, organizationId),
    'request:set_lead': ({ requestId, memberId, userId, organizationId }: SetLeadPayload) => db.setLeadResponder(requestId, memberId, userId, organizationId),
    'request:add_party_member': ({ requestId, handle, organizationId }: PartyMemberPayload) => db.addRequestPartyMember(requestId, handle, organizationId),
    'request:remove_party_member': ({ requestId, handle, organizationId }: PartyMemberPayload) => db.removeRequestPartyMember(requestId, handle, organizationId),
    // The link, never a copy. operationId is a client-supplied FK value the
    // dispatcher does not force; db.attachOperation asserts it is in the caller's
    // org (host org only — never an allied joint op) before it is persisted.
    'request:attach_operation': ({ requestId, operationId, organizationId, user }: AttachOperationPayload) =>
        db.attachOperation(requestId, operationId ?? null, organizationId, user ?? null),
    // The client's "Tell the crew something…" — owner asserted in the db layer
    // (client_id === the dispatcher-forced userId), active statuses only, and
    // written client-visible because the client wrote it.
    'request:client_note': ({ requestId, note, userId, organizationId }: ClientNotePayload) =>
        db.addClientNote(requestId, note, userId, organizationId),
    // One rating ask, dismissible, gone for good on that request — a SERVER flag
    // (rating_dismissed_at), self-only: the db layer asserts the caller owns it.
    'request:dismiss_rating': ({ requestId, userId, organizationId }: DismissRatingPayload) =>
        db.dismissRatingAsk(requestId, userId, organizationId),
    // A refusal is a stand-down: the text the refuser typed is the reason the db layer
    // stores and shows the client. The reason is the stand-down's; `notes` is an internal
    // note beside it. A caller that sent only `notes` (the pre-v16 shape) meant the reason —
    // it is read as one and NOT also written as a note, or the same words would sit twice.
    'request:refuse': async (p: RefuseRequestPayload) => {
        const { requestId, notes, reason, userId, organizationId } = p;
        const ok: unknown = await db.updateRequestStatus(requestId, ServiceRequestStatus.Refused, userId, reason !== undefined ? notes : undefined, undefined, undefined, organizationId, reason ?? notes, cautionOf(p));
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
        return ok;
    },
    // A deleted request must not keep owing work — resolve on delete too.
    'request:delete': async ({ requestId, userId, organizationId }: DeleteRequestPayload) => {
        const ok: unknown = await db.deleteServiceRequest(requestId, organizationId);
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
        return ok;
    },
    'admin:delete_request': async ({ requestId, userId, organizationId }: DeleteRequestPayload) => {
        const ok: unknown = await db.deleteServiceRequest(requestId, organizationId);
        if (ok !== false) await resolveRequestWork(organizationId, requestId, userId, TERMINAL);
        return ok;
    },
};

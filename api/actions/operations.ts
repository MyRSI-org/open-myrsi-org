
import * as db from '../../lib/db.js';
import { toOperationBoardElement } from '../../lib/db/mappers.js';
import { aiSummaryLimiter } from '../../lib/authRateLimit.js';
import { minutesOf } from '../../lib/guessBound.js';
import { PIN_MAX_MISSES, pinGuesses, pinGuessKey, pinLockedWords } from '../../lib/opPinGuesses.js';
import { joinCodeProblem } from '../../lib/operations/joinCode.js';
import {
    createGuildScheduledEvent,
    deleteGuildScheduledEvent,
    updateGuildScheduledEvent,
    listGuildChannels,
    readOpenGuildChannels,
    GUILD_SIGHT_UNREAD_WORDS,
    postOperationAnnouncementEmbed,
    editOperationAnnouncementEmbed,
    deleteDiscordChannelMessage,
    type OperationAnnouncementEmbedInput,
} from '../../lib/discord.js';
import { log as baseLog } from '../../lib/log.js';
import { RenderableDenial, SecurityDenial, refusedDenial, callerWordsOf } from '../../lib/errors.js';
import {
    assertAllyOwnTarget, assertClassAdmits, loadOpForWrite, lockDateWords, memberOrgOf, memberSeesOperation, readOpGuardRow, type OpGuardViewer, type OpWriteContext, type SeeingOp,
} from '../../lib/db/opPhase.js';
import * as seats from '../../lib/db/opSeats.js';
import { clearIntent } from '../../lib/db/opIntents.js';
import * as debrief from '../../lib/db/opDebrief.js';
import { textForOutsiders } from '../../lib/wiki/textTokens.js';
import * as eligible from '../../lib/db/opEligible.js';
import { seatHoldingsOf, seatSortiesOf } from '../../lib/db/opSorties.js';
import { withoutSeatCertificates } from '../../lib/operations/seatCertificate.js';
import { dropNomination, issueOperationAwards, nominateAward, readOperationAwards, type IssueAwardsInput } from '../../lib/db/opAwards.js';
import {
    clearDetachedStamp, makeSeries, stampDetachedOnOrderEdit, stopSeries, updateSeries, type MakeSeriesInput, type UpdateSeriesInput,
} from '../../lib/db/opSeries.js';
import { SERIES_WORDS } from '../../lib/opSeries.js';
import { fillSeriesSoon } from '../../lib/db/sweeps/operationSeriesFill.js';
import { takeBackOperationMirror } from '../../lib/db/sweeps/commsLogMirror.js';
import { takeBackStartNotice } from '../../lib/db/opStartNotice.js';
import { permissionSatisfied } from '../../lib/permissionImplications.js';
import { guestIdsForReader, guestKeysInAnswer, tellGuestSeatTaken, withGuestTargets } from '../../lib/db/opGuests.js';
import { isPersonId } from '../../lib/operations/guestProjection.js';
import { BadRequest } from './badRequest.js';
import { normaliseDiscordSnowflake } from '../../lib/discordConfigKeys.js';
import { OP_CHANNEL_WORDS, dropOpChannelBeforeRun, dropOpChannelForPin, makeOpChannel, opChannelIdForEmbed, opChannelMakeable, opChannelName, opChannelUnchecked, readOpChannel, readOpChannelRow, removeOpChannel, renameOpChannel, type OpChannelRow } from '../../lib/commsBot/opChannels.js';
import type { OpDiscordChannelMade, OpDiscordChannelRead, OpDiscordChannelRemoved } from '../../lib/commsBot/shapes.js';
import { grantingPolicyMemo } from '../../lib/db/officeGrants.js';
import { assertRunGrantable, listRunDeputies, runGrantDenial, RUN_GRANT_WORDS } from '../../lib/db/opGrants.js';
import {
    OPERATION_LIVE_STATUSES, OPERATION_PHASE_WORDS, OPERATION_TEXT_LIMITS, debriefLockedWords, updateClassOf, type OperationActionClass, type OperationTransition,
} from '../../lib/operations/phase.js';
import { isOperationStub } from '../../lib/operations/projection.js';
import { OperationStatus } from '../../types.js';
import type {
    HydratedOperation,
    OperationPayoutMode,
    OperationTemplatePayload,
    User,
} from '../../types.js';

const log = baseLog.child({ module: 'actions.operations' });

// --- Payload shapes ---
// Every mutation payload carries the actor's organizationId + userId + user (injected server-side in
// api/services.ts: the dispatcher forces all three, so none of them is ever the client's). Numeric ids
// are numbers; operation ids are string UUIDs. The colocated interfaces narrow each handler's `payload`
// from the dispatcher's `(payload: any)`.

// Subset of the local Supabase error shape this file inspects.
interface SupabaseLikeError {
    code?: string;
    message?: string;
    hint?: string;
    details?: string;
}

// Row shape pulled by buildAnnouncementEmbedInput's `operations` select.
interface OperationEmbedRow {
    id: string;
    name: string;
    description: string | null;
    type: string;
    scheduled_start: string | null;
    scheduled_end: string | null;
    clearance_level: number | null;
    is_special: boolean | null;
    unit_id: number | null;
    location_id: number | null;
    location_text?: string | null;
}

// Branding settings blob the embed pulls name + iconUrl off.
interface BrandingConfig {
    name?: string;
    iconUrl?: string;
}

// Free-form sub-resource payload (phases/schedule/tasks/nodes/board/logistics).
interface SubResourceData {
    status?: string;
    [key: string]: unknown;
}

/** Every op-scoped payload: the operation, and the dispatcher's own caller. */
interface OpPayload {
    operationId: string;
    userId: number;
    organizationId?: string;
    /** The dispatcher's session member (never the client's). */
    user?: User;
}

// Shape the createOperation handler reads off opData (a superset is forwarded to db.createOperation).
interface CreateOperationPayload {
    name: string;
    description?: string;
    scheduledStart?: string;
    scheduledEnd?: string;
    createDiscordEvent?: boolean;
    postDiscordAnnouncement?: boolean;
    discordAnnouncementChannelId?: string;
    organizationId?: string;
    userId?: number;
    user?: User;
    /** The order's elements, [{label, shipId?, seats[{label, role?}]}] ≤ 30 × 30. */
    elements?: unknown;
    /** RUN deputies (member ids), ≤ 5. */
    deputies?: unknown;
    /** Publish (Scheduled) or go live now; neither = a draft. `isScheduled` is the old wizard's publish. */
    publish?: boolean;
    goLive?: boolean;
    isScheduled?: boolean;
    [key: string]: unknown;
}

// Discord-link mirroring result returned by db.createOperation / updates.
interface OperationMutationResult {
    id?: string;
    [key: string]: unknown;
}

interface OperationUpdates {
    name?: string;
    description?: string;
    scheduledStart?: string;
    scheduledEnd?: string;
    type?: string;
    clearanceLevel?: number;
    unitId?: number | null;
    locationId?: number | null;
    locationText?: string | null;
    [key: string]: unknown;
}

interface GetDetailsPayload { operationId: string; userId?: number; organizationId?: string; user?: User }
interface UpdatePayload extends OpPayload { updates: OperationUpdates }
interface RepostAnnouncementPayload extends OpPayload { channelId?: string }
interface UpdateStatusPayload extends OpPayload { status: string; createDiscordEvent?: boolean }
interface JoinPayload extends OpPayload { joinCode?: string }
interface LeavePayload extends OpPayload { targetUserId?: number }
interface TargetPayload extends OpPayload { targetUserId?: unknown }
interface AddUecPayload extends OpPayload { amount: number; reason: string }
interface AddCostPayload extends OpPayload { amount: number; category: string; description: string }
interface SetPayoutModePayload extends OpPayload { mode: OperationPayoutMode }
interface SetPayoutSplitsPayload extends OpPayload { splits: Array<{ userId: number; percent: number }> }
interface SetPayoutPaidPayload extends OpPayload { targetUserId?: unknown; paid?: unknown }
interface TimelineAddPayload extends OpPayload { entry: unknown }
interface LiveStatusPayload extends OpPayload { liveStatus: string }
interface UpdateParticipantPayload extends OpPayload { targetUserId: number; updates: Record<string, unknown> }
interface GetParticipantShipsPayload { operationId: string; userIds?: number[]; userId?: number; organizationId: string; user?: User }
interface InviteAllyPayload extends OpPayload { allyOrgId: string }
interface DataPayload extends OpPayload { data: SubResourceData }
interface PhasePayload extends OpPayload { phaseId: number; data?: SubResourceData }
interface EntryPayload extends OpPayload { entryId: number; data?: SubResourceData }
interface TaskPayload extends OpPayload { taskId: number; data?: SubResourceData }
interface NodePayload extends OpPayload { nodeId: number; data?: SubResourceData }
interface SlotPayload extends OpPayload { slotId?: unknown; data?: SubResourceData }
interface SeatPayload extends OpPayload { slotId?: unknown; joinCode?: string; targetUserId?: unknown; acceptUncertified?: unknown }
interface IntentPayload extends OpPayload { intent?: unknown; role?: unknown }
interface AnswerAskPayload extends OpPayload { askId?: unknown; approve?: unknown }
interface HullPayload extends OpPayload { slotId?: unknown; userShipId?: unknown }
interface ElementStatusPayload extends OpPayload { slotId?: unknown; liveStatus?: unknown }
interface NudgePayload extends OpPayload { targetUserIds?: unknown }
interface OrderPayload extends OpPayload { section?: unknown; text?: unknown }
interface GrantPayload extends OpPayload { targetUserId?: unknown }
interface DebriefTextPayload extends OpPayload { text?: unknown }
interface ActionPayload extends OpPayload { text?: unknown; assigneeId?: unknown; entryId?: unknown }
interface CompleteActionPayload extends OpPayload { entryId?: unknown }
interface BoardElementPayload extends OpPayload { elementId: number; data?: SubResourceData; clientNonce?: string }
interface AddBoardElementPayload extends OpPayload { data: SubResourceData; clientNonce?: string }
interface LogisticsPayload extends OpPayload { itemId: number; data?: SubResourceData; quantity?: unknown }
interface BroadcastAlertPayload extends OpPayload { message: unknown }
interface AarEntryPayload extends OpPayload { data?: { category?: unknown; content?: unknown } }
interface DeleteAarEntryPayload extends OpPayload { entryId: number }
interface TemplateListPayload { organizationId: string }
interface TemplateGetPayload { id: number; organizationId: string }
interface TemplateCreatePayload { name: string; description?: string | null; payload: OperationTemplatePayload; userId: number; organizationId: string }
interface TemplateUpdatePayload { id: number; name?: string; description?: string | null; payload?: OperationTemplatePayload; organizationId: string }
interface TemplateDeletePayload { id: number; organizationId: string }
interface TemplateFromOperationPayload { operationId: string; userId?: number; organizationId: string; user?: User }
interface ListGuildChannelsPayload { organizationId: string; forceRefresh?: boolean }

// Loads the authed actor for the op-content READS when the dispatcher's user is absent (it never is
// on the dispatcher path; a direct caller is). FAIL-CLOSED: a missing viewer denies, never ungates.
async function loadGateUserOrThrow(userId: number | undefined, organizationId?: string): Promise<User> {
    if (!userId) throw new Error('Operation not found or access denied.');
    // As the dispatcher's gate would see them, live office grants included.
    const user = await db.resolveActingUser(await db.getUserById(userId, organizationId));
    if (!user) throw new Error('Operation not found or access denied.');
    return user as unknown as User;
}

const viewerOf = (user: User | undefined): OpGuardViewer | null => (user ? (user as unknown as OpGuardViewer) : null);

/**
 * Every op-scoped write runs behind the ONE guard (lib/db/opPhase.ts loadOpForWrite): the org
 * boundary, the operation in its host org, what the caller may see of it, host only, staff only, and
 * the action's class against the status and the debrief lock. `cls` overrides the rule's class for a
 * payload-decided one (operation:update's settings-only edit); `pinEntry` lets the PIN stub through to
 * the two actions that check the code.
 */
function phased<P extends OpPayload>(
    action: string,
    fn: (p: P, g: OpWriteContext) => Promise<unknown>,
    opts: { cls?: (p: P) => OperationActionClass; pinEntry?: boolean } = {},
): (p: P) => Promise<unknown> {
    return async (p: P) => {
        const g = await loadOpForWrite({
            operationId: p.operationId,
            callerOrg: p.organizationId,
            viewer: viewerOf(p.user),
            action,
            cls: opts.cls?.(p),
            pinEntry: opts.pinEntry,
        });
        // A member of another org is read as a guest key (lib/db/opGuests.ts); a target named by one is the member it names
        // on THIS operation, and the write's own rules then hold them as before; a raw id must name a member of the caller's
        // own org, or the write is refused before it runs. The answer goes back the same way: every member of another org
        // than the caller's it names is their key again (guestKeysInAnswer), so a key is never undone by the write it named
        // (is_joint is only the create's flag, so every answer is checked).
        const answer = await fn(await withGuestTargets(g.operationId, g.hostOrgId, g.callerOrg, p as unknown as Record<string, unknown>) as unknown as P, g);
        // A guest of an org withheld from the session member is that org's words alone in the answer.
        return guestKeysInAnswer(answer, g.operationId, g.callerOrg, typeof p.userId === 'number' ? p.userId : undefined, p.user);
    };
}

/**
 * The award permission never opens Operations by itself. The map holds these actions to admin:award:commendation; this holds
 * them to operations:view too, before the guard says anything about the operation.
 */
function awardPhased<P extends OpPayload>(action: string, fn: (p: P, g: OpWriteContext) => Promise<unknown>): (p: P) => Promise<unknown> {
    const guarded = phased<P>(action, fn);
    return async (p: P) => {
        if (!permissionSatisfied(viewerOf(p.user)?.permissions, 'operations:view')) {
            // The dispatcher's own answer to a member without the permission: 403, the same words.
            throw new RenderableDenial('Insufficient permissions', { auditEvent: 'authz.permission_denied', outcome: 'denied', clientCode: 'OPERATIONS_VIEW_REQUIRED', httpStatus: 403, fields: { organizationId: p.organizationId, action } });
        }
        return guarded(p);
    };
}

/**
 * An operation another org holds, or one that is hidden, answers nominate, the debrief's award presses, the board's admission and the
 * detail read 404 in the same words, not the historic 500 (a 500 tells the shell the server failed, which asks /api/status). The same
 * one audit record through the dispatcher; every other action keeps its answer until it asks for this.
 */
function notFoundIs404<P>(handler: (p: P) => Promise<unknown>): (p: P) => Promise<unknown> {
    return async (p: P) => {
        try {
            return await handler(p);
        } catch (err) {
            if (err instanceof SecurityDenial && !(err instanceof RenderableDenial) && err.message === 'Operation not found or access denied.') {
                throw new RenderableDenial(err.message, { auditEvent: err.auditEvent, outcome: err.outcome, clientCode: 'OP_NOT_FOUND', httpStatus: 404, fields: err.auditFields });
            }
            throw err;
        }
    };
}

/** An operation id as Postgres reads one (lib/db/ops.ts verifyOperationAccess refuses anything else before reading). */
const OPERATION_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The guard's not-found, thrown for an operation the viewer may not see so that notFoundIs404 answers it as a missing one. */
function operationNotFound(organizationId: string | undefined, operationId: unknown): SecurityDenial {
    return new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.not_found.denied', fields: { organizationId, operationId: typeof operationId === 'string' ? operationId : null } });
}

/**
 * A repeating operation's three acts are operations:manage, past the owner's door: the dispatcher lets an operation's owner through an
 * `operations:` gate, and a creator who lost the permission must not take their series back by editing it. After the guard, so an
 * operation the caller may not read says only that.
 */
function managePhased<P extends OpPayload>(action: string, fn: (p: P, g: OpWriteContext) => Promise<unknown>): (p: P) => Promise<unknown> {
    return phased<P>(action, async (p, g) => {
        if (!permissionSatisfied(viewerOf(p.user)?.permissions, 'operations:manage')) {
            throw new RenderableDenial('Insufficient permissions', { auditEvent: 'authz.permission_denied', outcome: 'denied', clientCode: 'OPERATIONS_MANAGE_REQUIRED', httpStatus: 403, fields: { organizationId: p.organizationId, operationId: g.operationId, action } });
        }
        return fn(p, g);
    });
}

/**
 * The ONE delete path: Discord's event and announcement first, scoped to this org, then db.deleteOperation (seat requests, bookings,
 * link rows). operation:delete, and stop_series for each future instance. The guard has held the caller to host staff, pre-live.
 * `seriesStop`: the guard judged the one instance named and the stop read its list once, so this one is judged again: one started or
 * changed by hand since stays, its Discord post with it, and the delete holds the same conditions on the row.
 */
async function removeOperation(operationId: string, userId: number, hostOrgId: string, opts: { seriesStop?: boolean } = {}): Promise<unknown> {
    const { data: op, error: readError } = await db.supabase.from('operations')
        .select('status, active_start_time, series_detached_at, discord_event_id, discord_announcement_channel_id, discord_announcement_message_id')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    // A failed read is not an operation that moved on: said as what it is, with nothing removed (it hid a missing column for months).
    if (readError) throw new Error('MyRSI could not read this operation just now. Nothing was removed. Try again.');
    if (opts.seriesStop && (!op || (op.status !== OperationStatus.Planning && op.status !== OperationStatus.Scheduled) || op.active_start_time || op.series_detached_at)) {
        throw new Error(SERIES_WORDS.moved);
    }
    if (op?.discord_event_id) await deleteGuildScheduledEvent(op.discord_event_id, hostOrgId);
    if (op?.discord_announcement_channel_id && op?.discord_announcement_message_id) {
        await deleteDiscordChannelMessage(op.discord_announcement_channel_id, op.discord_announcement_message_id, hostOrgId);
    }
    // The op's own Discord channel, while its row still names it (the row goes with the operation). Never throws.
    if (op) await dropOpChannelBeforeRun(hostOrgId, operationId);
    return db.deleteOperation(operationId, userId, hostOrgId, opts);
}

/**
 * Mirror an order's amendment onto its Discord scheduled event and announcement embed (soft): operation:update, and a series edit
 * for the one instance that has a post. A failure is kept on `result`, when there is one.
 */
async function mirrorOrderToDiscord(operationId: string, orgId: string, updates: Record<string, unknown>, result: OperationMutationResult | null): Promise<void> {
    const touched = ['name', 'description', 'scheduledStart', 'scheduledEnd', 'type', 'clearanceLevel', 'markerIds', 'isSpecial', 'unitId', 'locationId', 'locationText'].some(k => updates?.[k] !== undefined);
    if (!touched) return;
    // What can change what Discord may show: its words, and whether the operation is coded, classified or PIN (a raise, a
    // lowering or a PIN switch re-says them all).
    const access = updates.clearanceLevel !== undefined || updates.markerIds !== undefined || updates.isSpecial !== undefined;
    const shows = (k: 'name' | 'description') => access || updates[k] !== undefined;
    // Roster only: an edit that makes the operation PIN takes away the channel MyRSI made, which is open to the guild. A PIN read that
    // failed on such an edit neither deletes nor renames, and says so while MyRSI made a channel (opChannelUnchecked). Never throws.
    const pin = access ? await db.readOperationPin(operationId, orgId) : null;
    if (pin === true) {
        const kept = await dropOpChannelForPin(orgId, operationId);
        if (kept) Object.assign(result || {}, { discordChannelFailed: kept });
    } else if (access && pin === null) {
        const unchecked = await opChannelUnchecked(orgId, operationId);
        if (unchecked) Object.assign(result || {}, { discordChannelFailed: unchecked });
    } else if (shows('name')) {
        const renameFailed = await renameOpChannel(orgId, operationId, access);
        if (renameFailed) Object.assign(result || {}, { discordChannelFailed: renameFailed });
    }
    // The day's review (055): an edit that codes the operation (PIN or classified; a coded read that failed counts, as it does for the
    // event below) takes what MyRSI posted that names it off the guild's channels: the comms log mirror's messages (its name heads them,
    // every line names a member) and the T-minus starting post (its name, brief, location and unit). Neither is put back by a lowering:
    // the mirror posts an open operation's sessions again by itself, and the starting post was a moment that has passed.
    if (access) {
        const coded = pin === true ? true : await db.readOperationCoded(operationId, orgId);
        if (coded !== false) {
            const [logKept, startKept] = await Promise.all([takeBackOperationMirror(orgId, operationId), takeBackStartNotice(orgId, operationId)]);
            const kept = logKept ?? startKept;
            if (kept) Object.assign(result || {}, { discordPostsKept: kept });
        }
    }
    const { data: op, error: readError } = await db.supabase.from('operations')
        .select('discord_event_id, discord_announcement_channel_id, discord_announcement_message_id, organization_id, name, description, scheduled_start, scheduled_end')
        .eq('id', operationId)
        .eq('organization_id', orgId)
        .single();
    if (readError) {
        log.warn('operation mirror: the op could not be read', { operationId, organizationId: orgId, code: readError.code });
        Object.assign(result || {}, { discordEventFailed: 'MyRSI could not read this operation to update Discord.' });
        return;
    }
    if (op?.discord_event_id) {
        // Guild members include Clients and members off a PIN operation's roster: a classified or PIN operation's event keeps the op-<6>
        // name and no description, as publish made it, whatever the edit, and an edit that codes it takes its name and brief off. A coded
        // read that failed fails closed only for an edit that could have coded it (the clearance, the markers, PIN); a rename or a brief
        // edit then leaves the event's words as they stand, so an open operation's event is never renamed op-<6> by a blip.
        const restriction = shows('name') || shows('description') ? await db.readOperationCoded(operationId, orgId) : false;
        const restricted = restriction === null ? access : restriction;
        const says = restriction !== null;
        // A coded or PIN operation's event leaves a channel it may not point at (a PIN operation's, or one whose rename did not land, so
        // the guild still sees the old name there) for the dashboard's address, as an unpublish does (opChannelIdForEmbed's rule).
        const away = restricted && shows('name') && (await opChannelIdForEmbed(orgId, operationId)) === null;
        const eventPatch: Parameters<typeof updateGuildScheduledEvent>[2] = {
            ...(restricted ? { name: opChannelName({ id: operationId, name: null }, true), description: null } : {}),
            ...(!restricted && says && shows('name') ? { name: op.name } : {}),
            ...(!restricted && says && shows('description') ? { description: textForOutsiders(op.description) ?? null } : {}),
            ...(away ? {
                voiceChannelId: null,
                locationUrl: await db.getOrgTenantUrl(orgId),
                scheduledEnd: new Date(eventWindowOf(op.scheduled_start, op.scheduled_end, Date.now()).endMs).toISOString(),
            } : {}),
            ...(updates.scheduledStart !== undefined && op.scheduled_start ? { scheduledStart: op.scheduled_start } : {}),
            ...(updates.scheduledEnd !== undefined && op.scheduled_end ? { scheduledEnd: op.scheduled_end } : {}),
        };
        if (Object.keys(eventPatch).length > 0) {
            const discordResult = await updateGuildScheduledEvent(op.discord_event_id, orgId, eventPatch);
            if (!discordResult.ok) Object.assign(result || {}, { discordEventFailed: discordResult.error || 'Discord event update failed.' });
        }
    }
    if (op?.discord_announcement_channel_id && op?.discord_announcement_message_id) {
        try {
            const input = await buildAnnouncementEmbedInput(operationId, orgId);
            if (input) {
                const editResult = await editOperationAnnouncementEmbed(op.discord_announcement_channel_id, op.discord_announcement_message_id, input, orgId);
                if (!editResult.ok) {
                    Object.assign(result || {}, { discordAnnouncementFailed: editResult.error || 'Discord announcement edit failed.' });
                    if (editResult.gone) {
                        await db.supabase.from('operations').update({ discord_announcement_message_id: null }).eq('id', operationId).eq('organization_id', orgId);
                    }
                }
            } else {
                // The operation could not be read to render it: the post stands as it was (an edit that coded the operation leaves its
                // old words up), so the save says so, never a quiet Saved.
                Object.assign(result || {}, { discordAnnouncementKept: ANNOUNCEMENT_UNREAD_WORDS });
            }
        } catch (err) {
            log.error('discord announcement edit failed', { action: 'operation:update', err });
            Object.assign(result || {}, { discordAnnouncementFailed: callerWordsOf(err, 'Discord announcement edit failed.') });
        }
    }
}

/** A read that needs the FULL projection (the board channel, an alert, the participant fleet, a template). */
async function fullOperationFor(operationId: string, user: User): Promise<HydratedOperation> {
    const op = await db.getOperationById(operationId, user);
    if (!op || isOperationStub(op)) throw new Error('Operation not found or access denied.');
    return op;
}

const JOIN_CODE_WORDS = 'Enter the code to see this operation.';
/** An order's edit whose Discord announcement could not be re-rendered (the operation unread): the post keeps its old words. */
export const ANNOUNCEMENT_UNREAD_WORDS = 'MyRSI couldn\'t update the Discord announcement just now. Save again.';
const PUBLISH_FIRST = 'Publish the operation first.';

/**
 * The PIN's attempt bound: misses count per member per operation (lib/guessBound.ts, the one counted compare). Five wrong
 * codes inside fifteen minutes lock THAT member out of THAT operation's code for fifteen minutes, the right code included;
 * another member, or the same member on another operation, is untouched. The miss words are the same whatever was typed, the
 * compare is constant-time, and the operation's owner is told once per lock.
 */
// The bound itself is lib/opPinGuesses.ts, shared with joinOperation's own compare (lib/db/ops.ts) so both count alike.
export { PIN_MAX_MISSES, pinLockedWords };
/** Test-only: forget every member's misses. */
export function _resetPinGuesses(): void { pinGuesses._reset(); }
export const PIN_LOCK_NOTICE = {
    type: 'operation_code_lockout',
    title: 'Wrong codes were tried on an operation',
    body: 'A member was locked out of the code for 15 minutes. Members who have the code can still join.',
} as const;

function pinLockedDenial(g: OpWriteContext, userId: number, retryAfterMs: number, lockedNow: boolean): RenderableDenial {
    return new RenderableDenial(pinLockedWords(minutesOf(retryAfterMs)), {
        auditEvent: lockedNow ? 'operations.join_code.lockout' : 'operations.join_code.locked',
        outcome: 'locked_out',
        clientCode: 'OP_JOIN_CODE_LOCKED',
        httpStatus: 409,
        fields: { organizationId: g.hostOrgId, userId, operationId: g.operationId },
    });
}

/** The guard's PIN stub: the code must match, or nothing happens. Counted per member per operation. */
async function assertPinCode(g: OpWriteContext, joinCode: unknown, userId: number): Promise<void> {
    if (!g.pinLocked) return;
    const key = pinGuessKey(g.operationId, userId);
    if (typeof joinCode !== 'string' || joinCode.length === 0) {
        // Nothing typed is the prompt, not a miss; a member who is waiting is told so.
        const wait = pinGuesses.lockedFor(key);
        if (wait > 0) throw pinLockedDenial(g, userId, wait, false);
        throw new RenderableDenial(JOIN_CODE_WORDS, {
            auditEvent: 'operations.join_code.refused', outcome: 'refused', clientCode: 'OP_JOIN_CODE', httpStatus: 409,
            fields: { organizationId: g.hostOrgId, userId, operationId: g.operationId },
        });
    }
    const verdict = pinGuesses.attempt(key, joinCode, g.op.joinCode);
    if (verdict.ok) return;
    if (verdict.locked) {
        if (verdict.lockedNow && typeof g.op.ownerId === 'number') {
            await db.notifyOperationPeople(g.hostOrgId, g.operationId, [g.op.ownerId], { ...PIN_LOCK_NOTICE, tab: null, push: false })
                .catch((err: unknown) => log.warn('the code lockout notice failed', { operationId: g.operationId, err }));
        }
        throw pinLockedDenial(g, userId, verdict.retryAfterMs, verdict.lockedNow);
    }
    throw new RenderableDenial(db.JOIN_CODE_MESSAGE, {
        auditEvent: 'operations.join_code.refused', outcome: 'refused', clientCode: 'OP_JOIN_CODE', httpStatus: 409,
        fields: { organizationId: g.hostOrgId, userId, operationId: g.operationId },
    });
}

/** A new or changed code meets the minimum (lib/operations/joinCode.ts), or the write is refused in words. */
function assertJoinCodeStrength(code: unknown, organizationId: string | undefined): void {
    if (code === undefined || code === null || code === '') return;
    const problem = joinCodeProblem(code);
    if (problem) throw new RenderableDenial(problem, { auditEvent: 'operations.join_code.weak', outcome: 'refused', clientCode: 'OP_JOIN_CODE_WEAK', httpStatus: 400, fields: { organizationId } });
}

// Builds the embed payload for an operation announcement. Pulls branding +
// clearance label + unit name + location text from the DB so the Discord embed
// is self-contained (Discord viewers don't have to click through for context).
export async function buildAnnouncementEmbedInput(operationId: string, organizationId: string): Promise<OperationAnnouncementEmbedInput | null> {
    // Base columns are guaranteed to exist on every deployed schema. Embedded joins
    // on `units` and `locations` rely on PostgREST's FK inference and its schema
    // cache. Pull each optional bit separately so a missing column / stale cache /
    // FK ambiguity degrades the embed instead of blanking it.
    const baseSelect = 'id, name, description, type, scheduled_start, scheduled_end, clearance_level, is_special, unit_id, location_id';
    const initial = await db.supabase
        .from('operations')
        .select(`${baseSelect}, location_text`)
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .single();
    let op = initial.data as OperationEmbedRow | null;
    let opErr = initial.error as SupabaseLikeError | null;

    // Fallback: location_text column not yet present (migration not applied or
    // PostgREST cache stale). Same error codes the createOperation fallback uses.
    const code = opErr?.code;
    if (opErr && (code === '42703' || code === 'PGRST204')) {
        log.warn('operations.location_text unavailable — retrying without', { code, hint: 'run v16-upgrade.sql' });
        const retry = await db.supabase
            .from('operations')
            .select(baseSelect)
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .single();
        op = retry.data as OperationEmbedRow | null;
        opErr = retry.error as SupabaseLikeError | null;
    }

    if (opErr || !op) {
        // Our label and the code; PostgREST's message, hint and details reach no log.
        if (opErr) log.error('operation lookup failed', { operationId, organizationId, code: opErr.code });
        return null;
    }

    // Empty-branch placeholder when the op has no unit/location FK to resolve.
    // Typed to the subset of the single-row response these reads use
    // ({ data: { name } | null }) so the ternary unifies with the query builder
    // (also PromiseLike) without `any`.
    const emptyNamedRow: Promise<{ data: { name: string } | null; error: null }> =
        Promise.resolve({ data: null, error: null });
    const [unitRes, locationRes, settingsRes, voiceChannelId] = await Promise.all([
        op.unit_id
            ? db.supabase.from('units').select('name').eq('id', op.unit_id).maybeSingle()
            : emptyNamedRow,
        op.location_id
            ? db.supabase.from('locations').select('name').eq('id', op.location_id).maybeSingle()
            : emptyNamedRow,
        db.supabase.from('settings')
            .select('key, value')
            .eq('organization_id', organizationId)
            .in('key', ['brandingConfig']),
        // The op channel on every render, so an edit, a repost and the T-minus post keep the Voice line publish drew.
        opChannelIdForEmbed(organizationId, operationId),
    ]);
    const settingsRows = (settingsRes.data || []) as Array<{ key: string; value: unknown }>;
    const branding = (settingsRows.find((r) => r.key === 'brandingConfig')?.value as BrandingConfig | undefined) || {};

    let clearanceLabel: string | null = null;
    if (typeof op.clearance_level === 'number' && op.clearance_level > 0) {
        const { data: clearance } = await db.supabase
            .from('security_clearances')
            .select('name, level')
            .eq('organization_id', organizationId)
            .eq('level', op.clearance_level)
            .maybeSingle();
        clearanceLabel = clearance?.name ? `L${clearance.level} · ${clearance.name}` : `Level ${op.clearance_level}`;
    }

    // EGRESS GATE (Phase 1): RESTRICTED := clearance_level > 0 OR any limiting marker
    // attached — the SAME dimensions viewerCanSeeOperation gates the in-app read on.
    // A restricted op posts a GENERIC embed (no briefing/clearance/location/unit) to
    // the general channel; the full embed is reserved for unrestricted ops (level 0,
    // no markers). Mirrors intel:create_bulletin's restricted branch and the shared
    // operationIsRestricted gate. The marker count is a head-only probe (no row
    // data). FAIL-CLOSED: supabase-js resolves { count:null, error } instead of
    // throwing, so a swallowed `error` would collapse a markered (level-0) op to
    // "unrestricted" and post its full briefing to the general channel. Treat any
    // probe error as restricted (marker present).
    const { count: markerCount, error: markerErr } = await db.supabase
        .from('operation_limiting_markers')
        .select('operation_id', { count: 'exact', head: true })
        .eq('operation_id', operationId);
    const hasLimitingMarker = markerErr ? true : (markerCount || 0) > 0;
    // A PIN operation too: its name and brief are its roster's, and the channel's readers are not. A coded operation is named by
    // its short code alone, on publish, every edit, a repost and the T-minus post.
    const restricted = (typeof op.clearance_level === 'number' && op.clearance_level > 0) || hasLimitingMarker || op.is_special === true;

    const unitName = unitRes.data?.name || null;
    const locationLabel = (op.location_text && String(op.location_text).trim())
        || locationRes.data?.name
        || null;

    const tenantUrl = await db.getOrgTenantUrl(organizationId);
    const operationDeepLink = tenantUrl ? `${tenantUrl.replace(/\/$/, '')}/operations/${operationId}` : null;

    if (restricted) {
        // Nothing of the operation but its code and its links: the builder's generic branch, and nothing here for it to drop.
        return {
            name: opChannelName({ id: String(op.id), name: null }, true),
            description: null,
            operationDeepLink,
            branding: { name: branding?.name, iconUrl: branding?.iconUrl },
            // Roster only: a PIN operation's announcement points at no channel (opChannelIdForEmbed's rule, held here too).
            voiceChannelId: op.is_special === true ? null : voiceChannelId,
            restricted,
        };
    }
    return {
        name: op.name,
        // A Discord channel reads every link as its kind word alone (no id, nid, title or words leave).
        description: textForOutsiders(op.description),
        type: op.type,
        scheduledStart: op.scheduled_start,
        scheduledEnd: op.scheduled_end,
        clearanceLabel,
        unitName,
        locationLabel,
        operationDeepLink,
        branding: { name: branding?.name, iconUrl: branding?.iconUrl },
        voiceChannelId,
        restricted,
    };
}

/**
 * The @role an operation announcement should ping, read SERVER-SIDE from the org
 * config. Deliberately never taken from the RPC payload: the dispatcher forces
 * actor identity and organizationId but not arbitrary target values, so a
 * payload-supplied snowflake would hand every operation creator an @-mention
 * primitive and add a validation surface for a client-controlled id. Configuring
 * it lives behind admin:config:discord; sending lives behind operations:create.
 *
 * Best-effort: a failed read means no ping, never a failed announcement.
 */
async function getOperationAnnouncePingRoleId(organizationId: string): Promise<string | null> {
    try {
        const { data } = await db.supabase.from('settings')
            .select('value')
            .eq('organization_id', organizationId)
            .eq('key', 'discordConfig')
            .maybeSingle();
        const cfg = data?.value as { operationAnnouncePingRoleId?: string } | undefined;
        return cfg?.operationAnnouncePingRoleId || null;
    } catch {
        return null;
    }
}

/** A scheduled event's window: Discord rejects a start that is not strictly in the future (clamped to now + 60 s), and an end before it. */
function eventWindowOf(scheduledStart: string | null, scheduledEnd: string | null, nowMs: number): { startMs: number; endMs: number } {
    const start = scheduledStart === null ? Number.NaN : new Date(scheduledStart).getTime();
    const minStartMs = nowMs + 60_000;
    const startMs = Number.isFinite(start) && start > minStartMs ? start : minStartMs;
    const end = scheduledEnd === null ? Number.NaN : new Date(scheduledEnd).getTime();
    return { startMs, endMs: Number.isFinite(end) && end > startMs ? end : startMs + 15 * 60_000 };
}

interface OpDiscordPosts {
    name: string;
    description: string | null;
    scheduled_start: string | null;
    scheduled_end: string | null;
    discord_announcement_channel_id: string | null;
    discord_announcement_message_id: string | null;
    discord_event_id: string | null;
}

/** What a status move reads of the operation for Discord: its words, its window, and what it has posted and made there. Null when unread. */
async function readOpDiscordPosts(organizationId: string, operationId: string): Promise<OpDiscordPosts | null> {
    const { data } = await db.supabase.from('operations')
        .select('name, description, scheduled_start, scheduled_end, discord_announcement_channel_id, discord_announcement_message_id, discord_event_id')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    return (data as OpDiscordPosts | null) ?? null;
}

/**
 * The announcement already posted and the scheduled event already made, pointed at the op channel that now stands (`channelId`), or at
 * none (null: the Voice line goes and the event happens at the dashboard's address again): an unpublish took the channel they named,
 * and a publish again made another. Best-effort, never throws; a failure is said on `out` as the publish says its own.
 */
async function pointOpDiscordAt(organizationId: string, operationId: string, row: OpDiscordPosts, channelId: string | null, out: Record<string, unknown>): Promise<void> {
    if (row.discord_announcement_channel_id && row.discord_announcement_message_id) {
        try {
            const input = await buildAnnouncementEmbedInput(operationId, organizationId);
            if (input) {
                input.voiceChannelId = channelId;
                const edited = await editOperationAnnouncementEmbed(row.discord_announcement_channel_id, row.discord_announcement_message_id, input, organizationId);
                if (!edited.ok && !edited.gone) out.discordAnnouncementFailed = edited.error || 'Discord announcement update failed.';
            }
        } catch (err) {
            log.warn('the announcement could not be pointed at the op channel', { operationId, kind: err instanceof Error ? err.name : typeof err });
            out.discordAnnouncementFailed = 'Discord announcement update failed.';
        }
    }
    if (row.discord_event_id) {
        try {
            // Back at the dashboard's address, Discord asks for the location and the end with it.
            const patch: Parameters<typeof updateGuildScheduledEvent>[2] = channelId !== null
                ? { voiceChannelId: channelId }
                : {
                    voiceChannelId: null,
                    locationUrl: await db.getOrgTenantUrl(organizationId),
                    scheduledEnd: new Date(eventWindowOf(row.scheduled_start, row.scheduled_end, Date.now()).endMs).toISOString(),
                };
            const moved = await updateGuildScheduledEvent(row.discord_event_id, organizationId, patch);
            if (!moved.ok) out.discordEventFailed = moved.error || 'Discord event update failed.';
        } catch (err) {
            log.warn('the scheduled event could not be pointed at the op channel', { operationId, kind: err instanceof Error ? err.name : typeof err });
            out.discordEventFailed = 'Discord event update failed.';
        }
    }
}

/**
 * What a status move asks of Discord, AFTER it committed: publishing (or going live straight from a
 * draft) posts the announcement the draft asked for — its channel is stored on the draft, and nothing
 * was posted while it was a draft — and a publish can make the guild's scheduled event. Soft-fail: a
 * Discord outage never undoes the move; the result says what failed.
 */
export async function afterStatusMove(
    transition: OperationTransition,
    from: OperationStatus,
    operationId: string,
    organizationId: string,
    opts: { createDiscordEvent?: boolean; actorId?: number },
): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    // Unpublished before it ran: the channel made on publish is taken away (a publish again makes another), and the announcement and
    // the scheduled event that named it name none (the event happens at the dashboard's address again) rather than a deleted channel.
    if (transition === 'unpublish') {
        if (await dropOpChannelBeforeRun(organizationId, operationId)) {
            const posts = await readOpDiscordPosts(organizationId, operationId);
            if (posts) await pointOpDiscordAt(organizationId, operationId, posts, await opChannelIdForEmbed(organizationId, operationId), out);
        }
        return out;
    }
    if (!(transition === 'publish' || (transition === 'goLive' && from === OperationStatus.Planning))) return out;
    // The operation's own voice channel first, so the event and the embed point at it. Never blocks or fails the publish: off or no
    // category says nothing; a failure is one sentence the Comms tab answers with Retry.
    const channel = await makeOpChannel(organizationId, operationId, typeof opts.actorId === 'number' ? opts.actorId : null);
    // Roster only: a PIN operation (or one whose PIN read failed) points its event and its announcement at no channel.
    const voiceChannelId = channel.ok && (await db.readOperationPin(operationId, organizationId)) === false ? channel.channelId : null;
    if (channel.ok) out.discordChannelId = channel.channelId;
    else if ('words' in channel) out.discordChannelFailed = channel.words;
    const row = await readOpDiscordPosts(organizationId, operationId);
    if (!row) return out;
    // A publish again after an unpublish took the channel: what was posted and made the first time points at the one just made.
    if (channel.ok && channel.made) await pointOpDiscordAt(organizationId, operationId, row, channel.channelId, out);
    if (transition === 'publish' && opts.createDiscordEvent && row.scheduled_start && row.scheduled_end) {
        try {
            const tenantUrl = await db.getOrgTenantUrl(organizationId);
            const { startMs: clampedStartMs, endMs: clampedEndMs } = eventWindowOf(row.scheduled_start, row.scheduled_end, Date.now());
            // Guild members include Clients and members off a PIN operation's roster: a classified or PIN operation (a failed read
            // counts) is named as its channel is (op-xxxxxx), with no description.
            const restricted = await db.operationIsCoded(operationId, organizationId);
            const discordResult = await createGuildScheduledEvent({
                name: restricted ? opChannelName({ id: operationId, name: null }, true) : row.name,
                description: restricted ? undefined : textForOutsiders(row.description) ?? undefined,
                scheduledStart: new Date(clampedStartMs).toISOString(),
                scheduledEnd: new Date(clampedEndMs).toISOString(),
                locationUrl: tenantUrl,
                organizationId,
                voiceChannelId,
            });
            if (discordResult.eventId) {
                await db.supabase.from('operations').update({ discord_event_id: discordResult.eventId }).eq('id', operationId).eq('organization_id', organizationId);
                out.discordEventId = discordResult.eventId;
            } else {
                out.discordEventFailed = discordResult.error || 'Unknown error creating Discord event.';
            }
        } catch (err) {
            log.error('discord event create failed', { operationId, err });
            out.discordEventFailed = 'Unknown error creating Discord event.';
        }
    }
    if (row.discord_announcement_channel_id && !row.discord_announcement_message_id) {
        try {
            const input = await buildAnnouncementEmbedInput(operationId, organizationId);
            if (!input) {
                out.discordAnnouncementFailed = 'Could not load operation details for announcement.';
            } else {
                // The channel just made stands even if the builder's read of it missed.
                if (voiceChannelId) input.voiceChannelId = voiceChannelId;
                const post = await postOperationAnnouncementEmbed(String(row.discord_announcement_channel_id).trim(), input, organizationId,
                    { pingRoleId: await getOperationAnnouncePingRoleId(organizationId) });
                if (post.messageId) {
                    await db.supabase.from('operations').update({ discord_announcement_message_id: post.messageId }).eq('id', operationId).eq('organization_id', organizationId);
                    out.discordAnnouncementMessageId = post.messageId;
                } else {
                    out.discordAnnouncementFailed = post.error || 'Unknown error posting Discord announcement.';
                }
            }
        } catch (err) {
            log.error('discord announcement post failed', { operationId, err });
            out.discordAnnouncementFailed = callerWordsOf(err, 'Unknown error posting Discord announcement.');
        }
    }
    return out;
}

/** A Retry's channel into the announcement already posted (best-effort; the event keeps what it was made with). */
async function pointAnnouncementAt(g: OpWriteContext, channelId: string): Promise<void> {
    if (!g.op.discordAnnouncementChannelId || !g.op.discordAnnouncementMessageId) return;
    try {
        const input = await buildAnnouncementEmbedInput(g.operationId, g.hostOrgId);
        if (!input) return;
        input.voiceChannelId = channelId;
        await editOperationAnnouncementEmbed(g.op.discordAnnouncementChannelId, g.op.discordAnnouncementMessageId, input, g.hostOrgId);
    } catch (err) {
        log.warn('the announcement could not be pointed at the op channel', { operationId: g.operationId, kind: err instanceof Error ? err.name : typeof err });
    }
}

/** What a named deputy is told (operation:grant_run, and the publish of a draft that named them): generic, the live tab's link. */
const DEPUTY_NOTICE = Object.freeze({ type: 'operation_deputy', title: 'You can run a live operation', body: 'Open it to see which.', tab: 'live' as const, push: false });

/**
 * A deputy named while the operation was a draft is told nothing then (a draft is not theirs to see), so publishing it, or
 * going live straight from the draft, tells each named deputy through the operation's notice audience (only those who can
 * see it now), never the actor. Once: a deputy who already holds this operation's deputy notice (told at grant_run on the
 * published operation, or at an earlier publish) is left out, so Back to draft and out again tells nobody twice.
 * Best-effort: a failed read (the deputies, or who was told) tells nobody new, is logged by its code and never fails the
 * move.
 */
async function tellDeputiesOnPublish(g: OpWriteContext, transition: OperationTransition, actorId: number): Promise<void> {
    if (!(transition === 'publish' || (transition === 'goLive' && g.op.status === OperationStatus.Planning))) return;
    try {
        const named = (await listRunDeputies(g.hostOrgId, g.operationId)).map((d) => d.userId).filter((id) => id !== actorId);
        if (named.length === 0) return;
        const told = await db.membersHoldingOperationNotice(g.hostOrgId, g.operationId, DEPUTY_NOTICE.type, named);
        const fresh = named.filter((id) => !told.has(id));
        if (fresh.length > 0) await db.notifyOperationPeople(g.hostOrgId, g.operationId, fresh, DEPUTY_NOTICE);
    } catch (err) {
        log.warn('operation published: the deputies or their notices could not be read; none told', {
            organizationId: g.hostOrgId, operationId: g.operationId, code: (err as { code?: unknown } | null)?.code ?? null,
        });
    }
}

/** The status move behind operation:update_status and operation:create's publish / go live. */
async function moveStatus(g: OpWriteContext, to: unknown, actor: { userId: number; user?: User }, opts: { createDiscordEvent?: boolean } = {}) {
    const result = await db.moveOperationStatus({
        operationId: g.operationId,
        hostOrgId: g.hostOrgId,
        from: g.op.status,
        to,
        actorId: actor.userId,
        staff: g.flags.staff,
        deputy: g.flags.deputy,
        settledAt: g.op.settledAt,
        lock: g.lock,
        lockWords: debriefLockedWords(lockDateWords(g.lock.locksAt, viewerOf(actor.user))),
        checklist: { scheduledStart: g.op.scheduledStart, description: g.op.description, commsPlanCount: g.op.commsPlanCount, payoutMode: g.op.payoutMode },
    });
    await tellDeputiesOnPublish(g, result.transition, actor.userId);
    const discord = await afterStatusMove(result.transition, g.op.status, g.operationId, g.hostOrgId, { ...opts, actorId: actor.userId });
    return { ...result, ...discord };
}

/**
 * A task's or a command role's assignee is told through the operation's notice audience (only a member the
 * operation's read would show it to now). The words are generic; the link opens the tab that holds it.
 */
export const OP_ASSIGNED_NOTICES = Object.freeze({
    task: Object.freeze({ type: 'operation_assigned', title: 'New task assignment', body: 'You have been assigned a task in an operation.', tab: 'execution' as const, push: true }),
    command: Object.freeze({ type: 'operation_assigned', title: 'Assigned a command role', body: 'You have been assigned a command position in an operation.', tab: 'command' as const, push: true }),
});

/**
 * The member a task or a command role names must see the operation now: operations:view in their own org, and the
 * operation's own verdict on the member's flags as they stand (staff, deputy, on its roster). A task or a command role seats
 * nobody, so a draft and a PIN operation take only those already on their roster (the pickers offer exactly them). The
 * writers ask it after their cross-org guard (lib/db/ops.ts assertAssigneeOnOperation) and refuse in "That member can't see
 * this operation." otherwise. A read error throws (fail closed).
 */
const assigneeSeesOf = (g: OpWriteContext): db.AssigneeSees => async (userId, memberOrg) =>
    (await db.userHoldsPermission(memberOrg, userId, 'operations:view')) && memberSeesOperation(g, userId, { memberOrg });

const seatNotice = (status: OperationStatus) => ({
    type: 'operation_seat', title: 'Your seat changed', body: 'Open the operation to see where.',
    tab: status === OperationStatus.Active ? 'live' as const : 'admin' as const, push: false,
});

/**
 * After a seat was taken (claimed, assigned, an ask approved): the member's other open asks and — when the seat is
 * now full — every open ask on it close as withdrawn, and those askers are told the seat was filled.
 */
/**
 * Seat someone (a claim, or command seating them) and close the request they had made for THIS seat: the take
 * promotes that request in place, so afterSeatTaken (which reads only open requests) never sees it again. Its owed
 * work resolves as the actor's (every action notice beside its resolve path).
 */
async function takeSeatClosingOwnAsk(g: OpWriteContext, slotId: unknown, userId: number, actorId: number): Promise<{ slotId: number; movedFrom: number | null }> {
    const sid = seats.slotIdOf(slotId);
    const own = sid ? await seats.readOpenAsks(g.operationId, { userId, slotIds: [sid] }) : [];
    const r = await seats.takeSeat(g.hostOrgId, g.operationId, slotId, userId, actorId);
    if (own.length > 0) await seats.resolveAsks(g.hostOrgId, own, { by: 'user', userId: actorId });
    return r;
}

/**
 * An officer who seats a member short of the seat's certificate decided it, and the log says so. Asked before the take: a member
 * already in the seat moves nowhere and there is no decision to log. Never an ally's member.
 */
async function officerSeatShort(g: OpWriteContext, slotId: unknown, memberId: number, memberOrg: string | null): Promise<seats.SeatCertShort | null> {
    return memberOrg === g.hostOrgId ? seats.seatCertificateShort(g.hostOrgId, g.operationId, slotId, memberId) : null;
}

async function afterSeatTaken(g: OpWriteContext, userId: number, slotId: number): Promise<void> {
    const filled = await seats.settleAsksAfterSeat(g.hostOrgId, g.operationId, userId, slotId);
    if (filled.length > 0) await db.notifyAskOutcome(g.hostOrgId, g.operationId, filled.map((a) => a.userId), 'filled');
}

/** The fleet actor (createFleetBooking's) from the dispatcher's user. */
const fleetActorOf = (p: OpPayload) => {
    const u = (p.user ?? {}) as Partial<User> & { timezone?: string | null; dateFormat?: string | null };
    return {
        id: p.userId,
        permissions: u.permissions ?? [],
        clearanceLevel: (u.clearanceLevel as { level?: number | null } | undefined) ?? null,
        limitingMarkers: (u.limitingMarkers as Array<{ id: number }> | undefined) ?? null,
        timezone: u.timezone ?? null,
        dateFormat: u.dateFormat ?? null,
    };
};

const broadcast = (g: OpWriteContext) => db.broadcastOpChange(g.operationId, g.hostOrgId);

export const operationActions = {
    // ── The record ──────────────────────────────────────────────────────────────────────────────
    /**
     * operation:create — always a DRAFT first, and ALL OR NOTHING: everything that can be refused is
     * refused before anything is written — the elements (shape, caps, every ship model still in the
     * catalogue) and the deputies (at most five, each a member who can open operations and would open THIS
     * one as its deputy: its clearance and markers as the create sets them). Then the draft is made, its
     * elements and deputies added; if any of that fails, the draft is taken away again and the refusal
     * stands alone (no half-made draft, no second one on a retry). Then `publish` / `goLive` (or the old
     * wizard's `isScheduled`) runs the status move through the same guard and checklist as
     * operation:update_status: a checklist gap refuses the move in words and leaves the saved, whole draft
     * (its id is in the refusal's data); anything else that stops the move before it is written takes the
     * draft away too. Drafts post nothing to Discord and get no reminders.
     */
    'operation:create': async (opData: CreateOperationPayload) => {
        const organizationId = opData.organizationId;
        if (!organizationId) throw new Error('operation:create: organizationId is required');
        const creatorId = opData.userId as number;
        if (opData.isSpecial) assertJoinCodeStrength(opData.joinCode, organizationId);
        await db.checkOperationElements(opData.elements, organizationId);
        await db.assertPayloadCertificatesInOrg(organizationId, opData.inlinePhases);
        const deputies = Array.isArray(opData.deputies)
            ? [...new Set(opData.deputies.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d > 0))]
            : [];
        if (deputies.length > OPERATION_TEXT_LIMITS.runDeputies) throw runGrantDenial(RUN_GRANT_WORDS.full, 'RUN_GRANT_FULL', { organizationId });
        const planned: SeeingOp = {
            id: '',
            status: OperationStatus.Planning,
            type: String(opData.type ?? ''),
            ownerId: creatorId,
            isSpecial: !!opData.isSpecial,
            clearanceLevel: Number(opData.clearanceLevel) || 0,
            limitingMarkers: (Array.isArray(opData.markerIds) ? opData.markerIds : []).filter((m): m is number => typeof m === 'number').map((id) => ({ id })),
        };
        for (const d of deputies) {
            await assertRunGrantable(organizationId, d);
            if (d !== creatorId && !(await memberSeesOperation({ op: planned, hostOrgId: organizationId }, d, { as: 'deputy' }))) {
                throw runGrantDenial(RUN_GRANT_WORDS.cantSee, 'RUN_GRANT_TARGET', { organizationId, targetUserId: d });
            }
        }

        const result = await db.createOperation(opData) as unknown as OperationMutationResult;
        const operationId = String(result.id);
        try {
            await db.createOperationElements(operationId, opData.elements);
            const named = deputies.filter((d) => d !== creatorId);
            if (named.length > 0) {
                const row = await readOpGuardRow(operationId, organizationId);
                if (!row) throw new Error(db.OPERATION_UNCHECKED_MESSAGE);
                for (const d of named) {
                    await db.grantRun(organizationId, operationId, d, creatorId, (id) => memberSeesOperation({ op: row, hostOrgId: organizationId }, id, { as: 'deputy' }));
                }
            }
        } catch (err) {
            await db.discardNewDraft(organizationId, operationId);
            throw err;
        }

        const intent = opData.goLive ? OperationStatus.Active : (opData.publish || opData.isScheduled) ? OperationStatus.Scheduled : null;
        if (!intent) return result;
        try {
            const g = await loadOpForWrite({ operationId, callerOrg: organizationId, viewer: viewerOf(opData.user), action: 'operation:update_status' });
            const moved = await moveStatus(g, intent, { userId: opData.userId as number, user: opData.user }, { createDiscordEvent: !!opData.createDiscordEvent });
            return { ...result, ...moved };
        } catch (err) {
            // A checklist gap keeps the saved, whole draft: the refusal names it (OP_NOT_RUNNABLE, its id in
            // the data). Anything else that stopped the move before it was written (a read that failed, the
            // guard) takes the draft away — the caller was never told its id, so a retry would make a second
            // one. discardNewDraft touches only a draft still in Planning: a move that was written stands.
            const keepsDraft = err instanceof RenderableDenial && err.clientCode === 'OP_NOT_RUNNABLE';
            if (!keepsDraft) await db.discardNewDraft(organizationId, operationId);
            throw err;
        }
    },

    'operation:get_details': notFoundIs404(async ({ operationId, userId, organizationId, user }: GetDetailsPayload) => {
        // The org boundary (the host or an ACCEPTED ally), then the read in the HOST org with the
        // viewer's projection: null when hidden, the stub off the roster of a PIN op, else the record
        // without the join code and the commander's notes unless the viewer is staff or a deputy.
        const { hostOrgId } = await db.verifyOperationAccess(operationId, organizationId);
        const viewer = user ?? await loadGateUserOrThrow(userId, organizationId);
        // Hidden answers as missing and another org's do: the ONE 404, so an id never confirms an operation the viewer may
        // not see.
        const detail = await db.getFullOperationDetails(operationId, hostOrgId, viewer);
        if (detail === null) throw operationNotFound(organizationId, operationId);
        return detail;
    }),

    // The board stream's admission, a parallel READ of the board: the org boundary, then the FULL projection's verdict,
    // answering that the viewer is admitted and naming no channel. GET /api/live/board/:operationId runs it through the one
    // dispatcher at the open and again every 30 s (lib/live/recheck.ts), so the stream meets every gate this read meets. The
    // verdict is getOperationById's access decision read lean (operationBoardVerdict: the same head and reader rule, no log,
    // seats, answers or drafts), fresh each time. An operation the viewer may not read (none, another org's, a PIN stub,
    // hidden) answers the ONE 404 in the same words with its one audit record, so the board stops on it; a read that failed
    // stays a 500, which the board and its re-judging hold on.
    'operation:board_admit': notFoundIs404(async ({ operationId, userId, organizationId, user }: GetDetailsPayload) => {
        await db.verifyOperationAccess(operationId, organizationId);
        const verdict = await db.operationBoardVerdict(operationId, user ?? await loadGateUserOrThrow(userId, organizationId));
        if (verdict !== 'full') {
            throw new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.not_found.denied', fields: { organizationId, operationId } });
        }
        return { admitted: true as const };
    }),

    // Fetch-back for the id-only operation_alert broadcast: the org gate, then the parent op's FULL projection's verdict (a
    // stub or a hidden op answers null), read lean as the board's admission reads it (operationBoardVerdict: the same head and
    // reader rule on the list select, no log, texts, seat counts or guest labels), fresh each time. The host org is the org
    // gate's own answer (verifyOperationAccess, which getOperationAlertById ran).
    'operation:get_alert': async ({ alertId, userId, organizationId, user }: { alertId: string; userId?: number; organizationId: string; user?: User }) => {
        const alert = await db.getOperationAlertById(alertId, organizationId);
        if (!alert) return null;
        const viewer = user ?? await loadGateUserOrThrow(userId, organizationId);
        if (await db.operationBoardVerdict(alert.operationId, viewer) !== 'full') return null;
        // An access gone between the two (an ally removed) answers as a hidden operation's alert does.
        const hostOrgId = await db.verifyOperationAccess(alert.operationId, organizationId).then((a) => a.hostOrgId, () => null);
        if (hostOrgId === null) return null;
        // The sender is the host's member, stored by name; another org's reader is never sent it.
        return hostOrgId === viewer.organizationId ? alert : { ...alert, senderName: null };
    },

    // The guard: host staff, Planning or Scheduled only.
    'operation:delete': phased('operation:delete', async (p: OpPayload, g) => removeOperation(g.operationId, p.userId, g.hostOrgId)),

    'operation:update': phased('operation:update', async ({ updates, userId, user }: UpdatePayload, g) => {
        // A code that changes meets the minimum; one left as it was (an older, shorter code) is not judged again.
        const nextCode = updates && typeof updates === 'object' ? (updates as { joinCode?: unknown }).joinCode : undefined;
        if (nextCode !== undefined && nextCode !== g.op.joinCode) assertJoinCodeStrength(nextCode, g.hostOrgId);
        // A brief field that changes detaches a series instance; a moved time does not. A refused write takes it back.
        const detached = await stampDetachedOnOrderEdit(g, updates);
        // The order's links are walked as the dispatcher's member (a link they may not make saves as words).
        let result: OperationMutationResult | null;
        try {
            result = await db.updateOperationDetails(g.operationId, updates, userId, g.hostOrgId, user ?? null) as unknown as OperationMutationResult | null;
        } catch (err) {
            if (detached) await clearDetachedStamp(g);
            throw err;
        }
        await mirrorOrderToDiscord(g.operationId, g.hostOrgId, updates, result);
        return result;
    }, { cls: (p) => updateClassOf(p.updates) }),

    // ── A repeating operation ──────────────────────────────────────────────────────
    // A published operation becomes the first instance.
    'operation:make_series': managePhased('operation:make_series', async (p: OpPayload & MakeSeriesInput, g) => {
        const made = await makeSeries(g, p, p.userId);
        void fillSeriesSoon(g.hostOrgId, made.seriesId);
        return made;
    }),
    // update: the series, from the allowlist, then each future unbroken instance through the op's own writer, as the dispatcher's member.
    'operation:update_series': managePhased('operation:update_series', async (p: OpPayload & UpdateSeriesInput, g) => {
        const updated = await updateSeries(g, p, p.userId, p.user ?? null, (operationId, updates) => mirrorOrderToDiscord(operationId, g.hostOrgId, updates, null));
        if (updated.fillResumes && g.op.seriesId) void fillSeriesSoon(g.hostOrgId, g.op.seriesId);
        return updated;
    }),
    // stop: the row, then each future unbroken instance through the ONE delete path.
    'operation:stop_series': managePhased('operation:stop_series', async (p: OpPayload, g) =>
        stopSeries(g, p.userId, (operationId) => removeOperation(operationId, p.userId, g.hostOrgId, { seriesStop: true }))),

    // Manual repost / first post of the announcement embed.
    'operation:repost_announcement': phased('operation:repost_announcement', async ({ channelId }: RepostAnnouncementPayload, g) => {
        if (g.op.status === OperationStatus.Planning) throw new Error(PUBLISH_FIRST);
        const organizationId = g.hostOrgId;
        const targetChannel = normaliseDiscordSnowflake(channelId, 'the announcement channel') ?? g.op.discordAnnouncementChannelId;
        if (!targetChannel) throw new Error('No Discord channel selected for this announcement.');
        const channelChanged = !!g.op.discordAnnouncementChannelId && !!g.op.discordAnnouncementMessageId && targetChannel !== g.op.discordAnnouncementChannelId;
        const input = await buildAnnouncementEmbedInput(g.operationId, organizationId);
        if (!input) throw new Error('Could not load operation details for announcement.');
        if (g.op.discordAnnouncementMessageId && !channelChanged && targetChannel === g.op.discordAnnouncementChannelId) {
            const editResult = await editOperationAnnouncementEmbed(targetChannel, g.op.discordAnnouncementMessageId, input, organizationId);
            if (editResult.ok) return { ok: true, messageId: g.op.discordAnnouncementMessageId, channelId: targetChannel, mode: 'edited' };
            if (!editResult.gone) return { ok: false, error: editResult.error || 'Edit failed.' };
        }
        if (channelChanged && g.op.discordAnnouncementMessageId && g.op.discordAnnouncementChannelId) {
            await deleteDiscordChannelMessage(g.op.discordAnnouncementChannelId, g.op.discordAnnouncementMessageId, organizationId);
        }
        const post = await postOperationAnnouncementEmbed(targetChannel, input, organizationId, { pingRoleId: await getOperationAnnouncePingRoleId(organizationId) });
        if (!post.messageId) return { ok: false, error: post.error || 'Post failed.' };
        await db.supabase.from('operations')
            .update({ discord_announcement_channel_id: targetChannel, discord_announcement_message_id: post.messageId })
            .eq('id', g.operationId)
            .eq('organization_id', organizationId);
        return { ok: true, messageId: post.messageId, channelId: targetChannel, mode: 'posted' };
    }),

    // The operation's own Discord voice channel, for anyone the operation's projection shows it to (the Comms and Run tabs, the
    // debrief); its link, the worker's count, the removal offer. An ally's reader is told nothing (the guild is the host's). Anyone
    // but the staff who may Make one is answered from one narrow read in THEIR org, before the operation's gate: no channel row there
    // (an org with no bot, an ally's, another org's, a missing id) is "none", which says nothing about the operation. The full gate
    // runs only when there is a channel to show, or for the staff who may Make one. Security stage 3, LOW 2: every viewer gets one
    // answer for an operation they may not see, whatever the cause: "none" for anyone the narrow read answers, the ONE 404 (missing,
    // another org's, hidden) for the staff.
    'operation:get_discord_channel': notFoundIs404(async ({ operationId, userId, organizationId, user }: GetDetailsPayload): Promise<OpDiscordChannelRead> => {
        if (!organizationId) throw new Error('operation:get_discord_channel: organizationId is required');
        const viewer = user ?? await loadGateUserOrThrow(userId, organizationId);
        // Make is the staff's (operations:manage, the act's own gate); anyone else is told only that there is none.
        const mayMake = permissionSatisfied(viewer.permissions, 'operations:manage');
        // The cheap read's row (this org's), handed on to the channel read below so it is not read twice.
        let known: OpChannelRow | undefined;
        if (!mayMake) {
            const row = OPERATION_ID_SHAPE.test(String(operationId)) ? await readOpChannelRow(organizationId, operationId) : null;
            if (row === null) return { channel: null };
            known = row;
        }
        const { hostOrgId } = await db.verifyOperationAccess(operationId, organizationId);
        // An operation this viewer may not open answers exactly as one with no channel, so the cheap read above never tells a hidden
        // operation with a channel from one without (a failed read still throws); for the staff, exactly as a missing one. The
        // verdict's head is the board's admission read (none, the stub, or the record and the reader rule), with none of the
        // decoration a screen reads: the handler uses the verdict, the status and the PIN flag alone.
        const head = await db.operationVerdictOf(operationId, viewer);
        if (head.verdict === 'none' && mayMake) throw operationNotFound(organizationId, operationId);
        if (head.verdict !== 'full' || hostOrgId !== organizationId) return { channel: null };
        const op = head.op;
        // Roster only: a PIN operation offers no channel, not even one whose removal failed (the guild can join it).
        if (op.isSpecial === true) return { channel: null };
        const channel = await readOpChannel(hostOrgId, operationId, op.status, known);
        if (channel !== null) return { channel };
        return { channel: null, makeable: mayMake && await opChannelMakeable(hostOrgId, op.status, false) };
    }),

    // The staff's acts on it: `make` (Retry, a repeating op's Make) once published and before it concludes; `remove` after it
    // concludes, ours only, the count the person was shown unmoved.
    'operation:discord_channel': phased('operation:discord_channel', async (p: OpPayload & { act?: unknown; expectedCount?: unknown }, g): Promise<OpDiscordChannelMade | OpDiscordChannelRemoved> => {
        if (g.callerOrg !== g.hostOrgId) throw new SecurityDenial('Operation not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: g.callerOrg, operationId: g.operationId, fn: 'operation:discord_channel' } });
        if (p.act === 'make') {
            if (g.op.status !== OperationStatus.Scheduled && g.op.status !== OperationStatus.Active) throw new BadRequest(PUBLISH_FIRST);
            const made = await makeOpChannel(g.hostOrgId, g.operationId, p.userId);
            if (made.ok) {
                await pointAnnouncementAt(g, made.channelId);
                return { ok: true, channelId: made.channelId };
            }
            throw new BadRequest('words' in made ? made.words
                : made.skipped === 'off' ? OP_CHANNEL_WORDS.botOff
                    : made.skipped === 'pin' ? OP_CHANNEL_WORDS.pin
                        : OP_CHANNEL_WORDS.noCategory);
        }
        if (p.act === 'remove') {
            const removed = await removeOpChannel(g.hostOrgId, g.operationId, g.op.status, p.expectedCount);
            if (removed.ok) return { ok: true };
            return { ok: false, words: removed.words, ...(removed.inChannel !== undefined ? { inChannel: removed.inChannel } : {}) };
        }
        throw new BadRequest('Nothing to do.');
    }),

    // The ONLY status writer: transitions, the checklist, a deputy's two moves.
    'operation:update_status': phased('operation:update_status', async (p: UpdateStatusPayload, g) =>
        moveStatus(g, p.status, { userId: p.userId, user: p.user }, { createDiscordEvent: !!p.createDiscordEvent })),

    // ── The roster and the seats ────────────────────────────────────────────────────────────────
    // operation:join is the PIN entry: onto the roster with no seat; the code only when the
    // caller sees the stub.
    'operation:join': phased('operation:join', async (p: JoinPayload, g) => {
        await assertPinCode(g, p.joinCode, p.userId);
        return db.joinOperation(g.operationId, p.userId, p.joinCode, p.organizationId, { codeRequired: false });
    }, { pinEntry: true }),

    'operation:leave': phased('operation:leave', async (p: LeavePayload, g) => {
        const tid = typeof p.targetUserId === 'number' ? p.targetUserId : p.userId;
        if (tid !== p.userId) {
            // Taking someone else off is the operation's staff's — or, for their OWN org's members only, an accepted
            // ally's officer's (the rework's allyOwn). Anyone else is refused.
            if (g.allyOwn) assertAllyOwnTarget(g, await memberOrgOf(tid), tid);
            else if (!g.flags.staff) {
                throw refusedDenial("Removing other participants is for the operation's staff.", {
                    auditEvent: 'authz.permission_denied',
                    fields: { organizationId: p.organizationId, userId: p.userId, operationId: g.operationId, targetUserId: tid },
                });
            }
            // Past the debrief lock a money operation's roster is final, and its split with it; taking someone off is refused
            // in the money class's words, as adding someone is. A member's own leave never reaches a concluded operation
            // (assertSelfMayLeave).
            if (g.op.status === OperationStatus.Concluded && g.lock.locked && await db.operationTracksMoney(g.operationId, g.hostOrgId)) {
                assertClassAdmits('money', g.op, g.lock, viewerOf(p.user));
            }
            const removed = await db.leaveOperation(g.operationId, tid, p.organizationId, 'officer', p.userId);
            if (removed) {
                // The notice's org alone, read lean (the full member read was made only for it); none when it cannot be read.
                const recipientOrg = await memberOrgOf(tid).catch(() => null);
                if (recipientOrg) {
                    await db.createNotification(recipientOrg, tid, {
                        type: 'operation_removed',
                        title: 'Removed from an operation',
                        body: 'You were removed from an operation.',
                        link: 'operations',
                        metadata: { operationId: g.operationId },
                        category: 'ops_duty',
                        source: 'operation',
                        sourceId: String(g.operationId),
                    }).catch(() => { /* best-effort */ });
                }
            }
            return removed;
        }
        // A member leaving is held to the record's rule (selfLeaveBlock) and is pre-live only.
        return db.leaveOperation(g.operationId, tid, p.organizationId, 'self', p.userId);
    }),

    // Claim a seat = RSVP = check-in. Moves are atomic; the database holds capacity and one seat each.
    // A PIN op's stub takes the code here too.
    'operation:claim_seat': phased('operation:claim_seat', async (p: SeatPayload, g) => {
        await assertPinCode(g, p.joinCode, p.userId);
        await seats.assertClaimable(g.operationId, p.slotId, g.flags.staff || g.flags.deputy);
        // A seat's certificate warns, in words, with the seat left free; a confirm takes it and the log says who decided. An ally's
        // member is never assessed: their certificates are another org's. The refusal is the warning, never the answer. A press on
        // the seat they already hold moves nothing, so it warns of nothing and writes no line (null from the read).
        const short = g.callerOrg === g.hostOrgId ? await seats.seatCertificateShort(g.hostOrgId, g.operationId, p.slotId, p.userId) : null;
        if (short && p.acceptUncertified !== true) throw seats.seatNeedsCertDenial(short, { organizationId: g.hostOrgId, operationId: g.operationId, userId: p.userId });
        const r = await takeSeatClosingOwnAsk(g, p.slotId, p.userId, p.userId);
        if (short) await seats.logSeatDecision(g.hostOrgId, g.operationId, short, p.userId, p.userId);
        await clearIntent(g.hostOrgId, g.operationId, p.userId);
        await afterSeatTaken(g, p.userId, r.slotId);
        if (g.callerOrg !== g.hostOrgId) await tellGuestSeatTaken(g, p.userId);
        await broadcast(g);
        return r;
    }, { pinEntry: true }),

    // ── The rework: joining needs no seat; Maybe and Can't are 021's own list ─────
    // "I'm in" (+ "Role I'd like") puts the caller on the roster; Maybe / Can't is an answer, never a roster row. The
    // PIN stub is refused here (the code is operation:join's); Concluded is the live class's refusal.
    'operation:set_intent': phased('operation:set_intent', async (p: IntentPayload, g) =>
        db.setOperationIntent({
            operationId: g.operationId,
            hostOrgId: g.hostOrgId,
            callerOrg: g.callerOrg,
            status: g.op.status,
            userId: p.userId,
            onRoster: g.flags.onRoster,
            intent: p.intent,
            role: p.role,
        })),

    // An Ask-first seat (021): the member asks; the request is owed work for command (with every resolve path in
    // lib/db/opSeats.ts). One open request per member per operation.
    'operation:request_seat': phased('operation:request_seat', async (p: SeatPayload, g) => {
        const ask = await seats.requestSeat(g.hostOrgId, g.operationId, p.slotId, p.userId);
        // An ally's officer is owed it only when the operation opens to them in full as the guard reads them now (no bypass).
        await db.notifySeatAsk(g.hostOrgId, g.operationId, ask, { ownerId: g.op.ownerId, status: g.op.status },
            (userId, memberOrg) => memberSeesOperation(g, userId, { memberOrg }));
        // Closed while its notices were being written (answered, withdrawn, filled, the operation closed)? Read again.
        await seats.settleAskAfterNotice(g.hostOrgId, g.operationId, ask);
        await broadcast(g);
        return { askId: ask.id, slotId: ask.slotId };
    }),
    'operation:withdraw_seat_request': phased('operation:withdraw_seat_request', async (p: OpPayload, g) => {
        const r = await seats.withdrawSeatRequest(g.hostOrgId, g.operationId, p.userId);
        if (r.withdrawn > 0) await broadcast(g);
        return r;
    }),
    // Command answers: the staff, a live deputy, or an accepted ally's officer for their OWN org's member (allyOwn).
    // Approve seats them through operation_take_seat (the request promoted in place; a full seat refused in words, the
    // request left open); decline deletes it. Either way the request's notices resolve (user:<id>) and the asker hears.
    'operation:answer_seat_request': phased('operation:answer_seat_request', async (p: AnswerAskPayload, g) => {
        const ask = await seats.readAsk(g.operationId, p.askId);
        assertAllyOwnTarget(g, ask.askerOrg, ask.userId);
        if (p.approve === true) {
            await seats.assertSeatableMember(g.operationId, g.hostOrgId, ask.userId,
                (userId, memberOrg) => memberSeesOperation(g, userId, { as: 'roster', memberOrg }));
            const short = await officerSeatShort(g, ask.slotId, ask.userId, ask.askerOrg);
            // Still a request? Withdrawn or answered by someone else since it was read, the take would seat them
            // against a request that is gone (it inserts a seat when no request is left to promote).
            await seats.readAsk(g.operationId, ask.id);
            const r = await seats.takeSeat(g.hostOrgId, g.operationId, ask.slotId, ask.userId, p.userId);
            if (short) await seats.logSeatDecision(g.hostOrgId, g.operationId, short, ask.userId, p.userId);
            await seats.resolveAsks(g.hostOrgId, [ask], { by: 'user', userId: p.userId });
            await clearIntent(g.hostOrgId, g.operationId, ask.userId);
            await db.notifyAskOutcome(g.hostOrgId, g.operationId, [ask.userId], 'approved');
            await afterSeatTaken(g, ask.userId, r.slotId);
            if (ask.askerOrg !== g.hostOrgId) await tellGuestSeatTaken(g, p.userId);
            await broadcast(g);
            return { askId: ask.id, approved: true, slotId: r.slotId };
        }
        if (p.approve !== false) throw new Error('Approve or decline the request.');
        await seats.declineAsk(g.hostOrgId, g.operationId, ask, p.userId);
        await db.notifyAskOutcome(g.hostOrgId, g.operationId, [ask.userId], 'declined');
        await broadcast(g);
        return { askId: ask.id, approved: false };
    }),

    // Only the seat goes, before go-live and during RUN alike: a seat is optional, so the roster keeps you, your "I'm
    // in" and the role you asked for; during RUN your seat time stops. Leaving the operation is set_intent (Maybe /
    // Can't) or operation:leave.
    'operation:release_seat': phased('operation:release_seat', async (p: SeatPayload, g) => {
        const slotId = await seats.leaveSeat(g.hostOrgId, g.operationId, p.userId, p.userId);
        await broadcast(g);
        return { left: false, slotId };
    }),

    // The commander's override: seat or unseat someone, the officer recorded as the actor. Only someone
    // who can open operations (never a Client, by role id) and would open THIS one once seated (the op
    // gate's own verdict, in their org) — refused in one sentence otherwise.
    'operation:assign_slot': phased('operation:assign_slot', async (p: SeatPayload, g) => {
        const target = await seats.assertSeatableMember(g.operationId, g.hostOrgId, typeof p.targetUserId === 'string' ? Number(p.targetUserId) : p.targetUserId,
            (userId, memberOrg) => memberSeesOperation(g, userId, { as: 'roster', memberOrg }));
        assertAllyOwnTarget(g, target.organizationId, target.userId);
        const short = await officerSeatShort(g, p.slotId, target.userId, target.organizationId);
        const r = await takeSeatClosingOwnAsk(g, p.slotId, target.userId, p.userId);
        if (short) await seats.logSeatDecision(g.hostOrgId, g.operationId, short, target.userId, p.userId);
        await clearIntent(g.hostOrgId, g.operationId, target.userId);
        await afterSeatTaken(g, target.userId, r.slotId);
        if (target.userId !== p.userId) await db.notifyOperationPeople(g.hostOrgId, g.operationId, [target.userId], seatNotice(g.op.status));
        if (target.organizationId !== g.hostOrgId) await tellGuestSeatTaken(g, p.userId);
        await broadcast(g);
        return r;
    }),
    'operation:remove_slot_assignment': phased('operation:remove_slot_assignment', async (p: SeatPayload, g) => {
        // A positive integer only (withGuestTargets has read plain digits and a key already): Number([4]) is 4.
        const target = p.targetUserId;
        if (!isPersonId(target)) throw new Error('Pick who to unseat.');
        if (g.allyOwn) assertAllyOwnTarget(g, await memberOrgOf(target), target);
        const slotId = await seats.leaveSeat(g.hostOrgId, g.operationId, target, p.userId);
        if (slotId !== null && target !== p.userId) await db.notifyOperationPeople(g.hostOrgId, g.operationId, [target], seatNotice(g.op.status));
        await broadcast(g);
        return { slotId };
    }),

    // On the roster without a seat: assign_slot's rule — someone who can open operations (never a Client, by
    // role id) and would open THIS one once on its roster (the op gate's own verdict, in their org), refused in
    // the roster's words otherwise. A roster row on someone it stays hidden from is a notice they can never
    // open and a name on the list they are kept off.
    'operation:add_participant': phased('operation:add_participant', async (p: TargetPayload, g) => {
        const target = await seats.assertSeatableMember(g.operationId, g.hostOrgId, typeof p.targetUserId === 'string' ? Number(p.targetUserId) : p.targetUserId,
            (userId, memberOrg) => memberSeesOperation(g, userId, { as: 'roster', memberOrg }), 'roster');
        assertAllyOwnTarget(g, target.organizationId, target.userId);
        const r = await db.addOperationParticipant(g.operationId, target.userId, p.userId, p.organizationId);
        await clearIntent(g.hostOrgId, g.operationId, target.userId);
        return r;
    }),
    // Attendance only: a seat is claimed, a ship is a hull booking.
    'operation:update_participant': phased('operation:update_participant', async (p: UpdateParticipantPayload, g) =>
        db.updateOperationParticipant(g.operationId, p.targetUserId, { attendanceStatus: p.updates?.attendanceStatus }, p.organizationId)),
    'operation:toggle_ready': phased('operation:toggle_ready', async (p: OpPayload, g) =>
        db.toggleParticipantReady(g.operationId, p.userId, p.organizationId)),
    'operation:update_participant_live_status': phased('operation:update_participant_live_status', async (p: LiveStatusPayload, g) => {
        if (!OPERATION_LIVE_STATUSES.includes(p.liveStatus)) throw new Error(db.RUN_WORDS.elementStatus);
        return db.updateParticipantLiveStatus(g.operationId, p.userId, p.liveStatus, p.organizationId);
    }),
    'operation:reset_readiness': phased('operation:reset_readiness', async (p: OpPayload, g) =>
        db.resetOperationReadiness(g.operationId, p.organizationId)),

    // Hulls through fleet_bookings: the owner books for the operation's window; an overlap is Postgres's.
    // No free-text hull is written.
    'operation:bring_hull': phased('operation:bring_hull', async (p: HullPayload, g) => {
        const r = await seats.bringHull({
            hostOrgId: g.hostOrgId,
            operationId: g.operationId,
            slotId: p.slotId,
            userShipId: p.userShipId,
            window: { startsAt: g.op.scheduledStart, endsAt: g.op.scheduledEnd },
            actor: fleetActorOf(p),
        });
        await broadcast(g);
        return r;
    }),
    'operation:withdraw_hull': phased('operation:withdraw_hull', async (p: HullPayload, g) => {
        const r = await seats.withdrawHull({ hostOrgId: g.hostOrgId, operationId: g.operationId, slotId: p.slotId, actor: fleetActorOf(p), staff: g.flags.staff });
        await broadcast(g);
        return r;
    }),

    // ── Money (host only, until the debrief locks) ───────────
    'operation:add_uec': phased('operation:add_uec', async (p: AddUecPayload, g) =>
        db.addOperationUec(g.operationId, p.amount, p.reason, p.userId, p.organizationId)),
    'operation:add_cost': phased('operation:add_cost', async (p: AddCostPayload, g) =>
        db.addOperationCost(g.operationId, p.amount, p.category, p.description, p.userId, p.organizationId)),
    'operation:set_payout_mode': phased('operation:set_payout_mode', async (p: SetPayoutModePayload, g) =>
        db.setOperationPayoutMode(g.operationId, p.mode, p.userId, p.organizationId)),
    'operation:set_payout_splits': phased('operation:set_payout_splits', async (p: SetPayoutSplitsPayload, g) =>
        db.setOperationPayoutSplits(g.operationId, p.splits, p.userId, p.organizationId)),
    // operation:toggle_payout_paid stays retired. The paid mark by hand is a new act: only while Finances is off, never on
    // a settled operation, a mark that moves no money (the writer's refusals).
    'operation:set_payout_paid': phased('operation:set_payout_paid', async (p: SetPayoutPaidPayload, g) => {
        const r = await db.setParticipantPayoutPaid(g.hostOrgId, g.operationId, p.targetUserId, p.paid, p.userId);
        await broadcast(g);
        return r;
    }),

    // ── RUN ────────────────────────────────────────────────────────────────────────────────────
    'operation:timeline_add': phased('operation:timeline_add', async (p: TimelineAddPayload, g) => {
        await db.addTimelineNote(g.operationId, p.entry, p.userId, g.flags, g.callerOrg);
        await broadcast(g);
    }),
    'operation:update_live_status': phased('operation:update_live_status', async (p: LiveStatusPayload, g) => {
        if (!OPERATION_LIVE_STATUSES.includes(p.liveStatus)) throw new Error(db.RUN_WORDS.elementStatus);
        return db.updateLiveStatus(g.operationId, p.liveStatus, p.userId, g.hostOrgId);
    }),
    'operation:set_element_status': phased('operation:set_element_status', async (p: ElementStatusPayload, g) => {
        await db.setElementStatus(g.operationId, p.slotId, p.liveStatus ?? null, p.userId);
        await broadcast(g);
    }),
    'operation:advance_phase': phased('operation:advance_phase', async (p: OpPayload, g) => {
        if (g.op.status !== OperationStatus.Active) throw new Error(OPERATION_PHASE_WORDS.notLive);
        const r = await db.advancePhase(g.operationId, p.userId, g.callerOrg);
        await broadcast(g);
        return r;
    }),
    'operation:nudge': phased('operation:nudge', async (p: NudgePayload, g) =>
        db.nudgeOperationMembers(g.hostOrgId, g.operationId, p.targetUserIds, g.op.status)),
    'operation:issue_order': phased('operation:issue_order', async (p: OrderPayload, g) => {
        await db.issueOrder(g.operationId, p.section, p.text, p.userId, g.op.status);
        await broadcast(g);
    }),
    'operation:broadcast_alert': phased('operation:broadcast_alert', async (p: BroadcastAlertPayload, g) => {
        const message = db.operationAlertTextOf(p.message, g.callerOrg, g.operationId);
        // The sender's name: the dispatcher's own member's, or read lean, never the full member read.
        const senderName = typeof p.user?.name === 'string' && p.user.name !== '' ? p.user.name : (await db.actorNameOf(p.userId, '')) || undefined;
        await db.broadcastOperationAlert(g.operationId, message, p.organizationId, senderName);
        await db.logOperationEntry(g.operationId, 'ALERT', `Operations Alert: ${message}`, p.userId, undefined, p.organizationId);
        await broadcast(g);
    }),

    // ── RUN deputies: the staff name them; they go live, close and run ───────────────────
    // A deputy must be able to open THIS operation as its deputy (the op gate's own verdict): a grant on
    // someone it stays hidden from is one they can never use — refused in one sentence.
    'operation:grant_run': phased('operation:grant_run', async (p: GrantPayload, g) => {
        const r = await db.grantRun(g.hostOrgId, g.operationId, p.targetUserId, p.userId, (userId) => memberSeesOperation(g, userId, { as: 'deputy' }));
        if (r.granted && typeof p.targetUserId === 'number') {
            await db.notifyOperationPeople(g.hostOrgId, g.operationId, [p.targetUserId], DEPUTY_NOTICE);
        }
        await broadcast(g);
        return r;
    }),
    'operation:revoke_run': phased('operation:revoke_run', async (p: GrantPayload, g) => {
        const r = await db.revokeRun(g.hostOrgId, g.operationId, p.targetUserId);
        await broadcast(g);
        return r;
    }),

    // ── The reads behind the seat and deputy pickers: who could be chosen (ids only) ──────────────────
    // On an operation: its staff get the seats and the deputies; a live deputy (who seats people while it
    // runs) the seats only; an accepted ally's officer (allyOwn) the seats among their OWN org's members only (the
    // target check every allyOwn write makes); anyone else is refused. Answered the way assign_slot and grant_run answer.
    'operation:get_eligible_members': phased('operation:get_eligible_members', async (p: OpPayload, g) => {
        if (g.allyOwn) {
            if (!g.callerOrg) throw new Error('operation:get_eligible_members: callerOrg is required');
            return eligible.eligibleOwnOrgMembers({ memberOrg: g.callerOrg, hostOrgId: g.hostOrgId, op: g.op });
        }
        if (!g.flags.staff && !g.flags.deputy) {
            throw new SecurityDenial(OPERATION_PHASE_WORDS.staffOnly, {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId: p.organizationId, operationId: g.operationId, action: 'operation:get_eligible_members' },
            });
        }
        const seesPolicy = grantingPolicyMemo();
        const picks = await eligible.eligibleMembers({
            hostOrgId: g.hostOrgId,
            op: g.op,
            deputies: g.flags.staff,
            // One read of each org's office policy for the whole candidate walk, never one per member.
            seesAlly: (userId, memberOrg) => memberSeesOperation(g, userId, { as: 'roster', memberOrg, grantingPolicy: seesPolicy }),
        });
        // An accepted ally's member is offered by their guest key (the roster's own), never their user id.
        return { ...picks, seat: await guestIdsForReader(g.operationId, g.hostOrgId, picks.seat) };
    }),
    // The seat-filling panel's sortie counts, for those who can already assign the seat: the operation's staff and a
    // live RUN deputy of the host (hostOnly refuses an ally). Sorties only, never a rate; the host org's own members on
    // this roster only (a guest gets none), on the operations the session member may open in full (a deputy or an owner
    // without operations:manage counts none above their clearance or caveats, nor a draft or PIN roster they are off).
    // A failed read throws: the panel draws no figure.
    'operation:get_seat_sorties': phased('operation:get_seat_sorties', async (p: OpPayload & { memberIds?: unknown }, g) => {
        if (!g.flags.staff && !g.flags.deputy) {
            throw new SecurityDenial(OPERATION_PHASE_WORDS.staffOnly, {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId: p.organizationId, operationId: g.operationId, action: 'operation:get_seat_sorties' },
            });
        }
        return { sorties: await seatSortiesOf(g.hostOrgId, g.operationId, p.memberIds, viewerOf(p.user)) };
    }),
    // The fill panel ranks holders first. The same reader and the same line as the sorties above; the certificates are the ones
    // this operation's own seats name, never the caller's list. With the Academy off the answer is null: nothing is read.
    'operation:get_seat_holdings': phased('operation:get_seat_holdings', async (p: OpPayload & { memberIds?: unknown }, g) => {
        if (!g.flags.staff && !g.flags.deputy) {
            throw new SecurityDenial(OPERATION_PHASE_WORDS.staffOnly, {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId: p.organizationId, operationId: g.operationId, action: 'operation:get_seat_holdings' },
            });
        }
        return { holdings: await seatHoldingsOf(g.hostOrgId, g.operationId, p.memberIds) };
    }),
    // One line of why from the wall, for the host's staff and a live RUN deputy (the sortie line above); a commander without the
    // award permission nominates, and a holder without operations:manage issues. Nobody is told.
    'operation:nominate_award': notFoundIs404(phased('operation:nominate_award', async (p: OpPayload & { targetUserId?: unknown; why?: unknown }, g) => {
        if (!g.flags.staff && !g.flags.deputy) {
            throw new SecurityDenial(OPERATION_PHASE_WORDS.staffOnly, {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId: p.organizationId, operationId: g.operationId, action: 'operation:nominate_award' },
            });
        }
        return nominateAward(g, p.targetUserId, p.why, p.userId);
    })),
    // The debrief's Awards panel. The map holds these to admin:award:commendation, awardPhased to operations:view, the rules to the host org and the status.
    'operation:drop_nomination': notFoundIs404(awardPhased('operation:drop_nomination', async (p: OpPayload & { nominationId?: unknown }, g) =>
        dropNomination(g, p.nominationId, p.userId))),
    'operation:issue_awards': notFoundIs404(awardPhased('operation:issue_awards', async (p: OpPayload & IssueAwardsInput, g) =>
        issueOperationAwards(g, p, { id: p.userId, permissions: viewerOf(p.user)?.permissions }))),
    'operation:get_awards': notFoundIs404(awardPhased('operation:get_awards', async (p: OpPayload, g) => readOperationAwards(g, viewerOf(p.user)))),
    // The create page, before there is an operation: who could be named a deputy at all (the create then
    // checks each pick against the operation it is about to make).
    'operation:get_eligible_deputies': async ({ organizationId, userId }: { organizationId?: string; userId: number }) => {
        if (!organizationId) throw new Error('operation:get_eligible_deputies: organizationId is required');
        return eligible.eligibleDeputyCandidates(organizationId, userId);
    },

    // The participants' hulls: the FULL projection only (a stub is refused), and only the caller's own org's members:
    // another org's person is a guest key on the roster, and their fleet record never crosses.
    'operation:get_participant_ships': async ({ operationId, userIds, userId, organizationId, user }: GetParticipantShipsPayload) => {
        // A list of members or none: anything else is a malformed ask (400 in words), never a TypeError's 500.
        if (userIds !== undefined && userIds !== null && !Array.isArray(userIds)) throw new BadRequest('Send the members as a list.');
        const { hostOrgId } = await db.verifyOperationAccess(operationId, organizationId);
        const viewer = user ?? await loadGateUserOrThrow(userId, organizationId);
        const op = await db.getFullOperationDetails(operationId, hostOrgId, viewer);
        if (!op || isOperationStub(op)) throw new Error('Operation not found');
        const participantIds = new Set((op.participants || []).map((p) => p.userId));
        const validIds = (userIds || []).filter((id) => participantIds.has(id));
        // The caller's org, never the host's: a guessed raw id of the host's member or another ally's guest names no hull.
        return db.getUserShipsByUserIds(organizationId, validIds);
    },

    // ── Joint operations: the host invites and removes; an ally removes only itself ──────────────
    'operation:invite_ally': phased('operation:invite_ally', async (p: InviteAllyPayload, g) =>
        db.inviteAllyToOperation(g.operationId, p.allyOrgId, p.userId, g.hostOrgId)),
    'operation:remove_ally': phased('operation:remove_ally', async (p: InviteAllyPayload, g) => {
        if (!g.hostMember || !g.flags.staff) {
            throw new SecurityDenial("You can't change that on this operation.", { auditEvent: 'authz.permission_denied', fields: { organizationId: p.organizationId, operationId: g.operationId } });
        }
        // The host org on either door: the host is told (its tasks lost the ally's people) and its net is the one checked.
        return db.removeAllyFromOperation(g.operationId, p.allyOrgId, p.userId, g.hostOrgId);
    }),
    // ── The order (PLAN): frozen at go-live ─────────────────────────────────────────────────────
    'operation:add_phase': phased('operation:add_phase', async (p: DataPayload, g) => {
        const r = await db.addOperationPhase(g.operationId, p.data);
        await broadcast(g);
        return r;
    }),
    'operation:update_phase': phased('operation:update_phase', async (p: PhasePayload, g) => {
        const cascade = await db.updateOperationPhase(p.phaseId, p.data ?? {}, g.operationId, g.callerOrg);
        if (p.data?.status === 'Completed' && (cascade.cascadedTasks > 0 || cascade.cascadedMilestones > 0)) {
            const parts = [];
            if (cascade.cascadedTasks > 0) parts.push(`${cascade.cascadedTasks} task(s)`);
            if (cascade.cascadedMilestones > 0) parts.push(`${cascade.cascadedMilestones} milestone(s)`);
            await db.logOperationEntry(g.operationId, 'NOTE', `Phase completed. Auto-marked ${parts.join(' and ')} as Completed.`, p.userId, undefined, p.organizationId);
        }
        await broadcast(g);
        return cascade;
    }),
    'operation:delete_phase': phased('operation:delete_phase', async (p: PhasePayload, g) => {
        await db.deleteOperationPhase(p.phaseId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:add_schedule_entry': phased('operation:add_schedule_entry', async (p: DataPayload, g) => {
        const r = await db.addScheduleEntry(g.operationId, p.data);
        await broadcast(g);
        return r;
    }),
    'operation:update_schedule_entry': phased('operation:update_schedule_entry', async (p: EntryPayload, g) => {
        await db.updateScheduleEntry(p.entryId, p.data ?? {}, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:delete_schedule_entry': phased('operation:delete_schedule_entry', async (p: EntryPayload, g) => {
        await db.deleteScheduleEntry(p.entryId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:add_task': phased('operation:add_task', async (p: DataPayload, g) => {
        const r = await db.addOperationTask(g.operationId, p.data, assigneeSeesOf(g));
        await broadcast(g);
        // Tell the assignee (if any), unless they assigned it to themselves: through the operation's notice audience
        // (only if the operation's read would show it to them now; a failed read tells nobody), filed under their OWN
        // org (a joint-op assignee may be an ally). Generic words, a deep link.
        const assignee = r?.assigned_user_id;
        if (typeof assignee === 'number' && assignee !== p.userId) {
            await db.notifyOperationPeople(g.hostOrgId, g.operationId, [assignee], OP_ASSIGNED_NOTICES.task);
        }
        return r;
    }),
    'operation:update_task': phased('operation:update_task', async (p: TaskPayload, g) => {
        await db.updateOperationTask(p.taskId, p.data ?? {}, g.operationId, g.callerOrg, assigneeSeesOf(g));
        await broadcast(g);
    }),
    'operation:delete_task': phased('operation:delete_task', async (p: TaskPayload, g) => {
        await db.deleteOperationTask(p.taskId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:add_command_node': phased('operation:add_command_node', async (p: DataPayload, g) => {
        const r = await db.addCommandNode(g.operationId, p.data, assigneeSeesOf(g));
        await db.logLiveChange(g.operationId, g.op.status, 'command', 'added a command role', p.userId);
        await broadcast(g);
        const assignee = r?.assigned_user_id;
        if (typeof assignee === 'number' && assignee !== p.userId) {
            await db.notifyOperationPeople(g.hostOrgId, g.operationId, [assignee], OP_ASSIGNED_NOTICES.command);
        }
        return r;
    }),
    'operation:update_command_node': phased('operation:update_command_node', async (p: NodePayload, g) => {
        await db.updateCommandNode(p.nodeId, p.data ?? {}, g.operationId, g.callerOrg, assigneeSeesOf(g));
        await db.logLiveChange(g.operationId, g.op.status, 'command', 'changed a command role', p.userId);
        await broadcast(g);
    }),
    'operation:delete_command_node': phased('operation:delete_command_node', async (p: NodePayload, g) => {
        await db.deleteCommandNode(p.nodeId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:add_ship_slot': phased('operation:add_ship_slot', async (p: SlotPayload, g) => {
        const r = await db.addShipSlot(g.operationId, p.data ?? {});
        await db.logLiveChange(g.operationId, g.op.status, 'admin', 'added a seat', p.userId);
        await broadcast(g);
        return r;
    }),
    'operation:update_ship_slot': phased('operation:update_ship_slot', async (p: SlotPayload, g) => {
        await db.updateShipSlot(Number(p.slotId), p.data ?? {}, g.operationId, g.callerOrg);
        await db.logLiveChange(g.operationId, g.op.status, 'admin', 'changed a seat', p.userId);
        await broadcast(g);
    }),
    // A held seat is never deleted out from under its holder ("{n} people hold seats here. Move them
    // first."); deleting an element cancels its hull booking.
    'operation:delete_ship_slot': phased('operation:delete_ship_slot', async (p: SlotPayload, g) => {
        const slotId = seats.slotIdOf(p.slotId);
        if (!slotId) throw new Error(seats.SEAT_WORDS.pickSeat);
        await seats.assertSlotNotHeld(g.operationId, slotId);
        await seats.endElementHull(g.hostOrgId, g.operationId, slotId, p.userId, g.callerOrg);
        await db.deleteShipSlot(slotId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:add_logistics': phased('operation:add_logistics', async (p: DataPayload, g) => {
        const r = await db.addLogisticsItem(g.operationId, p.data);
        await db.logLiveChange(g.operationId, g.op.status, 'admin', 'added a logistics line', p.userId);
        await broadcast(g);
        return r;
    }),
    'operation:update_logistics': phased('operation:update_logistics', async (p: LogisticsPayload, g) => {
        await db.updateLogisticsItem(p.itemId, p.data ?? {}, g.operationId, g.callerOrg);
        await db.logLiveChange(g.operationId, g.op.status, 'admin', 'changed a logistics line', p.userId);
        await broadcast(g);
    }),
    'operation:delete_logistics': phased('operation:delete_logistics', async (p: LogisticsPayload, g) => {
        await db.deleteLogisticsItem(p.itemId, g.operationId, g.callerOrg);
        await broadcast(g);
    }),
    'operation:fulfill_logistics': phased('operation:fulfill_logistics', async (p: LogisticsPayload, g) => {
        await db.fulfillLogisticsItem(p.itemId, p.quantity, p.userId, p.organizationId, g.operationId);
        await broadcast(g);
    }),

    // ── The tactical board (live; the board's own stream carries the deltas to its admitted viewers) ──
    'operation:add_board_element': phased('operation:add_board_element', async (p: AddBoardElementPayload, g) => {
        const row = await db.addBoardElement(g.operationId, p.data);
        const element = toOperationBoardElement(row);
        db.broadcastBoardAdd(g.operationId, element, p.clientNonce);
        return element;
    }),
    'operation:update_board_element': phased('operation:update_board_element', async (p: BoardElementPayload, g) => {
        // The viewers are sent what the write persisted (its allowlist), never the client's raw data.
        const changes = await db.updateBoardElement(p.elementId, p.data ?? {}, g.operationId);
        if (changes) db.broadcastBoardUpdate(g.operationId, p.elementId, changes);
    }),
    'operation:delete_board_element': phased('operation:delete_board_element', async (p: BoardElementPayload, g) => {
        await db.deleteBoardElement(p.elementId, g.operationId);
        db.broadcastBoardDelete(g.operationId, p.elementId);
    }),

    // ── DEBRIEF (Concluded, before the lock) ────────────────────────────────────────────────────
    // A contribution: anyone who can see the operation adds an observation; its staff also what to keep
    // doing and what to fix. Actions land on a person (operation:add_action).
    'operation:add_aar_entry': phased('operation:add_aar_entry', async (p: AarEntryPayload, g) => {
        const r = await debrief.addContribution(g.operationId, { category: p.data?.category, content: p.data?.content }, p.userId, g.flags.staff);
        await broadcast(g);
        return r;
    }),
    'operation:delete_aar_entry': phased('operation:delete_aar_entry', async (p: DeleteAarEntryPayload, g) => {
        await debrief.deleteContribution(g.hostOrgId, g.operationId, p.entryId, p.userId, g.flags.staff);
        await broadcast(g);
    }),
    'operation:save_debrief': phased('operation:save_debrief', async (p: DebriefTextPayload, g) => {
        await debrief.saveDebrief(g.hostOrgId, g.operationId, p.text, p.user ?? null);
        await broadcast(g);
    }),
    // The assignee must be able to open THIS operation (memberSeesOperation, the write guard's own
    // reading): owed work landed on someone who never could would be a badge nobody of theirs clears.
    'operation:add_action': phased('operation:add_action', async (p: ActionPayload, g) => {
        const r = await debrief.addAction(g.hostOrgId, g.operationId, { text: p.text, assigneeId: p.assigneeId, entryId: p.entryId }, p.userId,
            (assigneeId) => memberSeesOperation(g, assigneeId));
        await broadcast(g);
        return r;
    }),
    // Its assignee or the staff, any time (an owed action outlives the lock): resolves its notice.
    'operation:complete_action': phased('operation:complete_action', async (p: CompleteActionPayload, g) => {
        const r = await debrief.completeAction(g.hostOrgId, g.operationId, p.entryId, p.userId, g.flags.staff);
        await broadcast(g);
        return r;
    }),
    'operation:generate_aar_summary': phased('operation:generate_aar_summary', async (p: OpPayload, g) => {
        // Per-org rate limit before the Gemini call (the org's BYO key — real cost/quota).
        const aiGate = aiSummaryLimiter.check(g.hostOrgId);
        if (!aiGate.ok) throw new Error(`AI summary limit reached for this organization. Please wait ${aiGate.retryAfter}s and try again.`);
        const result = await db.generateAARDraftForOperation(g.operationId, g.hostOrgId);
        await broadcast(g);
        return result;
    }),

    // ── Operation Templates — per-org, structure-only (phases/milestones/tasks) ──────────────────
    'operation:template:list': async ({ organizationId }: TemplateListPayload) => db.listOperationTemplates(organizationId),
    'operation:template:get': async ({ id, organizationId }: TemplateGetPayload) => db.getOperationTemplate(organizationId, id),
    'operation:template:create': async ({ name, description, payload, userId, organizationId }: TemplateCreatePayload) => {
        const tpl = await db.createOperationTemplate(organizationId, userId, name, description ?? null, payload);
        await db.broadcastToOrg(organizationId, 'operation_templates_changed', { id: tpl.id });
        return tpl;
    },
    'operation:template:update': async ({ id, name, description, payload, organizationId }: TemplateUpdatePayload) => {
        const { template: tpl, written } = await db.updateOperationTemplate(organizationId, id, { name, description, payload });
        // A change that wrote nothing is signalled to nobody.
        if (written) await db.broadcastToOrg(organizationId, 'operation_templates_changed', { id: tpl.id });
        return tpl;
    },
    'operation:template:delete': async ({ id, organizationId }: TemplateDeletePayload) => {
        await db.deleteOperationTemplate(organizationId, id);
        await db.broadcastToOrg(organizationId, 'operation_templates_changed', { id });
    },
    // Builds (but does not persist) a payload from an existing operation: the org/ally boundary, then the
    // FULL projection (a stub or a hidden op is refused) before any of its text is read.
    'operation:template:from_operation': async ({ operationId, userId, organizationId, user }: TemplateFromOperationPayload) => {
        await db.verifyOperationAccess(operationId, organizationId);
        await fullOperationFor(operationId, user ?? await loadGateUserOrThrow(userId, organizationId));
        return db.extractTemplatePayloadFromOperation(organizationId, operationId);
    },
    // A file's certificate ids are the org's it was exported from: they mean nothing here, so they never land.
    'operation:template:import': async ({ name, description, payload, userId, organizationId }: TemplateCreatePayload) => {
        const tpl = await db.createOperationTemplate(organizationId, userId, name, description ?? null, withoutSeatCertificates(payload));
        await db.broadcastToOrg(organizationId, 'operation_templates_changed', { id: tpl.id });
        return tpl;
    },

    // Discord channel directory — read-only list of voice/text channels in the org's guild, used by the Comms Plan editor's
    // provider dropdown. Cached server-side for 60s; `forceRefresh: true` bypasses. Only the channels the org's members can
    // see in Discord: a hidden channel's name never reaches an operations:create holder. Could not tell is an error in words,
    // never the whole list.
    'discord:list_guild_channels': async ({ organizationId, forceRefresh }: ListGuildChannelsPayload) => {
        const { categories: _categories, ...directory } = await listGuildChannels(organizationId, { forceRefresh: !!forceRefresh });
        if (directory.error !== null) return directory;
        const open = await readOpenGuildChannels(organizationId);
        if (open === null) return { ...directory, channels: [], error: GUILD_SIGHT_UNREAD_WORDS };
        return { ...directory, channels: directory.channels.filter((c) => open.has(c.id)) };
    },
    // The whole directory, gated on admin:config:discord for the Discord settings tab: whoever configures the bot picks where it
    // posts, a staff-only channel included (EAM, alerts).
    'discord:list_channels_admin': async ({ organizationId, forceRefresh }: ListGuildChannelsPayload) => {
        return listGuildChannels(organizationId, { forceRefresh: !!forceRefresh });
    },
};


// The board, the attributed order and the all-stations call. Every `comms:*` action sits on `comms:manage`
// except the board, which is Dispatch's own gate, in a PROTECTED, Client-denied namespace that no module
// switch gates (api/services.ts). A unit's LEAD reaches comms:move, comms:call and comms:call_reach for
// their own unit without comms:manage (the dispatcher's door, lib/db/commsHear.ts commsUnitLeadCovers),
// and lib/radio.ts re-checks them authoritatively. By the time a handler runs the dispatcher has forced
// `organizationId` to the resolved tenant and `userId` / `user` to the authed caller (ACTOR_ID_FIELDS),
// refused a Client above the permission gate, and checked the gate.
//
// Handlers pass named fields through and nothing else: lib/db/comms.ts and lib/radio.ts re-check every
// value, resolve every key and member in the org, and build each row from their own allowlists.
// `targetUserIds` / `targetUserId` on comms:move are TARGET fields (never forced); lib/radio.ts loads each
// in the org, not removed, and refuses a net THAT member could not join.
//
// The legacy `admin:*_radio_channel` actions are aliases onto the net writers (api/actions/admin.ts).
import * as db from '../../lib/db.js';
import * as radio from '../../lib/radio.js';
import { getCommsBoard } from '../../lib/db/commsBoard.js';
import { securityAudit } from '../../lib/audit.js';
import { RenderableDenial, SecurityDenial } from '../../lib/errors.js';
import { permissionSatisfied } from '../../lib/permissionImplications.js';
import { isCanonicalRoom, normaliseCallBody, normaliseMoveReason } from '../../lib/commsVoice.js';
import { EAM_BODY_REFUSALS } from '../../lib/eam.js';
import { turnBotOff, turnBotOn, updateBotSettings } from '../../lib/commsBot/link.js';
import { listBindableChannels } from '../../lib/commsBot/bindings.js';
import type { CommsCallDiscordPost, DiscordChannelsRead, NetDiscordRolesRead } from '../../lib/commsBot/shapes.js';
import { BadRequest } from './badRequest.js';
import type { CommsBoardRead, CommsCallReach, CommsCallResult, CommsMoveResult, CommsNetKey, DiscordBotRead, DiscordBotTurnOff, DiscordBotTurnOn, User } from '../../types.js';

interface CommsPayload {
    organizationId: string;
    /** Dispatcher-forced to the authenticated caller. */
    userId?: number;
}

interface CreateNetPayload extends CommsPayload {
    name?: unknown;
    carrier?: unknown;
    purpose?: unknown;
    frequency?: unknown;
    callsign?: unknown;
    address?: unknown;
    port?: unknown;
    url?: unknown;
    discordChannelId?: unknown;
}

interface NetKeyPayload extends CommsPayload {
    key?: unknown;
}

interface UpdateNetPayload extends NetKeyPayload {
    patch?: unknown;
}

interface ReorderNetsPayload extends CommsPayload {
    keys?: unknown;
}

interface SetNetAccessPayload extends NetKeyPayload {
    mode?: unknown;
    rules?: unknown;
    /** The rule keys of the list the editor loaded; a stored list that differs refuses the save (409 STALE_LIST). */
    baseRuleKeys?: unknown;
}

interface BoardPayload extends CommsPayload {
    /** Injected by the dispatcher: the authed caller's own row. */
    user?: User;
}

interface MovePayload extends CommsPayload {
    targetUserIds?: unknown;
    targetUserId?: unknown;
    roomName?: unknown;
    reason?: unknown;
}

interface CallPayload extends CommsPayload {
    roomName?: unknown;
    body?: unknown;
}

/** The forced caller, as the writers' `created_by` (null only off the dispatcher, e.g. a test). */
const actorOf = (userId: unknown): number | null =>
    typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0 ? userId : null;

/** A room name is `radio-…`, at most `radio-` + a 200-character slug (lib/commsVoice.ts roomMax is the stored bound). */
const ROOM_NAME_MAX = 250;

export const createNetAction = ({ organizationId, userId, name, carrier, purpose, frequency, callsign, address, port, url, discordChannelId }: CreateNetPayload) =>
    db.createStandingNet(organizationId, actorOf(userId), { name, carrier, purpose, frequency, callsign, address, port, url, discordChannelId });

export const updateNetAction = ({ organizationId, userId, key, patch }: UpdateNetPayload): Promise<{ key: CommsNetKey }> =>
    db.updateNet(organizationId, actorOf(userId), key, patch);

export const reorderNetsAction = ({ organizationId, keys }: ReorderNetsPayload) =>
    db.reorderStandingNets(organizationId, keys);

export const deleteNetAction = ({ organizationId, key }: NetKeyPayload): Promise<{ key: CommsNetKey }> =>
    db.deleteStandingNet(organizationId, key);

export const setNetAccessAction = ({ organizationId, userId, key, mode, rules, baseRuleKeys }: SetNetAccessPayload) =>
    db.setNetAccess(organizationId, actorOf(userId), key, mode, rules, baseRuleKeys);

/**
 * comms:board — the Dispatch comms board for the CALLER (the dispatcher-injected user): `all` for a
 * comms manager, else the nets they can hear; LiveKit's reading cut to those rows.
 */
export const boardAction = ({ organizationId, user }: BoardPayload): Promise<CommsBoardRead> => {
    if (!user) {
        throw new SecurityDenial('You are not authorized to read the comms board.', {
            auditEvent: 'authz.radio.denied', fields: { organizationId, reason: 'missing_user' },
        });
    }
    return getCommsBoard(organizationId, user);
};

/**
 * comms:move — one attributed order for 1–25 members: an outcome per member (moved / asked / invited),
 * or `refused` in one sentence for every reason. Writes nothing of the caller's own. One audit record
 * per order, ids only.
 */
export const moveAction = async ({ organizationId, userId, targetUserIds, targetUserId, roomName, reason }: MovePayload): Promise<CommsMoveResult[]> => {
    const legacy = targetUserIds === undefined;
    const targets = db.parseMoveTargets({ targetUserIds, targetUserId });
    if (targets === null) throw new BadRequest('Pick 1 to 25 members to move.');
    if (typeof roomName !== 'string' || roomName.length === 0 || roomName.length > ROOM_NAME_MAX) {
        throw new BadRequest('Pick a net to move them to.');
    }
    const why = normaliseMoveReason(reason);
    if (!why.ok) throw new BadRequest(EAM_BODY_REFUSALS[why.refusal]);
    const actorId = actorOf(userId);
    if (actorId === null) throw new BadRequest('Pick a member to move.');
    const results = await radio.moveMembers(organizationId, actorId, { targetUserIds: targets, roomName, reason: why.reason });
    if (legacy && results.length === 1 && results[0].outcome === 'refused') {
        throw new RenderableDenial(radio.MOVE_REFUSED_WORDS, {
            auditEvent: 'authz.radio.move.denied',
            clientCode: 'MOVE_REFUSED',
            httpStatus: 409,
            fields: { organizationId, actorUserId: actorId, targetUserId: results[0].targetUserId, reason: 'target_cannot_join' },
        });
    }
    securityAudit({
        event: 'comms.move', outcome: 'allowed', organizationId, actorUserId: actorId, action: 'comms:move',
        targetUserIds: results.filter(r => r.outcome !== 'refused').map(r => r.targetUserId),
    });
    return results;
};

/** comms:discord_channels: the net form's channel picker, this org's guild through its bot. A failed read says so. */
export const discordChannelsAction = ({ organizationId }: CommsPayload): Promise<DiscordChannelsRead> =>
    listBindableChannels(organizationId);

/**
 * comms:net_discord_roles (1g "Who may hear it"): the Discord roles the role map grants the net's hear list. The dispatcher gates it on
 * admin:config:discord, the role map's own permission wherever it is read; this asks for comms:manage too, the net form's gate, so the
 * reader is someone who holds both.
 */
export const netDiscordRolesAction = async ({ organizationId, key, user }: BoardPayload & { key?: unknown }): Promise<NetDiscordRolesRead> => {
    if (!permissionSatisfied(user?.permissions, 'comms:manage')) {
        // The dispatcher's own answer to a member without the permission: 403, the same words.
        throw new RenderableDenial('Insufficient permissions', {
            auditEvent: 'authz.permission_denied', outcome: 'denied', clientCode: 'COMMS_MANAGE_REQUIRED', httpStatus: 403,
            fields: { organizationId, action: 'comms:net_discord_roles' },
        });
    }
    return db.readNetDiscordRoles(organizationId, key);
};

/** comms:call_reach — kit Reach's total for an all-stations call: this org's members on the net now, the sender left out. */
export const callReachAction = ({ organizationId, userId, roomName }: CallPayload): Promise<CommsCallReach> => {
    if (!isCanonicalRoom(roomName)) throw new BadRequest('Pick a net to call.');
    const senderId = actorOf(userId);
    if (senderId === null) throw new BadRequest('Pick a net to call.');
    return radio.callReach(organizationId, senderId, roomName);
};

/** comms:call — an all-stations call, pinned on the net for two hours. One audit record, ids only. */
export const callAction = async ({ organizationId, userId, roomName, body }: CallPayload): Promise<CommsCallResult & CommsCallDiscordPost> => {
    if (!isCanonicalRoom(roomName)) throw new BadRequest('Pick a net to call.');
    const text = normaliseCallBody(body);
    if (!text.ok) throw new BadRequest(EAM_BODY_REFUSALS[text.refusal]);
    const senderId = actorOf(userId);
    if (senderId === null) throw new BadRequest('Pick a net to call.');
    const result = await radio.callNet(organizationId, senderId, roomName, text.body);
    securityAudit({ event: 'comms.call', outcome: 'allowed', organizationId, actorUserId: senderId, action: 'comms:call', callId: result.callId, reached: result.reached });
    return result;
};

interface HailPayload extends CommsPayload {
    /** A TARGET field (never forced): the one member to call. */
    targetUserId?: unknown;
    roomName?: unknown;
}

/**
 * comms:hail: one member told that the caller wants them on a net, nobody else. comms:manage, or a unit's lead for their own unit
 * (the dispatcher's door; lib/radio.ts hailMember re-checks it). One audit record, ids only. Answers its reach: one person.
 */
export const hailAction = async ({ organizationId, userId, targetUserId, roomName }: HailPayload): Promise<{ reached: 1 }> => {
    if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) throw new BadRequest('Pick the member to call.');
    if (typeof roomName !== 'string' || roomName.length === 0 || roomName.length > ROOM_NAME_MAX) throw new BadRequest('Pick a net to call them to.');
    const actorId = actorOf(userId);
    if (actorId === null) throw new BadRequest('Pick the member to call.');
    const result = await radio.hailMember(organizationId, actorId, { targetUserId, roomName });
    securityAudit({ event: 'comms.hail', outcome: 'allowed', organizationId, actorUserId: actorId, action: 'comms:hail', targetUserId });
    return result;
};

interface BotSettingsPayload extends CommsPayload {
    keepOpChannels?: unknown;
}

/** The forced caller, or nothing to write under: Turn on names who pressed it on the row. */
function botActorOf(userId: unknown): number {
    const actorId = actorOf(userId);
    if (actorId === null) throw new BadRequest('Sign in again to change the bot.');
    return actorId;
}

/**
 * comms:bot_turn_on: Turn on and Check again, one idempotent act on admin:config:discord, no new permission. lib/commsBot/link.ts holds the order (the row before
 * the PATCH). A refusal is words at a 400. One audit record, ids only.
 */
export const botTurnOnAction = async ({ organizationId, userId }: CommsPayload): Promise<DiscordBotTurnOn> => {
    const actorId = botActorOf(userId);
    const answer = await turnBotOn(organizationId, actorId);
    securityAudit({ event: 'comms.bot.turn_on', outcome: answer.ok ? 'allowed' : 'refused', organizationId, actorUserId: actorId, action: 'comms:bot_turn_on' });
    if (!answer.ok) throw new BadRequest(answer.words);
    return answer.read;
};

/** comms:bot_turn_off. Off here whatever Discord does; the answer says if Discord did not finish. One audit record, ids only. */
export const botTurnOffAction = async ({ organizationId, userId }: CommsPayload): Promise<DiscordBotTurnOff> => {
    const actorId = botActorOf(userId);
    const read = await turnBotOff(organizationId, actorId);
    securityAudit({ event: 'comms.bot.turn_off', outcome: 'allowed', organizationId, actorUserId: actorId, action: 'comms:bot_turn_off' });
    return read;
};

/** comms:bot_settings: `keepOpChannels`, a boolean, and nothing else from the payload. */
export const botSettingsAction = async ({ organizationId, userId, keepOpChannels }: BotSettingsPayload): Promise<DiscordBotRead> => {
    if (typeof keepOpChannels !== 'boolean') throw new BadRequest('Say whether to keep the channels.');
    const answer = await updateBotSettings(organizationId, botActorOf(userId), { keepOpChannels });
    if (!answer.ok) throw new BadRequest(answer.words);
    return answer.read;
};

export const commsActions = {
    'comms:bot_turn_on': botTurnOnAction,
    'comms:bot_turn_off': botTurnOffAction,
    'comms:bot_settings': botSettingsAction,
    'comms:create_net': createNetAction,
    'comms:update_net': updateNetAction,
    'comms:reorder_nets': reorderNetsAction,
    'comms:delete_net': deleteNetAction,
    'comms:set_net_access': setNetAccessAction,
    'comms:discord_channels': discordChannelsAction,
    'comms:net_discord_roles': netDiscordRolesAction,
    'comms:board': boardAction,
    'comms:move': moveAction,
    'comms:call_reach': callReachAction,
    'comms:call': callAction,
    'comms:hail': hailAction,
};

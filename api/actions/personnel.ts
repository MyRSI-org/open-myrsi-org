// The member's own profile, and an officer's clear.
//
// `personnel:` is a PROTECTED, Client-denied namespace (api/services.ts). By the time a handler runs the
// dispatcher has forced `organizationId` to the resolved tenant and `userId` to the authed caller
// (ACTOR_ID_FIELDS), refused a Client above the permission gate, refused a locked org (the namespace is not
// lock-exempt, like every other org write), and checked the map; personnel:update_profile →
// user:manage:self (the member's own row, keyed on the forced userId) personnel:clear_profile_field →
// admin:user:update (clear only; the member's OWN spell, keyed on the forced userId.
//                                   there is no target field, so nobody declares or ends another's)
//                                   personnel:away_watch_count → user:manage:self (how many of the CALLER's own held watches
//                                   a spell would open, for the away dialog; keyed on the forced userId, no member id read)
//                                   personnel:record_departure → personnel:record_departure (the one personnel: action that
//                                   is lock-exempt: an org over its cap needs it to get back under)
//                                   personnel:refuse_sanction → user:manage:self (the ONE refuse action for both sources;
//                                   the row's desk permission is checked in lib/db/sanctions.ts refuseSanction)
//                                   personnel:ask_access → user:manage:self (the member's OWN ask, keyed on the forced
//                                   userId) personnel:withdraw_access_ask → user:manage:self (the member's own open ask,
//                                   claimed on id, org and the forced userId) personnel:decline_access_ask →
//                                   admin:config:roles (an org-scoped claim on an open ask; the decider is the forced
//                                   userId; lib/db/accessAsks.ts) Handlers pass NAMED fields to lib/db/memberProfiles.ts,
//                                   which re-checks every value and builds each row from its own allowlist. Nothing from the
//                                   payload is spread.
import * as db from '../../lib/db.js';
import type { MemberProfilePatch, OwnAway, OwnMemberProfile } from '../../types.js';
import { isProfileClearField } from '../../lib/memberProfile.js';
import { MEMBER_NOT_FOUND_MESSAGE } from '../../lib/db/memberProfiles.js';
import { BadRequest } from './badRequest.js';
import { refuseSanction } from '../../lib/db/sanctions.js';
import { askAccess, withdrawAccessAsk, declineAccessAsk } from '../../lib/db/accessAsks.js';

interface PersonnelPayload {
    organizationId: string;
    /** Dispatcher-forced to the authenticated caller. */
    userId?: number;
}

/** The PATCH: only the keys sent are written (MemberProfilePatch), each validated by the writer. */
interface UpdateProfilePayload extends PersonnelPayload {
    callsign?: unknown;
    intro?: unknown;
    introShown?: unknown;
    weekDays?: unknown;
    weekNote?: unknown;
    weekShown?: unknown;
    tzShown?: unknown;
    languages?: unknown;
    languagesShown?: unknown;
    craft?: unknown;
    craftShown?: unknown;
}

/** The member's own spell. Two days, 'YYYY-MM-DD', checked by the writer (lib/memberProfile.ts awayProblem). */
interface SetAwayPayload extends PersonnelPayload {
    startsOn?: unknown;
    endsOn?: unknown;
}

interface ClearProfileFieldPayload extends PersonnelPayload {
    targetUserId?: unknown;
    field?: unknown;
}

/** Record that another member has left. `memberId` is the target; `reason` is staff-only text, checked by the writer. */
interface RecordDeparturePayload extends PersonnelPayload {
    memberId?: unknown;
    reason?: unknown;
}

/** The profile keys a PATCH may carry. Anything else on the payload is ignored. */
const PROFILE_PATCH_KEYS = [
    'callsign', 'intro', 'introShown', 'weekDays', 'weekNote', 'weekShown', 'tzShown',
    'languages', 'languagesShown', 'craft', 'craftShown',
] as const;

const forcedCaller = (payload: PersonnelPayload): number => {
    const id = payload?.userId;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new Error('A signed-in member is required.');
    return id;
};

export const updateProfileAction = async (payload: UpdateProfilePayload): Promise<OwnMemberProfile> => {
    const userId = forcedCaller(payload);
    // Only the keys the caller SENT become the PATCH (own properties, from the list). The writer
    // validates each value: an over-long text or a bad callsign is refused in words, never trimmed to fit.
    const patch: Record<string, unknown> = {};
    for (const k of PROFILE_PATCH_KEYS) {
        if (Object.prototype.hasOwnProperty.call(payload, k)) patch[k] = payload[k];
    }
    return db.updateMyProfile(payload.organizationId, userId, patch as MemberProfilePatch);
};

export const clearProfileFieldAction = async (payload: ClearProfileFieldPayload): Promise<void> => {
    const clearedBy = forcedCaller(payload);
    // A target that could name no member (a string, 0, a fraction) is a 400 before any lookup, and
    // no audit record: it is a malformed request, not a cross-org probe.
    const targetUserId = payload.targetUserId;
    if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
        throw new BadRequest(MEMBER_NOT_FOUND_MESSAGE);
    }
    if (!isProfileClearField(payload.field)) throw new Error('That field cannot be cleared.');
    await db.clearProfileField(payload.organizationId, { targetUserId, field: payload.field, clearedBy });
};

/** Declare (or replace) the caller's own spell; only the two days are read from the payload. */
export const setAwayAction = async (payload: SetAwayPayload): Promise<OwnAway> => {
    const userId = forcedCaller(payload);
    return db.setAway(payload.organizationId, userId, { startsOn: payload.startsOn, endsOn: payload.endsOn });
};

/**
 * How many of the caller's OWN held watches saving this spell would open (a new spell: every one it covers; a change: those
 * in the days it adds), for the away dialog to say before Save. Self only: the member is the forced userId and only the two
 * days are read from the payload. `count` null: it could not be checked (never "none").
 */
export const awayWatchCountAction = async (payload: SetAwayPayload): Promise<{ count: number | null }> => {
    const userId = forcedCaller(payload);
    return { count: await db.awayWatchCount(payload.organizationId, userId, { startsOn: payload.startsOn, endsOn: payload.endsOn }) };
};

/** End the caller's own spell today; nothing from the payload but the forced ids. */
export const endAwayAction = async (payload: PersonnelPayload): Promise<null> => {
    const userId = forcedCaller(payload);
    return db.endAway(payload.organizationId, userId);
};

/** The departure act (lib/db/departure.ts); the caller is the forced userId. Answers the member's id. */
export const recordDepartureAction = async (payload: RecordDeparturePayload): Promise<{ memberId: number }> => {
    const by = forcedCaller(payload);
    const memberId = payload.memberId;
    if (typeof memberId !== 'number' || !Number.isSafeInteger(memberId) || memberId <= 0) throw new BadRequest(MEMBER_NOT_FOUND_MESSAGE);
    // The writer refuses a reason that is not text, or over 028's bound, in words.
    await db.recordDeparture(payload.organizationId, memberId, by, payload.reason as string | undefined);
    return { memberId };
};

interface RefuseSanctionPayload extends PersonnelPayload {
    user?: { permissions?: string[] };
    sanctionId?: unknown;
    reason?: unknown;
}

/** Refuse an owed sanction with a reason (either source); the row's desk permission decides. Answers its id. */
export const refuseSanctionAction = async (payload: RefuseSanctionPayload): Promise<{ sanctionId: string }> => {
    const by = forcedCaller(payload);
    return refuseSanction(payload.organizationId, { userId: by, permissions: payload.user?.permissions ?? [] }, { sanctionId: payload.sanctionId, reason: payload.reason });
};

interface AccessAskPayload extends PersonnelPayload {
    key?: unknown;
    reason?: unknown;
    id?: unknown;
    words?: unknown;
}

/** Ask for a widget or page the caller cannot open, with a reason. Only the key and the reason are read. */
export const askAccessAction = async (payload: AccessAskPayload): Promise<{ id: string; at: string }> => {
    const userId = forcedCaller(payload);
    return askAccess(payload.organizationId, userId, { key: payload.key, reason: payload.reason });
};

/** Withdraw the caller's own open ask. Only the id is read. */
export const withdrawAccessAskAction = async (payload: AccessAskPayload): Promise<{ id: string }> => {
    const userId = forcedCaller(payload);
    return withdrawAccessAsk(payload.organizationId, userId, payload.id);
};

/** Decline an open ask in words (admin:config:roles at the gate). Only the id and the words are read. */
export const declineAccessAskAction = async (payload: AccessAskPayload): Promise<{ id: string; outcome: 'declined' | 'granted'; message?: string }> => {
    const by = forcedCaller(payload);
    return declineAccessAsk(payload.organizationId, by, { id: payload.id, words: payload.words });
};

export const personnelActions = {
    'personnel:update_profile': updateProfileAction,
    'personnel:clear_profile_field': clearProfileFieldAction,
    'personnel:set_away': setAwayAction,
    'personnel:end_away': endAwayAction,
    'personnel:away_watch_count': awayWatchCountAction,
    'personnel:record_departure': recordDepartureAction,
    'personnel:refuse_sanction': refuseSanctionAction,
    'personnel:ask_access': askAccessAction,
    'personnel:withdraw_access_ask': withdrawAccessAskAction,
    'personnel:decline_access_ask': declineAccessAskAction,
};

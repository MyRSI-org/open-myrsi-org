// steps 2–4 (Comms) — the member's OWN voice actions: the lease the dock reports, the listening mark,
// and the answer to an order addressed to them. Every one sits on `user:manage:self` (any session) in the
// PROTECTED `radio:` namespace, which is NOT Client-denied: a Client's request net is theirs to join, to
// lease and to be invited to. What makes each safe for any session is that it only ever acts on the
// CALLER — `userId` and `organizationId` are dispatcher-forced, no payload field names a member, and
// lib/radio.ts authorises every room AS THE CALLER (the minter's floor) before anything is written:
//   radio:lease       { talk, monitors }     the dock's room set (lib/commsVoice.ts voiceLeaseSetOf)
//   radio:lease_end   {}                     the lease ends now; safe from a tab-close beacon
//   radio:set_listen  { roomName, listen }   LiveKit UpdateParticipant for the caller's own identity
//   radio:answer_move { moveId, answer }     the caller's own open, unexpired order (lib/db/commsVoice.ts)
// A malformed payload is a 400 with words (BadRequest, no audit record); a refusal is the floor's own.
import * as db from '../../lib/db.js';
import * as radio from '../../lib/radio.js';
import { isCanonicalRoom, isCommsMoveAnswer, isVoiceListen, voiceLeaseSetOf } from '../../lib/commsVoice.js';
import { BadRequest } from './badRequest.js';
import type { CommsAnswerMoveResult, VoiceLeaseResult, VoiceListen } from '../../types.js';

interface VoicePayload {
    organizationId: string;
    /** Dispatcher-forced to the authenticated caller. */
    userId?: number;
}

interface LeasePayload extends VoicePayload {
    talk?: unknown;
    monitors?: unknown;
}

interface SetListenPayload extends VoicePayload {
    roomName?: unknown;
    listen?: unknown;
}

interface AnswerMovePayload extends VoicePayload {
    moveId?: unknown;
    answer?: unknown;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The forced caller (a payload off the dispatcher has none, and is refused). */
function callerOf(userId: unknown): number {
    if (typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0) return userId;
    throw new BadRequest('Sign in again to use the radio.');
}

/** Said for a lease the dock could never send: one talk net and up to three more, each a net MyRSI makes, none twice. */
export const LEASE_SHAPE_WORDS = 'Your radio sent a set of nets it can\'t hold. Turn it off and on again.';

export const leaseAction = ({ organizationId, userId, talk, monitors }: LeasePayload): Promise<VoiceLeaseResult> => {
    const set = voiceLeaseSetOf({ talk, monitors });
    if (set === null) throw new BadRequest(LEASE_SHAPE_WORDS);
    return radio.leaseVoice(organizationId, callerOf(userId), set);
};

export const leaseEndAction = ({ organizationId, userId }: VoicePayload) =>
    radio.endVoiceLease(organizationId, callerOf(userId));

export const setListenAction = ({ organizationId, userId, roomName, listen }: SetListenPayload): Promise<{ listen: VoiceListen }> => {
    if (!isCanonicalRoom(roomName)) throw new BadRequest('Pick a net.');
    if (!isVoiceListen(listen)) throw new BadRequest(radio.LISTEN_REFUSED_WORDS);
    return radio.setListen(organizationId, callerOf(userId), roomName, listen);
};

export const answerMoveAction = ({ organizationId, userId, moveId, answer }: AnswerMovePayload): Promise<CommsAnswerMoveResult> => {
    if (typeof moveId !== 'string' || !UUID_RE.test(moveId) || !isCommsMoveAnswer(answer)) {
        throw new BadRequest(db.MOVE_ANSWER_UNFIT_WORDS);
    }
    return db.answerMove(organizationId, callerOf(userId), moveId, answer);
};

export const voiceActions = {
    'radio:lease': leaseAction,
    'radio:lease_end': leaseEndAction,
    'radio:set_listen': setListenAction,
    'radio:answer_move': answerMoveAction,
};

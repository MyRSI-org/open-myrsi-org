// Star Comms actions. By the time one runs, the dispatcher has verified the session, checked that the
// feature is switched on (OPTIONAL_FEATURE_NAMESPACES) and required radio:manage for every one of them.
//
// The shard settings are NOT here: they live beside the other credentials as admin:*_starcomms_config,
// so an Admin can add a key whether or not the feature is on.

import * as db from '../../lib/db.js';
import * as starcomms from '../../lib/starcomms.js';
import type { User } from '../../types.js';

/** `user` is the session's own user: the dispatcher sets it, over anything the client sent. */
interface ActorPayload { user: User }

/**
 * Run a command and record who gave it: the shard's own audit only ever sees our key. A command that may
 * have taken effect without an answer is recorded too, as unconfirmed; one the shard refused is not.
 * recordSecurityEvent never throws, so recording cannot fail the act.
 */
async function audited(action: string, user: User, details: Record<string, unknown>, run: () => Promise<void>): Promise<{ success: true }> {
    const record = (confirmed: boolean) => void db.recordSecurityEvent({
        event: action.replace(':', '.'), action, actorUserId: user.id, actorLabel: user.rsiHandle, outcome: 'allowed',
        details: confirmed ? details : { ...details, confirmed },
    });
    try {
        await run();
    } catch (e) {
        if (starcomms.mayHaveLanded(e)) record(false);
        throw e;
    }
    record(true);
    return { success: true };
}

export const starCommsActions = {
    'starcomms:status': () => starcomms.getStarCommsStatus(),

    'starcomms:operation': ({ open, user }: ActorPayload & { open?: unknown }) =>
        audited('starcomms:operation', user, { open }, () => starcomms.setStarCommsOperation(open)),

    'starcomms:acars': ({ text, alertType, user }: ActorPayload & { text?: unknown; alertType?: unknown }) =>
        audited('starcomms:acars', user, { alertType }, () => starcomms.sendStarCommsAlert(text, alertType, user.name)),

    // targetUserId is a TARGET field, so the dispatcher does not overwrite it with the caller's id.
    'starcomms:assign': ({ targetUserId, netUid, mode, user }: ActorPayload & { targetUserId?: unknown; netUid?: unknown; mode?: unknown }) =>
        audited('starcomms:assign', user, { targetUserId, netUid, mode }, () => starcomms.assignStarCommsOperator(targetUserId, netUid, mode)),
};

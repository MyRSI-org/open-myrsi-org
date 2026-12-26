import { supabase, handleSupabaseError, getSystemRoles, broadcastToOrg } from './common.js';
import { adminAdjustUserReputation } from './users.js';
import { asOnlyReputationMover } from './reputationMoves.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { LOCK_LIFT_REASON_MAX, LOCK_LIFT_SCORE, REQUEST_LOCK_FLOOR } from '../reputation.js';

/**
 * The key to the request lock. A client at REQUEST_LOCK_FLOOR or below cannot have a request raised
 * (lib/db/requests.ts), and nothing sets a score by hand (admin:adjust_rep stays retired), so before this nothing could
 * open it. `admin:lift_request_lock` (admin:user:update, Client-denied by name) is that key, and only that: it moves a
 * LOCKED CLIENT of this org to LOCK_LIFT_SCORE, one over the floor, so the lock opens and the band stays POOR. It is not
 * a score editor: no other value, no member, no client who is not locked.
 *
 * The reason is required, trimmed and refused (never cut) past LOCK_LIFT_REASON_MAX; it is kept on the client's
 * reputation history (admin:user:view_history reads it) and never reaches the log, which takes its length. One canonical
 * audit record names the actor and the client. The target is asserted in this org (a miss is a cross-org denial), and
 * the actor is refused by the system Client role id, whatever their role holds (the dispatcher refuses first).
 */

export const LOCK_LIFT_WORDS = Object.freeze({
    reason: 'Give a reason for lifting the lock.',
    reasonTooLong: `Keep the reason to ${LOCK_LIFT_REASON_MAX} characters.`,
    target: 'Name the client whose lock to lift.',
    notFound: 'Client not found in this organization.',
    clientRoleUnknown: "The org's Client role cannot be told, so nothing was changed. Try again.",
    actorIsClient: 'A client cannot lift a request lock.',
    notClient: 'Only a client has a request lock.',
    notLocked: 'This client is not locked: they can already send a request.',
});

function lockRefusal(words: string, clientCode: string, fields: Record<string, unknown>, httpStatus = 409): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'admin.client_lock.refused', outcome: 'refused', clientCode, httpStatus, fields });
}

/** The lift's reason: required, trimmed, refused (never cut) past LOCK_LIFT_REASON_MAX. */
export function lockLiftReasonOf(raw: unknown): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) throw lockRefusal(LOCK_LIFT_WORDS.reason, 'REASON_REQUIRED', {}, 400);
    if (text.length > LOCK_LIFT_REASON_MAX) throw lockRefusal(LOCK_LIFT_WORDS.reasonTooLong, 'REASON_TOO_LONG', {}, 400);
    return text;
}

export async function liftClientRequestLock(args: { organizationId: string; actorId: number; targetUserId: unknown; reason: unknown }): Promise<{ lifted: true; reputation: number }> {
    const { organizationId, actorId } = args;
    if (!organizationId) throw new Error('liftClientRequestLock: organizationId is required');
    const text = lockLiftReasonOf(args.reason);
    const targetUserId = typeof args.targetUserId === 'number' ? args.targetUserId : Number.NaN;
    if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) throw lockRefusal(LOCK_LIFT_WORDS.target, 'BAD_TARGET', { organizationId }, 400);
    const fields = { organizationId, userId: actorId, targetUserId };

    const { data, error } = await supabase.from('users').select('id, reputation, role_id')
        .in('id', [targetUserId, actorId])
        .eq('organization_id', organizationId)
        .limit(2);
    handleSupabaseError({ error, message: 'Could not read the client.' });
    const rows = (data ?? []) as Array<{ id: number; reputation: number | null; role_id: number | null }>;
    const target = rows.find((r) => r.id === targetUserId);
    const actor = rows.find((r) => r.id === actorId);
    if (!target) throw new SecurityDenial(LOCK_LIFT_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, targetUserId } });

    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number' || !Number.isSafeInteger(clientRoleId) || clientRoleId <= 0) {
        throw lockRefusal(LOCK_LIFT_WORDS.clientRoleUnknown, 'CLIENT_ROLE_UNKNOWN', fields, 503);
    }
    if (!actor || actor.role_id === clientRoleId) {
        throw new SecurityDenial(LOCK_LIFT_WORDS.actorIsClient, { auditEvent: 'authz.client_role.denied', fields: { organizationId, userId: actorId, targetUserId } });
    }
    if (target.role_id !== clientRoleId) throw lockRefusal(LOCK_LIFT_WORDS.notClient, 'NOT_A_CLIENT', fields);
    // The lock reads a missing score as 0 (assertClientMayRaiseRequest), so this does too.
    if ((target.reputation ?? 0) > REQUEST_LOCK_FLOOR) throw lockRefusal(LOCK_LIFT_WORDS.notLocked, 'NOT_LOCKED', fields);

    // Read again as the only mover of this score (lib/db/reputationMoves.ts): an outcome that lands beside the lift keeps its points.
    await asOnlyReputationMover(organizationId, targetUserId, async () => {
        const { data: now, error: nowError } = await supabase.from('users').select('reputation')
            .eq('id', targetUserId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: nowError, message: 'Could not read the client.' });
        if ((now?.reputation ?? 0) > REQUEST_LOCK_FLOOR) throw lockRefusal(LOCK_LIFT_WORDS.notLocked, 'NOT_LOCKED', fields);
        await adminAdjustUserReputation(targetUserId, LOCK_LIFT_SCORE, actorId, `Request lock lifted: ${text}`, organizationId);
    });
    securityAudit({
        event: 'admin.client_lock.lifted', outcome: 'overridden', organizationId, actorUserId: actorId,
        action: 'admin:lift_request_lock', targetUserId, reasonLength: text.length,
    });
    broadcastToOrg(organizationId, 'user_update', { userId: targetUserId });
    return { lifted: true, reputation: LOCK_LIFT_SCORE };
}

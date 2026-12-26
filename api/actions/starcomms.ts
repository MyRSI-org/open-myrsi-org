// Star Comms actions — Phase 1 reads (status/roster) + Phase 2 bounded control
// (operation open/close, ACARS, operator assign/unassign/move).
//
// Dispatched through POST /api/services, so by the time a handler runs the
// dispatcher has verified the JWT, confirmed caller.org === ctx.org, FORCED
// payload.organizationId to ctx.organizationId, forced actor-id fields to the
// authed user, enforced the features.starcomms gate, and checked comms:manage.
// Handlers therefore trust ONLY organizationId from the (server-rewritten) payload.
//
// targetUserId is a TARGET field (NOT auto-forced) — assignStarCommsOperator
// re-confirms it is in the caller's org (BOLA). senderName for ACARS is forced
// server-side to the authed user's name; the client never supplies it. Each write
// is per-org rate-limited and emitted to the security audit log, one that may have
// landed without an answer included (its own event name, `.unconfirmed`).

import * as starcomms from '../../lib/starcomms.js';
import { starCommsAcarsLimiter, starCommsWriteLimiter } from '../../lib/authRateLimit.js';
import { securityAudit, type SecurityAuditFields } from '../../lib/audit.js';
import type { User } from '../../types.js';

interface StarCommsReadPayload { organizationId?: string }
interface StarCommsOperationPayload { organizationId?: string; open?: boolean; user?: User }
interface StarCommsAcarsPayload { organizationId?: string; text?: string; alertType?: unknown; user?: User }
interface StarCommsAssignPayload { organizationId?: string; targetUserId?: number; netUid?: string; fromNetUid?: string; action?: string; user?: User }

function rateLimit(limiter: { check: (k: string) => { ok: boolean; retryAfter: number } }, organizationId: string | undefined, label: string): void {
    const gate = limiter.check(organizationId || '');
    if (!gate.ok) throw new Error(`${label} rate limit reached for this organization. Please wait ${gate.retryAfter}s and try again.`);
}

/**
 * Runs a command and files who gave it: the shard's own record only ever sees our key. One the shard refused is not filed; one
 * it may have carried out without telling us is, under its own event name, because security_events keeps one row a minute per
 * event and person and the retry's row would otherwise swallow it.
 */
async function audited<T>(
    event: string, fields: Omit<SecurityAuditFields, 'event'>, run: () => Promise<T>, outcomeOf?: (result: T) => Record<string, unknown>,
): Promise<T> {
    let result: T;
    try {
        result = await run();
    } catch (e) {
        if (e instanceof starcomms.StarCommsUnconfirmed) securityAudit({ ...fields, event: `${event}.unconfirmed` });
        throw e;
    }
    securityAudit({ ...fields, ...outcomeOf?.(result), event });
    return result;
}

export const starCommsActions = {
    'starcomms:status': ({ organizationId }: StarCommsReadPayload) => starcomms.getStarCommsStatus(organizationId),
    'starcomms:roster': ({ organizationId }: StarCommsReadPayload) => starcomms.getStarCommsRoster(organizationId),

    'starcomms:operation': async ({ organizationId, open, user }: StarCommsOperationPayload) => {
        rateLimit(starCommsWriteLimiter, organizationId, 'Star Comms');
        await audited('starcomms.operation', { organizationId, actorUserId: user?.id, action: 'starcomms:operation', open: !!open },
            () => starcomms.setStarCommsOperation(organizationId, !!open));
        return { success: true };
    },

    'starcomms:acars': async ({ organizationId, text, alertType, user }: StarCommsAcarsPayload) => {
        rateLimit(starCommsAcarsLimiter, organizationId, 'ACARS');
        const type = starcomms.starCommsAlertTypeOf(alertType);
        // senderName is FORCED to the authed user — never taken from the client.
        await audited('starcomms.acars', { organizationId, actorUserId: user?.id, action: 'starcomms:acars', alertType: type },
            () => starcomms.sendStarCommsAcars(organizationId, String(text ?? ''), user?.name || 'Dispatch', type));
        return { success: true };
    },

    // 'move' names the net they leave as well (`fromNetUid`) and answers what became of it: the panel says when they are on both.
    'starcomms:assign': async ({ organizationId, targetUserId, netUid, fromNetUid, action, user }: StarCommsAssignPayload) => {
        rateLimit(starCommsWriteLimiter, organizationId, 'Star Comms');
        // Reject an unknown action at the boundary (don't silently coerce to 'assign').
        if (action !== 'assign' && action !== 'unassign' && action !== 'move') throw new Error('Invalid assignment action.');
        const target = Number(targetUserId);
        const to = String(netUid ?? '');
        const fields = { organizationId, actorUserId: user?.id, action: 'starcomms:assign', targetUserId: target, netUid: to, assignAction: action };
        if (action === 'move') {
            const from = String(fromNetUid ?? '');
            const oldNet = await audited('starcomms.assign', { ...fields, fromNetUid: from },
                () => starcomms.moveStarCommsOperator(organizationId, target, to, from), (r) => ({ oldNet: r }));
            return { success: true, oldNet };
        }
        await audited('starcomms.assign', fields, () => starcomms.assignStarCommsOperator(organizationId, target, to, action));
        return { success: true };
    },
};

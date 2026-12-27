import { supabase } from './common.js';
import type { DiplomaticEventType } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.diplomacy' });

// --- Events ---

/**
 * Log a single diplomatic event for `orgId`'s view of `targetOrgId`.
 * Cross-org events (alliance formation, type change, dissolve) should be
 * logged twice — once per side — so each org's timeline reflects the change.
 * `health_set` is single-sided because health ratings are private.
 *
 * Logging failures are NOT fatal — the underlying mutation has already
 * committed when this is called. We warn and move on so a logs table glitch
 * can't break an alliance form / dissolve flow.
 */
export async function logDiplomaticEvent(
    orgId: string,
    targetOrgId: string,
    eventType: DiplomaticEventType,
    actorUserId: number | null,
    payload: Record<string, unknown> = {},
): Promise<void> {
    try {
        const { error } = await supabase.from('diplomatic_events').insert({
            organization_id: orgId,
            target_org_id: targetOrgId,
            event_type: eventType,
            actor_user_id: actorUserId ?? null,
            payload,
        });
        if (error) log.warn('diplomatic event log failed', { eventType, code: error.code ?? null });
    } catch (err) {
        log.warn('diplomatic event log unexpected error', { eventType, err });
    }
}

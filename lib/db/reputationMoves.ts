// A client's reputation is read, judged and set one mover at a time; the caller has decided whose it is.
import { supabase, handleSupabaseError } from './common.js';
import { adminAdjustUserReputation } from './users.js';
import { withShortLease } from './shortLease.js';

/** Said when the move could not be made just now. Nothing was moved. */
export const REPUTATION_BUSY_WORDS = "The client's reputation could not be changed just now. Try again.";

/** Runs `work` as the only mover of this client's score. */
export async function asOnlyReputationMover<T>(organizationId: string, userId: number, work: () => Promise<T>): Promise<T> {
    if (!organizationId) throw new Error('asOnlyReputationMover: organizationId is required');
    const answer = await withShortLease(`reputation:${organizationId}:${userId}`, work, { tries: 12, waitMs: 150 });
    if (!answer.held) throw new Error(REPUTATION_BUSY_WORDS);
    return answer.value;
}

/**
 * Moves a client's score by `delta` (kept within 0 and 100) from what it is when nobody else is moving it, if they are still
 * on the Client role. Answers whether it moved.
 */
export async function moveClientReputation(
    organizationId: string, userId: number, delta: number, clientRoleId: number, actorId: number, reason: string,
): Promise<boolean> {
    return asOnlyReputationMover(organizationId, userId, async () => {
        const { data, error } = await supabase.from('users').select('reputation, role_id')
            .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: REPUTATION_BUSY_WORDS });
        if (!data || data.role_id !== clientRoleId) return false;
        const next = Math.max(0, Math.min(100, (data.reputation ?? 0) + delta));
        await adminAdjustUserReputation(userId, next, actorId, reason, organizationId);
        return true;
    });
}

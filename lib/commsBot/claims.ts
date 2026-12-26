import { supabase } from '../db/common.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.commsBot.claims' });

/**
 * The bot door's stored claim. The door's memory of the interactions it started goes with the process, so an interaction captured
 * inside its signed 5 minutes and sent again after a restart would run again. Each interaction id is claimed with one insert that does
 * nothing on a conflict: the first claim writes a row, and a second, from this process or any other, writes none and is the replay.
 * Nothing here holds the interaction's token, its body or a Discord user id.
 */

/** Past the signature's 5 minutes either way, with room for the clocks: a claim this old can never meet its interaction again. */
export const CLAIM_KEPT_MS = 10 * 60_000;
/** Answered well inside Discord's 3 s: a claim slower than this is refused, never waited on. */
export const CLAIM_BOUND_MS = 1_500;
/** One org's old claims are cleared by this process at most this often, after a first claim (claim first, then the clear). */
const CLEAR_EVERY_MS = 60_000;
const CLEARED_ORGS_MAX = 10_000;

export type InteractionClaim = 'first' | 'replay' | 'failed';

const lastCleared = new Map<string, number>();

/** Test-only. */
export function _resetInteractionClaims(): void {
    lastCleared.clear();
}

/** The org's claims older than CLAIM_KEPT_MS, deleted apart from the door's answer. Quiet: a failure logs its code alone, and the
 *  next first claim a minute on tries again. One org's rows, never another's. */
function clearOldClaims(organizationId: string, nowMs: number): void {
    const last = lastCleared.get(organizationId);
    if (last !== undefined && nowMs - last < CLEAR_EVERY_MS) return;
    if (lastCleared.size >= CLEARED_ORGS_MAX) lastCleared.clear();
    lastCleared.set(organizationId, nowMs);
    const quiet = (code: unknown) => log.warn('old bot interaction claims could not be cleared', { organizationId, code: typeof code === 'string' ? code : null });
    void Promise.resolve()
        .then(() => supabase.from('bot_interaction_claims').delete()
            .eq('organization_id', organizationId)
            .lt('claimed_at', new Date(nowMs - CLAIM_KEPT_MS).toISOString()))
        .then(({ error }) => { if (error) quiet(error.code); }, () => quiet('threw'));
}

/**
 * Claim one interaction id for its org: 'first' (this is the one run), 'replay' (a claim is already there), or 'failed' (the insert
 * errored, threw or took longer than CLAIM_BOUND_MS), which the door refuses: it fails closed. Logs the code alone.
 */
export async function claimInteraction(organizationId: string, interactionId: string, nowMs: number): Promise<InteractionClaim> {
    if (!organizationId) throw new Error('claimInteraction: organizationId is required');
    const failed = (code: string | null): InteractionClaim => {
        log.warn('a bot interaction could not be claimed: refused', { organizationId, code });
        return 'failed';
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), CLAIM_BOUND_MS);
    });
    try {
        const insert = supabase.from('bot_interaction_claims')
            .upsert({ interaction_id: interactionId, organization_id: organizationId, claimed_at: new Date(nowMs).toISOString() },
                { onConflict: 'interaction_id', ignoreDuplicates: true })
            .select('interaction_id');
        const answer = await Promise.race([Promise.resolve(insert), late]);
        if (answer === 'late') return failed('timeout');
        if (answer.error) return failed(typeof answer.error.code === 'string' ? answer.error.code : null);
        if ((answer.data ?? []).length === 0) return 'replay';
        clearOldClaims(organizationId, nowMs);
        return 'first';
    } catch {
        return failed('threw');
    } finally {
        clearTimeout(timer);
    }
}

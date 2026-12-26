/** The per-member hangar ceiling and its post-insert settlement. The reasoning is unchanged; see the comments below. */
import { supabase, handleSupabaseError } from './common.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.fleet' });

/**
 * Ceiling on ONE member's hangar.
 *
 * `fleet:register_hull` (and the legacy `fleet:add_ship`) is gated `fleet:manage_own`, which seedNewOrganization
 * grants to the default Member role — the lowest privilege tier in every tenant — and the dispatcher forces the actor
 * to the caller, so a member can only fill their OWN hangar. Bounding the volume is the control; uniqueness is not:
 * owning three Auroras is a real thing a member does, and collapsing duplicates would silently delete a legitimate
 * hangar.
 */
export const USER_HANGAR_LIMIT = 1000;

/** How many ships this member already has, org-scoped. Head count — no rows returned. */
async function countUserShips(userId: number, organizationId: string): Promise<number> {
    const { count } = await supabase.from('user_ships')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('organization_id', organizationId);
    return count ?? 0;
}

export async function assertHangarHeadroom(userId: number, organizationId: string, adding: number): Promise<void> {
    const existing = await countUserShips(userId, organizationId);
    if (existing + adding > USER_HANGAR_LIMIT) {
        throw new Error(
            `Hangar limit reached: a member may hold at most ${USER_HANGAR_LIMIT} ships (currently ${existing}).`,
        );
    }
}

/**
 * Re-check the ceiling AFTER the insert and trim the overflow back off.
 *
 * assertHangarHeadroom is check-then-act: an awaited count, then a separate insert, with no transaction and no DB
 * constraint between them, so concurrent requests can all pass it. The control is compensating rather than
 * preventive — verify after the write, delete the newest rows back down to the ceiling — with two bounds: never remove
 * more than THIS request added (an unbounded trim would mass-delete history the day the limit is lowered), and newest
 * first (the rows that exist only because of the race are the newest; the actor is dispatcher-forced, so the rows in
 * reach are always the caller's own).
 */
export async function settleHangarOverflow(userId: number, organizationId: string, added: number): Promise<void> {
    const total = await countUserShips(userId, organizationId);
    const overflow = Math.min(total - USER_HANGAR_LIMIT, added);
    if (overflow <= 0) return;

    const { data: newest } = await supabase.from('user_ships')
        .select('id')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(overflow);
    const ids = (newest || []).map((r: { id: number }) => r.id);
    if (ids.length === 0) return;

    // No booking cancel here: these are hulls THIS request inserted a moment ago. Should one already hold a
    // booking, 008 / 020 refuse the delete and the settle fails closed.
    const { error } = await supabase.from('user_ships')
        .delete()
        .in('id', ids)
        .eq('user_id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to settle hangar overflow' });
    log.warn('hangar overflow settled - concurrent adds passed the ceiling check together', {
        userId, organizationId, removed: ids.length, limit: USER_HANGAR_LIMIT,
    });
}

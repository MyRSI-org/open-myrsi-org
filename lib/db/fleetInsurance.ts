/**
 * A destroyed hull's insurance claim. The claim lives on the hull (user_ships.insurance_opened_at / insurance_due_at;
 * 039's user_ships_insurance_shape admits it only on a destroyed hull). The org's claim timer is `settings` key
 * `fleetConfig` → `{ claimDays: 1.90 }` (absent: no timer, each claim settled by hand), written only by
 * `fleet:set_claim_timer` (setClaimTimer, fleet:manage).
 *
 *   readClaimDays        the timer, strict (a failed read throws: a claim is never opened on a guessed timer).
 *   claimOpenPatch       the two columns a claim opens with (setCondition writes them in its own condition write, so
 *                        the condition and the claim land together or not at all).
 *   openInsuranceClaim   open the claim on a destroyed hull that has none (claim-first on `insurance_opened_at IS NULL`),
 *                        its due date `claimDays` ahead (or none), one "Claim open" history line. Idempotent: a hull
 *                        whose claim is already open, or that is not destroyed, is left as it is (false).
 *   readOpenClaim        the hull's open claim, or null (setCondition and retire read it to write "Claim cleared").
 *   settleClaim          by hand (`fleet:settle_claim`): as `mayReportOrMove`; claim-first on the open claim, the hull
 *                        back Flyable with the claim columns NULL and its status mirrored, "Claim settled", the owner
 *                        told when someone else settled it. The timer's settle is the clock's (sweeps/fleet.ts half 6),
 *                        through settleClaimsBy, the same guarded write.
 *   setClaimTimer        the org's timer; a claim already open keeps the date it opened with (or none).
 *
 * Clearing: leaving Destroyed by hand (setCondition) and a retire write the claim columns NULL in their own write, with a
 * "Claim cleared" line when one was open.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial } from '../errors.js';
import { recordHullEvents } from './fleetHistory.js';
import { INSURANCE_LINE_LABELS } from '../fleet/history.js';
import { claimDaysOf, CLAIM_DAYS_MIN, CLAIM_DAYS_MAX } from '../fleet/loans.js';
import { mirrorStatus } from '../fleet/condition.js';
import { mayReportOrMove, type FleetViewer } from '../fleet/claim.js';
import { loadHullForWrite, hullFactsOf, fleetManages, fleetRefusal } from './fleetFilters.js';
import { notifyHullChanged, hullLabelOf } from './fleetNotices.js';

export { claimDaysOf, CLAIM_DAYS_MIN, CLAIM_DAYS_MAX };

const DAY_MS = 86_400_000;
const FLEET_CONFIG_KEY = 'fleetConfig';

/** The org's claim timer in days, or null (no timer). Throws on a failed read. */
export async function readClaimDays(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('readClaimDays: organizationId is required');
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', organizationId).eq('key', FLEET_CONFIG_KEY).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the claim timer. Try again." });
    const value = (data as { value?: unknown } | null)?.value as { claimDays?: unknown } | null | undefined;
    return claimDaysOf(value?.claimDays);
}

/** The columns a claim opens with: opened now, due `claimDays` ahead or never. */
export function claimOpenPatch(nowMs: number, claimDays: number | null): { insurance_opened_at: string; insurance_due_at: string | null } {
    const days = claimDaysOf(claimDays);
    return {
        insurance_opened_at: new Date(nowMs).toISOString(),
        insurance_due_at: days === null ? null : new Date(nowMs + days * DAY_MS).toISOString(),
    };
}

/** The claim columns cleared (a hull leaving Destroyed by hand, retired, or its claim settled). */
export const CLAIM_CLEARED_PATCH: Readonly<{ insurance_opened_at: null; insurance_due_at: null }> = Object.freeze({ insurance_opened_at: null, insurance_due_at: null });

/** A claim line on the hull's history (name-free). */
export function recordClaimLine(organizationId: string, userShipId: number, line: 'opened' | 'settled' | 'cleared', actorId: number | null): void {
    void recordHullEvents(organizationId, [{ userShipId, kind: 'insurance', from: null, to: INSURANCE_LINE_LABELS[line], actorId }]);
}

/**
 * Open the claim on a destroyed hull with none open. `claimDays` is the caller's readClaimDays (read before its own
 * write, so a failed read refuses the act with nothing written). Returns true when this call opened it.
 */
export async function openInsuranceClaim(
    organizationId: string,
    input: { userShipId: number; actorId: number | null; claimDays: number | null; nowMs?: number },
): Promise<boolean> {
    if (!organizationId) throw new Error('openInsuranceClaim: organizationId is required');
    const { data, error } = await supabase.from('user_ships')
        .update(claimOpenPatch(input.nowMs ?? Date.now(), input.claimDays))
        .eq('organization_id', organizationId)
        .eq('id', input.userShipId)
        .eq('condition', 'destroyed')
        .is('insurance_opened_at', null)
        .select('id');
    handleSupabaseError({ error, message: "Couldn't open the insurance claim." });
    const opened = Array.isArray(data) && data.length > 0;
    if (opened) recordClaimLine(organizationId, input.userShipId, 'opened', input.actorId);
    return opened;
}

export interface OpenClaim { openedAt: string; dueAt: string | null }

/** The hull's open claim, or null. Org-scoped; a failed read throws. */
export async function readOpenClaim(organizationId: string, userShipId: number): Promise<OpenClaim | null> {
    if (!organizationId) throw new Error('readOpenClaim: organizationId is required');
    const { data, error } = await supabase.from('user_ships').select('insurance_opened_at, insurance_due_at')
        .eq('organization_id', organizationId).eq('id', userShipId).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the insurance claim. Try again." });
    const r = data as { insurance_opened_at: string | null; insurance_due_at: string | null } | null;
    return r && r.insurance_opened_at ? { openedAt: r.insurance_opened_at, dueAt: r.insurance_due_at } : null;
}

/**
 * The guarded settle of these hulls (by hand, or the clock's): each still live, Destroyed with a claim open, and holding
 * the markers `group` names, so the status written beside the condition is the one its markers mirror. `dueBy` narrows
 * to claims due by then (the clock's). Answers the ids THIS call settled: a second settle of the same hull matches
 * nothing. A failed write throws.
 */
export async function settleClaimsBy(
    organizationId: string,
    userShipIds: readonly number[],
    group: { lentOut: boolean; inStorage: boolean },
    dueBy: string | null,
): Promise<number[]> {
    if (!organizationId) throw new Error('settleClaimsBy: organizationId is required');
    if (userShipIds.length === 0) return [];
    const status = mirrorStatus({ archived: false, lentOut: group.lentOut, condition: 'flyable', inStorage: group.inStorage });
    let q = supabase.from('user_ships')
        .update({ condition: 'flyable', status, ...CLAIM_CLEARED_PATCH })
        .eq('organization_id', organizationId)
        .in('id', [...userShipIds])
        .is('archived_at', null)
        .eq('condition', 'destroyed')
        .not('insurance_opened_at', 'is', null)
        .eq('lent_out', group.lentOut)
        .eq('in_storage', group.inStorage);
    if (dueBy !== null) q = q.lte('insurance_due_at', dueBy);
    const { data, error } = await q.select('id');
    if (error) throw error;
    return ((data ?? []) as Array<{ id: number }>).map((r) => r.id);
}

/** `fleet:settle_claim`: the claim settled early, as anyone who may report the hull's condition may. */
export async function settleClaim(input: { organizationId: string; actor: FleetViewer; userShipId: unknown }): Promise<{ settled: true }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('settleClaim: organizationId is required');
    const row = await loadHullForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayReportOrMove(facts, actor, fleetManages(actor))) {
        throw new SecurityDenial("Only the ship's owner can change that.", { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error('That ship is retired.');
    let won: number[];
    try {
        won = await settleClaimsBy(organizationId, [row.id], { lentOut: row.lent_out === true, inStorage: row.in_storage === true }, null);
    } catch {
        throw new Error("Couldn't settle the claim. Try again.");
    }
    // None open (already settled or cleared, or its markers moved under us): said in words, nothing written.
    if (won.length === 0) throw fleetRefusal(organizationId, 'NO_CLAIM', { userId: actor.id, userShipId: row.id });
    recordClaimLine(organizationId, row.id, 'settled', actor.id);
    if (!row.org_owned && row.user_id !== actor.id) {
        void notifyHullChanged(organizationId, { ownerId: row.user_id, userShipId: row.id, hullLabel: hullLabelOf(row), change: 'claim_settled' });
    }
    void broadcastToOrg(organizationId, 'fleet_update', { userShipId: row.id });
    return { settled: true };
}

/** `fleet:set_claim_timer` (fleet:manage): 1 to 90 days, or null for none. Refused in words outside it, never clamped. */
export async function setClaimTimer(organizationId: string, rawDays: unknown): Promise<{ claimDays: number | null }> {
    if (!organizationId) throw new Error('setClaimTimer: organizationId is required');
    const none = rawDays === null || rawDays === undefined;
    const claimDays = none ? null : claimDaysOf(rawDays);
    if (!none && claimDays === null) throw fleetRefusal(organizationId, 'CLAIM_DAYS');
    const value = claimDays === null ? {} : { claimDays };
    const { error } = await supabase.from('settings')
        .upsert({ organization_id: organizationId, key: FLEET_CONFIG_KEY, value }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: "Couldn't save the claim timer. Try again." });
    void broadcastToOrg(organizationId, 'settings_update', {});
    return { claimDays };
}

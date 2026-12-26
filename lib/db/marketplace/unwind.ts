// =============================================================================
// A cancel's unwinding
// =============================================================================
// A contract cancelled once every stage was delivered (status cancelled, delivered_at set) is taken back stage by stage,
// each org on its OWN books only (1f "cannot touch theirs"):
//   - its stock: 036's marketplace_reverse_stage answers each of the org's own movements for the stage with its opposite,
//     chained to it, never deleted (./stages.ts reverseStageInSql);
//   - its money: the stage's line answered by the spine's own mechanism, in fixed words (./money.ts).
// The orgs that keep books on a contract are its org sides' orgs and, when it links stock, its listing org (v15's member
// stock links stand). The cancel takes back the canceller's org's books at once; another org's are taken back by the
// retry with an actor of that org. unwound_at stamps the stage once every such org's books are answered. A stage that
// waits (a payment claim or a pending withdrawal on the desk, the other org, Finances off, not enough on hand, a
// failure) says why. Every step is idempotent, so a retry, a late line's own re-check and the cancel answer each
// movement and each line once. The member's reason is never passed here: every note is the contract's reference.

import { supabase, handleSupabaseError } from '../common.js';
import { log as baseLog } from '../../log.js';
import { cancelledLineReason, UNWIND_WORDS, type UnwindState } from '../../marketplace.js';
import { contractStages, reverseStageInSql, stageOf, type StageRow } from './stages.js';
import { answerStageLineOnCancel } from './money.js';
import { recordGone } from './sides.js';

const log = baseLog.child({ module: 'db.marketplace.unwind' });

/** One stage's unwinding as the cancel and its retry answer it. */
export type StageUnwinding =
    | { stageId: number; state: 'unwound' }
    | { stageId: number; state: Exclude<UnwindState, 'unwound'>; words: string };

/** Who acts for each org that keeps books (null: nobody of that org is acting now, so its books wait). */
export type UnwindActorFor = (organizationId: string) => number | null;

interface UnwindContract {
    id: string;
    status: string | null;
    delivered_at: string | null;
    seller_org_id: string | null;
    buyer_org_id: string | null;
    seller_is_org: boolean | null;
    buyer_is_org: boolean | null;
    listing_org_id: string | null;
    warehouse_stock_id: number | null;
    qm_inventory_id: number | null;
}
const UNWIND_CONTRACT_COLS = 'id, status, delivered_at, seller_org_id, buyer_org_id, seller_is_org, buyer_is_org, listing_org_id, warehouse_stock_id, qm_inventory_id';

/** A contract cancelled once every stage was delivered: the one whose stages are taken back. */
export const isUnwinding = (c: { status?: string | null; delivered_at?: string | null }): boolean =>
    c.status === 'cancelled' && c.delivered_at != null;

/** The orgs whose books a contract can have written: its org sides' orgs, and its listing org when it links stock. */
export function bookOrgsOf(c: Pick<UnwindContract, 'seller_org_id' | 'buyer_org_id' | 'seller_is_org' | 'buyer_is_org' | 'listing_org_id' | 'warehouse_stock_id' | 'qm_inventory_id'>): string[] {
    const orgs = new Set<string>();
    if (c.seller_is_org === true && c.seller_org_id) orgs.add(c.seller_org_id);
    if (c.buyer_is_org === true && c.buyer_org_id) orgs.add(c.buyer_org_id);
    if ((c.warehouse_stock_id != null || c.qm_inventory_id != null) && c.listing_org_id) orgs.add(c.listing_org_id);
    return [...orgs];
}

const waiting = (stageId: number, state: Exclude<UnwindState, 'unwound'>): StageUnwinding => ({ stageId, state, words: UNWIND_WORDS[state] });

/** The contract as the unwinding reads it, only while it is unwinding; else null. */
async function unwindingContractOf(contractId: string): Promise<UnwindContract | null> {
    const { data, error } = await supabase.from('marketplace_contracts')
        .select(UNWIND_CONTRACT_COLS)
        .eq('id', contractId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the contract' });
    const c = data as unknown as UnwindContract | null;
    return c && isUnwinding(c) ? c : null;
}

/**
 * One org's own books for one stage: its movements reversed, its line answered. `byClock`: the actor is the clock's
 * stand-in holder (nobody acted), so no one is left out of a desk's tell.
 */
async function unwindOnBooks(organizationId: string, contractId: string, stageId: number, actorUserId: number, byClock: boolean): Promise<StageUnwinding> {
    const stock = await reverseStageInSql(organizationId, contractId, stageId, actorUserId, cancelledLineReason(contractId));
    const money = await answerStageLineOnCancel(contractId, stageId, actorUserId, organizationId, { tellExcluding: byClock ? null : actorUserId });
    if (money !== 'done') return waiting(stageId, money);
    if (stock.stockShort) return waiting(stageId, 'stock_short');
    return { stageId, state: 'unwound' };
}

/**
 * Take one delivered stage back on the books of every org with an actor; stamp unwound_at once no org's books are left.
 * Answers the first state that waits (an acting org's before another org's), else unwound. A stage stamped before a late
 * line landed (the cancel read no line yet) is unstamped when an acting org finds that line still waiting, so the clock
 * retries it; an org with no actor here is never evidence either way.
 */
async function unwindStage(c: UnwindContract, stageId: number, actorFor: UnwindActorFor, byClock = false): Promise<StageUnwinding> {
    let answer: StageUnwinding | null = null;
    let seenWaiting = false;
    for (const org of bookOrgsOf(c)) {
        const actor = actorFor(org);
        if (actor == null) {
            answer ??= waiting(stageId, 'waiting_other_org');
            continue;
        }
        const part = await unwindOnBooks(org, c.id, stageId, actor, byClock);
        if (part.state === 'unwound') continue;
        seenWaiting = true;
        if (answer == null || answer.state === 'waiting_other_org') answer = part;
    }
    const stamp = (at: string | null) => {
        const q = supabase.from('marketplace_contract_milestones').update({ unwound_at: at }).eq('id', stageId).eq('contract_id', c.id);
        return at ? q.is('unwound_at', null) : q.not('unwound_at', 'is', null);
    };
    if (answer) {
        if (seenWaiting) handleSupabaseError({ error: (await stamp(null)).error, message: 'Failed to update the stage' });
        return answer;
    }
    handleSupabaseError({ error: (await stamp(new Date().toISOString())).error, message: 'Failed to stamp the stage' });
    return { stageId, state: 'unwound' };
}

/** The canceller (or a late line's writer) acts for their own org only. */
const onlyFor = (organizationId: string, actorUserId: number): UnwindActorFor => (org) => (org === organizationId ? actorUserId : null);

/**
 * The cancel's unwinding: every delivered stage of a contract just cancelled from delivered, on the canceller's org's
 * books. A stage that fails is said (not finished) and left for the retry; the cancel itself stands.
 */
export async function unwindDeliveredStages(organizationId: string, contractId: string, actorUserId: number): Promise<StageUnwinding[]> {
    if (!organizationId) throw new Error('unwindDeliveredStages: organizationId is required');
    const c = await unwindingContractOf(contractId);
    if (!c) return [];
    const out: StageUnwinding[] = [];
    for (const stage of await contractStages(contractId)) {
        if (stage.delivered_at == null) continue;
        try {
            out.push(await unwindStage(c, stage.id, onlyFor(organizationId, actorUserId)));
        } catch (err) {
            log.error('marketplace stage not unwound', { organizationId, contractId, stageId: stage.id, err });
            out.push(waiting(stage.id, 'not_finished'));
        }
    }
    return out;
}

/**
 * The retry the clock calls: one delivered stage of a contract cancelled from delivered, each org on its own books with
 * the actor `actorFor` names for it (036 refuses one of another org). Idempotent, so an unwound stage costs nothing. A
 * contract not unwinding, or a stage not delivered, is the ONE 404 (in `organizationId`, the org the caller reads for).
 * The members `actorFor` names are the clock's stand-ins, not actors: a desk is told whole.
 */
export async function unwindCancelledStage(organizationId: string, contractId: string, stageId: unknown, actorFor: UnwindActorFor): Promise<StageUnwinding> {
    if (!organizationId) throw new Error('unwindCancelledStage: organizationId is required');
    const c = await unwindingContractOf(contractId);
    if (!c || (c.seller_org_id !== organizationId && c.buyer_org_id !== organizationId)) throw recordGone(organizationId, { contractId });
    const stage: StageRow = await stageOf(contractId, stageId, organizationId);
    if (stage.delivered_at == null) throw recordGone(organizationId, { contractId, stageId: stage.id });
    return unwindStage(c, stage.id, actorFor, true);
}

/**
 * A line written after its stock moved can land after a cancel from delivered read the stage's lines (the act's SQL
 * committed, the cancel took the contract, then the act's own line followed). The act looks again once its line is in:
 * on a contract now unwinding it takes its own org's side of the stage back, so the line never outlives the cancel.
 * Never throws.
 */
export async function unwindIfCancelled(organizationId: string, contractId: string, stageId: number, actorUserId: number): Promise<void> {
    try {
        const c = await unwindingContractOf(contractId);
        if (c) await unwindStage(c, stageId, onlyFor(organizationId, actorUserId));
    } catch (err) {
        log.error('marketplace late line not unwound', { organizationId, contractId, stageId, err });
    }
}

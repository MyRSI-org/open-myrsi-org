// =============================================================================
// A contract's stages
// =============================================================================
// Every contract has stages: none given is one stage for the whole trade, goods and services alike, at most STAGES_MAX,
// their quantities and amounts adding up to the trade's (lib/marketplace.ts stagePlan). They are written once, by
// propose_contract, and frozen there: nothing writes a stage's load, money or title after. A stage is delivered and
// received, never ticked or removed (toggle_milestone and delete_milestone refuse one with STAGES_ARE_DELIVERED,
// lib/db/marketplace.ts milestoneOf), so the sums hold and 036's reserved figure (v_warehouse_stock_with_qty: the
// undelivered stage quantity of accepted and in-progress sell contracts) nets each delivered stage.
//
// Delivery and receipt move stock in SQL, one transaction each: 036's marketplace_deliver_stage and
// marketplace_receive_stage, called with the CALLER's org as p_org (the dispatcher's, never a payload's), so one org
// writes only its own stock. The money follows in ./money.ts. Their refusals (P0001 words, lib/marketplace.ts
// STAGE_REFUSALS) are answered here in the member's words; a missing, foreign or unseen record is the ONE 404. Child
// rows without an org of their own: every read here is scoped by the parent contract the caller's party check
// proved.

import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial } from '../../errors.js';
import {
    stagePlan, STAGES_MAX, type MarketplaceWordCode, type PlannedStage, type StageInput, type StageRefusal, type StageTrade,
} from '../../marketplace.js';
import { marketplaceRefusal, recordGone } from './sides.js';
import { isLineFull } from '../stockLine.js';

/** A stage as the writers read it. */
export interface StageRow {
    id: number;
    contract_id: string;
    sort_order: number;
    quantity: number | null;
    amount_uec: number | null;
    delivered_at: string | null;
    received_at: string | null;
    unwound_at: string | null;
}
const STAGE_COLS = 'id, contract_id, sort_order, quantity, amount_uec, delivered_at, received_at, unwound_at';
/** The most rows one contract's milestone list holds: v15's 20 plain milestones and STAGES_MAX stages, with room. */
const CONTRACT_ROWS_MAX = 50;

/** A stage carries a load or money; a plain milestone neither (036 stage_shape). */
export const isStage = (r: { quantity: number | null; amount_uec: number | null }): boolean =>
    r.quantity != null || r.amount_uec != null;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The frozen stages of a proposal, or a refusal in words before anything is written. The client's say on a stage is its
 * title, quantity and amount, picked by name; anything else on it is ignored.
 */
export function planStages(organizationId: string, trade: StageTrade, raw: unknown): PlannedStage[] {
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw marketplaceRefusal(organizationId, 'STAGES_DONT_ADD_UP', {});
    const given = (raw ?? []) as unknown[];
    if (given.length > STAGES_MAX) throw marketplaceRefusal(organizationId, 'TOO_MANY_STAGES', {});
    const inputs: StageInput[] = [];
    for (const s of given) {
        if (!isObject(s)) throw marketplaceRefusal(organizationId, 'STAGES_DONT_ADD_UP', {});
        inputs.push({
            title: typeof s.title === 'string' ? s.title : null,
            quantity: s.quantity as number | null | undefined,
            amountUec: s.amountUec as number | null | undefined,
        });
    }
    const plan = stagePlan(trade, inputs);
    if (!plan.ok) throw marketplaceRefusal(organizationId, plan.code, {});
    return plan.stages;
}

/** The planned stages as rows of the new contract, after its plain milestones (`offset` of them). */
export function stageRows(contractId: string, planned: readonly PlannedStage[], offset: number) {
    return planned.map((s) => ({
        contract_id: contractId,
        title: s.title,
        sort_order: offset + s.sortOrder,
        quantity: s.quantity,
        amount_uec: s.amountUec,
    }));
}

/** The contract's stages in order (plain milestones left out). A read that fails throws. */
export async function contractStages(contractId: string): Promise<StageRow[]> {
    const { data, error } = await supabase.from('marketplace_contract_milestones')
        .select(STAGE_COLS)
        .eq('contract_id', contractId)
        .order('sort_order', { ascending: true })
        .limit(CONTRACT_ROWS_MAX);
    handleSupabaseError({ error, message: 'Failed to load the stages' });
    return ((data ?? []) as unknown as StageRow[])
        .filter((r) => r.contract_id === contractId && isStage(r))
        .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
}

/** One stage of this contract, or the ONE 404 (another contract's stage, a plain milestone, none). */
export async function stageOf(contractId: string, stageId: unknown, organizationId: string): Promise<StageRow> {
    if (typeof stageId !== 'number' || !Number.isSafeInteger(stageId) || stageId <= 0) throw recordGone(organizationId, { contractId });
    const { data, error } = await supabase.from('marketplace_contract_milestones')
        .select(STAGE_COLS)
        .eq('id', stageId)
        .eq('contract_id', contractId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the stage' });
    const row = data as unknown as StageRow | null;
    if (!row || row.contract_id !== contractId || !isStage(row)) throw recordGone(organizationId, { contractId, stageId });
    return row;
}

// ── The stage functions ──────────────────────────────────────────────────────

/** 036's refusals that mean "not yours, or not there": the ONE 404. */
const GONE: ReadonlySet<StageRefusal> = new Set<StageRefusal>([
    'ACTOR_NOT_IN_ORG', 'CONTRACT_NOT_FOUND', 'NOT_THE_SELLER', 'NOT_THE_BUYER', 'NOT_A_PARTY', 'STAGE_NOT_FOUND', 'NOT_A_STAGE',
]);
/** 036's refusals the member reads in words. */
const IN_WORDS: Partial<Record<StageRefusal, MarketplaceWordCode>> = {
    STAGE_ALREADY_DELIVERED: 'STAGE_ALREADY_DELIVERED',
    STAGE_NOT_DELIVERED: 'STAGE_NOT_DELIVERED',
    STAGE_ALREADY_RECEIVED: 'STAGE_ALREADY_RECEIVED',
    CONTRACT_NOT_LIVE: 'CONTRACT_NOT_LIVE',
    STAGE_UNWOUND: 'CONTRACT_NOT_LIVE',
    BUILD_NOT_DELIVERED: 'BUILD_NOT_READY',
    WAREHOUSE_INSUFFICIENT_STOCK: 'NOT_ENOUGH_STOCK',
    ARMOURY_INSUFFICIENT_STOCK: 'NOT_ENOUGH_STOCK',
};

/** What a stage function did: the contract's status after it (deliver only) and the movement it wrote, if any. */
export interface StageMoved {
    status: string | null;
    movementWritten: boolean;
    /** The movement was the armoury's (a sale from a kit line), so the armoury's figures moved. */
    armouryMoved: boolean;
}

async function callStageFunction(
    fn: 'marketplace_deliver_stage' | 'marketplace_receive_stage',
    organizationId: string,
    contractId: string,
    stageId: number,
    actorId: number,
): Promise<StageMoved> {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    const fields = { contractId, stageId, userId: actorId };
    // 036 asks that the actor has a row in the org; the row of somebody removed stays, so whether they are still a member is
    // asked here, at the act. A read that failed moves nothing.
    const { data: live, error: liveError } = await supabase.from('users').select('id')
        .eq('id', actorId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    handleSupabaseError({ error: liveError, message: 'Failed to move the stage' });
    if (!live) throw recordGone(organizationId, fields);
    const { data, error } = await supabase.rpc(fn, {
        p_org: organizationId,
        p_contract: contractId,
        p_stage: stageId,
        p_actor: actorId,
        p_now: new Date().toISOString(),
    });
    if (error) {
        const word = (error as { code?: string; message?: string }).code === 'P0001' ? String(error.message ?? '') as StageRefusal : null;
        if (word && GONE.has(word)) throw recordGone(organizationId, fields);
        if (word === 'CROSS_TENANT_STOCK') {
            throw new SecurityDenial('That stock does not belong to this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, ...fields },
            });
        }
        const code = word ? IN_WORDS[word] : undefined;
        if (code) throw marketplaceRefusal(organizationId, code, fields);
        // 066's guard: units landing on a line whose place is archived (a buyer's line, archived under an open trade).
        if (String(word) === 'place_archived') throw marketplaceRefusal(organizationId, 'PLACE_ARCHIVED', fields);
        if (isLineFull(error)) throw marketplaceRefusal(organizationId, 'STOCK_LINE_FULL', fields);
        handleSupabaseError({ error, message: 'Failed to move the stage' });
    }
    const out = (data ?? {}) as { status?: unknown; warehouse_movement_id?: unknown; armoury_movement_id?: unknown };
    return {
        status: typeof out.status === 'string' ? out.status : null,
        movementWritten: out.warehouse_movement_id != null || out.armoury_movement_id != null,
        armouryMoved: out.armoury_movement_id != null,
    };
}

/** The seller side's delivery of one stage, in the caller's org (036 marketplace_deliver_stage). */
export const deliverStageInSql = (organizationId: string, contractId: string, stageId: number, actorId: number) =>
    callStageFunction('marketplace_deliver_stage', organizationId, contractId, stageId, actorId);

/** The buyer side's Received for one delivered stage, in the caller's org (036 marketplace_receive_stage). */
export const receiveStageInSql = (organizationId: string, contractId: string, stageId: number, actorId: number) =>
    callStageFunction('marketplace_receive_stage', organizationId, contractId, stageId, actorId);

/** What a stage's reversal did: how many of the org's own movements it answered, or that there is not enough on hand. */
export type StageReversed = { stockShort: false; reversed: number } | { stockShort: true };

/**
 * On a cancelled contract, the org's OWN movements for one delivered stage, each answered once by its opposite and chained
 * to it, never deleted (036 marketplace_reverse_stage, called with the caller's org as p_org). Idempotent: a movement
 * already answered is skipped. The reason is the fixed words, never the member's. Not enough on hand to take a restock
 * back is said, not thrown, so the stage waits for its retry.
 */
export async function reverseStageInSql(organizationId: string, contractId: string, stageId: number, actorId: number, reason: string): Promise<StageReversed> {
    if (!organizationId) throw new Error('marketplace_reverse_stage: organizationId is required');
    const fields = { contractId, stageId, userId: actorId };
    const { data, error } = await supabase.rpc('marketplace_reverse_stage', {
        p_org: organizationId,
        p_contract: contractId,
        p_stage: stageId,
        p_actor: actorId,
        p_reason: reason,
        p_now: new Date().toISOString(),
    });
    if (error) {
        const word = (error as { code?: string; message?: string }).code === 'P0001' ? String(error.message ?? '') as StageRefusal : null;
        if (word === 'WAREHOUSE_INSUFFICIENT_STOCK' || word === 'ARMOURY_INSUFFICIENT_STOCK') return { stockShort: true };
        if (word && (GONE.has(word) || word === 'CONTRACT_NOT_CANCELLED' || word === 'STAGE_NOT_DELIVERED')) throw recordGone(organizationId, fields);
        if (word === 'CROSS_TENANT_STOCK') {
            throw new SecurityDenial('That stock does not belong to this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, ...fields },
            });
        }
        handleSupabaseError({ error, message: 'Failed to reverse the stage' });
    }
    const reversed = Number((data as { reversed?: unknown } | null)?.reversed ?? 0);
    return { stockShort: false, reversed: Number.isFinite(reversed) ? reversed : 0 };
}

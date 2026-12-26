// =============================================================================
// The Marketplace's money
// =============================================================================
// The ONE call site of postLedgerEntry for the module: an ESLint rule keeps lib/db/ledgerSpine.ts out of every other
// Marketplace file (eslint.config.js, tests/marketplaceMoneyCallSite.test.ts). Which line a stage writes is
// lib/marketplace.ts moneyLineFor, one function, so the table has one reading:
//   - member to member: nothing, ever;
//   - the org sells: a receivable on the seller org's account at each stage's delivery, cargo sale for goods and
//     contract for a service, the buyer member named when in the org, else the other side's label as text;
//   - the org buys from its own member: a pending withdrawal on the buyer org's account at that delivery, Kit &
//     supply, the member seller named.
//   - the org buys across orgs: a pending withdrawal on its own ledger at its own Received, stage by stage.
// A line is only ever written on the ACTING org's own books (1f "cannot touch theirs"), refused here as a belt. The
// source is `marketplace`, the source id `contract:<uuid>:stage:<id>` (one pair per stage, idempotent on the 010
// indexes), the notes the contract's reference only, never member free text. The status is the spine's: money in is
// a receivable, money out pending, never confirmed. Finances off writes nothing and says so; a line that fails after
// the stock moved is shown and the org side retries it, posting once.
//
// The counterparty label across orgs is the other side's org name as the contract froze it at propose (036
// seller_org_name / buyer_org_name) until the guest label lands; a foreign member's name never crosses.

import { supabase, handleSupabaseError } from '../common.js';
import { postLedgerEntry, withdrawReceivable } from '../ledgerSpine.js';
import { log as baseLog } from '../../log.js';
import { LEDGER_COUNTERPARTY_TEXT_MAX } from '../../ledger.js';
import {
    moneyLineFor, stageMoneySourceId, contractRef, MONEY_SOURCE, FINANCES_OFF_WORDS, LINE_NOT_WRITTEN_WORDS,
    REFUND_CATEGORY, REFUND_DUE_CATEGORY, cancelledLineReason, refundNotes, refundDueNotes,
    type MoneyLine, type MoneyMoment, type MoneyTrade, type UnwindState,
} from '../../marketplace.js';
import { marketplaceRefusal } from './sides.js';
import { tellPaymentDue, tellPaymentToReject } from './notices.js';
import type { StageRow } from './stages.js';

const log = baseLog.child({ module: 'db.marketplace.money' });

/** What the money reads of a contract: its sides, their accounts and frozen names, and what it trades. */
export interface MoneyContract {
    id: string;
    kind: string | null;
    seller_id: number | null;
    seller_org_id: string | null;
    seller_is_org: boolean | null;
    seller_account_id: number | null;
    seller_org_name: string | null;
    buyer_id: number | null;
    buyer_org_id: string | null;
    buyer_is_org: boolean | null;
    buyer_account_id: number | null;
    buyer_org_name: string | null;
}
const MONEY_CONTRACT_COLS = 'id, kind, seller_id, seller_org_id, seller_is_org, seller_account_id, seller_org_name, buyer_id, buyer_org_id, buyer_is_org, buyer_account_id, buyer_org_name';

/** A stage's money after an act, as the act answers it. */
export type StageMoney =
    | { state: 'written' | 'exists'; entryId: string }
    | { state: 'none'; why: 'member_to_member' | 'not_at_this_moment' | 'nothing_to_pay' }
    | { state: 'finances_off'; words: typeof FINANCES_OFF_WORDS }
    | { state: 'not_written'; words: typeof LINE_NOT_WRITTEN_WORDS };

const NOT_WRITTEN: StageMoney = { state: 'not_written', words: LINE_NOT_WRITTEN_WORDS };

/** The contract's money columns (the caller's party check proved it may act on it). A read that fails throws. */
async function moneyContractOf(contractId: string): Promise<MoneyContract> {
    const { data, error } = await supabase.from('marketplace_contracts')
        .select(MONEY_CONTRACT_COLS)
        .eq('id', contractId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the contract' });
    if (!data) throw new Error('Failed to load the contract');
    return data as unknown as MoneyContract;
}

const oneOrgOf = (c: MoneyContract): boolean => !!c.seller_org_id && c.seller_org_id === c.buyer_org_id;

function tradeOf(c: MoneyContract): MoneyTrade {
    return {
        seller: c.seller_is_org === true ? 'org' : 'member',
        buyer: c.buyer_is_org === true ? 'org' : 'member',
        oneOrg: oneOrgOf(c),
        goods: c.kind === 'item',
    };
}

/** The line a stage writes at a moment, or why none (moneyLineFor; the spine reads the Finances switch itself). */
function lineFor(c: MoneyContract, stage: Pick<StageRow, 'amount_uec'>, at: MoneyMoment): { line: MoneyLine } | { line: null; why: 'member_to_member' | 'not_at_this_moment' | 'nothing_to_pay' } {
    const t = tradeOf(c);
    // An org never trades with itself (propose refuses it, ORG_WITH_ITSELF); a row that does writes nothing.
    if (t.seller === 'org' && t.buyer === 'org' && t.oneOrg) return { line: null, why: 'not_at_this_moment' };
    const answer = moneyLineFor(t, at, { amountUec: stage.amount_uec, financesOn: { seller: true, buyer: true } });
    if (answer.line) return { line: answer.line };
    return { line: null, why: answer.why === 'finances_off' ? 'not_at_this_moment' : answer.why };
}

/** Write the line, on the acting org's own books only. Any failure is the stage's "Payment line not written". */
async function postLine(c: MoneyContract, stage: Pick<StageRow, 'id' | 'amount_uec'>, line: MoneyLine, actorUserId: number, actingOrgId: string): Promise<StageMoney> {
    const onSeller = line.ledger === 'seller';
    const ledgerOrgId = onSeller ? c.seller_org_id : c.buyer_org_id;
    const fields = { organizationId: actingOrgId, contractId: c.id, stageId: stage.id };
    if (!ledgerOrgId || ledgerOrgId !== actingOrgId) {
        log.error('marketplace line refused: not the acting org\'s own books', fields);
        return NOT_WRITTEN;
    }
    const accountId = onSeller ? c.seller_account_id : c.buyer_account_id;
    if (accountId == null) {
        log.error('marketplace line not written: the side has no account', fields);
        return NOT_WRITTEN;
    }
    const otherMember = onSeller ? c.buyer_id : c.seller_id;
    const otherLabel = onSeller ? c.buyer_org_name : c.seller_org_name;
    try {
        const r = await postLedgerEntry({
            organizationId: ledgerOrgId,
            actorUserId,
            source: MONEY_SOURCE,
            sourceId: stageMoneySourceId(c.id, stage.id),
            direction: line.entry === 'receivable' ? 'in' : 'out',
            amount: stage.amount_uec as number,
            category: line.category,
            accountId,
            counterpartyUserId: line.counterparty === 'member' ? otherMember : null,
            counterpartyText: line.counterparty === 'label' && otherLabel ? otherLabel.trim().slice(0, LEDGER_COUNTERPARTY_TEXT_MAX) : null,
            notes: contractRef(c.id),
        });
        if (r.status === 'finances_off') return { state: 'finances_off', words: FINANCES_OFF_WORDS };
        // A sale's money expected tells the seller org's treasury desk, once written.
        if (r.status === 'written' && onSeller && line.entry === 'receivable') await tellPaymentDue(ledgerOrgId, c.id, stage.id, actorUserId);
        return { state: r.status, entryId: r.entry.id };
    } catch (err) {
        log.error('marketplace line not written', { ...fields, err });
        return NOT_WRITTEN;
    }
}

/**
 * The money of one stage at the moment just acted (the seller side's delivery, the buying org's Received), after the
 * stock moved. Never throws for the line itself: a stage already moved is never reported as failed.
 */
export async function stageMoneyAt(contractId: string, stage: Pick<StageRow, 'id' | 'amount_uec'>, at: MoneyMoment, actorUserId: number, actingOrgId: string): Promise<StageMoney> {
    let c: MoneyContract;
    try {
        c = await moneyContractOf(contractId);
    } catch (err) {
        log.error('marketplace line not written: the contract could not be read', { organizationId: actingOrgId, contractId, stageId: stage.id, err });
        return NOT_WRITTEN;
    }
    const planned = lineFor(c, stage, at);
    if (!planned.line) return { state: 'none', why: planned.why };
    return postLine(c, stage, planned.line, actorUserId, actingOrgId);
}

/**
 * The org side's Retry for a stage's line, posting once: the moment this side's line is written at must have come,
 * and a line for the pair in ANY state (a rejected withdrawal included, which frees the spine's index) answers
 * `exists` with nothing written. The caller has refused a contract cancelled from delivered and an unwound stage
 * (MONEY_UNWOUND); a stage standing after a cancel in progress is retried like any other.
 */
export async function retryStageLine(contractId: string, stage: StageRow, side: 'seller' | 'buyer', actorUserId: number, actingOrgId: string): Promise<StageMoney> {
    const c = await moneyContractOf(contractId);
    const at: MoneyMoment = side === 'buyer' && !oneOrgOf(c) ? 'received' : 'delivered';
    const reached = at === 'received' ? stage.received_at : stage.delivered_at;
    const planned = lineFor(c, stage, at);
    const fields = { contractId, stageId: stage.id };
    if (!planned.line || planned.line.ledger !== side || !reached) throw marketplaceRefusal(actingOrgId, 'NO_LINE_TO_WRITE', fields);
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select('id')
        .eq('organization_id', actingOrgId)
        .eq('source', MONEY_SOURCE)
        .eq('source_id', stageMoneySourceId(contractId, stage.id))
        .limit(1);
    handleSupabaseError({ error, message: 'Failed to read the payment line' });
    const existing = ((data ?? []) as Array<{ id: string }>)[0];
    if (existing) return { state: 'exists', entryId: existing.id };
    return postLine(c, stage, planned.line, actorUserId, actingOrgId);
}

// ── Unwinding ─────────────
// Each stage's line on the ACTING org's own books is answered by the spine's own mechanism, in fixed words built from
// the contract's reference (the member's reason stays on the contract).
//   - a receivable still expected is withdrawn (withdrawReceivable, `Contract cancelled · <ref>`);
//   - a payment claim waiting on it refuses that: the stage waits on the treasury desk, and the retry withdraws once the
//     claim is rejected or refunds once it is approved;
//   - a collected one is answered by a pending payout (`…:refund`, `Marketplace refund · <ref>`), the court's pattern;
//   - a pending withdrawal is left for the desk to reject (the stage waits on it; approved, it becomes the next case);
//   - a confirmed one raises a receivable for the money owed back (`…:refund_due`, Contract, `Refund due · <ref>`).
// Nothing is deleted and nothing is confirmed. Each leg is written once: a leg row in ANY state answers it.

/** What answering one stage's line on a cancel came to: done, or why it waits (UNWIND_WORDS). */
export type LineAnswer = Extract<UnwindState, 'waiting_desk' | 'finances_off' | 'not_finished'> | 'done';

interface StageLineRow {
    id: string;
    entry_type: string;
    status: string;
    amount: number;
    account_id: number;
    related_entry_id: string | null;
    counterparty_user_id: number | null;
    counterparty_text: string | null;
    created_at: string | null;
}
const STAGE_LINE_COLS = 'id, entry_type, status, amount, account_id, related_entry_id, counterparty_user_id, counterparty_text, created_at';
/** A stage's pair holds its line and the payment claims on it: a handful, never near PostgREST's ceiling. */
const STAGE_LINE_ROWS_MAX = 50;
const LIVE_LINE = new Set(['receivable', 'collected', 'pending', 'confirmed']);

/** The stage's line on this org's books (the claims on it left out): the live one, else the latest; null when none. */
async function stageLineOf(organizationId: string, contractId: string, stageId: number): Promise<StageLineRow | null> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select(STAGE_LINE_COLS)
        .eq('organization_id', organizationId)
        .eq('source', MONEY_SOURCE)
        .eq('source_id', stageMoneySourceId(contractId, stageId))
        .order('created_at', { ascending: false })
        .limit(STAGE_LINE_ROWS_MAX);
    handleSupabaseError({ error, message: 'Failed to read the payment line' });
    const lines = ((data ?? []) as unknown as StageLineRow[]).filter((r) => r.related_entry_id == null);
    lines.sort((a, b) => Number(LIVE_LINE.has(b.status)) - Number(LIVE_LINE.has(a.status)) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    return lines[0] ?? null;
}

/** Write one unwinding leg once: a row for the leg's pair in any state (the desk may have rejected it) answers it. */
async function postUnwindLeg(organizationId: string, actorUserId: number, contractId: string, stageId: number, line: StageLineRow, leg: 'refund' | 'refund_due'): Promise<LineAnswer> {
    const fields = { organizationId, contractId, stageId };
    try {
        const sourceId = stageMoneySourceId(contractId, stageId, leg);
        const { data, error } = await supabase.from('treasury_ledger_entries')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('source', MONEY_SOURCE)
            .eq('source_id', sourceId)
            .limit(1);
        handleSupabaseError({ error, message: 'Failed to read the unwinding line' });
        if (((data ?? []) as unknown[]).length > 0) return 'done';
        const r = await postLedgerEntry({
            organizationId,
            actorUserId,
            source: MONEY_SOURCE,
            sourceId,
            direction: leg === 'refund' ? 'out' : 'in',
            amount: Math.abs(Number(line.amount)),
            category: leg === 'refund' ? REFUND_CATEGORY : REFUND_DUE_CATEGORY,
            accountId: line.account_id,
            counterpartyUserId: line.counterparty_user_id,
            counterpartyText: line.counterparty_text,
            notes: leg === 'refund' ? refundNotes(contractId) : refundDueNotes(contractId),
        });
        return r.status === 'finances_off' ? 'finances_off' : 'done';
    } catch (err) {
        log.error('marketplace unwinding leg not written', { ...fields, leg, err });
        return 'not_finished';
    }
}

/**
 * The clock's tell for an org whose books it cannot take back this tick (no marketplace:sell_as_org role holder to act
 * through, so the stages wait): rejecting a pending withdrawal is the desk's, and needs no trader, so the desk is told
 * whole (nobody acted) when one of these stages' lines on the org's own books is a pending withdrawal; once per contract
 * (tellPaymentToReject's stamp). Never throws; returns how many were told.
 */
export async function tellDeskOfWaitingPayment(organizationId: string, contractId: string, stageIds: readonly number[]): Promise<number> {
    if (!organizationId) return 0;
    for (const stageId of stageIds) {
        let line: StageLineRow | null;
        try {
            line = await stageLineOf(organizationId, contractId, stageId);
        } catch (err) {
            log.warn('marketplace unwinding: the payment line could not be read; the desk is told on a later retry', { organizationId, contractId, stageId, err });
            return 0;
        }
        if (line && !(Number(line.amount) > 0) && line.status === 'pending') return tellPaymentToReject(organizationId, contractId, null);
    }
    return 0;
}

/**
 * Answer one stage's line on the acting org's own books after a cancel from delivered (see above). Never throws for the
 * line: a cancel already made is never reported as failed; a stage that waits says why and is retried. `tellExcluding`: who
 * the desk's tell leaves out (default the actor; null on the clock's retry, where nobody acted).
 */
export async function answerStageLineOnCancel(contractId: string, stageId: number, actorUserId: number, actingOrgId: string, opts: { tellExcluding?: number | null } = {}): Promise<LineAnswer> {
    if (!actingOrgId) throw new Error('answerStageLineOnCancel: actingOrgId is required');
    const fields = { organizationId: actingOrgId, contractId, stageId };
    // Read again after a withdrawal that met the line moving (collected or withdrawn by someone else in between).
    for (let pass = 0; pass < 3; pass++) {
        let line: StageLineRow | null;
        try {
            line = await stageLineOf(actingOrgId, contractId, stageId);
        } catch (err) {
            log.error('marketplace unwinding: the payment line could not be read', { ...fields, err });
            return 'not_finished';
        }
        if (!line || line.status === 'rejected') return 'done';
        const moneyIn = Number(line.amount) > 0;
        if (moneyIn && line.status === 'receivable') {
            try {
                await withdrawReceivable(actingOrgId, actorUserId, line.id, cancelledLineReason(contractId));
                return 'done';
            } catch (err) {
                const code = (err as { clientCode?: string }).clientCode;
                if (code === 'RECEIVABLE_CLAIMED') return 'waiting_desk';
                if (code === 'RECEIVABLE_CLOSED' || code === 'RECEIVABLE_CHANGED') continue;
                log.error('marketplace unwinding: the receivable was not withdrawn', { ...fields, err });
                return 'not_finished';
            }
        }
        if (moneyIn && line.status === 'collected') return postUnwindLeg(actingOrgId, actorUserId, contractId, stageId, line, 'refund');
        if (!moneyIn && line.status === 'pending') {
            // The desk is told it has a payment to reject, once per contract (the contract's stamp).
            await tellPaymentToReject(actingOrgId, contractId, opts.tellExcluding === undefined ? actorUserId : opts.tellExcluding);
            return 'waiting_desk';
        }
        if (!moneyIn && line.status === 'confirmed') return postUnwindLeg(actingOrgId, actorUserId, contractId, stageId, line, 'refund_due');
        log.error('marketplace unwinding: a line in a state with no answer', { ...fields, status: line.status });
        return 'not_finished';
    }
    return 'not_finished';
}

// Carrying a judgment out.
//
// `carryOutJudgment` runs in the entry's own request, and again from the re-runnable `retryJudgmentEffects`: another
// version's rows, and any row still planned, are withdrawn first (only the entered version's lines are ever carried out);
// then every due or owed row of the judgment goes through People Ops' ONE writer, `applySanctions` (source `judgment`), which
// is idempotent on each row; the answer says what was done and what waits. A failure that may pass (a read, a write) leaves
// the row due for the retry. A lasting one ends the row `failed` with its words (lib/justice.ts JUDGMENT_EFFECT_WORDS) as the
// row's answer, printed on the judgment: Finances off or the account closed (a fine), the module off (a suspension), the seat
// already ended (a title-only seat), the member gone.
//
// UNDO ROWS (a replacing appeal's and an appeal's lapse, ./appeal.ts) are this file's alone (lib/sanctions.ts
// isUndoSanction): an overturned row still open is withdrawn; one carried out is put right by kind: a conduct entry
// withdrawn, a suspension lifted, a fine still owed withdrawn as a receivable ("Overturned on appeal"; a payment claim
// waiting leaves the row due for the retry) and one collected paid back as a pending payout (a `fine_refund` row the
// Finances desk approves; done only once paid, posted afresh when the desk rejects it: settleFineRefund), a seat owed back
// as a `reseat`, a removal from the org owed back as a `ban_review`, a demotion as a `rank_restore`; a posted transfer, a
// revoke and a void stay, and the judgment says so. Each reversal is idempotent, so the retry may run it again.
//
// THE CASE stays `decided` until every row of its judgment is settled (done, failed, accepted, refused, withdrawn, undone),
// then concludes. Every writer that settles a judgment's row asks again: its answer (lib/db/sanctions.ts answerSanctionAction),
// the retry (resumeSanction) and the target leaving (lib/db/sanctionNotices.ts withdrawOwedSanctionsOf).

import { supabase, moduleSwitchOf } from '../../common.js';
import { financesSwitchOn, postLedgerEntry, withdrawReceivable } from '../../ledgerSpine.js';
import { applySanctions, answerSanctionAction, isSanctionId, liftSuspensionBySource } from '../../sanctions.js';
import { withdrawConductByJudgment, withdrawConductEntry } from '../../conduct.js';
import { closeByJudgment } from '../../hrCases.js';
import { cancelSanctionTransfer } from '../../transfers.js';
import { RenderableDenial } from '../../../errors.js';
import { APEX_POSITION_COLS, isApexPosition, liveSeatFilter, log, type ApexPositionFields } from '../internal.js';
import {
    APPEAL_UNDO_REASON, JUDGMENT_EFFECT_WORDS, JUDGMENT_LINE_WORDS, caseRef, judgmentKeyVersion, judgmentRefundNotesOf, judgmentRefundSourceIdOf,
    type JudgmentFinding,
} from '../../../justice.js';
import { isSuspendablePrivilege, isUndoSanction, suspensionEndFor, type SanctionItem, type SanctionKind, type SanctionState } from '../../../sanctions.js';
import { SUSPENSION_MODULE } from './actions.js';
import { applyDue, type DuePredicate } from '../dueProbe.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const nowIso = () => new Date().toISOString();

/** The states that are still someone's work: a case is decided while any row of its judgment is in one. */
const UNSETTLED: readonly SanctionState[] = ['planned', 'due', 'owed'];

/** A judgment carries a handful of rows (FINDING_ITEMS_MAX, plus a Dispute's undo rows); a page past this is refused. */
const ROW_CAP = 100;
/** The retry's bound per run. */
export const RETRY_BATCH = 50;

const ROW_COLS = 'id, target_user_id, judgment_id, item_key, kind, mode, state, holder_id, order_id, election_id, params, conduct_id, suspension_id, ledger_entry_id, transfer_case_id, undoes_action_id, created_by';

export interface JudgmentRow {
    id: string;
    target_user_id: number;
    judgment_id: string | null;
    item_key: string;
    kind: SanctionKind;
    mode: 'does' | 'owes';
    state: SanctionState;
    holder_id: number | null;
    order_id: string | null;
    election_id: number | null;
    params: Record<string, unknown> | null;
    conduct_id: number | null;
    suspension_id: string | null;
    ledger_entry_id: string | null;
    transfer_case_id: string | null;
    undoes_action_id: string | null;
    created_by: number | null;
}

interface JudgmentFacts {
    id: string;
    caseId: string;
    /** The version entered: only its rows are carried out. */
    version: number;
    finding: JudgmentFinding;
    draftedBy: number | null;
    basis: string;
    hrCaseId: string | null;
    ref: string;
}

/** The entered judgment and its case, or null (not this org's, or not entered). Throws on a failed read. */
async function readEntered(organizationId: string, judgmentId: string): Promise<JudgmentFacts | null> {
    const { data, error } = await supabase.from('government_judgments')
        .select('id, case_id, state, version, finding, drafted_by')
        .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
    if (error) throw new Error(`readEntered: ${error.code ?? 'read failed'}`);
    const j = data as { id: string; case_id: string; state: string; version: number; finding: JudgmentFinding; drafted_by: number | null } | null;
    if (!j || j.state !== 'entered') return null;
    const { data: c, error: caseError } = await supabase.from('government_cases')
        .select('id, basis, hr_case_id, ref_year, ref_seq')
        .eq('organization_id', organizationId).eq('id', j.case_id).maybeSingle();
    if (caseError) throw new Error(`readEntered: ${caseError.code ?? 'read failed'}`);
    const k = c as { basis: string; hr_case_id: string | null; ref_year: number; ref_seq: number } | null;
    if (!k) return null;
    return { id: j.id, caseId: j.case_id, version: j.version, finding: j.finding, draftedBy: j.drafted_by, basis: k.basis, hrCaseId: k.hr_case_id, ref: caseRef(k.ref_year, k.ref_seq) };
}

/**
 * Rows that are not the entered version's, withdrawn before anything is carried out (compare-and-set on the state read):
 * one an older version planned that the entry turned due or owed (its withdrawal failed, or raced the entry), and any row
 * still planned (written after the entry: it never enters). A due row is withdrawn only while no carry-out holds it
 * (`notified_at IS NULL`, the app's claim, as withdrawUnclaimedSanction): a claim taken first is never withdrawn under, so
 * what that carry-out does is recorded on its row; given back (or freed when stale by the People Ops sweep), the next
 * carry-out withdraws it. Answers every such row's id (each is skipped: withdrawn here, left under its claim or moved by
 * another writer). Throws on a failed write.
 */
async function withdrawStrayRows(organizationId: string, j: JudgmentFacts, rows: readonly JudgmentRow[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const r of rows) {
        const n = judgmentKeyVersion(r.item_key);
        const stray = r.state === 'planned' || ((r.state === 'due' || r.state === 'owed') && n !== null && n !== j.version);
        if (!stray) continue;
        out.add(r.id);
        const at = nowIso();
        let q = supabase.from('sanction_actions')
            .update({ state: 'withdrawn', answered_at: at, notified_at: null, updated_at: at })
            .eq('organization_id', organizationId).eq('id', r.id).eq('state', r.state);
        // Claim first: on a due row `notified_at` is a carry-out's claim.
        if (r.state === 'due') q = q.is('notified_at', null);
        const { error } = await q;
        if (error) throw new Error(`withdrawStrayRows: ${error.code ?? 'write failed'}`);
    }
    return out;
}

/** Every row of the judgment. Throws on a failed read. */
export async function judgmentRows(organizationId: string, judgmentId: string): Promise<JudgmentRow[]> {
    const { data, error } = await supabase.from('sanction_actions')
        .select(ROW_COLS)
        .eq('organization_id', organizationId)
        .eq('source', 'judgment')
        .eq('judgment_id', judgmentId)
        .order('created_at', { ascending: true })
        .limit(ROW_CAP);
    if (error) throw new Error(`judgmentRows: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as JudgmentRow[];
    if (rows.length >= ROW_CAP) throw new Error('judgmentRows: too many rows to read');
    return rows;
}

/** A due row ends `failed`, its words as its answer (compare-and-set on due). */
async function failRow(organizationId: string, row: JudgmentRow, words: string): Promise<boolean> {
    const at = nowIso();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ state: 'failed', answered_at: at, answered_reason: words, notified_at: null, updated_at: at })
        .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'due')
        .select('id');
    if (error) throw new Error(`failRow: ${error.code ?? 'write failed'}`);
    return ((data ?? []) as unknown[]).length > 0;
}

/** A due row the court carried out itself ends `done` (with its words when it says what stayed). */
async function doneRow(organizationId: string, row: JudgmentRow, effect: Record<string, unknown> = {}, words?: string): Promise<boolean> {
    const at = nowIso();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ ...effect, state: 'done', answered_at: at, ...(words ? { answered_reason: words } : {}), notified_at: null, updated_at: at })
        .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'due')
        .select('id');
    if (error) throw new Error(`doneRow: ${error.code ?? 'write failed'}`);
    return ((data ?? []) as unknown[]).length > 0;
}

// ── Lasting failures ─────────

/** The member is gone (deleted or departed). Throws on a failed read. */
async function memberGone(organizationId: string, memberId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('id, deleted_at, departed_at')
        .eq('organization_id', organizationId).eq('id', memberId).maybeSingle();
    if (error) throw new Error(`memberGone: ${error.code ?? 'read failed'}`);
    const u = data as { deleted_at: string | null; departed_at: string | null } | null;
    return !u || u.deleted_at != null || u.departed_at != null;
}

/** The words a due row can never be carried out with, or null (carry it out, or let it wait). Throws on a failed read. */
async function lastingFailureOf(organizationId: string, row: JudgmentRow): Promise<string | null> {
    if (await memberGone(organizationId, row.target_user_id)) return JUDGMENT_EFFECT_WORDS.memberLeft;
    if (row.kind === 'fine' && !row.ledger_entry_id) {
        if (!(await financesSwitchOn(organizationId))) return JUDGMENT_EFFECT_WORDS.financesOff;
        const accountId = row.params?.account_id;
        const { data, error } = await supabase.from('treasury_accounts').select('id, is_active')
            .eq('organization_id', organizationId).eq('id', isId(accountId) ? accountId : -1).maybeSingle();
        if (error) throw new Error(`lastingFailureOf: ${error.code ?? 'read failed'}`);
        if (!data || (data as { is_active: boolean }).is_active !== true) return JUDGMENT_EFFECT_WORDS.accountClosed;
    }
    if (row.kind === 'suspension' && !row.suspension_id) {
        const privilege = row.params?.privilege;
        const module = isSuspendablePrivilege(privilege) ? SUSPENSION_MODULE[privilege] : null;
        // An unread switch is not "off": the row waits.
        if (module !== null && (await moduleSwitchOf(organizationId, module)) === false) return JUDGMENT_EFFECT_WORDS.moduleOff;
    }
    if (row.kind === 'seat_removal' && row.mode === 'does' && isId(row.holder_id)) {
        const { data, error } = await liveSeatFilter(supabase.from('government_position_holders').select('id')
            .eq('organization_id', organizationId).eq('id', row.holder_id).limit(1), nowIso());
        if (error) throw new Error(`lastingFailureOf: ${error.code ?? 'read failed'}`);
        if (((data ?? []) as unknown[]).length === 0) return JUDGMENT_EFFECT_WORDS.seatEnded;
    }
    return null;
}

/** A suspension's end is set when it is first carried out (its length from now, inside the 1 to 90 day bound). */
async function setSuspensionEnd(organizationId: string, row: JudgmentRow): Promise<JudgmentRow> {
    if (row.kind !== 'suspension' || typeof row.params?.ends_at === 'string') return row;
    const endsAt = suspensionEndFor(row.params?.days);
    if (endsAt === null) return row;
    const params = { ...(row.params ?? {}), ends_at: endsAt };
    const { error } = await supabase.from('sanction_actions').update({ params, updated_at: nowIso() })
        .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'due').is('suspension_id', null);
    if (error) throw new Error(`setSuspensionEnd: ${error.code ?? 'write failed'}`);
    return { ...row, params };
}

const itemOf = (row: JudgmentRow): SanctionItem => ({
    key: row.item_key,
    kind: row.kind,
    mode: row.mode,
    targetUserId: row.target_user_id,
    params: (row.params ?? {}) as SanctionItem['params'],
    ...(isId(row.holder_id) ? { holderId: row.holder_id } : {}),
    ...(row.order_id ? { orderId: row.order_id } : {}),
    ...(isId(row.election_id) ? { electionId: row.election_id } : {}),
});

// ── The undo table ───────────────────────────────────────────────────────────────

interface OverturnedRow {
    id: string; kind: SanctionKind; state: SanctionState; target_user_id: number; source: string; judgment_id: string | null;
    holder_id: number | null; params: Record<string, unknown> | null; conduct_id: number | null; suspension_id: string | null;
    ledger_entry_id: string | null; transfer_case_id: string | null; notified_at: string | null;
}
const OVERTURNED_COLS = 'id, kind, state, target_user_id, source, judgment_id, holder_id, params, conduct_id, suspension_id, ledger_entry_id, transfer_case_id, notified_at';

async function readOverturned(organizationId: string, id: string): Promise<OverturnedRow | null> {
    const { data, error } = await supabase.from('sanction_actions').select(OVERTURNED_COLS)
        .eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`readOverturned: ${error.code ?? 'read failed'}`);
    return (data as OverturnedRow | null) ?? null;
}

/** A conduct entry withdrawn: People Ops' by its own writer, a judgment's by that judgment. */
async function withdrawEntry(organizationId: string, entryId: number, ownJudgmentId: string | null, by: number): Promise<void> {
    try {
        if (ownJudgmentId) await withdrawConductByJudgment(organizationId, entryId, ownJudgmentId, by);
        else await withdrawConductEntry(organizationId, by, entryId);
    } catch (err) {
        // Already withdrawn is the reversal done.
        if (err instanceof RenderableDenial && err.clientCode === 'CONDUCT_WITHDRAWN') return;
        throw err;
    }
}

/** One suspension lifted, by its id (a finding may carry two; only the overturned one is lifted). Idempotent. */
async function liftSuspension(organizationId: string, suspensionId: string, by: number, reason: string): Promise<void> {
    const { error } = await supabase.from('member_suspensions')
        .update({ lifted_at: nowIso(), lifted_by: by, lifted_reason: reason })
        .eq('organization_id', organizationId).eq('id', suspensionId).is('lifted_at', null);
    if (error) throw new Error(`liftSuspension: ${error.code ?? 'write failed'}`);
}

/** A court-only row written for the overturned one (reseat, ban review, rank restore, fine refund), idempotent on its key. */
async function courtRowFor(organizationId: string, judgmentId: string, by: number, item: SanctionItem, overturnedId: string): Promise<string> {
    const [result] = await applySanctions(organizationId, { kind: 'court', id: by }, { kind: 'judgment', id: judgmentId }, [item]);
    const { error } = await supabase.from('sanction_actions').update({ undoes_action_id: overturnedId })
        .eq('organization_id', organizationId).eq('id', result.sanctionId).is('undoes_action_id', null);
    if (error) throw new Error(`courtRowFor: ${error.code ?? 'write failed'}`);
    return result.sanctionId;
}

const shortId = (id: string) => id.replace(/-/g, '').slice(0, 12).toLowerCase();

/** The refund's pending payout: the collected fine's amount back to the member from its account, idempotent by its line. */
function postFineRefund(organizationId: string, j: JudgmentFacts, by: number, fine: { amount: number; account_id: number }, targetUserId: number) {
    return postLedgerEntry({
        organizationId, actorUserId: by, source: 'government', sourceId: judgmentRefundSourceIdOf(j.id), direction: 'out',
        amount: Math.abs(fine.amount), category: 'payout', accountId: fine.account_id, counterpartyUserId: targetUserId,
        notes: judgmentRefundNotesOf(j.ref),
    });
}

/** A ledger entry's status and figures, or null when the ledger holds no such entry. Throws on a failed read. */
async function ledgerEntryOf(organizationId: string, id: string): Promise<{ id: string; status: string; amount: number; account_id: number } | null> {
    const { data, error } = await supabase.from('treasury_ledger_entries').select('id, status, amount, account_id')
        .eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`ledgerEntryOf: ${error.code ?? 'read failed'}`);
    return (data as { id: string; status: string; amount: number; account_id: number } | null) ?? null;
}

/**
 * A fine refund (due) follows its payout's SETTLED fate, never the posting: `done` once the desk has paid it (the entry
 * confirmed); while it waits on the desk (pending) the row stays due and the clock reads it again. A payout the desk
 * REJECTED never ends the refund: it is owed again and posted afresh as a new pending payout on the same source line (a
 * rejected line is no longer live, so postLedgerEntry writes it once; the treasurers are told through tellApprovers' owed
 * notice, which the desk's approve and reject resolve). A payout the desk REVERSED (only a paid one can be) is the desk's
 * settled answer, as the spine holds a reversal final: the row is done, saying so in words, whether the clock saw it paid
 * first or not (one rule, never the timing). Money only through postLedgerEntry. Throws on a failure that may pass (the
 * row waits).
 */
async function settleFineRefund(organizationId: string, j: JudgmentFacts, row: JudgmentRow, by: number): Promise<void> {
    if (row.ledger_entry_id) {
        const payout = await ledgerEntryOf(organizationId, row.ledger_entry_id);
        if (payout?.status === 'confirmed') {
            await doneRow(organizationId, row);
            return;
        }
        if (payout?.status === 'reversed') {
            await doneRow(organizationId, row, {}, JUDGMENT_EFFECT_WORDS.refundReversed);
            return;
        }
        if (payout?.status !== 'rejected') return;
    }
    // Owed again (or never linked): the collected fine, read from the row it overturned.
    const po = row.undoes_action_id ? await readOverturned(organizationId, row.undoes_action_id) : null;
    const fine = po?.ledger_entry_id ? await ledgerEntryOf(organizationId, po.ledger_entry_id) : null;
    if (!fine || fine.status !== 'collected') {
        log.warn('justice: a fine refund has no collected fine to pay back; it waits', { organizationId, sanctionId: row.id });
        return;
    }
    const posted = await postFineRefund(organizationId, j, by, fine, row.target_user_id);
    if (posted.status === 'finances_off') {
        await failRow(organizationId, row, JUDGMENT_EFFECT_WORDS.financesOff);
        return;
    }
    // Relinked on the entry the row named (compare-and-set), so two runs never both move it.
    const relink = supabase.from('sanction_actions').update({ ledger_entry_id: posted.entry.id, updated_at: nowIso() })
        .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'due');
    const { error } = row.ledger_entry_id ? await relink.eq('ledger_entry_id', row.ledger_entry_id) : await relink.is('ledger_entry_id', null);
    if (error) throw new Error(`settleFineRefund: ${error.code ?? 'write failed'}`);
}

/**
 * Put right one carried-out row (the undo table). Answers 'reversed' (the row is then answered undone), 'stays' (a posted
 * transfer, a revoke, a void: said on the judgment) or 'failed' with words. Throws on a failure that may pass.
 */
async function reverse(organizationId: string, j: JudgmentFacts, po: OverturnedRow, by: number): Promise<{ how: 'reversed' | 'stays' | 'failed'; words?: string }> {
    const reason = j.basis === 'appeal' ? APPEAL_UNDO_REASON : `Overturned by judgment ${j.ref}.`;
    switch (po.kind) {
        case 'conduct':
            if (isId(po.conduct_id)) await withdrawEntry(organizationId, po.conduct_id, po.source === 'judgment' ? po.judgment_id : null, by);
            return { how: 'reversed' };
        case 'suspension':
            // A replaced judgment's suspensions all go; a Dispute lifts only the one unticked.
            if (po.source === 'judgment' && po.judgment_id) await liftSuspensionBySource(organizationId, { kind: 'judgment', id: po.judgment_id }, by, reason);
            else if (po.suspension_id) await liftSuspension(organizationId, po.suspension_id, by, reason);
            return { how: 'reversed' };
        case 'fine': {
            if (!po.ledger_entry_id) return { how: 'reversed' };
            const { data, error } = await supabase.from('treasury_ledger_entries').select('id, status, amount, account_id')
                .eq('organization_id', organizationId).eq('id', po.ledger_entry_id).maybeSingle();
            if (error) throw new Error(`reverse: ${error.code ?? 'read failed'}`);
            const entry = data as { id: string; status: string; amount: number; account_id: number } | null;
            if (!entry) return { how: 'reversed' };
            // Still owed: withdrawn as a receivable (a payment claim waiting on the desk throws, and the retry tries again).
            if (entry.status === 'receivable') {
                await withdrawReceivable(organizationId, by, entry.id, reason);
                return { how: 'reversed' };
            }
            if (entry.status !== 'collected') return { how: 'reversed' };
            // Collected: a pending payout back to the member, which the Finances desk approves. The refund row stays DUE,
            // linked to that payout, until the desk pays it (settleFineRefund): posted is not paid.
            const posted = await postFineRefund(organizationId, j, by, entry, po.target_user_id);
            if (posted.status === 'finances_off') return { how: 'failed', words: JUDGMENT_EFFECT_WORDS.financesOff };
            const refundId = await courtRowFor(organizationId, j.id, by, {
                key: `refund-${shortId(po.id)}`, kind: 'fine_refund', mode: 'does', targetUserId: po.target_user_id, params: {},
            }, po.id);
            const { error: refundError } = await supabase.from('sanction_actions')
                .update({ ledger_entry_id: posted.entry.id, updated_at: nowIso() })
                .eq('organization_id', organizationId).eq('id', refundId).eq('state', 'due').is('ledger_entry_id', null);
            if (refundError) throw new Error(`reverse: ${refundError.code ?? 'write failed'}`);
            return { how: 'reversed' };
        }
        case 'seat_removal': {
            if (!isId(po.holder_id)) return { how: 'reversed' };
            const { data, error } = await supabase.from('government_position_holders')
                .select(`id, position_id, position:government_positions!inner(${APEX_POSITION_COLS})`)
                .eq('organization_id', organizationId).eq('id', po.holder_id).limit(1);
            if (error) throw new Error(`reverse: ${error.code ?? 'read failed'}`);
            const seat = ((data ?? []) as Array<{ position_id: number; position: ApexPositionFields | ApexPositionFields[] | null }>)[0];
            if (!seat) return { how: 'reversed' };
            const office = Array.isArray(seat.position) ? seat.position[0] : seat.position;
            const desk = !office || isApexPosition(office) ? 'gov:admin' : 'gov:manage';
            await courtRowFor(organizationId, j.id, by, {
                key: `reseat-${shortId(po.id)}`, kind: 'reseat', mode: 'owes', targetUserId: po.target_user_id,
                params: { holder_id: po.holder_id, position_id: seat.position_id, desk },
            }, po.id);
            return { how: 'reversed' };
        }
        case 'org_removal':
            await courtRowFor(organizationId, j.id, by, {
                key: `ban-review-${shortId(po.id)}`, kind: 'ban_review', mode: 'owes', targetUserId: po.target_user_id, params: {},
            }, po.id);
            return { how: 'reversed' };
        case 'rank_demotion': {
            const from = po.params?.from_rank_id;
            await courtRowFor(organizationId, j.id, by, {
                key: `rank-restore-${shortId(po.id)}`, kind: 'rank_restore', mode: 'owes', targetUserId: po.target_user_id,
                params: { to_rank_id: isId(from) ? from : null },
            }, po.id);
            return { how: 'reversed' };
        }
        default:
            // A posted transfer, a revoke, a void and the court's own kinds stay; the judgment says so.
            return { how: 'stays', words: JUDGMENT_LINE_WORDS.stays };
    }
}

/** A due row taken up for its withdrawal: a compare-and-set on no claim (claimDue's), or null while another holds it. */
async function claimOpenRow(organizationId: string, id: string): Promise<string | null> {
    const at = nowIso();
    const { data, error } = await supabase.from('sanction_actions').update({ notified_at: at, updated_at: at })
        .eq('organization_id', organizationId).eq('id', id).eq('state', 'due').is('notified_at', null).select('id');
    if (error) throw new Error(`claimOpenRow: ${error.code ?? 'write failed'}`);
    return ((data ?? []) as unknown[]).length > 0 ? at : null;
}

/** The claim given back (the row is still due): only this one. Best-effort: a stale claim is freed by people_ops_daily. */
async function giveBackClaim(organizationId: string, id: string, claim: string): Promise<void> {
    const { error } = await supabase.from('sanction_actions').update({ notified_at: null })
        .eq('organization_id', organizationId).eq('id', id).eq('state', 'due').eq('notified_at', claim);
    if (error) log.warn('justice: an undo did not give back its claim; the sweep frees it when stale', { organizationId, sanctionId: id });
}

/** Carry out one undo row (due): the overturned row withdrawn while open, put right once carried out. Throws to wait. */
async function carryOutUndo(organizationId: string, j: JudgmentFacts, row: JudgmentRow, by: number): Promise<void> {
    if (!row.undoes_action_id) {
        // A Dispute's own entry (no People Ops item named it): withdrawn.
        const entry = row.params?.conduct_id;
        if (row.kind === 'conduct' && isId(entry)) await withdrawEntry(organizationId, entry, null, by);
        await doneRow(organizationId, row);
        return;
    }
    const po = await readOverturned(organizationId, row.undoes_action_id);
    if (!po) {
        await doneRow(organizationId, row);
        return;
    }
    // A due row its carry-out has taken up (a live claim on `notified_at`, lib/db/sanctions.ts claimDue) waits: withdrawn
    // under the claim, a fine posted by that carry-out would stay a receivable. The retry reads it again (carried out: put
    // right below; a stale claim freed by the People Ops sweep: withdrawn). A claim taken after this read is caught by the
    // withdrawal's own compare-and-set (`notified_at IS NULL`), which then misses and waits the same way.
    if (po.state === 'due' && po.notified_at !== null) return;
    if (po.state === 'due' || po.state === 'owed') {
        // A due row is taken up first, on the app's own claim (notified_at, lib/db/sanctions.ts claimDue): one the app is
        // carrying out right now is never withdrawn under it (a fine it posts would stay a receivable on a withdrawn row),
        // so the undo waits for the retry; and while the claim is held here nothing else carries it out.
        const claim = po.state === 'due' ? await claimOpenRow(organizationId, po.id) : null;
        if (po.state === 'due' && claim === null) return;
        try {
            // One posted or declined meanwhile answers its own row, so the withdrawal below misses and the retry reads it
            // again (a posted one then stays, and is said).
            if (po.kind === 'unit_transfer' && po.transfer_case_id) await cancelSanctionTransfer(organizationId, po.transfer_case_id, by, `Withdrawn by judgment ${j.ref}.`);
            await answerSanctionAction(organizationId, po.id, by, 'withdrawn', `Withdrawn by judgment ${j.ref}.`);
        } catch (err) {
            if (claim !== null) await giveBackClaim(organizationId, po.id, claim);
            // Answered elsewhere first: read again on the retry.
            if (!(err instanceof RenderableDenial && err.clientCode === 'SANCTION_ANSWERED')) throw err;
            return;
        }
        await doneRow(organizationId, row);
        return;
    }
    if (po.state !== 'done' && po.state !== 'accepted') {
        await doneRow(organizationId, row);
        return;
    }
    const out = await reverse(organizationId, j, po, by);
    if (out.how === 'failed') {
        await failRow(organizationId, row, out.words as string);
        return;
    }
    if (out.how === 'reversed') {
        try {
            await answerSanctionAction(organizationId, po.id, by, 'undone', `Undone by judgment ${j.ref}.`);
        } catch (err) {
            if (!(err instanceof RenderableDenial && err.clientCode === 'SANCTION_ANSWERED')) throw err;
        }
    }
    await doneRow(organizationId, row, {}, out.how === 'stays' ? out.words : undefined);
}

// ── The carry-out ────────────────────────────────────────────────────────────────

export interface EffectLine { sanctionId: string; kind: SanctionKind; state: SanctionState; words: string | null }

export interface CarryOutAnswer {
    judgmentId: string;
    /** Carried out, accepted, withdrawn or undone. */
    done: EffectLine[];
    /** Still due (the retry carries it out) or owed to a desk. */
    waiting: EffectLine[];
    /** Could not be, for good: the words are on the judgment. */
    failed: EffectLine[];
    concluded: boolean;
}

/** The judgment's People Ops case is still with the court (an hr basis): it is closed by the judgment (one line). */
async function closePeopleOpsCase(organizationId: string, j: JudgmentFacts): Promise<void> {
    if (j.basis !== 'hr' || !j.hrCaseId) return;
    const { data, error } = await supabase.from('hr_applications').select('id, outcome, ladder_stage')
        .eq('organization_id', organizationId).eq('id', j.hrCaseId).maybeSingle();
    if (error) throw new Error(`closePeopleOpsCase: ${error.code ?? 'read failed'}`);
    const c = data as { outcome: string | null; ladder_stage: string | null } | null;
    if (!c || c.outcome !== null || c.ladder_stage !== 'with_court') return;
    await closeByJudgment(organizationId, j.hrCaseId, j.id, j.finding);
}

/**
 * Carry out every due or owed row of an entered judgment, idempotently. `actorId` is who the effects are attributed
 * to (the entering judge; the retry: the drafter). Never throws for one row: its state says what happened. Throws
 * only when the judgment itself cannot be read.
 */
export async function carryOutJudgment(organizationId: string, judgmentId: string, opts: { actorId?: number } = {}): Promise<CarryOutAnswer> {
    if (!organizationId) throw new Error('carryOutJudgment: organizationId is required');
    return (await carryOut(organizationId, judgmentId, opts)).answer;
}

/**
 * The carry-out, and whether it moved anything: a row that was due or owed when it began and is in another state after,
 * or the case concluded. The clock's retry logs and signals only a judgment that moved.
 */
async function carryOut(organizationId: string, judgmentId: string, opts: { actorId?: number }): Promise<{ answer: CarryOutAnswer; moved: boolean }> {
    const answer: CarryOutAnswer = { judgmentId, done: [], waiting: [], failed: [], concluded: false };
    const stay = { answer, moved: false };
    const j = await readEntered(organizationId, judgmentId);
    if (!j) return stay;
    const rows = await judgmentRows(organizationId, judgmentId);
    const by = isId(opts.actorId) ? opts.actorId : isId(j.draftedBy) ? j.draftedBy : rows.map((r) => r.created_by).find(isId);
    if (!isId(by)) {
        log.warn('justice: a judgment has nobody to carry it out in the name of', { organizationId, judgmentId });
        return stay;
    }

    // Only the entered version's rows are ever carried out: another version's are withdrawn first. Nothing is carried out
    // while that cannot be written (the retry asks again).
    let stray: Set<string>;
    try {
        stray = await withdrawStrayRows(organizationId, j, rows);
    } catch (err) {
        log.warn("justice: a judgment's rows of another version could not be withdrawn; nothing carried out", { organizationId, judgmentId, err: (err as Error)?.message });
        return stay;
    }

    try {
        await closePeopleOpsCase(organizationId, j);
    } catch (err) {
        log.error("justice: a judgment did not close its People Ops case; the retry tries again", { organizationId, judgmentId, err: (err as Error)?.message });
    }

    const toApply: JudgmentRow[] = [];
    for (const row of rows) {
        if (stray.has(row.id) || (row.state !== 'due' && row.state !== 'owed')) continue;
        try {
            // A fine refund is settled by its payout's fate, never by the undo it was written for (that row is undone).
            if (row.kind === 'fine_refund') {
                if (row.state === 'due') await settleFineRefund(organizationId, j, row, by);
                continue;
            }
            if (isUndoSanction(row)) {
                if (row.state === 'due') await carryOutUndo(organizationId, j, row, by);
                continue;
            }
            if (row.state === 'due') {
                const words = await lastingFailureOf(organizationId, row);
                if (words !== null) {
                    await failRow(organizationId, row, words);
                    continue;
                }
            }
            toApply.push(await setSuspensionEnd(organizationId, row));
        } catch (err) {
            log.warn('justice: a judgment line waits (its read or write failed)', { organizationId, judgmentId, sanctionId: row.id, err: (err as Error)?.message });
        }
    }
    if (toApply.length > 0) {
        try {
            await applySanctions(organizationId, { kind: 'court', id: by }, { kind: 'judgment', id: judgmentId }, toApply.map(itemOf));
        } catch (err) {
            log.warn('justice: the judgment lines were left due (the apply failed)', { organizationId, judgmentId, err: (err as Error)?.message });
        }
    }

    let after: JudgmentRow[];
    try {
        after = await judgmentRows(organizationId, judgmentId);
    } catch {
        // What moved cannot be told: said as moved, so the clock signals rather than staying quiet on a change.
        return { answer, moved: true };
    }
    const reasons = await answeredReasons(organizationId, after.filter((r) => r.state === 'failed' || r.state === 'done').map((r) => r.id));
    for (const r of after) {
        const line: EffectLine = { sanctionId: r.id, kind: r.kind, state: r.state, words: reasons.get(r.id) ?? null };
        if (r.state === 'failed') answer.failed.push(line);
        else if (r.state === 'due' || r.state === 'owed') answer.waiting.push(line);
        else if (r.state !== 'planned') answer.done.push(line);
    }
    answer.concluded = await concludeIfSettled(organizationId, judgmentId);
    const was = new Map(rows.map((r) => [r.id, r.state] as const));
    const moved = answer.concluded || after.some((r) => {
        const before = was.get(r.id);
        return (before === 'due' || before === 'owed') && r.state !== before;
    });
    return { answer, moved };
}

/** The words a row was answered with (a failure's, or what stayed). Best-effort: an unread answer prints none. */
async function answeredReasons(organizationId: string, ids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const { data, error } = await supabase.from('sanction_actions').select('id, answered_reason')
        .eq('organization_id', organizationId).in('id', [...ids]).limit(ids.length);
    if (error) return out;
    for (const r of (data ?? []) as Array<{ id: string; answered_reason: string | null }>) if (r.answered_reason) out.set(r.id, r.answered_reason);
    return out;
}

/**
 * The case concludes once every row of its judgment is settled: ONE guarded write from decided. Answers whether the case
 * is concluded now. Never throws (a read that fails leaves it decided; the clock asks again).
 */
export async function concludeIfSettled(organizationId: string, judgmentId: string): Promise<boolean> {
    if (!organizationId || !isSanctionId(judgmentId)) return false;
    try {
        const { data: j, error } = await supabase.from('government_judgments').select('case_id, state')
            .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
        if (error || !j || (j as { state: string }).state !== 'entered') return false;
        const { count, error: countError } = await supabase.from('sanction_actions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('source', 'judgment').eq('judgment_id', judgmentId).in('state', [...UNSETTLED]);
        if (countError || count === null || count > 0) return false;
        const caseId = (j as { case_id: string }).case_id;
        const { error: moveError } = await supabase.from('government_cases').update({ state: 'concluded' })
            .eq('organization_id', organizationId).eq('id', caseId).eq('state', 'decided');
        if (moveError) return false;
        const { data: c } = await supabase.from('government_cases').select('state')
            .eq('organization_id', organizationId).eq('id', caseId).maybeSingle();
        return (c as { state: string } | null)?.state === 'concluded';
    } catch (err) {
        log.warn('justice: a case was not concluded', { organizationId, judgmentId, err: (err as Error)?.message });
        return false;
    }
}

/** The retry's scan: a judgment's row still due. ONE definition, put on the scan and on the court slice's probe (./clock.ts). */
export const JUDGMENT_RETRY_DUE: DuePredicate = [{ col: 'source', op: 'eq', val: 'judgment' }, { col: 'state', op: 'eq', val: 'due' }];

/**
 * The re-runnable entry point: the judgments of this org with a row still due, oldest first, at most RETRY_BATCH rows
 * read, each carried out again (idempotent). Answers how many judgments MOVED (a row out of due or owed, or the case
 * concluded), never how many it took up: a row that stays due tick after tick is not logged or signalled each time. Never
 * throws.
 */
export async function retryJudgmentEffects(organizationId: string): Promise<number> {
    if (!organizationId) return 0;
    try {
        const { data, error } = await applyDue(supabase.from('sanction_actions').select('judgment_id')
            .eq('organization_id', organizationId), JUDGMENT_RETRY_DUE)
            .order('updated_at', { ascending: true }).limit(RETRY_BATCH);
        if (error) throw new Error(`retryJudgmentEffects: ${error.code ?? 'read failed'}`);
        const ids = [...new Set(((data ?? []) as Array<{ judgment_id: string | null }>).map((r) => r.judgment_id).filter(isSanctionId))];
        let moved = 0;
        for (const id of ids) if ((await carryOut(organizationId, id, {})).moved) moved++;
        return moved;
    } catch (err) {
        log.warn('justice: the judgment effects were not taken up again', { organizationId, err: (err as Error)?.message });
        return 0;
    }
}

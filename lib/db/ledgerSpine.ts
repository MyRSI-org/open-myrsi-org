// Foundation 04 — the treasury spine's module door.
//
// SERVER-INTERNAL. Nothing here is an action and nothing here may become one: a module (a sale, a
// request fee, a repair) calls postLedgerEntry from its own completing path, and the receivable acts
// are reached only through the finance:* handlers, which the dispatcher has already gated. The ESLint
// import ban keeps this file out of api/actions/operations.ts and lib/db/ops.ts, so the op-owner
// bypass can never reach a money writer.
//
// What a module may write, and what it may not:
//   - money it EXPECTS (direction 'in') is a `receivable` deposit: it moves no balance and no
//     available figure, and it is de-duplicated by its source record. "Mark paid" turns it into a
//     normal pending claim, and that claim's approval collects it (a 010 trigger).
//   - money it OWES (direction 'out') is a `pending` withdrawal, or a payout when it names a
//     member. A human on the desk pays it (nobody is paid automatically).
//   - never `confirmed`. The status is DERIVED here from the direction, never passed in. Confirmed rows
//     are written only by the finance_* SQL functions behind finance:* actions.
//   - never an operation's money. The settlement is that one writer (finance_settle_operation), and a
//     second, hand-rolled op-sourced row would collide with the settlement's own belts.
//
// Finances is opt-in (lib/modules.ts): with the module off a module write returns `finances_off` and
// writes nothing, so a sale or a repair never fails because the treasury is switched off. The switch
// is read UNCACHED (isModuleOn memoises for five minutes, so another replica's switch-off would still
// read "on"), and an unreadable switch THROWS — collapsing it to "off" would silently lose a money
// record.

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { toLedgerEntry } from './mappers.js';
import { LEDGER_SELECT, rejectLedgerEntry, accountArchivedDenial, isAccountArchivedError } from './finances.js';
import { countExactly } from './exactReads.js';
import { resolveNotifications } from './notifications.js';
// The pure module that owns the word (lib/db/settlement.ts re-exports it): lib/db/organizations.ts
// and lib/db/system.ts import this file, so it stays off the settlement's own read graph.
import { PAYOUTS_OWED_TYPE } from '../settlementPlan.js';
import { sendPushToPermission } from '../push.js';
import { SecurityDenial, RenderableDenial, refusedDenial } from '../errors.js';
import { OWN_RECORD_WORDS } from '../ownRecord.js';
import { moduleOn } from '../modules.js';
import {
    isLedgerSource,
    isLedgerSourceId,
    isLedgerCategory,
    ledgerCategoryDirection,
    type LedgerCategory,
    type LedgerSource,
    LEDGER_COUNTERPARTY_TEXT_MAX,
    LEDGER_NOTE_MAX,
    FINANCE_DESK_LINK,
} from '../ledger.js';
import { log as baseLog } from '../log.js';
import type { LedgerEntry } from '../../types.js';

const log = baseLog.child({ module: 'db.ledgerSpine' });

type LedgerRow = Parameters<typeof toLedgerEntry>[0];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPositiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * A counterparty named in text (a guest, an outside buyer), and a module's note on its entry and the reason a
 * receivable is withdrawn: ONE pair of bounds, lib/ledger.ts's, for hand-written and module entries alike.
 */
export { LEDGER_COUNTERPARTY_TEXT_MAX, LEDGER_NOTE_MAX };

export interface PostLedgerEntryInput {
    organizationId: string;
    actorUserId: number;
    /** The spine pair; `sourceId` names the LINE when a record has several. */
    source: LedgerSource;
    sourceId: string;
    direction: 'in' | 'out';
    /** Positive safe integer aUEC. The sign comes from the direction. */
    amount: number;
    /** Must point the way the money moves; never 'correction'. */
    category: LedgerCategory;
    /** In the org and active. */
    accountId: number;
    /** A user in the org (a departed member is allowed: an owed payment stays theirs). */
    counterpartyUserId?: number | null;
    /** ≤ 100 characters. */
    counterpartyText?: string | null;
    /** In the org. */
    operationUuid?: string | null;
    /** ≤ 500 characters. */
    notes?: string | null;
}

export type PostLedgerEntryResult =
    | { status: 'written' | 'exists'; entry: LedgerEntry }
    | { status: 'finances_off' };

interface ShapedEntry {
    source: LedgerSource;
    sourceId: string;
    direction: 'in' | 'out';
    amount: number;
    category: LedgerCategory;
    accountId: number;
    actorUserId: number;
    counterpartyUserId: number | null;
    counterpartyText: string | null;
    operationUuid: string | null;
    notes: string | null;
}

const optionalText = (raw: unknown, max: number, field: string): string | null => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw new Error(`postLedgerEntry: ${field} must be text`);
    const t = raw.trim();
    if (t.length > max) throw new Error(`postLedgerEntry: ${field} is longer than ${max} characters`);
    return t || null;
};

/**
 * Pure: the caller's input, checked. A refusal here is a CALLER bug (a module passing a word the
 * ledger does not have), so it throws — loudly, before anything is read or written.
 */
function shapeEntry(input: PostLedgerEntryInput): ShapedEntry {
    const { source, sourceId, direction, amount, category, accountId, actorUserId } = input;
    if (!isLedgerSource(source)) throw new Error('postLedgerEntry: unknown source');
    if (source === 'operation') throw new Error("postLedgerEntry: an operation's money is written by its settlement");
    if (!isLedgerSourceId(sourceId)) throw new Error('postLedgerEntry: malformed sourceId');
    if (direction !== 'in' && direction !== 'out') throw new Error("postLedgerEntry: direction must be 'in' or 'out'");
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error('postLedgerEntry: amount must be a positive whole number');
    }
    // The caller fixes the category; it must point the way the money moves. CORRECTION goes either
    // way, so it never matches a direction — a module cannot write one.
    if (!isLedgerCategory(category) || ledgerCategoryDirection(category) !== direction) {
        throw new Error(`postLedgerEntry: category does not match the direction '${direction}'`);
    }
    if (!isPositiveId(accountId)) throw new Error('postLedgerEntry: accountId is required');
    if (!isPositiveId(actorUserId)) throw new Error('postLedgerEntry: actorUserId is required');
    const cp = input.counterpartyUserId ?? null;
    if (cp !== null && !isPositiveId(cp)) throw new Error('postLedgerEntry: malformed counterpartyUserId');
    const op = input.operationUuid ?? null;
    if (op !== null && (typeof op !== 'string' || !UUID_RE.test(op))) throw new Error('postLedgerEntry: malformed operationUuid');
    return {
        source,
        sourceId,
        direction,
        amount,
        category,
        accountId,
        actorUserId,
        counterpartyUserId: cp,
        counterpartyText: optionalText(input.counterpartyText, LEDGER_COUNTERPARTY_TEXT_MAX, 'counterpartyText'),
        operationUuid: op,
        notes: optionalText(input.notes, LEDGER_NOTE_MAX, 'notes'),
    };
}

/**
 * Is Finances on for this org — read NOW, not from the five-minute memo. Same rule as the dispatcher's gate
 * (lib/modules.ts moduleOn: Finances is on only when `enabled === true`). A read that fails, or finds no org, throws:
 * nothing may be decided on it. Exported for a module that refuses a money item in words before its own write, never to
 * skip postLedgerEntry's own read.
 */
export async function financesSwitchOn(organizationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('organizations')
        .select('features')
        .eq('id', organizationId)
        .maybeSingle();
    if (error) throw new Error('Could not check whether Finances is on. Try again.', { cause: error });
    if (!data) throw new Error('Could not check whether Finances is on. Try again.');
    const raw = data.features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as Record<string, { enabled?: boolean } | undefined>
        : {};
    return moduleOn(features, 'finances');
}

/** One cross-org refusal; every caller names the org and the id it was guarding (ids only). */
function crossOrg(message: string, fields: Record<string, unknown>): SecurityDenial {
    return new SecurityDenial(message, { auditEvent: 'authz.cross_org.denied', fields });
}

/** The account the entry lands on: the org's, and not archived. */
async function assertActiveAccountInOrg(organizationId: string, accountId: number): Promise<void> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate account' });
    if (!data) throw crossOrg('Treasury account does not belong to this organization.', { organizationId, accountId });
    if (data.is_active === false) throw new Error('postLedgerEntry: the account is archived');
}

/**
 * A user of THIS org. `deleted_at` is deliberately not tested: a departed member keeps their row
 * and their org, and what the org owes them stays theirs.
 */
async function assertUserInOrg(organizationId: string, userId: number, field: string): Promise<void> {
    const { data, error } = await supabase.from('users')
        .select('id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate user' });
    if (!data) throw crossOrg('That member does not belong to this organization.', { organizationId, [field]: userId });
}

async function assertOperationInOrg(organizationId: string, operationUuid: string): Promise<void> {
    const { data, error } = await supabase.from('operations')
        .select('id')
        .eq('id', operationUuid)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate operation' });
    if (!data) throw crossOrg('That operation does not belong to this organization.', { organizationId, operationUuid });
}

/**
 * The owed-work notice a pending entry raises on the desk: a generic ACTION on finance:<entry id> to everyone
 * who can approve it, the actor excluded (29b: an action is owed by a different person). The body never carries
 * the amount, the memo or the source; the existing approve / reject handlers resolve it. A failure is logged
 * and never undoes the write. It posts in the org's Work channel (room, drawn from finance:approve): the title
 * and the desk link only. Exported for its call-site test (tests/notificationRoomCallSites.test.ts);
 * postLedgerEntry is its one caller.
 */
export async function tellApprovers(
    organizationId: string,
    entry: { id: string; entryType: string },
    actorUserId: number,
): Promise<void> {
    const words = entry.entryType === 'deposit'
        ? { title: 'Deposit pending review', body: 'A deposit is awaiting confirmation.', tag: 'finance-deposit' }
        : entry.entryType === 'payout'
            ? { title: 'Payout request', body: 'A payout is awaiting approval.', tag: 'finance-payout' }
            : { title: 'Withdrawal request', body: 'A withdrawal is awaiting approval.', tag: 'finance-withdrawal' };
    await sendPushToPermission('finance:approve', {
        title: words.title,
        body: words.body,
        tag: `${words.tag}-${entry.id}`,
        data: { view: 'finances', tab: 'requests', entryId: entry.id },
        notice: { kind: 'action', category: 'work', source: 'finance', sourceId: String(entry.id), link: FINANCE_DESK_LINK, excludeUserIds: [actorUserId], room: { group: 'finance:approve' } },
    }, organizationId).catch((err) => log.warn('ledger approver notice failed', { organizationId, entryId: entry.id, err }));
}

/**
 * Record what a module expects to receive or owes. See the file header for the rules. Idempotent by
 * the source line: a second call for the same (source, sourceId) while the first is live returns
 * `exists` with that entry and writes nothing (the 010 source indexes are the arbiter).
 */
export async function postLedgerEntry(input: PostLedgerEntryInput): Promise<PostLedgerEntryResult> {
    const organizationId = input?.organizationId;
    if (!organizationId) throw new Error('postLedgerEntry: organizationId is required');
    const e = shapeEntry(input);

    if (!(await financesSwitchOn(organizationId))) return { status: 'finances_off' };

    await assertUserInOrg(organizationId, e.actorUserId, 'actorUserId');
    await assertActiveAccountInOrg(organizationId, e.accountId);
    if (e.counterpartyUserId !== null) await assertUserInOrg(organizationId, e.counterpartyUserId, 'counterpartyUserId');
    if (e.operationUuid !== null) await assertOperationInOrg(organizationId, e.operationUuid);

    // DERIVED, never passed: in → a receivable deposit; out → a pending payout (a member named on a
    // PAYOUT line) or a pending withdrawal.
    const entryType = e.direction === 'in'
        ? 'deposit'
        : e.category === 'payout' && e.counterpartyUserId !== null ? 'payout' : 'withdrawal';
    const status = e.direction === 'in' ? 'receivable' : 'pending';

    const { data, error } = await supabase.from('treasury_ledger_entries')
        .insert({
            organization_id: organizationId,
            account_id: e.accountId,
            entry_type: entryType,
            amount: e.direction === 'in' ? e.amount : -e.amount,
            status,
            memo: null,
            counterparty_user_id: e.counterpartyUserId,
            counterparty_text: e.counterpartyText,
            category: e.category,
            source: e.source,
            source_id: e.sourceId,
            operation_uuid: e.operationUuid,
            notes: e.notes,
            created_by_user_id: e.actorUserId,
        })
        .select(LEDGER_SELECT)
        .single();

    // 025: the account archived after assertActiveAccountInOrg read it; the database refused the entry.
    if (isAccountArchivedError(error)) throw accountArchivedDenial(organizationId, e.accountId);
    if (error?.code === '23505') {
        const existing = await readLiveSourceLine(organizationId, e.source, e.sourceId, e.direction);
        if (!existing) throw new Error('postLedgerEntry: the source line is taken but no live entry was found');
        return { status: 'exists', entry: existing };
    }
    handleSupabaseError({ error, message: 'Failed to record the entry' });
    if (!data) throw new Error('Failed to record the entry');
    const entry = toLedgerEntry(data as unknown as LedgerRow);

    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: entry.id });
    if (status === 'pending') await tellApprovers(organizationId, entry, e.actorUserId);
    return { status: 'written', entry };
}

/** The live row holding a source line — the same predicate as the 010 index that refused the insert. */
async function readLiveSourceLine(
    organizationId: string,
    source: LedgerSource,
    sourceId: string,
    direction: 'in' | 'out',
): Promise<LedgerEntry | null> {
    let q = supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('source_id', sourceId);
    q = direction === 'in'
        // uq_treasury_ledger_receivable_source
        ? q.in('status', ['receivable', 'collected'])
        // uq_treasury_ledger_posted_out
        : q.is('transfer_group_id', null).in('entry_type', ['withdrawal', 'payout']).in('status', ['pending', 'confirmed']);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the existing entry' });
    return data ? toLedgerEntry(data as unknown as LedgerRow) : null;
}

// ---------------------------------------------------------------------------
// Receivables
// ---------------------------------------------------------------------------

// The approval columns are read so that undoing a withdrawal puts back exactly what was there.
const RECEIVABLE_COLS = 'id, account_id, entry_type, amount, status, notes, approved_by_user_id, approved_at, category, source, source_id, operation_uuid, counterparty_user_id, counterparty_text';

interface ReceivableRow {
    id: string;
    account_id: number;
    entry_type: string;
    amount: number;
    status: string;
    notes: string | null;
    approved_by_user_id: number | null;
    approved_at: string | null;
    category: string | null;
    source: string | null;
    source_id: string | null;
    operation_uuid: string | null;
    counterparty_user_id: number | null;
    counterparty_text: string | null;
}

async function loadReceivable(organizationId: string, receivableId: unknown): Promise<ReceivableRow> {
    if (typeof receivableId !== 'string' || !UUID_RE.test(receivableId)) throw new Error('That entry could not be found.');
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select(RECEIVABLE_COLS)
        .eq('id', receivableId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load entry' });
    if (!data) throw crossOrg('That entry could not be found.', { organizationId, entryId: receivableId });
    return data as ReceivableRow;
}

/** Words for a receivable that is no longer waiting, by the status it moved to. */
function notWaiting(organizationId: string, row: ReceivableRow): RenderableDenial {
    const message = row.status === 'collected'
        ? 'This payment has already been collected.'
        : row.status === 'rejected'
            ? 'This receivable was withdrawn.'
            : 'That entry is not waiting for a payment.';
    return new RenderableDenial(message, {
        auditEvent: 'finance.receivable.refused',
        outcome: 'refused',
        clientCode: 'RECEIVABLE_CLOSED',
        httpStatus: 409,
        fields: { organizationId, entryId: row.id },
    });
}

/** The live claim (pending or confirmed) recorded against a receivable, if any. */
async function readLiveClaim(organizationId: string, receivableId: string): Promise<LedgerEntry | null> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('organization_id', organizationId)
        .eq('related_entry_id', receivableId)
        .eq('entry_type', 'deposit')
        .in('status', ['pending', 'confirmed'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the payment claim' });
    return data ? toLedgerEntry(data as unknown as LedgerRow) : null;
}

/** A withdrawal refused because a payment claim for the receivable waits on the desk. */
function claimWaiting(organizationId: string, receivableId: string): RenderableDenial {
    return new RenderableDenial('A payment for this is waiting on the desk. Confirm or reject it first.', {
        auditEvent: 'finance.receivable.refused',
        outcome: 'refused',
        clientCode: 'RECEIVABLE_CLAIMED',
        httpStatus: 409,
        fields: { organizationId, entryId: receivableId },
    });
}

const CHANGED_WHILE = {
    /** A withdrawal that met a payment claim moving under it. */
    withdrawing: 'This receivable changed while you were withdrawing it. Refresh the desk.',
    /** A mark paid that met a withdrawal which then undid itself: R waits again, this claim was taken back. */
    marking: 'This receivable changed while you were marking it paid. Mark it paid again.',
} as const;

function receivableChanged(organizationId: string, receivableId: string, during: keyof typeof CHANGED_WHILE): RenderableDenial {
    return new RenderableDenial(CHANGED_WHILE[during], {
        auditEvent: 'finance.receivable.refused',
        outcome: 'refused',
        clientCode: 'RECEIVABLE_CHANGED',
        httpStatus: 409,
        fields: { organizationId, entryId: receivableId },
    });
}

// ---------------------------------------------------------------------------
// Mark paid racing withdraw. Neither act locks the receivable R: mark paid reads R and then inserts
// its claim C; withdraw counts C and then swaps R to rejected. Each re-checks after its own write —
// mark paid re-reads R, withdraw looks for C again — so at least one of them sees the other. What
// must never be left behind: a live claim on a withdrawn R (its source key is free, so the same sale
// could be raised and paid a second time), or a confirmed claim whose R is not collected. The
// database holds the second one whatever happens here: 010 approves a claim only while its R still
// waits, and collects R in the same statement (P0001 receivable_not_waiting otherwise), so a claim
// left pending on a withdrawn R by a failed re-check can be rejected but never booked.
// ---------------------------------------------------------------------------

/** On a claim a standing withdrawal rejects (ends up on the claim's notes). */
const CLAIM_ON_WITHDRAWN_REASON = 'The receivable was withdrawn.';
/** On a claim mark paid takes back because R stopped waiting while it was written. True whether that
 *  withdrawal then stands or undoes itself, so it never says "withdrawn" of a receivable that waits. */
const CLAIM_ON_CHANGED_REASON = 'The receivable changed while this payment was being recorded.';

async function readEntry(organizationId: string, entryId: string): Promise<LedgerEntry | null> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('id', entryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the payment claim' });
    return data ? toLedgerEntry(data as unknown as LedgerRow) : null;
}

/**
 * Undo a withdrawal: R goes from `rejected` back to `receivable`, with the notes and approval columns
 * it had before (`r`, read while it was still waiting). A compare-and-swap on `rejected`, so it can
 * only ever undo a withdrawal. False when nothing matched, or the write failed — a 23505 means the
 * source line was raised again in the meantime.
 */
async function restoreReceivable(organizationId: string, r: ReceivableRow): Promise<boolean> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .update({
            status: 'receivable',
            notes: r.notes,
            approved_by_user_id: r.approved_by_user_id,
            approved_at: r.approved_at,
            updated_at: new Date().toISOString(),
        })
        .eq('id', r.id)
        .eq('organization_id', organizationId)
        .eq('status', 'rejected')
        .select('id')
        .maybeSingle();
    if (error) {
        log.error('withdrawn receivable not restored', { organizationId, entryId: r.id, code: error.code });
        return false;
    }
    return data !== null;
}

/**
 * R stopped waiting while mark paid was writing its claim C: a withdrawal swapped it, or the desk
 * already approved C. C is rejected through the normal path, so nothing books for a receivable that
 * was written off. If C was approved in that gap, 010 approved it only while R still waited and
 * collected R with it: the money arrived, and C stands. Returns C when it stands.
 */
async function claimOnWithdrawnReceivable(
    organizationId: string,
    actorUserId: number,
    claimId: string,
): Promise<LedgerEntry | null> {
    if (await rejectLedgerEntry(organizationId, actorUserId, claimId, CLAIM_ON_CHANGED_REASON)) return null;
    const claim = await readEntry(organizationId, claimId);
    return claim?.status === 'confirmed' ? claim : null;
}

/**
 * "Mark paid": the money a module expected has arrived at the alt. This writes a normal PENDING
 * deposit claim C for the receivable R (same amount, category, account and source pair, linked by
 * related_entry_id) and raises the usual deposit-review action to the approvers, the marker
 * excluded. R itself does not move: C's approval collects it (a 010 trigger), and a rejected C
 * leaves R standing, so money the org is still owed is never lost by one wrong click. One live claim
 * per receivable (uq_treasury_ledger_receivable_claim): a second mark returns the live claim. R
 * withdrawn while C was being written: C is rejected and the mark refused, worded from R as it then
 * stands (RECEIVABLE_CLOSED; RECEIVABLE_CHANGED when that withdrawal undid itself and R waits again).
 */
export async function markReceivablePaid(
    organizationId: string,
    actorUserId: number,
    receivableId: string,
): Promise<{ claim: LedgerEntry; existed: boolean }> {
    if (!organizationId) throw new Error('markReceivablePaid: organizationId is required');
    if (!isPositiveId(actorUserId)) throw new Error('markReceivablePaid: actorUserId is required');
    const r = await loadReceivable(organizationId, receivableId);
    if (r.status !== 'receivable') throw notWaiting(organizationId, r);

    const { data, error } = await supabase.from('treasury_ledger_entries')
        .insert({
            organization_id: organizationId,
            account_id: r.account_id,
            entry_type: 'deposit',
            amount: r.amount,
            status: 'pending',
            memo: null,
            counterparty_user_id: r.counterparty_user_id,
            counterparty_text: r.counterparty_text,
            category: r.category,
            source: r.source,
            source_id: r.source_id,
            operation_uuid: r.operation_uuid,
            related_entry_id: r.id,
            created_by_user_id: actorUserId,
        })
        .select(LEDGER_SELECT)
        .single();

    if (isAccountArchivedError(error)) throw accountArchivedDenial(organizationId, Number(r.account_id));
    if (error?.code === '23505') {
        const live = await readLiveClaim(organizationId, r.id);
        if (!live) throw new Error('This payment changed while you were marking it. Refresh the desk.');
        return { claim: live, existed: true };
    }
    handleSupabaseError({ error, message: 'Failed to record the payment' });
    if (!data) throw new Error('Failed to record the payment');
    const claim = toLedgerEntry(data as unknown as LedgerRow);

    // A withdrawal that swapped R after the read above did not see this claim: read R again.
    const now = await loadReceivable(organizationId, r.id);
    if (now.status !== 'receivable') {
        const stood = await claimOnWithdrawnReceivable(organizationId, actorUserId, claim.id);
        if (stood) {
            broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: r.id });
            return { claim: stood, existed: false };
        }
        // Worded from R as it stands once C is taken back: a withdrawal whose own second look met C
        // undoes itself, and then R waits again and was never written off.
        const after = await loadReceivable(organizationId, r.id);
        if (after.status === 'receivable') throw receivableChanged(organizationId, r.id, 'marking');
        throw notWaiting(organizationId, after);
    }

    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: claim.id });
    await tellApprovers(organizationId, claim, actorUserId);
    return { claim, existed: false };
}

/**
 * The money is not coming (the sale fell through, the fee was waived). The receivable becomes
 * `rejected` with the reason on its notes — the row stays, never deleted — and its source key is
 * free again. Refused while a payment claim for it waits on the desk: that claim is confirmed or
 * rejected first, so an approval can never collect a receivable somebody already wrote off. A claim
 * written while this runs undoes the withdrawal (RECEIVABLE_CLAIMED, or RECEIVABLE_CLOSED when it
 * was approved in that time and R is collected). `refuseOwnFine` (the desk action's, for all but an admin, lib/ownRecord.ts):
 * a fine the actor owes is someone else's to write off. The court's undo and a cancelled contract leave it out.
 */
export async function withdrawReceivable(
    organizationId: string,
    actorUserId: number,
    receivableId: string,
    reason: string,
    opts: { refuseOwnFine?: boolean } = {},
): Promise<LedgerEntry> {
    if (!organizationId) throw new Error('withdrawReceivable: organizationId is required');
    if (!isPositiveId(actorUserId)) throw new Error('withdrawReceivable: actorUserId is required');
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (!why) throw new Error('Give a reason for withdrawing it.');
    if (why.length > LEDGER_NOTE_MAX) throw new Error(`Keep the reason under ${LEDGER_NOTE_MAX} characters.`);

    // No early status check: the compare-and-swap below is the one guard, and a miss is worded
    // from the row as it now stands (a collected or withdrawn receivable is refused there).
    const r = await loadReceivable(organizationId, receivableId);
    if (opts.refuseOwnFine && r.category === 'fine' && r.counterparty_user_id === actorUserId) {
        throw refusedDenial(OWN_RECORD_WORDS.fine, {
            auditEvent: 'finance.receivable.refused', clientCode: 'OWN_FINE', fields: { organizationId, entryId: r.id },
        });
    }
    const claims = await countExactly('the payment claims for a receivable', () => supabase.from('treasury_ledger_entries')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('related_entry_id', r.id)
        .eq('entry_type', 'deposit')
        .eq('status', 'pending'));
    if (claims > 0) throw claimWaiting(organizationId, r.id);

    const now = new Date().toISOString();
    // Compare-and-swap on the status: a receivable collected or withdrawn in between matches no row.
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .update({
            status: 'rejected',
            notes: r.notes ? `${r.notes}\n[withdrawn] ${why}` : `[withdrawn] ${why}`,
            approved_by_user_id: actorUserId,
            approved_at: now,
            updated_at: now,
        })
        .eq('id', r.id)
        .eq('organization_id', organizationId)
        .eq('status', 'receivable')
        .select(LEDGER_SELECT)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to withdraw the receivable' });
    if (!data) throw notWaiting(organizationId, await loadReceivable(organizationId, r.id));

    // A claim written after the count above (mark paid read R before the swap) was not counted:
    // look again now the swap is in. A live one undoes the withdrawal.
    const live = await readLiveClaim(organizationId, r.id);
    if (live) {
        if (await restoreReceivable(organizationId, r)) {
            // Look once more, now R waits again: the claim may since have been approved (010 collected
            // R with it: no approval can land while R reads `rejected`) or rejected.
            const after = await readLiveClaim(organizationId, r.id);
            broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: r.id });
            if (after?.status === 'confirmed') throw notWaiting(organizationId, { ...r, status: 'collected' });
            throw after ? claimWaiting(organizationId, r.id) : receivableChanged(organizationId, r.id, 'withdrawing');
        }
        // R could not be put back. Read it, and word anything but withdrawn as it stands.
        const current = await loadReceivable(organizationId, r.id);
        if (current.status !== 'rejected') throw notWaiting(organizationId, current);
        // Still withdrawn (the write failed, or its source line was raised again): the withdrawal
        // stands, and a claim still waiting on it is rejected. 010 would refuse its approval anyway
        // (its receivable no longer waits); rejecting it takes it off the desk.
        if (live.status === 'pending' && await rejectLedgerEntry(organizationId, actorUserId, live.id, CLAIM_ON_WITHDRAWN_REASON)) {
            await resolveNotifications({
                organizationId,
                source: 'finance',
                sourceId: String(live.id),
                scope: 'group',
                resolvedBy: { by: 'system', reason: 'withdrawn' },
            }).catch((err) => log.warn('withdrawn receivable: claim review item not cleared', { organizationId, entryId: live.id, err }));
        } else if ((await readEntry(organizationId, live.id))?.status !== 'rejected') {
            log.error('receivable withdrawn under a payment claim that is still live', { organizationId, entryId: r.id, claimId: live.id });
            throw receivableChanged(organizationId, r.id, 'withdrawing');
        }
    }

    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: r.id });
    return toLedgerEntry(data as unknown as LedgerRow);
}

// ---------------------------------------------------------------------------
// Closing the treasury's owed work (a finances reset, Finances switched off)
// ---------------------------------------------------------------------------

/**
 * Close every open action the treasury owes in this org. Their resolvers are the approve /
 * reject handlers, which 403 while Finances is off and have nothing left to act on after a
 * reset, so without this they would be permanent badge items nobody can delete. Resolved as
 * `system:closed`. Idempotent: a second call finds nothing open. Throws on a failure that is
 * not migration lag.
 */
export async function closeFinanceWork(organizationId: string): Promise<{ resolved: number }> {
    if (!organizationId) throw new Error('closeFinanceWork: organizationId is required');
    const resolvedBy = { by: 'system', reason: 'closed' } as const;
    const desk = await resolveNotifications({ organizationId, source: 'finance', scope: 'group', resolvedBy });
    const owed = await resolveNotifications({
        organizationId,
        source: 'operation',
        scope: 'group',
        resolvedBy,
        types: [PAYOUTS_OWED_TYPE],
    });
    return { resolved: desk + owed };
}

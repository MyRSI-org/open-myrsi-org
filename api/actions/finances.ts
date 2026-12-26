import * as db from '../../lib/db.js';
import { sendPushToPermission } from '../../lib/push.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must
// still see the real resolve call.
import { resolveNotifications } from '../../lib/db/notifications.js';
// The receivable acts and the settlement are imported directly too. Neither module is in the
// barrel, so nothing that reaches for `db.*` (lib/db/ops.ts, the operation handlers and their
// op-owner bypass) can reach a money writer by accident.
import { markReceivablePaid, withdrawReceivable } from '../../lib/db/ledgerSpine.js';
import { mayActOnOwnRecord } from '../../lib/ownRecord.js';
import { getSettlementPreview, settleOperation, resolvePayoutsOwedIfDone } from '../../lib/db/settlement.js';
// The typed statement (041) is outside the barrel too; it writes its correction in ONE SQL call.
import { fileStatement, closeStatement } from '../../lib/db/financeStatements.js';
import { notifyEntryReversed } from '../../lib/db/financeNotices.js';
// Summary only's switch is outside the barrel too; it writes one settings key and no permission.
import { SERVICE_FEE_ACCOUNT_WORDS, writeServiceFeeAccount, writeSummaryBooks } from '../../lib/db/financeBooks.js';
import { securityAudit } from '../../lib/audit.js';
// Every ledger row a handler returns goes through the per-viewer redaction, and a read filtered to
// one member is refused first unless the viewer may ask about that member.
import { redactLedgerForViewer, redactLedgerEntryForViewer, assertLedgerFilterForViewer } from '../../lib/db/ledgerRedaction.js';
import { FINANCE_DESK_LINK, FINANCE_MY_MONEY_LINK, LEDGER_SEARCH_RATE_LIMITED } from '../../lib/ledger.js';
import { ledgerSearchLimiter } from '../../lib/authRateLimit.js';
import { RenderableDenial } from '../../lib/errors.js';
import { log as baseLog } from '../../lib/log.js';
import type {
    LedgerEntry,
    LedgerEntryType,
    LedgerEntryStatus,
    TreasuryAccountType,
    User,
} from '../../types.js';

const log = baseLog.child({ module: 'actions.finances' });

// ---------------------------------------------------------------------------
// Payload shapes. Every handler receives the request body with the actor-id
// fields (organizationId, userId) injected server-side by services.ts.
// Account ids are integers; ledger entry ids are UUID strings.
// ---------------------------------------------------------------------------

interface OrgScopedPayload {
    organizationId: string;
}

interface CreateAccountPayload extends OrgScopedPayload {
    name: string;
    type?: TreasuryAccountType;
    description?: string | null;
    /** The in-game alt, an RSI handle, or null. */
    gameHandle?: string | null;
}

interface UpdateAccountPayload extends OrgScopedPayload {
    accountId: number;
    name?: string;
    type?: TreasuryAccountType;
    description?: string | null;
    gameHandle?: string | null;
    isActive?: boolean;
}

interface ArchiveAccountPayload extends OrgScopedPayload {
    accountId: number;
}

/** The dispatcher injects the authed member as `user` (api/services.ts PAYLOAD INJECTION): the ledger's viewer. */
interface ViewerPayload extends OrgScopedPayload {
    user: User;
}

/** The treasury's first run. */
interface OpenTreasuryPayload extends ViewerPayload {
    userId: number;
    name?: string;
    gameHandle?: string | null;
    openingBalance?: number;
}

interface ListLedgerPayload extends ViewerPayload {
    accountId?: number;
    entryType?: LedgerEntryType;
    status?: LedgerEntryStatus | 'open';
    counterpartyUserId?: number;
    fromDate?: string;
    toDate?: string;
    limit?: number;
    offset?: number;
}

interface GetEntryPayload extends ViewerPayload {
    entryId: string;
}

interface SubmitDepositPayload extends OrgScopedPayload {
    userId: number;
    accountId: number;
    amount: number;
    /** `generated` — the server mints the reference; `own` (or absent) — `memo` is the member's own. */
    reference?: unknown;
    /** `generated` only: the sequence the dialog showed (DepositTarget.referenceSeq). */
    referenceSeq?: unknown;
    memo?: string;
    counterpartyUserId?: number | null;
    counterpartyText?: string | null;
    notes?: string | null;
    category?: unknown;
    /** Refused when present — passed down so a crafted link is refused, never dropped. */
    operationId?: unknown;
    operationUuid?: unknown;
}

interface SubmitWithdrawalPayload extends OrgScopedPayload {
    userId: number;
    accountId: number;
    amount: number;
    reason: string;
    counterpartyUserId?: number | null;
    counterpartyText?: string | null;
    category?: unknown;
    operationId?: unknown;
    operationUuid?: unknown;
}

interface ApproveEntryPayload extends OrgScopedPayload {
    userId: number;
    user?: { permissions?: string[] };
    entryId: string;
}

interface RejectEntryPayload extends OrgScopedPayload {
    userId: number;
    entryId: string;
    reason?: string;
}

interface WithdrawEntryPayload extends OrgScopedPayload {
    userId: number;
    entryId: unknown;
}

interface ReverseEntryPayload extends OrgScopedPayload {
    userId: number;
    entryId: string;
    reason?: string;
}

interface RecordAdjustmentPayload extends OrgScopedPayload {
    userId: number;
    accountId: number;
    amount: number;
    reason: string;
    counterpartyText?: string | null;
    requestId?: string | null;
}

// finance:export_csv spreads everything except organizationId into the
// ledger-filter opts; mirror ListLedgerPayload's filter fields, plus the ledger
// search ("Export this view" is the view, so the file takes `q` too).
interface ExportCsvPayload extends ListLedgerPayload {
    search?: unknown;
}

/** The dispatcher injects the authed member as `user` (api/services.ts PAYLOAD INJECTION). */
interface ActorPayload extends OrgScopedPayload {
    userId: number;
    user: User;
}

interface PreviewSettlementPayload extends ActorPayload {
    operationId: unknown;
    accountId?: unknown;
}

interface SettleOperationPayload extends ActorPayload {
    operationId: unknown;
    accountId: unknown;
    planVersion: unknown;
}

interface TransferPayload extends OrgScopedPayload {
    userId: number;
    fromAccountId: number;
    toAccountId: number;
    amount: number;
    reason: string;
    requestId: string;
}

interface ReceivablePayload extends ViewerPayload {
    userId: number;
    receivableId: string;
}

interface WithdrawReceivablePayload extends ReceivablePayload {
    reason: string;
}

/** The figures are the officer's; the account only on a disagreement. */
interface FileStatementPayload extends OrgScopedPayload {
    userId: number;
    handle: unknown;
    ledgerTotal: unknown;
    typed: unknown;
    reason?: unknown;
    note?: unknown;
    accountId?: unknown;
    requestId: unknown;
}

interface CloseStatementPayload extends OrgScopedPayload {
    userId: number;
    statementId: unknown;
    note: unknown;
}

/** What a confirmed or rejected entry is called in its creator's notice. */
const ENTRY_WORD: Readonly<Record<LedgerEntryType, string>> = {
    deposit: 'Deposit',
    withdrawal: 'Withdrawal',
    payout: 'Payout',
    transfer: 'Transfer',
    adjustment: 'Adjustment',
};

const aUec = (amount: number): string => Math.abs(amount).toLocaleString('en-US');

/** An operation's payout from its settlement: the rows the "payouts are owed" action is about. */
const isOperationPayout = (e: LedgerEntry): e is LedgerEntry & { sourceId: string } =>
    e.entryType === 'payout' && e.source === 'operation' && typeof e.sourceId === 'string' && e.sourceId.length > 0;

/**
 * After a payout of a settled operation is paid or declined: when the op has no pending payout
 * left, its "payouts are owed" action resolves for the whole approver group (lib/db/settlement.ts
 * owns the count). Best-effort — the ledger already moved.
 */
async function settleOwedWorkIfDone(organizationId: string, entry: LedgerEntry, userId: number): Promise<void> {
    if (!isOperationPayout(entry)) return;
    await resolvePayoutsOwedIfDone(organizationId, entry.sourceId, { by: 'user', userId })
        .catch((err) => log.warn('payouts-owed resolve failed', { organizationId, entryId: entry.id, err }));
}

/**
 * paying, declining or reversing a settled operation's payout changes what the op screen shows (010's
 * trigger mirrors the paid mark onto the crew row), so the op is told, id only: its host and, on a
 * joint op, the allies (lib/db/ops.ts broadcastOpChange). Best-effort.
 */
async function signalOperationPayout(organizationId: string, entry: LedgerEntry): Promise<void> {
    if (!isOperationPayout(entry) || !entry.operationUuid) return;
    await db.broadcastOpChange(entry.operationUuid, organizationId)
        .catch((err) => log.warn('operation signal after a payout verdict failed', { organizationId, entryId: entry.id, err }));
}

/** The entry as it stands after a verdict, or null — a failed read never fails the verdict. */
async function readAfterVerdict(organizationId: string, entryId: string): Promise<LedgerEntry | null> {
    return db.getLedgerEntry(organizationId, entryId)
        .catch((err) => { log.warn('entry re-read after verdict failed', { organizationId, entryId, err }); return null; });
}

/** Why a verdict changed nothing, where the member took their request back first: an approver may already have sent the money. */
async function takenBack(organizationId: string, entryId: string): Promise<{ withdrawn?: true }> {
    return (await readAfterVerdict(organizationId, entryId))?.withdrawnByMember ? { withdrawn: true } : {};
}

const requireText = (v: unknown, message: string): string => {
    if (typeof v !== 'string' || !v) throw new Error(message);
    return v;
};

const optionalAccountId = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new Error('Pick an account.');
    return v;
};

/**
 * Finances RPC action handlers. All mutations are tenant-scoped via the
 * organizationId injected by services.ts. Feature-flag gate and permission
 * checks are enforced in services.ts before these handlers are dispatched.
 */
export const financesActions = {
    // --- ACCOUNTS ---
    'finance:list_accounts': async ({ organizationId }: OrgScopedPayload) =>
        db.listTreasuryAccounts(organizationId),

    'finance:create_account': async ({ organizationId, name, type, description, gameHandle }: CreateAccountPayload) =>
        db.createTreasuryAccount(organizationId, { name, type, description, gameHandle }),

    // Archiving through either action is the same rule (lib/db/finances.ts): refused in words while the account holds
    // money or anything waits on it (409 ACCOUNT_NOT_EMPTY) — held money never leaves the treasury's total by an archive.
    'finance:update_account': async ({ organizationId, accountId, name, type, description, gameHandle, isActive }: UpdateAccountPayload) =>
        db.updateTreasuryAccount(organizationId, { id: accountId, name, type, description, gameHandle, isActive }),

    'finance:archive_account': async ({ organizationId, accountId }: ArchiveAccountPayload) =>
        db.updateTreasuryAccount(organizationId, { id: accountId, isActive: false }),

    // The first run — the General account, its alt and, when the alt already holds money, the opening balance as a
    // signed CORRECTION. Refused in words once any account exists (409 TREASURY_OPEN).
    'finance:open_treasury': async ({ organizationId, userId, user, name, gameHandle, openingBalance }: OpenTreasuryPayload) => {
        const { account, opening } = await db.openTreasury(organizationId, userId, { name, gameHandle, openingBalance });
        return { account, opening: await redactLedgerEntryForViewer(organizationId, opening, user) };
    },

    // --- LEDGER ---
    'finance:list_ledger': async ({ organizationId, user, accountId, entryType, status, counterpartyUserId, fromDate, toDate, limit, offset }: ListLedgerPayload) => {
        // Before the read: filtered to another member, the page would be cut from rows this viewer
        // may not see, and its size would give them away.
        assertLedgerFilterForViewer(organizationId, user, counterpartyUserId);
        return redactLedgerForViewer(organizationId, await db.listLedgerEntries(organizationId, {
            accountId, entryType, status, counterpartyUserId, fromDate, toDate, limit, offset,
        }), user, { counterpartyFiltered: Boolean(counterpartyUserId) });
    },

    'finance:get_entry': async ({ organizationId, user, entryId }: GetEntryPayload) =>
        redactLedgerEntryForViewer(organizationId, await db.getLedgerEntry(organizationId, entryId), user),

    'finance:submit_deposit': async ({
        organizationId, userId, accountId, amount, reference, referenceSeq, memo, counterpartyUserId, counterpartyText, notes, category, operationId, operationUuid,
    }: SubmitDepositPayload) => {
        const entry = await db.submitDeposit(organizationId, userId, {
            accountId, amount, reference, referenceSeq, memo, counterpartyUserId, counterpartyText, notes, category, operationId, operationUuid,
        });
        // Fire-and-forget — never block the caller on push failure. This is OWED WORK (any
        // approver can make it obsolete), so the row is an `action` on the subject
        // finance:<entry id> and every approver's copy resolves together when one of them
        // acts. The body is generic by rule: the amount and the memo fan to the whole
        // approver group, which is not who typed them — the ledger row has them. The
        // submitter is left out of the audience (29b: an action is owed by a DIFFERENT
        // person). An approver may confirm a deposit they filed; a withdrawal or a payout
        // to themselves needs someone else while another member can approve it.
        sendPushToPermission('finance:approve', {
            title: 'Deposit pending review',
            body: 'A deposit is awaiting confirmation.',
            tag: `finance-deposit-${entry.id}`,
            data: { view: 'finances', tab: 'requests', entryId: entry.id },
            notice: { kind: 'action', category: 'work', source: 'finance', sourceId: String(entry.id), link: FINANCE_DESK_LINK, excludeUserIds: [userId] },
        }, organizationId).catch((err) => log.warn('deposit push failed', { organizationId, entryId: entry.id, err }));
        return entry;
    },

    'finance:submit_withdrawal': async ({
        organizationId, userId, accountId, amount, reason, counterpartyUserId, counterpartyText, category, operationId, operationUuid,
    }: SubmitWithdrawalPayload) => {
        const entry = await db.submitWithdrawal(organizationId, userId, {
            accountId, amount, reason, counterpartyUserId, counterpartyText, category, operationId, operationUuid,
        });
        // An action on finance:<entry id>; generic body (no amount, no reason)
        // and the submitter excluded, for the same reasons as the deposit above.
        sendPushToPermission('finance:approve', {
            title: 'Withdrawal request',
            body: 'A withdrawal is awaiting approval.',
            tag: `finance-withdrawal-${entry.id}`,
            data: { view: 'finances', tab: 'requests', entryId: entry.id },
            notice: { kind: 'action', category: 'work', source: 'finance', sourceId: String(entry.id), link: FINANCE_DESK_LINK, excludeUserIds: [userId] },
        }, organizationId).catch((err) => log.warn('withdrawal push failed', { organizationId, entryId: entry.id, err }));
        return entry;
    },

    'finance:approve_entry': async ({ organizationId, userId, user, entryId }: ApproveEntryPayload) => {
        const ok = await db.approveLedgerEntry(organizationId, userId, entryId, { refuseOwnFine: !mayActOnOwnRecord(user?.permissions) });
        if (ok) {
            // The work is done: clear the "awaiting confirmation" row in EVERY
            // approver's inbox. Awaited so the badge is right by the time this
            // response lands, but a resolve failure never fails the approval —
            // the ledger already moved.
            await resolveNotifications({
                organizationId, source: 'finance', sourceId: String(entryId),
                resolvedBy: { by: 'user', userId }, scope: 'group',
            }).catch((err) => log.warn('approve resolve failed', { organizationId, entryId, err }));
            const entry = await readAfterVerdict(organizationId, entryId);
            if (entry) {
                // Submitter: the amount is their OWN transaction and the realtime
                // signal is id-only, so it does not leak to other members. Skip a
                // self-approval. createNotification fires the web-push too. An entry
                // with a SOURCE was written by a module or a settlement, not submitted
                // by the person who pressed the button — a settler would get one
                // "confirmed" notice per payout. Its creator is told nothing.
                const isPaid = entry.entryType === 'payout';
                if (!entry.source && entry.createdByUserId !== userId) {
                    await db.createNotification(organizationId, entry.createdByUserId, {
                        type: 'finance_confirmed',
                        title: 'Finance entry confirmed',
                        body: `${ENTRY_WORD[entry.entryType] ?? 'Entry'} of ${aUec(entry.amount)} aUEC confirmed.`,
                        link: FINANCE_MY_MONEY_LINK,
                        metadata: { entryId },
                        // fyi, about the submitter's own entry, on the same subject as
                        // the approvers' action so the centre folds repeats.
                        category: 'about_me',
                        source: 'finance',
                        sourceId: String(entryId),
                    }).catch((err) => log.warn('approve notify failed', { organizationId, entryId, err }));
                }
                const payee = entry.counterpartyUserId;
                if (isPaid) {
                    // Approving a payout IS paying it ("paid = ledger approval"). The payee is
                    // party to the entry, so their own figure may ride the notice. Not to
                    // themselves when they confirmed it.
                    if (payee && payee !== userId) {
                        await db.createNotification(organizationId, payee, {
                            type: 'finance_paid',
                            title: "You've been paid",
                            body: `${aUec(entry.amount)} aUEC from the org treasury.`,
                            link: FINANCE_MY_MONEY_LINK,
                            metadata: { entryId },
                            category: 'about_me',
                            source: 'finance',
                            sourceId: String(entryId),
                        }).catch((err) => log.warn('approve paid notify failed', { organizationId, entryId, err }));
                    }
                } else if (payee && payee !== entry.createdByUserId && payee !== userId) {
                    // A DISTINCT in-org counterparty named on the entry (guard null /
                    // equals-creator / equals-actor so no dupes or self-pings).
                    await db.createNotification(organizationId, payee, {
                        type: 'finance_confirmed',
                        title: 'Finance entry involving you confirmed',
                        body: 'A treasury entry naming you was confirmed.',
                        link: FINANCE_MY_MONEY_LINK,
                        metadata: { entryId },
                        category: 'about_me',
                        source: 'finance',
                        sourceId: String(entryId),
                    }).catch((err) => log.warn('approve payee notify failed', { organizationId, entryId, err }));
                }
                await settleOwedWorkIfDone(organizationId, entry, userId);
                await signalOperationPayout(organizationId, entry);
            }
        }
        return ok ? { applied: true } : { applied: false, ...(await takenBack(organizationId, entryId)) };
    },

    'finance:reject_entry': async ({ organizationId, userId, entryId, reason }: RejectEntryPayload) => {
        const ok = await db.rejectLedgerEntry(organizationId, userId, entryId, reason || '');
        if (ok) {
            // A rejection is the other way the work gets done; same group
            // resolve as approve.
            await resolveNotifications({
                organizationId, source: 'finance', sourceId: String(entryId),
                resolvedBy: { by: 'user', userId }, scope: 'group',
            }).catch((err) => log.warn('reject resolve failed', { organizationId, entryId, err }));
            const entry = await readAfterVerdict(organizationId, entryId);
            // As on approve, an entry with a source has no submitter to tell.
            if (entry && !entry.source && entry.createdByUserId !== userId) {
                // Keep the free-text, officer-authored reason OUT of the durable row +
                // push; the submitter reads it in-app, on their own record's Money section
                // (a member without finance:view cannot open the ledger).
                await db.createNotification(organizationId, entry.createdByUserId, {
                    type: 'finance_rejected',
                    title: 'Finance entry rejected',
                    body: 'An officer declined your entry. Open your record for the reason.',
                    link: FINANCE_MY_MONEY_LINK,
                    metadata: { entryId },
                    category: 'about_me',
                    source: 'finance',
                    sourceId: String(entryId),
                }).catch((err) => log.warn('reject notify failed', { organizationId, entryId, err }));
            }
            // A declined payout is settled work too: the owed action clears at the last one.
            if (entry) {
                await settleOwedWorkIfDone(organizationId, entry, userId);
                await signalOperationPayout(organizationId, entry);
            }
        }
        return ok ? { applied: true } : { applied: false, ...(await takenBack(organizationId, entryId)) };
    },

    // The member's own request, taken back before an officer decides it: the writer refuses any other row. The approvers'
    // owed row goes as on a verdict; nobody declined it, so no notice says so.
    'finance:withdraw_entry': async ({ organizationId, userId, entryId }: WithdrawEntryPayload) => {
        const withdrawnId = await db.withdrawOwnLedgerEntry(organizationId, userId, entryId);
        await resolveNotifications({
            organizationId, source: 'finance', sourceId: withdrawnId,
            resolvedBy: { by: 'user', userId }, scope: 'group',
        }).catch((err) => log.warn('withdraw resolve failed', { organizationId, entryId, err }));
        return { withdrawn: true };
    },

    'finance:reverse_entry': async ({ organizationId, userId, entryId, reason }: ReverseEntryPayload) => {
        const newId = await db.reverseLedgerEntry(organizationId, userId, entryId, reason || '');
        // A reversed payout clears the op's paid mark (010's trigger): the op screen is told too.
        const entry = await readAfterVerdict(organizationId, entryId);
        if (entry) {
            await notifyEntryReversed(organizationId, entry, userId);
            await signalOperationPayout(organizationId, entry);
        }
        return { reversalEntryId: newId };
    },

    // Sent with the request id of the dialog's opening, always (one opening is one entry): none is refused in words.
    'finance:record_adjustment': async ({ organizationId, userId, accountId, amount, reason, counterpartyText, requestId }: RecordAdjustmentPayload) =>
        db.recordAdjustment(organizationId, userId, { accountId, amount, reason, counterpartyText, requestId: requestId ?? '' }),

    // --- OVERVIEW / EXPORT ---
    'finance:get_overview': async ({ organizationId, user }: ViewerPayload) =>
        db.getFinancesOverview(organizationId, user),

    // The viewer is taken OUT of the filter options: the rows are redacted for them before the file
    // is built. The counterparty filter is checked first, as on the list: the file's ceiling and its
    // truncation notice would otherwise count rows the viewer may not see.
    'finance:export_csv': async ({ organizationId, user, ...opts }: ExportCsvPayload) => {
        assertLedgerFilterForViewer(organizationId, user, opts.counterpartyUserId);
        // A searched file reads every leg of the search: the same per-member bound as a searched page.
        if (typeof opts.search === 'string' && opts.search.trim() !== '') {
            const gate = ledgerSearchLimiter.check(`${organizationId}:${user.id}`);
            if (!gate.ok) {
                throw new RenderableDenial(LEDGER_SEARCH_RATE_LIMITED, {
                    auditEvent: 'ratelimit.ledger_search.exceeded',
                    outcome: 'rate_limited',
                    clientCode: 'LEDGER_SEARCH_RATE_LIMITED',
                    httpStatus: 429,
                    fields: { organizationId, userId: user.id },
                    data: { retryAfter: gate.retryAfter },
                });
            }
        }
        const outcome: { truncated?: boolean; partial?: boolean } = {};
        const csv = await db.exportLedgerCsv(organizationId, user, opts, outcome);
        return {
            csv,
            filename: `ledger-${new Date().toISOString().slice(0, 10)}.csv`,
            truncated: outcome.truncated === true,
            // The search could not reach every row it may match (a read failed or a cap was reached): the toast says so.
            partial: outcome.partial === true,
        };
    },

    'finance:reconcile': async ({ organizationId }: OrgScopedPayload) => db.reconcileBalances(organizationId),

    // --- SETTLEMENT, TRANSFERS, RECEIVABLES --- Every one sits on a finance:* permission and under the
    // Finances switch (the dispatcher). None is an operation:* action, so the op-owner bypass never
    // reaches them: owning an op does not settle it.

    'finance:preview_settlement': async ({ organizationId, operationId, accountId, user }: PreviewSettlementPayload) =>
        getSettlementPreview(
            organizationId,
            requireText(operationId, 'Pick an operation.'),
            optionalAccountId(accountId),
            user,
        ),

    'finance:settle_operation': async ({ organizationId, operationId, accountId, planVersion, user }: SettleOperationPayload) => {
        const account = optionalAccountId(accountId);
        if (account === null) throw new Error('Pick the account the money goes to.');
        return settleOperation(
            organizationId,
            requireText(operationId, 'Pick an operation.'),
            account,
            requireText(planVersion, 'The numbers changed since you opened this. Review them again.'),
            user,
        );
    },

    'finance:transfer': async ({ organizationId, userId, fromAccountId, toAccountId, amount, reason, requestId }: TransferPayload) =>
        db.transferFunds(organizationId, userId, { fromAccountId, toAccountId, amount, reason, requestId }),

    'finance:mark_receivable_paid': async ({ organizationId, userId, user, receivableId }: ReceivablePayload) => {
        const { claim, existed } = await markReceivablePaid(organizationId, userId, receivableId);
        const [shown] = await redactLedgerForViewer(organizationId, [claim], user);
        return { claim: shown, existed };
    },

    'finance:withdraw_receivable': async ({ organizationId, userId, user, receivableId, reason }: WithdrawReceivablePayload) =>
        redactLedgerEntryForViewer(organizationId, await withdrawReceivable(organizationId, userId, receivableId, reason, {
            refuseOwnFine: !mayActOnOwnRecord(user?.permissions),
        }), user),

    // --- THE TYPED STATEMENT --- A treasurer's acts (finance:manage), under the Finances switch and the Client denial (the
    // dispatcher); the filing reads the switch again itself, so a review is never owed after Finances went off.
    'finance:file_statement': async ({ organizationId, userId, handle, ledgerTotal, typed, reason, note, accountId, requestId }: FileStatementPayload) =>
        fileStatement(organizationId, userId, { handle, ledgerTotal, typed, reason, note, accountId, requestId }),

    'finance:close_statement': async ({ organizationId, userId, statementId, note }: CloseStatementPayload) =>
        closeStatement(organizationId, userId, { statementId, note }),

    // Summary only's one switch. A boolean or nothing is written; one audit, org and actor only.
    'finance:set_books_summary': async ({ organizationId, userId, on }: { organizationId: string; userId: number; on?: unknown }) => {
        if (typeof on !== 'boolean') {
            throw new RenderableDenial('Choose on or off for the summary. Nothing was saved.', {
                auditEvent: 'finance.books_summary.refused', outcome: 'refused', clientCode: 'BOOKS_SUMMARY_SHAPE', httpStatus: 400, fields: { organizationId },
            });
        }
        await writeSummaryBooks(organizationId, on);
        securityAudit({ event: 'finance.books_summary.set', outcome: 'success', organizationId, actorUserId: userId, on });
        return { on };
    },

    // The account a completed client job's fee lands on (Accounts & rules), or none (null). This org's and active.
    'finance:set_service_fee_account': async ({ organizationId, userId, accountId }: { organizationId: string; userId: number; accountId?: unknown }) => {
        if (accountId !== null && !(typeof accountId === 'number' && Number.isSafeInteger(accountId) && accountId > 0)) {
            throw new RenderableDenial(SERVICE_FEE_ACCOUNT_WORDS.shape, {
                auditEvent: 'finance.service_fee_account.refused', outcome: 'refused', clientCode: 'SERVICE_FEE_SHAPE', httpStatus: 400, fields: { organizationId },
            });
        }
        await writeServiceFeeAccount(organizationId, accountId);
        securityAudit({ event: 'finance.service_fee_account.set', outcome: 'success', organizationId, actorUserId: userId, accountId });
        return { accountId };
    },
};

// =============================================================================
// The treasury's own notices, through notify() only
// =============================================================================
// Server-internal, never in the lib/db.ts barrel and never dispatchable.
//
//   finance_statement_review   action, work, source `finance`, id `statement:<uuid>`, the statement's Treasury link. Owed
//                              by every finance:manage holder but the filer (the filer alone when nobody else holds
//                              it), never a Client (usersHoldingPermission drops the system Client ROLE ID). Written
//                              ONLY beside its resolves: finance:close_statement (resolveStatementReview) and Finances
//                              switched off (closeFinanceWork resolves every open `finance` row). The body is generic:
//                              no figure, reason or name. The one signal names finance:manage's whole audience, so it
//                              never says who filed. finance_drift fyi, work, id `drift:<accountId>`, to
//                              finance:manage: the nightly check's NEW fault (once; lib/db/sweeps/financeDrift.ts).
//                              finance_drift_repaired: the same, when an operator recomputes the balance
//                              (lib/db/platform.ts). Generic words, never a figure. finance_reversed fyi, about_me, id
//                              the entry's, bell only (no push): a confirmed entry was reversed. To the member it
//                              names, and to whoever filed it by hand; never the officer who reversed it, and never a
//                              Client by the system Client ROLE ID (My money is refused to them); nobody when that role
//                              cannot be placed or a recipient's role cannot be read.

import { supabase, placedClientRoleId } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { log as baseLog } from '../log.js';
import { FINANCE_MY_MONEY_LINK } from '../ledger.js';
import { STATEMENT_REVIEW_TYPE, statementLink, statementSourceId } from '../treasuryStatements.js';
import type { ResolvedBy } from '../notificationSpine.js';
import type { LedgerEntry } from '../../types.js';

const log = baseLog.child({ module: 'db.financeNotices' });

export const STATEMENT_REVIEW_TITLE = 'Treasury statement to review';
export const STATEMENT_REVIEW_BODY = "A treasury statement didn't match the ledger.";

const TREASURERS = { permission: 'finance:manage' } as const;

/** Who owes a statement's review: the treasurers but the filer, else the filer alone while they hold it. Never a Client. */
export async function statementReviewers(organizationId: string, filerId: number): Promise<number[]> {
    if (!organizationId) throw new Error('statementReviewers: organizationId is required');
    const { ids, saturated } = await usersHoldingPermission(organizationId, 'finance:manage');
    if (saturated) log.warn('statement review: the treasurers past the holder cap were not told', { organizationId });
    const others = ids.filter((id) => id !== filerId);
    if (others.length > 0) return others;
    return ids.includes(filerId) ? [filerId] : [];
}

/** The owed review of a statement that disagreed. Writes nothing when nobody can review it (logged). */
export async function notifyStatementReview(organizationId: string, statementId: string, filerId: number): Promise<number[]> {
    if (!organizationId) throw new Error('notifyStatementReview: organizationId is required');
    const to = await statementReviewers(organizationId, filerId);
    if (to.length === 0) {
        log.warn('statement review: nobody holds finance:manage; no review was written', { organizationId, statementId });
        return [];
    }
    const { recipientIds } = await notify({
        organizationId,
        to: { users: to },
        kind: 'action',
        category: 'work',
        source: 'finance',
        sourceId: statementSourceId(statementId),
        type: STATEMENT_REVIEW_TYPE,
        title: STATEMENT_REVIEW_TITLE,
        body: STATEMENT_REVIEW_BODY,
        link: statementLink(statementId),
        metadata: { statementId },
        push: { tag: `finance-statement-${statementId}` },
        signal: 'audience',
        signalAudience: TREASURERS,
    });
    return recipientIds;
}

// ── The drift notices (fyi, work, source `finance`, id `drift:<accountId>`, to finance:manage; generic, no figure) ──

export const DRIFT_SEEN_TYPE = 'finance_drift';
export const DRIFT_REPAIRED_TYPE = 'finance_drift_repaired';
export const DRIFT_SEEN_TITLE = 'A treasury balance needs repair';
export const DRIFT_SEEN_BODY = "The nightly check found a stored balance that doesn't match its ledger. Someone with the Admin role can put it right in the Admin console, under Data & maintenance.";
export const DRIFT_REPAIRED_TITLE = 'A treasury balance was repaired';
export const DRIFT_REPAIRED_BODY = 'An admin recomputed a stored balance from its ledger.';
const TREASURY_LINK = '?view=finances&page=treasury';
export const driftSourceId = (accountId: number): string => `drift:${accountId}`;

async function notifyDrift(organizationId: string, accountId: number, type: string, title: string, body: string): Promise<number[]> {
    const { recipientIds } = await notify({
        organizationId,
        to: TREASURERS,
        kind: 'fyi',
        category: 'work',
        source: 'finance',
        sourceId: driftSourceId(accountId),
        type,
        title,
        body,
        link: TREASURY_LINK,
        metadata: { accountId },
        push: { tag: `finance-drift-${accountId}` },
    });
    return recipientIds;
}

/** The nightly check found a NEW fault on this account (041 claims it once): the treasurers are told. */
export async function notifyDriftSeen(organizationId: string, accountId: number): Promise<number[]> {
    if (!organizationId) throw new Error('notifyDriftSeen: organizationId is required');
    return notifyDrift(organizationId, accountId, DRIFT_SEEN_TYPE, DRIFT_SEEN_TITLE, DRIFT_SEEN_BODY);
}

/** A platform operator recomputed this account's stored balance from its ledger: the treasurers are told. */
export async function notifyDriftRepaired(organizationId: string, accountId: number): Promise<number[]> {
    if (!organizationId) throw new Error('notifyDriftRepaired: organizationId is required');
    return notifyDrift(organizationId, accountId, DRIFT_REPAIRED_TYPE, DRIFT_REPAIRED_TITLE, DRIFT_REPAIRED_BODY);
}

// ── A confirmed entry reversed (fyi, about_me, bell only; generic: never the amount, the reason, a name or the operation) ──

export const REVERSED_TYPE = 'finance_reversed';
export const REVERSED_TITLE = 'Treasury entry reversed';
export const REVERSED_NAMED_BODY = 'A treasury entry naming you was reversed. Open My money for details.';
export const REVERSED_FILED_BODY = 'A treasury entry you filed was reversed. Open My money for details.';

/**
 * Tell the member a reversed entry names, and whoever filed it, on a confirmation's terms: one notice each at most (the
 * named member's words when they filed it too), never the actor, no filer for an entry with a source (a module or a
 * settlement wrote it), and never a Client: a service fee names the client who asked, who has no My money to open.
 * Best-effort: the ledger already moved, so a failure is logged and never thrown.
 */
export async function notifyEntryReversed(
    organizationId: string,
    entry: Pick<LedgerEntry, 'id' | 'source' | 'counterpartyUserId' | 'createdByUserId'>,
    actorUserId: number,
): Promise<void> {
    if (!organizationId) throw new Error('notifyEntryReversed: organizationId is required');
    const named = entry.counterpartyUserId ?? null;
    const filer = entry.source ? null : entry.createdByUserId;
    const ids = [named, filer].filter((id): id is number => !!id && id !== actorUserId);
    if (ids.length === 0) return;
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) return;   // logged there
    const { data, error } = await supabase.from('users').select('id, role_id').eq('organization_id', organizationId).in('id', ids)
        .order('id', { ascending: true }).limit(ids.length);
    if (error) {
        log.warn('reversal notify: the recipients could not be read; nobody was told', { organizationId, entryId: entry.id, err: error });
        return;
    }
    const members = new Set(((data ?? []) as Array<{ id: number; role_id: number | null }>).filter((u) => u.role_id !== clientRoleId).map((u) => u.id));
    const tell = async (userId: number | null, body: string): Promise<void> => {
        if (!userId || !members.has(userId)) return;
        await notify({
            organizationId,
            to: { users: [userId] },
            kind: 'fyi',
            category: 'about_me',
            source: 'finance',
            sourceId: String(entry.id),
            type: REVERSED_TYPE,
            title: REVERSED_TITLE,
            body,
            link: FINANCE_MY_MONEY_LINK,
            metadata: { entryId: entry.id },
            push: false,
        }).catch((err) => log.warn('reversal notify failed', { organizationId, entryId: entry.id, err }));
    };
    await tell(named, REVERSED_NAMED_BODY);
    if (filer !== named) await tell(filer, REVERSED_FILED_BODY);
}

/** Close a statement's review for everyone who owes it (the close, or the switch read off after the filing). */
export async function resolveStatementReview(organizationId: string, statementId: string, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveStatementReview: organizationId is required');
    return resolveNotifications({
        organizationId,
        source: 'finance',
        sourceId: statementSourceId(statementId),
        scope: 'group',
        resolvedBy,
        types: [STATEMENT_REVIEW_TYPE],
        signal: 'audience',
        signalAudience: TREASURERS,
    });
}

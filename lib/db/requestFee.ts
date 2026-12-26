// =============================================================================
// A completed client job's fee on the treasury desk. The ONE place the Requests module writes money (the ESLint ban
// `v16/requests-money-has-one-call-site`, tests/requestFeeBan.test.ts): on a completion with aUEC earned above zero, one
// postLedgerEntry, source 'request', source id 'request:<id>', in, category 'contract', so it lands a receivable on the
// account Accounts & rules names (`readServiceFeeAccount`). Nothing is posted while Finances is off (the spine's own
// no-op), with no account chosen, or on one that is no longer this org's and active (checked again here); a second call for
// the same request is the spine's `exists` (its source index). The figure is written once: nothing moves a request out of a
// completed status, so it is never edited after it.
// =============================================================================

import { supabase, handleSupabaseError } from './common.js';
import { financesSwitchOn, postLedgerEntry } from './ledgerSpine.js';
import { readServiceFeeAccount } from './financeBooks.js';

export const REQUEST_FEE_SOURCE = 'request' as const;

/** The spine pair's id for a request's fee. */
export const requestFeeSourceId = (requestId: string): string => `request:${requestId}`;

/** What booking a completion's fee came to. */
export type RequestFeeAnswer = 'posted' | 'exists' | 'no_fee' | 'finances_off' | 'no_account' | 'account_unusable';

const isPositiveAuec = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The chosen account, this org's and active now. */
async function accountUsable(organizationId: string, accountId: number): Promise<boolean> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the service fee account' });
    return !!data && (data as { is_active?: boolean | null }).is_active !== false;
}

/**
 * Book a completed request's fee. `amount` is the figure the completion left on the row; `clientUserId` the request's
 * registered client (null for a walk-in). Throws only on a failed read or the spine's own refusal: the caller (the status
 * writer, after the move landed) logs and goes on, the move stands.
 */
export async function bookRequestFee(input: {
    organizationId: string;
    requestId: string;
    amount: unknown;
    actorUserId: number;
    clientUserId: number | null;
}): Promise<RequestFeeAnswer> {
    const { organizationId, requestId, amount, actorUserId, clientUserId } = input;
    if (!organizationId) throw new Error('bookRequestFee: organizationId is required');
    if (!isPositiveAuec(amount)) return 'no_fee';
    if (!(await financesSwitchOn(organizationId))) return 'finances_off';
    const accountId = await readServiceFeeAccount(organizationId);
    if (accountId === null) return 'no_account';
    if (!(await accountUsable(organizationId, accountId))) return 'account_unusable';
    const r = await postLedgerEntry({
        organizationId,
        actorUserId,
        source: REQUEST_FEE_SOURCE,
        sourceId: requestFeeSourceId(requestId),
        direction: 'in',
        amount,
        category: 'contract',
        accountId,
        counterpartyUserId: clientUserId,
    });
    if (r.status === 'finances_off') return 'finances_off';
    return r.status === 'written' ? 'posted' : 'exists';
}

/** The aUEC earned a request's row holds (a completion that carried no figure books the one an earlier move wrote). */
export async function storedFeeFigureOf(organizationId: string, requestId: string): Promise<number | null> {
    if (!organizationId) throw new Error('storedFeeFigureOf: organizationId is required');
    const { data, error } = await supabase.from('service_requests')
        .select('uec_earned')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the fee' });
    return (data as { uec_earned?: number | null } | null)?.uec_earned ?? null;
}

/** A request whose fee pair holds a line is refused delete in these words (409). */
export const REQUEST_FEE_KEEPS_REQUEST_WORDS = "This request's fee is on the treasury desk, so it can't be deleted.";

/**
 * Does the request's fee pair hold a line, in any status? The ledger is append-only, so a fee written off still names the
 * request, and a request is never deleted from under a line that names it. Read whether Finances is on or off (the line
 * stands either way). Throws on a failed read: the delete is refused, never let through on a guess.
 */
export async function requestFeeLineExists(organizationId: string, requestId: string): Promise<boolean> {
    if (!organizationId) throw new Error('requestFeeLineExists: organizationId is required');
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('source', REQUEST_FEE_SOURCE)
        .eq('source_id', requestFeeSourceId(requestId))
        .limit(1);
    handleSupabaseError({ error, message: 'Failed to read the fee' });
    return Array.isArray(data) && data.length > 0;
}

/** What the request detail says to a finance:view holder about a completed job's fee. */
export type RequestFeeState = 'booked' | 'written_off' | 'no_account' | 'account_unusable' | 'not_booked';

/**
 * The fee's place on the desk, read now: a live line on the request's pair (receivable or collected) is booked; else one
 * withdrawn on the desk (rejected) is `written_off`, so a fee written off is never told as one never booked; none at all,
 * with no account chosen, is `no_account`; with the chosen one archived (or no longer this org's), `account_unusable`; none
 * otherwise `not_booked` (the screen says what stops a booking at completion). Null while Finances is off (nothing to say).
 * Throws on a failed read: the caller says it could not tell, never "not booked".
 */
export async function requestFeeStateOf(organizationId: string, requestId: string): Promise<RequestFeeState | null> {
    if (!organizationId) throw new Error('requestFeeStateOf: organizationId is required');
    if (!(await financesSwitchOn(organizationId))) return null;
    const lineIn = async (statuses: readonly string[]): Promise<boolean> => {
        const { data, error } = await supabase.from('treasury_ledger_entries')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('source', REQUEST_FEE_SOURCE)
            .eq('source_id', requestFeeSourceId(requestId))
            .in('status', statuses)
            .limit(1);
        handleSupabaseError({ error, message: 'Failed to read the fee' });
        return Array.isArray(data) && data.length > 0;
    };
    if (await lineIn(['receivable', 'collected'])) return 'booked';
    if (await lineIn(['rejected'])) return 'written_off';
    const accountId = await readServiceFeeAccount(organizationId);
    if (accountId === null) return 'no_account';
    return (await accountUsable(organizationId, accountId)) ? 'not_booked' : 'account_unusable';
}

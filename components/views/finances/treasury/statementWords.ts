import { formatSignedAuec } from '../../../../lib/money';
import type { FinanceCheckAlt, TreasuryStatementHead } from '../../../../lib/treasuryStatements';

/** How a statement reads on the Treasury and its sheet. Pure, so it is pinned alone. */

export interface LastStatementLine {
    lead: string;
    /** What it found; null with no statement yet. */
    state: string | null;
    tone: 'ok' | 'warn' | 'none';
}

/** "Last statement 12 Sep · agreed to the aUEC", "Last statement 15 Sep · corrected −55,000", "No statement yet". */
export function lastStatementLine(last: TreasuryStatementHead | null, date: (iso: string) => string): LastStatementLine {
    if (!last) return { lead: 'No statement yet', state: null, tone: 'none' };
    const lead = `Last statement ${date(last.filedAt)}`;
    if (last.difference === 0) return { lead, state: 'Agreed to the aUEC', tone: 'ok' };
    const corrected = `Corrected ${formatSignedAuec(last.difference) ?? ''}`;
    return { lead, state: last.closedAt === null ? `${corrected} · review open` : corrected, tone: 'warn' };
}

/** "0.6% of the balance": the share of the ledger's figure. A ledger at or below zero has no share to give. */
export function shareOfBalance(difference: number, ledger: number): string | null {
    if (difference === 0 || ledger <= 0) return null;
    const share = (Math.abs(difference) / ledger) * 100;
    if (share < 0.1) return 'Under 0.1% of the balance';
    return `${share >= 10 ? Math.round(share) : share.toFixed(1).replace(/\.0$/, '')}% of the balance`;
}

export const bookedEntriesWords = (n: number): string => `${n.toLocaleString('en-GB')} booked ${n === 1 ? 'entry' : 'entries'}`;

/** The accounts a correction may land on: the alt's active ones, its General first (the server's default). */
export function correctionAccounts(alt: Pick<FinanceCheckAlt, 'accounts'>): FinanceCheckAlt['accounts'] {
    const active = alt.accounts.filter((a) => a.isActive);
    return [...active.filter((a) => a.type === 'general'), ...active.filter((a) => a.type !== 'general')];
}

/**
 * A loss bigger than any one account does this: a game wipe on an alt with several. No active account at all is 041's
 * `no_account`, which has words of its own.
 */
export function correctionFitsNowhere(accounts: FinanceCheckAlt['accounts'], difference: number): boolean {
    return accounts.length > 0 && accounts.every((a) => a.balance + difference < 0);
}

/**
 * Did the server answer that it wrote nothing? Only a 4xx says so. A dropped connection, a 502 or a 500 says nothing about
 * the commit, so it is never drawn as "not filed". The one request id per opening makes pressing again safe.
 */
export function refusedInWords(e: unknown): boolean {
    const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
    return typeof status === 'number' && status >= 400 && status < 500;
}

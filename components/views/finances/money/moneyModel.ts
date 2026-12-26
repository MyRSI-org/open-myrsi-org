import type { DepositTarget, FinanceBlock, FinanceMoney, FinanceMy, LedgerEntry } from '../../../../types';
import { buildLedgerRegister, ledgerStatusWord, type LedgerRegisterItem } from '../../../../lib/ledgerSourceLine';
import { isOwnMoneyRequest } from '../../../../lib/ledger';
import { blockOf, landBooksSummary } from '../shell/land';
import { entryGlyph, type EntryGlyph } from '../ledger/ledgerWords';

/**
 * The Money section's pure half; what the wire must look like, each row's word, a rejected claim's reason and the
 * lines under the three figures. No React, so the section and the tests read one table.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (d: unknown): d is { amount: number; entries: number } => isRecord(d) && isNum(d.amount) && isNum(d.entries);

/** The four blocks every member's money carries (`finance_member`, and `finance_my` beneath its own extras). */
export function landMoney(raw: unknown): FinanceMoney | null {
    if (!isRecord(raw)) return null;
    if (!['owedToMe', 'paidIn', 'waiting', 'entries'].every((k) => isRecord(raw[k]))) return null;
    return {
        owedToMe: blockOf(raw.owedToMe, (d): d is { amount: number; entries: number; latestAt: string | null } => isCount(d)),
        paidIn: blockOf(raw.paidIn, isCount),
        waiting: blockOf(raw.waiting, (d): d is { claims: { amount: number; entries: number }; requests: { amount: number; entries: number }; oldest: string | null } =>
            isRecord(d) && isCount(d.claims) && isCount(d.requests)),
        entries: blockOf(raw.entries, (d): d is { rows: LedgerEntry[]; total: number; next: null } => isRecord(d) && Array.isArray(d.rows) && isNum(d.total)),
    };
}

/** `finance_my`: the four blocks plus the self-only extras, each read on its own (a missing extra is unavailable). */
export function landMyMoney(raw: unknown): FinanceMy | null {
    const money = landMoney(raw);
    if (!money || !isRecord(raw)) return null;
    return {
        ...money,
        depositTargets: raw.depositTargets === null || raw.depositTargets === undefined ? null : blockOf(raw.depositTargets, (d): d is DepositTarget[] => Array.isArray(d)),
        confirmers: blockOf(raw.confirmers, isNum),
        ledgerOpenToMembers: blockOf(raw.ledgerOpenToMembers, (d): d is boolean => typeof d === 'boolean'),
        booksSummary: landBooksSummary(raw.booksSummary),
        referenceSlug: typeof raw.referenceSlug === 'string' && raw.referenceSlug.trim() ? raw.referenceSlug : null,
    };
}

export const okOf = <T,>(b: FinanceBlock<T> | null | undefined): T | null => (b && b.state === 'ok' ? b.data : null);

/** A row's word, from the member's side: a settled payout still to send is Owed, a request waiting is Requested. */
export function moneyRowWord(e: Pick<LedgerEntry, 'entryType' | 'status' | 'withdrawnByMember'>): string {
    if (e.entryType === 'payout' && e.status === 'pending') return 'Owed';
    if (e.entryType === 'payout' && e.status === 'confirmed') return 'Paid';
    if (e.entryType === 'withdrawal' && e.status === 'pending') return 'Requested';
    return ledgerStatusWord(e);
}

/** A row the viewer may take back: their own request (the server's rule, isOwnMoneyRequest), still waiting on an officer. */
export const isWithdrawable = (e: LedgerEntry, viewerId: number | null): boolean =>
    viewerId !== null && e.status === 'pending' && e.createdByUserId === viewerId && isOwnMoneyRequest(e);

/** The line under a request its member took back, so Withdrawn is never read as money paid out. */
export const withdrawnLine = (e: Pick<LedgerEntry, 'withdrawnByMember'>, self: boolean): string | null =>
    (e.withdrawnByMember ? `${self ? 'You' : 'The member'} took this request back.` : null);

/** Owed to the member: a payout naming them that an officer has not sent yet. */
export const isOwedPayout = (e: Pick<LedgerEntry, 'entryType' | 'status'>): boolean => e.entryType === 'payout' && e.status === 'pending';

/**
 * A row's glyph from the member's side: money to the member is an up arrow in its state's colour (paid ok, owed warn),
 * never the treasury's red "money out"; a payout owed is not the hourglass of a claim waiting on an officer. Every
 * other row reads as it does on the ledger.
 */
export function memberGlyph(e: Pick<LedgerEntry, 'status' | 'amount' | 'entryType' | 'relatedEntryId' | 'withdrawnByMember'>): EntryGlyph {
    const toMember = e.entryType === 'payout' || e.entryType === 'withdrawal';
    if (toMember && e.status === 'confirmed') return { icon: 'fa-arrow-up', tone: 'ok', label: 'Paid out' };
    if (e.entryType === 'payout' && e.status === 'pending') return { icon: 'fa-arrow-up', tone: 'warn', label: 'Owed' };
    return entryGlyph(e);
}

/**
 * What WAITING ON AN OFFICER draws: claims (money in) and requests (money out) are never added together. The figure is
 * the claims when any wait (or when nothing does), else the requests; the other kind, when both wait, is its own line.
 */
export function waitingFigure(w: { claims: { amount: number; entries: number }; requests: { amount: number; entries: number } }): {
    kind: 'claims' | 'requests';
    amount: number;
    other: { amount: number; entries: number } | null;
} {
    if (w.claims.entries === 0 && w.requests.entries > 0) return { kind: 'requests', amount: w.requests.amount, other: null };
    return { kind: 'claims', amount: w.claims.amount, other: w.requests.entries > 0 ? w.requests : null };
}

/**
 * The reason an officer gave when they turned the entry down (the server appends "[rejected] reason" to its notes).
 * The last such line wins; none, or an empty one, is null.
 */
export function rejectionReason(e: Pick<LedgerEntry, 'status' | 'notes' | 'withdrawnByMember'>): string | null {
    if (e.status !== 'rejected' || e.withdrawnByMember || typeof e.notes !== 'string') return null;
    const lines = e.notes.split('\n').map((l) => l.trim()).filter((l) => /^\[rejected\]/i.test(l));
    const last = lines[lines.length - 1];
    if (!last) return null;
    const bare = last.replace(/^\[rejected\]\s*/i, '').trim();
    return bare ? bare.charAt(0).toUpperCase() + bare.slice(1) : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** Under THE ORG OWES: how many payouts and when the latest was settled; nothing owed reads as such. */
export function owedSub(owed: { entries: number; latestAt: string | null }, date: (iso: string) => string): string {
    if (owed.entries === 0) return 'No payout waiting';
    return owed.latestAt ? `${plural(owed.entries, 'payout')} · settled ${date(owed.latestAt)}` : plural(owed.entries, 'payout');
}

/** Under I'VE PAID IN. */
export const paidInSub = (paid: { entries: number }): string => `All time · ${plural(paid.entries, 'deposit')}`;

/**
 * Under WAITING ON AN OFFICER: the claims and the requests, the reference when there is one claim and the page holds
 * it (1c, what the member pastes), and since when.
 */
export function waitingSub(
    w: { claims: { entries: number }; requests: { entries: number }; oldest: string | null },
    date: (iso: string) => string,
    onlyReference: string | null,
): string {
    const parts: string[] = [];
    // The figure's own kind only: requests are named here when they ARE the figure (waitingFigure).
    if (w.claims.entries > 0) parts.push(plural(w.claims.entries, 'claim'));
    else if (w.requests.entries > 0) parts.push(plural(w.requests.entries, 'request'));
    if (parts.length === 0) return 'Nothing waiting';
    if (onlyReference && w.claims.entries === 1 && w.requests.entries === 0) parts.push(onlyReference);
    if (w.oldest) parts.push(`since ${date(w.oldest)}`);
    return parts.join(' · ');
}

/** The one waiting claim's reference, when exactly one waits and the loaded rows hold it. */
export function onlyClaimReference(rows: readonly LedgerEntry[]): string | null {
    const claims = rows.filter((e) => e.entryType === 'deposit' && e.status === 'pending');
    return claims.length === 1 && claims[0].memo?.trim() ? claims[0].memo.trim() : null;
}

/**
 * The rows as the section lists them: a reversal is one line and a transfer one (the ledger's folding), but a
 * settlement batch is unfolded, one line per row: a member's own payout inside it keeps its own word (Owed, Paid) and
 * its own "I've paid it", never a batch net marked Settled.
 */
export const moneyLines = (rows: readonly LedgerEntry[]): LedgerRegisterItem[] =>
    buildLedgerRegister(rows).flatMap((item): LedgerRegisterItem[] => (item.kind === 'batch' ? item.entries.map((entry) => ({ kind: 'entry', entry })) : [item]));

/** "25 of 41": shown only while the list is cut. */
export function shownOf(shown: number, total: number): string | null {
    return total > shown ? `${shown.toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')}` : null;
}

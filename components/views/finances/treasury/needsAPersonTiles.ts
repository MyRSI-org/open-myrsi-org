import type { OwedTileTone } from '../../../shared/ui';
import type { FinancePosition, LedgerEntryPage, ReadyToSettlePage } from '../../../../types';
import { compactAuec, formatSignedAuec } from '../../../../lib/money';
import type { TreasuryStatement } from '../../../../lib/treasuryStatements';

/** The Treasury rail's tiles (1b NEEDS A PERSON), worked out from the reads. Pure, so it is tested alone. */
export interface Tile {
    key: string;
    count: number;
    title: string;
    detail: string;
    at: string;
    tone: OwedTileTone;
    hot: boolean;
    /** The operation the tile is about (ready to settle, one operation). */
    opId?: string;
    /** The statement the tile opens (a review, the oldest open). */
    statementId?: string;
}

// One line in the 300px rail, as drawn: the short figure (the desk prints the exact one).
const aUec = (n: number) => `${compactAuec(n) ?? ''} aUEC`;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function needsAPersonTiles(
    p: FinancePosition | null,
    receivables: LedgerEntryPage | null,
    readyOps: ReadyToSettlePage | null,
    can: { approve: boolean; manage: boolean },
    now: number,
    /** The open statement reviews (finance:manage), oldest first; null when they could not be read. */
    reviews?: { count: number; items: TreasuryStatement[] } | null,
): { tiles: Tile[]; unavailable: boolean; reviewsUnavailable?: true } {
    const tiles: Tile[] = [];
    let unavailable = false;
    const ageDays = (iso: string | null | undefined) => (iso ? Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000)) : null);
    if (can.approve) {
        if (!p || p.depositsWaiting.state !== 'ok') unavailable = true;
        else if (p.depositsWaiting.data.entries > 0) {
            const d = p.depositsWaiting.data;
            const age = ageDays(d.oldest);
            tiles.push({
                key: 'deposits', count: d.entries, title: plural(d.entries, 'Deposit to confirm', 'Deposits to confirm'),
                detail: `${aUec(d.amount)}${age !== null ? ` · oldest ${age}d` : ''}`, at: d.oldest ?? new Date(now).toISOString(), tone: 'accent', hot: true,
            });
        }
        if (!p || p.committed.state !== 'ok') unavailable = true;
        else {
            const lines = p.committed.data.lines;
            const w = lines.filter((l) => l.entryType === 'withdrawal');
            const wCount = w.reduce((t, l) => t + l.entries, 0);
            if (wCount > 0) {
                const oldest = w.map((l) => l.oldest).sort()[0];
                tiles.push({
                    key: 'withdrawals', count: wCount, title: plural(wCount, 'Withdrawal to pay', 'Withdrawals to pay'),
                    detail: `${aUec(w.reduce((t, l) => t + l.total, 0))} requested`, at: oldest, tone: 'mute', hot: false,
                });
            }
            const pay = lines.filter((l) => l.entryType === 'payout');
            const payCount = pay.reduce((t, l) => t + l.entries, 0);
            if (payCount > 0) {
                const named = pay.length === 1 ? (pay[0].operationName ?? (pay[0].operationWithheld ? 'A restricted operation' : null)) : null;
                tiles.push({
                    key: 'payouts', count: payCount, title: plural(payCount, 'Payout to send', 'Payouts to send'),
                    detail: named ? `${named} · ${aUec(pay[0].total)}` : `${pay.length} ops · ${aUec(pay.reduce((t, l) => t + l.total, 0))}`,
                    at: pay.map((l) => l.oldest).sort()[0], tone: 'mute', hot: false,
                });
            }
        }
        if (receivables === null) unavailable = true;
        else if (receivables.total > 0) {
            tiles.push({
                key: 'receivables', count: receivables.total, title: 'Awaiting payment',
                detail: `${aUec(receivables.entries.reduce((t, e) => t + Math.abs(e.amount), 0))}${receivables.entries.length < receivables.total ? ' and more' : ''}`,
                at: receivables.entries[0]?.createdAt ?? new Date(now).toISOString(), tone: 'info', hot: false,
            });
        }
    }
    if (can.manage) {
        if (readyOps === null) unavailable = true;
        else if (readyOps.total > 0) {
            const first = readyOps.ops[0];
            tiles.push({
                key: 'settle', count: readyOps.total, title: plural(readyOps.total, 'Operation to settle', 'Operations to settle'),
                detail: readyOps.total === 1 && first ? first.name : `Oldest · ${first?.name ?? ''}`, at: first?.settleReadyAt ?? new Date(now).toISOString(), tone: 'mute', hot: false, opId: first?.id,
            });
        }
    }
    if (can.manage && reviews === null) return { tiles, unavailable, reviewsUnavailable: true };
    if (can.manage && reviews) {
        if (reviews.count > 0) {
            const first = reviews.items[0];
            const named = first ? `${first.gameHandle} · corrected ${formatSignedAuec(first.difference) ?? ''}` : null;
            tiles.push({
                key: 'reviews', count: reviews.count, title: plural(reviews.count, 'Statement to review', 'Statements to review'),
                detail: reviews.count === 1 ? named ?? '' : `Oldest · ${named ?? ''}`, at: first?.filedAt ?? new Date(now).toISOString(), tone: 'mute', hot: false, statementId: first?.id,
            });
        }
    }
    return { tiles, unavailable };
}

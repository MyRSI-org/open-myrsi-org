import type { IntelAdvisoryRow, IntelBulletinRow, IntelBulletinSeverity, IntelWatchBoard } from '../../../../lib/intelReads';
import type { IntelAdvisorySeverity } from '../../../../lib/intelVocab';

/**
 * The Intelligence hub's rules (the watch board as the situation room, x6). Pure: no React. Everything here is worked out from
 * reads the hub already makes (the live bulletins, the open advisories, the watch board, the Index's figures); nothing is
 * counted or ranked over what the reader does not clear, because the server never sends it.
 */

const BULLETIN_RANK: Readonly<Record<IntelBulletinSeverity, number>> = { hostile: 0, caution: 1, watch: 2 };
const ADVISORY_RANK: Readonly<Record<IntelAdvisorySeverity, number>> = { extreme: 0, high: 1, caution: 2, notice: 3 };

const at = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

/** Raised, or last renewed: when its window started. */
export const windowStart = (b: Pick<IntelBulletinRow, 'lastRenewedAt' | 'createdAt'>): string => b.lastRenewedAt ?? b.createdAt;

/** Still live at `now`: its window runs past now, or it has no end set. A bulletin that went dark since the read is not. */
export function liveAt(b: Pick<IntelBulletinRow, 'durationMinutes' | 'expiresAt'>, now: number): boolean {
    if (b.durationMinutes <= 0) return true;
    const end = Date.parse(b.expiresAt);
    return Number.isFinite(end) && end > now;
}

/**
 * The live bulletins, worst first: Hostile, then Caution, then Watch; within a word the newest raised or renewed leads (the
 * freshest picture of the worst threat), then the id, so the order never shuffles between two reads of the same rows.
 */
export function worstFirst(rows: readonly IntelBulletinRow[], now: number): IntelBulletinRow[] {
    return rows
        .filter((b) => liveAt(b, now))
        .sort((a, b) => (BULLETIN_RANK[a.severity] ?? 9) - (BULLETIN_RANK[b.severity] ?? 9)
            || at(windowStart(b)) - at(windowStart(a))
            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The open advisories, most severe first, then the newest; at most `n`. */
export function advisoriesInForce(rows: readonly IntelAdvisoryRow[], n: number): IntelAdvisoryRow[] {
    return rows
        .filter((a) => a.open)
        .sort((a, b) => (ADVISORY_RANK[a.severity] ?? 9) - (ADVISORY_RANK[b.severity] ?? 9)
            || at(b.createdAt) - at(a.createdAt)
            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, n);
}

/** An advisory whose review date has passed (the date it carries; nothing else is read for it). */
export const reviewOverdue = (a: Pick<IntelAdvisoryRow, 'reviewDueAt'>, now: number): boolean => a.reviewDueAt !== null && at(a.reviewDueAt) > 0 && at(a.reviewDueAt) <= now;

/**
 * The hub's one line about owed work, for an officer only (intel:verify, the queue's gate): how many reports wait, from the
 * count the server gave on that permission. A count it could not read is said as such, never 0; none waiting draws no line.
 */
export type WaitingLine = { kind: 'count'; n: number } | { kind: 'uncounted' };
export function waitingLine(needs: IntelWatchBoard['needsYou'] | null | undefined, verifier: boolean): WaitingLine | null {
    if (!verifier || !needs) return null;
    if (needs.awaiting === null) return { kind: 'uncounted' };
    return needs.awaiting > 0 ? { kind: 'count', n: needs.awaiting } : null;
}

/** "1,204": a count as the hub writes it. */
export const grouped = (n: number): string => n.toLocaleString('en-GB');

import type { IntelAdvisoryRow } from '../../../../lib/intelReads';

const DAY_MS = 86_400_000;

export interface ReviewClock {
    /** The review's instant (ISO), as the row carries it. */
    due: string;
    /** "5 days left", "Under a day left", "Past due", "3 days past due". */
    words: string;
    /** How far from when it was issued to its review we are, 0 to 1 (1 once due). */
    fill: number;
    past: boolean;
}

/**
 * An open advisory's review clock: the days left to its review, or how far past it, and the run from when it was issued to
 * when it is due. Whole days down, so a review due in 30 hours says one day, never two. Nothing for a rescinded advisory,
 * one with no review set, or a partner's (024 carried a review date onto imported ones too, but a partner's changes at its
 * source: nobody here can keep it, the nightly never flags it, so it has no clock to run down).
 */
export function reviewClock(a: Pick<IntelAdvisoryRow, 'open' | 'foreign' | 'createdAt' | 'reviewDueAt'>, now: number): ReviewClock | null {
    if (!a.open || a.foreign || a.reviewDueAt === null || !Number.isFinite(now)) return null;
    const due = Date.parse(a.reviewDueAt);
    if (!Number.isFinite(due)) return null;
    const ms = due - now;
    const from = Date.parse(a.createdAt);
    const span = Number.isFinite(from) ? due - from : 0;
    const fill = ms <= 0 ? 1 : span > 0 ? Math.max(0, Math.min(1, (now - from) / span)) : 0;
    if (ms > 0) {
        const d = Math.floor(ms / DAY_MS);
        return { due: a.reviewDueAt, words: d === 0 ? 'Under a day left' : `${d} ${d === 1 ? 'day' : 'days'} left`, fill, past: false };
    }
    const p = Math.floor(-ms / DAY_MS);
    return { due: a.reviewDueAt, words: p === 0 ? 'Past due' : `${p} ${p === 1 ? 'day' : 'days'} past due`, fill, past: true };
}

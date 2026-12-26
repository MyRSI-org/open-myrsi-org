// The 12-month clearance lapse and the 11-month review.
//
// A clearance at level 4 or above whose review is more than 12 months old READS as the org's highest clearance below
// level 4 (none when the org has none). It is a read-time rule, never a write: nothing lowers users.clearance_level_id,
// and a renewal (a vetting case granted, which stamps users.clearance_reviewed_at) restores it at once. The review is
// owed at 11 months, so a lapse is never a surprise.
//
// The anchor is the stamp; a NULL stamp (every v15 grant) counts from the FLOOR, the release instant, so nothing lapses
// within a year of release. The floor's source is the uplift run (the plan's uplift notice dates the first review "the
// run's day, 12 months on"): lib/db/clearanceLapse.ts reads it per org from the org's earliest release notice on the
// 16.0 line, never earlier than CLEARANCE_FLOOR_EARLIEST_MS (16.0's release instant, which no org's uplift precedes).
// Pure: no database, no clock (every function takes `nowMs`).

/** The level from which a clearance needs a yearly review (lib/db/uplift/steps/peopleOps.ts REVIEWED_CLEARANCE_LEVEL). */
export const CLEARANCE_REVIEWED_LEVEL = 4;
/** A Client never holds a level at CLEARANCE_REVIEWED_LEVEL or above (the server refuses the grant in these words). */
export const CLIENT_CLEARANCE_WORDS = "A Client can't hold clearance level 4 or above.";
export const CLEARANCE_LAPSE_MONTHS = 12;
/** Months after its anchor at which the review is owed. */
export const CLEARANCE_REVIEW_DUE_MONTHS = 11;
/** The release line whose uplift run is the floor. */
export const CLEARANCE_FLOOR_RELEASE_LINE = '16.0';
/** 16.0's release instant: the floor is never earlier (a missing or unreadable uplift record reads as this). */
export const CLEARANCE_FLOOR_EARLIEST_MS = Date.parse('2026-12-04T13:00:00.000Z');

/** `ms` plus `months` calendar months (UTC), the day clamped to the target month's last day. */
export function addMonthsUtc(ms: number, months: number): number {
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + months;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

const stampMs = (reviewedAt: string | null | undefined): number | null => {
    if (typeof reviewedAt !== 'string' || reviewedAt.length === 0) return null;
    const ms = Date.parse(reviewedAt);
    return Number.isFinite(ms) ? ms : null;
};

/** The instant a clearance's review clock runs from: its stamp, or the floor when it has none. */
export function clearanceAnchorMs(reviewedAt: string | null | undefined, floorMs: number): number {
    return stampMs(reviewedAt) ?? Math.max(floorMs, CLEARANCE_FLOOR_EARLIEST_MS);
}

const reviewed = (level: unknown): boolean =>
    typeof level === 'number' && Number.isFinite(level) && level >= CLEARANCE_REVIEWED_LEVEL;

/** Does this clearance read as the level below at `nowMs`: level 4 or above, 12 months past its anchor. */
export function isClearanceLapsed(level: unknown, reviewedAt: string | null | undefined, floorMs: number, nowMs: number): boolean {
    return reviewed(level) && nowMs >= addMonthsUtc(clearanceAnchorMs(reviewedAt, floorMs), CLEARANCE_LAPSE_MONTHS);
}

/** Is this clearance's review owed at `nowMs`: level 4 or above, 11 months past its anchor (lapsed or not). */
export function isClearanceReviewDue(level: unknown, reviewedAt: string | null | undefined, floorMs: number, nowMs: number): boolean {
    return reviewed(level) && nowMs >= addMonthsUtc(clearanceAnchorMs(reviewedAt, floorMs), CLEARANCE_REVIEW_DUE_MONTHS);
}

/**
 * Could this clearance have lapsed, whatever the org's floor (the floor is never earlier than CLEARANCE_FLOOR_EARLIEST_MS)?
 * False means it has not, with no read; true means the floor decides (a stamped clearance: it has).
 */
export function mayHaveLapsed(level: unknown, reviewedAt: string | null | undefined, nowMs: number): boolean {
    return isClearanceLapsed(level, reviewedAt, CLEARANCE_FLOOR_EARLIEST_MS, nowMs);
}

/** As mayHaveLapsed, for the review. */
export function mayBeReviewDue(level: unknown, reviewedAt: string | null | undefined, nowMs: number): boolean {
    return isClearanceReviewDue(level, reviewedAt, CLEARANCE_FLOOR_EARLIEST_MS, nowMs);
}

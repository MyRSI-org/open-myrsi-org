/**
 * Seat-usage maths shared by <SeatBar> and any screen that wants the same thresholds
 * without rendering the bar (tier cards, the operator directory, …). Pure and
 * side-effect free so it can be unit-tested and reused server-side if ever needed.
 *
 *   < 70 %        accent   — comfortably inside the cap
 *   70 – 89 %     warn     — approaching the cap
 *   >= 90 %       risk     — at, or effectively at, the cap
 *   over the cap  risk     — regardless of the percentage
 *   no cap        accent   — unlimited tiers have no ratio to colour
 */

export type SeatTone = 'accent' | 'warn' | 'risk';

/**
 * Percentage of the cap in use, rounded to a whole number. `null` when the cap is
 * unlimited (`Infinity`) or not a positive finite number — there is no ratio to show.
 * Values above 100 are returned as-is; callers clamp for the fill width.
 */
export function seatPct(used: number, cap: number): number | null {
    if (!Number.isFinite(cap) || cap <= 0) return null;
    if (!Number.isFinite(used) || used <= 0) return 0;
    return Math.round((used / cap) * 100);
}

/** Tone for a usage percentage. `overCap` forces risk even if the ratio rounds under 90. */
export function seatTone(pct: number | null, overCap = false): SeatTone {
    if (overCap) return 'risk';
    if (pct === null) return 'accent';
    if (pct >= 90) return 'risk';
    if (pct >= 70) return 'warn';
    return 'accent';
}

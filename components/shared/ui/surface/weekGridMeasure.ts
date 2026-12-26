/** The WeekGrid's measure (pure; WeekGrid.tsx draws it). */
export const WEEK_DAY_MS = 86_400_000;

/** Where a block sits in the days shown, as fractions of the span; null when it falls outside. */
export function blockSpan(startsAt: string, endsAt: string, spanStart: number, spanDays: number): { left: number; width: number } | null {
    const s = Date.parse(startsAt);
    const e = Date.parse(endsAt);
    const spanEnd = spanStart + spanDays * WEEK_DAY_MS;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= spanStart || s >= spanEnd || e <= s) return null;
    const a = Math.max(s, spanStart);
    const b = Math.min(e, spanEnd);
    return { left: (a - spanStart) / (spanDays * WEEK_DAY_MS), width: (b - a) / (spanDays * WEEK_DAY_MS) };
}

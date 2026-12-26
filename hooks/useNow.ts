import { useMemo } from 'react';
import { useNow as useNowMs } from '../components/shared/ui/surface/useNow';

/**
 * A `Date` that refreshes on an interval so render values derived from the wall
 * clock — overdue flags, "today" highlights, countdowns — stay live WITHOUT an
 * impure `new Date()` during render. Default cadence is 60s, fine for
 * minute/day-granularity UI.
 *
 * It rides the shared clock (components/shared/ui/surface/useNow.ts): one interval
 * per period for every reader, none while the tab is hidden, a reading at once
 * when it shows. The Date changes only when that reading does.
 *
 * Use this when the value feeds a time COMPARISON that must update while mounted.
 * For a one-shot "when did this mount" stamp, prefer a plain
 * `useState(() => new Date())` (frozen on purpose).
 */
export function useNow(intervalMs = 60_000): Date {
    const now = useNowMs(intervalMs);
    return useMemo(() => new Date(now), [now]);
}

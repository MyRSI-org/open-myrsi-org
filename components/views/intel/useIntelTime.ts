import { useMemo } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { formatRelativeTime } from '../../../lib/time';

/**
 * The three ways the Intelligence screens write a time, each in the reader's own zone and format: `rel` ("2h ago", "in
 * 3d"), `when` (the date), `clock` (the time of day a recompute stamps).
 */
export function useIntelTime(): { rel: (iso: string) => string; when: (iso: string) => string; clock: (iso: string) => string } {
    const fmt = useFormatDate();
    return useMemo(() => ({
        rel: (iso: string) => formatRelativeTime(iso, fmt.prefs) || fmt.date(iso),
        when: (iso: string) => fmt.date(iso),
        clock: (iso: string) => fmt.time(iso),
    }), [fmt]);
}

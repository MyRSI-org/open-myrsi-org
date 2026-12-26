import { useMemo } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';

/**
 * Fleet's times in the reader's own format, the absolute first: "Sat 20 Sep 2026, 20:00". A span on one day reads
 * "Sat 20 Sep 2026, 20:00 to 23:00".
 */
export function useFleetTime() {
    const fmt = useFormatDate();
    return useMemo(() => {
        const tz = fmt.prefs?.timezone || undefined;
        const weekday = (iso: string) => {
            try {
                return new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: tz }).format(new Date(iso));
            } catch {
                return '';
            }
        };
        // The days ahead of a hangar, short and absolute: "Wed 7 Oct, 19:00" (a week's horizon needs no year).
        const short = (iso: string) => {
            try {
                const d = new Date(iso);
                const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }).format(d).replace(',', '');
                return `${day}, ${fmt.time(iso)}`;
            } catch {
                return `${fmt.date(iso)}, ${fmt.time(iso)}`;
            }
        };
        // A day in the past or ahead, absolute: "Mon 14 Oct", with the year when it is not this year ("Mon 14 Oct 2024").
        const day = (iso: string) => {
            try {
                const d = new Date(iso);
                const year = (x: Date) => new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: tz }).format(x);
                const other = year(d) !== year(new Date());
                return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(other ? { year: 'numeric' } : {}), timeZone: tz }).format(d).replace(',', '');
            } catch {
                return fmt.date(iso);
            }
        };
        const when = (iso: string) => `${[weekday(iso), fmt.date(iso)].filter(Boolean).join(' ')}, ${fmt.time(iso)}`;
        const span = (startIso: string, endIso: string) => (fmt.date(startIso) === fmt.date(endIso)
            ? `${short(startIso)} to ${fmt.time(endIso)}`
            : `${short(startIso)} to ${short(endIso)}`);
        return { when, short, span, day, date: (iso: string) => fmt.date(iso) };
    }, [fmt]);
}

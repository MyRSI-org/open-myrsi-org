import { useEffect, useState } from 'react';

/**
 * Where the dock sits, by width: a 430 px panel at the bottom right at 768 and up, a bottom sheet under 768 (the
 * phone, 390). Shared by the dock (components/ui/RadioWidget.tsx) and the shell's toast stack (DashboardApp), which
 * steps left of the open panel — and only of the panel.
 */

/** The dock's width at 768 and up. */
export const DOCK_PANEL_WIDTH_PX = 430;
/** 430 (the dock) + 24 (its right-6) + 12 (a gap): the room the toast stack leaves the open panel. */
export const DOCK_TOAST_CLEARANCE_PX = 466;

const NARROW_QUERY = '(max-width: 767px)';

/** Under 768: the dock is a bottom sheet. */
export function useNarrow(): boolean {
    const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches);
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return;
        const mq = window.matchMedia(NARROW_QUERY);
        const on = () => setNarrow(mq.matches);
        mq.addEventListener?.('change', on);
        return () => mq.removeEventListener?.('change', on);
    }, []);
    return narrow;
}

/**
 * The toast stack's offset while the dock is open: left of the panel at 768 and up; none on a phone, where the dock
 * is a sheet and a 466 px step would put every toast off the screen's left edge.
 */
export function useDockToastOffset(open: boolean): { right: number } | undefined {
    const narrow = useNarrow();
    return open && !narrow ? { right: DOCK_TOAST_CLEARANCE_PX } : undefined;
}

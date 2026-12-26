import { useCallback, useRef, useState } from 'react';
import apiService from '../../../services/apiService';
import type { FleetHangarView, FleetHull } from '../../../types';
import { landHangar } from './fleetReads';

/**
 * The viewer's own live hulls, read on demand from `fleet_hangar` (fleet:manage_own; the member's hulls only). For a
 * picker that opens elsewhere (the seat board's "Bring a hull"): nothing is read until it opens, and nothing org-wide
 * is ever read for it. A failed read is `unavailable`, never "you have no hulls".
 *
 * A hull of the viewer's that is out on loan leaves the menu (its loan's hold refuses it anyway), and a hull lent TO
 * the viewer joins it, marked with its due date: its borrower brings it only inside the loan, on the loan's own hold
 * (the server's rule, opSeats.ts bringHull). A block of the read that failed leaves its hulls out, never guessed in,
 * and the menu says so (`lentUnread`): never "You have no hull to bring." for a borrower whose loans could not be read.
 * The Out on loan block needs no words: the Lent out marker keeps a lent hull out without it.
 */
export type HangarHull = FleetHull & { lent?: { dueAt: string | null } };
export type HangarHulls = { status: 'idle' | 'loading' | 'unavailable' } | { status: 'ok'; rows: HangarHull[]; lentUnread: boolean };

/** The menu's hulls from one hangar read: the viewer's own, live and not out on loan, then those lent to them. */
export function bringableHulls(view: FleetHangarView): HangarHull[] | null {
    if (view.hulls.status !== 'ok') return null;
    const out = view.outOnLoan?.status === 'ok' ? new Set(view.outOnLoan.rows.map((r) => r.userShipId)) : null;
    // The Lent out marker is never set without an open loan, so it alone keeps a lent hull out when the loan block failed.
    const own: HangarHull[] = view.hulls.rows.filter((h) => !h.archived && !h.lentOut && !(out?.has(h.id) ?? false));
    const lent: HangarHull[] = view.lentToYou?.status === 'ok'
        ? view.lentToYou.rows.filter((r) => !r.hull.archived).map((r) => ({ ...r.hull, lent: { dueAt: r.loan.dueAt } }))
        : [];
    return [...own, ...lent];
}

/** The menu from one hangar read: its hulls, and whether the hulls lent to the viewer could not be read. */
export function bringMenu(view: FleetHangarView): HangarHulls {
    const rows = bringableHulls(view);
    return rows ? { status: 'ok', rows, lentUnread: view.lentToYou?.status !== 'ok' } : { status: 'unavailable' };
}

export function useHangarHulls(): { hulls: HangarHulls; load: () => void } {
    const [hulls, setHulls] = useState<HangarHulls>({ status: 'idle' });
    const seq = useRef(0);
    const load = useCallback(() => {
        const mine = ++seq.current;
        setHulls((prev) => (prev.status === 'ok' ? prev : { status: 'loading' }));
        void (async () => {
            let next: HangarHulls = { status: 'unavailable' };
            try {
                const view = landHangar(await apiService.getStateSubset('fleet_hangar'));
                if (view) next = bringMenu(view);
            } catch {
                // unavailable
            }
            if (mine === seq.current) setHulls(next);
        })();
    }, []);
    return { hulls, load };
}

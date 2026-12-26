import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../services/apiService';
import type { FleetHull } from '../../../types';

/*
 * The ships a member may set on their crew or their solo shift, as `duty:set_hull` takes them: their own, and the org's
 * for a `fleet:manage` holder. Read when the picker opens, never before.
 */

export interface ShipChoice { id: number; label: string; org: boolean }
export type CrewShips =
    | { status: 'loading' | 'unavailable' }
    /** `first`: the read stopped at its ceiling, so the list is only that many of the ships. */
    | { status: 'ok'; rows: ShipChoice[]; first: number | null };

const CONDITION_WORDS: Partial<Record<FleetHull['condition'], string>> = { needs_work: 'Needs work', in_repair: 'In repair' };

/**
 * One read's choices: the viewer's own ships, and org ships when `org` (the officer's read). A ship the server always refuses is
 * left out: retired, destroyed, out on loan, or the one already set. Not an ok read: null, never an empty list.
 */
export function shipChoices(raw: unknown, org: boolean, currentId: number | null): Extract<CrewShips, { status: 'ok' }> | null {
    const block = (raw as { hulls?: { status?: unknown; rows?: unknown; hullsMeta?: { saturated?: boolean; returned?: number } } } | null)?.hulls;
    if (block?.status !== 'ok' || !Array.isArray(block.rows)) return null;
    const rows = (block.rows as FleetHull[])
        .filter((h) => (org && h.orgOwned ? true : h.mine && !h.orgOwned)
            && !h.archived && !h.lentOut && h.condition !== 'destroyed' && h.id !== currentId)
        .map((h) => ({
            id: h.id,
            org: h.orgOwned,
            label: [...new Set([h.name, h.ship?.name, CONDITION_WORDS[h.condition]])].filter(Boolean).join(' · ') || 'Unnamed ship',
        }));
    return { status: 'ok', rows, first: block.hullsMeta?.saturated === true ? block.hullsMeta.returned ?? rows.length : null };
}

/** The choices, read by `load`: the register for fleet staff (it carries the org's ships and their own), else the member's hangar. */
export function useCrewShips(org: boolean, currentId: number | null): { ships: CrewShips; load: () => Promise<void> } {
    const [ships, setShips] = useState<CrewShips>({ status: 'loading' });
    const seq = useRef(0);
    useEffect(() => () => { seq.current += 1; }, []);
    const load = useCallback(async () => {
        const mine = ++seq.current;
        setShips({ status: 'loading' });
        const raw = await apiService.getStateSubset(org ? 'fleet_register' : 'fleet_hangar').catch(() => null);
        if (mine === seq.current) setShips(shipChoices(raw, org, currentId) ?? { status: 'unavailable' });
    }, [org, currentId]);
    return { ships, load };
}

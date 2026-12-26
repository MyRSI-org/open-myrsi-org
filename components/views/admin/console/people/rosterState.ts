import { useEffect, useMemo, useState } from 'react';
import type { User } from '../../../../../types';
import { useMembers } from '../../../../../contexts/MembersContext';
import { isWireLive } from '../../../../../lib/duty';
import { LEASE_TICK_MS } from '../../../../shared/ui';
import { useNow } from '../shell/useNow';
import { NO_ROSTER_FILTER, matchesRoster, rosterFiltered, rosterFlat, rosterGroups, splitPeople, type RosterFilter } from './peopleModel';

/**
 * The roster's state (1d), kept by the page that shows it so the member record it opens (1e) can step through the
 * same order — "28 of 412 in Rescue 3 ˄ ˅" walks the list as it is filtered.
 */
export type RosterGrouping = 'unit' | 'name';

export interface RosterState {
    filter: RosterFilter;
    setFilter: React.Dispatch<React.SetStateAction<RosterFilter>>;
    /** By unit or by name: the filter bar's view control (1d's fold gave way to the page footer). */
    grouping: RosterGrouping;
    setGrouping: (g: RosterGrouping) => void;
}

/**
 * Manage › People mounts THE roster and THE client register, not a second roster, under the people tabs (Members, Clients,
 * Onboarding, No unit). A roster mounted with a scope keeps only the people the scope keeps; its bar is the console's own.
 */
export interface RosterScope {
    /** The members the scope keeps (the roster); memoised by the page so the roster's counts do not churn. */
    keep: (u: User) => boolean;
    /** The members' strip (no unit, capacity) and the departed list under the roster: the Members scope's only. */
    full: boolean;
}

/**
 * A filter the next roster opens on, once. Read as the roster's state is made and dropped once it is mounted, so a later
 * visit opens unfiltered.
 */
let openingFilter: Partial<RosterFilter> | null = null;
export function openRosterWith(filter: Partial<RosterFilter>): void {
    openingFilter = filter;
}

export function useRosterState(): RosterState {
    const [filter, setFilter] = useState<RosterFilter>(() => ({ ...NO_ROSTER_FILTER, ...(openingFilter ?? {}) }));
    const [grouping, setGrouping] = useState<RosterGrouping>('unit');
    // Dropped after the mount (not in the initialiser, which a strict render calls twice).
    useEffect(() => { openingFilter = null; }, []);
    return { filter, setFilter, grouping, setGrouping };
}

/**
 * The member ids in the order the roster shows them: by unit in tree order and precedence, or by name — the same
 * filter as the list, every page of it.
 */
export function useRosterOrder(state: RosterState): { ids: number[]; unitOf: (id: number) => string | null } {
    const { allUsers, units, clientRoleId, dutyMode, shiftFor, dutyUnknown, shiftsWithheld } = useMembers();
    const now = useNow(LEASE_TICK_MS);
    return useMemo(() => {
        const members = splitPeople(allUsers, clientRoleId)?.members ?? [];
        const dutyShown = dutyMode !== 'off' && !dutyUnknown && !shiftsWithheld;
        const keep = (u: User) => matchesRoster(u, state.filter, (id) => dutyShown && isWireLive(shiftFor(id), now));
        const ordered = state.grouping === 'name'
            ? rosterFlat(members, keep)
            : rosterGroups(members, units, keep, rosterFiltered(state.filter)).flatMap((g) => g.shown);
        const unitName = new Map(members.map((m) => [m.id, m.unit?.name ?? null]));
        return { ids: ordered.map((m) => m.id), unitOf: (id: number) => unitName.get(id) ?? null };
    }, [allUsers, units, clientRoleId, dutyMode, shiftFor, dutyUnknown, shiftsWithheld, now, state.filter, state.grouping]);
}

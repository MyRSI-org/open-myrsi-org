import { useEffect, useLayoutEffect, useRef } from 'react';
import { usePersistentNotificationsIfAny } from '../contexts/PersistentNotificationsContext';
import type { PersistentNotification } from '../types';

/**
 * The member's relay. `academy_update` is a STAFF event: a member's socket never hears it. The member's path is their
 * inbox: the spine's id-only `notification_update` makes the inbox read itself again (PersistentNotificationsContext),
 * and when that read brings an Academy row this tab has not seen, the member's screens read again: `academy_learning`
 * (Learning, Home's My courses) and an open enrolment (the player passes its own reload). Nothing is read on a notice
 * about anything else, and nothing on the inbox's first load (that is the baseline, not news). No provider mounted, no
 * relay: the screen keeps its own reads.
 */

/** The inbox rows the Academy wrote: source `academy`. */
export const isAcademyRow = (r: Pick<PersistentNotification, 'source' | 'type'>): boolean =>
    r.source === 'academy' || (typeof r.type === 'string' && r.type.startsWith('academy_'));

/**
 * The relay's one rule, pure: given the Academy rows already seen (null before the first load) and the inbox now, the rows
 * seen from here and whether one arrived. The first load only sets the baseline.
 */
export function academyRowsArrived(seen: ReadonlySet<number> | null, rows: readonly PersistentNotification[]): { seen: Set<number>; arrived: boolean } {
    const now = new Set(rows.filter(isAcademyRow).map((r) => r.id));
    if (seen === null) return { seen: now, arrived: false };
    let arrived = false;
    for (const id of now) if (!seen.has(id)) { arrived = true; break; }
    return { seen: new Set([...seen, ...now]), arrived };
}

/** Calls `onArrive` once each time the inbox brings an Academy row this tab has not seen. */
export function useAcademyMemberRelay(onArrive: () => void): void {
    const inbox = usePersistentNotificationsIfAny();
    const loaded = inbox?.loaded ?? false;
    const rows = inbox?.notifications;
    const seen = useRef<Set<number> | null>(null);
    const arriveRef = useRef(onArrive);
    useLayoutEffect(() => { arriveRef.current = onArrive; });
    useEffect(() => {
        if (!loaded || !rows) return;
        const next = academyRowsArrived(seen.current, rows);
        seen.current = next.seen;
        if (next.arrived) arriveRef.current();
    }, [loaded, rows]);
}

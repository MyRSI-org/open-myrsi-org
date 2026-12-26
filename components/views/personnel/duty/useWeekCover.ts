import { useEffect, useMemo } from 'react';
import { useMembers, type CoverRead } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { usePressedAgain } from '../../../shared/ui/surface/usePressedAgain';
import type { DutyCoverSlot } from '../../../../types';
import { paintedSlot } from './coverModel';

/*
 * One week of the cover and the member's Take and Drop on it, for every page that shows the Cover or the Rota (Personnel's
 * Cover and Rota tabs, Dispatch's Shifts). The cover is read only while `on` (minimal hydration), through MembersContext
 * `watchCover`, again on each cover signal; Take and Drop show in the cell from the press until a cover read that began
 * after the answer lands (the gaps in the head are the read's), and Drop stands where Take was, so a double click on a slot
 * is one act.
 */

export interface WeekCoverInput {
    /** The Cover or the Rota is on screen. */
    on: boolean;
    /** The week's address (`weekAddressOf`; null: this week). */
    week: string | null;
    zone: string;
    now: number;
    /** The viewer's member id (null: not known, so nothing is painted). */
    selfId: number | null;
    /** The viewer is on a live shift the board shows them (a painted running slot is covered only then). */
    onDuty: boolean;
}

export interface WeekCover {
    /** The read of the week asked for; null until it is the one MembersContext holds. */
    read: CoverRead | null;
    /** The same read with the presses still out painted on it. */
    shown: CoverRead | null;
    take: (slot: DutyCoverSlot, day: number) => Promise<void>;
    drop: (slot: DutyCoverSlot, day: number) => Promise<void>;
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const dayName = (i: number): string => DAY_NAMES[i] ?? '';

export function useWeekCover({ on, week, zone, now, selfId, onDuty }: WeekCoverInput): WeekCover {
    const { cover, watchCover, claimWatch, dropWatch } = useMembers();
    const { addToast } = useNotification();
    // Read only while the Cover or the Rota is on screen (minimal hydration), again on each cover signal.
    useEffect(() => (on ? watchCover(week, zone) : undefined), [on, week, zone, watchCover]);
    const read = cover.week === week && cover.zone === zone ? cover : null;
    const watchActs = usePendingAct<'taken' | 'dropped'>({
        slice: cover.cover,
        send: (action, p) => (action === 'duty:claim_watch' ? claimWatch(String(p.watchId)) : dropWatch(String(p.watchId))),
        fallback: 'Try again.',
    });
    const pressedAgain = usePressedAgain();
    const take = async (slot: DutyCoverSlot, day: number) => {
        if (pressedAgain(slot.id)) return;
        const res = await watchActs.act({ key: slot.id, paint: 'taken', action: 'duty:claim_watch', payload: { watchId: slot.id }, reconcile: () => undefined });
        if (res.ok) addToast(`${dayName(day)}’s watch is yours`, null, '', { variant: 'success' });
        else addToast('Not taken', null, '', { variant: 'error', description: res.words });
    };
    const drop = async (slot: DutyCoverSlot, day: number) => {
        if (pressedAgain(slot.id)) return;
        const res = await watchActs.act({ key: slot.id, paint: 'dropped', action: 'duty:drop_watch', payload: { watchId: slot.id }, reconcile: () => undefined });
        if (res.ok) addToast(`${dayName(day)}’s watch dropped`, null, '', { variant: 'success' });
        else addToast('Not dropped', null, '', { variant: 'error', description: res.words });
    };
    const { pending: watchPaints } = watchActs;
    const shown = useMemo<CoverRead | null>(() => {
        const c = read?.cover;
        if (!read || !c || c.mode !== 'watches' || c.unavailable === true || watchPaints.size === 0 || selfId === null) return read;
        return {
            ...read,
            cover: {
                ...c,
                slots: c.slots.map((s) => {
                    const paint = watchPaints.get(s.id);
                    return paint ? paintedSlot(s, paint, selfId, onDuty, now) : s;
                }),
            },
        };
    }, [read, watchPaints, selfId, onDuty, now]);
    return { read, shown, take, drop };
}

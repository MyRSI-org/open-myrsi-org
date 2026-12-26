import { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';

/**
 * Each suggested member's sorties, for the seat-filling panel. Asked only for the ids the panel draws and only by a
 * viewer who can already assign the seat (the caller passes none otherwise, and the server's
 * operation:get_seat_sorties refuses anyone else). The answer names only the host org's members on the roster; a
 * member it does not name, an answer that is not one, or a failed call is no figure, never 0. A read, so it goes
 * straight to the service and never through a write's refresh.
 */
export type SeatSorties = ReadonlyMap<number, number>;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The landing guard: the counts by member id, or null for an answer that is not one. */
export function landSorties(raw: unknown): SeatSorties | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const rows = (raw as { sorties?: unknown }).sorties;
    if (!Array.isArray(rows)) return null;
    const out = new Map<number, number>();
    for (const r of rows) {
        if (typeof r !== 'object' || r === null) return null;
        const { userId, sorties } = r as { userId?: unknown; sorties?: unknown };
        if (!isId(userId) || !isCount(sorties)) return null;
        out.set(userId, sorties);
    }
    return out;
}

/** "31 sorties" / "1 sortie". */
export const sortieWords = (n: number): string => `${n} ${n === 1 ? 'sortie' : 'sorties'}`;

export function useSeatSorties(operationId: string, memberIds: readonly number[]): SeatSorties | null {
    const key = memberIds.filter(isId).join(',');
    const asked = `${operationId}|${key}`;
    const [answer, setAnswer] = useState<{ asked: string; sorties: SeatSorties | null } | null>(null);

    useEffect(() => {
        if (key === '') return undefined;
        let current = true;
        const memberIds = key.split(',').map(Number);
        // Through a resolved promise: a call that throws or answers nothing is no figure, never a broken panel.
        Promise.resolve()
            .then(() => apiService.rpc('operation:get_seat_sorties', { operationId, memberIds }))
            .then(
                (res: unknown) => { if (current) setAnswer({ asked: `${operationId}|${key}`, sorties: landSorties((res as { data?: unknown } | null)?.data) }); },
                () => { if (current) setAnswer({ asked: `${operationId}|${key}`, sorties: null }); },
            );
        return () => { current = false; };
    }, [operationId, key]);

    return answer !== null && answer.asked === asked ? answer.sorties : null;
}

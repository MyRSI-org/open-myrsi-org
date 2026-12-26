import { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';

/**
 * Who among the members in, no seat yet holds what this operation's seats ask for, so the fill panel ranks holders first. Asked only
 * by a viewer who can already assign the seat (the caller passes none otherwise, and the server's operation:get_seat_holdings refuses
 * anyone else), only while a seat with a place left names a certificate. A read, so it goes straight to the service. An answer that
 * is not one, or a failed call, ranks nobody and says nothing: never "nobody holds it". The server answers the certificates the seats
 * name at the moment of the read, so a certificate set since is a new question: the key holds the certificates asked for, in id
 * order, as well as the members.
 */
export type SeatHoldings = ReadonlyMap<number, ReadonlyMap<number, { stale: boolean }>>;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The landing guard: each member's holdings, or null for an answer that is not one (the Academy off answers null). */
export function landSeatHoldings(raw: unknown): SeatHoldings | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const rows = (raw as { holdings?: unknown }).holdings;
    if (!Array.isArray(rows)) return null;
    const out = new Map<number, Map<number, { stale: boolean }>>();
    for (const r of rows) {
        if (typeof r !== 'object' || r === null) return null;
        const { userId, certificationId, stale } = r as { userId?: unknown; certificationId?: unknown; stale?: unknown };
        if (!isId(userId) || !isId(certificationId) || typeof stale !== 'boolean') return null;
        const mine = out.get(userId) ?? new Map<number, { stale: boolean }>();
        mine.set(certificationId, { stale });
        out.set(userId, mine);
    }
    return out;
}

export function useSeatHoldings(operationId: string, memberIds: readonly number[], certificateIds: readonly number[]): SeatHoldings | null {
    const key = memberIds.filter(isId).join(',');
    const asked = `${operationId}|${key}|${certificateIds.filter(isId).sort((a, b) => a - b).join(',')}`;
    const [answer, setAnswer] = useState<{ asked: string; holdings: SeatHoldings | null } | null>(null);

    useEffect(() => {
        if (key === '') return undefined;
        let current = true;
        const memberIds = key.split(',').map(Number);
        Promise.resolve()
            .then(() => apiService.rpc('operation:get_seat_holdings', { operationId, memberIds }))
            .then(
                (res: unknown) => { if (current) setAnswer({ asked, holdings: landSeatHoldings((res as { data?: unknown } | null)?.data) }); },
                () => { if (current) setAnswer({ asked, holdings: null }); },
            );
        return () => { current = false; };
    }, [operationId, key, asked]);

    return answer !== null && answer.asked === asked ? answer.holdings : null;
}

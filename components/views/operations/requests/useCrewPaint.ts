import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { usePendingAct, type PendingActResult } from '../../../shared/ui/surface/usePendingAct';
import type { HydratedServiceRequest, User } from '../../../../types';

/** Who is on a request and who leads it: what a crew act paints. */
export interface CrewShape { memberIds: readonly number[]; leadId: number | null }

/** `leave` is the viewer taking themselves off: `memberId` is theirs, for the paint alone, and is never sent. */
export type CrewAct = { kind: 'add' | 'remove' | 'leave'; memberId: number } | { kind: 'lead'; memberId: number | null };

const ACTION: Record<CrewAct['kind'], string> = { add: 'request:add_responder', remove: 'request:remove_responder', leave: 'request:leave_crew', lead: 'request:set_lead' };

/** A refusal said after its surface has gone (the dialog closed, the record left): the toast's title, the server's words under it. */
export const CREW_REFUSED_OFF_SCREEN: Record<CrewAct['kind'], string> = {
    add: 'The member was not added',
    remove: 'The member was not removed',
    leave: 'You did not leave the crew',
    lead: 'The lead was not changed',
};

/**
 * The crew the server will hold after the act (lib/db/requests.ts): an added member claims the lead when the request has none
 * (`claimLeadResponderIfUnset`), a removed lead leaves it with none, and the lead is set as named (none clears it).
 */
export function crewAfter(crew: CrewShape, act: CrewAct): CrewShape {
    if (act.kind === 'add') {
        if (crew.memberIds.includes(act.memberId)) return crew;
        return { memberIds: [...crew.memberIds, act.memberId], leadId: crew.leadId ?? act.memberId };
    }
    if (act.kind === 'remove' || act.kind === 'leave') {
        return { memberIds: crew.memberIds.filter((id) => id !== act.memberId), leadId: crew.leadId === act.memberId ? null : crew.leadId };
    }
    return { ...crew, leadId: act.memberId };
}

export interface CrewPaint {
    /** The crew as shown: the paint while an act is out, otherwise the request's row. */
    crew: User[];
    leadId: number | null;
    /**
     * Paints the act at once and sends it; the requests read runs once after it settles. A refusal takes the paint back and is
     * `refusal`, or a toast when it lands after the surface has unmounted.
     */
    change: (act: CrewAct) => Promise<PendingActResult>;
    /** The server's words for the last refused crew act on this request, until the next. */
    refusal: string | null;
    /** A crew act on this request is still out. */
    sending: boolean;
}

/**
 * add, remove and set the lead through the kit's `usePendingAct`, painted over the requests slice. One key per request, so
 * a second change waits for the first. The reconcile is `refreshRequests` (a forced read of the `requests` subset).
 */
export function useCrewPaint(request: HydratedServiceRequest): CrewPaint {
    const { rpcAction, refreshRequests, hydratedServiceRequests } = useData();
    const { members } = useMembers();
    const pa = usePendingAct<CrewShape>({ slice: hydratedServiceRequests, send: rpcAction });
    const key = `crew:${request.id}`;
    const read = useMemo<CrewShape>(
        () => ({ memberIds: request.assignedMembers.map((m) => m.id), leadId: request.leadResponderId ?? null }),
        [request.assignedMembers, request.leadResponderId],
    );
    const shown = pa.shown(key, read);
    const { act } = pa;
    const { addToast } = useNotification();
    // The paint made the act look done; a refusal landing after the surface has gone has no line to be said on, so a toast says it.
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const change = useCallback(async (next: CrewAct) => {
        const res = await act({
            key,
            paint: crewAfter(shown, next),
            action: ACTION[next.kind],
            payload: next.kind === 'leave' ? { requestId: request.id } : { requestId: request.id, memberId: next.memberId ?? undefined },
            reconcile: refreshRequests,
        });
        if (!res.ok && !mountedRef.current) addToast(CREW_REFUSED_OFF_SCREEN[next.kind], null, '', { variant: 'error', description: res.words });
        return res;
    }, [act, key, shown, request.id, refreshRequests, addToast]);

    // A member just added is not on the row yet: their chip comes from the roster.
    const crew = useMemo(() => {
        const known = new Map<number, User>();
        for (const m of members) known.set(m.id, m);
        for (const m of request.assignedMembers) known.set(m.id, m);
        return shown.memberIds.map((id) => known.get(id)).filter((m): m is User => m !== undefined);
    }, [members, request.assignedMembers, shown.memberIds]);

    return { crew, leadId: shown.leadId, change, refusal: pa.refusals.get(key) ?? null, sending: pa.pending.has(key) };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import type { OperationAwards } from '../../../../lib/awards';
import { OPERATION_DETAIL_REFRESH_EVENT, heardByOperation } from './debriefClient';

export type AwardsRead =
    | { status: 'off' }
    | { status: 'loading' }
    /** Never a list of nothing: a failed read says Unavailable. */
    | { status: 'unavailable' }
    | { status: 'ok'; data: OperationAwards };

/**
 * `operation:get_awards` for the debrief's rail and panel: one read, asked only while `enabled` (the award holder on the host's
 * concluded operation). A refresh that fails keeps what landed. Re-reads on the operation's own detail signal.
 */
export function useOperationAwards(operationId: string, enabled: boolean): AwardsRead {
    const { rpcAction } = useData();
    const [read, setRead] = useState<AwardsRead>({ status: 'loading' });
    const seqRef = useRef(0);

    const fetchAwards = useCallback(async () => {
        const mine = ++seqRef.current;
        try {
            const data = await rpcAction('operation:get_awards', { operationId }) as OperationAwards | null;
            if (mine !== seqRef.current) return;
            setRead(data && Array.isArray(data.nominations) ? { status: 'ok', data } : { status: 'unavailable' });
        } catch {
            if (mine !== seqRef.current) return;
            setRead((was) => (was.status === 'ok' ? was : { status: 'unavailable' }));
        }
    }, [rpcAction, operationId]);

    useEffect(() => {
        if (!enabled) return undefined;
        void (async () => { await fetchAwards(); })();
        const on = (e: Event) => {
            if (heardByOperation((e as CustomEvent).detail, operationId)) void fetchAwards();
        };
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, on);
        return () => {
            window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, on);
            seqRef.current += 1;
        };
    }, [enabled, operationId, fetchAwards]);

    return enabled ? read : { status: 'off' };
}

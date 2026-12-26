import { useMemo } from 'react';
import { OperationStatus } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useOperationsRead } from '../../../../hooks/useOperationsRead';

/**
 * The operations a diagram may be drawn from: the ones this viewer's list holds in full (never a PIN stub, which names
 * nothing and the server refuses), before they close, soonest first. `on` reads the list when the start is chosen; `state`
 * ends whatever the read said (a read that failed is unavailable, a viewer sent none is withheld).
 */
export function useOpenOperations(on: boolean) {
    const { operations } = useOperations();
    const { state, retry } = useOperationsRead({ ask: on });
    const open = useMemo(() => operations
        .filter((o) => o.withheld !== 'code' && o.status !== OperationStatus.Concluded)
        .sort((a, b) => (a.scheduledStart ? Date.parse(a.scheduledStart) : Infinity) - (b.scheduledStart ? Date.parse(b.scheduledStart) : Infinity)),
    [operations]);
    return { open, state, retry };
}

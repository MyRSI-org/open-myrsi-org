import { useMemo, useState } from 'react';
import { useOperations } from '../../../contexts/OperationsContext';
import { useOperationsRead, type OperationsRead } from '../../../hooks/useOperationsRead';

export type UpcomingOperation = ReturnType<typeof useOperations>['operations'][number];
const NONE: UpcomingOperation[] = [];

/**
 * Operations a hull can be asked or booked for: not concluded, not over, soonest first, and what that list may be taken for
 * (`state`: none is "none coming up" only when it is 'ok'). `on` false (a reader who is not fleet staff, who is never shown an
 * operation here) reads nothing: the operations domain is not loaded for them.
 */
export function useUpcomingOperations(on = true): OperationsRead & { ops: UpcomingOperation[] } {
    const { operations } = useOperations();
    const read = useOperationsRead({ ask: on });
    const [now] = useState(() => Date.now());
    const ops = useMemo(() => {
        if (!on) return NONE;
        return operations
            .filter((o) => (o.status === 'Planning' || o.status === 'Scheduled' || o.status === 'Active') && o.scheduledStart && o.scheduledEnd && Date.parse(o.scheduledEnd) > now)
            .sort((a, b) => Date.parse(a.scheduledStart as string) - Date.parse(b.scheduledStart as string));
    }, [on, operations, now]);
    return { ops, state: on ? read.state : 'withheld', retry: read.retry };
}

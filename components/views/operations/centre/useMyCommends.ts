import { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';

/**
 * The month's Flew cell (1j "FLEW · 3 COMMENDS"): the viewer's own awards per operation, from their own read (`ops_my_commends`,
 * keyed on the session on the server, so it can never count a colleague's). Null while it has not landed, 'unavailable' when it
 * failed or answered something else: the cell then says so, never 0. Asked for only when the month draws a Flew cell.
 */
export type MyCommends = ReadonlyMap<string, number> | 'unavailable' | null;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** The landing guard: the counts by operation, or 'unavailable' for an answer that is not one. */
export function landMyCommends(body: unknown): ReadonlyMap<string, number> | 'unavailable' {
    const rows = (body as { rows?: unknown } | null | undefined)?.rows;
    if (!Array.isArray(rows)) return 'unavailable';
    const out = new Map<string, number>();
    for (const r of rows) {
        const { operationId, commends } = (r ?? {}) as { operationId?: unknown; commends?: unknown };
        if (typeof operationId !== 'string' || !isCount(commends)) return 'unavailable';
        out.set(operationId, commends);
    }
    return out;
}

export function useMyCommends(enabled: boolean): MyCommends {
    const [read, setRead] = useState<MyCommends>(null);
    useEffect(() => {
        if (!enabled) return undefined;
        let current = true;
        // Through a resolved promise: a call that throws is the same as one that fails.
        Promise.resolve()
            .then(() => apiService.getStateSubset('ops_my_commends'))
            .then(
                (body: unknown) => { if (current) setRead(landMyCommends(body)); },
                () => { if (current) setRead('unavailable'); },
            );
        return () => { current = false; };
    }, [enabled]);
    return enabled ? read : null;
}

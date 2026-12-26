import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Who a picker may offer, as the SERVER answers it (operation:get_eligible_members on an operation,
 * operation:get_eligible_deputies on the create page); the same verdict the write will give (assign_slot,
 * add_participant, grant_run, create's deputies), so nobody is offered who would then be refused. The answer is
 * ids only; the picker names them from the roster it already holds.
 */
export type EligibleView =
    | { state: 'idle' }
    | { state: 'loading' }
    /** Our call failed, or the answer was none we can read: the picker says it could not check and offers nobody. */
    | { state: 'failed' }
    /** `saturated`: a cap was hit server-side, so someone who could be picked may be missing (never read as complete). */
    | { state: 'ready'; ids: ReadonlySet<number>; saturated: boolean };

export type EligibleList = 'seat' | 'deputy';
export type EligibleAction = 'operation:get_eligible_members' | 'operation:get_eligible_deputies';

const isIds = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isSafeInteger(x) && x > 0);

/** The landing guard: the list asked for and the cap flag, or null — an answer that is not one is unreadable, never "nobody". */
export function landEligible(raw: unknown, list: EligibleList): { ids: ReadonlySet<number>; saturated: boolean } | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const ids = o[list];
    if (!isIds(ids) || typeof o.saturated !== 'boolean') return null;
    return { ids: new Set(ids), saturated: o.saturated };
}

/**
 * Asks once per `ask()` — call it as the picker opens and from Retry — or on mount with `askNow`. Each ask shows
 * `loading` until ITS answer lands; a late answer to an older ask is dropped, so a picker never shows a list it
 * did not just ask for.
 */
export function useEligiblePicks(
    rpc: (action: string, payload: Record<string, unknown>) => Promise<unknown>,
    action: EligibleAction,
    operationId: string | null,
    list: EligibleList,
    opts: { askNow?: boolean } = {},
): { view: EligibleView; ask: () => void } {
    const [asked, setAsked] = useState(opts.askNow ? 1 : 0);
    const [answer, setAnswer] = useState<{ asked: number; view: EligibleView } | null>(null);
    // Read through a ref: a caller's rpc that changes identity must never ask again on its own (only ask() asks).
    const rpcRef = useRef(rpc);
    useEffect(() => { rpcRef.current = rpc; }, [rpc]);

    useEffect(() => {
        if (asked === 0) return undefined;
        let current = true;
        rpcRef.current(action, operationId === null ? {} : { operationId }).then(
            (raw) => {
                if (!current) return;
                const landed = landEligible(raw, list);
                setAnswer({ asked, view: landed ? { state: 'ready', ...landed } : { state: 'failed' } });
            },
            () => { if (current) setAnswer({ asked, view: { state: 'failed' } }); },
        );
        return () => { current = false; };
    }, [asked, action, operationId, list]);

    const ask = useCallback(() => setAsked((n) => n + 1), []);
    const view: EligibleView = asked === 0
        ? { state: 'idle' }
        : answer !== null && answer.asked === asked ? answer.view : { state: 'loading' };
    return { view, ask };
}

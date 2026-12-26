import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useOperations } from '../contexts/OperationsContext';
import { moduleOn } from '../lib/modules';

/** `withheld`: this viewer is sent no operations (no operations:view, or the module is off), so none held says nothing. */
export type OperationsReadState = 'ok' | 'loading' | 'unavailable' | 'withheld';

export interface OperationsRead {
    state: OperationsReadState;
    /** Read the list again. */
    retry: () => void;
}

// The screens of one page share one ask: a second forced read would supersede the first (lib/genGuard.ts), which then lands
// nothing and reads as a failure. Shared only while it is young (the reads' own dedupe window) and a screen that asked is still
// up: a read that never settles is never another screen's answer. Try again always reads.
interface Ask { read: Promise<void>; at: number; askers: number }
const YOUNG_MS = 2000;
const newest = new WeakMap<() => Promise<unknown>, Ask>();
const askFor = (refresh: () => Promise<unknown>, again: boolean): Ask => {
    const held = newest.get(refresh);
    if (!again && held && held.askers > 0 && Date.now() - held.at < YOUNG_MS) {
        held.askers += 1;
        return held;
    }
    const ask: Ask = { read: Promise.resolve(refresh()).then(() => undefined, () => undefined), at: Date.now(), askers: 1 };
    newest.set(refresh, ask);
    void ask.read.then(() => { if (newest.get(refresh) === ask) newest.delete(refresh); });
    return ask;
};

/**
 * What the operations list this tab holds may be taken for, outside the Operations module, as its own board has it
 * (OperationsCentre): none held is "no operations" only once a read landed the list; a read the server said failed is
 * unavailable, and so is one `ask` made here that landed nothing. `ask` reads it once where the boot may not have brought it
 * (a deferred slice, or the module switched on in an open tab): without it `loading` has nothing to end it.
 */
export function useOperationsRead({ ask = false }: { ask?: boolean } = {}): OperationsRead {
    const { hasPermission } = useAuth();
    const { orgMeta, refreshOperations } = useData();
    const { operationsLoaded, operationsUnavailable } = useOperations();
    const readable = hasPermission('operations:view') && moduleOn(orgMeta?.features as Record<string, { enabled?: boolean }> | undefined, 'operations');
    const [asked, setAsked] = useState<'no' | 'out' | 'done'>('no');
    const mineRef = useRef<Ask | null>(null);
    const leave = useCallback(() => { if (mineRef.current) mineRef.current.askers -= 1; }, []);
    const settle = useCallback((again: boolean) => {
        leave();
        const mine = askFor(refreshOperations, again);
        mineRef.current = mine;
        // This screen's newest ask alone ends its wait.
        void mine.read.then(() => { if (mineRef.current === mine) setAsked('done'); });
    }, [refreshOperations, leave]);
    const retry = useCallback(() => { setAsked('out'); settle(true); }, [settle]);
    const askedRef = useRef(false);
    useEffect(() => {
        if (!ask || !readable || operationsLoaded || operationsUnavailable || askedRef.current) return;
        askedRef.current = true;
        settle(false);
    }, [ask, readable, operationsLoaded, operationsUnavailable, settle]);
    useEffect(() => leave, [leave]);

    const state: OperationsReadState = !readable ? 'withheld'
        : operationsLoaded && !operationsUnavailable ? 'ok'
        : asked === 'out' ? 'loading'
        : operationsUnavailable || asked === 'done' ? 'unavailable' : 'loading';
    return { state, retry };
}

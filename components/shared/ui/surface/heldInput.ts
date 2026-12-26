import { createContext, useCallback, useContext, useEffect, useId, useState } from 'react';

// A dialog whose fields live in a child (a section, a panel, a rail it hands in): the child says whether it holds typed or
// picked input with `useHoldsInput(held)`, and the dialog that provides `HeldInputContext` is dirty while any child does.
// Outside a provider (the same panel inline on a page) the report goes nowhere.

type Report = (id: string, held: boolean) => void;

export const HeldInputContext = createContext<Report | null>(null);

/** The dialog's side: `dirty` while any child under `report` holds input. */
export function useHeldInputs(): { dirty: boolean; report: Report } {
    const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
    const report = useCallback<Report>((id, on) => setHeld((prev) => {
        if (prev.has(id) === on) return prev;
        const next = new Set(prev);
        if (on) next.add(id); else next.delete(id);
        return next;
    }), []);
    return { dirty: held.size > 0, report };
}

/** The child's side: reports `held` to the dialog it sits in, and nothing once it is gone. */
export function useHoldsInput(held: boolean): void {
    const report = useContext(HeldInputContext);
    const id = useId();
    useEffect(() => {
        if (!report) return undefined;
        report(id, held);
        return () => report(id, false);
    }, [report, id, held]);
}

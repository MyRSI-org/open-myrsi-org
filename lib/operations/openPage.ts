/**
 * Which operation records are open on screen in this tab. The record's page reads its own detail again after every act made on
 * it, so an act there settles the LIST on the one row (contexts/OperationsContext.tsx), where an act made from the list reads
 * the list. Held by the page for as long as it is mounted; nothing else writes it.
 */
const open = new Map<string, number>();

/** The page of `operationId` is on screen until the returned release is called. */
export function holdOperationPage(operationId: string): () => void {
    open.set(operationId, (open.get(operationId) ?? 0) + 1);
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        const left = (open.get(operationId) ?? 1) - 1;
        if (left > 0) open.set(operationId, left); else open.delete(operationId);
    };
}

export const operationPageOpen = (operationId: string): boolean => open.has(operationId);

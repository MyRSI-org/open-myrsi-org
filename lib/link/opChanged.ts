// Where lib/db/ops.ts says that an operation changed. It imports nothing, so the operations know nothing of the partner link.

/** change: something on it was saved. status: it moved on. alert: command called everybody. board: a mark on the board. gone: about to be deleted. */
export type OpChange = 'change' | 'status' | 'alert' | 'board' | 'gone';
type Listener = (operationId: string, change: OpChange) => Promise<void>;

let listener: Listener | null = null;
export function onOpChanged(fn: Listener | null): void { listener = fn; }

/** Never throws and, but for `gone`, is not waited for. */
export async function opChanged(operationId: string, change: OpChange): Promise<void> {
    if (!listener) return;
    try { await listener(operationId, change); } catch { /* the listener has said so in the log */ }
}

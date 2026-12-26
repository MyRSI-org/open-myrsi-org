import { useCallback } from 'react';
import { usePendingAct, type PendingAct, type PendingActResult } from '../../../shared/ui/surface/usePendingAct';
import { useOutlineSend } from './outlineHooks';

/**
 * The workspace's acts through the kit's `usePendingAct`; the result paints over the course's read at once and holds until
 * the next read lands; a second act on the same key waits for the first (the queue that replaced useRecordAct's "Wait for
 * the last change"), acts on other keys go side by side; a refusal takes the paint back and its words are the server's, for
 * the place the act was made. No toast: the screen is the answer.
 */
export interface WorkspaceAct<P> extends PendingAct<P> {
    run: (key: string, paint: P, action: string, payload: Record<string, unknown>) => Promise<PendingActResult>;
    /** True from the press until the read after the write lands (or the refusal). */
    busy: (key: string) => boolean;
}

export function useWorkspaceAct<P = true>(record: unknown, reload: () => void): WorkspaceAct<P> {
    const send = useOutlineSend();
    const pending = usePendingAct<P>({ slice: record, send });
    const { act } = pending;
    const run = useCallback(
        (key: string, paint: P, action: string, payload: Record<string, unknown>) => act({ key, paint, action, payload, reconcile: reload }),
        [act, reload],
    );
    return { ...pending, run, busy: (key: string) => pending.pending.has(key) };
}

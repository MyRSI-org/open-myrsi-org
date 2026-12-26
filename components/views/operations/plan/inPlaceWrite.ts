import { useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { usePendingAct, type PendingAct } from '../../../shared/ui/surface/usePendingAct';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { announceDetailChanged } from '../debrief/debriefClient';

/**
 * The order edited in place: the kit's save line and paint read an Error's message, so every write here refuses in the server's
 * words (`opRefusalOf`: a RenderableDenial's sentence, or the error's own).
 */
export function inServerWords<A extends unknown[]>(write: (...args: A) => Promise<unknown>): (...args: A) => Promise<unknown> {
    return async (...args: A) => {
        try {
            return await write(...args);
        } catch (e) {
            const r = opRefusalOf(e);
            throw Object.assign(new Error(r.message), r.code ? { code: r.code } : {});
        }
    };
}

/**
 * One operation-scoped write for a field that saves itself: the server's words on a refusal, and the detail read again after
 * each save (one read per pause, as the dialog's Save read once).
 */
export function opFieldWrite(operationId: string, rpcAction: (action: string, payload: Record<string, unknown>) => Promise<unknown>) {
    return (action: string, payload: Record<string, unknown>): Promise<unknown> => inServerWords(async () => {
        const out = await rpcAction(action, { operationId, ...payload });
        announceDetailChanged(operationId);
        return out;
    })();
}

/**
 * A row act paints at once over `operation` and sends; the detail is read again after, and the paint goes with the first new
 * read (`usePendingAct`). A refusal takes the paint back and leaves the server's words on the key.
 */
export function useOpPaint<P>(operation: HydratedOperation, rpcAction: (action: string, payload: Record<string, unknown>) => Promise<unknown>): PendingAct<P> & {
    run: (key: string, paint: P, action: string, payload: Record<string, unknown>) => ReturnType<PendingAct<P>['act']>;
} {
    const pending = usePendingAct<P>({ slice: operation, send: inServerWords(rpcAction) });
    const run = (key: string, paint: P, action: string, payload: Record<string, unknown>) => pending.act({
        key, paint, action, payload: { operationId: operation.id, ...payload }, reconcile: () => announceDetailChanged(operation.id),
    });
    return { ...pending, run };
}

/**
 * What a closed text shows until the read brings its save: the text as saved while the read is still the one the editor closed
 * over (nothing waits on the read). The paint belongs to that read: once a newer read is drawn it is spent, so a later read
 * that happens to hold the old text again (another writer putting it back) shows as read, never the stale paint. `shown` is
 * called while its component renders.
 */
export function useClosedTextPaint<K extends string>() {
    const [paint, setPaint] = useState<{ key: K; text: string; over: string } | null>(null);
    return {
        close: (key: K, saved: string, read: string | null | undefined) => setPaint(saved !== (read ?? '') ? { key, text: saved, over: read ?? '' } : null),
        shown: (key: K, read: string | null | undefined): { text: string | null | undefined; painted: boolean } => {
            if (!paint || paint.key !== key) return { text: read, painted: false };
            if (paint.over === (read ?? '')) return { text: paint.text, painted: true };
            // Another read: the paint is spent.
            setPaint(null);
            return { text: read, painted: false };
        },
    };
}

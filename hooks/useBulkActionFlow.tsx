import { useEffect } from 'react';
import { useData } from '../contexts/DataContext';
import type { BulkResult, BulkState } from './useBulkProgress';
import { useNotification } from '../contexts/NotificationContext';

interface Options {
    state: BulkState;
    aggregate: BulkResult;
    total: number;
    /** Called once when state becomes 'done' or 'cancelled'. */
    onClose: () => void;
    /** Default: "Updated N (M skipped)". Override for action-specific copy ("Promoted N", "Granted N", etc). */
    successVerb?: string;
    /** The finished run's words when the act's own count says it better (BulkSetClearanceModal: "Updated N of M"). */
    summary?: (aggregate: BulkResult, total: number) => string;
    /** The members sent so far: a run stopped by an error after one went through reads the roster again (the dialog says the rest). */
    processed?: number;
}

/**
 * Shared completion handler for bulk-action modals. On `state === 'done'`
 * or `'cancelled'`, fires a summary toast, refreshes the main data subset,
 * and auto-closes the modal after 1.5 seconds. Errors are left to the
 * modal to display inline (we don't auto-close on error).
 *
 * Each bulk modal mounts useBulkProgress + this hook + BulkProgressDisplay.
 * Net: ~4 lines per modal of completion plumbing instead of ~20 duplicated.
 */
export function useBulkActionFlow({ state, aggregate, total, onClose, successVerb = 'Updated', summary, processed }: Options): void {
    const { refreshMainState } = useData();
    const { addToast } = useNotification();

    useEffect(() => {
        // Stopped after a send went through: those members changed, so the roster is read again; the dialog stays open.
        if (state === 'error' && (processed ?? 0) > 0) {
            refreshMainState();
            return;
        }
        if (state !== 'done' && state !== 'cancelled') return;
        const wasCancelled = state === 'cancelled';
        const parts: string[] = [`${successVerb} ${aggregate.updated}`];
        if (aggregate.skipped > 0) parts.push(`${aggregate.skipped} skipped`);
        if ((aggregate.capExceeded ?? 0) > 0) parts.push(`${aggregate.capExceeded} cap-exceeded`);
        const msg = wasCancelled
            ? `Cancelled: ${successVerb.toLowerCase()} ${aggregate.updated} of ${total}`
            : summary ? summary(aggregate, total) : parts.join(', ');
        addToast(
            msg,
            <i className={`fa-solid ${wasCancelled ? 'fa-circle-stop' : 'fa-circle-check'}`} />,
            wasCancelled
                ? 'bg-warn/10 text-warn-soft border-warn/50'
                : 'bg-ok/10 text-ok border-ok/50',
        );
        refreshMainState();
        const id = window.setTimeout(onClose, 1500);
        return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional state-only dep: aggregate / total / etc. capture the snapshot at the moment the run completes; including them would refire the effect on every chunk update mid-batch.
    }, [state]);
}

import React from 'react';
import { stoppedRunWords, type BulkState, type BulkResult } from '../../hooks/useBulkProgress';
import { ActionButton } from './ui';

interface Props {
    state: BulkState;
    processed: number;
    total: number;
    aggregate: BulkResult;
    onCancel: () => void;
    /** When true, render a "cap-exceeded" tally line. Used only by the bulk-promote modal. */
    showCapExceeded?: boolean;
    error?: string;
    /** Members per send, as the run's useBulkProgress chunkSize (25 unless the act sends more). */
    batch?: number;
    /** A run stopped by an error, in words (stoppedRunWords: what was done of how many, and how many were not sent), for "Error". */
    stopped?: string;
}

const BAR: Record<BulkState, string> = { idle: 'bg-accent', running: 'bg-accent', done: 'bg-ok', cancelled: 'bg-warn', error: 'bg-risk' };

/**
 * Renders the in-flight state of a useBulkProgress run inside the bulk dialog's body (it replaces
 * the form during dispatch): the bar, the counts, an optional cap-exceeded tally, and Cancel,
 * which stops sending further batches. The dialog holds while it runs (BulkActionShell `busy`).
 */
const BulkProgressDisplay: React.FC<Props> = ({
    state,
    processed,
    total,
    aggregate,
    onCancel,
    showCapExceeded,
    error,
    batch = 25,
    stopped,
}) => {
    const pct = total === 0 ? 0 : Math.min(100, Math.round((processed / total) * 100));

    return (
        <div className="flex flex-col gap-4">
            <div>
                <div className="mb-1.5 flex items-center justify-between gap-3">
                    <p className="text-[13px] text-ink" role="status">
                        {state === 'running' && (
                            <>Processing <span className="font-semibold tabular-nums">{processed}</span> of {total}…</>
                        )}
                        {state === 'done' && (
                            <span className="text-ok">
                                <i className="fa-solid fa-circle-check mr-2" aria-hidden="true" />
                                Complete: {aggregate.updated} updated{aggregate.skipped > 0 ? `, ${aggregate.skipped} skipped` : ''}
                                {showCapExceeded && (aggregate.capExceeded ?? 0) > 0 && `, ${aggregate.capExceeded} over the cap`}.
                            </span>
                        )}
                        {state === 'cancelled' && (
                            <span className="text-warn">
                                <i className="fa-solid fa-circle-stop mr-2" aria-hidden="true" />
                                Cancelled: {aggregate.updated} of {total} were updated.
                            </span>
                        )}
                        {state === 'error' && (
                            <span className="text-risk">
                                <i className="fa-solid fa-triangle-exclamation mr-2" aria-hidden="true" />
                                {stopped ?? stoppedRunWords('Updated', aggregate.updated, processed, total)}
                            </span>
                        )}
                    </p>
                    {state === 'running' && (
                        <ActionButton size="sm" variant="ghost" onClick={onCancel}>Cancel</ActionButton>
                    )}
                </div>
                <div
                    className="h-2 w-full overflow-hidden rounded-full bg-well"
                    role="progressbar"
                    aria-label="Progress"
                    aria-valuemin={0}
                    aria-valuemax={total}
                    aria-valuenow={processed}
                >
                    <div className={`h-full transition-[width] duration-200 ${BAR[state] ?? 'bg-accent'}`} style={{ width: `${pct}%` }} />
                </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
                <Tally label="Updated" value={aggregate.updated} />
                <Tally label="Skipped" value={aggregate.skipped} />
                {showCapExceeded && <Tally label="Over the cap" value={aggregate.capExceeded ?? 0} tone="text-warn" wide />}
            </div>

            {state === 'error' && error && (
                <p role="alert" className="rounded-lg border border-risk/30 bg-risk/5 px-3 py-2 text-[12.5px] text-ink">{error}</p>
            )}

            {state === 'running' && total > batch && (
                <p className="text-[12px] text-mute">
                    {`Applies in batches of ${batch}.`} Cancel stops sending further batches; ones already sent will have completed.
                </p>
            )}
        </div>
    );
};

const Tally: React.FC<{ label: string; value: number; tone?: string; wide?: boolean }> = ({ label, value, tone = 'text-ink', wide }) => (
    <div className={`rounded-lg border border-line bg-well px-3 py-2${wide ? ' col-span-2' : ''}`}>
        <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">{label}</div>
        <div className={`font-mono text-[17px] font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
);

export default BulkProgressDisplay;

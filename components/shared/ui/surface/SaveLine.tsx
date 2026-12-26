import React, { useEffect, useState } from 'react';
import ActionButton from './ActionButton';
import { cx } from './cx';
import { saveLineWords, type FieldSaveState } from './useFieldSave';

export interface SaveLineProps {
    state: FieldSaveState;
    /** Try again, offered on a failed save. */
    onRetry?: () => void;
    /** Reload, offered on a refused compare-and-set: the record as it now stands. */
    onReload?: () => void;
    /** The clock "Saved 14 s ago" counts from (tests pass their own). */
    clock?: () => number;
    className?: string;
}

/**
 * The line beside a field that saves itself (the save model): "Saving", "Saved 14 s ago" for a minute, "Not saved." in the
 * server's words with Try again, or a refused compare-and-set in the server's words with Reload. A status region while it
 * reports, an alert when the save did not land. No toast: the line is the answer.
 */
export default function SaveLine({ state, onRetry, onReload, clock = Date.now, className = '' }: SaveLineProps) {
    const [now, setNow] = useState(clock);
    const saved = state.status === 'saved';
    useEffect(() => {
        if (!saved) return undefined;
        const t = setInterval(() => setNow(clock()), 1000);
        return () => clearInterval(t);
    }, [saved, state, clock]);
    const lost = state.status === 'failed' || state.status === 'stale';
    const words = saveLineWords(state, saved ? Math.max(now, state.at) : now);
    return (
        <span
            role={lost ? 'alert' : 'status'}
            data-save-state={state.status}
            className={cx('inline-flex flex-wrap items-center gap-x-2 text-[12px]', lost ? 'text-risk' : 'text-mute', className)}
        >
            {words}
            {state.status === 'failed' && onRetry && (
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRetry}>Try again</ActionButton>
            )}
            {state.status === 'stale' && onReload && (
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onReload}>Reload</ActionButton>
            )}
        </span>
    );
}

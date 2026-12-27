import React, { type ReactNode } from 'react';
import { ActionButton, Banner } from '../../../../shared/ui';
import { refusalTitle, type QueueState, type Refusal } from './saveQueue';
import { plural } from './structureModel';

/**
 * What the Structure pages say about the saves going out behind them (saveQueue.ts): how many are still on their way,
 * beside the page's own button, and every one that was refused, in words, at the head of the page until it is dismissed
 * or tried again. "All changes saved" is said only once nothing is out and nothing was refused.
 */
export function SaveStatus({ saves }: { saves: Pick<QueueState<never>, 'pending' | 'refusals' | 'saved'> }) {
    const words = saves.pending > 0 ? `Saving ${plural(saves.pending, 'change', 'changes')}…`
        : saves.refusals.some((r) => r.unsure) ? `${plural(saves.refusals.length, 'change', 'changes')} to check`
        : saves.refusals.length > 0 ? `${plural(saves.refusals.length, 'change was', 'changes were')} not saved`
            : saves.saved ? 'All changes saved' : '';
    return (
        <span role="status" className="text-[12px] text-mute tabular-nums" data-testid="save-status">
            {saves.pending > 0 && <i className="fa-solid fa-circle-notch fa-spin mr-1.5 text-[10px]" aria-hidden="true" />}
            {words}
        </span>
    );
}

/** The chart on screen is the last one that could be read: said, with the way to read it again, and nothing typed is lost. */
export function StaleChart({ stale, onRetry, className }: { stale: boolean; onRetry: () => Promise<void>; className?: string }): ReactNode {
    if (!stale) return null;
    return (
        <div className={className} data-testid="chart-stale">
            <Banner
                tone="warn"
                variant="boxed"
                title="Couldn’t refresh"
                action={<ActionButton variant="ghost" size="sm" onClick={() => { void onRetry(); }} className="max-md:min-h-11">Try again</ActionButton>}
            >
                Showing the last loaded data.
            </Banner>
        </div>
    );
}

/** `reopen` puts a refused form back as it was, where the page can. */
export function Refusals({ refusals, onDismiss, reopen, className }: {
    refusals: readonly Refusal[];
    onDismiss: (id: number) => void;
    reopen?: (r: Refusal) => (() => void) | null;
    className?: string;
}): ReactNode {
    if (refusals.length === 0) return null;
    return (
        <div className={className} data-testid="save-refusals">
            <ul className="flex flex-col gap-2">
                {refusals.map((r) => {
                    const open = reopen?.(r) ?? null;
                    return (
                        <li key={r.id}>
                            <Banner
                                tone={r.stale ? 'warn' : 'risk'}
                                variant="boxed"
                                title={r.stale ? r.words : refusalTitle(r)}
                                action={(
                                    <span className="flex flex-wrap items-center gap-2">
                                        {open && <ActionButton variant="ghost" size="sm" onClick={open} className="max-md:min-h-11">Reopen</ActionButton>}
                                        <ActionButton variant="ghost" size="sm" onClick={() => onDismiss(r.id)} aria-label={`Dismiss: ${r.what}`} className="max-md:min-h-11">Dismiss</ActionButton>
                                    </span>
                                )}
                            >
                                {r.stale ? undefined : r.words}
                            </Banner>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

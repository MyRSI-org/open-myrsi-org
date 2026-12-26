import React from 'react';
import { cx } from './cx';
import { useShownAfter } from './useShownAfter';

interface SkeletonProps {
    className?: string;
    /** Draw nothing for this long (SKELETON_DELAY_MS for a wait that may be short). */
    delay?: number;
    /** The sweep's start, so a column of bars travels as one. */
    sweepDelay?: number;
}

/** A span drawn as a block, so a bar may stand inside a line of text or a button as well as a card. */
function Bar({ className, sweepDelay = 0 }: Omit<SkeletonProps, 'delay'>) {
    // A caller's radius replaces the kit's rather than racing it in the stylesheet's order.
    const ownRadius = /(^|\s)rounded(-|\s|$)/.test(className ?? '');
    return (
        <span data-skeleton="" className={cx('relative block overflow-hidden bg-well', !ownRadius && 'rounded-[4px]', className)}>
            <span
                className="absolute inset-y-0 left-0 w-[40%] animate-sweep bg-linear-to-r from-transparent via-ink/7 to-transparent"
                style={sweepDelay ? { animationDelay: `${sweepDelay}ms` } : undefined}
            />
        </span>
    );
}

/** One placeholder bar, sized by its className. Decoration only: the wait it stands in for says Loading. */
export function Skeleton({ className, delay = 0, sweepDelay }: SkeletonProps) {
    const shown = useShownAfter(delay);
    if (!shown) return null;
    return <span aria-hidden="true" className="contents"><Bar className={className} sweepDelay={sweepDelay} /></span>;
}

/** Any `data-*` (a `data-testid` among them) lands on the rows' own element, as on ReadFailed's line. */
type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

/** A ragged index: the rows' widths in turn, so the bars read as lines of text rather than one block. */
const RAGGED = ['w-2/3', 'w-1/2', 'w-5/6'] as const;

/**
 * An index's rows: bars, their sweeps a beat apart. With a `label` it is the wait itself (one `role="status"` named by
 * the label, the bars inside it hidden); without one it is decoration under a wait that says so.
 */
export function SkeletonRows({ rows = 3, className, delay = 0, label, bar = 'h-3', ragged = false, ...data }: {
    rows?: number;
    className?: string;
    delay?: number;
    /** Names the wait ("Loading the vacancies"): the rows become the one status a screen reader hears. */
    label?: string;
    /** The bar's height class. */
    bar?: string;
    /** Widths in turn (two thirds, a half, five sixths) in place of full-width bars. */
    ragged?: boolean;
} & DataAttributes) {
    const shown = useShownAfter(delay);
    if (!shown) return null;
    const bars = Array.from({ length: rows }, (_, i) => (
        <Bar key={i} className={cx(bar, ragged && RAGGED[i % RAGGED.length])} sweepDelay={i * 150} />
    ));
    if (label) {
        return (
            <div role="status" aria-label={label} aria-busy="true" data-skeleton-rows="" className={cx('flex flex-col gap-3', className)} {...data}>
                {bars}
            </div>
        );
    }
    return (
        <div aria-hidden="true" data-skeleton-rows="" className={cx('flex flex-col gap-2.5', className)} {...data}>
            {bars}
        </div>
    );
}

/** A widget's card: the panel, a head bar and its lines. Its height comes from the className or the grid around it. */
export function SkeletonBlock({ lines = 2, className, delay = 0 }: { lines?: number; className?: string; delay?: number }) {
    const shown = useShownAfter(delay);
    if (!shown) return null;
    return (
        <div aria-hidden="true" data-skeleton-block="" className={cx('flex flex-col gap-3 rounded-xl border border-line bg-panel p-4', className)}>
            <Bar className="h-3 w-1/3" />
            {Array.from({ length: lines }, (_, i) => <Bar key={i} className={cx('h-2.5', i === lines - 1 && lines > 1 ? 'w-2/3' : '')} sweepDelay={(i + 1) * 150} />)}
        </div>
    );
}

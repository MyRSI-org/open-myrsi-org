import React from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { Skeleton, SkeletonRows } from '../../../shared/ui/surface/Skeleton';

/**
 * The states a Government read shares with the other v16 modules, drawn as Fleet and Finances draw theirs: a skeleton
 * before the read lands (never a figure, never an empty list), and one line when it could not be read, with Try again
 * (never "nothing here").
 */
function SkeletonBar({ className = '' }: { className?: string }) {
    return <Skeleton className={cx('rounded-md', className)} />;
}

/** `delay` (SKELETON_DELAY_MS for a wait that may be short) draws nothing until it has passed. */
export function BlockSkeleton({ rows = 3, className = '', label = 'Loading', delay = 0 }: { rows?: number; className?: string; label?: string; delay?: number }) {
    return <SkeletonRows rows={rows} label={label} bar="h-4" ragged className={className} delay={delay} />;
}

/** A read that failed: one line, Try again. `words` replaces the line when the server said why in words of its own. */
export function Unavailable({ what, words, onRetry, className = '', ...rest }: {
    what?: string;
    words?: string | null;
    onRetry?: () => void;
    className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'className'>) {
    return <ReadFailed what={what} words={words} onRetry={onRetry} className={cx('py-1', className)} data-gov-unavailable="" {...rest} />;
}

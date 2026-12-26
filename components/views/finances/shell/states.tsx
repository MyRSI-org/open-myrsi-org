import React from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { Skeleton, SkeletonRows } from '../../../shared/ui/surface/Skeleton';

/**
 * The states every treasury block shares; a skeleton before the read lands (never a figure, never a zero), one line
 * when it could not be read (with Try again), and the section head the drawing gives every band (a mono eyebrow, an
 * optional count chip, a link on the right).
 */
export function SkeletonBar({ className = '' }: { className?: string }) {
    return <Skeleton className={cx('rounded-md', className)} />;
}

export function BlockSkeleton({ rows = 3, className = '', label = 'Loading', delay = 0 }: { rows?: number; className?: string; label?: string; delay?: number }) {
    return <SkeletonRows rows={rows} label={label} bar="h-4" ragged delay={delay} className={className} />;
}

/** A block that could not be read: one line, Try again. No figure, no zero, no empty list. */
export function Unavailable({ onRetry, what, className = '' }: { onRetry?: () => Promise<void> | void; what?: string; className?: string }) {
    return <ReadFailed what={what} onRetry={onRetry} className={cx('py-1', className)} data-fin-unavailable="" />;
}


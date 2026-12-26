import React from 'react';
import { Skeleton, SkeletonRows } from '../../../../shared/ui/surface/Skeleton';
import { cx } from '../../../../shared/ui/surface/cx';

/**
 * A console page or block before its read has landed, on the kit's skeleton (the well and its sweep, still under reduced
 * motion). Never a figure, never a zero.
 */
export function SkeletonBar({ className = '' }: { className?: string }) {
    return <Skeleton className={cx('rounded-md', className)} />;
}

/** `label` names the wait (the one status a screen reader hears); `delay` draws nothing for a wait shorter than it. */
export default function ConsoleSkeleton({ rows = 3, className = '', label = 'Loading', delay = 0 }: { rows?: number; className?: string; label?: string; delay?: number }) {
    return <SkeletonRows rows={rows} label={label} bar="h-4" ragged delay={delay} className={className} />;
}

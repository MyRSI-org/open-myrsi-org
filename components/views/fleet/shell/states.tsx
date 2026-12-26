import React from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { Skeleton, SkeletonRows } from '../../../shared/ui/surface/Skeleton';

/**
 * The states every Fleet block shares, drawn as every v16 module draws them: a skeleton before the read lands
 * (never a figure, never a zero), one line when it could not be read (with Try again), and the band head the
 * drawing gives every section (a mono eyebrow, a rule, something on the right).
 */
export function SkeletonBar({ className = '' }: { className?: string }) {
    return <Skeleton className={cx('rounded-md', className)} />;
}

export function BlockSkeleton({ rows = 3, className = '', label = 'Loading' }: { rows?: number; className?: string; label?: string }) {
    return <SkeletonRows rows={rows} label={label} bar="h-4" ragged className={className} />;
}

/** A block that could not be read: one line, Try again. No figure, no zero, no empty list. */
export function Unavailable({ onRetry, what, className = '' }: { onRetry?: () => void; what?: string; className?: string }) {
    return <ReadFailed what={what} onRetry={onRetry} className={cx('py-1', className)} data-fleet-unavailable="" />;
}

/** The catalogue's picture of a model, or a quiet tile with the rocket when it has none (never a broken image). */
export function HullImage({ src, alt, className = '', large = false }: { src: string | null | undefined; alt: string; className?: string; large?: boolean }) {
    const [failed, setFailed] = React.useState(false);
    if (src && !failed) {
        return (
            <span className={cx('relative block overflow-hidden rounded-lg bg-well', className)}>
                <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
                <span aria-hidden="true" className="absolute inset-0 rounded-lg ring-1 ring-inset ring-line" />
            </span>
        );
    }
    return (
        <span role="img" aria-label={alt} className={cx('flex items-center justify-center rounded-lg border border-dashed border-line-strong bg-well text-trace', className)}>
            <i className={cx('fa-solid fa-rocket', large ? 'text-[26px]' : 'text-[13px]')} aria-hidden="true" />
        </span>
    );
}

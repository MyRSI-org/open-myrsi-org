import React from 'react';
import ReadFailed from '../../shared/ui/surface/ReadFailed';
import { SkeletonRows } from '../../shared/ui/surface/Skeleton';

/**
 * The Intelligence screens' states, on the kit's. A read on its way is a skeleton (never "nothing on file"); a read
 * that failed is ONE line with Try again.
 */
export function IntelSkeleton({ rows = 4, label, className = '' }: { rows?: number; label: string; className?: string }) {
    return <SkeletonRows rows={rows} label={label} bar="h-11 rounded-[8px]" className={className} />;
}

/** "Couldn't read the Index." with Try again; `words` replaces the line when the server refused the ask itself. */
export function IntelUnavailable({ what, words, onRetry, className = '', testId }: { what: string; words?: string | null; onRetry?: () => void; className?: string; testId?: string }) {
    return <ReadFailed what={what} words={words} onRetry={onRetry} className={className} data-testid={testId} />;
}

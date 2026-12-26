import React from 'react';
import ReadFailed from '../../../../shared/ui/surface/ReadFailed';
import { cx } from '../../../../shared/ui/surface/cx';

/**
 * A console block that could not be read, on the kit's ReadFailed: no figure, no zero, no empty list; the block says it
 * does not know and offers the read again. `compact` sits inside a card's figure column; the default fills a panel body.
 */
export default function ConsoleUnavailable({ onRetry, compact = false, className = '' }: {
    onRetry: () => Promise<void> | void;
    compact?: boolean;
    className?: string;
}) {
    return <ReadFailed onRetry={onRetry} className={cx(compact ? 'py-1' : 'py-3', className)} data-console-unavailable="" />;
}

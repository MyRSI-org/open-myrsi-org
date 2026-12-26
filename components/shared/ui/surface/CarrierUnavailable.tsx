import React from 'react';
import { cx } from './cx';
import StatusChip from './StatusChip';

export interface CarrierUnavailableProps {
    /** The one sentence: it names the carrier (or MyRSI, for our own failure) and never carries a count. */
    sentence: string;
    className?: string;
    'data-testid'?: string;
}

/**
 * The `Unavailable` chip and one sentence, and nothing else. There is no value slot at all, so no
 * count, no zero and no last-known figure can ride along.
 *
 * It sits beside Freshness in the kit so every voice surface draws it the same way.
 *
 * `role="status"`, unlike the Freshness cell: this is ONE line for a whole column or panel, not a
 * cell repeated per row, so announcing it when the carrier drops is the point. The
 * chip never shrinks and the sentence wraps under it at 360 px.
 */
export default function CarrierUnavailable({ sentence, className = '', 'data-testid': testId }: CarrierUnavailableProps) {
    return (
        <p
            role="status"
            data-testid={testId}
            data-carrier-unavailable=""
            className={cx('flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-[12px] leading-snug text-mute', className)}
        >
            <StatusChip word="Unavailable" size="sm" className="shrink-0" />
            <span className="min-w-0 wrap-break-word">{sentence}</span>
        </p>
    );
}

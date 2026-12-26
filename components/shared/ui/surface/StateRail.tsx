import React from 'react';
import { cx } from './cx';

/**
 * Where a report is, as four segments: a report is never a percentage, so there is no bar to fill and no figure, only four
 * equal steps. The segments up to `reached` are full in the accent; the `reached` one pulses every 1.8 s while the report is
 * still moving; a `settled` report fills all four and nothing moves. Reduce motion stops the pulse (the app's one collapse,
 * index.css), leaving the segment full.
 *
 * The rail never carries the state alone: the words beside it do, and `label` names it for a screen reader.
 */
export interface StateRailProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** The live segment, 1 to 4. */
    reached: 1 | 2 | 3 | 4;
    /** Closed: all four full, no pulse. */
    settled?: boolean;
    /** The rail's accessible name ("With the platform"). */
    label: string;
}

export const STATE_RAIL_SEGMENTS = 4;

export default function StateRail({ reached, settled = false, label, className, ...rest }: StateRailProps) {
    const at = Math.min(STATE_RAIL_SEGMENTS, Math.max(1, Math.round(reached)));
    return (
        <span role="img" aria-label={label} className={cx('flex w-full items-center gap-1', className)} data-state-rail="" {...rest}>
            {Array.from({ length: STATE_RAIL_SEGMENTS }, (_, i) => {
                const n = i + 1;
                const full = settled || n <= at;
                const live = !settled && n === at;
                return (
                    <span
                        key={n}
                        aria-hidden="true"
                        data-segment={full ? (live ? 'live' : 'full') : 'empty'}
                        className={cx('h-[5px] flex-1 rounded-full', full ? 'bg-accent' : 'bg-line', live && 'animate-pulse-rail')}
                    />
                );
            })}
        </span>
    );
}

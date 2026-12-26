import React, { ReactNode } from 'react';
import Dial from './Dial';
import { cx } from './cx';
import { ratedContractsWords, ratingDialState } from './marketplaceMeasure';

/**
 * The RATING DIAL: a trader's mean rating on the kit Dial, never without the number of rated contracts behind it. "A 5.0 from
 * one contract and a 4.8 from thirty-one are different facts." So the dial draws only with a count: the count is a required
 * prop, a mean is drawn only beside a positive whole count, none rated says "No ratings yet" (no ring), and a count the read
 * could not give says "Not counted" (no ring, never a 0). The ring is the mean of 5 in ok green, sweeping once (the kit Dial's
 * DIAL, folded by both reduce rules); the centre is the mean to one decimal; the count is drawn beside it in words ("31 rated
 * contracts"), and the dial's label says both (marketplaceMeasure.ts).
 */
export interface RatingDialProps {
    /** The mean of the ratings, 1 to 5. */
    mean: number | null | undefined;
    /** How many contracts were rated: REQUIRED, so no caller can draw a mean alone. Null or undefined: the read could not say. */
    count: number | null | undefined;
    /** 64 beside a record's head (1i), 28 inline in a row. */
    size?: 28 | 64;
    /** A second line under the count ("Trading since Mar 2025"). */
    detail?: ReactNode;
    className?: string;
}

export default function RatingDial({ mean, count, size = 64, detail, className = '' }: RatingDialProps) {
    const state = ratingDialState(mean, count);
    const words = state.kind === 'rated' ? ratedContractsWords(state.count) : state.kind === 'none' ? 'No ratings yet' : 'Not counted';
    return (
        <div data-rating={state.kind} className={cx('flex min-w-0 items-center', size === 28 ? 'gap-2' : 'gap-3', className)}>
            {state.kind === 'rated' && (
                <Dial
                    value={state.mean}
                    max={5}
                    size={size}
                    tone="ok"
                    label={`Rated ${state.mean.toFixed(1)} of 5 from ${ratedContractsWords(state.count)}`}
                    className="shrink-0"
                >
                    <span className="font-mono text-ok">{state.mean.toFixed(1)}</span>
                </Dial>
            )}
            <div className="min-w-0">
                <p className={cx('truncate', size === 28 ? 'text-[12px] text-mute' : 'text-[13px] font-semibold', state.kind === 'rated' ? (size === 28 ? '' : 'text-ink') : 'text-mute')} aria-hidden={state.kind === 'rated' ? true : undefined}>{words}</p>
                {detail && <p className="mt-1 truncate font-mono text-[10.5px] uppercase tracking-[0.04em] text-dim">{detail}</p>}
            </div>
        </div>
    );
}

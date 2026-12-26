import React from 'react';
import { cx } from './cx';
import { stainReach } from './logisticsMeasure';

export interface AgeStainProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** Days waited or days overdue. */
    days: number;
    className?: string;
}

/**
 * The AGEING STAIN (1o): how long something has waited, as a stain that spreads left to right over an oklab ramp from
 * ok through warn to risk, so the longest waits reach the worst hue. It spreads in once and folds still under reduced
 * motion. The words beside it carry the days, so the stain is decoration to assistive tech.
 */
export default function AgeStain({ days, className = '', style, ...rest }: AgeStainProps) {
    return (
        <span
            aria-hidden="true"
            className={cx('sf-stain block', className)}
            style={{ ...style, '--sf-stain': `${(stainReach(days) * 100).toFixed(1)}%` } as React.CSSProperties}
            {...rest}
        />
    );
}

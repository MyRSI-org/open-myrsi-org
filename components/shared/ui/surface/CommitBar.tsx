import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { wholePercents } from '../../../../lib/money';

/**
 * One bar for a whole that is part free and part promised; solid accent for what is free, the accent hatch for what is
 * already promised. The same reading Logistics uses for stock that exists but is spoken for and Fleet for an uncrewed
 * seat ("this exists but you cannot use it").
 *
 * The bar arrives once (DIAL); the two words under it carry the split, so the bar is decoration (aria-hidden) and the
 * legend is the text. A free part below zero (more promised than held) draws the whole bar hatched; the caller says
 * so in words next to its figure.
 */
export interface CommitBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    /** The free part (e.g. available to spend). Below zero draws as none. */
    free: number;
    /** The promised part (e.g. committed). */
    promised: number;
    /** Legend words, upper-cased by the label. Defaults: AVAILABLE / COMMITTED. */
    freeLabel?: string;
    promisedLabel?: string;
    /** `md` 8px (a hero's bar), `sm` 4px (a row's). */
    size?: 'md' | 'sm';
    /** Off draws the bar alone. */
    legend?: boolean;
    className?: string;
}

export default function CommitBar({
    free, promised, freeLabel = 'Available', promisedLabel = 'Committed', size = 'md', legend = true, className = '', ...rest
}: CommitBarProps) {
    const freePart = Math.max(0, Number.isFinite(free) ? free : 0);
    const promisedPart = Math.max(0, Number.isFinite(promised) ? promised : 0);
    const [freePct, promisedPct] = wholePercents([freePart, promisedPart]);
    const empty = freePart + promisedPart === 0;
    return (
        <div className={cx('min-w-0', className)} data-commit-bar="" {...rest}>
            <div aria-hidden="true" className={cx('flex w-full overflow-hidden rounded-full bg-well', size === 'md' ? 'h-2' : 'h-1')}>
                {!empty && freePart > 0 && (
                    <span className="sf-dial-x h-full bg-linear-to-r from-accent-deep to-accent" style={{ flexGrow: freePart, flexBasis: 0 }} />
                )}
                {!empty && promisedPart > 0 && (
                    <span className="sf-dial-x h-full sf-hatch-commit border-l-2 border-panel" style={{ flexGrow: promisedPart, flexBasis: 0, animationDelay: '120ms' }} />
                )}
            </div>
            {legend && (
                <div className="mt-2 flex items-center justify-between gap-3">
                    <MonoLabel size="xs" tone="faint" data-commit-free="">{`${freeLabel} ${empty ? 0 : freePct}%`}</MonoLabel>
                    <MonoLabel size="xs" tone="faint" data-commit-promised="">{`${promisedLabel} ${empty ? 0 : promisedPct}%`}</MonoLabel>
                </div>
            )}
        </div>
    );
}

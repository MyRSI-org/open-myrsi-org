import React, { ReactNode } from 'react';
import { cx } from './cx';
import { dialArc } from './logisticsMeasure';

export type DialSize = 28 | 64 | 96;
/** `caution` is Intelligence's alone: a verdict dial at Caution wears its threat word's orange (intelMeasure STANDING_HUE). */
export type DialTone = 'ok' | 'warn' | 'risk' | 'info' | 'accent' | 'neutral' | 'caution';

export interface DialProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role'> {
    /** How much of the ring is filled: `value` of `max`. Clamped to the ring; a `max` of 0 or less draws an empty ring. */
    value: number;
    max: number;
    /** 28 (inline, beside a row), 64 (a panel's figure), 96 (a record's band). */
    size?: DialSize;
    tone?: DialTone;
    /**
     * The figure in words, read by a screen reader in place of the ring ("29 of 31 back on time"). The ring is a
     * picture of this sentence; the sentence is the information.
     */
    label: string;
    /** The centre slot: the figure itself ("29/31"), an icon, or nothing. Hidden from assistive tech (the label says it). */
    children?: ReactNode;
    /** 'once': the ring sweeps to its value on first paint (DIAL); 'none': it is drawn at its value. */
    fill?: 'once' | 'none';
    /**
     * A threshold drawn as a needle across the ring, on the same scale as `value` (a verdict's "score 7 of 6"; the ring at
     * 7, the needle at 6, so one point over the line reads at a glance). Decoration: the `label` must say the threshold in
     * words, and the centre should say it too ("7 · HOSTILE · THRESHOLD 6", 1m). Clamped to the ring; absent or not a
     * number draws none, and so does a 28px dial, where a needle reads as a scratch.
     */
    needle?: number;
    className?: string;
}

/** The ring's thickness per size: thin enough to read as a line at 28px, heavy enough to carry a band at 96. */
const RING: Record<DialSize, number> = { 28: 3, 64: 6, 96: 8 };
/** The centre figure's type per size. */
const CENTRE: Record<DialSize, string> = {
    28: 'text-[9px] font-semibold',
    64: 'text-[15px] font-bold tracking-[-0.01em]',
    96: 'text-[22px] font-bold tracking-[-0.02em]',
};

/**
 * The DIAL — one ring for every module that shows a bounded quantity as a circle (the Q-Record's back-on-time count,
 * Fleet's readiness, Academy, Intelligence). The ring is the registered `--sf-arc` conic gradient in
 * styles/surfaces.css: it sweeps once to its value (DIAL, ≤ 1.6s) and folds still under reduced motion. Colour is the
 * caller's status (ok / warn / risk / info; caution for an Intelligence verdict at Caution), the org accent, or neutral;
 * it never carries the figure alone, which is
 * why `label` is required and the centre slot is decoration for sighted readers.
 *
 * It is a `role="img"` with the label.
 */
export default function Dial({
    value, max, size = 64, tone = 'ok', label, children, fill = 'once', needle, className = '', style, ...rest
}: DialProps) {
    const arc = dialArc(value, max);
    const hasNeedle = size >= 64 && typeof needle === 'number' && Number.isFinite(needle) && Number.isFinite(max) && max > 0;
    const vars = { '--sf-dial-arc': `${arc}deg`, '--sf-dial-w': `${RING[size]}px`, width: size, height: size, ...style } as React.CSSProperties;
    return (
        <div
            role="img"
            aria-label={label}
            data-tone={tone}
            data-fill={fill}
            data-size={size}
            className={cx('sf-dial', className)}
            style={vars}
            {...rest}
        >
            {hasNeedle && (
                <span aria-hidden="true" data-dial-needle="" className="sf-dial-needle" style={{ '--sf-needle': `${dialArc(needle, max)}deg` } as React.CSSProperties} />
            )}
            {children != null && (
                <span aria-hidden="true" className={cx('text-ink tabular-nums leading-none text-center', CENTRE[size])}>{children}</span>
            )}
        </div>
    );
}

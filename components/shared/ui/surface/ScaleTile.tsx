import React from 'react';
import { cx } from './cx';
import { scaleTileBox } from './scaleTileMeasure';

export type ScaleTileTone = 'accent' | 'neutral' | 'ok' | 'warn' | 'risk' | 'info';

export interface ScaleTileProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'role'> {
    /** The thing's place on its ladder, 0 = the smallest. Null: not known (a dashed tile of the middle size). */
    step: number | null;
    /** How many steps the ladder has (Fleet's hull sizes: six, vehicle to capital). */
    steps?: number;
    /** The size in words ("Large"): the tile's accessible name. The tile is never the only place the size is said. */
    label: string;
    tone?: ScaleTileTone;
    className?: string;
}

const FILL: Record<ScaleTileTone, string> = {
    accent: 'bg-accent/70 border-accent/40',
    neutral: 'bg-line-strong border-line-strong',
    ok: 'bg-ok/45 border-ok/40',
    warn: 'bg-warn/45 border-warn/40',
    risk: 'bg-risk/35 border-risk/40',
    info: 'bg-info/40 border-info/40',
};

/**
 * A tile whose size IS the thing's size class; a capital hull a wide block, a snub a chip, on one fixed ladder so a
 * column of them reads at a glance. A picture of a word: the size is said in words beside it (and in its name). Colour
 * is status only (`tone`), never a kind. The tile settles in once on first paint (the kit's entrance), folded under
 * reduced motion.
 */
export default function ScaleTile({ step, steps = 6, label, tone = 'neutral', className = '', style, ...rest }: ScaleTileProps) {
    const box = scaleTileBox(step, steps);
    return (
        <span
            role="img"
            aria-label={label}
            data-scale-step={step === null ? 'unknown' : step}
            className={cx('sf-enter inline-block shrink-0 rounded-[3px] border', step === null ? 'border-dashed border-line-strong bg-transparent' : FILL[tone], className)}
            style={{ width: box.w, height: box.h, ...style }}
            {...rest}
        />
    );
}

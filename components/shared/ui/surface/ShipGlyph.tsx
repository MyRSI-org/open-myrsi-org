import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';

/**
 * v16 Fleet at a glance (w6-fleet) — a ship as a small top-down silhouette whose drawn length is its hull size (the
 * glance tree's "Glyph size = hull size"): a static kit part, one path per size, no data and no act. A size not known is
 * a small diamond, never a guess. `empty` draws the outline dashed (a slot waiting for a ship of that size). Hidden from
 * assistive tech unless `label` names it (the words beside it say the size).
 */
export type ShipGlyphSize = 'vehicle' | 'snub' | 'small' | 'medium' | 'large' | 'capital';

interface GlyphShape { w: number; h: number; vb: string; d: string }

const SHAPES: Readonly<Record<ShipGlyphSize | 'unknown', GlyphShape>> = Object.freeze({
    vehicle: { w: 11, h: 8, vb: '0 0 14 10', d: 'M1 2L4 1L10 1L13 3L13 7L10 9L4 9L1 8Z' },
    snub: { w: 13, h: 10, vb: '0 0 16 12', d: 'M1 6L5 3L7 1L9 3L12 5L15 6L12 7L9 9L7 11L5 9Z' },
    small: { w: 20, h: 15, vb: '0 0 24 18', d: 'M1 9L5 7L8 1L11 1L12 7L19 8L23 9L19 10L12 11L11 17L8 17L5 11Z' },
    medium: { w: 34, h: 17, vb: '0 0 40 20', d: 'M1 10L6 6L13 6L16 1L21 1L23 6L33 7L39 10L33 13L23 14L21 19L16 19L13 14L6 14Z' },
    large: { w: 52, h: 21, vb: '0 0 64 26', d: 'M1 13L7 8L18 7L22 3L30 3L33 7L50 7L58 10L63 13L58 16L50 19L33 19L30 23L22 23L18 19L7 18Z' },
    capital: { w: 72, h: 24, vb: '0 0 90 30', d: 'M1 15L9 10L24 9L30 3L44 3L48 9L70 9L82 12L89 15L82 18L70 21L48 21L44 27L30 27L24 21L9 20Z' },
    unknown: { w: 12, h: 12, vb: '0 0 12 12', d: 'M6 1L11 6L6 11L1 6Z' },
});

export interface ShipGlyphProps extends Omit<React.SVGAttributes<SVGSVGElement>, 'children'> {
    size: ShipGlyphSize | null;
    /** An empty slot: the outline, dashed. */
    empty?: boolean;
    /** Names the glyph for assistive tech (role img); omitted, it is hidden (the words beside it say it). */
    label?: string;
}

const GLYPH_SIZES: readonly ShipGlyphSize[] = ['vehicle', 'snub', 'small', 'medium', 'large', 'capital'];
const GLYPH_WORDS: Readonly<Record<ShipGlyphSize, string>> = Object.freeze({
    vehicle: 'Vehicle', snub: 'Snub', small: 'Small', medium: 'Medium', large: 'Large', capital: 'Capital',
});

/** The key: "Glyph size = hull size", each size given (smallest first; every size when none is given) as a named glyph. */
export function ShipGlyphLegend({ sizes = GLYPH_SIZES, className }: { sizes?: readonly ShipGlyphSize[]; className?: string }) {
    const shown = GLYPH_SIZES.filter((s) => sizes.includes(s));
    if (shown.length === 0) return null;
    return (
        <span className={cx('flex flex-wrap items-end gap-x-2 gap-y-1', className)} data-glyph-legend="">
            <MonoLabel as="span" size="xs" tone="faint">Glyph size = hull size</MonoLabel>
            <span className="flex items-end gap-1.5 text-mute">{shown.map((s) => <ShipGlyph key={s} size={s} label={GLYPH_WORDS[s]} />)}</span>
        </span>
    );
}

export default function ShipGlyph({ size, empty = false, label, className, ...rest }: ShipGlyphProps) {
    const s = SHAPES[size ?? 'unknown'];
    const named = typeof label === 'string' && label.length > 0;
    return (
        <svg width={s.w} height={s.h} viewBox={s.vb} focusable="false" className={cx('sf-ship-glyph inline-block shrink-0', className)}
            {...(named ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
            data-ship-glyph={size ?? 'unknown'} data-glyph-empty={empty ? 'true' : undefined} {...rest}>
            {empty
                ? <path d={s.d} fill="none" stroke="currentColor" strokeWidth={1.2} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                : <path d={s.d} fill="currentColor" />}
        </svg>
    );
}

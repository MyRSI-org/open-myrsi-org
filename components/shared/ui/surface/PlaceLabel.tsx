import React from 'react';
import { cx } from './cx';
import { pathStops, placeLine } from './logisticsMeasure';

export interface PlaceLabelProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    /** The org's own name for its part of the place ("Main Hangar", "Bay 3"). */
    name: string;
    /** The catalogue path the place is pinned to ("Stanton > Crusader > Yela > Grim HEX"); null or absent when unpinned. */
    path?: string | null;
    /**
     * 'stacked': the path small and mono above (its last stop dropped, it leads the line below), the name below
     * ("Stanton > Crusader > Yela" over "Grim HEX · Bay 3"). 'inline': one line, "Area18 · Main Hangar".
     */
    variant?: 'stacked' | 'inline';
    /** Truncate to one line each (lists). */
    truncate?: boolean;
    className?: string;
}

/**
 * PATH OVER LABEL — a place, the same everywhere it appears in any module (1o): the canonical catalogue path small
 * and mono above, the org's own name for its part of it below. An unpinned place is the org's name alone; it is not
 * broken, it is not on the map yet. The full path rides as the title for a reader who wants every stop.
 */
export default function PlaceLabel({ name, path, variant = 'stacked', truncate = true, className = '', ...rest }: PlaceLabelProps) {
    const stops = pathStops(path);
    const line = placeLine(name, path);
    const fullTitle = stops.length > 0 ? `${stops.join(' > ')} · ${name}` : name;
    if (variant === 'inline') {
        return (
            <span title={fullTitle} className={cx('min-w-0', truncate && 'truncate', className)} {...rest}>{line}</span>
        );
    }
    const above = stops.slice(0, -1);
    return (
        <span title={fullTitle} className={cx('flex flex-col min-w-0', className)} {...rest}>
            {above.length > 0 && (
                <span className={cx('font-mono text-[10.5px] tracking-[0.02em] text-dim', truncate && 'truncate')}>
                    {above.join(' > ')}
                </span>
            )}
            <span className={cx('text-[13.5px] font-semibold text-ink', truncate && 'truncate')}>{line}</span>
        </span>
    );
}

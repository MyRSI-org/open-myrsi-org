import React from 'react';
import { cx } from './cx';
import { readersWords } from './peopleOpsMeasure';

/**
 * The SEAL BAND: a sealed case wears a moving hazard band, unmistakable in a register of otherwise identical rows. It is
 * SEAL's tape in the risk hue (`.sf-seal`, styles/surfaces.css, registered beside the ban wall's tape): with that tape,
 * the only moving thing in People Ops, and both reduce rules (the device's and the member's own Reduce motion) stop it.
 * The band is decoration; the words carry the meaning ("Sealed case", and how many people the access list holds), so a
 * reader never depends on the stripes.
 *
 * It says only that a case is sealed and how many may open it: never the subject, never who they are (a withheld row is
 * the kit's Withheld, which the server sends without the content).
 *
 * `card` (default): the band over a panel saying "Sealed case · 3 people" (1m). `edge`: the strip alone, across the top
 * of a sealed row whose access column already says Sealed in words.
 */
export interface SealBandProps {
    /** How many people the case's access list holds; null or absent when it is not counted (then no count is claimed). */
    readers?: number | null;
    variant?: 'card' | 'edge';
    className?: string;
}

export default function SealBand({ readers = null, variant = 'card', className = '' }: SealBandProps) {
    if (variant === 'edge') {
        return <span aria-hidden="true" data-seal-band="edge" className={cx('sf-seal block h-1 w-full', className)} />;
    }
    const n = typeof readers === 'number' && Number.isFinite(readers) && readers >= 0 ? Math.floor(readers) : null;
    return (
        <div data-seal-band="card" className={cx('min-w-0 overflow-hidden rounded-[10px] border border-risk/40 bg-panel', className)}>
            <div aria-hidden="true" data-seal-tape="" className="sf-seal h-3" />
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3.5 py-2.5 text-[13px] font-semibold text-ink">
                <i className="fa-solid fa-lock text-[11px] text-risk" aria-hidden="true" />
                <span>Sealed case</span>
                {n !== null && <span className="font-normal text-ink-2" data-seal-readers={n}>{`· ${readersWords(n)}`}</span>}
            </p>
        </div>
    );
}

import React from 'react';
import AwardIcon from '../../../common/AwardIcon';
import { cx } from './cx';
import { ribbonStripes } from './ribbon';

/**
 * v16 — the ribbon rack (Personnel pass [#1q] "the ribbon rack: earned things, shown as objects"). Every award the
 * caller passes is one ribbon, in the order given (the record passes newest first, and the newest wears the accent
 * outline). A ribbon is drawn in CSS from the award's NAME, so the same award is the same ribbon on every record and
 * no catalogue colour is needed; when the catalogue has an image or an icon it rides on the ribbon as its device.
 *
 * The rack draws only what it is handed: it never adds, groups or hides an award. Each ribbon names its award to
 * assistive tech (and on hover through `title`); the stripes are decoration and never carry meaning alone.
 */
export interface RibbonItem {
    /** Stable key (an award can be held twice, so the caller makes it unique). */
    key: string;
    name: string;
    imageUrl?: string | null;
    icon?: string | null;
}

export type RibbonSize = 'sm' | 'md';

export interface RibbonRackProps {
    items: readonly RibbonItem[];
    /** The list's accessible name. */
    label?: string;
    size?: RibbonSize;
    /** Outline the first ribbon as the latest (the record passes newest first). Default true. */
    markLatest?: boolean;
    className?: string;
}

const SIZE: Readonly<Record<RibbonSize, { box: string; device: string; icon: string }>> = {
    sm: { box: 'h-3.5 w-10', device: 'size-3', icon: 'text-[7px]' },
    md: { box: 'h-5 w-14', device: 'size-4', icon: 'text-[9px]' },
};

/** One ribbon, decoration only (the rack or the caller names the award). */
export function Ribbon({ name, imageUrl, icon, size = 'md', latest = false, className = '' }: Omit<RibbonItem, 'key'> & { size?: RibbonSize; latest?: boolean; className?: string }) {
    const s = SIZE[size];
    const hasDevice = !!imageUrl || !!icon;
    return (
        <span
            aria-hidden="true"
            data-ribbon=""
            className={cx(
                'relative inline-flex shrink-0 items-stretch justify-center overflow-hidden rounded-[3px]',
                'shadow-sm ring-1 ring-inset ring-ground/40',
                latest ? 'outline-solid outline-1 outline-offset-2 outline-accent-line' : '',
                s.box,
                className,
            )}
        >
            {/* The weave: one token-coloured stripe per band of the pattern. */}
            {ribbonStripes(name).map((stripe, i) => (
                // Stripes repeat a hue by design (the pattern is symmetric), so the position is the identity.
                // eslint-disable-next-line @eslint-react/no-array-index-key -- a fixed seven-band pattern, never reordered
                <span key={`band-${i}`} className={cx('h-full shrink-0', stripe.hue)} style={{ width: `${stripe.width}%` }} />
            ))}
            {/* The sheen: light catches the top of the weave and its foot is in shade, on either ground (the sheen and shade
                tokens: the ink and the ground on dark, white and a navy on light, where those two would light it from below). */}
            <span data-ribbon-sheen="" className="pointer-events-none absolute inset-0 bg-linear-to-b from-sheen/30 via-shade/10 to-shade/55" />
            {hasDevice && (
                <span className={cx('absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center rounded-full bg-ground/75 text-warn ring-1 ring-warn/60', s.device)}>
                    <AwardIcon imageUrl={imageUrl} icon={icon} fallbackIcon="fa-solid fa-star" className={cx('max-h-full max-w-full', s.icon)} alt="" />
                </span>
            )}
        </span>
    );
}

/** The rack: one ribbon per award handed in, wrapping in rows like a uniform's rack. */
export default function RibbonRack({ items, label = 'Ribbon rack', size = 'md', markLatest = true, className = '' }: RibbonRackProps) {
    if (items.length === 0) return null;
    return (
        <ul aria-label={label} className={cx('flex flex-wrap gap-1.5', className)} data-ribbon-rack="">
            {items.map((item, i) => (
                <li
                    key={item.key}
                    title={item.name}
                    data-ribbon-item=""
                    className="animate-rise transition-transform duration-(--dur-fast) ease-(--ease-standard) hover:-translate-y-0.5 hover:scale-[1.06]"
                    style={{ animationDelay: `${Math.min(i, 12) * 40}ms` }}
                >
                    <span className="sr-only">{item.name}</span>
                    <Ribbon name={item.name} imageUrl={item.imageUrl} icon={item.icon} size={size} latest={markLatest && i === 0} />
                </li>
            ))}
        </ul>
    );
}

import React, { ReactNode, useState } from 'react';
import { sanitizeImageUrlOrLocalPath } from '../../../../lib/imageUrl';
import { cx } from './cx';
import { IMAGE_RIM } from './imageRim';

/**
 * A rank's insignia, drawn the same way wherever a rank shows its image: the org's own upload whole (never cropped, never
 * stretched) in a slot of a fixed size, wider than it is tall so a bar of stars keeps some height. The slot is held before
 * the image lands, so nothing moves. An address the server would not store, or one that will not load, draws the
 * `fallback` in the same slot, or nothing without one: never the browser's broken-image mark.
 *
 * It sits beside the rank's name, which says it, so it is silent; `label` names it where it stands alone.
 */
export type RankInsigniaSize = 'xs' | 'sm' | 'md' | 'lg';

/** Heights 18, 22, 28 and 40: the avatar menu; a row; a card, the ladder and the record's header; the open rank. */
const SLOT: Record<RankInsigniaSize, string> = {
    xs: 'h-[18px] w-6',
    sm: 'h-[22px] w-7',
    md: 'h-7 w-10',
    lg: 'h-10 w-14',
};

export interface RankInsigniaProps {
    /** `rank.iconUrl` as it was read. */
    src: string | null | undefined;
    size: RankInsigniaSize;
    /** Drawn in the slot when there is no image to draw. Absent: nothing is drawn and no slot is held. */
    fallback?: ReactNode;
    /** The accessible name, only where no rank name stands beside it. */
    label?: string;
    /** `start` where it leads a line of text, so the art begins at the text's edge; centred in its slot otherwise. */
    align?: 'center' | 'start';
    className?: string;
}

export default function RankInsignia({ src, size, fallback, label, align = 'center', className }: RankInsigniaProps) {
    const safe = sanitizeImageUrlOrLocalPath(src);
    // Held per address, so a new upload is tried afresh.
    const [failed, setFailed] = useState<string | null>(null);
    const shown = safe !== null && safe !== failed ? safe : null;
    if (shown === null && !fallback) return null;
    return (
        <span
            data-rank-insignia={shown !== null ? 'image' : 'none'}
            aria-hidden={label === undefined ? true : undefined}
            className={cx('inline-flex shrink-0 items-center', align === 'start' ? 'justify-start' : 'justify-center', SLOT[size], className)}
        >
            {shown !== null
                ? <img src={shown} alt={label ?? ''} referrerPolicy="no-referrer" className={cx('size-full object-contain', align === 'start' && 'object-left', IMAGE_RIM)} onError={() => setFailed(shown)} />
                : fallback}
        </span>
    );
}

/**
 * A rank in a column of its own: its insignia, then its name. The name comes first. A column too narrow for the usual rank
 * draws no insignia at all, and where one long name leaves it no room the line wraps: the name takes the one line in view and
 * the insignia is out of sight above it. An image never cuts a name.
 */
export function RankCell({ rank, className }: { rank: { name: string; iconUrl?: string | null }; className?: string }) {
    return (
        <span data-rank-cell="" className={cx('@container/rank block min-w-0', className)}>
            {/* The text's own line and 3px each side: room for the insignia, and level with the plain text of the next column. */}
            <span className="flex h-lh flex-wrap content-end items-center gap-x-2 gap-y-1 overflow-y-clip leading-[calc(1lh+6px)]">
                <RankInsignia src={rank.iconUrl} size="sm" align="start" className="@max-[7rem]/rank:hidden" />
                <span className="min-w-0 max-w-full truncate">{rank.name}</span>
            </span>
        </span>
    );
}

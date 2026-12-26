import React, { useState } from 'react';
import { sanitizeImageUrl } from '../../../../lib/imageUrl';
import { cx } from '../../../shared/ui/surface/cx';
import { orgInitials } from './orgInitials';

/**
 * An org's logo and banner, drawn the same way everywhere in Alliances (no broken image). An image is drawn only when its
 * address is safe (`sanitizeImageUrl`, so an empty, null or rejected one never reaches an <img>) and has not failed to
 * load here; otherwise the house fallback: the org's initials on the brand tile, a plain band for the banner. A load that
 * fails swaps to the fallback at once (onError) and stays swapped for that address.
 */

/** The address to draw, or null for the fallback: unsafe, empty, or failed to load on this screen. */
function useShownImage(raw: string | null | undefined): { src: string | null; failed: () => void } {
    const safe = sanitizeImageUrl(raw);
    const [failedSrc, setFailedSrc] = useState<string | null>(null);
    return { src: safe !== null && safe !== failedSrc ? safe : null, failed: () => setFailedSrc(safe) };
}

/** The org's logo on its tile, else its initials on the brand tile. Size, corner and type come from the caller. */
export function OrgLogo({ name, src, className, initialsClassName }: {
    name: string;
    src: string | null | undefined;
    /** The tile's size and corner, e.g. `size-11 rounded-[10px]`. */
    className?: string;
    /** The initials' type size. */
    initialsClassName?: string;
}) {
    const shown = useShownImage(src);
    return (
        <span
            aria-hidden="true"
            data-org-logo={shown.src !== null ? 'image' : 'initials'}
            className={cx('flex shrink-0 items-center justify-center overflow-hidden border', shown.src !== null ? 'border-line-strong bg-well' : 'border-accent-line bg-accent-soft', className)}
        >
            {shown.src !== null
                ? <img src={shown.src} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" onError={shown.failed} />
                : <span className={cx('select-none font-semibold leading-none tracking-[0.02em] text-accent', initialsClassName)}>{orgInitials(name)}</span>}
        </span>
    );
}

/**
 * The org's banner across the top of its card, else the plain band. `fixed` keeps the box whatever the org supplied (the
 * Directory's cards one size): no image, or one that fails, is the token ground at the same height, never a thinner band
 * and never a broken image.
 */
export function OrgBanner({ src, className, fixed = false }: {
    src: string | null | undefined;
    /** The banner's height while an image is drawn (and, `fixed`, always), e.g. `h-14`. */
    className?: string;
    fixed?: boolean;
}) {
    const shown = useShownImage(src);
    if (shown.src === null && fixed) {
        return <div aria-hidden="true" data-org-banner="placeholder" className={cx('shrink-0 border-b border-accent-line bg-linear-to-r from-accent-soft to-well', className)} />;
    }
    if (shown.src === null) return <div aria-hidden="true" data-org-banner="band" className="h-[3px] shrink-0 bg-accent/60" />;
    return (
        <div aria-hidden="true" data-org-banner="image" className={cx('shrink-0 bg-well', className)}>
            <img src={shown.src} alt="" className="size-full object-cover opacity-80" loading="lazy" referrerPolicy="no-referrer" onError={shown.failed} />
        </div>
    );
}

import React from 'react';
import { cx } from '../shared/ui/surface/cx';
import { orgInitials, type OrgChrome } from './orgChromeModel';

/** Signature touch 02 — the org in the chrome: its mark and its banner, for the sidebar's brand row and the phone top bar (orgChromeModel.ts). */

/**
 * The org's mark: its icon, else its initials on a plate. Decoration: the name beside it says who. `arrival` (the sidebar's
 * brand row alone): where the cold boot's splash hands its mark over (signature touch 03, components/shared/BootSplash.tsx).
 */
export function OrgMark({ org, className, arrival = false }: { org: OrgChrome; className?: string; arrival?: boolean }) {
    const at = arrival ? { 'data-arrival-mark': '' } : undefined;
    if (org.iconUrl) return <img src={org.iconUrl} alt="" data-testid="org-mark" {...at} className={cx('shrink-0 object-contain', className)} />;
    return (
        <span aria-hidden="true" data-testid="org-mark" {...at} className={cx('inline-flex shrink-0 items-center justify-center rounded-lg border border-line-strong bg-panel text-[15px] font-bold text-accent', className)}>
            {orgInitials(org.name)}
        </span>
    );
}

/** The banner behind a chrome row: the picture, and a wash in the chrome so the words over it always read. */
export function OrgBanner({ src, wash, testId }: { src: string; wash: string; testId: string }) {
    return (
        <>
            <img src={src} alt="" aria-hidden="true" data-testid={testId} className="pointer-events-none absolute inset-0 -z-10 size-full object-cover" />
            <span aria-hidden="true" className={cx('pointer-events-none absolute inset-0 -z-10', wash)} />
        </>
    );
}

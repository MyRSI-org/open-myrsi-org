import React, { useState } from 'react';
import { Banner, MonoLabel, Segmented, SkeletonRows, StatusChip } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import DoorShell from '../../../public/DoorShell';
import type { DoorProjection } from './useDoorProjection';

/**
 * The preview is THE VISITOR PROJECTION, read once by the editor (useDoorProjection.ts): the
 * server's `getPublicPageData(slug, { preview: true })` over `GET /api/query?target=public-preview`,
 * drawn by the same DoorShell the door wears, read-only. Nothing here is assembled from the form: an
 * unsaved edit is not in the preview (each card's footer counts its own). So what an admin sees is
 * provably what leaves the server — the withholding is the app's own. No line under the frame.
 *
 * The projection is drawn as PUBLISHED whatever the switch says (the canvas: DRAFT — NOBODY CAN
 * SEE THIS over a full page): in a preview the server's `enabled` reads true — the page AS
 * PUBLISHED — and the chip row above the frame carries the real state. The PREVIEW · WHAT A
 * VISITOR SEES strip is the shell's own (it draws it whenever `preview`, so the frame describes
 * itself); the tab draws nothing over it. The slug rides along for the shell's lazy public
 * reads (services, testimonials), which answer once the page is on.
 *
 * The 390PX frame is a real width switch: the shell lays out by container query, so inside
 * `max-w-[390px]` it reflows to the phone page rather than the desktop page crushed.
 */

/** The tenant's slug, the way the door itself reads it: the first label of the host. */
const slugFromHost = (): string => {
    if (typeof window === 'undefined') return '';
    return window.location.hostname.split('.')[0] || '';
};

type Width = 'desktop' | 'phone';

const WIDTHS = [
    { value: 'desktop', label: 'Desktop' },
    { value: 'phone', label: '390px' },
] as const;

interface DoorPreviewProps {
    /** The projection the editor holds (`useDoorProjection`): drawn here, never read here. */
    projection: DoorProjection;
    /** The server's own page switch — the strip's state, never the form's. */
    enabled: boolean;
}

export default function DoorPreview({ projection, enabled }: DoorPreviewProps) {
    const { payload, status } = projection;
    const [width, setWidth] = useState<Width>('desktop');
    const [slug] = useState(slugFromHost);

    return (
        <section aria-label="Preview" className="flex flex-col gap-3 min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
                <span className="inline-flex items-center gap-2">
                    <StatusChip word={enabled ? 'Live' : 'Draft'} dot live={enabled} size="sm" />
                    {!enabled && <MonoLabel size="xs" tone="warn">Nobody can see this</MonoLabel>}
                </span>
                <div className="flex-1 min-w-[10px]" />
                <Segmented size="sm" label="Preview width" options={WIDTHS} value={width} onChange={(v) => setWidth(v === 'phone' ? 'phone' : 'desktop')} />
            </div>

            {status === 'loading' && (
                <SkeletonRows rows={1} bar="h-72 rounded-[12px]" label="Fetching the visitor projection" delay={SKELETON_DELAY_MS} />
            )}
            {status === 'failed' && (
                <Banner tone="warn" title="The preview could not be fetched.">Reload to try again.</Banner>
            )}
            {status === 'none' && (
                <Banner tone="info" title="Nothing to project yet." />
            )}
            {status === 'ready' && payload && (
                <div
                    data-testid="door-preview-frame"
                    data-width={width}
                    className={cx('border border-line rounded-[12px] overflow-hidden bg-ground w-full', width === 'phone' && 'max-w-[390px] mx-auto')}
                >
                    <DoorShell payload={payload} slug={slug} preview />
                </div>
            )}
        </section>
    );
}

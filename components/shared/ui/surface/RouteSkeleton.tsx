import React from 'react';
import { useChunkPending } from '../../../../lib/chunkPending';
import { Skeleton, SkeletonRows } from './Skeleton';
import { SKELETON_DELAY_MS, useShownAfter } from './useShownAfter';

/**
 * The chrome stays and only the content waits. Nothing for SKELETON_DELAY_MS, then a bar shaped like the ModuleHeader (glyph
 * and title) over three rows. One status for assistive tech, "Loading"; the bars are decoration.
 */
export default function RouteSkeleton() {
    const shown = useShownAfter(SKELETON_DELAY_MS);
    if (!shown) return null;
    return (
        <div role="status" aria-label="Loading" data-route-skeleton="" className="flex flex-col">
            <div aria-hidden="true" className="flex items-center gap-3 border-b border-line-2 bg-chrome px-4 py-3.5 md:gap-3.5 md:px-8 md:py-[18px]">
                <Skeleton className="size-8 rounded-[10px] md:size-9" />
                <Skeleton className="h-4 w-40 md:h-5" />
            </div>
            <SkeletonRows className="px-4 py-5 md:px-8" />
        </div>
    );
}

/**
 * The working signal while any drawn place waits on its code (lib/chunkPending.ts). Nothing for SKELETON_DELAY_MS. It lays
 * nothing out (a zero-height layer), so it never moves the page.
 */
export function RouteLoadingBar() {
    const pending = useChunkPending();
    return pending ? <PendingBar /> : null;
}

function PendingBar() {
    const shown = useShownAfter(SKELETON_DELAY_MS);
    return (
        <div aria-hidden="true" data-route-pending="" className="pointer-events-none relative h-0 shrink-0">
            {shown && (
                <div className="absolute inset-x-0 top-0 z-dropdown h-[2px] overflow-hidden">
                    <div data-route-pending-sweep="" className="h-full w-[40%] animate-sweep bg-accent" />
                </div>
            )}
        </div>
    );
}

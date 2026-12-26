import React from 'react';
import { Skeleton, SkeletonBlock } from '../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS, useShownAfter } from '../shared/ui/surface/useShownAfter';

/**
 * The shell's first wait after the cold boot. The sidebar and the header are in the dashboard's own code, so they paint with the
 * boot's answer and are never drawn twice; what can still be on its way is Home's code. While it is, the padded main holds
 * Home's archetype: nothing for SKELETON_DELAY_MS, then the figure strip and the widget grid, each block the size the page lands
 * in, so Home rises once into the same place.
 */
export default function TenantShellSkeleton() {
    const shown = useShownAfter(SKELETON_DELAY_MS);
    if (!shown) return null;
    return (
        <div role="status" aria-label="Loading" data-shell-skeleton="" className="flex flex-col gap-6">
            <div aria-hidden="true" className="flex flex-col gap-2">
                <Skeleton className="h-6 w-56 max-w-full" />
                <Skeleton className="h-3 w-80 max-w-full" />
            </div>
            <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {Array.from({ length: 4 }, (_, i) => <SkeletonBlock key={i} lines={1} className="h-24" />)}
            </div>
            <div aria-hidden="true" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <SkeletonBlock lines={4} className="h-64 lg:col-span-2" />
                <SkeletonBlock lines={3} className="h-64" />
                <SkeletonBlock lines={3} className="h-48" />
                <SkeletonBlock lines={3} className="h-48 lg:col-span-2" />
            </div>
        </div>
    );
}

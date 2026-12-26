import React from 'react';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * A group's body that folds by animating its height (grid rows 0fr ↔ 1fr): the rows stay mounted, inert and hidden
 * from the reader while folded. Reduced motion (the device's or the app's) folds it at once (index.css). The command
 * groups (groups/GroupsReading.tsx) fold their branches with it.
 */
export function Fold({ open, id, children }: { open: boolean; id: string; children: React.ReactNode }) {
    return (
        <div id={id} className={cx('grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,visibility] duration-200 ease-out', open ? 'grid-rows-[1fr] visible' : 'grid-rows-[0fr] invisible')} inert={!open} aria-hidden={!open || undefined} data-open={open}>
            <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
        </div>
    );
}

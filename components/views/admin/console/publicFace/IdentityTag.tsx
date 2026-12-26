import React from 'react';
import { cx } from '../../../../shared/ui/surface/cx';

/**
 * The small "Identity" tag on a part of an audience's preview that comes from Branding › Identity: pressing it opens
 * Identity. Drawn only for a viewer who may open Identity (the caller's gate).
 */
export default function IdentityTag({ onOpen, className }: { onOpen: () => void; className?: string }) {
    return (
        <button
            type="button"
            onClick={onOpen}
            className={cx('inline-flex h-6 items-center gap-1.5 rounded-full bg-accent-soft px-2.5 text-[11px] font-semibold text-accent hover:underline max-md:min-h-11', className)}
            data-testid="identity-tag"
        >
            <i className="fa-solid fa-signature text-[10px]" aria-hidden="true" />
            Identity
        </button>
    );
}

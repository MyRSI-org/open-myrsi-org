import React from 'react';
import { cx } from './cx';

/**
 * The mark of a region drawing its last answer while its read is out (lib/readMemory.ts): the Pager's spinner (a still glyph
 * under reduced motion) and the word, in the head the region already has. The region itself carries `aria-busy`. A list says
 * it in its FilterBar's count line and its Pager (`refreshing` on both).
 */
export default function Refreshing({ className = '' }: { className?: string }) {
    return (
        <span data-refreshing="" className={cx('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute', className)}>
            <i className="fa-solid fa-circle-notch fa-spin text-[10px]" aria-hidden="true" />
            Refreshing
        </span>
    );
}

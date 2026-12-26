import React, { useState } from 'react';
import { Popover } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { QmIssuance } from '../../../types';
import { issuanceItem } from '../logistics/logisticsModel';
import type { QmActions } from './QuartermasterView';

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

/**
 * The ⋯ on a line of kit out (qm:manage): Write off, the rarer and heavier act, kept behind the menu wherever Record
 * return is the row's act (the queue's On issue and Chasing, a member's Q-Record).
 */
export default function KitMenu({ issuance: i, actions }: { issuance: QmIssuance; actions: Pick<QmActions, 'writeOff'> }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            role="menu"
            label="Kit actions"
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={`More for ${issuanceItem(i)}`} className="inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            <button type="button" role="menuitem" className={cx(ITEM, 'text-risk hover:text-risk')} onClick={() => { setOpen(false); actions.writeOff(i); }}>
                <i aria-hidden="true" className="fa-solid fa-file-circle-xmark w-3.5 text-[11px]" />Write off
            </button>
        </Popover>
    );
}

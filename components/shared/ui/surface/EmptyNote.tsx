import React, { type ReactNode } from 'react';
import { cx } from './cx';
import EmptyDrawing from './EmptyDrawing';
import type { EmptyDrawingName } from './emptyDrawings';

/**
 * A block in place of a list or a panel's rows (`block`), a quiet line in a run of rows (`line`), or a drawing beside its
 * words inside a card that is already there (`row`, Home's Needs you).
 */
export type EmptyNoteDensity = 'block' | 'line' | 'row';

export interface EmptyNoteProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    /** The one sentence: what is empty, said plainly ("No transfers yet."). */
    words: ReactNode;
    /** `block` and `row`: a second, quieter line saying what brings the first one. */
    detail?: ReactNode;
    /** `block` only: a Font Awesome glyph name ("fa-inbox"). A `drawing` takes its place. */
    icon?: string;
    /** `block` and `row`: the small line drawing for this kind of place (signature touch 06). */
    drawing?: EmptyDrawingName;
    /**
     * `block` and `row`: what comes next, from what the page already holds ("Next up: Operation Lantern at 21:00."), its
     * link the caller's. Left out when the page holds nothing to say: never a read of its own.
     */
    next?: ReactNode;
    /** What brings the first one, where the viewer may do it (hidden otherwise, never greyed). */
    action?: ReactNode;
    density?: EmptyNoteDensity;
}

/**
 * A list or a panel the read DID answer with nothing in it. Only an answered read may draw it: a read that failed is
 * `ReadFailed`, and a read on its way a skeleton (never a confident empty for "could not tell"). Signature touch 06: a
 * place may carry its small line drawing and a next-up line, so an empty page still says where to go.
 */
export default function EmptyNote({ words, detail, icon, drawing, next, action, density = 'block', className, ...rest }: EmptyNoteProps) {
    if (density === 'line') {
        return (
            <div data-empty-note="line" className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-[12.5px] leading-[1.45] text-mute', className)} {...rest}>
                <span className="min-w-0">{words}</span>
                {action}
            </div>
        );
    }
    const nextLine = next != null && <p data-empty-next="" className="m-0 text-[12px] leading-[18px] text-ink-2">{next}</p>;
    if (density === 'row') {
        return (
            <div data-empty-note="row" className={cx('flex items-center gap-4 text-left', className)} {...rest}>
                {drawing ? <EmptyDrawing name={drawing} className="flex-none" /> : icon && <i className={cx('fa-solid flex-none text-[22px] text-dim', icon)} aria-hidden="true" />}
                <div className="flex min-w-0 flex-col gap-0.5">
                    <p className="m-0 text-[15px] font-semibold leading-[22px] text-ink">{words}</p>
                    {detail != null && <p className="m-0 text-[12.5px] text-mute">{detail}</p>}
                    {nextLine}
                    {action != null && <div className="mt-2 flex">{action}</div>}
                </div>
            </div>
        );
    }
    return (
        <div data-empty-note="block" className={cx('px-6 py-8 text-center', className)} {...rest}>
            {drawing ? (
                <EmptyDrawing name={drawing} className="mx-auto mb-3 block" />
            ) : icon && <i className={cx('fa-solid mb-3 text-[22px] text-dim', icon)} aria-hidden="true" />}
            <p className="m-0 text-[13.5px] font-semibold text-ink">{words}</p>
            {detail != null && <p className="mx-auto mb-0 mt-1 max-w-md text-[12.5px] text-mute">{detail}</p>}
            {nextLine && <div className="mt-1">{nextLine}</div>}
            {action != null && <div className="mt-4 flex justify-center">{action}</div>}
        </div>
    );
}

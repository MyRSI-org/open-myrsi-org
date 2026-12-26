import React, { ReactNode } from 'react';
import { cx } from './cx';
import AgeStain from './AgeStain';

export type QueueTone = 'warn' | 'risk' | 'accent' | 'info' | 'neutral';

export interface QueueRowProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'title'> {
    /** What waits. Null is "could not tell": the tile shows no figure and the row says Unavailable. */
    count: number | null;
    /** "Kit requests". */
    title: ReactNode;
    /** One line under the title: "Oldest waiting 2 days · M. Sovik ×2". */
    meta?: ReactNode;
    /** The meta line's hue: a fact (mute) or a nudge (warn / risk). */
    metaTone?: 'mute' | 'warn' | 'risk';
    /** The tile's hue while something waits. A zero is always quiet. */
    tone?: QueueTone;
    /** The queue that needs the viewer first: its tile is drawn in the tone and the row is lifted. */
    hot?: boolean;
    /** The read stopped at its cap: the tile says "500+" and the row's name says "at least". */
    capped?: boolean;
    /** Days the oldest item has waited: the ageing stain under the meta line (1o). Null or absent draws none. */
    age?: number | null;
    className?: string;
}

const TILE: Record<QueueTone, string> = {
    warn: 'text-warn border-warn/45',
    risk: 'text-risk border-risk/45',
    accent: 'text-accent border-accent-line',
    info: 'text-info border-info/45',
    neutral: 'text-ink border-line-strong',
};
const HOT_TILE: Record<QueueTone, string> = {
    warn: 'text-warn border-warn bg-warn/10',
    risk: 'text-risk border-risk bg-risk/10',
    accent: 'text-accent border-accent bg-accent-soft',
    info: 'text-info border-info bg-info/10',
    neutral: 'text-ink border-line-strong bg-well',
};
const META: Record<'mute' | 'warn' | 'risk', string> = { mute: 'text-dim', warn: 'text-warn', risk: 'text-risk' };

/**
 * QUEUE ROW — a queue that waits on someone, as one 56px button: the count in a tile, what the queue is, one line of
 * what is oldest or worst, and a chevron to where the work happens. The whole row is the button (a busy officer hits
 * the line, not a word on it). It lifts on hover and presses in; the chevron leans toward the work.
 *
 * Hidden, never greyed: a queue the viewer cannot act on is not drawn by the page at all, so there is no disabled
 * state here.
 */
export default function QueueRow({
    count, title, meta, metaTone = 'mute', tone = 'warn', hot = false, capped = false, age = null, className = '', type = 'button', ...rest
}: QueueRowProps) {
    const unknown = count === null;
    const quiet = !unknown && count === 0;
    const tile = unknown || quiet ? 'text-dim border-line' : hot ? HOT_TILE[tone] : TILE[tone];
    return (
        <button
            type={type}
            data-hot={hot || undefined}
            className={cx(
                'sf-queue-row group w-full min-h-14 flex items-center gap-3.5 px-4 py-2.5 text-left',
                'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
                hot && 'bg-well',
                className,
            )}
            {...rest}
        >
            <span
                className={cx('shrink-0 grid place-items-center min-w-9 h-9 px-1 rounded-[9px] border font-mono font-bold tabular-nums', capped ? 'text-[12px]' : 'text-[14px]', tile)}
            >
                {unknown ? <span aria-hidden="true">?</span> : (
                    <>
                        {capped && <span className="sr-only">At least </span>}
                        {count.toLocaleString('en-GB')}{capped && <span aria-hidden="true">+</span>}
                    </>
                )}
            </span>
            <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                <span className="text-[13.5px] font-semibold text-ink truncate">{title}</span>
                {unknown ? (
                    <span className="text-[11.5px] text-alert">Unavailable</span>
                ) : meta != null && (
                    <span className={cx('text-[11.5px] truncate', META[metaTone])}>{meta}</span>
                )}
                {!unknown && !quiet && age != null && <AgeStain days={age} className="mt-1 w-24" />}
            </span>
            <i aria-hidden="true" className="sf-queue-chevron fa-solid fa-chevron-right text-[11px] text-faint shrink-0" />
        </button>
    );
}

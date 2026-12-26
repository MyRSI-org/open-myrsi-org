import React from 'react';
import { CategoryBar } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { clearTone } from './listModel';

/**
 * A group head's readiness, the one pattern every Fleet reading and By group use; the split as one bar (clear · not
 * clear · kept private, in that order) and "N clear now" in its status hue (clearTone). With the bookings unread it says
 * so, never a zero. The bar folds away in a narrow container; the words stay.
 */
const TONE = { faint: 'text-faint', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk' } as const;

export default function ClearMeter({ label, clear, shown, withheld, now = true, className, ...rest }: {
    /** The group's name, for the bar's caption. */
    label: string;
    /** Shown hulls clear now; null when the bookings could not be read. */
    clear: number | null;
    /** Shown hulls (the private ones are not judged). */
    shown: number;
    withheld: number;
    /** Judged for now ("3 clear now"); false for a window the list was read for ("3 clear"). */
    now?: boolean;
    className?: string;
} & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'className'>) {
    const segments = clear === null
        ? [{ key: 'shared', label: 'Shared', value: shown, tone: 'mute' as const }, { key: 'private', label: 'Kept private', value: withheld, hatched: true }]
        : [
            { key: 'clear', label: now ? 'Clear now' : 'Clear', value: clear, tone: 'ok' as const },
            { key: 'not', label: 'Not clear', value: shown - clear, tone: 'warn' as const },
            { key: 'private', label: 'Kept private', value: withheld, hatched: true },
        ];
    return (
        <span className={cx('flex shrink-0 items-center gap-3', className)} {...rest}>
            {shown + withheld > 0 && (
                <CategoryBar size="sm" legend={false} keepOrder caption={`${label}: ${clear === null ? 'bookings not loaded' : `${clear} clear${now ? ' now' : ''}`}`} segments={segments} className="hidden @md:block w-[96px] @4xl:w-[140px] shrink-0" />
            )}
            <span className={cx('shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] tabular-nums whitespace-nowrap', TONE[clearTone(clear, shown)])} data-clear={clear ?? 'unknown'}>
                {clear === null ? 'Not loaded' : <>{clear} clear{now && <span className="@max-md:hidden"> now</span>}</>}
            </span>
        </span>
    );
}

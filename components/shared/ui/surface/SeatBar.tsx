import React, { ReactNode } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { seatPct, seatTone, SeatTone } from './seat';

export type SeatBarSize = 'sm' | 'md' | 'lg';

interface SeatBarProps extends React.HTMLAttributes<HTMLDivElement> {
    /** Mono eyebrow on the left; doubles as the progressbar's accessible name. */
    label: string;
    used: number;
    /** `Infinity` renders "{used} · UNLIMITED" with no percentage and an empty track. */
    cap: number;
    /** Optional mono line under the bar, e.g. "+126 CLIENTS · UNLIMITED". */
    sub?: ReactNode;
    size?: SeatBarSize;
    /** Number formatter for the right-hand readout. Defaults to en-US grouping. */
    formatNumber?: (n: number) => string;
    className?: string;
}

const TRACK: Record<SeatBarSize, string> = {
    sm: 'h-[5px]',
    md: 'h-1.5',
    lg: 'h-2',
};

const FILL: Record<SeatTone, string> = {
    accent: 'bg-accent-2',
    warn: 'bg-linear-to-r from-accent-2 to-warn',
    risk: 'bg-risk',
};

const READOUT: Record<SeatTone, string> = {
    accent: 'text-mute',
    warn: 'text-warn',
    risk: 'text-risk',
};

const defaultFormat = (n: number) => n.toLocaleString('en-US');

/**
 * Used-of-cap meter with the shared seat thresholds (see ./seat.ts): accent under
 * 70 %, an accent-to-warn gradient from 70 %, solid risk from 90 % or once over the cap.
 */
export default function SeatBar({ label, used, cap, sub, size = 'md', formatNumber = defaultFormat, className = '', ...rest }: SeatBarProps) {
    // Only Infinity is the unlimited signal (existing mappers turn max_members NULL into
    // Infinity). A cap of 0 / NaN / undefined is a data bug and must NOT read as a
    // generous tier: it renders as a dash so the mapper gets fixed instead of hidden.
    const unlimited = cap === Infinity;
    const degenerate = !unlimited && !(Number.isFinite(cap) && cap > 0);
    const pct = seatPct(used, cap);
    const overCap = !unlimited && !degenerate && used > cap;
    const tone = seatTone(pct, overCap);
    const width = pct === null ? 0 : Math.min(pct, 100);
    const readout = unlimited
        ? `${formatNumber(used)} · UNLIMITED`
        : degenerate
            ? `${formatNumber(used)} / ·`
            : `${formatNumber(used)} / ${formatNumber(cap)} · ${pct}%`;

    return (
        <div className={cx('min-w-0', className)} {...rest}>
            <div className="flex items-baseline justify-between gap-3">
                <MonoLabel size="md">{label}</MonoLabel>
                <span className={cx('font-mono text-[11px] tabular-nums whitespace-nowrap', READOUT[tone])}>{readout}</span>
            </div>
            <div
                role="progressbar"
                aria-label={label}
                aria-valuenow={used}
                aria-valuemin={0}
                aria-valuemax={unlimited ? undefined : cap}
                aria-valuetext={readout}
                className={cx('rounded-full bg-well overflow-hidden mt-[10px]', TRACK[size])}
            >
                <div className={cx('h-full rounded-full transition-[width] duration-300', FILL[tone])} style={{ width: `${width}%` }} />
            </div>
            {sub != null && (
                <div className="font-mono text-[10px] tracking-[0.08em] text-dim mt-[9px]">{sub}</div>
            )}
        </div>
    );
}

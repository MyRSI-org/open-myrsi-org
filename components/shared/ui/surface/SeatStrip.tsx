import React from 'react';
import { cx } from './cx';
import { mySeatLine, SEAT_CELLS_MAX, SEAT_CELLS_MAX_ROW, SEAT_TICK_EVERY, seatStripWords, wholeSeats as whole } from './seatStripWords';
/** Cells fill left to right this far apart, the whole run never longer than `SEAT_FILL_SPREAD_MS`. */
const SEAT_FILL_STEP_MS = 30;
const SEAT_FILL_SPREAD_MS = 300;

export type SeatStripSize = 'md' | 'sm' | 'xs';

export interface SeatStripProps {
    /** Seats a member can claim. A strip is drawn for one or more. */
    total: number;
    /** Seats held, the viewer's among them. */
    claimed: number;
    /** The viewer's own seat (the label and the element it sits on): one held cell is drawn in the accent. */
    mine?: { label: string; element?: string | null } | null;
    /**
     * md: the figure ("6 of 8 crewed"), the open count, the cells and "Your seat: ..." (a card); sm: the cells and "6 of 8"
     * beside them (a list row); xs: the cells alone, fixed and small (a block on a timeline), its words the caller's.
     */
    size?: SeatStripSize;
    /** md: near launch (tonight or live), so the open seats are said in the warn tone; otherwise quietly. */
    urgent?: boolean;
    /** md: say the viewer's seat under the strip. Off where the card already says it. */
    mineLine?: boolean;
    className?: string;
    'data-testid'?: string;
}

/**
 * Seats you can count: ONE strip of seat cells wherever an operation's seats are drawn, replacing the lane row's accent bar and Live now's green ratio. One cell a seat up to 24 (12
 * on a list row's `sm`, whose slot it shares with its figure), held cells filled, open ones outlined, the viewer's own seat in the accent; above that a bar filled to the held share
 * with a tick every four seats (the viewer's seat a sliver of accent at the fill's end). Seats nobody could read draw no strip: the caller draws nothing for an unread summary, and a
 * total under one draws nothing here.
 *
 * Motion: held cells fill once, left to right, 30 ms apart and never past 300 ms (`.sf-seat-cell`); the bar grows once
 * (`.sf-seat-bar`); md's figure ticks up as the kit Tally's does (`.sf-tally-n`). Both reduce rules draw it at its value.
 */
export default function SeatStrip({ total, claimed, mine = null, size = 'md', urgent = false, mineLine = true, className, ...rest }: SeatStripProps) {
    const t = whole(total);
    if (t < 1) return null;
    const c = Math.min(whole(claimed), t);
    const open = t - c;
    const mineAt = mine && c > 0 ? c - 1 : -1;
    const words = seatStripWords(t, c, mineAt >= 0);
    const step = Math.min(SEAT_FILL_STEP_MS, t > 1 ? SEAT_FILL_SPREAD_MS / (t - 1) : SEAT_FILL_STEP_MS);
    const cells = t <= (size === 'sm' ? SEAT_CELLS_MAX_ROW : SEAT_CELLS_MAX);
    const cellH = size === 'md' ? 'h-3.5' : size === 'sm' ? 'h-2.5' : 'h-3';

    const strip = cells ? (
        <span
            role="img"
            aria-label={words}
            data-seat-strip="cells"
            className={cx(size === 'xs' ? 'flex flex-none gap-0.5' : 'grid min-w-0 gap-[3px]', size === 'md' && 'gap-1')}
            style={size === 'xs' ? undefined : { gridTemplateColumns: `repeat(${t}, minmax(0, 1fr))` }}
        >
            {Array.from({ length: t }, (_, i) => {
                const kind = i === mineAt ? 'mine' : i < c ? 'held' : 'open';
                return (
                    <span
                        key={i}
                        data-seat={kind}
                        className={cx(
                            cellH, size === 'xs' ? 'w-1 rounded-[1px]' : 'rounded-[3px]',
                            kind === 'open' ? 'box-border border border-line-strong' : cx('sf-seat-cell', kind === 'mine' ? 'bg-accent' : 'bg-ink-2'),
                        )}
                        style={kind === 'open' ? undefined : { animationDelay: `${Math.round(i * step)}ms` }}
                    />
                );
            })}
        </span>
    ) : (
        <span role="img" aria-label={words} data-seat-strip="bar" className={cx('relative block min-w-0 overflow-hidden rounded-[3px] bg-well', cellH, size === 'xs' && 'w-12 flex-none')}>
            <span className="sf-seat-bar absolute inset-y-0 left-0 bg-ink-2" style={{ width: `${(c / t) * 100}%` }} />
            {mineAt >= 0 && (
                <span data-seat="mine" className="sf-seat-bar absolute inset-y-0 min-w-0.5 bg-accent" style={{ left: `${(mineAt / t) * 100}%`, width: `${100 / t}%` }} />
            )}
            {Array.from({ length: Math.ceil(t / SEAT_TICK_EVERY) - 1 }, (_, k) => (
                <span key={k} aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-ground" style={{ left: `${(((k + 1) * SEAT_TICK_EVERY) / t) * 100}%` }} />
            ))}
        </span>
    );

    if (size === 'xs') {
        return <span className={cx('inline-flex', className)} data-seat-strip-size="xs" data-testid={rest['data-testid']} title={words}>{strip}</span>;
    }

    if (size === 'sm') {
        return (
            <span className={cx('flex min-w-0 items-center gap-2.5', className)} data-seat-strip-size="sm" data-testid={rest['data-testid']} title={words}>
                <span className="min-w-0 flex-1">{strip}</span>
                <span aria-hidden="true" className="flex-none whitespace-nowrap font-mono text-[11px] leading-none tabular-nums">
                    <span className="font-semibold text-ink">{c}</span><span className="text-dim"> of {t}</span>
                </span>
            </span>
        );
    }

    return (
        <div className={cx('flex min-w-0 flex-col gap-2.5', className)} data-seat-strip-size="md" data-testid={rest['data-testid']}>
            <div aria-hidden="true" className="flex items-end gap-3">
                <span className="flex items-baseline gap-1.5">
                    <span className="font-mono text-[21px] font-semibold leading-[26px] tabular-nums text-ink">
                        <span className="sf-tally-n" style={{ '--sf-tally-to': c } as React.CSSProperties} />
                        <span className="sr-only" data-seat-figure="">{c}</span>
                    </span>
                    <span className="font-mono text-[13px] font-medium tabular-nums text-dim">of {t}</span>
                    <span className="text-[13px] text-ink-2">crewed</span>
                </span>
                <span className="flex-1" />
                {open > 0 && (urgent ? (
                    <span data-seat-open="urgent" className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-warn">
                        <span className="size-1.5 rounded-full bg-warn" />
                        {open} open
                    </span>
                ) : (
                    <span data-seat-open="" className="text-[12px] text-dim">
                        <span className="font-mono text-ink">{open}</span> open
                    </span>
                ))}
            </div>
            {strip}
            {mineLine && mine && mineAt >= 0 && (
                <p data-seat-mine-line="" className="m-0 flex items-center gap-2 text-[12px] leading-[18px] text-ink-2">
                    <span aria-hidden="true" className="size-2.5 flex-none rounded-[2px] bg-accent" />
                    <span className="min-w-0 truncate">Your seat: {mySeatLine(mine)}</span>
                </p>
            )}
        </div>
    );
}

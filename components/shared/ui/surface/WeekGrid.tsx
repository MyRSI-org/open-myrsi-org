import React, { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from './cx';
import { blockSpan, WEEK_DAY_MS as DAY_MS } from './weekGridMeasure';

/**
 * Rows against the seven days of one week, with blocks laid across the days they cover. Every row is something that
 * can be booked (a hull); a block is a booking on it.
 *
 * The block's look is its state, never a module hue: `held` the org accent, `requested` a dashed accent outline,
 * `reserved` a dashed neutral outline (the owner keeps it for themself), `out` a neutral fill (lent out, in storage),
 * `withheld` hatched (counted, never named), `loan` a hatched neutral block (a loan's hold, "On loan", never its
 * borrower). The block's words say it too, so colour is never the only signal.
 *
 * It is a `role="grid"`: one cell (row × day) is in the tab order and the arrows move it (Home / End along the row,
 * PageUp / PageDown to the first and last row); Enter or Space opens the first block in the cell, or `onCell` when the
 * cell is free. A pointer opens a block by clicking it. Below 640px it shows one day at a time with ‹ › to step.
 *
 * An `out` block (lent out, in storage) is a marker, not a booking; a thin lane along the row's foot, under the
 * booking lane, so a booking on a lent hull never draws over it (its words and the row's tag say it). A block too
 * narrow for its word draws none (the cell's spoken words and the block's title carry it), never a clipped "TID LIN".
 * A free cell shows its affordance (a soft chip) on hover and focus only, never at rest and never under a block.
 */
export type WeekBlockState = 'held' | 'requested' | 'reserved' | 'out' | 'withheld' | 'loan';

export interface WeekGridRow {
    key: string;
    label: ReactNode;
    /** A quiet second line under the label ("Carrack · M. Sovik"). */
    sub?: ReactNode;
    /** A word on the row ("Needs work"), still bookable. */
    tag?: ReactNode;
    /** Spoken name of the row (the label when it is a string). */
    name?: string;
}

export interface WeekGridBlock {
    key: string;
    row: string;
    /** ISO instants; the block is clipped to the week shown. */
    startsAt: string;
    endsAt: string;
    label: string;
    state: WeekBlockState;
    /** Opens it (a booking's detail, the op). Absent: the block says what it is and opens nothing. */
    onOpen?: () => void;
    /**
     * Happening now (an operation in progress holds the hull); a small dot on the block pulses (PULSE, folded still
     * under reduced motion) and the cell's spoken words say "now". Never the only signal.
     */
    live?: boolean;
    /** What a screen reader hears for the block ("RUSTED CROWN, 20:00") when the label is shorter. Default the label. */
    words?: string;
}

export interface WeekGridProps {
    /** Midnight (local) of the week's first day. */
    weekStart: Date;
    rows: readonly WeekGridRow[];
    blocks: readonly WeekGridBlock[];
    /** The grid's accessible name ("Hull bookings, week of 14 Sep"). */
    caption: string;
    /** A free cell was chosen (Enter, Space or a click). Absent: free cells do nothing. */
    onCell?: (rowKey: string, day: Date) => void;
    /** The day (0–6) drawn as today. */
    todayIndex?: number | null;
    /** The day shown first below 640px. Default today, else the first day. */
    initialDay?: number;
    /** The rows' column header. */
    rowHeader?: string;
    /**
     * Below 640px the one day steps past the week's ends; ‹ on the first day and › on the last call `go` (the caller
     * moves the week and re-keys the grid with `initialDay`). A side that may not step is absent.
     */
    stepOut?: { back: boolean; ahead: boolean; go: (dir: -1 | 1) => void };
    className?: string;
}

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line';
const BLOCK: Record<WeekBlockState, string> = {
    held: 'bg-accent text-on-accent border-transparent',
    requested: 'bg-accent-soft text-accent border-dashed border-accent',
    reserved: 'bg-transparent text-ink-2 border-dashed border-line-strong',
    out: 'bg-line-strong border-transparent',
    withheld: 'sf-hatch bg-well text-faint border-line',
    loan: 'sf-hatch bg-panel-2 text-ink-2 border-line-strong',
};
const STATE_WORD: Record<WeekBlockState, string> = { held: 'Booked', requested: 'Requested', reserved: 'Owner reserved', out: 'Out', withheld: 'Withheld', loan: 'On loan' };

const dayLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric' });
const dayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });

/** True below 640px. Read once on mount and on change; false where the browser has no matchMedia (tests, SSR). */
function useNarrow(): boolean {
    const query = '(max-width: 639px)';
    const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
    const [narrow, setNarrow] = useState(get);
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const mq = window.matchMedia(query);
        const on = () => setNarrow(mq.matches);
        mq.addEventListener?.('change', on);
        return () => mq.removeEventListener?.('change', on);
    }, []);
    return narrow;
}

export default function WeekGrid({
    weekStart, rows, blocks, caption, onCell, todayIndex = null, initialDay, rowHeader = 'Hull', stepOut, className = '',
}: WeekGridProps) {
    const narrow = useNarrow();
    const start = weekStart.getTime();
    const days = useMemo(() => Array.from({ length: 7 }, (_, i) => new Date(start + i * DAY_MS)), [start]);
    const [oneDay, setOneDay] = useState(() => initialDay ?? (todayIndex ?? 0));
    const shown = narrow ? [oneDay] : [0, 1, 2, 3, 4, 5, 6];
    const spanStart = start + shown[0] * DAY_MS;
    const [focus, setFocus] = useState<{ r: number; d: number }>({ r: 0, d: 0 });
    const cellsRef = useRef(new Map<string, HTMLDivElement>());

    const blocksIn = useCallback((rowKey: string, d: number) => {
        const s = start + d * DAY_MS;
        return blocks.filter((b) => b.row === rowKey && blockSpan(b.startsAt, b.endsAt, s, 1) !== null);
    }, [blocks, start]);

    const move = (r: number, d: number) => {
        const nr = Math.max(0, Math.min(rows.length - 1, r));
        const nd = Math.max(0, Math.min(shown.length - 1, d));
        setFocus({ r: nr, d: nd });
        cellsRef.current.get(`${nr}:${nd}`)?.focus();
    };

    const activate = (rowKey: string, dayIndex: number) => {
        const inCell = blocksIn(rowKey, dayIndex);
        const first = inCell.find((b) => b.onOpen);
        if (first?.onOpen) first.onOpen();
        else if (inCell.length === 0 && onCell) onCell(rowKey, days[dayIndex]);
    };

    const onKeyDown = (e: React.KeyboardEvent, r: number, d: number, rowKey: string) => {
        const keys: Record<string, () => void> = {
            ArrowRight: () => move(r, d + 1),
            ArrowLeft: () => move(r, d - 1),
            ArrowDown: () => move(r + 1, d),
            ArrowUp: () => move(r - 1, d),
            Home: () => move(r, 0),
            End: () => move(r, shown.length - 1),
            PageUp: () => move(0, d),
            PageDown: () => move(rows.length - 1, d),
            Enter: () => activate(rowKey, shown[d]),
            ' ': () => activate(rowKey, shown[d]),
        };
        const fn = keys[e.key];
        if (!fn) return;
        e.preventDefault();
        fn();
    };

    const cols = narrow ? 'grid-cols-[minmax(0,9rem)_1fr]' : 'grid-cols-[8.5rem_repeat(7,minmax(0,1fr))] xl:grid-cols-[minmax(9rem,13rem)_repeat(7,minmax(0,1fr))]';

    return (
        <div className={cx('min-w-0', className)} data-week-grid="" data-narrow={narrow || undefined}>
            {narrow && (
                <div className="mb-2 flex items-center justify-between gap-2">
                    <button type="button" aria-label="Previous day" disabled={oneDay === 0 && !stepOut?.back} onClick={() => { if (oneDay === 0) stepOut?.go(-1); else setOneDay((n) => n - 1); }}
                        className={cx('inline-flex size-11 items-center justify-center rounded-lg border border-line text-mute hover:text-ink disabled:invisible', FOCUS)}>
                        <i className="fa-solid fa-chevron-left text-[11px]" aria-hidden="true" />
                    </button>
                    <span className="font-mono text-[11.5px] font-semibold uppercase tracking-[0.12em] text-ink" aria-live="polite">{dayLong.format(days[oneDay])}</span>
                    <button type="button" aria-label="Next day" disabled={oneDay === 6 && !stepOut?.ahead} onClick={() => { if (oneDay === 6) stepOut?.go(1); else setOneDay((n) => n + 1); }}
                        className={cx('inline-flex size-11 items-center justify-center rounded-lg border border-line text-mute hover:text-ink disabled:invisible', FOCUS)}>
                        <i className="fa-solid fa-chevron-right text-[11px]" aria-hidden="true" />
                    </button>
                </div>
            )}
            <div role="grid" aria-label={caption} aria-rowcount={rows.length + 1} className="rounded-xl border border-line overflow-hidden bg-panel">
                {/* One day at a time, the stepper above names the day: the header row is for screen readers only. */}
                <div role="row" className={cx('grid border-b border-line bg-panel-2', cols, narrow && 'sr-only')}>
                    <div role="columnheader" className="px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint">{rowHeader}</div>
                    {shown.map((d) => (
                        <div key={d} role="columnheader" aria-current={d === todayIndex ? 'date' : undefined}
                            className={cx('px-2 py-2 font-mono text-[10px] uppercase tracking-[0.12em] border-l border-line-2', d === todayIndex ? 'text-accent font-bold' : 'text-faint')}>
                            {dayLabel.format(days[d])}
                        </div>
                    ))}
                </div>
                {rows.map((row, r) => {
                    const inRow = blocks.filter((b) => b.row === row.key);
                    return (
                        <div key={row.key} role="row" className={cx('relative grid min-h-[56px] border-b border-line-2 last:border-b-0', cols)}>
                            <div role="rowheader" className="min-w-0 px-3 py-2 flex flex-col justify-center">
                                <span className="truncate text-[13px] font-semibold text-ink">{row.label}</span>
                                {row.sub != null && <span className="truncate text-[11.5px] text-dim">{row.sub}</span>}
                                {row.tag != null && <span className="mt-0.5 truncate font-mono text-[9.5px] uppercase tracking-[0.12em] text-warn">{row.tag}</span>}
                            </div>
                            {shown.map((d, di) => {
                                const inCell = blocksIn(row.key, d);
                                const words = inCell.length > 0 ? inCell.map((b) => `${STATE_WORD[b.state]}${b.live ? ', now' : ''}: ${b.words ?? b.label}`).join('; ') : (onCell ? 'Free' : 'Nothing booked');
                                const tab = focus.r === r && focus.d === di ? 0 : -1;
                                return (
                                    <div
                                        key={d}
                                        ref={(el) => { if (el) cellsRef.current.set(`${r}:${di}`, el); else cellsRef.current.delete(`${r}:${di}`); }}
                                        role="gridcell"
                                        tabIndex={tab}
                                        aria-label={`${row.name ?? (typeof row.label === 'string' ? row.label : '')}, ${dayLong.format(days[d])}. ${words}.`}
                                        onFocus={() => setFocus({ r, d: di })}
                                        onKeyDown={(e) => onKeyDown(e, r, di, row.key)}
                                        onClick={() => { if (inCell.length === 0 && onCell) onCell(row.key, days[d]); }}
                                        className={cx('relative isolate border-l border-line-2 transition-colors duration-150', d === todayIndex && 'bg-accent-soft/25',
                                            inCell.length === 0 && onCell && 'cursor-pointer hover:bg-panel-2 before:absolute before:inset-x-1 before:inset-y-3 before:-z-10 before:rounded-md before:bg-line before:opacity-0 before:transition-opacity before:duration-150 hover:before:opacity-100 focus-visible:before:opacity-100',
                                            FOCUS)}
                                    />
                                );
                            })}
                            {/* The blocks lie over the day cells, across the days they cover: an absolute grid child whose
                                containing block is the day columns' area (grid-column 2 / -1). */}
                            <div aria-hidden="true" className="pointer-events-none absolute inset-0 col-[2/-1] row-start-1">
                                {inRow.map((b) => {
                                    const span = blockSpan(b.startsAt, b.endsAt, spanStart, shown.length);
                                    if (!span) return null;
                                    if (b.state === 'out') {
                                        return (
                                            <span key={b.key} data-block-state={b.state} title={b.words ?? b.label}
                                                className={cx('sf-enter absolute bottom-1.5 h-1.5 rounded-full', BLOCK.out)}
                                                style={{ left: `calc(${span.left * 100}% + 3px)`, width: `calc(${span.width * 100}% - 6px)` }} />
                                        );
                                    }
                                    return (
                                        <span
                                            key={b.key}
                                            data-block-state={b.state}
                                            title={b.words ?? b.label}
                                            onClick={b.onOpen ? (e) => { e.stopPropagation(); b.onOpen?.(); } : undefined}
                                            className={cx(
                                                // A container: from 7rem the label is one line at its size and letter-spacing; below it tightens and takes two lines; under 3rem it is not drawn.
                                                '@container sf-enter absolute top-1/2 -translate-y-1/2 h-7 rounded-md border px-1 flex items-center justify-center overflow-hidden',
                                                'font-mono text-[10px] font-semibold uppercase whitespace-nowrap',
                                                b.onOpen && 'pointer-events-auto cursor-pointer hover:brightness-110 active:scale-[0.98] transition-[filter,transform] duration-150',
                                                BLOCK[b.state],
                                            )}
                                            style={{ left: `calc(${span.left * 100}% + 3px)`, width: `calc(${span.width * 100}% - 6px)` }}
                                        >
                                            {b.live && <span aria-hidden="true" data-block-live="" className="mr-1.5 size-1.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse-live" />}
                                            <span className="hidden @[3rem]:line-clamp-2 whitespace-normal text-center text-[9px] leading-[1.1] tracking-normal @[7rem]:line-clamp-1 @[7rem]:px-1 @[7rem]:text-[10px] @[7rem]:tracking-[0.08em]">{b.label}</span>
                                        </span>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

import React, { ReactNode, useEffect, useState } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import StatusChip from './StatusChip';

/**
 * Monday to Sunday in the viewer's zone (named in the head), one line per capability and window, a cell per day in
 * one of three states.
 *
 *   Covered     the holder's chip, or "You" for the viewer (one tap drops it, no reason asked, when `onDrop` is given);
 *   Nobody yet  the gap, the loudest thing on the grid (risk, dashed), with its Take one tap away when `onTake` is given
 *               (a running slot whose holder is not on duty is a gap too: the screen passes it as one);
 *   Not run     no watch that day: an empty cell, said to a screen reader.
 *
 * The soonest gap the viewer may take is also offered under the grid ("Take Wednesday"). No count of who turned up,
 * no percentage, no name on a gap (2e's tone rules are behaviour here, not copy). A cover that could not be read says
 * Unavailable in words and draws no cell, never "no gaps". Below 640px of its own box (a ResizeObserver, never the viewport) each
 * line stacks its seven days, so nothing scrolls sideways and every gap stays in sight. Every cell is one height (38px,
 * 2e; 44px stacked).
 *
 * Presentational: the screen derives the cells from the cover read and owns the writes.
 */
export type CoverCell =
    | { state: 'covered'; holder?: ReactNode; you?: boolean; onDrop?: () => void }
    | { state: 'gap'; onTake?: () => void }
    | { state: 'not-run' };
export type CoverCellState = CoverCell['state'];

export interface CoverLine {
    key: string;
    /** What the watch covers ("Medical"). */
    label: string;
    /** Its window in the viewer's zone ("19:00 to 23:00"). */
    window: string;
    /** Monday to Sunday. */
    cells: readonly CoverCell[];
}

export interface CoverGridProps {
    /** Monday to Sunday as 'YYYY-MM-DD' in the viewer's zone (lib/dutyWatch.ts `weekGrid`). */
    days: readonly string[];
    /** The viewer's zone, named in the head. */
    zone: string;
    lines: readonly CoverLine[];
    /** The grid's accessible name ("Cover, week of 19 Oct"). */
    caption: string;
    /** The cover could not be read. */
    unavailable?: boolean;
    className?: string;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const dayOfMonth = (day: string | undefined): string => (day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? String(Number(day.slice(8, 10))) : '');

/** The soonest gap the viewer may take: by day, then by line. */
function soonestTake(lines: readonly CoverLine[]): { day: number; line: CoverLine; onTake: () => void } | null {
    for (let day = 0; day < 7; day += 1) {
        for (const line of lines) {
            const c = line.cells[day];
            if (c && c.state === 'gap' && c.onTake) return { day, line, onTake: c.onTake };
        }
    }
    return null;
}

/** The grid stacks each line's days below this width of ITS OWN box (not the viewport's: a grid in a column is narrow). */
export const COVER_NARROW_PX = 640;

/**
 * True while the grid's own box is narrower than COVER_NARROW_PX. Read by a ResizeObserver on the box; where there is
 * none (tests, SSR) or the box has no width yet (not laid out), the wide grid stands.
 */
function useNarrowBox(): [(el: HTMLElement | null) => void, boolean] {
    const [el, setEl] = useState<HTMLElement | null>(null);
    const [narrow, setNarrow] = useState(false);
    useEffect(() => {
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver((entries) => {
            const width = entries[entries.length - 1]?.contentRect.width ?? 0;
            if (width > 0) setNarrow(width < COVER_NARROW_PX);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [el]);
    return [setEl, narrow];
}

// 2e draws one height for every cell (38px), whatever it holds; stacked, a cell is a 44px touch target. A cell never
// grows with its words: "Nobody yet" holds one line and Take the next, so no cell runs to three lines.
const CELL_BASE = 'w-full min-w-0 overflow-hidden rounded-[7px] border flex items-center justify-center text-center';
const cellBox = (narrow: boolean): string => cx(CELL_BASE, narrow ? 'min-h-11 flex-row gap-2 px-2 py-1' : 'h-[38px] flex-col gap-px px-0.5');

function Cell({ cell, day, line, narrow }: { cell: CoverCell | undefined; day: number; line: CoverLine; narrow: boolean }) {
    const where = `${WEEKDAYS[day]}, ${line.label} ${line.window}`;
    const CELL = cellBox(narrow);
    if (!cell || cell.state === 'not-run') {
        return (
            <span role="cell" className={cx(CELL, 'border-line bg-panel-2')} data-cover-cell="not-run">
                <span className="sr-only">Not run</span>
            </span>
        );
    }
    if (cell.state === 'gap') {
        const words = (
            <>
                <MonoLabel size="xs" tone="risk" weight="bold" className="tracking-[0.02em] whitespace-nowrap leading-none">Nobody yet</MonoLabel>
                {cell.onTake && <MonoLabel size="xs" tone="risk" weight="medium" className="tracking-[0.02em] whitespace-nowrap leading-none underline underline-offset-2">Take</MonoLabel>}
            </>
        );
        return (
            <span role="cell" className="min-w-0" data-cover-cell="gap">
                {cell.onTake ? (
                    <button
                        type="button"
                        onClick={cell.onTake}
                        aria-label={`Take ${where}`}
                        className={cx(CELL, 'border-dashed border-risk/45 bg-risk/10 cursor-pointer hover:bg-risk/15 focus-visible:outline-2 focus-visible:outline-risk')}
                    >
                        {words}
                    </button>
                ) : (
                    <span className={cx(CELL, 'border-dashed border-risk/45 bg-risk/10')}>{words}</span>
                )}
            </span>
        );
    }
    const you = cell.you === true;
    // You in the warn tone (amber), as 2e draws it: the viewer's own commitment, apart from another holder's ok.
    const body = you
        ? <MonoLabel size="xs" tone="warn" weight="semibold" className="tracking-[0.06em]">You</MonoLabel>
        : <span className="min-w-0 max-w-full truncate text-[12px] text-ink-2">{cell.holder}</span>;
    return (
        <span role="cell" className="min-w-0" data-cover-cell="covered" data-you={you || undefined}>
            <span className="sr-only">Covered: </span>
            {you && cell.onDrop ? (
                <button
                    type="button"
                    onClick={cell.onDrop}
                    aria-label={`Drop ${where}`}
                    className={cx(CELL, 'border-warn/45 bg-warn/10 cursor-pointer hover:border-warn focus-visible:outline-2 focus-visible:outline-accent')}
                >
                    {body}
                </button>
            ) : (
                <span className={cx(CELL, you ? 'border-warn/45 bg-warn/10' : 'border-ok/30 bg-ok/10')}>{body}</span>
            )}
        </span>
    );
}

function LineHead({ line, as: Tag = 'span' }: { line: CoverLine; as?: 'span' | 'div' }) {
    return (
        <Tag className="min-w-0 flex flex-col gap-0.5">
            <MonoLabel size="xs" tone="ink" weight="semibold" className="tracking-[0.06em] wrap-break-word">{line.label}</MonoLabel>
            <span className="font-mono text-[10px] tabular-nums text-faint">{line.window}</span>
        </Tag>
    );
}

const SWATCH = 'size-2.5 rounded-[3px] border flex-none';

export default function CoverGrid({ days, zone, lines, caption, unavailable = false, className = '' }: CoverGridProps) {
    const [boxRef, narrow] = useNarrowBox();

    if (unavailable) {
        return (
            <p role="status" className={cx('flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-snug text-mute', className)} data-cover-grid="unavailable">
                <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                <span>The cover couldn’t be read.</span>
            </p>
        );
    }
    if (lines.length === 0) {
        return <p className={cx('text-[12px] text-mute', className)} data-cover-grid="empty">No watches this week.</p>;
    }

    const take = soonestTake(lines);
    const cols = 'grid grid-cols-[5.5rem_repeat(7,minmax(0,1fr))] gap-1 items-center';

    return (
        <div ref={boxRef} className={cx('min-w-0 flex flex-col gap-4', className)} data-cover-grid="" data-narrow={narrow || undefined}>
            {narrow ? (
                <div className="flex flex-col gap-4">
                    <MonoLabel as="p" size="xs" tone="faint" className="wrap-break-word">{zone}</MonoLabel>
                    {lines.map((line) => (
                        <div key={line.key} role="table" aria-label={`${caption}: ${line.label} ${line.window}`} className="flex flex-col gap-1.5">
                            <LineHead line={line} as="div" />
                            {WEEKDAYS.map((name, i) => (
                                <div key={name} role="row" className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 items-center">
                                    <span role="rowheader" className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">
                                        {name.slice(0, 3)} <span className="tabular-nums text-faint">{dayOfMonth(days[i])}</span>
                                    </span>
                                    <Cell cell={line.cells[i]} day={i} line={line} narrow />
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            ) : (
                <div role="table" aria-label={caption} className="flex flex-col gap-1.5">
                    <div role="row" className={cols}>
                        <span role="columnheader" className="min-w-0">
                            <MonoLabel size="xs" tone="faint" className="tracking-[0.06em] wrap-break-word" data-cover-zone="">{zone}</MonoLabel>
                        </span>
                        {WEEKDAYS.map((name, i) => (
                            <span key={name} role="columnheader" aria-label={name} className="text-center font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-dim">
                                {name.slice(0, 3)} <span className="tabular-nums font-normal text-faint">{dayOfMonth(days[i])}</span>
                            </span>
                        ))}
                    </div>
                    {lines.map((line) => (
                        <div key={line.key} role="row" className={cols}>
                            <span role="rowheader" className="min-w-0"><LineHead line={line} /></span>
                            {WEEKDAYS.map((name, i) => <Cell key={name} cell={line.cells[i]} day={i} line={line} narrow={false} />)}
                        </div>
                    ))}
                </div>
            )}

            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line-2 pt-3">
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-dim"><span aria-hidden="true" className={cx(SWATCH, 'border-ok/30 bg-ok/20')} />Covered</span>
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-dim"><span aria-hidden="true" className={cx(SWATCH, 'border-dashed border-risk/45 bg-risk/15')} />Nobody yet</span>
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-dim"><span aria-hidden="true" className={cx(SWATCH, 'border-line bg-panel-2')} />Not run</span>
                {take && (
                    <button
                        type="button"
                        onClick={take.onTake}
                        title={`${take.line.label} ${take.line.window}`}
                        className="ml-auto min-h-11 sm:min-h-9 rounded-md bg-accent px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-on-accent hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        data-cover-take=""
                    >
                        {`Take ${WEEKDAYS[take.day]}`}
                    </button>
                )}
            </div>
        </div>
    );
}

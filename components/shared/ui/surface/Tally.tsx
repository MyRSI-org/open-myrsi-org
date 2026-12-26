import React from 'react';
import { cx } from './cx';

export type TallyTone = 'ok' | 'warn' | 'risk' | 'ink' | 'mute';

export interface TallyItem {
    key: string;
    /** The count's name, short and plain ("On time"). */
    label: string;
    /**
     * A whole count, or null when it could not be read: the figure then says "Unavailable", never a 0. A count still
     * loading is not drawn through here at all.
     */
    value: number | null;
    /** The count came from a list that stopped at its cap, so it is a floor: drawn "500+". */
    floor?: boolean;
    /** Status hue for the figure; `mute` for a count that is nothing to look at (a zero). */
    tone?: TallyTone;
    /**
     * Cells only: the figure opens what it counts (Overdue opens the overdue kit). The whole cell is the target, with a
     * small arrow after the figure; the button is named for its label, its figure and `selectWords`, where it goes
     * ("Overdue 2, See the overdue kit").
     */
    onSelect?: () => void;
    selectWords?: string;
}

export interface TallyProps extends Omit<React.HTMLAttributes<HTMLDListElement>, 'children'> {
    items: readonly TallyItem[];
    /** md: a record band's counters; sm: beside a row. */
    size?: 'sm' | 'md';
    /** 'once': each figure counts up to its value on first paint (TICK); 'none': drawn at its value. */
    tick?: 'once' | 'none';
    /**
     * 'row' (default): the counts side by side, wrapping. 'cells': equal cells across the row with a hairline between,
     * the figures on one baseline (a store door's facts); a long label wraps over its figure.
     */
    layout?: 'row' | 'cells';
    className?: string;
}

const TONE: Record<TallyTone, string> = {
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
    ink: 'text-ink',
    mute: 'text-mute',
};
const FIGURE = { sm: 'text-[15px]', md: 'text-[22px]' } as const;
const CELLS: Readonly<Record<number, string>> = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' };

/** Past this a count-up stops reading as a count, so the figure is drawn at its value, grouped. */
export const TALLY_TICK_MAX = 999;

const CELL_FOCUS = "outline-hidden after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent";

const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/**
 * The TALLY: a few named counts side by side, the label in mono over the figure in its status hue (the Q-Record's ON
 * TIME · LATE · DAMAGED · WRITTEN OFF). Counts, never a score or a percentage.
 *
 * TICK: each figure counts up to its value once on first paint, a registered `--sf-tally` integer animated in CSS
 * (styles/surfaces.css), so nothing re-renders while it runs. It folds still under reduced motion (the device setting
 * and the in-app data-motion="reduce"); a browser without `@property` draws the value at once. The counting digits are
 * decoration: the real figure is the text a screen reader and a copy read.
 *
 * A count that could not be read is the word "Unavailable" in its place, and a floor carries its "+".
 */
export default function Tally({ items, size = 'md', tick = 'once', layout = 'row', className = '', ...rest }: TallyProps) {
    const cells = layout === 'cells';
    return (
        <dl
            className={cx(cells ? cx('grid', CELLS[items.length] ?? CELLS[3]) : 'flex flex-wrap gap-x-6 gap-y-3', className)}
            data-tally=""
            data-tally-layout={cells ? 'cells' : undefined}
            {...rest}
        >
            {items.map((it) => {
                const unread = it.value === null;
                const n = unread ? 0 : whole(it.value as number);
                const counts = !unread && tick === 'once' && n <= TALLY_TICK_MAX && !it.floor;
                const figure = unread ? (
                    <span data-tally-unavailable="" className="text-[12.5px] font-medium tracking-normal">Unavailable</span>
                ) : counts ? (
                    <>
                        <span aria-hidden="true" className="sf-tally-n" style={{ '--sf-tally-to': n } as React.CSSProperties} />
                        <span className="sr-only">{n}</span>
                    </>
                ) : `${n.toLocaleString('en-GB')}${it.floor ? '+' : ''}`;
                // A cell that opens what it counts: the figure is the button, and its target covers the cell.
                const opens = cells && typeof it.onSelect === 'function';
                return (
                    <div
                        key={it.key}
                        className={cx(
                            'flex min-w-0 flex-col gap-1',
                            cells && 'justify-between gap-1.5 px-4 py-3.5 md:px-5 border-l border-line-2 first:border-l-0',
                            opens && 'group/cell relative transition-colors duration-150 hover:bg-well/50',
                        )}
                        data-tally-item={it.key}
                    >
                        <dt className={cx('font-mono text-[10px] uppercase tracking-[0.16em] text-faint', cells ? 'leading-snug' : 'whitespace-nowrap')}>{it.label}</dt>
                        {/* A long figure wraps inside its cell rather than run into the next (a seven-digit SCU figure). */}
                        <dd className={cx('m-0 font-bold leading-none tabular-nums tracking-[-0.01em]', cells && 'min-w-0 [overflow-wrap:anywhere]', FIGURE[size], TONE[unread ? 'mute' : it.tone ?? 'ink'])}>
                            {opens ? (
                                <button
                                    type="button"
                                    onClick={it.onSelect}
                                    aria-label={`${it.label} ${unread ? 'Unavailable' : `${n.toLocaleString('en-GB')}${it.floor ? '+' : ''}`}${it.selectWords ? `, ${it.selectWords}` : ''}`}
                                    className={cx('text-left group-hover/cell:underline decoration-1 underline-offset-4', CELL_FOCUS)}
                                    data-tally-open={it.key}
                                >
                                    {figure}
                                    <i aria-hidden="true" className="fa-solid fa-arrow-right ml-2 align-middle text-[10px] text-faint transition-[translate,color] duration-150 group-hover/cell:translate-x-0.5 group-hover/cell:text-ink-2" />
                                </button>
                            ) : figure}
                        </dd>
                    </div>
                );
            })}
        </dl>
    );
}

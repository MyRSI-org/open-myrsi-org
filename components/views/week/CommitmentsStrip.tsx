import React, { useRef } from 'react';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import { cx } from '../../shared/ui/surface/cx';
import type { WeekDayState } from '../../../types';
import { WEEK_DAY_NAMES, WEEK_STATE_WORD } from '../personnel/profile/profileModel';
import type { WeekCell, WeekDayInfo } from './weekModel';
import { cellFillOf, cellWordsOf, dayHeadingOf } from './weekWords';

// =============================================================================
// Seven day cells, Monday to Sunday, one radio group with one tab stop (the arrows, Home and End move the day). A cell is
// filled in its first row's module hue, empty, hatched Not known (a kind partial or failed), or loading. Under it, in Mine
// only, the member's declared week: a thin bar a day, full for usually and half for sometimes; absent when nothing is
// declared.
// =============================================================================

const CELL_WORD: Readonly<Record<WeekCell['state'], string>> = Object.freeze({
    filled: 'Something on', empty: 'Nothing on', unknown: 'Not known', pending: 'Loading',
});

/** At md a label column beside the seven days (1c); under md the days take the width. */
const OUTER = 'flex flex-col gap-1 md:grid md:grid-cols-[118px_minmax(0,1fr)] md:gap-[7px]';
const DAYS = 'grid grid-cols-7 gap-1.5 md:gap-[7px]';
/** A declared day's bar in its well: the bar-fill, 60% on dark as drawn, 70% on light, where 60% stands under 3:1 from the well. */
export const FREE_BAR = 'bg-ok/(--sf-bar-fill)';

export interface CommitmentsStripProps {
    days: readonly WeekDayInfo[];
    cells: readonly WeekCell[];
    zone: string;
    chosen: number;
    today: number;
    onChoose: (index: number) => void;
    /** Mine only: the declared week, Monday first, or null (no track). */
    free: readonly WeekDayState[] | null;
}

export default function CommitmentsStrip({ days, cells, zone, chosen, today, onChoose, free }: CommitmentsStripProps) {
    const cellsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const move = (to: number) => {
        const n = days.length;
        const next = ((to % n) + n) % n;
        onChoose(next);
        cellsRef.current[next]?.focus();
    };
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(chosen + 1); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(chosen - 1); }
        else if (e.key === 'Home') { e.preventDefault(); move(0); }
        else if (e.key === 'End') { e.preventDefault(); move(days.length - 1); }
    };
    const freeWords = free
        ? free.map((s, i) => (s === 0 ? null : `${WEEK_DAY_NAMES[i]} ${WEEK_STATE_WORD[s]}`)).filter((w): w is string => w !== null).join(', ')
        : '';

    return (
        <div className="flex flex-col gap-2" data-week-strip="">
            <div className={cx(OUTER, 'md:items-end')}>
                <MonoLabel size="xs" tone="faint" className="max-md:hidden pb-2" aria-hidden="true">Commitments</MonoLabel>
                <div role="radiogroup" aria-label="Days" onKeyDown={onKeyDown} className={DAYS}>
                    {days.map((d, i) => {
                        const cell = cells[i];
                        const on = i === chosen;
                        const w = cellWordsOf(d.startsMs, zone);
                        const isToday = i === today;
                        return (
                            <button
                                key={d.day}
                                ref={(el) => { cellsRef.current[i] = el; }}
                                type="button"
                                role="radio"
                                aria-checked={on}
                                aria-label={`${dayHeadingOf(d.startsMs, zone)}${isToday ? ', today' : ''}: ${CELL_WORD[cell?.state ?? 'pending']}`}
                                tabIndex={on ? 0 : -1}
                                data-week-cell={cell?.state ?? 'pending'}
                                data-week-day={d.day}
                                onClick={() => onChoose(i)}
                                className="group flex h-11 min-w-0 flex-col justify-end gap-1.5 rounded-md outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line md:h-auto"
                            >
                                <span className={cx(
                                    'flex items-center justify-center gap-1 font-mono text-[9.5px] leading-none uppercase tracking-[0.08em] whitespace-nowrap',
                                    on ? 'font-semibold text-accent' : 'text-faint group-hover:text-ink-2',
                                )}>
                                    {isToday && <span aria-hidden="true" data-week-today="" className="size-1 shrink-0 rounded-full bg-accent" />}
                                    <span>{w.weekday}</span>
                                    <span className="tabular-nums">{w.date}</span>
                                </span>
                                <span
                                    aria-hidden="true"
                                    className={cx(
                                        'block h-[18px] w-full rounded-[4px] md:h-[22px]',
                                        cell?.state === 'filled' && cell.kind ? cellFillOf(cell.kind) : null,
                                        cell?.state === 'empty' && 'bg-well',
                                        cell?.state === 'unknown' && 'bg-well sf-hatch',
                                        (cell === undefined || cell.state === 'pending') && 'bg-well animate-pulse',
                                        on && 'ring-2 ring-accent ring-offset-1 ring-offset-ground',
                                    )}
                                />
                            </button>
                        );
                    })}
                </div>
            </div>
            {free && (
                <div className={cx(OUTER, 'md:items-center')} role="img" aria-label={`You said free: ${freeWords}`} data-week-free="">
                    <MonoLabel size="xs" tone="faint" aria-hidden="true">You said free</MonoLabel>
                    <div className={DAYS} aria-hidden="true">
                        {free.map((s, i) => (
                            <span key={WEEK_DAY_NAMES[i]} data-free-day={s} className="relative block h-2 overflow-hidden rounded-[3px] bg-well">
                                {s !== 0 && <span className={cx('absolute inset-y-0 left-0', FREE_BAR, s === 1 ? 'right-0' : 'right-1/2')} />}
                            </span>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

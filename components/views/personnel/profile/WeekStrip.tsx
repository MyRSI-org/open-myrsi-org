import React, { useCallback, useRef, useState } from 'react';
import type { WeekDayState } from '../../../../types';
import { cx } from '../../../shared/ui/surface/cx';
import { WEEK_DAY_LETTERS, WEEK_DAY_NAMES, WEEK_STATE_WORD, nextDayState, sevenDays } from './profileModel';

/**
 * The usual week (pass [#1q] "7 bars · declared, not measured"). Seven days, Monday first, each none
 * / usually / sometimes: the member's own declaration, never inferred from anything the app saw them
 * do.
 *
 * Editable (an `onChange` is given): seven `aria-pressed` buttons in one row, one tab stop (roving
 * focus: arrows, Home, End), a tap cycling none → usually → sometimes → none. Read-only: a list the
 * profile draws. Shape carries the state as well as colour: usually is a full bar, sometimes a
 * half bar, none an empty well.
 */

function Bar({ state, className }: { state: WeekDayState; className: string }) {
    return (
        <span
            aria-hidden="true"
            data-day-state={state}
            className={cx(
                'relative block shrink-0 overflow-hidden rounded-[4px] border',
                state === 0 ? 'bg-well border-line' : 'bg-accent-soft border-accent-line',
                className,
            )}
        >
            {state !== 0 && (
                <span className={cx('absolute inset-x-0 bottom-0 bg-accent', state === 1 ? 'top-0' : 'top-1/2')} />
            )}
        </span>
    );
}

function Legend({ states }: { states: readonly WeekDayState[] }) {
    const show1 = states.includes(1);
    const show2 = states.includes(2);
    if (!show1 && !show2) return null;
    return (
        <div aria-hidden="true" className="flex items-center gap-3 font-mono text-[10px] leading-none uppercase tracking-[0.12em] text-faint">
            {show1 && <span className="inline-flex items-center gap-1.5"><Bar state={1} className="size-2.5" />Usually</span>}
            {show2 && <span className="inline-flex items-center gap-1.5"><Bar state={2} className="size-2.5" />Sometimes</span>}
        </div>
    );
}

export interface WeekStripProps {
    /** Seven day states, Monday first (anything else reads as none). */
    days: readonly WeekDayState[] | null | undefined;
    /** Makes the strip editable: called with the seven days after a tap. */
    onChange?: (days: WeekDayState[]) => void;
    /** The group's accessible name. */
    label?: string;
    /** Prefix for the day buttons' ids (`${id}-d0` … `${id}-d6`), so a caller can move focus to a day. */
    id?: string;
    /** The id of the line that explains the strip (the editor's hint). */
    describedBy?: string;
    /** While a save is out. */
    disabled?: boolean;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const BOTH_STATES: readonly WeekDayState[] = [1, 2];

export default function WeekStrip({ days, onChange, label = 'Usual week', id, describedBy, disabled = false, className = '' }: WeekStripProps) {
    const week = sevenDays(days);
    const [focusIdx, setFocusIdx] = useState(0);
    const buttonsRef = useRef<(HTMLButtonElement | null)[]>([]);

    const cycle = useCallback((i: number) => {
        if (!onChange || disabled) return;
        const next = sevenDays(days);
        next[i] = nextDayState(next[i]);
        onChange(next);
    }, [days, onChange, disabled]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
        let to: number;
        switch (e.key) {
            case 'ArrowRight': case 'ArrowDown': to = (i + 1) % 7; break;
            case 'ArrowLeft': case 'ArrowUp': to = (i + 6) % 7; break;
            case 'Home': to = 0; break;
            case 'End': to = 6; break;
            default: return;
        }
        e.preventDefault();
        setFocusIdx(to);
        buttonsRef.current[to]?.focus();
    }, []);

    if (!onChange) {
        return (
            <div className={cx('flex flex-col gap-2', className)}>
                <ul role="list" aria-label={label} className="flex gap-[3px]">
                    {week.map((d, i) => (
                        <li key={WEEK_DAY_NAMES[i]} className="flex-1 min-w-0 flex flex-col items-center gap-[5px]">
                            <span aria-hidden="true" className="font-mono text-[9.5px] leading-none text-faint">{WEEK_DAY_LETTERS[i]}</span>
                            <Bar state={d} className="w-full h-[26px]" />
                            <span className="sr-only">{`${WEEK_DAY_NAMES[i]}: ${WEEK_STATE_WORD[d]}`}</span>
                        </li>
                    ))}
                </ul>
                <Legend states={week} />
            </div>
        );
    }

    return (
        <div className={cx('flex flex-col gap-2', className)}>
            <div role="group" aria-label={label} aria-describedby={describedBy} className="flex gap-[3px]">
                {week.map((d, i) => (
                    <button
                        key={WEEK_DAY_NAMES[i]}
                        type="button"
                        id={id ? `${id}-d${i}` : undefined}
                        ref={(el) => { buttonsRef.current[i] = el; }}
                        aria-pressed={d === 0 ? false : d === 1 ? true : 'mixed'}
                        aria-label={`${WEEK_DAY_NAMES[i]}: ${WEEK_STATE_WORD[d]}`}
                        tabIndex={i === focusIdx ? 0 : -1}
                        disabled={disabled}
                        onClick={() => cycle(i)}
                        onFocus={() => setFocusIdx(i)}
                        onKeyDown={(e) => onKeyDown(e, i)}
                        className={cx(
                            'flex-1 min-w-0 min-h-11 flex flex-col items-center justify-end gap-[5px] rounded-md px-0.5 pt-1 pb-0.5 cursor-pointer',
                            'hover:bg-panel-2 transition-colors duration-150 motion-reduce:transition-none disabled:opacity-50 disabled:pointer-events-none',
                            FOCUS,
                        )}
                    >
                        <span aria-hidden="true" className="font-mono text-[9.5px] leading-none text-faint">{WEEK_DAY_LETTERS[i]}</span>
                        <Bar state={d} className="w-full h-[22px]" />
                    </button>
                ))}
            </div>
            <Legend states={BOTH_STATES} />
        </div>
    );
}

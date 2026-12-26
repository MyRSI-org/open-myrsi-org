import React, { useRef } from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_ATTENDANCE, ATTENDANCE_WORDS, type AcademyAttendance } from '../../../../lib/academy';

/**
 * One learner's attendance on the run: Present · Late · Absent · Excused, a radio row in the kit Segmented's look. The kit
 * Segmented holds two or three choices, and attendance is four words, so this is its four-word twin: `role="radiogroup"`,
 * each word a radio, the arrow keys moving between them (roving tabindex), a tap the choice. The caller saves each tap at
 * once; nothing is held here. None checked is "not marked".
 */
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CHECKED: Readonly<Record<AcademyAttendance, string>> = {
    present: 'bg-ok/10 text-ok border-ok/40',
    late: 'bg-warn/10 text-warn border-warn/40',
    absent: 'bg-panel text-ink border-line-strong',
    excused: 'bg-panel text-ink-2 border-line-strong',
};

export default function AttendanceMarks({ value, onChange, label, busy, className }: {
    value: AcademyAttendance | null;
    onChange: (mark: AcademyAttendance) => void;
    /** The group's name: whose attendance it is ("Attendance for Mira Sovik"). */
    label: string;
    busy?: boolean;
    className?: string;
}) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const focusIndex = value === null ? 0 : ACADEMY_ATTENDANCE.indexOf(value);
    const move = (from: number, by: number) => {
        const to = (from + by + ACADEMY_ATTENDANCE.length) % ACADEMY_ATTENDANCE.length;
        buttonsRef.current[to]?.focus();
        onChange(ACADEMY_ATTENDANCE[to]);
    };
    return (
        <div role="radiogroup" aria-label={label} aria-busy={busy ? 'true' : undefined}
            className={cx('inline-flex max-w-full items-center rounded-lg border border-line bg-well p-[3px]', className)} data-testid="attendance-marks">
            {ACADEMY_ATTENDANCE.map((mark, i) => {
                const checked = value === mark;
                return (
                    <button
                        key={mark}
                        ref={(el) => { buttonsRef.current[i] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={i === focusIndex ? 0 : -1}
                        onClick={() => { if (!checked) onChange(mark); }}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(i, 1); }
                            if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(i, -1); }
                        }}
                        className={cx(
                            'inline-flex min-h-7 items-center justify-center whitespace-nowrap rounded-md border px-2 text-[12px] font-semibold leading-none transition-[background-color,color] duration-150 max-md:min-h-11 max-md:px-2.5',
                            FOCUS,
                            checked ? CHECKED[mark] : 'border-transparent bg-transparent text-mute hover:text-ink',
                        )}
                    >
                        {ATTENDANCE_WORDS[mark]}
                    </button>
                );
            })}
        </div>
    );
}

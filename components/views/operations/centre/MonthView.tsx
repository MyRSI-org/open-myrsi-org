import React, { useMemo, useRef, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import {
    inviteNameOf, isWithheld, monthWeeks, MONTH_WORDS, opsByDay, startMsOf, WEEKDAY_WORDS, zonedParts, type LaneClock, type ZonedParts,
} from '../../../../lib/operations/lanes';
import { wallTimeToIso } from '../create/createModel';
import { FOCUS } from './LaneRow';
import { CalendarEvent, CalendarOrgEvent } from './CalendarEventPopover';
import type { OrgEventRow } from '../../../../lib/events';
import { EVENT_CHIP, EVENT_LINE, eventChipLine, eventsByDay } from './calendarEvents';
import { chipLine, flewOn, TONE_EDGE, TONE_LINE, useCalendarCtl } from './calendarCtl';
import { useMyCommends } from './useMyCommends';
import { dayBefore, dayKeyOf, dayWords, headOpName, minuteClock, shortOpName, weekdayOf, type DayCursor, type MonthCursor } from './centreModel';

export interface MonthViewProps {
    ops: readonly HydratedOperation[];
    clock: LaneClock;
    cursor: MonthCursor;
    /** Today in the viewer's zone (the cell drawn as today). */
    today: Pick<ZonedParts, 'year' | 'month' | 'day'>;
    /** Joint operations the viewer's org is invited to and has not accepted: drawn as the invite, never opened from here. */
    invites?: readonly HydratedOperation[];
    /**
     * v16 Events EB: the org's events this month (the server's month read), drawn beside the operations, each opening its own
     * page. Null while that read is not known (in flight or failed): the month is never said to be empty then.
     */
    events?: readonly OrgEventRow[] | null;
    /** False when the month read answered its 200 (capped): the month is never said to be empty then. */
    eventsWhole?: boolean;
}

const MAX_IN_CELL = 3;
const NO_EVENTS: readonly OrgEventRow[] = [];

/**
 * The month: the operations on the days they start, in the viewer's zone, the viewer's own part marked. A member's
 * record is not scored here. A day's number shows that day; a creator's "+" starts a new operation on it; the staff
 * drop an operation on another day to move it there at the same time. A joint invite the org has not answered is
 * drawn as the invite (dashed), for the staff who may answer it in the rail. On a narrow column it is the same
 * month as a list of the days that have something on.
 */
export default function MonthView({ ops, clock, cursor, today, invites = [], events = [], eventsWhole = true }: MonthViewProps) {
    const ctl = useCalendarCtl();
    const tz = clock.timeZone ?? null;
    const [opened, setOpened] = useState<Set<string>>(() => new Set());
    const [over, setOver] = useState<string | null>(null);
    const weeks = useMemo(() => monthWeeks(cursor.year, cursor.month), [cursor]);
    // Stable keys for the grid: a week by its first date, a day by its date, the padding by its place.
    const grid = useMemo(() => weeks.map((week) => {
        const first = week.find((d) => d !== null) ?? 0;
        return { key: `w${first}`, cells: week.map((day, i) => ({ key: day === null ? `w${first}-pad${i}` : `d${day}`, day })) };
    }), [weeks]);
    const byDay = useMemo(() => opsByDay(ops, tz), [ops, tz]);
    // The viewer's own commends, asked for only when the month draws something they flew.
    const commends = useMyCommends(useMemo(() => ops.some(flewOn), [ops]));
    const invitesByDay = useMemo(() => opsByDay(invites, tz), [invites, tz]);
    const evByDay = useMemo(() => eventsByDay(events ?? NO_EVENTS, tz), [events, tz]);
    const cell = (day: number): DayCursor => ({ year: cursor.year, month: cursor.month, day });
    const key = (day: number) => dayKeyOf(cell(day));
    const isToday = (day: number) => cursor.year === today.year && cursor.month === today.month && day === today.day;
    const past = (day: number) => dayBefore(cell(day), { year: today.year, month: today.month, day: today.day });
    // The grid is one tab stop (the keyboard's day: today, else the 1st, else the last one focused); the arrows, Home and
    // End move between days, and the day's own controls (its number, its "+", its operations) are the ones Tab reaches.
    const gridRef = useRef<HTMLDivElement>(null);
    const ym = key(1).slice(0, 7);
    const lastDay = new Date(Date.UTC(cursor.year, cursor.month, 0)).getUTCDate();
    const [focusDay, setFocusDay] = useState<{ ym: string; day: number } | null>(null);
    const activeDay = focusDay && focusDay.ym === ym ? focusDay.day : cursor.year === today.year && cursor.month === today.month ? today.day : 1;
    const tabFor = (day: number): number | undefined => (day === activeDay ? undefined : -1);
    const onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const t = e.target as HTMLElement;
        if (t.tagName !== 'BUTTON' || !t.closest('[role="gridcell"]') || t.closest('[data-testid="calendar-popover"]') || t.closest('[data-testid="calendar-event-popover"]')) return;
        const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const wd = weekdayOf(cell(activeDay));
        const next = e.key in step ? activeDay + step[e.key] : e.key === 'Home' ? activeDay - wd : e.key === 'End' ? activeDay + 6 - wd : null;
        if (next === null) return;
        e.preventDefault();
        const day = Math.min(Math.max(next, 1), lastDay);
        setFocusDay({ ym, day });
        gridRef.current?.querySelector<HTMLElement>(`[data-day-head="${day}"]`)?.focus();
    };
    const daysWithOps = weeks.flat().filter((d): d is number => d !== null && ((byDay.get(key(d))?.length ?? 0) + (invitesByDay.get(key(d))?.length ?? 0) + (evByDay.get(key(d))?.length ?? 0)) > 0);

    // A drop keeps the time of day: the operation moves to the day it was dropped on.
    const drop = async (e: React.DragEvent, day: number) => {
        e.preventDefault();
        setOver(null);
        const id = ctl.dragging;
        ctl.setDragging(null);
        const op = id ? ops.find((o) => o.id === id) : null;
        const start = op ? startMsOf(op) : null;
        if (!op || start === null) return;
        const p = zonedParts(start, tz);
        const iso = wallTimeToIso(key(day), minuteClock(p.hour * 60 + p.minute), tz);
        if (!iso || Date.parse(iso) === start) return;
        await ctl.onMoveTo(op, iso, true);
    };

    const chip = (op: HydratedOperation, tabIndex?: number) => {
        const { line, tone } = chipLine(op, tz, ctl.nowMs, commends);
        return (
            <CalendarEvent key={op.id} op={op} tabIndex={tabIndex} className={cx('w-full rounded-[7px] border-l-2 px-1.5 py-1.5', TONE_EDGE[tone])}>
                <span className="block truncate text-[10.5px] font-bold uppercase leading-tight text-ink-2">
                    {isWithheld(op) ? 'Classified' : headOpName(op.name)}
                </span>
                <span className={cx('block truncate mt-1 font-mono text-[9.5px] uppercase leading-none tracking-normal', TONE_LINE[tone])}>{line}</span>
            </CalendarEvent>
        );
    };
    // An org event: its own chip and popover, never an operation's (it opens the event's page).
    const eventChip = (ev: OrgEventRow, tabIndex?: number, testId?: string) => (
        <CalendarOrgEvent key={`event-${ev.id}`} event={ev} tabIndex={tabIndex} testId={testId} className={cx('w-full px-1.5 py-1.5', EVENT_CHIP)}>
            <span className="flex min-w-0 items-center gap-1 text-[10.5px] font-semibold leading-tight text-ink-2">
                <i className="fa-regular fa-calendar-check shrink-0 text-[9px] text-info" aria-hidden="true" />
                <span className="truncate">{ev.title}</span>
            </span>
            <span className={cx('block truncate mt-1 font-mono text-[9.5px] uppercase leading-none tracking-normal', EVENT_LINE)}>{eventChipLine(ev, tz)}</span>
        </CalendarOrgEvent>
    );
    // The invite (1j's dashed "+ BLACKWATER INVITE"): a reminder, answered in the rail, never opened (the host refuses until the org accepts).
    const inviteChip = (op: HydratedOperation) => (
        <span
            key={`invite-${op.id}`}
            data-testid="month-invite"
            title={`Joint op invite: ${inviteNameOf(op)}`}
            className="block w-full break-words rounded-[7px] border border-dashed border-info/40 px-1.5 py-1.5 font-mono text-[9.5px] font-bold uppercase leading-tight tracking-[0.06em] text-info"
        >
            + {shortOpName(inviteNameOf(op))} invite
        </span>
    );

    return (
        <section aria-label="The month" className="flex flex-col gap-3" data-testid="month-view">
            {/* The grid, Monday first, as drawn. */}
            <div ref={gridRef} className="@max-[40rem]:hidden" role="grid" aria-label={`${MONTH_WORDS[cursor.month - 1]} ${cursor.year}`} onKeyDown={onGridKey}>
                <div className="grid grid-cols-7 gap-1.5 mb-1.5" role="row">
                    {WEEKDAY_WORDS.map((d) => (
                        <MonoLabel key={d} as="div" size="xs" tone="faint" className="text-center py-1" role="columnheader">{d}</MonoLabel>
                    ))}
                </div>
                <div className="flex flex-col gap-1.5">
                    {grid.map((week) => (
                        <div key={week.key} className="grid grid-cols-7 gap-1.5" role="row">
                            {week.cells.map(({ key: cellKey, day }) => {
                                if (day === null) return <div key={cellKey} role="gridcell" aria-hidden="true" />;
                                const list = byDay.get(key(day)) ?? [];
                                const dayInvites = invitesByDay.get(key(day)) ?? [];
                                const showAll = opened.has(key(day));
                                const shown = showAll ? list : list.slice(0, MAX_IN_CELL);
                                // The day's events share the cell's cap: what room the operations leave, the rest behind "+N more".
                                const dayEvents = evByDay.get(key(day)) ?? [];
                                const shownEvents = showAll ? dayEvents : dayEvents.slice(0, Math.max(0, MAX_IN_CELL - shown.length));
                                const hidden = (list.length - shown.length) + (dayEvents.length - shownEvents.length);
                                const today_ = isToday(day);
                                return (
                                    <div
                                        key={cellKey}
                                        role="gridcell"
                                        aria-current={today_ ? 'date' : undefined}
                                        className={cx(
                                            'group/cell min-h-[112px] rounded-[10px] border p-1.5 flex flex-col gap-1.5 motion-safe:transition-colors duration-150',
                                            over === key(day) ? 'border-accent border-dashed bg-accent-soft/40' : today_ ? 'border-accent-line bg-accent-soft/30' : 'border-line-2 bg-panel/60',
                                        )}
                                        onDragOver={ctl.dragging ? (e) => { e.preventDefault(); if (over !== key(day)) setOver(key(day)); } : undefined}
                                        onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(null); }}
                                        onDrop={ctl.dragging ? (e) => { void drop(e, day); } : undefined}
                                        onFocus={() => { if (day !== activeDay) setFocusDay({ ym, day }); }}
                                    >
                                        {/* One height for every day's head, with or without its "+" (the rows stay level). */}
                                        <div className="flex h-5 items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => ctl.onDay(cell(day))}
                                                aria-label={`${dayWords(cell(day))}, show the day`}
                                                data-day-head={day}
                                                tabIndex={tabFor(day)}
                                                className={cx('rounded-sm font-mono text-[11px] leading-none hover:text-ink', today_ ? 'text-accent font-bold' : 'text-faint', FOCUS)}
                                            >
                                                {day}
                                            </button>
                                            {today_ && <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] leading-none rounded-[4px] bg-accent text-on-accent px-1.5 py-[3px]">Today</span>}
                                            {ctl.canCreate && !past(day) && (
                                                <button
                                                    type="button"
                                                    onClick={() => ctl.onNewAt(cell(day), null)}
                                                    aria-label={`New operation on ${dayWords(cell(day))}`}
                                                    data-testid="calendar-new-day"
                                                    tabIndex={tabFor(day)}
                                                    className={cx(
                                                        'ml-auto grid size-5 place-items-center rounded-[5px] text-faint hover:bg-accent-soft hover:text-accent',
                                                        'opacity-0 group-hover/cell:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 motion-safe:transition-opacity',
                                                        FOCUS,
                                                    )}
                                                >
                                                    <i className="fa-solid fa-plus text-[9px]" aria-hidden="true" />
                                                </button>
                                            )}
                                        </div>
                                        {shown.map((o) => chip(o, tabFor(day)))}
                                        {shownEvents.map((ev) => eventChip(ev, tabFor(day)))}
                                        {hidden > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setOpened((s) => new Set(s).add(key(day)))}
                                                tabIndex={tabFor(day)}
                                                className={cx('text-left font-mono text-[9.5px] uppercase tracking-[0.08em] text-dim hover:text-ink rounded-sm', FOCUS)}
                                            >
                                                +{hidden} more
                                            </button>
                                        )}
                                        {dayInvites.map(inviteChip)}
                                    </div>
                                );
                            })}
                        </div>
                    ))}
                </div>
            </div>

            {/* The same month as a list on a narrow column. */}
            <ol className="hidden @max-[40rem]:flex flex-col gap-3" aria-label={`${MONTH_WORDS[cursor.month - 1]} ${cursor.year}, the days with operations`}>
                {daysWithOps.length === 0 && events !== null && eventsWhole && <li className="text-[12.5px] text-dim">Nothing on this month.</li>}
                {daysWithOps.map((day) => (
                    <li key={day} className="flex gap-3">
                        <button
                            type="button"
                            onClick={() => ctl.onDay(cell(day))}
                            aria-label={`${dayWords(cell(day))}, show the day`}
                            className={cx('w-9 self-start rounded-sm pt-1 text-left font-mono text-[12px] leading-none', isToday(day) ? 'text-accent font-bold' : 'text-faint', FOCUS)}
                        >
                            {day}
                        </button>
                        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                            {(byDay.get(key(day)) ?? []).map((o) => chip(o))}
                            {(evByDay.get(key(day)) ?? []).map((ev) => eventChip(ev, undefined, 'calendar-list-event'))}
                            {(invitesByDay.get(key(day)) ?? []).map(inviteChip)}
                        </div>
                    </li>
                ))}
            </ol>
        </section>
    );
}

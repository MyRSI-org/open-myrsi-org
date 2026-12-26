import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { cx } from '../../../shared/ui/surface/cx';
import { isWithheld, MONTH_WORDS, opsByDay, seatWords, startMsOf, zonedParts, type LaneClock } from '../../../../lib/operations/lanes';
import { wallTimeToIso } from '../create/createModel';
import { FOCUS } from './LaneRow';
import MonthView from './MonthView';
import { CalendarEvent, CalendarOrgEvent } from './CalendarEventPopover';
import type { OrgEventRow } from '../../../../lib/events';
import { EVENT_CHIP, EVENT_LINE, eventChipLine, eventsByDay } from './calendarEvents';
import { chipLine, TONE_BORDER, TONE_EDGE, TONE_FILL, TONE_LINE, useCalendarCtl } from './calendarCtl';
import {
    SLOT_MINUTES, calendarTitle, dayBefore, dayBlocks, dayKeyOf, dayWords, headOpName, minuteClock, moveCursor, sameDay, showsToday,
    slotAt, weekOf, weekdayWord, type CalendarScale, type DayCursor,
} from './centreModel';

/** An hour of the time grid, in px (a half-hour slot is half of it). */
export const HOUR_PX = 44;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * The calendar's navigation in the view's bar: back and on by a page of the scale (a month, a week, a day), the
 * page's title, and Today once you have moved off it.
 */
export function CalendarNav({ cursor, scale, today, onChange, className }: {
    cursor: DayCursor;
    scale: CalendarScale;
    today: DayCursor;
    onChange: (next: DayCursor) => void;
    className?: string;
}) {
    const unit = scale === 'month' ? 'month' : scale === 'week' ? 'week' : 'day';
    return (
        <div className={cx('flex items-center gap-1', className)} data-testid="calendar-nav">
            <button type="button" onClick={() => onChange(moveCursor(cursor, scale, -1))} aria-label={`Previous ${unit}`} className={cx('size-8 rounded-lg text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                <i className="fa-solid fa-chevron-left text-[11px]" aria-hidden="true" />
            </button>
            <h2 className="min-w-[124px] text-center text-[14px] font-semibold text-ink whitespace-nowrap tabular-nums" aria-live="polite">
                {calendarTitle(cursor, scale, MONTH_WORDS)}
            </h2>
            <button type="button" onClick={() => onChange(moveCursor(cursor, scale, 1))} aria-label={`Next ${unit}`} className={cx('size-8 rounded-lg text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                <i className="fa-solid fa-chevron-right text-[11px]" aria-hidden="true" />
            </button>
            {!showsToday(cursor, scale, today) && (
                <button type="button" onClick={() => onChange(today)} className={cx('ml-1 font-mono text-[10px] uppercase tracking-[0.12em] text-accent hover:text-accent-hover rounded-sm', FOCUS)}>
                    Today
                </button>
            )}
        </div>
    );
}

export interface CalendarViewProps {
    scale: CalendarScale;
    cursor: DayCursor;
    today: DayCursor;
    ops: readonly HydratedOperation[];
    /** Joint invites the viewer's org may answer (the month draws them dashed). */
    invites?: readonly HydratedOperation[];
    /**
     * v16 Events EB: the org's events on the page (the server's month read), drawn apart from the operations. Null while that
     * read is not known (in flight or failed): the operations are drawn, and no view says the page is empty.
     */
    events?: readonly OrgEventRow[] | null;
    /** False when the month read answered its 200 (capped): the page may hold events it did not send, so no view says it is empty. */
    eventsWhole?: boolean;
    clock: LaneClock;
}

const NO_EVENTS: readonly OrgEventRow[] = [];

/** The calendar: the month (1j), or a week or a day on a time grid. The CalendarCtlProvider is the centre's. */
export default function CalendarView({ scale, cursor, today, ops, invites = [], events = [], eventsWhole = true, clock }: CalendarViewProps) {
    if (scale === 'month') {
        return <MonthView ops={ops} invites={invites} events={events} eventsWhole={eventsWhole} clock={clock} cursor={{ year: cursor.year, month: cursor.month }} today={today} />;
    }
    const days = scale === 'week' ? weekOf(cursor) : [cursor];
    const byDay = opsByDay(ops, clock.timeZone ?? null);
    const evByDay = eventsByDay(events ?? NO_EVENTS, clock.timeZone ?? null);
    const empty = events !== null && eventsWhole && days.every((d) => (byDay.get(dayKeyOf(d))?.length ?? 0) === 0 && (evByDay.get(dayKeyOf(d))?.length ?? 0) === 0);
    return (
        <section aria-label={calendarTitle(cursor, scale, MONTH_WORDS)} className="flex flex-col gap-3" data-testid={`calendar-${scale}`}>
            {/* Said, not left to an empty grid (v15's day said so too). On a phone the week's list says it. */}
            {empty && <p className={cx('text-[12.5px] text-dim', scale === 'week' && '@max-[40rem]:hidden')} data-testid="calendar-empty">{scale === 'day' ? 'Nothing on this day.' : 'Nothing on this week.'}</p>}
            <div className={cx(scale === 'week' && '@max-[40rem]:hidden')}>
                <TimeGrid days={days} today={today} ops={ops} events={evByDay} clock={clock} scale={scale} />
            </div>
            {scale === 'week' && <WeekAgenda days={days} today={today} ops={ops} events={evByDay} eventsKnown={events !== null && eventsWhole} clock={clock} />}
        </section>
    );
}

interface Ghost { day: string; minute: number; kind: 'new' | 'move' }

/**
 * A week or a day on the clock. An operation is a block from its start to its end (an hour when it has none), side by
 * side where they overlap. A creator's press on an empty slot starts a new operation there (today's past slots and
 * earlier days start nothing); the staff drag a block to a new time. The day's head opens the day, and its "+" is the
 * keyboard's way to a new one.
 */
function TimeGrid({ days, today, ops, events, clock, scale }: {
    days: DayCursor[]; today: DayCursor; ops: readonly HydratedOperation[]; events: ReadonlyMap<string, OrgEventRow[]>; clock: LaneClock; scale: 'week' | 'day';
}) {
    const ctl = useCalendarCtl();
    const tz = clock.timeZone ?? null;
    const scrollRef = useRef<HTMLDivElement>(null);
    const [ghost, setGhost] = useState<Ghost | null>(null);
    const byDay = useMemo(() => opsByDay(ops, tz), [ops, tz]);
    const blocks = useMemo(() => new Map(days.map((d) => [dayKeyOf(d), dayBlocks(byDay.get(dayKeyOf(d)) ?? [], d, tz, zonedParts)])), [days, byDay, tz]);
    const nowParts = zonedParts(clock.now, tz);
    const nowMin = nowParts.hour * 60 + nowParts.minute;
    const cols = `52px repeat(${days.length}, minmax(0, 1fr))`;
    // Events have a start and no end: not blocks on the clock but a row under the day heads, each at its time.
    const pageHasEvents = days.some((d) => (events.get(dayKeyOf(d))?.length ?? 0) > 0);

    // Open on the first operation of the page (an hour before it), else the working morning.
    const first = Math.min(...[...blocks.values()].flat().map((b) => b.startMin), 8 * 60);
    const pageKey = `${scale}:${dayKeyOf(days[0])}`;
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = Math.max(0, (first / 60 - 1) * HOUR_PX);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scroll only when the page changes: an operation landing must not pull the view away
    }, [pageKey]);

    const slotFor = (e: React.MouseEvent | React.DragEvent, el: HTMLElement): number => slotAt(e.clientY - el.getBoundingClientRect().top, HOUR_PX);
    const creatable = (d: DayCursor, minute: number) => ctl.canCreate && !dayBefore(d, today) && !(sameDay(d, today) && minute + SLOT_MINUTES <= nowMin);

    const onDrop = async (e: React.DragEvent<HTMLDivElement>, d: DayCursor) => {
        e.preventDefault();
        const id = ctl.dragging;
        const minute = slotFor(e, e.currentTarget);
        setGhost(null);
        ctl.setDragging(null);
        const op = id ? ops.find((o) => o.id === id) : null;
        const iso = op ? wallTimeToIso(dayKeyOf(d), minuteClock(minute), tz) : null;
        if (!op || !iso || Date.parse(iso) === startMsOf(op)) return;
        await ctl.onMoveTo(op, iso, true);
    };

    return (
        <div
            ref={scrollRef}
            className="relative max-h-[min(72vh,760px)] overflow-y-auto overscroll-contain rounded-[11px] border border-line bg-panel/60 [scrollbar-gutter:stable]"
            data-op-home={scale === 'week' ? 'calendar-week' : 'calendar-day'}
            data-testid="time-grid"
        >
            <div className="sticky top-0 z-sticky grid border-b border-line-2 bg-chrome/95 backdrop-blur-sm" style={{ gridTemplateColumns: cols }}>
                <span aria-hidden="true" />
                {days.map((d) => {
                    const isToday = sameDay(d, today);
                    const past = dayBefore(d, today);
                    return (
                        <div key={dayKeyOf(d)} className="flex min-w-0 items-center justify-between gap-1 border-l border-line-2 px-2 py-2">
                            {scale === 'week' ? (
                                <button type="button" onClick={() => ctl.onDay(d)} aria-label={`${dayWords(d)}, show the day`} aria-current={isToday ? 'date' : undefined}
                                    className={cx('flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-ghost', FOCUS)}>
                                    <DayHead d={d} isToday={isToday} />
                                </button>
                            ) : (
                                <span className="flex min-w-0 items-center gap-1.5 px-1 py-0.5" aria-current={isToday ? 'date' : undefined}><DayHead d={d} isToday={isToday} /></span>
                            )}
                            {ctl.canCreate && !past && (
                                <button type="button" onClick={() => ctl.onNewAt(d, null)} aria-label={`New operation on ${dayWords(d)}`} data-testid="calendar-new-day"
                                    className={cx('grid size-6 shrink-0 place-items-center rounded-md text-faint hover:bg-accent-soft hover:text-accent', FOCUS)}>
                                    <i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    );
                })}
                {pageHasEvents && (
                    <>
                        <span className="col-start-1 self-start pt-2 pr-2 text-right font-mono text-[9px] uppercase leading-none tracking-[0.08em] text-faint">Events</span>
                        {days.map((d) => (
                            <div key={`events-${dayKeyOf(d)}`} className="flex min-w-0 flex-col gap-1 border-l border-t border-line-2 px-1 py-1" data-testid="calendar-day-events">
                                {(events.get(dayKeyOf(d)) ?? []).map((ev) => (
                                    <CalendarOrgEvent key={ev.id} event={ev} className={cx('w-full px-1.5 py-1', EVENT_CHIP)}>
                                        <span className="block truncate text-[11px] font-semibold leading-tight text-ink-2">{ev.title}</span>
                                        <span className={cx('block truncate mt-0.5 font-mono text-[9px] uppercase leading-tight', EVENT_LINE)}>{eventChipLine(ev, tz)}</span>
                                    </CalendarOrgEvent>
                                ))}
                            </div>
                        ))}
                    </>
                )}
            </div>
            <div className="relative grid" style={{ gridTemplateColumns: cols, height: 24 * HOUR_PX }}>
                <div className="relative" aria-hidden="true">
                    {HOURS.slice(1).map((h) => (
                        <span key={h} className="absolute right-2 -translate-y-1/2 font-mono text-[10px] leading-none text-faint tabular-nums" style={{ top: h * HOUR_PX }}>{pad(h)}:00</span>
                    ))}
                </div>
                {days.map((d) => {
                    const key = dayKeyOf(d);
                    const isToday = sameDay(d, today);
                    const past = dayBefore(d, today);
                    const dayBlocksHere = blocks.get(key) ?? [];
                    const shownGhost = ghost && ghost.day === key ? ghost : null;
                    return (
                        <div
                            key={key}
                            role="group"
                            aria-label={dayWords(d)}
                            data-day={key}
                            data-testid="calendar-day-column"
                            className={cx('relative border-l border-line-2', isToday && 'bg-accent-soft/15', past && 'bg-ground/40')}
                            // The hour lines. The colour tokens are `@theme inline` (no --color-* variable at run time): the surface's own.
                            style={{ backgroundImage: `repeating-linear-gradient(to bottom, var(--sf-line-2) 0 1px, transparent 1px ${HOUR_PX}px)` }}
                            onDragOver={ctl.dragging ? (e) => {
                                e.preventDefault();
                                const minute = slotFor(e, e.currentTarget);
                                if (!ghost || ghost.day !== key || ghost.minute !== minute || ghost.kind !== 'move') setGhost({ day: key, minute, kind: 'move' });
                            } : undefined}
                            onDragLeave={(e) => { if (e.currentTarget === e.target) setGhost(null); }}
                            onDrop={ctl.dragging ? (e) => { void onDrop(e, d); } : undefined}
                        >
                            {ctl.canCreate && !past && (
                                // The slots: a pointer's way to a new operation at a time (the keyboard's is the day's "+").
                                <div
                                    aria-hidden="true"
                                    data-testid="calendar-slots"
                                    className="absolute inset-0 cursor-cell"
                                    onPointerMove={(e) => {
                                        const minute = slotFor(e, e.currentTarget);
                                        if (!creatable(d, minute)) { if (ghost) setGhost(null); return; }
                                        if (!ghost || ghost.day !== key || ghost.minute !== minute) setGhost({ day: key, minute, kind: 'new' });
                                    }}
                                    onPointerLeave={() => setGhost(null)}
                                    onClick={(e) => {
                                        const minute = slotFor(e, e.currentTarget);
                                        if (creatable(d, minute)) ctl.onNewAt(d, minute);
                                    }}
                                />
                            )}
                            {shownGhost && (
                                <div
                                    aria-hidden="true"
                                    data-testid="calendar-ghost"
                                    className="pointer-events-none absolute inset-x-1 z-base rounded-md border border-dashed border-accent-line bg-accent-soft/50 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-accent motion-safe:transition-[top] motion-safe:duration-100"
                                    style={{ top: (shownGhost.minute / 60) * HOUR_PX, height: HOUR_PX / 2 }}
                                >
                                    {shownGhost.kind === 'new' ? '+ ' : 'Move to '}{minuteClock(shownGhost.minute)}
                                </div>
                            )}
                            {dayBlocksHere.map((b) => {
                                const { line, tone } = chipLine(b.op, tz, ctl.nowMs);
                                const height = Math.max(((b.endMin - b.startMin) / 60) * HOUR_PX - 2, 20);
                                return (
                                    <CalendarEvent
                                        key={b.op.id}
                                        op={b.op}
                                        testId="calendar-op"
                                        // An opaque block (the tone is a layer over it): the clock's line runs under it, never through its words.
                                        className={cx('absolute z-2 flex flex-col overflow-hidden rounded-[7px] border-l-2 bg-panel px-1.5 py-1 shadow-sm', TONE_BORDER[tone])}
                                        style={{
                                            top: (b.startMin / 60) * HOUR_PX + 1,
                                            height,
                                            left: `calc(${(b.col / b.cols) * 100}% + 2px)`,
                                            width: `calc(${100 / b.cols}% - 4px)`,
                                        }}
                                    >
                                        <span aria-hidden="true" className={cx('pointer-events-none absolute inset-0', TONE_FILL[tone])} />
                                        {/* A day has the room for the whole name and the seats; a week shows the head. */}
                                        <span className="relative block truncate text-[11px] font-bold uppercase leading-tight text-ink-2">
                                            {isWithheld(b.op) ? 'Classified' : scale === 'day' ? b.op.name : headOpName(b.op.name)}
                                        </span>
                                        {/* A short block has no room for its line; a screen reader still hears the time. */}
                                        <span className={cx(height >= 34 ? 'relative block truncate mt-0.5 font-mono text-[9px] uppercase leading-tight' : 'sr-only', TONE_LINE[tone])}>{line || minuteClock(b.startMin)}</span>
                                        {scale === 'day' && height >= 56 && seatWords(b.op.seatSummary) && (
                                            <span className="relative block truncate mt-1 font-mono text-[9px] uppercase leading-tight text-faint">{seatWords(b.op.seatSummary)}</span>
                                        )}
                                    </CalendarEvent>
                                );
                            })}
                            {isToday && (
                                <div aria-hidden="true" data-testid="calendar-now" className="pointer-events-none absolute inset-x-0 z-base h-0.5 bg-risk" style={{ top: (nowMin / 60) * HOUR_PX }}>
                                    <span className="absolute -left-1 -top-[3px] size-2 rounded-full bg-risk" />
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function DayHead({ d, isToday }: { d: DayCursor; isToday: boolean }) {
    return (
        <>
            <span className={cx('font-mono text-[10px] uppercase tracking-[0.1em]', isToday ? 'text-accent font-bold' : 'text-faint')}>{weekdayWord(d)}</span>
            <span className={cx('grid h-6 min-w-6 place-items-center rounded-full px-1 font-mono text-[12px] tabular-nums', isToday ? 'bg-accent text-on-accent font-bold' : 'text-ink-2')}>{d.day}</span>
        </>
    );
}

/** The week on a narrow column: its days as a list, each with its operations (and, for a creator, a new one). */
function WeekAgenda({ days, today, ops, events, eventsKnown, clock }: {
    days: DayCursor[]; today: DayCursor; ops: readonly HydratedOperation[]; events: ReadonlyMap<string, OrgEventRow[]>; eventsKnown: boolean; clock: LaneClock;
}) {
    const ctl = useCalendarCtl();
    const tz = clock.timeZone ?? null;
    const byDay = useMemo(() => opsByDay(ops, tz), [ops, tz]);
    const shown = days.filter((d) => (byDay.get(dayKeyOf(d))?.length ?? 0) > 0 || (events.get(dayKeyOf(d))?.length ?? 0) > 0 || (ctl.canCreate && !dayBefore(d, today)));
    return (
        <ol className="hidden @max-[40rem]:flex flex-col gap-3" aria-label="The week, day by day" data-testid="calendar-week-list">
            {shown.length === 0 && eventsKnown && <li className="text-[12.5px] text-dim">Nothing on this week.</li>}
            {shown.map((d) => {
                const list = byDay.get(dayKeyOf(d)) ?? [];
                const isToday = sameDay(d, today);
                return (
                    <li key={dayKeyOf(d)} className="flex gap-3">
                        <button type="button" onClick={() => ctl.onDay(d)} aria-label={`${dayWords(d)}, show the day`}
                            className={cx('w-11 shrink-0 self-start rounded-md pt-1 text-left font-mono text-[10px] uppercase leading-tight', isToday ? 'text-accent font-bold' : 'text-faint', FOCUS)}>
                            {weekdayWord(d)}<span className="block text-[13px]">{d.day}</span>
                        </button>
                        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                            {list.map((op) => {
                                const { line, tone } = chipLine(op, tz, ctl.nowMs);
                                return (
                                    <CalendarEvent key={op.id} op={op} testId="calendar-list-op" className={cx('w-full rounded-[7px] border-l-2 px-2 py-2', TONE_EDGE[tone])}>
                                        <span className="block truncate text-[12px] font-bold uppercase leading-tight text-ink-2">{isWithheld(op) ? 'Classified' : headOpName(op.name)}</span>
                                        <span className={cx('block truncate mt-1 font-mono text-[9.5px] uppercase leading-none', TONE_LINE[tone])}>{line}</span>
                                    </CalendarEvent>
                                );
                            })}
                            {(events.get(dayKeyOf(d)) ?? []).map((ev) => (
                                <CalendarOrgEvent key={ev.id} event={ev} testId="calendar-list-event" className={cx('w-full px-2 py-2', EVENT_CHIP)}>
                                    <span className="block truncate text-[12px] font-semibold leading-tight text-ink-2">{ev.title}</span>
                                    <span className={cx('block truncate mt-1 font-mono text-[9.5px] uppercase leading-none', EVENT_LINE)}>{eventChipLine(ev, tz)}</span>
                                </CalendarOrgEvent>
                            ))}
                            {ctl.canCreate && !dayBefore(d, today) && (
                                <button type="button" onClick={() => ctl.onNewAt(d, null)} aria-label={`New operation on ${dayWords(d)}`}
                                    className={cx('self-start inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-dim hover:text-accent', FOCUS)}>
                                    <i className="fa-solid fa-plus text-[9px]" aria-hidden="true" /> New
                                </button>
                            )}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}

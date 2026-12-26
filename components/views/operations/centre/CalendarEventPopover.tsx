import React, { useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { OperationStatus } from '../../../../types';
import { ActionButton, MonoLabel, Popover, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { clock24, endMsOf, isWithheld, startMsOf, zonedParts } from '../../../../lib/operations/lanes';
import { moveLabel, type CommandMove } from '../shell/shellModel';
import { normalizeClock, wallTimeToIso } from '../create/createModel';
import { FOCUS } from './LaneRow';
import { dayKeyOf, dayWords, headOpName, minuteClock, opCaptureMark } from './centreModel';
import { calendarControlsOf, useCalendarCtl } from './calendarCtl';
import { mayAddToCalendar, saveCalendarFile, saveOperationCalendarFile } from '../shell/addToCalendar';
import type { OrgEventRow } from '../../../../lib/events';
import { eventCalendarFile, eventCalendarFileName } from '../../../../lib/opCalendarFile';
import { ANSWER_WORDS, eventLink } from '../../events/eventsModel';

const STATUS_WORD: Readonly<Record<string, string>> = Object.freeze({
    [OperationStatus.Planning]: 'Draft', [OperationStatus.Scheduled]: 'Scheduled', [OperationStatus.Active]: 'Live', [OperationStatus.Concluded]: 'Closed',
});

const pad = (n: number): string => String(n).padStart(2, '0');

/** "Tue 15 Sep · 20:00–22:00" in the viewer's zone. */
function whenLine(op: HydratedOperation, timeZone: string | null): string {
    const start = startMsOf(op);
    if (start === null) return 'No date set';
    const s = zonedParts(start, timeZone);
    const end = endMsOf(op);
    const until = end !== null && end > start ? `–${clock24(end, timeZone)}` : '';
    return `${dayWords({ year: s.year, month: s.month, day: s.day })} · ${pad(s.hour)}:${pad(s.minute)}${until}`;
}

export interface CalendarEventProps {
    op: HydratedOperation;
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
    /** The test hook the month's chips have always had. */
    testId?: string;
    /** -1 outside the month grid's current day (one tab stop per grid; the arrows move between days). */
    tabIndex?: number;
}

/**
 * An operation on the calendar. For someone with nothing to do to it, a press opens it. For the staff (and a live
 * deputy) the press opens its popover: Publish, Go live, Close or Reopen as the header offers them, the time it
 * moves to, and the way in. The staff drag it to a new time, too.
 */
export function CalendarEvent({ op, className, style, children, testId = 'month-op', tabIndex }: CalendarEventProps) {
    const ctl = useCalendarCtl();
    const { moves, canMove } = calendarControlsOf(op, ctl);
    const [open, setOpen] = useState(false);
    const drag = canMove && op.scheduledStart
        ? {
            draggable: true,
            onDragStart: (e: React.DragEvent) => {
                try {
                    e.dataTransfer.setData('text/plain', op.id);
                    e.dataTransfer.effectAllowed = 'move';
                } catch {
                    // jsdom and older engines: the id rides the calendar's own state.
                }
                ctl.setDragging(op.id);
            },
            onDragEnd: () => ctl.setDragging(null),
        }
        : {};
    const base = cx('text-left hover:brightness-125 motion-safe:transition-[filter,opacity] duration-150', ctl.dragging === op.id && 'opacity-50', FOCUS, className);

    if (moves.length === 0 && !canMove) {
        return (
            <button type="button" onClick={() => ctl.onOpen(op)} data-testid={testId} data-op={op.id} {...opCaptureMark(op)} className={base} style={style} tabIndex={tabIndex}>
                {children}
            </button>
        );
    }
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            placement="bottom-start"
            label={isWithheld(op) ? 'Operation' : headOpName(op.name)}
            className="w-[min(304px,calc(100vw-32px))]"
            trigger={(p) => (
                <button {...p} type="button" data-testid={testId} data-op={op.id} {...opCaptureMark(op)} className={base} style={style} tabIndex={tabIndex} {...drag}>
                    {children}
                </button>
            )}
        >
            {open && <EventPanel op={op} moves={moves} canMove={canMove} onDone={() => setOpen(false)} />}
        </Popover>
    );
}

/** The popover: what it is and when, the status moves, the new time, and the way in. */
function EventPanel({ op, moves, canMove, onDone }: { op: HydratedOperation; moves: CommandMove[]; canMove: boolean; onDone: () => void }) {
    const ctl = useCalendarCtl();
    const tz = ctl.timeZone;
    const start = startMsOf(op);
    const wall = start === null ? null : zonedParts(start, tz);
    const [date, setDate] = useState(() => (wall ? dayKeyOf({ year: wall.year, month: wall.month, day: wall.day }) : ''));
    const [time, setTime] = useState(() => (wall ? minuteClock(wall.hour * 60 + wall.minute) : ''));
    const [busy, setBusy] = useState<string | null>(null);
    const [words, setWords] = useState<string | null>(null);

    const settle = (result: string | null) => {
        if (result === null) {
            onDone();
            return;
        }
        if (result) setWords(result);
    };
    const runMove = async (m: CommandMove) => {
        setBusy(m.move);
        setWords(null);
        try {
            settle(await ctl.onStatus(op, m));
        } finally {
            setBusy(null);
        }
    };
    const moveTime = async (e: React.FormEvent) => {
        e.preventDefault();
        const iso = wallTimeToIso(date, normalizeClock(time), tz);
        if (!iso) {
            setWords('Give a date and a 24-hour time, like 20:00.');
            return;
        }
        if (start !== null && Date.parse(iso) === start) {
            onDone();
            return;
        }
        setBusy('time');
        setWords(null);
        try {
            settle(await ctl.onMoveTo(op, iso, false));
        } finally {
            setBusy(null);
        }
    };

    return (
        <div className="flex flex-col gap-3 p-1.5" data-testid="calendar-popover">
            <div className="min-w-0">
                <div className="flex items-center gap-2">
                    <MonoLabel size="xs" weight="bold" tone={op.status === OperationStatus.Active ? 'ok' : 'accent'} className="tracking-[0.14em]">{STATUS_WORD[op.status] ?? op.status}</MonoLabel>
                    <MonoLabel size="xs" tone="faint">{whenLine(op, tz)}</MonoLabel>
                </div>
                <h3 className="mt-1.5 text-[13.5px] font-semibold leading-snug text-ink line-clamp-2" {...opCaptureMark(op)}>{op.name}</h3>
            </div>
            {moves.length > 0 && (
                <div className="flex flex-wrap gap-1.5" data-op-home="calendar-status">
                    {moves.map((m, i) => (
                        <ActionButton
                            key={m.move}
                            size="sm"
                            variant={i === 0 && m.move !== 'close' && m.move !== 'reopen' ? 'primary' : 'ghost'}
                            icon={<i className={cx('fa-solid', m.icon)} />}
                            loading={busy === m.move}
                            disabled={busy !== null && busy !== m.move}
                            onClick={() => { void runMove(m); }}
                            data-testid={`cal-move-${m.move}`}
                        >
                            {moveLabel(m, op.status)}
                        </ActionButton>
                    ))}
                </div>
            )}
            {canMove && (
                <form onSubmit={(e) => { void moveTime(e); }} className="flex flex-col gap-1.5 border-t border-line-2 pt-2.5" data-testid="calendar-move">
                    <MonoLabel as="div" size="xs" tone="mute" weight="bold" className="tracking-[0.14em]">Move to</MonoLabel>
                    {/* The inputs fill their grid cells (the field recipe is full width). */}
                    <div className="grid grid-cols-[minmax(0,1fr)_76px_auto] items-center gap-1.5">
                        <TextInput type="date" aria-label="Date" value={date} onChange={(e) => { setDate(e.target.value); setWords(null); }} className="py-1.5" />
                        <TextInput type="text" inputMode="numeric" aria-label="Time, 24-hour" placeholder="20:00" value={time} onChange={(e) => { setTime(e.target.value); setWords(null); }} className="py-1.5 font-mono" />
                        <ActionButton type="submit" size="sm" variant="ghost" loading={busy === 'time'} disabled={busy !== null && busy !== 'time'}>Move</ActionButton>
                    </div>
                </form>
            )}
            {words && (
                <p role="alert" data-testid="calendar-refusal" className="text-[12px] leading-snug text-risk motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0">
                    {words}
                </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <button
                    type="button"
                    onClick={() => { onDone(); ctl.onOpen(op); }}
                    className={cx('inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[12.5px] font-semibold text-accent hover:text-accent-hover', FOCUS)}
                >
                    Open the operation <i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />
                </button>
                {mayAddToCalendar(op) && (
                    <button
                        type="button"
                        onClick={() => { saveOperationCalendarFile(op); onDone(); }}
                        data-testid="cal-add-to-calendar"
                        className={cx('inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[12.5px] font-semibold text-mute hover:text-ink', FOCUS)}
                    >
                        <i className="fa-regular fa-calendar-plus text-[11px]" aria-hidden="true" /> Add to calendar
                    </button>
                )}
            </div>
        </div>
    );
}

export interface CalendarOrgEventProps {
    event: OrgEventRow;
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
    testId?: string;
    tabIndex?: number;
}

/**
 * v16 Events EB: an org event on the calendar (centre/calendarEvents.ts). Never an operation: it is not dragged, has no status
 * moves and no seats. A press opens its popover: what, when and where, the viewer's own answer, the way to its page and its file.
 */
export function CalendarOrgEvent({ event, className, style, children, testId = 'calendar-event', tabIndex }: CalendarOrgEventProps) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            placement="bottom-start"
            label={event.title}
            className="w-[min(288px,calc(100vw-32px))]"
            trigger={(p) => (
                <button {...p} type="button" data-testid={testId} data-event={event.id} className={cx('text-left hover:brightness-125 motion-safe:transition-[filter] duration-150', FOCUS, className)} style={style} tabIndex={tabIndex}>
                    {children}
                </button>
            )}
        >
            {open && <OrgEventPanel event={event} onDone={() => setOpen(false)} />}
        </Popover>
    );
}

function OrgEventPanel({ event, onDone }: { event: OrgEventRow; onDone: () => void }) {
    const ctl = useCalendarCtl();
    const ms = Date.parse(event.startsAt);
    const s = Number.isFinite(ms) ? zonedParts(ms, ctl.timeZone) : null;
    const when = s ? `${dayWords({ year: s.year, month: s.month, day: s.day })} · ${pad(s.hour)}:${pad(s.minute)}` : '';
    const addToCalendar = () => {
        const link = new URL(eventLink(event.id), `${window.location.origin}/`).href;
        saveCalendarFile(eventCalendarFile(event, link, Date.now()), eventCalendarFileName(event.title));
        onDone();
    };
    return (
        <div className="flex flex-col gap-3 p-1.5" data-testid="calendar-event-popover">
            <div className="min-w-0">
                <div className="flex items-center gap-2">
                    <MonoLabel size="xs" weight="bold" tone="info" className="tracking-[0.14em]">{event.kind === 'patch_day' ? 'Patch day' : 'Event'}</MonoLabel>
                    {when && <MonoLabel size="xs" tone="faint">{when}</MonoLabel>}
                </div>
                <h3 className="mt-1.5 text-[13.5px] font-semibold leading-snug text-ink line-clamp-2">{event.title}</h3>
                {event.placeLabel && (
                    <p className="mt-1 flex items-center gap-1.5 text-[12px] text-mute">
                        <i className="fa-solid fa-location-dot text-[10px] text-faint" aria-hidden="true" />
                        <span className="truncate">{event.placeLabel}</span>
                    </p>
                )}
                {event.myAnswer && <p className="mt-1 text-[12px] text-ink-2" data-testid="calendar-event-answer">You said {ANSWER_WORDS[event.myAnswer]}</p>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                {ctl.onOpenEvent && (
                    <button
                        type="button"
                        onClick={() => { onDone(); ctl.onOpenEvent?.(event.id); }}
                        data-testid="calendar-event-open"
                        className={cx('inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[12.5px] font-semibold text-accent hover:text-accent-hover', FOCUS)}
                    >
                        Open the event <i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />
                    </button>
                )}
                <button
                    type="button"
                    onClick={addToCalendar}
                    data-testid="calendar-event-file"
                    className={cx('inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[12.5px] font-semibold text-mute hover:text-ink', FOCUS)}
                >
                    <i className="fa-regular fa-calendar-plus text-[11px]" aria-hidden="true" /> Add to calendar
                </button>
            </div>
        </div>
    );
}

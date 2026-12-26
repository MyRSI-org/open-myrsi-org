/**
 * The centre's calendar: what its events and slots may do for this viewer (given once by OperationsCentre), and the
 * words and tones an event is drawn with. Pure but for the context.
 */
import { createContext, use } from 'react';
import type { HydratedOperation } from '../../../../types';
import { OperationStatus } from '../../../../types';
import { clock24, isWithheld, mySeatWords, startMsOf } from '../../../../lib/operations/lanes';
import { abilitiesOf, commandMovesOf, type CommandMove } from '../shell/shellModel';
import type { DayCursor } from './centreModel';
import type { MyCommends } from './useMyCommends';

/**
 * Open an operation, move its status or its time (the same rules and the same server paths as the operation's own
 * header and order), and start a new one on a day or a time. Hidden, never greyed: a control the viewer may not use
 * is not drawn.
 */
export interface CalendarCtl {
    me: { id: number; organizationId?: string | null } | null;
    nowMs: number;
    timeZone: string | null;
    /** operations:create: the slots and the day's "New" start a new operation there. */
    canCreate: boolean;
    onOpen: (op: HydratedOperation) => void;
    /** A status move (Publish, Go live, Close, Reopen): refusal words, '' when the viewer backed out, null once it landed. */
    onStatus: (op: HydratedOperation, move: CommandMove) => Promise<string | null>;
    /** A new start (the end keeps the window's length). `ask` confirms first (a drag); words as onStatus. */
    onMoveTo: (op: HydratedOperation, startIso: string, ask: boolean) => Promise<string | null>;
    /** Start a new operation on a day, at a minute of it when a slot was picked. */
    onNewAt: (day: DayCursor, minute: number | null) => void;
    /** v16 Events EB: open an event's own page (its calendar row's popover). Absent: the row opens nothing. */
    onOpenEvent?: (eventId: string) => void;
    /** Show one day (the month's and the week's day heads). */
    onDay: (day: DayCursor) => void;
    /** The operation being dragged to a new time, if any. */
    dragging: string | null;
    setDragging: (id: string | null) => void;
}

const CalendarCtlContext = createContext<CalendarCtl | null>(null);
export const CalendarCtlProvider = CalendarCtlContext.Provider;

export function useCalendarCtl(): CalendarCtl {
    const ctl = use(CalendarCtlContext);
    if (!ctl) throw new Error('useCalendarCtl: no CalendarCtlProvider');
    return ctl;
}

/** What this viewer may do to the operation from the calendar: the header's moves, and the order's time (staff, before go-live). */
export function calendarControlsOf(op: HydratedOperation, ctl: Pick<CalendarCtl, 'me' | 'nowMs'>): { moves: CommandMove[]; canMove: boolean } {
    if (isWithheld(op)) return { moves: [], canMove: false };
    const abilities = abilitiesOf(op, ctl.me);
    return { moves: commandMovesOf(op, abilities, ctl.nowMs), canMove: abilities.editOrder };
}

export type EventTone = 'mine' | 'live' | 'late' | 'plain' | 'closed';

/** The viewer flew it: a closed operation they held a seat on (the debrief's "Who flew", from seat claims). The month asks for their commends then. */
export const flewOn = (op: HydratedOperation): boolean => !isWithheld(op) && op.status === OperationStatus.Concluded && !!mySeatWords(op.seatSummary);

/**
 * One operation's line on the calendar: late first (published, its start passed, not live: v15's "Overdue", the staff's
 * next step), then your seat, live, a draft, else the time. Late needs the clock; without it nothing is called late.
 * `commends` is the month's: the viewer's own awards on what they flew (1j). None keeps the time, a failed read says so: never 0.
 */
export function chipLine(op: HydratedOperation, timeZone?: string | null, nowMs?: number, commends?: MyCommends): { line: string; tone: EventTone } {
    const start = startMsOf(op);
    const time = start === null ? '' : clock24(start, timeZone);
    const at = (word: string) => (time ? `${word} · ${time}` : word);
    if (isWithheld(op)) return { line: at('Code required'), tone: 'plain' };
    if (op.status === OperationStatus.Scheduled && start !== null && nowMs !== undefined && start < nowMs) return { line: at('Late'), tone: 'late' };
    const seat = mySeatWords(op.seatSummary);
    // A closed operation the viewer held a seat on is one they flew (the debrief's "Who flew", from seat claims).
    if (seat && op.status === OperationStatus.Concluded) {
        if (commends === 'unavailable') return { line: 'Flew · Commends unavailable', tone: 'closed' };
        const n = commends?.get(op.id) ?? 0;
        return { line: n > 0 ? `Flew · ${n} commend${n === 1 ? '' : 's'}` : at('Flew'), tone: 'closed' };
    }
    if (seat) return { line: at('Your seat'), tone: 'mine' };
    if (op.status === OperationStatus.Active) return { line: at('Live'), tone: 'live' };
    if (op.status === OperationStatus.Planning) return { line: at('Draft'), tone: 'plain' };
    if (op.status === OperationStatus.Concluded) return { line: at('Closed'), tone: 'closed' };
    if (op.viewer?.onRoster || op.myIntent === 'in') return { line: at("You're in"), tone: 'mine' };
    // One changed by hand no longer reads as the series' (1j's "SERIES · 20:00" is the rest).
    if (op.series && !op.seriesDetachedAt) return { line: at('Series'), tone: 'plain' };
    return { line: time, tone: 'plain' };
}

export const TONE_BORDER: Readonly<Record<EventTone, string>> = Object.freeze({
    mine: 'border-l-accent', live: 'border-l-ok', late: 'border-l-warn', plain: 'border-l-line-strong', closed: 'border-l-line',
});
export const TONE_FILL: Readonly<Record<EventTone, string>> = Object.freeze({
    mine: 'bg-accent-soft/40', live: 'bg-ok/8', late: 'bg-warn/8', plain: 'bg-panel-2', closed: 'bg-panel-2/60',
});
export const TONE_EDGE: Readonly<Record<EventTone, string>> = Object.freeze(Object.fromEntries(
    (Object.keys(TONE_BORDER) as EventTone[]).map((t) => [t, `${TONE_BORDER[t]} ${TONE_FILL[t]}`]),
) as Record<EventTone, string>);
export const TONE_LINE: Readonly<Record<EventTone, string>> = Object.freeze({ mine: 'text-accent', live: 'text-ok', late: 'text-warn', plain: 'text-faint', closed: 'text-faint' });

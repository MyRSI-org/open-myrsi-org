/**
 * The calendar's side panel (canvas 1j): YOU OWE AN ANSWER and YOUR <MONTH>. Pure. No missed count and no show rate: a
 * member's record is not scored here.
 */
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { clock24, dateClock, dayClock, isPendingInvite, isWithheld, laneOf, startMsOf, zonedParts, type LaneClock } from '../../../../lib/operations/lanes';
import { monthCovered, type OperationsWindow } from '../../../../lib/operations/listWindow';
import { flewOn } from './calendarCtl';

/** "THU 19:00", "tonight 20:00", "12 OCT 19:00": when, in the lane's grain (null with no start). The rail's cards share it. */
export function whenShort(op: HydratedOperation, clock: LaneClock): string | null {
    const start = startMsOf(op);
    if (start === null) return null;
    const lane = laneOf(op, clock);
    if (lane === 'live') return 'live now';
    if (lane === 'tonight') return `tonight ${clock24(start, clock.timeZone)}`;
    if (lane === 'week') return dayClock(start, clock.timeZone);
    return dateClock(start, clock.timeZone);
}

/** The most the card lists; the rest are in the list and the lanes, which answer in place too. */
export const OWED_SHOWN = 3;

export interface OwedAnswers {
    /** Soonest first, at most OWED_SHOWN. */
    rows: HydratedOperation[];
    /** How many more the list holds past `rows`. */
    more: number;
    /**
     * False when the list cannot vouch that nothing else is owed: an answer the server could not read, an operation that
     * came without the viewer's flags, or a list that does not say it holds every upcoming operation (cut before its
     * upcoming end, or no window: a viewer it is not told to). Nothing owed is said only when true.
     */
    whole: boolean;
    /** True when an answer the server could not read (or an operation without the viewer's flags) is why `whole` is false. */
    unread: boolean;
}

const isIn = (op: HydratedOperation): boolean => !!op.viewer?.onRoster || op.myIntent === 'in';

/**
 * The row an instance is drawn on, as the lanes and the list fold a series (centreSeriesRows): every instance still following a
 * live series shares the series' one row; one changed by hand, of a stopped series, or off a series stands on its own.
 */
const rowKeyOf = (op: HydratedOperation): string =>
    op.series && !op.series.stopped && !op.seriesDetachedAt ? `series:${op.series.id}` : `op:${op.id}`;

/**
 * The viewer's own answer still owed: a published operation ahead of now that they can read, off its roster, with no
 * answer of theirs (Maybe and Can't are answers). A joint invite the org has not accepted is the staff's card, never this.
 * A series is one row, as in the list: its soonest instance still owed, the rest of it not counted as more.
 */
export function owedAnswers(ops: readonly HydratedOperation[], clock: LaneClock, orgId: string | null, window: OperationsWindow | null | undefined): OwedAnswers {
    let whole = window?.openBefore === 'all';
    let unread = false;
    const owed: HydratedOperation[] = [];
    for (const op of ops) {
        if (isWithheld(op) || isPendingInvite(op, orgId) || op.status !== OperationStatus.Scheduled) continue;
        const start = startMsOf(op);
        if (start === null || start <= clock.now) continue;
        if (isIn(op)) continue;
        if (!op.viewer || op.myIntent === undefined) {
            whole = false;
            unread = true;
            continue;
        }
        if (op.myIntent === null) owed.push(op);
    }
    owed.sort((a, b) => (startMsOf(a) ?? 0) - (startMsOf(b) ?? 0) || a.id.localeCompare(b.id));
    const drawn = new Set<string>();
    const rows = owed.filter((op) => {
        const key = rowKeyOf(op);
        if (drawn.has(key)) return false;
        drawn.add(key);
        return true;
    });
    return { rows: rows.slice(0, OWED_SHOWN), more: Math.max(rows.length - OWED_SHOWN, 0), whole, unread };
}

export interface YourMonth {
    /** Closed operations started this month that the viewer flew (a seat on it, as the month's Flew line). Null: could not tell. */
    flown: number | null;
    /** Published operations this month, ahead of now, the viewer is in. Null: could not tell. */
    comingUp: number | null;
}

/**
 * The viewer's month, by the day each operation starts in the viewer's zone (the day the month draws it on). A count is
 * given only when the list holds every operation of that month and the viewer's part on each was read; else null. A
 * code-only operation is one the viewer is off the roster of, so it counts as neither.
 */
export function yourMonth(
    ops: readonly HydratedOperation[], clock: LaneClock, month: { year: number; month: number }, orgId: string | null, window: OperationsWindow | null | undefined,
): YourMonth {
    const covered = monthCovered(window, month.year, month.month);
    let flown: number | null = covered.closed ? 0 : null;
    let comingUp: number | null = covered.open ? 0 : null;
    const tz = clock.timeZone ?? null;
    for (const op of ops) {
        if (isWithheld(op) || isPendingInvite(op, orgId)) continue;
        const start = startMsOf(op);
        if (start === null) continue;
        const p = zonedParts(start, tz);
        if (p.year !== month.year || p.month !== month.month) continue;
        if (op.status === OperationStatus.Concluded) {
            if (flown === null || op.viewer?.onRoster === false) continue;
            // On its roster (or flags not sent) with the seats unread: whether they flew it is not known.
            if (!op.seatSummary) flown = null;
            else if (flewOn(op)) flown += 1;
        } else if (op.status === OperationStatus.Scheduled && start > clock.now) {
            if (comingUp === null) continue;
            if (!op.viewer) comingUp = null;
            else if (isIn(op)) comingUp += 1;
        }
    }
    return { flown, comingUp };
}

/** The centre's row rules, pure (the row, the pinned cards and the tests read them). */
import { OperationStatus, OperationType, type HydratedOperation } from '../../../../types';
import { LANE_ORDER, endMsOf, isWithheld, mySeatWords, startMsOf, type LaneBoard, type LaneClock, type LaneKey } from '../../../../lib/operations/lanes';
import { ruleWords, seriesLeft } from '../../../../lib/opSeries';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import { isClassifiedOperation, type ClassifiedOpFacts } from '../../../../lib/operations/classified';

// ── The lanes on the kit filter bar and page footer ────────────────────────────────────

/** The centre's quick row: every lane, or one. */
export type LaneShow = LaneKey | 'all';
/** The List's quick row: a lane choice, or Past (every Concluded operation, read a page at a time). */
export type CentreShow = LaneShow | 'past';

/** Operations in each lane of a board, the live one pinned for the viewer counted in Live now; `all` is their sum. */
export function laneCounts(board: LaneBoard): Record<LaneShow, number> {
    const counts = { all: 0 } as Record<LaneShow, number>;
    for (const k of LANE_ORDER) {
        const n = board.lanes[k].length + (k === 'live' && board.liveMine ? 1 : 0);
        counts[k] = n;
        counts.all += n;
    }
    return counts;
}

/** One operation in its lane, as the Pager pages them. */
export interface LaneItem {
    lane: LaneKey;
    op: HydratedOperation;
}

/** A lane as one page draws it: its operations there, whether it began on an earlier page and whether it ends here. */
export interface LaneSegment {
    lane: LaneKey;
    ops: HydratedOperation[];
    continued: boolean;
    ends: boolean;
}

/**
 * The lanes the Pager pages when every lane shows: the long ones. Live now, Tonight, Still planning and Recently closed
 * are what is on now, what is next and what is owed (a draft missing its comms net, a debrief open), so they are drawn
 * whole on page 1 in their places and never pushed to a later page behind the week's schedule.
 */
export const PAGED_LANES: readonly LaneKey[] = Object.freeze(['week', 'later']);

/**
 * The board for the Pager, in the lanes' order (live, tonight, this week, later, still planning, recently closed),
 * each lane in its own order. `items` is what the Pager pages: This week and Later when every lane shows (the rest are
 * on page 1 whole, PAGED_LANES), the one lane when the quick row picks one. `segmentsOf` cuts a page back into lanes,
 * so a lane that runs over a page break says its head again ("continued") and a lane's last card (a new draft from a
 * template) is drawn only where the lane ends.
 */
export function pageLanes(board: LaneBoard, show: LaneShow): { items: LaneItem[]; segmentsOf: (rows: readonly LaneItem[], page: number) => LaneSegment[] } {
    const lanes = (show === 'all' ? LANE_ORDER : LANE_ORDER.filter((k) => k === show)).filter((k) => board.lanes[k].length > 0);
    const paged = (k: LaneKey) => show !== 'all' || PAGED_LANES.includes(k);
    const items = lanes.filter(paged).flatMap((lane) => board.lanes[lane].map((op) => ({ lane, op })));
    const segmentsOf = (rows: readonly LaneItem[], page: number): LaneSegment[] => {
        const cut = new Map<LaneKey, LaneSegment>();
        for (const it of rows) {
            const seg = cut.get(it.lane);
            if (seg) seg.ops.push(it.op);
            else cut.set(it.lane, { lane: it.lane, ops: [it.op], continued: board.lanes[it.lane][0] !== it.op, ends: false });
        }
        for (const s of cut.values()) {
            const all = board.lanes[s.lane];
            s.ends = all[all.length - 1] === s.ops[s.ops.length - 1];
        }
        const out: LaneSegment[] = [];
        for (const k of lanes) {
            if (paged(k)) {
                const seg = cut.get(k);
                if (seg) out.push(seg);
            } else if (page === 1) {
                out.push({ lane: k, ops: [...board.lanes[k]], continued: false, ends: true });
            }
        }
        return out;
    };
    return { items, segmentsOf };
}

/** A row of the List: a lane's, or Past's. */
export type ListLane = LaneKey | 'past';
export interface ListItem {
    lane: ListLane;
    op: HydratedOperation;
}

/** The lane a List row reads its flags and its call by: a Past row's are Recently closed's (the debrief, never an answer). */
export const rowLaneOf = (lane: ListLane): LaneKey => (lane === 'past' ? 'closed' : lane);

/** The centre's search over an operation the viewer reads: its name, its commander, its briefing. A withheld one never matches. */
export function opMatches(op: HydratedOperation, term: string): boolean {
    if (!term) return true;
    return !isWithheld(op) && (
        op.name.toLowerCase().includes(term)
        || (op.owner?.name ?? '').toLowerCase().includes(term)
        || (op.description ?? '').toLowerCase().includes(term)
    );
}

const msOfIso = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
};

/** Past's order, the server's (lib/db/opsPast.ts): the newest close first, one with no close last, then created, then id. */
export function pastOrder(a: HydratedOperation, b: HydratedOperation): number {
    const ea = msOfIso(a.activeEndTime);
    const eb = msOfIso(b.activeEndTime);
    if (ea !== eb) {
        if (ea === null) return 1;
        if (eb === null) return -1;
        return eb - ea;
    }
    const ca = msOfIso(a.createdAt) ?? 0;
    const cb = msOfIso(b.createdAt) ?? 0;
    if (ca !== cb) return cb - ca;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Past's rows: every Concluded operation the viewer reads, the list's own (`held`, the board's read: the newest closed ones,
 * recently closed included) and the older pages read on request (`read`), each once, newest close first. The list's copy
 * of an operation wins (it is the fresher read), and one the list now holds as anything but Concluded (reopened) leaves
 * Past. A PIN operation's stub is never here: the lanes never show one once it closes.
 */
export function pastRows(held: readonly HydratedOperation[], read: readonly HydratedOperation[]): HydratedOperation[] {
    const isPast = (op: HydratedOperation) => op.status === OperationStatus.Concluded && !isWithheld(op);
    const out = new Map<string, HydratedOperation>();
    for (const op of read) if (isPast(op)) out.set(op.id, op);
    for (const op of held) {
        if (isPast(op)) out.set(op.id, op);
        else out.delete(op.id);
    }
    return [...out.values()].sort(pastOrder);
}

/**
 * The List view's rows: one row per operation the lanes show, in the lanes' order, each lane in its own order. The live
 * operation the viewer is on (pinned above the lanes) leads its lane here, so the list holds every operation the lane
 * counts say. `show` is the quick row's lane, or every lane.
 */
export function listRows(board: LaneBoard, show: LaneShow): LaneItem[] {
    const lanes = show === 'all' ? LANE_ORDER : LANE_ORDER.filter((k) => k === show);
    return lanes.flatMap((lane) => [
        ...(lane === 'live' && board.liveMine ? [{ lane, op: board.liveMine }] : []),
        ...board.lanes[lane].map((op) => ({ lane, op })),
    ]);
}

// ── A repeating operation on the centre ──

/** One series as the rail's card and the lanes read it. */
export interface CentreSeriesRow {
    seriesId: string;
    /** The next that still follows: the series' one row in the lanes. The soonest of them when every one left was changed by hand. */
    next: HydratedOperation;
    /** The next that still follows the series, where EDIT lands. Null when every one left was changed by hand. */
    editOn: HydratedOperation | null;
    /** "Every Tue 20:00": the series' own weekday and clock, whoever reads it. */
    rule: string;
    /** How many are left, counting the next. */
    left: number;
    /** The instances the lanes leave out: every one still following after the next. */
    folded: string[];
}

/**
 * Each series this viewer may read, soonest first. What it counts: Scheduled, its start still ahead. A start that has passed with nobody
 * live is owed work and keeps its own row; one changed by hand stands on its own row because it no longer reads like the rest. A stub, or
 * an instance the projection withheld, is simply not here. A stopped series folds nothing and has no row. The calendar never folds: it
 * shows each.
 */
export function centreSeriesRows(ops: readonly HydratedOperation[], clock: Pick<LaneClock, 'now'>): CentreSeriesRow[] {
    const bySeries = new Map<string, HydratedOperation[]>();
    for (const op of ops) {
        if (!op.series || op.series.stopped || isWithheld(op) || op.status !== OperationStatus.Scheduled) continue;
        const start = startMsOf(op);
        if (start === null || start < clock.now) continue;
        bySeries.set(op.series.id, [...(bySeries.get(op.series.id) ?? []), op]);
    }
    const when = (op: HydratedOperation) => startMsOf(op) ?? 0;
    return [...bySeries].map(([seriesId, instances]) => {
        const soonestFirst = [...instances].sort((a, b) => when(a) - when(b) || a.id.localeCompare(b.id));
        const following = soonestFirst.filter((op) => !op.seriesDetachedAt);
        const next = following[0] ?? soonestFirst[0];
        const series = next.series as NonNullable<HydratedOperation['series']>;
        return {
            seriesId,
            next,
            editOn: following[0] ?? null,
            rule: ruleWords(series),
            left: seriesLeft(series.occurrences, next.seriesSeq ?? 1),
            folded: following.slice(1).map((op) => op.id),
        };
    }).sort((a, b) => when(a.next) - when(b.next) || a.seriesId.localeCompare(b.seriesId));
}

/** The lanes with each series at one row. Next up keeps whichever instance the viewer is on: a part they have is never folded out of "next up". */
export function foldSeries(board: LaneBoard, rows: readonly CentreSeriesRow[]): LaneBoard {
    const folded = new Set(rows.flatMap((r) => r.folded));
    if (folded.size === 0) return board;
    const lanes = { ...board.lanes };
    for (const k of LANE_ORDER) lanes[k] = board.lanes[k].filter((op) => !folded.has(op.id));
    return { ...board, lanes };
}

/** "8 left" on a row of what is still to come; null off a series, once changed by hand, or on a stopped series. */
export function seriesLeftOf(op: Pick<HydratedOperation, 'series' | 'seriesSeq' | 'seriesDetachedAt' | 'withheld'>, lane: LaneKey): number | null {
    if (lane !== 'tonight' && lane !== 'week' && lane !== 'later') return null;
    if (!op.series || op.series.stopped || op.seriesDetachedAt || isWithheld(op) || typeof op.seriesSeq !== 'number') return null;
    return seriesLeft(op.series.occurrences, op.seriesSeq);
}

/** A kind is told apart by its icon and its word, never by a colour (Foundation 00). */
const TYPE_ICON: Readonly<Record<string, string>> = Object.freeze({
    [OperationType.PvP]: 'fa-skull-crossbones',
    [OperationType.PvE]: 'fa-shield-halved',
    [OperationType.Mixed]: 'fa-arrows-split-up-and-left',
    [OperationType.NonCombat]: 'fa-handshake',
    [OperationType.Training]: 'fa-graduation-cap',
    [OperationType.Social]: 'fa-mug-hot',
});

export const typeIconOf = (type: string | null | undefined): string => (type && TYPE_ICON[type]) || 'fa-crosshairs';

/** The row's one call to action, by what the viewer can do on it. */
export type RowCta =
    | { kind: 'code' }
    | { kind: 'mine'; seat: string; label: string }
    /** On the roster with no seat (the rework: joining needs no seat): the way to a seat is the A tab. */
    | { kind: 'in' }
    /** Not on the roster and the answer is open: I'm in, or Maybe. `current` is the viewer's own answer. */
    | { kind: 'answer'; current: 'maybe' | 'cant' | null }
    | { kind: 'open' }
    | { kind: 'debrief' };

const ANSWERABLE = new Set<string>([OperationStatus.Planning, OperationStatus.Scheduled, OperationStatus.Active]);

/**
 * A PIN stub asks for the code. A closed operation offers its debrief. Otherwise the viewer's part decides (a seat is
 * optional): their seat, "You're in" without one, or the answer itself (I'm in, Maybe) while it can be given. An answer
 * the server could not read offers no answer, only the way in; so does an operation that came without the viewer's flags.
 */
export function rowCta(op: HydratedOperation, lane: LaneKey): RowCta {
    if (isWithheld(op)) return { kind: 'code' };
    if (lane === 'closed' || op.status === OperationStatus.Concluded) return { kind: 'debrief' };
    const mine = mySeatWords(op.seatSummary);
    if (mine) return { kind: 'mine', seat: mine, label: op.seatSummary?.mine?.label ?? mine };
    if (op.viewer?.onRoster || op.myIntent === 'in') return { kind: 'in' };
    if (op.viewer && ANSWERABLE.has(op.status) && op.myIntent !== undefined) {
        return { kind: 'answer', current: op.myIntent === 'maybe' || op.myIntent === 'cant' ? op.myIntent : null };
    }
    return { kind: 'open' };
}

/** An answer the centre gives from a row, a card or the calendar's panel. */
export type CentreAnswer = 'in' | 'maybe' | 'cant';

/**
 * The row's call to action with the answer just given painted over it, until the read after the write. Only the call: the row
 * keeps its place in its lane until the read moves it, so nothing slides under the finger.
 */
export function paintedCta(op: HydratedOperation, lane: LaneKey, given: CentreAnswer | undefined): RowCta {
    const cta = rowCta(op, lane);
    if (given === undefined || cta.kind !== 'answer') return cta;
    return given === 'in' ? { kind: 'in' } : { kind: 'answer', current: given };
}

/**
 * An operation whose content a member of the same board may be refused: a clearance or a caveat, a PIN operation, a draft
 * (lib/operations/classified.ts, the one test the server's reads ask too).
 */
export { isClassifiedOperation, type ClassifiedOpFacts };

/**
 * What a row, a card or a calendar block of an operation carries: the classified mark when the operation is classified
 * (isClassifiedOperation), so the report's picture draws it as a block (its name, brief and place never reach a triager or
 * the platform).
 */
export const opCaptureMark = (op: ClassifiedOpFacts): typeof CLASSIFIED_MARK | Record<string, never> =>
    (isClassifiedOperation(op) ? CLASSIFIED_MARK : {});

/** The type and clearance on the row's mono line: "NON-COMBAT · CLR 2". */
export function typeLine(op: Pick<HydratedOperation, 'type' | 'clearanceLevel'>): string {
    const type = String(op.type ?? '').toUpperCase();
    return op.clearanceLevel && op.clearanceLevel > 0 ? `${type} · CLR ${op.clearanceLevel}` : type;
}

/** Initials-free avatars: the roster members on the row, at most three, and how many more. */
export function rosterFaces(op: HydratedOperation, max = 3): { people: Array<{ id: number; name: string; avatarUrl?: string }>; more: number } {
    const on = (op.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const people = on.slice(0, max).map((p) => ({ id: p.userId, name: p.user?.name ?? '', avatarUrl: p.user?.avatarUrl }));
    return { people, more: Math.max(0, on.length - people.length) };
}

/** The first net of the comms plan. */
export function firstNet(op: Pick<HydratedOperation, 'commsPlan'>): string | null {
    const net = (op.commsPlan ?? [])[0];
    return net ? (net.label || net.channel || net.frequency || net.purpose || null) : null;
}

/** "OP KESTREL — Convoy screen, Hurston" → "KESTREL": the name an advisory tag can carry. */
export function shortOpName(name: string): string {
    const head = name.split(/\s+[—–-]\s+/)[0] ?? name;
    return head.replace(/^OP\s+/i, '').trim() || name;
}

/** The month on screen: its year and month (1-12). The centre holds it, so its nav can sit in the view's bar (1j). */
export interface MonthCursor { year: number; month: number }

/** The cursor moved by whole months. */
export function moveMonth(c: MonthCursor, by: number): MonthCursor {
    const index = c.year * 12 + (c.month - 1) + by;
    return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** "OP KESTREL — Convoy screen, Hurston" → "OP KESTREL": the head a month cell has room for. */
export function headOpName(name: string): string {
    return (name.split(/\s+[—–]\s+/)[0] ?? name).trim() || name;
}

// ── The calendar (v15 #8 / #9 return: Month · Week · Day, a slot starts an operation, the staff move one) ──

export type CalendarScale = 'month' | 'week' | 'day';
export const isCalendarScale = (v: unknown): v is CalendarScale => v === 'month' || v === 'week' || v === 'day';

/** The day the calendar is on, as the viewer's calendar date (the zone already decided it). */
export interface DayCursor { year: number; month: number; day: number }

const DAY = 86_400_000;
const utcOf = (c: DayCursor): number => Date.UTC(c.year, c.month - 1, c.day);
const cursorOfUtc = (ms: number): DayCursor => {
    const d = new Date(ms);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
const pad = (n: number): string => String(n).padStart(2, '0');

/** 'YYYY-MM-DD': the key opsByDay files a day under, and the date the create page takes. */
export const dayKeyOf = (c: DayCursor): string => `${c.year}-${pad(c.month)}-${pad(c.day)}`;

export function addDays(c: DayCursor, by: number): DayCursor {
    return cursorOfUtc(utcOf(c) + by * DAY);
}

/** 0 = Monday … 6 = Sunday, as the month draws its weeks. */
export const weekdayOf = (c: DayCursor): number => (new Date(utcOf(c)).getUTCDay() + 6) % 7;

/** The seven days of the cursor's week, Monday first. */
export function weekOf(c: DayCursor): DayCursor[] {
    const monday = addDays(c, -weekdayOf(c));
    return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** The cursor moved by one page of its scale: a month (the day kept where the month has it), a week or a day. */
export function moveCursor(c: DayCursor, scale: CalendarScale, by: number): DayCursor {
    if (scale === 'day') return addDays(c, by);
    if (scale === 'week') return addDays(c, by * 7);
    const m = moveMonth({ year: c.year, month: c.month }, by);
    const last = new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
    return { ...m, day: Math.min(c.day, last) };
}

export const sameDay = (a: DayCursor, b: DayCursor): boolean => a.year === b.year && a.month === b.month && a.day === b.day;
/** Before the other day (a slot on a past day starts nothing). */
export const dayBefore = (a: DayCursor, b: DayCursor): boolean => utcOf(a) < utcOf(b);

/** Whether the page the cursor shows holds today (the bar's Today then has nowhere to go). */
export function showsToday(c: DayCursor, scale: CalendarScale, today: DayCursor): boolean {
    if (scale === 'day') return sameDay(c, today);
    if (scale === 'week') return weekOf(c).some((d) => sameDay(d, today));
    return c.year === today.year && c.month === today.month;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "Tue 15 Sep" */
export const dayWords = (c: DayCursor): string => `${SHORT_DAYS[weekdayOf(c)]} ${c.day} ${SHORT_MONTHS[c.month - 1]}`;
/** "Tue" */
export const weekdayWord = (c: DayCursor): string => SHORT_DAYS[weekdayOf(c)];

/** The page's title: "September 2026", "14–20 Sep 2026" (or "28 Sep – 4 Oct 2026"), "Tue 15 Sep 2026". */
export function calendarTitle(c: DayCursor, scale: CalendarScale, monthWords: readonly string[]): string {
    if (scale === 'month') return `${monthWords[c.month - 1]} ${c.year}`;
    if (scale === 'day') return `${dayWords(c)} ${c.year}`;
    const days = weekOf(c);
    const a = days[0];
    const b = days[6];
    if (a.year !== b.year) return `${a.day} ${SHORT_MONTHS[a.month - 1]} ${a.year} – ${b.day} ${SHORT_MONTHS[b.month - 1]} ${b.year}`;
    if (a.month !== b.month) return `${a.day} ${SHORT_MONTHS[a.month - 1]} – ${b.day} ${SHORT_MONTHS[b.month - 1]} ${b.year}`;
    return `${a.day}–${b.day} ${SHORT_MONTHS[a.month - 1]} ${b.year}`;
}

/** The grid's grain: a slot is half an hour. */
export const SLOT_MINUTES = 30;
/** How long an operation with no end is drawn (its window is not known; the block only has to be seen). */
export const UNKNOWN_SPAN_MINUTES = 60;

/** The slot a point in a day column names: the minute of the day, floored to the slot. */
export function slotAt(offsetPx: number, hourPx: number): number {
    if (!Number.isFinite(offsetPx) || !(hourPx > 0)) return 0;
    const mins = Math.floor(Math.max(0, offsetPx) / (hourPx / (60 / SLOT_MINUTES))) * SLOT_MINUTES;
    return Math.min(mins, 24 * 60 - SLOT_MINUTES);
}

/** "20:30" for a minute of the day. */
export const minuteClock = (mins: number): string => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;

/** An operation's block on one day: from its start to its end, cut at the day's edge. */
export interface DayBlock { op: HydratedOperation; startMin: number; endMin: number; col: number; cols: number }

type PartsOf = (ms: number, tz?: string | null) => { year: number; month: number; day: number; hour: number; minute: number };

/**
 * The day's blocks (the operations that START on it), side by side where they overlap: each block takes the first
 * column free at its start, and every block of a run of overlaps shares that run's column count. A block that runs
 * past midnight is cut at the day's end; one with no end is drawn an hour long.
 */
export function dayBlocks(ops: readonly HydratedOperation[], day: DayCursor, timeZone: string | null | undefined, partsOf: PartsOf): DayBlock[] {
    const items = ops.map((op) => {
        const startMs = startMsOf(op);
        if (startMs === null) return null;
        const s = partsOf(startMs, timeZone);
        const startMin = s.hour * 60 + s.minute;
        const endMs = endMsOf(op);
        let endMin = startMin + UNKNOWN_SPAN_MINUTES;
        if (endMs !== null && endMs > startMs) {
            const e = partsOf(endMs, timeZone);
            endMin = sameDay({ year: e.year, month: e.month, day: e.day }, day) ? e.hour * 60 + e.minute : 24 * 60;
        }
        return { op, startMin, endMin: Math.min(24 * 60, Math.max(endMin, startMin + SLOT_MINUTES / 2)) };
    }).filter((v): v is { op: HydratedOperation; startMin: number; endMin: number } => v !== null)
        .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.op.id.localeCompare(b.op.id));

    const out: DayBlock[] = [];
    let run: DayBlock[] = [];
    let runEnd = -1;
    let colEnds: number[] = [];
    const closeRun = () => {
        for (const b of run) b.cols = Math.max(1, colEnds.length);
        out.push(...run);
        run = [];
        colEnds = [];
        runEnd = -1;
    };
    for (const it of items) {
        if (run.length > 0 && it.startMin >= runEnd) closeRun();
        let col = colEnds.findIndex((end) => end <= it.startMin);
        if (col === -1) {
            col = colEnds.length;
            colEnds.push(it.endMin);
        } else {
            colEnds[col] = it.endMin;
        }
        run.push({ ...it, col, cols: 1 });
        runEnd = Math.max(runEnd, it.endMin);
    }
    if (run.length > 0) closeRun();
    return out;
}

/**
 * Where the staff's move of an operation lands: the new start, and the end moved by the same amount (the window
 * keeps its length; no end stays no end). Null for a start that is not a real time.
 */
export function movedWindow(
    op: Pick<HydratedOperation, 'scheduledStart' | 'scheduledEnd'>,
    startIso: string | null,
): { scheduledStart: string; scheduledEnd: string | null } | null {
    if (!startIso) return null;
    const next = Date.parse(startIso);
    if (!Number.isFinite(next)) return null;
    const from = op.scheduledStart ? Date.parse(op.scheduledStart) : NaN;
    const to = op.scheduledEnd ? Date.parse(op.scheduledEnd) : NaN;
    const span = Number.isFinite(from) && Number.isFinite(to) && to > from ? to - from : null;
    return { scheduledStart: new Date(next).toISOString(), scheduledEnd: span === null ? null : new Date(next + span).toISOString() };
}

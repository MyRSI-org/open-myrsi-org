/**
 * Where an operation sits on the Operations Centre, for one viewer.
 *
 * Placement only: an operation's LANE is read from its status and the viewer's clock — Live now,
 * Tonight, This week, Later, Still planning, Recently closed — and moves between lanes as the clock
 * moves. Nothing here ever becomes a status: a Scheduled operation whose start has passed is still
 * Scheduled, and still sits in Tonight, until a person goes live.
 *
 * Every calendar word is the VIEWER's: "tonight" is the rest of their calendar day in their zone (the
 * profile's IANA zone, else the browser's), times are 24-hour in that zone, and the zone is named once
 * in the header. Pure (Intl only): the centre, the month and the tests read the same rules.
 */
import { OperationStatus, type HydratedOperation, type OperationSeatSummary } from '../../types.js';
import { debriefLock } from './phase.js';
import { operationChecklist, type OperationChecklistKey, type OperationChecklistPurpose } from './checklist.js';

export type LaneKey = 'live' | 'tonight' | 'week' | 'later' | 'planning' | 'closed';

/** The lanes in the order the centre draws them. */
export const LANE_ORDER: readonly LaneKey[] = Object.freeze(['live', 'tonight', 'week', 'later', 'planning', 'closed']);

export const LANE_WORDS: Readonly<Record<LaneKey, string>> = Object.freeze({
    live: 'Live now',
    tonight: 'Tonight',
    week: 'This week',
    later: 'Later',
    planning: 'Still planning',
    closed: 'Recently closed',
});

/** The viewer's clock: the instant, and their zone (IANA; empty or invalid falls back to the browser's). */
export interface LaneClock {
    now: number;
    timeZone?: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;

// ── The zone ─────────────────────────────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A parts formatter for the zone, cached; an unknown zone falls back to the runtime's own. */
function partsFormatter(timeZone?: string | null): Intl.DateTimeFormat {
    const key = typeof timeZone === 'string' ? timeZone.trim() : '';
    const cached = formatters.get(key);
    if (cached) return cached;
    const options: Intl.DateTimeFormatOptions = {
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    };
    let made: Intl.DateTimeFormat;
    try {
        made = new Intl.DateTimeFormat('en-GB', key ? { ...options, timeZone: key } : options);
    } catch {
        made = new Intl.DateTimeFormat('en-GB', options);
    }
    formatters.set(key, made);
    return made;
}

export interface ZonedParts {
    year: number;
    /** 1-12 */
    month: number;
    day: number;
    hour: number;
    minute: number;
    /** 0 = Monday … 6 = Sunday (the centre's weeks start on Monday, as drawn). */
    weekday: number;
}

/** The calendar date and wall time of an instant in the viewer's zone. */
export function zonedParts(ms: number, timeZone?: string | null): ZonedParts {
    const parts = partsFormatter(timeZone).formatToParts(new Date(ms));
    const pick = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? NaN);
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    // Some engines print midnight as 24 under h23's predecessor rules; read it as 0.
    const hour = pick('hour') % 24;
    const minute = pick('minute');
    const weekday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
    return { year, month, day, hour, minute, weekday };
}

/** The viewer's calendar day of an instant, as a whole number (days since 1970-01-01 in that zone). */
export function zonedDayNumber(ms: number, timeZone?: string | null): number {
    const p = zonedParts(ms, timeZone);
    return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

/** 'YYYY-MM-DD' of an instant in the viewer's zone (the month's cell key). */
export function zonedDayKey(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The zone's short name for the header ("GMT", "BST", "UTC+2"); the IANA name when there is none. */
export function zoneLabel(timeZone: string | null | undefined, nowMs: number): string {
    const key = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : undefined;
    try {
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: key, timeZoneName: 'short' }).formatToParts(new Date(nowMs));
        const name = parts.find((p) => p.type === 'timeZoneName')?.value;
        if (name) return name;
    } catch {
        // An unknown zone: fall through to the runtime's own.
    }
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

const two = (n: number): string => String(n).padStart(2, '0');

/** "20:00" — 24-hour, the viewer's zone. */
export function clock24(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${two(p.hour)}:${two(p.minute)}`;
}

/** "THU 19:00" */
export function dayClock(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${WEEKDAYS[p.weekday]} ${two(p.hour)}:${two(p.minute)}`;
}

/** "12 OCT 19:00" */
export function dateClock(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${p.day} ${MONTHS[p.month - 1]} ${two(p.hour)}:${two(p.minute)}`;
}

/** "12 OCT" */
export function dayMonth(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${p.day} ${MONTHS[p.month - 1]}`;
}

/** "12 OCT 2025" */
export function dayMonthYear(ms: number, timeZone?: string | null): string {
    const p = zonedParts(ms, timeZone);
    return `${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
}

// ── The operation's instants ─────────────────────────────────────────────────────────────────────

const msOf = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
};

/** When it starts (or started): the schedule, else the moment it went live. */
export function startMsOf(op: Pick<HydratedOperation, 'scheduledStart' | 'activeStartTime'>): number | null {
    return msOf(op.scheduledStart) ?? msOf(op.activeStartTime);
}

/** When it ends (or is planned to). */
export function endMsOf(op: Pick<HydratedOperation, 'scheduledEnd' | 'activeEndTime'>): number | null {
    return msOf(op.activeEndTime) ?? msOf(op.scheduledEnd);
}

/** "T-2H 10M", "T-40M", "T-2D 4H" before the instant; "T+42M", "T+1H 05M" after it. */
export function countdownWords(targetMs: number, nowMs: number): string {
    const diff = targetMs - nowMs;
    const sign = diff >= 0 ? '-' : '+';
    const mins = Math.floor(Math.abs(diff) / 60000);
    const days = Math.floor(mins / 1440);
    const hours = Math.floor((mins % 1440) / 60);
    const rest = mins % 60;
    if (days > 0) return `T${sign}${days}D${hours > 0 ? ` ${hours}H` : ''}`;
    if (hours > 0) return `T${sign}${hours}H ${two(rest)}M`;
    return `T${sign}${rest}M`;
}

/** "0:42 in" style elapsed words for a live op ("1h 58m", "42m"). */
export function elapsedWords(fromMs: number, nowMs: number): string {
    const mins = Math.max(0, Math.floor((nowMs - fromMs) / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}h ${two(m)}m` : `${m}m`;
}

// ── Placement ────────────────────────────────────────────────────────────────────────────────────

/** A stub the client filled out (OperationsContext): a PIN op off the viewer's roster. */
export const isWithheld = (op: { withheld?: unknown }): boolean => op.withheld === 'code';

/**
 * A joint operation another org has invited the viewer's org to and that org has not accepted. The list
 * carries it so the invite can be answered (the rail's card, operations:manage), but it is not on the
 * viewer's board yet: until the org accepts, the host refuses the viewer every read and write of it
 * (verifyOperationAccess admits the host and ACCEPTED allies only). So it never sits in a lane, among
 * the month's operations, in an overlap or in "Seats still to fill". A stub carries no org, so it is
 * one only with the server's marker, which the invited org's managers alone are sent.
 */
export function isPendingInvite(op: Pick<HydratedOperation, 'organizationId' | 'alliedOrgs' | 'invitation'>, viewerOrgId: string | null | undefined): boolean {
    if (!viewerOrgId) return false;
    if (op.invitation === 'pending') return true;
    if (!op.organizationId || op.organizationId === viewerOrgId) return false;
    return !(op.alliedOrgs ?? []).some((a) => a.organizationId === viewerOrgId && a.accepted);
}

/** An invite the viewer's org has to answer (the rail's card, the month's dashed invite): its own link pending, or the marked PIN stub. */
export function isInviteToAnswer(op: Pick<HydratedOperation, 'organizationId' | 'alliedOrgs' | 'invitation'>, viewerOrgId: string | null | undefined): boolean {
    if (!isPendingInvite(op, viewerOrgId)) return false;
    return op.invitation === 'pending' || (op.alliedOrgs ?? []).some((a) => a.organizationId === viewerOrgId && !a.accepted);
}

/** The invite's name on the card and the month: a PIN operation's stub has none to give, so it is "Classified", as the board draws it. */
export const inviteNameOf = (op: Pick<HydratedOperation, 'name' | 'withheld'>): string => (isWithheld(op) ? 'Classified' : op.name);

/**
 * The lane an operation sits in for this viewer, or null when it is not on the lanes (a closed
 * operation whose debrief has locked lives on in the month only).
 *   Active     → Live now
 *   Planning   → Still planning
 *   Concluded  → Recently closed while its debrief is open (the org's window, phase.ts debriefLock)
 *   Scheduled  → Tonight when it starts on the viewer's calendar day (or its start has passed and
 *                nobody went live: still Scheduled, still here), This week within the next six days,
 *                Later beyond that or with no start.
 */
export function laneOf(op: Pick<HydratedOperation, 'status' | 'scheduledStart' | 'activeStartTime' | 'activeEndTime' | 'debriefLocksAt'>, clock: LaneClock): LaneKey | null {
    switch (op.status) {
        case OperationStatus.Active:
            return 'live';
        case OperationStatus.Planning:
            return 'planning';
        case OperationStatus.Concluded:
            return debriefLock(op, clock.now).locked ? null : 'closed';
        case OperationStatus.Scheduled: {
            const start = msOf(op.scheduledStart);
            if (start === null) return 'later';
            const days = zonedDayNumber(start, clock.timeZone) - zonedDayNumber(clock.now, clock.timeZone);
            if (days <= 0) return 'tonight';
            if (days <= 6) return 'week';
            return 'later';
        }
        default:
            return null;
    }
}

/** The viewer has a part in it: a seat, or a place on the roster (a stub never says). */
export function isMine(op: Pick<HydratedOperation, 'seatSummary' | 'viewer' | 'withheld'>): boolean {
    if (isWithheld(op)) return false;
    return !!op.seatSummary?.mine || !!op.viewer?.onRoster;
}

export interface LaneBoard {
    /** "Live now · you're on it": the live operation the viewer has a part in (pulled out of its lane). */
    liveMine: HydratedOperation | null;
    /** "Next up for you": the soonest scheduled one the viewer has a part in (it stays in its lane too). */
    nextMine: HydratedOperation | null;
    lanes: Record<LaneKey, HydratedOperation[]>;
}

const byStart = (a: HydratedOperation, b: HydratedOperation): number =>
    (startMsOf(a) ?? Number.POSITIVE_INFINITY) - (startMsOf(b) ?? Number.POSITIVE_INFINITY) || a.id.localeCompare(b.id);
const byNewest = (at: (op: HydratedOperation) => number | null) => (a: HydratedOperation, b: HydratedOperation): number =>
    (at(b) ?? 0) - (at(a) ?? 0) || a.id.localeCompare(b.id);

/** The whole board for one viewer: every lane sorted, and the two pinned commitments. */
export function laneBoard(ops: readonly HydratedOperation[], clock: LaneClock): LaneBoard {
    const lanes: Record<LaneKey, HydratedOperation[]> = { live: [], tonight: [], week: [], later: [], planning: [], closed: [] };
    for (const op of ops) {
        const lane = laneOf(op, clock);
        if (lane) lanes[lane].push(op);
    }
    lanes.live.sort(byStart);
    lanes.tonight.sort(byStart);
    lanes.week.sort(byStart);
    lanes.later.sort(byStart);
    lanes.planning.sort(byNewest((op) => msOf(op.updatedAt) ?? msOf(op.createdAt)));
    lanes.closed.sort(byNewest((op) => endMsOf(op)));

    const liveMine = lanes.live.find(isMine) ?? null;
    if (liveMine) lanes.live = lanes.live.filter((op) => op.id !== liveMine.id);
    const nextMine = [...lanes.tonight, ...lanes.week, ...lanes.later].find(isMine) ?? null;
    return { liveMine, nextMine, lanes };
}

/** "20:00 – 23:30": the lane's span, first start to last end (or last start), in the viewer's zone. */
export function laneSpanWords(ops: readonly HydratedOperation[], timeZone?: string | null): string | null {
    const starts = ops.map(startMsOf).filter((v): v is number => v !== null);
    if (starts.length === 0) return null;
    const ends = ops.map((op) => endMsOf(op) ?? startMsOf(op)).filter((v): v is number => v !== null);
    const first = Math.min(...starts);
    const last = Math.max(...ends, ...starts);
    return first === last ? clock24(first, timeZone) : `${clock24(first, timeZone)} – ${clock24(last, timeZone)}`;
}

/** The List's Past: a row's word, and when it closed with its year (Past runs back past this one). */
export const PAST_WORD = 'Closed';
export function closedOnWords(op: Pick<HydratedOperation, 'scheduledEnd' | 'activeEndTime'>, timeZone?: string | null): string {
    const end = endMsOf(op);
    return end === null ? '' : dayMonthYear(end, timeZone);
}

/** The row's "when", in the lane's grain: a time tonight, a weekday this week, a date beyond. */
export function whenWords(op: HydratedOperation, lane: LaneKey, timeZone?: string | null): string {
    if (lane === 'closed') {
        const end = endMsOf(op);
        return end === null ? '' : dayMonth(end, timeZone);
    }
    const start = startMsOf(op);
    if (start === null) return lane === 'planning' ? 'No date set' : '';
    if (lane === 'live' || lane === 'tonight') return clock24(start, timeZone);
    if (lane === 'week') return dayClock(start, timeZone);
    return dateClock(start, timeZone);
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────

/** "OP-4B71C9": the first six hex digits of the uuid. */
export function opCode(id: string): string {
    return `OP-${id.replace(/[^0-9a-f]/gi, '').slice(0, 6).toUpperCase()}`;
}

/** "9 of 12 seats", or null when the seats could not be read (no count, never a wrong one). */
export function seatWords(summary: OperationSeatSummary | null | undefined): string | null {
    if (!summary) return null;
    return `${summary.claimed} of ${summary.total} seat${summary.total === 1 ? '' : 's'}`;
}

/** The viewer's own seat as drawn: "Nightjar · Scanner", or the seat alone when it has no element. */
export function mySeatWords(summary: OperationSeatSummary | null | undefined): string | null {
    const mine = summary?.mine;
    if (!mine) return null;
    return mine.element ? `${mine.element} · ${mine.label}` : mine.label;
}

/** "Joint · 3 orgs": the host and the allies that accepted. */
export function jointWords(op: Pick<HydratedOperation, 'isJoint' | 'alliedOrgs'>): string | null {
    if (!op.isJoint) return null;
    const accepted = (op.alliedOrgs ?? []).filter((a) => a.accepted).length;
    return `Joint · ${accepted + 1} org${accepted + 1 === 1 ? '' : 's'}`;
}

/**
 * Each scheduled or live operation that shares time with another, by id — an advisory the row and
 * the create page show ("Overlaps OP KESTREL"), never a refusal. Only operations with a start and an
 * end can be said to overlap.
 */
export function overlapsOf(ops: readonly HydratedOperation[]): Map<string, HydratedOperation[]> {
    const windows = ops
        .filter((op) => !isWithheld(op) && (op.status === OperationStatus.Scheduled || op.status === OperationStatus.Active))
        .map((op) => ({ op, start: startMsOf(op), end: msOf(op.scheduledEnd) }))
        .filter((w): w is { op: HydratedOperation; start: number; end: number } => w.start !== null && w.end !== null && w.end > w.start);
    const out = new Map<string, HydratedOperation[]>();
    for (const a of windows) {
        for (const b of windows) {
            if (a.op.id === b.op.id) continue;
            if (a.start < b.end && b.start < a.end) out.set(a.op.id, [...(out.get(a.op.id) ?? []), b.op]);
        }
    }
    return out;
}

/** The operations a new window (`start`..`end`) would share time with: the create page's advisory. */
export function overlappingWindow(ops: readonly HydratedOperation[], startMs: number | null, endMs: number | null): HydratedOperation[] {
    if (startMs === null || endMs === null || endMs <= startMs) return [];
    return ops.filter((op) => {
        if (isWithheld(op)) return false;
        if (op.status !== OperationStatus.Scheduled && op.status !== OperationStatus.Active) return false;
        const s = startMsOf(op);
        const e = msOf(op.scheduledEnd);
        return s !== null && e !== null && s < endMs && startMs < e;
    }).sort(byStart);
}

export const CHECKLIST_SHORT_WORDS: Readonly<Record<OperationChecklistKey, string>> = Object.freeze({
    start: 'Start time',
    mission: 'Mission line',
    seat: 'Seats',
    comms: 'Comms net',
    payout: 'Payout model',
});

/**
 * The checklist lines a status move would be refused on, read from a LIST row (the seats as their count). Seats
 * nobody could read are never a gap here: the server decides on the press, and its words are shown.
 */
export function listChecklistGaps(op: HydratedOperation, purpose: OperationChecklistPurpose): OperationChecklistKey[] {
    const seatsKnown = op.seatSummary != null;
    return operationChecklist({
        scheduledStart: op.scheduledStart ?? null,
        description: op.description ?? null,
        seatCount: op.seatSummary?.total ?? 0,
        commsPlanCount: Array.isArray(op.commsPlan) ? op.commsPlan.length : 0,
        payoutMode: op.payoutMode ?? null,
    }, purpose).filter((i) => i.blocking && !i.done && (i.key !== 'seat' || seatsKnown)).map((i) => i.key);
}

/**
 * A draft's progress toward publishing: the blocking checklist lines done, and the ones missing. A
 * line nobody could read (the seats, when the count came back unreadable) is neither done nor
 * missing — it is left out rather than guessed.
 */
export function draftProgress(op: HydratedOperation): { pct: number; missing: OperationChecklistKey[] } {
    const seatsKnown = op.seatSummary != null;
    const items = operationChecklist({
        scheduledStart: op.scheduledStart ?? null,
        description: op.description ?? null,
        seatCount: op.seatSummary?.total ?? 0,
        commsPlanCount: Array.isArray(op.commsPlan) ? op.commsPlan.length : 0,
        payoutMode: op.payoutMode ?? null,
    }, 'publish').filter((i) => i.blocking && (i.key !== 'seat' || seatsKnown));
    const done = items.filter((i) => i.done).length;
    return {
        pct: items.length === 0 ? 0 : Math.round((done / items.length) * 100),
        missing: items.filter((i) => !i.done).map((i) => i.key),
    };
}

/** The rail's "Seats still to fill": open scheduled or live operations with free seats, soonest first. */
export function seatsToFill(ops: readonly HydratedOperation[], limit = 4): Array<{ op: HydratedOperation; open: number }> {
    return ops
        .filter((op) => !isWithheld(op) && (op.status === OperationStatus.Scheduled || op.status === OperationStatus.Active))
        .filter((op) => !!op.seatSummary && op.seatSummary.total > op.seatSummary.claimed)
        .sort(byStart)
        .slice(0, limit)
        .map((op) => ({ op, open: (op.seatSummary as OperationSeatSummary).total - (op.seatSummary as OperationSeatSummary).claimed }));
}

// ── The month ────────────────────────────────────────────────────────────────────────────────────

/** The weeks of a month, Monday first, each day as its date (1-31) or null for the padding. */
export function monthWeeks(year: number, month1: number): Array<Array<number | null>> {
    const first = new Date(Date.UTC(year, month1 - 1, 1));
    const days = new Date(Date.UTC(year, month1, 0)).getUTCDate();
    const lead = (first.getUTCDay() + 6) % 7;
    const cells: Array<number | null> = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
    while (cells.length % 7 !== 0) cells.push(null);
    const weeks: Array<Array<number | null>> = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return weeks;
}

/** Operations by the viewer's calendar day of their start ('YYYY-MM-DD'), each day soonest first. */
export function opsByDay(ops: readonly HydratedOperation[], timeZone?: string | null): Map<string, HydratedOperation[]> {
    const out = new Map<string, HydratedOperation[]>();
    for (const op of [...ops].sort(byStart)) {
        const start = startMsOf(op);
        if (start === null) continue;
        const key = zonedDayKey(start, timeZone);
        out.set(key, [...(out.get(key) ?? []), op]);
    }
    return out;
}

export const MONTH_WORDS = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);
export const WEEKDAY_WORDS = WEEKDAYS;

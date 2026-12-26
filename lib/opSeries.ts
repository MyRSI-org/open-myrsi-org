// =============================================================================
// =============================================================================
// Pure: no imports, safe in the browser and on the server. A series is weekly, fortnightly or 4-weekly, at most 52 times.
// Its times are wall-clock times of one IANA zone, so an operation at 20:00 stays at 20:00 across a clock change: each
// occurrence is the first date plus whole weeks on the calendar, read through the zone, never plus a count of milliseconds.
//
// Two instants a wall clock cannot name one-for-one. A time inside the spring gap (01:30 when 01:00 jumps to 02:00) is read on
// the offset before the change, so it lands at 02:30 that one night and goes back to 01:30 the next. A time the autumn repeats
// (01:30 twice) is the first of the two.

export const SERIES_EVERY_WEEKS = Object.freeze([1, 2, 4] as const);
export type SeriesEveryWeeks = typeof SERIES_EVERY_WEEKS[number];

/** 043's `operation_series_occurrences_check`. */
export const SERIES_MIN_OCCURRENCES = 2;
export const SERIES_MAX_OCCURRENCES = 52;
/** The instances kept made ahead (the fill's horizon, and the most one series edit reaches). */
export const SERIES_AHEAD = 8;
/** An operation with no end time repeats at this length: `duration_minutes` has to hold something. */
export const SERIES_DEFAULT_MINUTES = 120;

export const SERIES_WORDS = Object.freeze({
    draft: 'Publish the operation first. A series starts from a published operation.',
    joint: "A joint operation can't repeat. Start the series from an operation of your own org.",
    pin: "An operation with a code can't repeat.",
    already: 'This operation is already part of a series.',
    noStart: 'Give the operation a start time first.',
    startPassed: 'Its start time has passed. Move it first.',
    everyWeeks: 'A series repeats every week, every 2 weeks or every 4 weeks.',
    occurrences: `A series runs ${SERIES_MIN_OCCURRENCES} to ${SERIES_MAX_OCCURRENCES} times.`,
    timeZone: "That time zone isn't one we know.",
    none: "This operation isn't part of a series.",
    stopped: 'This series has stopped.',
    changed: 'This series changed while you were editing. Look again.',
    nothing: 'Nothing to change in the series.',
    tooBig: 'This order is too long to repeat.',
    field: "One of the series' fields isn't valid.",
    instance: "This one couldn't be saved.",
    /** A series edit or a stop read this one, and it has since started or been changed by hand. */
    moved: 'This one started or was changed by hand in the meantime, so it was left as it is.',
    /** A series edit read this one, and it has since been deleted by hand. */
    gone: 'This one was deleted in the meantime.',
    /** The instance's own line, once its order was edited by hand. */
    detached: 'This one no longer follows the series.',
    /** The series' own line to staff, while the fill has stopped. */
    fillStopped: 'Nothing new is being made: whoever set this series up has left or no longer manages operations, or its order is refused as it stands. Edit it to start it again.',
});

export interface SeriesRule {
    everyWeeks: SeriesEveryWeeks;
    /** 0 Sunday to 6 Saturday, in the series' zone (043's `weekday`). */
    weekday: number;
    /** HH:MM, 24-hour, in the series' zone. */
    localTime: string;
    timeZone: string;
    durationMinutes: number;
    occurrences: number;
    /** YYYY-MM-DD: the first occurrence's date in the series' zone. Every later one is this plus whole weeks. */
    firstDate: string;
}

export interface SeriesRuleInput {
    startIso: string | null | undefined;
    endIso?: string | null;
    timeZone: unknown;
    everyWeeks: unknown;
    occurrences: unknown;
}

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const DAY_MS = 86_400_000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

export const isSeriesEveryWeeks = (v: unknown): v is SeriesEveryWeeks => (SERIES_EVERY_WEEKS as readonly unknown[]).includes(v);

/** A named zone only: Intl also takes a fixed offset ("+01:00"), which would not follow a clock change. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
        });
        formatters.set(timeZone, f);
    }
    return f;
}

/** Is this an IANA zone the runtime knows? Bounded as 043's check is. */
export function isSeriesTimeZone(v: unknown): v is string {
    if (typeof v !== 'string' || v.length < 1 || v.length > 64 || !ZONE_NAME.test(v)) return false;
    try {
        formatterOf(v);
        return true;
    } catch {
        return false;
    }
}

interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

/** What a clock in this zone reads at this instant. */
function wallOf(ms: number, timeZone: string): Wall {
    const parts: Record<string, string> = {};
    for (const p of formatterOf(timeZone).formatToParts(new Date(ms))) parts[p.type] = p.value;
    return {
        year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
        hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
        weekday: WEEKDAYS.indexOf(parts.weekday),
    };
}

/** How far this zone's clock stands ahead of UTC at this instant. */
function offsetAt(ms: number, timeZone: string): number {
    const w = wallOf(ms, timeZone);
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The instant this zone's clock reads this date and time (the file comment's two exceptions included). */
function instantOfWall(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
    const asIfUtc = Date.UTC(year, month - 1, day, hour, minute);
    // The offsets either side of any change near this date; a day clear of it, so each is the offset the change leaves alone.
    const onOffsetBefore = asIfUtc - offsetAt(asIfUtc - DAY_MS, timeZone);
    const onOffsetAfter = asIfUtc - offsetAt(asIfUtc + DAY_MS, timeZone);
    const reads = (ms: number): boolean => {
        const w = wallOf(ms, timeZone);
        return w.year === year && w.month === month && w.day === day && w.hour === hour && w.minute === minute;
    };
    if (reads(onOffsetBefore) && reads(onOffsetAfter)) return Math.min(onOffsetBefore, onOffsetAfter);
    if (reads(onOffsetAfter)) return onOffsetAfter;
    return onOffsetBefore;
}

/** Why this rule would be refused, in the server's words; null when it would be accepted. */
export function seriesRuleProblem(input: SeriesRuleInput): string | null {
    if (!isSeriesEveryWeeks(input.everyWeeks)) return SERIES_WORDS.everyWeeks;
    const n = input.occurrences;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < SERIES_MIN_OCCURRENCES || n > SERIES_MAX_OCCURRENCES) return SERIES_WORDS.occurrences;
    if (!isSeriesTimeZone(input.timeZone)) return SERIES_WORDS.timeZone;
    if (!input.startIso || !Number.isFinite(Date.parse(input.startIso))) return SERIES_WORDS.noStart;
    return null;
}

/** The rule an operation's own start makes: its weekday, wall time and date in the zone, its length. Throws the refusal in words. */
export function seriesRuleOf(input: SeriesRuleInput): SeriesRule {
    const problem = seriesRuleProblem(input);
    if (problem !== null) throw new Error(problem);
    const timeZone = input.timeZone as string;
    const startMs = Date.parse(input.startIso as string);
    const endMs = input.endIso ? Date.parse(input.endIso) : NaN;
    const w = wallOf(startMs, timeZone);
    return {
        everyWeeks: input.everyWeeks as SeriesEveryWeeks,
        weekday: w.weekday,
        localTime: `${pad2(w.hour)}:${pad2(w.minute)}`,
        timeZone,
        durationMinutes: Number.isFinite(endMs) && endMs > startMs ? Math.max(1, Math.round((endMs - startMs) / 60_000)) : SERIES_DEFAULT_MINUTES,
        occurrences: input.occurrences as number,
        firstDate: `${w.year}-${pad2(w.month)}-${pad2(w.day)}`,
    };
}

export interface SeriesOccurrence {
    /** 1 is the operation the series started from. */
    seq: number;
    startIso: string;
    endIso: string;
}

/** One occurrence's window, or null for a seq outside the rule (never past the 52 cap). */
export function seriesOccurrence(rule: SeriesRule, seq: number): SeriesOccurrence | null {
    if (!Number.isInteger(seq) || seq < 1 || seq > Math.min(rule.occurrences, SERIES_MAX_OCCURRENCES)) return null;
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rule.firstDate);
    const time = /^(\d{1,2}):(\d{2})/.exec(rule.localTime);
    if (!date || !time) return null;
    // Calendar days, on UTC's plain calendar: a clock change never moves the date.
    const at = new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]) + (seq - 1) * rule.everyWeeks * 7));
    const startMs = instantOfWall(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), Number(time[1]), Number(time[2]), rule.timeZone);
    return { seq, startIso: new Date(startMs).toISOString(), endIso: new Date(startMs + rule.durationMinutes * 60_000).toISOString() };
}

/** Every occurrence of the rule, in order. */
export function seriesOccurrences(rule: SeriesRule): SeriesOccurrence[] {
    const out: SeriesOccurrence[] = [];
    for (let seq = 1; seq <= Math.min(rule.occurrences, SERIES_MAX_OCCURRENCES); seq++) {
        const occurrence = seriesOccurrence(rule, seq);
        if (occurrence) out.push(occurrence);
    }
    return out;
}

/** "Every Tue 20:00", "Every 2 weeks, Tue 20:00": the series' own weekday and clock, whoever reads it. */
export function ruleWords(rule: Pick<SeriesRule, 'everyWeeks' | 'weekday' | 'localTime'>): string {
    const day = WEEKDAYS[rule.weekday] ?? '';
    const time = /^(\d{1,2}):(\d{2})/.exec(rule.localTime);
    const clock = time ? `${pad2(Number(time[1]))}:${time[2]}` : rule.localTime;
    return rule.everyWeeks === 1 ? `Every ${day} ${clock}` : `Every ${rule.everyWeeks} weeks, ${day} ${clock}`;
}

/** How many are left counting this instance ("8 left" on the first of eight), never below none. */
export const seriesLeft = (occurrences: number, seq: number): number => Math.max(0, occurrences - seq + 1);

/** The zone a series this viewer makes runs on: the zone they chose, else their browser's. Null when neither is a named zone. */
export function viewerSeriesZone(chosen: string | null | undefined): string | null {
    if (isSeriesTimeZone(chosen)) return chosen;
    try {
        const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return isSeriesTimeZone(own) ? own : null;
    } catch {
        return null;
    }
}

// ── What the server answers (the wire's shapes, read by the screens: browser code never imports from server code) ─────────

/** One instance a series edit or a stop could not reach: named, the rest stand. */
export interface SeriesInstanceFailure {
    operationId: string;
    seq: number | null;
    scheduledStart: string | null;
    words: string;
}

export interface MakeSeriesAnswer {
    seriesId: string;
    rev: number;
    made: number;
    occurrences: number;
}

export interface UpdateSeriesAnswer {
    rev: number;
    /** The instances this edit reached, soonest first. */
    reached: string[];
    /** The instances it could not save, each named; the rest stand. */
    failed: SeriesInstanceFailure[];
    /** The creator had left or lost the permission, so this editor now owns the series. */
    takenOver: boolean;
    /** The fill had stopped and runs again. */
    fillResumes: boolean;
    /** Members a raise took off the instances' rosters (and any it could not judge), in words. */
    rosterDropWords?: string;
}

export interface StopSeriesAnswer {
    stopped: true;
    already: boolean;
    removed: string[];
    failed: SeriesInstanceFailure[];
}

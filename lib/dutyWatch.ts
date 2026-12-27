/**
 * No React, no DB: it compiles under both tsconfigs, so the rota's writer and the cover grid read one set of bounds
 * and one calendar.
 *
 * A watch is a published slot [startsAt, endsAt), stored as two instants. Its bounds mirror duty_watches_window_check.
 * The calendar is the keeper's or the viewer's time zone, so the expansion of days by weeks and the week grid are
 * wall-clock rules that hold across a daylight-saving change. An away spell is UTC days, turned into instants by one
 * function here.
 *
 * Wall-clock times the zone skips or repeats: a skipped time (the spring change) is read an hour on, as the clock
 * shows it; a repeated time (the autumn change) is its first occurrence.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** duty_watches_window_check: a slot runs 30 minutes to 12 hours. */
export const WATCH_MIN_MS = 30 * MINUTE_MS;
export const WATCH_MAX_MS = 12 * HOUR_MS;
/** At most 200 slots start in any one week: any seven days, so every viewer's week is bounded. */
export const WATCH_WEEK_CAP = 200;
/** A keeper adds 1 to 4 weeks at once, and no slot starts more than 4 weeks from now. */
export const WATCH_WEEKS_MAX = 4;
export const WATCH_AHEAD_MAX_MS = WATCH_WEEKS_MAX * WEEK_MS;
/** A holder may go on duty for their watch from 30 minutes before it starts until it ends. */
export const WATCH_START_EARLY_MS = 30 * MINUTE_MS;

export const WATCH_TIMES_PROBLEM = 'Select a start and an end.';
export const WATCH_ORDER_PROBLEM = 'The end must be after the start.';
export const WATCH_SHORT_PROBLEM = 'A watch must be at least 30 minutes.';
export const WATCH_LONG_PROBLEM = 'A watch can be 12 hours at most.';
export const WATCH_PAST_PROBLEM = 'That time has passed.';
export const WATCH_FAR_PROBLEM = 'Watches can be set up to 4 weeks ahead.';
export const WATCH_CAP_PROBLEM = 'A week can hold 200 watches at most.';
export const WATCH_DAYS_PROBLEM = 'Select at least one day.';
export const WATCH_WEEKS_PROBLEM = 'Select 1 to 4 weeks.';
export const WATCH_WEEK_PROBLEM = 'Select a week.';
export const WATCH_ZONE_PROBLEM = 'Select a time zone.';

type Instant = string | number | Date;

/** A half-open span of instants, epoch ms: [startsAt, endsAt). */
export interface Span {
    startsAt: number;
    endsAt: number;
}

const toMs = (v: Instant | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
};

// ── Bounds ───────────────────────────────────────────────────────────────────────

/**
 * The one sentence a slot is refused with, or null: readable, ends after it starts, 30 minutes to 12 hours (both
 * inclusive, as the CHECK's BETWEEN), not started yet, and starting at most 4 weeks from `now`.
 */
export function watchWindowProblem(w: { startsAt: Instant; endsAt: Instant }, now: number): string | null {
    const s = toMs(w.startsAt);
    const e = toMs(w.endsAt);
    if (s === null || e === null) return WATCH_TIMES_PROBLEM;
    if (e <= s) return WATCH_ORDER_PROBLEM;
    if (e - s < WATCH_MIN_MS) return WATCH_SHORT_PROBLEM;
    if (e - s > WATCH_MAX_MS) return WATCH_LONG_PROBLEM;
    if (s < now) return WATCH_PAST_PROBLEM;
    if (s - now > WATCH_AHEAD_MAX_MS) return WATCH_FAR_PROBLEM;
    return null;
}

/**
 * Would adding `added` put more than 200 starts in any seven days that hold one of them. Only a week an added slot is
 * in is judged, so a week already over (never written by this rule) does not block an unrelated add.
 */
export function watchCapProblem(existingStarts: readonly Instant[], addedStarts: readonly Instant[]): string | null {
    const all: Array<{ at: number; added: boolean }> = [];
    for (const v of existingStarts) { const at = toMs(v); if (at !== null) all.push({ at, added: false }); }
    for (const v of addedStarts) { const at = toMs(v); if (at !== null) all.push({ at, added: true }); }
    all.sort((a, b) => a.at - b.at || Number(a.added) - Number(b.added));
    // The busiest seven days that hold an added slot begin at a slot's start (slide the window up to its first slot).
    let hi = 0;
    let addedInWindow = 0;
    for (let lo = 0; lo < all.length; lo++) {
        if (hi < lo) { hi = lo; addedInWindow = 0; }
        while (hi < all.length && all[hi].at < all[lo].at + WEEK_MS) { if (all[hi].added) addedInWindow++; hi++; }
        if (addedInWindow > 0 && hi - lo > WATCH_WEEK_CAP) return WATCH_CAP_PROBLEM;
        if (all[lo].added) addedInWindow--;
    }
    return null;
}

/** May the holder go on duty for this slot now: from 30 minutes before its start until its end. */
export function watchStartOpen(w: { startsAt: Instant; endsAt: Instant }, now: number): boolean {
    const s = toMs(w.startsAt);
    const e = toMs(w.endsAt);
    return s !== null && e !== null && now >= s - WATCH_START_EARLY_MS && now < e;
}

// ── The calendar in a time zone ──────────────────────────────────────────────────

const FORMATS = new Map<string, Intl.DateTimeFormat>();
function formatFor(timeZone: string): Intl.DateTimeFormat | null {
    const hit = FORMATS.get(timeZone);
    if (hit) return hit;
    try {
        const f = new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        });
        FORMATS.set(timeZone, f);
        return f;
    } catch {
        return null;
    }
}

/** A zone Intl knows. An absent zone is not one: it would fall through to the machine's own. */
export function isKnownZone(timeZone: unknown): timeZone is string {
    return typeof timeZone === 'string' && timeZone.trim() !== '' && formatFor(timeZone) !== null;
}

/** The wall clock at `ms` in the zone, as if it were UTC (epoch ms). */
function wallAt(ms: number, f: Intl.DateTimeFormat): number {
    const parts = f.formatToParts(ms);
    const n = (t: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'), n('second'));
}
const offsetAt = (ms: number, f: Intl.DateTimeFormat): number => wallAt(ms, f) - Math.floor(ms / 1000) * 1000;

/** The instant a wall-clock time (as if UTC) names in the zone: a repeated time its first occurrence, a skipped one an hour on. */
function instantOfWall(wall: number, f: Intl.DateTimeFormat): number {
    const before = offsetAt(wall - DAY_MS, f);
    const after = offsetAt(wall + DAY_MS, f);
    const fits = [wall - before, wall - after].filter((t) => offsetAt(t, f) === wall - t);
    return fits.length > 0 ? Math.min(...fits) : wall - before;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A calendar day 'YYYY-MM-DD' as UTC midnight (epoch ms), or null when it is not a real day. */
function dayMs(day: unknown): number | null {
    if (typeof day !== 'string') return null;
    const m = DAY_RE.exec(day);
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(ms).toISOString().slice(0, 10) === day ? ms : null;
}
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** 'HH:MM' as minutes after midnight, or null. */
function minutesOf(time: unknown): number | null {
    if (typeof time !== 'string') return null;
    const m = TIME_RE.exec(time);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
/** The Monday of the week holding a calendar day (UTC midnight in, UTC midnight out). */
const mondayOf = (ms: number): number => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;

/** The instant a calendar day and a wall-clock time name in a zone. */
export function zonedInstant(day: string, time: string, timeZone: string): number | null {
    const d = dayMs(day);
    const t = minutesOf(time);
    const f = isKnownZone(timeZone) ? formatFor(timeZone) : null;
    if (d === null || t === null || !f) return null;
    return instantOfWall(d + t * MINUTE_MS, f);
}

export interface WatchPattern {
    /** Any day of the first week, 'YYYY-MM-DD' on the keeper's calendar; the week runs Monday to Sunday. */
    weekOf: string;
    /** Days of the week, 0 Monday to 6 Sunday. */
    days: readonly number[];
    /** Wall-clock times 'HH:MM' in the zone; an end at or before the start is on the next day. */
    start: string;
    end: string;
    /** 1 to 4 weeks. */
    weeks: number;
    timeZone: string;
}

/**
 * The slots a pattern makes: every picked day of every week, in start order, each at its wall-clock times in the zone
 * (so 19:00 stays 19:00 across a daylight-saving change, and the instants move). Each slot is still judged by
 * watchWindowProblem: a night the clocks change may run an hour over or under.
 */
export function expandWatches(p: WatchPattern): { slots: Span[] } | { problem: string } {
    const first = dayMs(p.weekOf);
    if (first === null) return { problem: WATCH_WEEK_PROBLEM };
    if (!Number.isInteger(p.weeks) || p.weeks < 1 || p.weeks > WATCH_WEEKS_MAX) return { problem: WATCH_WEEKS_PROBLEM };
    const days = [...new Set(p.days)].sort((a, b) => a - b);
    if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { problem: WATCH_DAYS_PROBLEM };
    const startMin = minutesOf(p.start);
    const endMin = minutesOf(p.end);
    if (startMin === null || endMin === null) return { problem: WATCH_TIMES_PROBLEM };
    const f = isKnownZone(p.timeZone) ? formatFor(p.timeZone) : null;
    if (!f) return { problem: WATCH_ZONE_PROBLEM };
    const monday = mondayOf(first);
    const slots: Span[] = [];
    for (let w = 0; w < p.weeks; w++) {
        for (const d of days) {
            const day = monday + (w * 7 + d) * DAY_MS;
            const endDay = endMin > startMin ? day : day + DAY_MS;
            slots.push({ startsAt: instantOfWall(day + startMin * MINUTE_MS, f), endsAt: instantOfWall(endDay + endMin * MINUTE_MS, f) });
        }
    }
    return { slots };
}

export interface WeekDay extends Span {
    /** The calendar day in the zone, 'YYYY-MM-DD'. */
    day: string;
}
export interface WeekGrid extends Span {
    timeZone: string;
    /** Monday to Sunday; a day the clocks change is 23 or 25 hours long. */
    days: WeekDay[];
}

/**
 * The week holding `at` in the zone, `offsetWeeks` on (the cover's pager): Monday 00:00 to the next Monday 00:00 on
 * the zone's clock, as instants, and its seven days. Null for an unreadable instant or a zone Intl does not know.
 */
export function weekGrid(at: Instant, timeZone: string, offsetWeeks = 0): WeekGrid | null {
    const ms = toMs(at);
    const f = isKnownZone(timeZone) ? formatFor(timeZone) : null;
    if (ms === null || !f || !Number.isInteger(offsetWeeks)) return null;
    const wall = wallAt(ms, f);
    const monday = mondayOf(wall - (wall % DAY_MS + DAY_MS) % DAY_MS) + offsetWeeks * WEEK_MS;
    const bounds = Array.from({ length: 8 }, (_, i) => instantOfWall(monday + i * DAY_MS, f));
    const days = Array.from({ length: 7 }, (_, i) => ({ day: dayOf(monday + i * DAY_MS), startsAt: bounds[i], endsAt: bounds[i + 1] }));
    return { timeZone, startsAt: bounds[0], endsAt: bounds[7], days };
}

/** The column of a week a slot sits in, by its start: 0 Monday to 6 Sunday, or -1 outside the week. */
export function dayIndexOf(at: Instant, grid: WeekGrid): number {
    const ms = toMs(at);
    if (ms === null) return -1;
    return grid.days.findIndex((d) => ms >= d.startsAt && ms < d.endsAt);
}

// ── Away ───────────────────────────────────────────────────────────────

export interface AwayDays {
    startsOn: string;
    endsOn: string;
}

/** The instants an away spell covers: [startsOn 00:00Z, endsOn + 1 day 00:00Z). Null for unreadable or reversed days. */
export function awayInterval(spell: AwayDays): Span | null {
    const s = dayMs(spell.startsOn);
    const e = dayMs(spell.endsOn);
    if (s === null || e === null || e < s) return null;
    return { startsAt: s, endsAt: e + DAY_MS };
}

/** Does a slot fall in a span, any part of it (both half-open, so a slot ending at the span's start is clear of it). */
export function overlaps(slot: { startsAt: Instant; endsAt: Instant }, span: Span): boolean {
    const s = toMs(slot.startsAt);
    const e = toMs(slot.endsAt);
    return s !== null && e !== null && s < span.endsAt && e > span.startsAt;
}

/** Is a slot inside an away spell (a claim is refused then, and a held one is opened). */
export function watchInAway(slot: { startsAt: Instant; endsAt: Instant }, spell: AwayDays): boolean {
    const span = awayInterval(spell);
    return span !== null && overlaps(slot, span);
}

/**
 * What a change to a spell adds: the instants `after` covers that `before` did not (an extension at either end; a spell
 * moved clear of the old one, all of it). A spell cut short adds nothing, so a released slot never comes back. With
 * no `before` (a new spell), the whole spell.
 */
export function awayAdded(before: AwayDays | null, after: AwayDays): Span[] {
    const next = awayInterval(after);
    if (!next) return [];
    const prev = before ? awayInterval(before) : null;
    if (!prev || prev.endsAt <= next.startsAt || prev.startsAt >= next.endsAt) return [next];
    const out: Span[] = [];
    if (next.startsAt < prev.startsAt) out.push({ startsAt: next.startsAt, endsAt: prev.startsAt });
    if (next.endsAt > prev.endsAt) out.push({ startsAt: prev.endsAt, endsAt: next.endsAt });
    return out;
}

// ── Claims, the take and the gap ───────────────────────────────────────────

/** A held slot whose holder is not on duty may be taken by any member from 15 minutes in. */
export const WATCH_TAKE_AFTER_MS = 15 * MINUTE_MS;
/** A gap a holder opens (drop, away, leaving) is owed to the keepers when the slot starts within 7 days. */
export const WATCH_GAP_OWED_WITHIN_MS = 7 * DAY_MS;
/** The tick's reminder: a held slot's holder is told 15 minutes before it starts (unless already on duty). */
export const WATCH_REMIND_BEFORE_MS = 15 * MINUTE_MS;
/** A slot is deleted 90 days after it ends. */
export const WATCH_RETENTION_DAYS = 90;
/** The cover reads four weeks back and four ahead (the pager's bounds). */
export const COVER_WEEKS_BACK = 4;
export const COVER_WEEKS_AHEAD = 4;

/** The words a watch write is refused with. One list, so the writer and the cover say the same thing. */
export const WATCH_WORDS = Object.freeze({
    noRota: 'The rota is off in this org.',
    notFound: 'Watch not found.',
    ended: 'That watch has ended.',
    running: 'That watch has already started.',
    taken: 'That watch has just been taken.',
    held: 'That watch is already held.',
    notYet: 'It opens to others 15 minutes after the start.',
    holderOnDuty: 'The holder is on duty.',
    away: 'You are away at that time.',
    overlap: 'You already hold a watch at that time.',
    notYours: "You don't hold that watch.",
    notOpenYet: 'You can start 30 minutes before the watch.',
    weekHasSlots: 'That week already has watches.',
    nothingToRepeat: 'That week has no watches to repeat.',
    allPassed: 'That time has passed.',
    couldNotCheck: "Couldn't check the rota. Try again.",
});

/** Is the slot running at `now` (started, not ended). */
export function watchRunning(w: { startsAt: Instant; endsAt: Instant }, now: number): boolean {
    const s = toMs(w.startsAt);
    const e = toMs(w.endsAt);
    return s !== null && e !== null && now >= s && now < e;
}

/** Has the slot ended at `now`. An unreadable slot reads as ended (nothing is offered on it). */
export function watchEnded(w: { endsAt: Instant }, now: number): boolean {
    const e = toMs(w.endsAt);
    return e === null || now >= e;
}

/** The instant a held slot becomes takeable (15 minutes in), or null for an unreadable one. */
export function watchTakeAt(w: { startsAt: Instant }): number | null {
    const s = toMs(w.startsAt);
    return s === null ? null : s + WATCH_TAKE_AFTER_MS;
}

/** May a held slot be taken now: 15 minutes in and not ended (the holder's live shift is the caller's to read). */
export function watchTakeOpen(w: { startsAt: Instant; endsAt: Instant }, now: number): boolean {
    const at = watchTakeAt(w);
    return at !== null && now >= at && !watchEnded(w, now);
}

/** Is an opened gap owed to the keepers: the slot has not ended and starts within 7 days of `now`. */
export function watchGapOwed(w: { startsAt: Instant; endsAt: Instant }, now: number): boolean {
    const s = toMs(w.startsAt);
    return s !== null && !watchEnded(w, now) && s - now <= WATCH_GAP_OWED_WITHIN_MS;
}

/**
 * The same wall-clock span a number of weeks on in the zone (Repeat last week): 19:00 to 23:00 stays 19:00 to 23:00
 * across a daylight-saving change, and the instants move. Null for an unreadable span or a zone Intl does not know.
 */
export function spanWeeksOn(span: { startsAt: Instant; endsAt: Instant }, timeZone: string, weeks = 1): Span | null {
    const s = toMs(span.startsAt);
    const e = toMs(span.endsAt);
    const f = isKnownZone(timeZone) ? formatFor(timeZone) : null;
    if (s === null || e === null || !f || !Number.isInteger(weeks)) return null;
    return { startsAt: instantOfWall(wallAt(s, f) + weeks * WEEK_MS, f), endsAt: instantOfWall(wallAt(e, f) + weeks * WEEK_MS, f) };
}

/** The cover's week offset, clamped to four back and four ahead; anything unreadable is this week. */
export function clampCoverWeek(week: unknown): number {
    const n = typeof week === 'number' ? week : typeof week === 'string' && /^-?\d{1,3}$/.test(week) ? Number(week) : 0;
    if (!Number.isInteger(n)) return 0;
    return Math.min(Math.max(n, -COVER_WEEKS_BACK), COVER_WEEKS_AHEAD);
}

/**
 * The week offset from this week (in the zone) of the week holding a calendar day 'YYYY-MM-DD' (read at its UTC noon),
 * clamped as clampCoverWeek. Null for an unreadable day or zone.
 */
export function coverWeekOfDay(day: string, timeZone: string, now: number): number | null {
    const d = dayMs(day);
    const here = weekGrid(now, timeZone, 0);
    const there = d === null ? null : weekGrid(d + 12 * HOUR_MS, timeZone, 0);
    if (!here || !there) return null;
    return clampCoverWeek(Math.round((there.startsAt - here.startsAt) / WEEK_MS));
}

/** The UTC day 'YYYY-MM-DD' of an instant (the screen's own week address, its Thursday noon, is written by it). */
export function utcDayOfInstant(at: Instant): string | null {
    const ms = toMs(at);
    return ms === null ? null : dayOf(ms);
}

/**
 * A cover address may name its week by an INSTANT, 'YYYY-MM-DDTHHMMZ' (UTC, to the minute; the notice link's alphabet has
 * no ':' or '.'), the week that instant falls in for the viewer's zone. A gap or removal notice names the slot's start
 * so: a UTC day would open the neighbouring week near a week's edge for a viewer far from UTC. The day form stays
 * readable (old links, the screen's own address).
 */
const WEEK_AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})Z$/;

/** An instant as a cover address's week ('2026-10-26T0100Z'), floored to its minute; null when unreadable. */
export function weekAtOfInstant(at: Instant): string | null {
    const ms = toMs(at);
    if (ms === null) return null;
    const iso = new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
    return `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}Z`;
}

/** The instant a cover address's week names in the instant form, or null (the day form, or anything unreadable). */
export function instantOfWeekAt(v: unknown): number | null {
    if (typeof v !== 'string') return null;
    const m = WEEK_AT_RE.exec(v);
    if (!m) return null;
    const [y, mo, d, hh, mm] = m.slice(1).map(Number);
    if (hh > 23 || mm > 59) return null;
    const ms = Date.UTC(y, mo - 1, d, hh, mm);
    return weekAtOfInstant(ms) === v ? ms : null;
}

/** The week offset from this week (in the zone) of the week an instant falls in, clamped as clampCoverWeek. */
export function coverWeekOfInstant(at: number, timeZone: string, now: number): number | null {
    const here = weekGrid(now, timeZone, 0);
    const there = Number.isFinite(at) ? weekGrid(at, timeZone, 0) : null;
    if (!here || !there) return null;
    return clampCoverWeek(Math.round((there.startsAt - here.startsAt) / WEEK_MS));
}

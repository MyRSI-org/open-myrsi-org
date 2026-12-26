import { ACADEMY_DELIVERIES, ACADEMY_REQUEST_STATES, ACADEMY_RSVP, courseDuration, minutesWords, REQUEST_STATE_WORDS, type AcademyDelivery, type CourseDuration } from '../../../../lib/academy';
import {
    ACADEMY_PAGE_MAX, type AcademyAskLine, type AcademyBlock, type AcademyCatalogueRow, type AcademyDateRun, type AcademyHeldCert,
    type AcademyLearning, type AcademyMeets, type AcademyPerson, type AcademyResume, type AcademyWatchLine,
} from '../../../../lib/academyReads';
import { GOV_SEARCH_MAX, parseGovSearch } from '../../../../lib/governmentReads';
import type { ListMeta } from '../../../../types';

/**
 * The member's Learning and Catalogue, the pure half: an answer landed only in its own shape, the catalogue's query, and
 * the words each line says. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isMinutes = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);

export function isPerson(v: unknown): v is AcademyPerson {
    return isObj(v) && isId(v.id) && isStr(v.name) && isStrOrNull(v.avatarUrl ?? null) && (v.former === undefined || v.former === true);
}

export function isListMeta(v: unknown): v is ListMeta {
    return isObj(v) && isCount(v.cap) && isCount(v.returned) && typeof v.saturated === 'boolean' && isStrOrNull(v.oldestIncludedAt ?? null);
}

/** One band: its data when it is the shape `ok` says, else Unavailable (never a guess at what it held). */
export function band<T>(raw: unknown, shaped: (data: unknown) => data is T): AcademyBlock<T> {
    if (isObj(raw) && raw.state === 'ok' && shaped(raw.data)) return { state: 'ok', data: raw.data };
    return { state: 'unavailable' };
}

function isResume(v: unknown): v is AcademyResume | null {
    if (v === null) return true;
    if (!isObj(v) || !isStr(v.enrollmentId) || !isStr(v.courseId) || !isStr(v.courseTitle)) return false;
    const l = v.lesson;
    if (l !== null && !(isObj(l) && isId(l.id) && isStr(l.title) && isMinutes(l.minutes ?? null))) return false;
    if (!isCount(v.lessonsDone) || !isCount(v.lessonsTotal)) return false;
    const j = v.judged;
    if (!isObj(j) || !isCount(j.done) || !isCount(j.total)) return false;
    const i = v.instructors;
    return isObj(i) && Array.isArray(i.people) && i.people.every(isPerson) && typeof i.more === 'boolean';
}

const isRsvpOrNull = (v: unknown): boolean => v === null || (ACADEMY_RSVP as readonly unknown[]).includes(v);

function isDateRun(v: unknown): v is AcademyDateRun {
    return isObj(v) && isStr(v.sessionId) && isStr(v.enrollmentId) && isStr(v.courseId) && isStr(v.courseTitle) && isStr(v.runTitle)
        && isStrOrNull(v.startsAt ?? null) && isStrOrNull(v.endsAt ?? null) && isStrOrNull(v.location ?? null) && isStr(v.status) && isRsvpOrNull(v.answer ?? null);
}
function isWatch(v: unknown): v is AcademyWatchLine {
    return isObj(v) && isStr(v.courseId) && isStr(v.courseTitle) && isStrOrNull(v.sessionId ?? null) && isStrOrNull(v.runTitle ?? null);
}
function isDates(v: unknown): v is { runs: AcademyDateRun[]; watches: AcademyWatchLine[] } {
    return isObj(v) && Array.isArray(v.runs) && v.runs.every(isDateRun) && Array.isArray(v.watches) && v.watches.every(isWatch);
}
function isAsk(v: unknown): v is AcademyAskLine {
    return isObj(v) && isStr(v.id) && isStr(v.sessionId) && isStrOrNull(v.courseId ?? null) && isStrOrNull(v.courseTitle ?? null)
        && isStrOrNull(v.runTitle ?? null) && isStr(v.status) && isStrOrNull(v.reason ?? null) && isStr(v.askedAt) && isStrOrNull(v.decidedAt ?? null);
}
function isAsks(v: unknown): v is { rows: AcademyAskLine[]; meta: ListMeta } {
    return isObj(v) && Array.isArray(v.rows) && v.rows.every(isAsk) && isListMeta(v.meta);
}
const CURRENCIES = ['no_interval', 'current', 'due_soon', 'stale'];
function isHeld(v: unknown): v is AcademyHeldCert[] {
    return Array.isArray(v) && v.every((h) => isObj(h) && isObj(h.certificate) && isId(h.certificate.id) && isStr(h.certificate.name)
        && isStr(h.awardedAt) && isStrOrNull(h.reviewedAt ?? null) && CURRENCIES.includes(h.currency as string) && isStrOrNull(h.dueAt ?? null));
}
function isCounts(v: unknown): v is { finished: number; withdrawn: number } {
    return isObj(v) && isCount(v.finished) && isCount(v.withdrawn);
}

/** `academy_learning`'s answer, each band landed on its own; null when the answer is not the read at all. */
export function landLearning(raw: unknown): AcademyLearning | null {
    const l = isObj(raw) ? raw.academyLearning : null;
    if (!isObj(l)) return null;
    return {
        resume: band(l.resume, isResume),
        dates: band(l.dates, isDates),
        asks: band(l.asks, isAsks),
        held: band(l.held, isHeld),
        counts: band(l.counts, isCounts),
    };
}

// ── The catalogue ─────────────────────────────────────────────────────────────────────────────────────────────────

/** How you take it: the quick row's words for the three deliveries, and All. */
export const DELIVERY_QUICK_WORDS: Readonly<Record<AcademyDelivery, string>> = Object.freeze({
    cohort: 'Together', self_paced: 'Alone', assessment: 'Just an assessment',
});
export type DeliveryChoice = 'all' | AcademyDelivery;
export const isDeliveryChoice = (v: unknown): v is DeliveryChoice => v === 'all' || (ACADEMY_DELIVERIES as readonly unknown[]).includes(v);

export interface CatalogueFilter { q: string; delivery: DeliveryChoice }
export const NO_CATALOGUE_FILTER: CatalogueFilter = Object.freeze({ q: '', delivery: 'all' });
export const isCatalogueFiltered = (f: CatalogueFilter): boolean => f.q.trim() !== '' || f.delivery !== 'all';

/** The page sizes the reader may choose: the server's page is at most ACADEMY_PAGE_MAX. */
export const CATALOGUE_SIZES: readonly number[] = Object.freeze([25, ACADEMY_PAGE_MAX]);
export const CATALOGUE_SEARCH_MAX = GOV_SEARCH_MAX;

/** Why a typed search would be refused (the server's own rule), else null. */
export function catalogueSearchProblem(typed: string): string | null {
    const r = parseGovSearch(typed);
    return 'problem' in r ? r.problem : null;
}

/** The subset query a filter, a page size and a cursor become. */
export function catalogueQuery(f: CatalogueFilter, size: number, cursor: string | null): string {
    const parts = [`academy_catalogue&limit=${Math.min(Math.max(Math.trunc(size) || ACADEMY_PAGE_MAX, 1), ACADEMY_PAGE_MAX)}`];
    const q = f.q.trim();
    if (q !== '') parts.push(`q=${encodeURIComponent(q)}`);
    if (f.delivery !== 'all') parts.push(`delivery=${f.delivery}`);
    if (cursor) parts.push(`after=${encodeURIComponent(cursor)}`);
    return parts.join('&');
}

const DURATION_KINDS = ['summed', 'partial', 'unknown', 'no_lessons', 'assessment'];
function isDuration(v: unknown): v is CourseDuration {
    if (!isObj(v) || !DURATION_KINDS.includes(v.kind as string)) return false;
    if (v.kind === 'summed') return isCount(v.minutes);
    if (v.kind === 'partial') return isCount(v.minutes) && isCount(v.untimed);
    if (v.kind === 'unknown') return isCount(v.untimed);
    return true;
}
function isMeets(v: unknown): v is AcademyMeets {
    return isObj(v) && isCount(v.met) && isCount(v.of) && Array.isArray(v.gaps);
}
function isCatalogueRow(v: unknown): v is AcademyCatalogueRow {
    return isObj(v) && isStr(v.id) && isStr(v.title) && isStrOrNull(v.description ?? null) && (ACADEMY_DELIVERIES as readonly unknown[]).includes(v.delivery)
        && isStr(v.access) && isDuration(v.duration) && (v.award === null || (isObj(v.award) && isId(v.award.id) && isStr(v.award.name)))
        && (v.meets === undefined || isMeets(v.meets));
}

/** `academy_catalogue`'s page; null when the answer is not that shape (a failed read, never an empty list). */
export function landCataloguePage(raw: unknown): { rows: AcademyCatalogueRow[]; meta: ListMeta; next: string | null } | null {
    if (!isObj(raw)) return null;
    const rows = raw.academyCatalogue;
    if (!Array.isArray(rows) || !rows.every(isCatalogueRow) || !isListMeta(raw.academyCatalogueMeta)) return null;
    const next = raw.academyCatalogueNext;
    if (next !== null && next !== undefined && !isStr(next)) return null;
    return { rows, meta: raw.academyCatalogueMeta, next: isStr(next) && next !== '' ? next : null };
}

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Who may take a seat, in the course's own two sentences. */
export function accessWords(access: string): string {
    return access === 'open' ? 'Anyone can take a seat' : 'We pick who goes on it';
}

/** A course's length on a card: the summed time, a floor, or what could not be summed (never a 0). */
export function durationShortWords(d: CourseDuration): string {
    switch (d.kind) {
        case 'summed': return minutesWords(d.minutes);
        case 'partial': return `At least ${minutesWords(d.minutes)}`;
        case 'unknown': return 'Length not given';
        case 'no_lessons': return 'No lessons yet';
        case 'assessment': return "On the run's date";
    }
}

/** How a member stands against a course's bar (advice only, never a refusal). */
export const meetsWords = (m: AcademyMeets): string => `You meet ${m.met.toLocaleString('en-GB')} of ${m.of.toLocaleString('en-GB')}`;

/** A lesson's time: the author's minutes and its required reading's (the pages its reader may read). */
export const lessonDuration = (minutes: number | null, requiredMinutes: number | null = null): CourseDuration =>
    courseDuration('cohort', [{ estimatedMinutes: minutes, requiredMinutes }]);

/**
 * A lesson's length (the resume line, the player's header); in-lesson progress is not tracked. A lesson that gives no
 * time but whose reading does is a floor.
 */
export function lessonLengthWords(minutes: number | null, requiredMinutes: number | null = null): string {
    const d = lessonDuration(minutes, requiredMinutes);
    if (d.kind === 'summed') return `${minutesWords(d.minutes)} lesson`;
    if (d.kind === 'partial') return `At least ${minutesWords(d.minutes)} lesson`;
    return 'No time given';
}

/** A lesson's minutes on an outline line or the player's rail: 8m, a floor when only its reading is timed; null when neither is. */
export function lessonMinutesShort(minutes: number | null, requiredMinutes: number | null = null): string | null {
    const d = lessonDuration(minutes, requiredMinutes);
    if (d.kind === 'summed') return `${d.minutes}m`;
    if (d.kind === 'partial') return `At least ${d.minutes}m`;
    return null;
}

/** A learner's answer to a dated run, in words. */
export function answerWords(answer: AcademyDateRun['answer']): string {
    if (answer === 'yes') return "You'll be there";
    if (answer === 'no') return "You can't make it";
    return 'Not answered yet';
}

/** Where an ask got to, in the status registry's words. */
export function askStateWords(status: string): string {
    return (ACADEMY_REQUEST_STATES as readonly string[]).includes(status) ? REQUEST_STATE_WORDS[status as keyof typeof REQUEST_STATE_WORDS] : 'Closed';
}

const DAY_MS = 86_400_000;
/** "Asked today", "Asked yesterday", "Asked 9 days ago". */
export function askedWords(askedAt: string, now: number): string {
    const t = Date.parse(askedAt);
    if (!Number.isFinite(t)) return 'Asked';
    const days = Math.max(0, Math.floor((now - t) / DAY_MS));
    if (days === 0) return 'Asked today';
    if (days === 1) return 'Asked yesterday';
    return `Asked ${days.toLocaleString('en-GB')} days ago`;
}

/** A month in the viewer's zone: "Mar 2026", or "Oct" alone for this year's (the review line). */
/** A zone the formatter takes, else the device's (a stored zone that is not one never throws a screen). */
function zoneOf(timeZone: string | undefined): string | undefined {
    if (!timeZone) return undefined;
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone });
        return timeZone;
    } catch {
        return undefined;
    }
}

/** A month in the viewer's zone: "Mar 2026", or "Oct" alone for this year's (the review line). */
export function monthWords(iso: string | null, timeZone: string | undefined, now: number, yearAlways = true): string | null {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return null;
    const zone = zoneOf(timeZone);
    const year = (ms: number) => new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: zone }).format(ms);
    const withYear = yearAlways || year(t) !== year(now);
    return new Intl.DateTimeFormat('en-GB', { month: 'short', ...(withYear ? { year: 'numeric' as const } : {}), timeZone: zone }).format(t);
}

/** What a held certificate says on its line: needs review, review due, or when it was awarded. */
export function heldWords(h: AcademyHeldCert, timeZone: string | undefined, now: number): { words: string; tone: 'ok' | 'warn' } {
    if (h.currency === 'stale') return { words: 'Needs review', tone: 'warn' };
    if (h.currency === 'due_soon') return { words: `Review due ${monthWords(h.dueAt, timeZone, now, false) ?? 'soon'}`, tone: 'warn' };
    return { words: monthWords(h.awardedAt, timeZone, now) ?? 'Held', tone: 'ok' };
}

/** The soonest dated run the member is on (the server sorts them), for Home's widget. */
export function nextDateOf(dates: { runs: readonly AcademyDateRun[] }): AcademyDateRun | null {
    return dates.runs.find((r) => r.startsAt !== null) ?? null;
}

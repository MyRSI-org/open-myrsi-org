import { ACADEMY_ATTENDANCE, ACADEMY_DELIVERIES, ACADEMY_WORDS, ATTENDANCE_WORDS, NUDGE_SPACING_MS, type AcademyAttendance, type AcademyRsvp } from '../../../../lib/academy';
import {
    ACADEMY_PAGE_MAX, ACADEMY_RUN_TABS, type AcademyPage, type AcademyRosterLine, type AcademyRunRecord, type AcademyRunRow, type AcademyRunTab,
} from '../../../../lib/academyReads';
import { isListMeta, isPerson } from '../learning/learningModel';
import { fromZonedDatetimeValue, toZonedDatetimeValue, type FormatPrefs } from '../../../../lib/time';
import { isRunRow, newRunProblems, type NewRunForm } from '../workspace/workspaceModel';

/**
 * Runs, the run and people in flight, the pure half: the Runs list's filter and the subset query it becomes
 * (`academy_runs`: one tab at a time and the Course facet, both in SQL), a run record and a Runs page landed only in their
 * own shape (not the shape is a failed read, never an empty list), who may run it, its phases and their moves, and the
 * words a roster line says. This run's facts only: nothing here reads, counts or says anything about another run. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isAttendance = (v: unknown): v is AcademyAttendance | null => v === null || (ACADEMY_ATTENDANCE as readonly unknown[]).includes(v);
const isAnswer = (v: unknown): v is AcademyRsvp | null => v === null || v === 'yes' || v === 'no';

// ── Who may run it ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface RunActor { canInstruct: boolean; canManage: boolean }

/**
 * Whether the viewer may work this run (the Switch, the phase moves, attendance, Add members, the nudge, Withdraw selected):
 * the gate those writers hold, read from the server, never guessed. `api/services.ts` maps each to academy:instruct and
 * `lib/db/academy` asserts the run with `assertCanRunSession` / `assertHoldsRun`: a Learning Manager (academy:manage), or
 * one of the run's or its course's instructors (`held`, which the reader sends on the run as on a Runs row).
 */
export const mayRunSession = (actor: RunActor, held: boolean): boolean => actor.canInstruct && (actor.canManage || held);

/** Add members sends at most this many in one go: the server's own batch cap (lib/db/academy.ts MAX_ASSIGN). */
export const ASSIGN_MAX = 200;

/**
 * Add members' toast in the server's count (assignStudents answers how many it put on, one withdrawn from the run put back
 * among them), said against the `sent` ticks: "N added" when every one went on, "N of M added" when fewer did, "Already on
 * the run" only when nobody did (the server puts back or refuses a withdrawn one, so 0 is every one sent on it already).
 */
export function addedWords(answer: unknown, sent: number): string {
    if (typeof answer !== 'number' || !Number.isSafeInteger(answer) || answer < 0) return 'Added to the run';
    if (answer === 0) return 'Already on the run';
    const n = answer.toLocaleString('en-GB');
    return answer < sent ? `${n} of ${sent.toLocaleString('en-GB')} added` : `${n} added`;
}

// ── The Runs list ──────────────────────────────────────────────────────────────────────────────────────────────────

export const RUN_TAB_WORDS: Readonly<Record<AcademyRunTab, string>> = Object.freeze({
    upcoming: 'Upcoming', running: 'Running', finished: 'Finished', cancelled: 'Cancelled',
});
export const isRunTab = (v: unknown): v is AcademyRunTab => (ACADEMY_RUN_TABS as readonly unknown[]).includes(v);
/** What a tab with no run says, on a read that succeeded. */
export const RUN_TAB_NONE: Readonly<Record<AcademyRunTab, string>> = Object.freeze({
    upcoming: 'Nothing is scheduled.', running: 'No run is under way.', finished: 'No run has finished.', cancelled: 'No run was cancelled.',
});

export interface RunsFilter { tab: AcademyRunTab; courseId: string | null }
export const NO_RUNS_FILTER: RunsFilter = Object.freeze({ tab: 'upcoming', courseId: null });
export const RUNS_SIZES: readonly number[] = Object.freeze([25, ACADEMY_PAGE_MAX]);

/** The subset query a filter, a page size and a cursor become. */
export function runsQuery(f: RunsFilter, size: number, cursor: string | null): string {
    const parts = [`academy_runs&limit=${Math.min(Math.max(Math.trunc(size) || ACADEMY_PAGE_MAX, 1), ACADEMY_PAGE_MAX)}`, `tab=${f.tab}`];
    if (f.courseId) parts.push(`course=${encodeURIComponent(f.courseId)}`);
    if (cursor) parts.push(`after=${encodeURIComponent(cursor)}`);
    return parts.join('&');
}

/** `academy_runs`'s answer: its rows, its meta and its cursor, or null when it is not that shape. */
export function landRunsPage(raw: unknown): AcademyPage<AcademyRunRow> | null {
    if (!isObj(raw)) return null;
    const rows = raw.academyRuns;
    if (!Array.isArray(rows) || !rows.every(isRunRow) || !isListMeta(raw.academyRunsMeta)) return null;
    const next = raw.academyRunsNext ?? null;
    if (!isStrOrNull(next)) return null;
    return { rows: rows as AcademyRunRow[], meta: raw.academyRunsMeta, next };
}

/** The Course facet's choices: the courses `academy_courses` sent (id and title), or null when it is not that shape. */
export function landCourseChoices(raw: unknown): Array<{ id: string; title: string }> | null {
    if (!isObj(raw) || !Array.isArray(raw.academyCourses)) return null;
    const rows = raw.academyCourses;
    if (!rows.every((r) => isObj(r) && isStr(r.id) && isStr(r.title))) return null;
    return (rows as Array<{ id: string; title: string }>).map((r) => ({ id: r.id, title: r.title }));
}

// ── One run ────────────────────────────────────────────────────────────────────────────────────────────────────────

function isRosterLine(v: unknown): v is AcademyRosterLine {
    return isObj(v) && isStr(v.enrollmentId) && isPerson(v.learner) && isStr(v.status) && isAnswer(v.answer ?? null) && isAttendance(v.attendance ?? null)
        && (v.presentMinutes === null || v.presentMinutes === undefined || isCount(v.presentMinutes)) && isCount(v.lessonsDone) && isCount(v.lessonsTotal)
        && Array.isArray(v.verdicts) && v.verdicts.every((x) => isObj(x) && isId(x.outcomeId) && (x.verdict === 'competent' || x.verdict === 'not_yet_competent'))
        && typeof v.readyToRecommend === 'boolean' && isStrOrNull(v.recommendedAt ?? null) && isStrOrNull(v.lastActivityAt ?? null);
}
const COUNT_KEYS = ['taken', 'confirmed', 'declined', 'silent', 'present', 'late', 'absent', 'excused', 'verdictsRecorded', 'verdictsTotal'] as const;

/** `academy_run`'s answer as the run and people in flight read it; null when it is not that shape. */
export function landRun(raw: unknown): AcademyRunRecord | null {
    const r = isObj(raw) ? raw.academyRun : null;
    if (!isObj(r)) return null;
    const c = r.counts;
    const roster = r.roster;
    const ok = isStr(r.id) && isStr(r.title) && isStr(r.courseId) && isStr(r.courseTitle) && (ACADEMY_DELIVERIES as readonly unknown[]).includes(r.delivery)
        && isStr(r.status) && typeof r.isImplicit === 'boolean' && isStrOrNull(r.startsAt ?? null) && isStrOrNull(r.endsAt ?? null)
        && isStrOrNull(r.location ?? null) && (r.capacity === null || isCount(r.capacity)) && typeof r.enrolmentOpen === 'boolean' && typeof r.held === 'boolean' && isStrOrNull(r.nudgedAt ?? null)
        && isObj(c) && COUNT_KEYS.every((k) => isCount(c[k]))
        && Array.isArray(r.competencies) && r.competencies.every((x) => isObj(x) && isId(x.id) && isStr(x.title) && typeof x.required === 'boolean')
        && Array.isArray(r.instructors) && r.instructors.every(isPerson)
        && isObj(roster) && Array.isArray(roster.rows) && roster.rows.every(isRosterLine) && isListMeta(roster.meta) && isStrOrNull(roster.next ?? null);
    return ok ? r as unknown as AcademyRunRecord : null;
}

/** The run's phase, as its strip names it; null for a status that is none of them. */
export type RunPhase = 'scheduled' | 'running' | 'finished' | 'cancelled';
export function runPhase(status: string): RunPhase | null {
    switch (status) {
        case 'scheduled': return 'scheduled';
        case 'in_progress': return 'running';
        case 'completed': return 'finished';
        case 'cancelled': return 'cancelled';
        default: return null;
    }
}
/** The strip: Scheduled · Running · Finished (a cancelled run has none; it says it was cancelled). */
export const PHASE_STEPS = Object.freeze([
    { key: 'scheduled', label: 'Scheduled' }, { key: 'running', label: 'Running' }, { key: 'finished', label: 'Finished' },
] as const);

export type RunMove = 'start' | 'finish' | 'cancel';
/** What the run may do next (the server's SESSION_TRANSITIONS: no way out of finished or cancelled). */
export function runMoves(status: string): RunMove[] {
    if (status === 'scheduled') return ['start', 'cancel'];
    if (status === 'in_progress') return ['finish', 'cancel'];
    return [];
}
/** The one-way door's sentence, drawn under the tape while the run is under way and in Finish's dialog. */
export const FINISH_WORDS = 'Finishing a run is permanent. Finish it when the verdicts are in, not when the evening ends.';
export const CANCELLED_WORDS = ACADEMY_WORDS.RUN_CANCELLED.words;

/** A run still to finish takes people, so its Switch shows; a finished or cancelled one takes nobody. */
export const takesPeople = (status: string): boolean => status === 'scheduled' || status === 'in_progress';
/** Attendance is taken once a dated run has started: under way or finished; never on a cancelled or a self-paced one. */
export const marksOpen = (run: Pick<AcademyRunRecord, 'status' | 'isImplicit'>): boolean =>
    !run.isImplicit && (run.status === 'in_progress' || run.status === 'completed');
/**
 * Whether a run's silent were nudged inside the last day, when the server refuses another (NUDGED, `NUDGE_SPACING_MS`), so
 * the nudge is not offered: hidden, never refused. A nudge stamped after `now` (the server's clock ahead) counts as inside.
 */
export function nudgedLately(nudgedAt: string | null | undefined, now: number): boolean {
    if (!nudgedAt) return false;
    const at = Date.parse(nudgedAt);
    return Number.isFinite(at) && now - at < NUDGE_SPACING_MS;
}
/** The nudge reaches the silent of a dated run still to start, and not again inside a day of the last. */
export const mayNudge = (run: Pick<AcademyRunRecord, 'status' | 'isImplicit' | 'counts' | 'nudgedAt'>, now: number): boolean =>
    !run.isImplicit && run.status === 'scheduled' && run.counts.silent > 0 && !nudgedLately(run.nudgedAt, now);

/** A learner's answer in words: theirs, or that they have not given one. */
export function answerWords(answer: AcademyRsvp | null): string {
    if (answer === 'yes') return 'Yes';
    if (answer === 'no') return "Can't make it";
    return 'Not answered';
}
export const attendanceWords = (mark: AcademyAttendance | null): string => (mark === null ? 'Not marked' : ATTENDANCE_WORDS[mark]);

/** Mark everyone present: the lines on the page not yet marked (a mark already tapped, or saving, stays as it is). */
export function everyonePresent(rows: readonly AcademyRosterLine[], pending: ReadonlyMap<string, AcademyAttendance>): Array<{ enrollmentId: string; attendance: 'present' }> {
    return rows.filter((r) => r.attendance === null && !pending.has(r.enrollmentId)).map((r) => ({ enrollmentId: r.enrollmentId, attendance: 'present' as const }));
}

/** "9 of 14", or that the course has no lessons. */
export const lessonsWords = (done: number, total: number): string =>
    (total === 0 ? 'No lessons' : `${done.toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')}`);

const DAY = 24 * 60 * 60 * 1000;
/** How long since a self-paced learner last ticked a lesson (people in flight, by stall): "today", "3d", "6w". */
export function stallWords(lastActivityAt: string | null, now: number): string {
    if (lastActivityAt === null) return 'Nothing ticked yet';
    const at = Date.parse(lastActivityAt);
    if (!Number.isFinite(at)) return 'Nothing ticked yet';
    const days = Math.floor(Math.max(0, now - at) / DAY);
    if (days === 0) return 'Ticked today';
    if (days < 14) return `${days}d since a tick`;
    return `${Math.floor(days / 7)}w since a tick`;
}

/** The seats card: "14 / 16" or "14" with no limit, and whether it takes people. */
export function seatsFigure(run: Pick<AcademyRunRecord, 'capacity' | 'counts'>): string {
    const taken = run.counts.taken.toLocaleString('en-GB');
    return run.capacity === null ? taken : `${taken} / ${run.capacity.toLocaleString('en-GB')}`;
}

// ── Edit run ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The run as the form opens on it, its times on the clock the page shows them in (the viewer's zone). */
export const runForm = (run: Pick<AcademyRunRecord, 'title' | 'startsAt' | 'endsAt' | 'location' | 'capacity'>, prefs: FormatPrefs): NewRunForm => ({
    title: run.title, startsAt: toZonedDatetimeValue(run.startsAt, prefs), endsAt: toZonedDatetimeValue(run.endsAt, prefs),
    location: run.location ?? '', capacity: run.capacity === null ? '' : String(run.capacity),
});
/** What stops Edit run from sending: New run's checks, on what was changed alone (a field left as it was is not sent). */
export function editRunProblems(form: NewRunForm, was: NewRunForm, prefs: FormatPrefs): Partial<Record<keyof NewRunForm, string>> {
    const { title, startsAt, endsAt, capacity } = newRunProblems(form, (v) => fromZonedDatetimeValue(v, prefs));
    const timed = form.startsAt !== was.startsAt || form.endsAt !== was.endsAt;
    return {
        ...(title ? { title } : {}), ...(timed && startsAt ? { startsAt } : {}), ...(timed && endsAt ? { endsAt } : {}),
        ...(form.capacity !== was.capacity && capacity ? { capacity } : {}),
    };
}
/** The changed keys alone, as `academy:update_session` takes them; null when nothing was changed. */
export function runChanges(form: NewRunForm, was: NewRunForm, prefs: FormatPrefs): Record<string, string | number | null> | null {
    const out: Record<string, string | number | null> = {};
    if (form.title.trim() !== was.title.trim()) out.title = form.title.trim();
    if (form.startsAt !== was.startsAt) out.startsAt = fromZonedDatetimeValue(form.startsAt, prefs);
    if (form.endsAt !== was.endsAt) out.endsAt = fromZonedDatetimeValue(form.endsAt, prefs);
    if (form.location.trim() !== was.location.trim()) out.location = form.location.trim() || null;
    if (form.capacity.trim() !== was.capacity.trim()) out.capacity = form.capacity.trim() === '' ? null : Number(form.capacity);
    return Object.keys(out).length > 0 ? out : null;
}

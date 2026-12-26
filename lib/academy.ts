// =============================================================================
// The vocabulary and the pure rules
// =============================================================================
// The pure rules the server and the screens share live here too, so a course cannot pass on one side and fail on the
// other: the five publish checks, the recommend predicate (the server's acceptance and the grid's count, one function),
// a course's summed duration and where a course is (its stage). The certificate's refresh rule is lib/certCurrency.ts
// (Admin's interval; it works with the Academy off). Pure: no I/O, no clock, no React.

import { POSITION_REQUIREMENT_KINDS, TENURE_DAYS_MAX, TENURE_DAYS_MIN } from './structure/requirements.js';
import type { AcademyCourseStatus, AcademyEnrollmentStatus, AcademyOutcomeVerdict, AcademySessionStatus } from '../types.js';

// ── What 033's CHECKs hold ───────────────────────────────────────────────────────

/** academy_courses_delivery_v2: v15's two and assessment. */
export const ACADEMY_DELIVERIES = ['cohort', 'self_paced', 'assessment'] as const;
export type AcademyDelivery = typeof ACADEMY_DELIVERIES[number];
export const DELIVERY_WORDS: Readonly<Record<AcademyDelivery, string>> = {
    cohort: 'Cohort', self_paced: 'Self-paced', assessment: 'Just an assessment',
};

/** academy_enrollments_rsvp_check: a learner's answer to a dated run. */
export const ACADEMY_RSVP = ['yes', 'no'] as const;
export type AcademyRsvp = typeof ACADEMY_RSVP[number];
export const RSVP_WORDS: Readonly<Record<AcademyRsvp, string>> = { yes: "I'll be there", no: "Can't make it" };

/** academy_enrollments_attendance_check: what the run's instructor marked. */
export const ACADEMY_ATTENDANCE = ['present', 'late', 'absent', 'excused'] as const;
export type AcademyAttendance = typeof ACADEMY_ATTENDANCE[number];
export const ATTENDANCE_WORDS: Readonly<Record<AcademyAttendance, string>> = {
    present: 'Present', late: 'Late', absent: 'Absent', excused: 'Excused',
};
/** academy_enrollments_present_minutes_check: minutes there, only beside one of these and within a day. */
export const MINUTES_ATTENDANCE: readonly AcademyAttendance[] = ['present', 'late'];
export const PRESENT_MINUTES_MIN = 0;
export const PRESENT_MINUTES_MAX = 1440;

/** academy_outcome_results_note_check: a verdict's note, never blank. A not yet needs one. */
export const VERDICT_NOTE_MAX = 1000;
/** academy_lesson_notes_body_check: a member's own note on a lesson, never blank. */
export const LESSON_NOTE_MAX = 4000;
/**
 * What "blank" means for both notes: made only of these characters (JavaScript's trim() set, written out). Regular-
 * expression class source, read the same by JavaScript and by Postgres (the two CHECKs are `note ~ '[^<this>]'`), so the
 * writer and the database refuse the same notes whatever the database's locale.
 */
export const NOTE_BLANK_CLASS = String.raw` \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;
const NOT_BLANK = new RegExp(`[^${NOTE_BLANK_CLASS}]`);

/** academy_enrollment_requests_status_v2: v15's four and closed (the run ended, the course was archived or the member left). */
export const ACADEMY_REQUEST_STATES = ['pending', 'approved', 'denied', 'withdrawn', 'closed'] as const;
export type AcademyRequestState = typeof ACADEMY_REQUEST_STATES[number];
export const REQUEST_STATE_WORDS: Readonly<Record<AcademyRequestState, string>> = {
    pending: 'Waiting', approved: 'Approved', denied: 'Declined', withdrawn: 'Withdrawn', closed: 'Closed',
};

/** academy_course_requirements: 017's kinds and service-time range for a position (one checker reads both). */
export const COURSE_REQUIREMENT_KINDS = POSITION_REQUIREMENT_KINDS;
export const COURSE_TENURE_DAYS_MIN = TENURE_DAYS_MIN;
export const COURSE_TENURE_DAYS_MAX = TENURE_DAYS_MAX;

/** True when `s` is a note a CHECK of `max` takes: a character outside NOTE_BLANK_CLASS, at most `max` characters. */
export function noteFits(s: string, max: number): boolean {
    return NOT_BLANK.test(s) && [...s].length <= max;
}

// ── The clock and the nudge ─────────────────────────────────────────

/** A dated run within this of its start reminds its roster and instructors, once. */
export const REMINDER_WINDOW_MS = 2 * 60 * 60 * 1000;
/** The nudge reaches a run's silent learners at most once in this. */
export const NUDGE_SPACING_MS = 24 * 60 * 60 * 1000;

// ── A run's batches ───────────────────────────────────────────

/** Attendance entries, a column's learners and a Clear, each at most this many in one go. */
export const RUN_BATCH_MAX = 200;
/** Enrolments certified in one go. */
export const CERTIFY_BATCH_MAX = 50;

// ── Refusals in words ──────────────────────────────────────────────

/**
 * What a stale tab hears when it asks for a v15 Academy read that is gone (`academy_my`, 410 in RETIRED_SUBSETS;
 * get_course, get_session, get_enrollment, get_catalog_course, list_recommended and the four report_* actions, 400 in
 * RETIRED_ACTION_WORDS), after authentication and before any gate.
 */
export const ACADEMY_RETIRED_WORDS = 'The Academy was updated. Reload to see it.';

export const ACADEMY_WORDS = {
    DELIVERY_LOCKED: { status: 409, words: 'People have enrolled, so how this course runs is locked.' },
    DELIVERY_HAS_MODULES: { status: 409, words: 'An assessment has no lessons. Remove the modules first.' },
    DELIVERY_HAS_RUNS: { status: 409, words: "Cancel this course's runs first." },
    PUBLISH_CHECKS: { status: 409, words: "This course can't be published yet:" },
    COURSE_IN_REVIEW: { status: 409, words: 'Editing is frozen until a Learning Manager decides.' },
    WOULD_FAIL_CHECK: { status: 409, words: 'That change would stop this course passing its checks:' },
    NOT_YET_NEEDS_NOTE: { status: 400, words: 'Say what it was based on. A not yet needs a note.' },
    DECLINE_NEEDS_REASON: { status: 400, words: 'Tell them why. The member reads these words.' },
    NOT_RECOMMENDABLE: { status: 409, words: 'A required competency is still outstanding.' },
    CANT_CLEAR: { status: 409, words: 'This learner has been recommended. Their verdicts stand.' },
    NOT_YOUR_RUN: { status: 403, words: "Only this run's instructors can do that." },
    NUDGED: { status: 409, words: 'They were nudged in the last day.' },
    ARCHIVE_RUNS_OPEN: { status: 409, words: 'Finish or cancel its runs first.' },
    RECORD_GONE: { status: 404, words: 'That is no longer available.' },
    /** A module or lesson written on a course that is just an assessment. */
    ASSESSMENT_NO_LESSONS: { status: 409, words: 'An assessment has no lessons.' },
    // The run side.
    /** An answer, attendance, a nudge or a rerun asked of a self-paced course's run, which has no date. */
    NO_DATE: { status: 409, words: 'A self-paced course has no date, so there is nothing to answer, mark or run again.' },
    /** An answer or a nudge once the run has started or finished. */
    ANSWERS_CLOSED: { status: 409, words: 'This run has started, so answers are closed.' },
    RUN_CANCELLED: { status: 409, words: 'This run was cancelled.' },
    /** Add members on a run that has finished (a cancelled one is RUN_CANCELLED). */
    RUN_FINISHED: { status: 409, words: 'This run has finished.' },
    /** A run given an end that is not after its start (New run, Edit run). */
    RUN_ENDS_FIRST: { status: 400, words: 'A run ends after it starts.' },
    /** The seat claim found no place left: Add members with nobody put on, Take a seat, or an ask given a place. */
    RUN_FULL: { status: 409, words: 'That run is full. Free a place first.' },
    /** Staff putting back a learner withdrawn from this run after finishing or being marked on it (033's rejoin would clear it). */
    REJOIN_KEEPS_RECORD: { status: 409, words: 'Someone you picked finished or was marked on this run before being withdrawn. Putting them back would clear that, so add them to another run.' },
    /** Run it again on a course that is not published. */
    COURSE_NOT_RUNNING: { status: 409, words: 'Only a published course can be run.' },
    MINUTES_BESIDE_PRESENT: { status: 400, words: 'Minutes there go beside present or late only, from 0 to 1,440.' },
    NOTE_TOO_LONG: { status: 400, words: 'A note is at most 1,000 characters.' },
    REASON_TOO_LONG: { status: 400, words: 'A reason is at most 500 characters.' },
    BAD_VALUE: { status: 400, words: 'That is not one of the choices.' },
    TOO_MANY: { status: 400, words: 'Too many at once.' },
    /** The single certify of a learner marked absent (readyToRecommend's third rule). */
    ABSENT_NOT_READY: { status: 409, words: 'This learner was marked absent from this run.' },
    /** A verdict written or cleared on a completed enrolment (the recommended one is CANT_CLEAR). */
    COMPLETED_STANDS: { status: 409, words: 'This learner has completed the course. Their verdicts stand.' },
    /** assertEnrollableStudents could not place the Client role or read the members: it refuses, never guesses. */
    ENROL_CHECK_UNAVAILABLE: { status: 503, words: "Couldn't check who can be enrolled." },
    /** assertTeacherRows could not place the Client role, or a members or instructors read failed: nobody is made an instructor (fail closed). */
    TEACH_CHECK_UNAVAILABLE: { status: 503, words: "Couldn't check who can teach." },
    /** A teacher or run instructor picked who does not hold academy:instruct (role, ladder or office). */
    CANT_TEACH: { status: 409, words: 'Someone you picked cannot instruct in the Academy, so they cannot teach.' },
    /** award_completed on an enrolment that is not a completion of a course awarding a certificate. */
    NOTHING_TO_AWARD: { status: 409, words: 'This completion has no certificate to award.' },
    /** Nobody awards a certificate to themselves, on any award path (lib/db/system.ts awardCertification too). */
    SELF_AWARD: { status: 403, words: 'Someone else awards your own certificate.' },
    // An instructor never assesses their own enrolment (`isHeldOwn`).
    /** A verdict given or cleared on it. */
    SELF_ASSESS: { status: 403, words: 'Someone else assesses you.' },
    /** Attendance marked on it. */
    SELF_ATTENDANCE: { status: 403, words: 'Someone else marks your attendance.' },
    /** Recommended for certification. */
    SELF_RECOMMEND: { status: 403, words: 'Someone else recommends you for certification.' },
    /** A course's certificate relinked or cleared, or the course deleted, while an award it owes could not be read or closed: nothing changed. */
    OWED_AWARDS_UNCLOSED: { status: 503, words: "Couldn't close the awards this course still owes. Nothing was changed. Try again." },
    /** A withdraw, single or bulk, while an award owed on a completion it names would not close: nobody withdrawn. */
    AWARD_OWED_UNCLOSED: { status: 503, words: "Couldn't close a certificate still owed on a completion. Nobody was withdrawn. Try again." },
    /** One row of a bulk certify that failed for a reason other than a refusal (logged). */
    CERTIFY_FAILED: { status: 503, words: "Couldn't complete this one. Try again." },
    /** A lesson note that is blank or over LESSON_NOTE_MAX (the player's My notes). */
    LESSON_NOTE_BAD: { status: 400, words: 'A note is 1 to 4,000 characters.' },
    // A member's own announcement of a certificate, in the org's About me channel.
    /** A certificate the member does not hold now: never held, another member's, or withdrawn. */
    CERT_NOT_HELD: { status: 409, words: 'You do not hold this certificate.' },
    /** Announced already, or being announced by a request still posting: once per holding. */
    CERT_ANNOUNCED: { status: 409, words: 'This certificate has been announced.' },
    ANNOUNCE_NO_CHANNEL: { status: 409, words: 'Nothing was posted. No channel is set for About me notices.' },
    ANNOUNCE_NO_BOT: { status: 409, words: 'Nothing was posted. No Discord bot is set up.' },
    ANNOUNCE_FAILED: { status: 503, words: 'The post failed. Try again.' },
    /** Discord may have the post (its answer was lost after the request went): kept as announced, never posted twice. */
    ANNOUNCE_UNCONFIRMED: { status: 503, words: 'Discord did not confirm the post. It may be in the About me channel, so it is marked announced.' },
    /** The Client role could not be placed: nothing is posted (fail closed). */
    ANNOUNCE_UNCHECKED: { status: 503, words: "Couldn't check who can announce. Nothing was posted." },
} as const satisfies Record<string, { status: 400 | 403 | 404 | 409 | 503; words: string }>;
export type AcademyRefusal = keyof typeof ACADEMY_WORDS;

// ── The five publish checks ───────────────────────────────────

export const PUBLISH_CHECK_KEYS = ['lessons', 'competency', 'instructor', 'linked', 'certificate'] as const;
export type PublishCheckKey = typeof PUBLISH_CHECK_KEYS[number];
/** Each check as the Build card names it (13e). */
export const PUBLISH_CHECK_LABELS: Readonly<Record<PublishCheckKey, string>> = {
    lessons: 'At least one module with a lesson in it',
    competency: 'A competency an instructor can sign off',
    instructor: 'An instructor who can actually run it',
    linked: 'Every lesson maps to a competency',
    certificate: 'The certification it awards still exists',
};
/** What a failing check says in the refusal and on the card. */
const PUBLISH_CHECK_FAILS: Readonly<Record<PublishCheckKey, string>> = {
    lessons: 'it needs a module with a lesson in it',
    competency: 'it needs a required competency',
    instructor: 'it needs an instructor who can run it',
    linked: 'every lesson must teach a competency',
    certificate: 'the certification it awards no longer exists',
};
export const NOT_NEEDED_WORDS = 'Not needed: just an assessment';

export type PublishCheckState = 'pass' | 'fail' | 'not_needed';
export interface PublishCheck {
    key: PublishCheckKey;
    state: PublishCheckState;
    /** On a failing `linked` check: the lessons that teach nothing, by title, in outline order. */
    unlinked?: string[];
}

/** What the checks read about a course, already loaded in its org by the caller. */
export interface PublishCheckInput {
    delivery: AcademyDelivery;
    /** The outline in order: each module's lessons, each with the competencies it is linked to. */
    modules: ReadonlyArray<{ lessons: ReadonlyArray<{ id: number; title: string; outcomeIds: readonly number[] }> }>;
    outcomes: ReadonlyArray<{ id: number; required: boolean }>;
    /**
     * The course's assigned instructors, each `qualified` when a live, non-Client member holding academy:instruct
     * (resolved by the caller through the permission set and the Client role id, never a role name).
     */
    instructors: ReadonlyArray<{ qualified: boolean }>;
    /** The certificate it awards: null when it awards none; `exists` false when the row has gone. */
    certificate: { exists: boolean } | null;
}

/** The five checks, in the card's order. A lesson linked only to a competency of another course does not count. */
export function publishChecks(c: PublishCheckInput): PublishCheck[] {
    const assessment = c.delivery === 'assessment';
    const lessons = c.modules.flatMap((m) => m.lessons);
    const ownOutcomes = new Set(c.outcomes.map((o) => o.id));
    const unlinked = lessons.filter((l) => !l.outcomeIds.some((id) => ownOutcomes.has(id))).map((l) => l.title);
    const pass = (ok: boolean): PublishCheckState => (ok ? 'pass' : 'fail');
    return [
        { key: 'lessons', state: assessment ? 'not_needed' : pass(lessons.length > 0) },
        { key: 'competency', state: pass(c.outcomes.some((o) => o.required)) },
        { key: 'instructor', state: pass(c.instructors.some((i) => i.qualified)) },
        assessment
            ? { key: 'linked', state: 'not_needed' }
            : unlinked.length === 0 ? { key: 'linked', state: 'pass' } : { key: 'linked', state: 'fail', unlinked },
        { key: 'certificate', state: pass(c.certificate === null || c.certificate.exists) },
    ];
}

/** True when no check fails (a check not needed passes). */
export const passesPublishChecks = (checks: readonly PublishCheck[]): boolean => checks.every((k) => k.state !== 'fail');

/** One failing check in words; `linked` names the lessons that teach nothing. */
export function publishCheckFailWords(k: PublishCheck): string {
    const base = PUBLISH_CHECK_FAILS[k.key];
    return k.key === 'linked' && k.unlinked?.length ? `${base} (${k.unlinked.join(', ')})` : base;
}

/** PUBLISH_CHECKS's sentence naming each failing check, or null when the course passes. */
export function publishRefusalWords(checks: readonly PublishCheck[]): string | null {
    const failing = checks.filter((k) => k.state === 'fail');
    if (failing.length === 0) return null;
    return `${ACADEMY_WORDS.PUBLISH_CHECKS.words} ${failing.map(publishCheckFailWords).join('; ')}.`;
}

/**
 * The checks a change would newly fail: one that passes, or is not needed, before the change and fails after it; or
 * `linked` failing on more lessons than before. A check a course already fails (one published before v16) does not
 * refuse a change that leaves it no worse, so its authors can mend it a step at a time.
 */
export function newlyFailing(before: readonly PublishCheck[], after: readonly PublishCheck[]): PublishCheck[] {
    return after.filter((a) => {
        if (a.state !== 'fail') return false;
        const b = before.find((k) => k.key === a.key);
        if (!b || b.state !== 'fail') return true;
        return a.key === 'linked' && (a.unlinked?.length ?? 0) > (b.unlinked?.length ?? 0);
    });
}

/** WOULD_FAIL_CHECK's sentence naming each check the change would fail. */
export function wouldFailWords(failing: readonly PublishCheck[]): string {
    return `${ACADEMY_WORDS.WOULD_FAIL_CHECK.words} ${failing.map(publishCheckFailWords).join('; ')}.`;
}

// ── Ready to recommend ───────────────────────────────────────

export interface RecommendInput {
    status: AcademyEnrollmentStatus;
    recommendedAt: string | null;
    /** This run's mark, if any. An absent learner is not ready (13c's grid). */
    attendance: AcademyAttendance | null;
    /** This enrolment's verdicts. A withdrawn enrolment's are never read: its status already refuses it. */
    verdicts: ReadonlyArray<{ outcomeId: number; verdict: AcademyOutcomeVerdict }>;
}

/** The course's required competencies this enrolment is not yet competent in. */
export function outstandingCompetencies(requiredOutcomeIds: readonly number[], verdicts: RecommendInput['verdicts']): number[] {
    const competent = new Set(verdicts.filter((v) => v.verdict === 'competent').map((v) => v.outcomeId));
    return requiredOutcomeIds.filter((id) => !competent.has(id));
}

/**
 * Whether a recommendation of this enrolment would be accepted: on the run (enrolled or in progress), not recommended
 * already, not marked absent, and competent in every required competency of the course. The server's acceptance on
 * the recommend path and the grid's "Recommend N" read this one function.
 */
export function readyToRecommend(e: RecommendInput, requiredOutcomeIds: readonly number[]): boolean {
    if (e.status !== 'enrolled' && e.status !== 'in_progress') return false;
    if (e.recommendedAt !== null) return false;
    if (e.attendance === 'absent') return false;
    return outstandingCompetencies(requiredOutcomeIds, e.verdicts).length === 0;
}

// ── Nobody assesses themselves ───────────────────────────────

/**
 * Whether an enrolment is the actor's own and so held from them: its verdicts, its attendance and its recommendation are
 * someone else's to give. A Learning Manager (`canManage`: academy:manage, never a role) is not held. The writers, the
 * readers and the screens read this one function.
 */
export const isHeldOwn = (learnerId: number, actorId: number | null | undefined, canManage: boolean): boolean => !canManage && learnerId === actorId;

// ── How long a course takes ─────────────────────────────────────────

export type CourseDuration =
    /** Every lesson gives its minutes. */
    | { kind: 'summed'; minutes: number }
    /** Some lessons give no time: the sum is a floor, and says how many it left out. */
    | { kind: 'partial'; minutes: number; untimed: number }
    /** Lessons, none of them timed. */
    | { kind: 'unknown'; untimed: number }
    /** Nothing to sum: a course with no lessons yet. */
    | { kind: 'no_lessons' }
    /** An assessment has no lessons; its length is the run's. */
    | { kind: 'assessment' };

const timed = (m: number | null | undefined): m is number => typeof m === 'number' && Number.isFinite(m) && m >= 0;

/**
 * Sums `estimated_minutes` over the outline; a lesson with no minutes is counted as untimed, never as 0. Each
 * lesson's required reading adds its pages' minutes (`requiredMinutes`: the pages its reader may read) on top of the
 * lesson's own, timed or not, so an untimed lesson with reading makes the sum a floor ('partial'), not unknown.
 */
export function courseDuration(
    delivery: AcademyDelivery,
    lessons: ReadonlyArray<{ estimatedMinutes: number | null | undefined; requiredMinutes?: number | null }>,
): CourseDuration {
    if (delivery === 'assessment') return { kind: 'assessment' };
    if (lessons.length === 0) return { kind: 'no_lessons' };
    const known = lessons.map((l) => l.estimatedMinutes).filter(timed);
    const untimed = lessons.length - known.length;
    const reading = lessons.map((l) => l.requiredMinutes).filter(timed).reduce((a, b) => a + b, 0);
    const minutes = known.reduce((a, b) => a + b, 0) + reading;
    if (known.length === 0 && reading === 0) return { kind: 'unknown', untimed };
    return untimed === 0 ? { kind: 'summed', minutes } : { kind: 'partial', minutes, untimed };
}

/** 40m, 2h, 2h 40m (13e's form). */
export function minutesWords(minutes: number): string {
    const m = Math.max(0, Math.round(minutes));
    const h = Math.floor(m / 60);
    const r = m % 60;
    if (h === 0) return `${r}m`;
    return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

/** The duration as the course page says it. */
export function durationWords(d: CourseDuration): string {
    const lessons = (n: number) => (n === 1 ? '1 lesson has' : `${n} lessons have`);
    switch (d.kind) {
        case 'summed': return minutesWords(d.minutes);
        case 'partial': return `At least ${minutesWords(d.minutes)}: ${lessons(d.untimed)} no time given`;
        case 'unknown': return 'Not known: no lesson has a time given';
        case 'no_lessons': return 'No lessons yet';
        case 'assessment': return 'Just an assessment, on the run\'s date';
    }
}

// ── Where a course is ───────

export type CourseStage = 'draft' | 'review' | 'published' | 'running' | 'archived';

const STATUS_TO_STAGE: Readonly<Record<AcademyCourseStatus, CourseStage>> = {
    draft: 'draft', pending_approval: 'review', published: 'published', archived: 'archived',
};

interface StageSession { courseId: string; status: AcademySessionStatus; enrollmentCount?: number }

/** Sessions belonging to this course, implicit ones included. */
export const sessionsOfCourse = <S extends { courseId: string }>(sessions: readonly S[], courseId: string): S[] =>
    sessions.filter((s) => s.courseId === courseId);

/**
 * A published course with someone enrolled on a run still to finish has moved past "published" into "running". A
 * finished or cancelled run does not make a course running (a course whose only cohort ended last year is not live).
 */
export function courseStage(course: { id: string; status: AcademyCourseStatus }, sessions: readonly StageSession[]): CourseStage {
    const base = STATUS_TO_STAGE[course.status];
    if (base !== 'published') return base;
    const live = sessionsOfCourse(sessions, course.id).filter((s) => s.status !== 'completed' && s.status !== 'cancelled');
    return live.some((s) => (s.enrollmentCount ?? 0) > 0) ? 'running' : 'published';
}

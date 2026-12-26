// =============================================================================
// The Academy's reads, the contract
// =============================================================================
// The server's readers (lib/db/academy/reads/**) build these shapes; the client slices land them. Pure, type-only
// imports bar lib/academy.ts's words: both programs compile it.
//
// The rules every read keeps.
//   - STRICT. Every query org-scoped (a child table through its parent's org); a failed read throws (the subset answers
//     500) or answers its block `unavailable`; never [], 0 or a confident empty for "could not tell"; no safeFetch.
//   - A list carries a ListMeta only from lib/listMeta.ts listMetaOf, and only where its filter runs entirely in SQL;
//     a count is exact (a head count, or an exact read) or absent.
//   - Keyset pages of at most ACADEMY_PAGE_MAX (the run's roster ACADEMY_ROSTER_PAGE); every `.in()` fan-out paged.
//   - A reader-decided record (course, enrolment, run, transcript) answers ONE 404 in ACADEMY_GONE_WORDS to everyone it
//     does not admit: missing, another org's, a Client's and a stranger's read are the same bytes.
import type { ListMeta } from '../types.js';
import type { AcademyDelivery, AcademyAttendance, AcademyRsvp, CourseDuration, CourseStage, PublishCheck } from './academy.js';
import type { CertCurrency } from './certCurrency.js';
import type { PositionRequirement, RequirementGap } from './structure/requirements.js';
import { ACADEMY_WORDS } from './academy.js';

/** The ONE 404's words (RECORD_GONE). */
export const ACADEMY_GONE_WORDS = ACADEMY_WORDS.RECORD_GONE.words;

/** The most rows one page of any Academy list holds. */
export const ACADEMY_PAGE_MAX = 50;
/** A run's roster page. */
export const ACADEMY_ROSTER_PAGE = 200;
/** The review history's page on Build. */
export const ACADEMY_REVIEW_PAGE = 20;
/** Next open intakes a course page names. */
export const ACADEMY_INTAKES_MAX = 5;
/** What the learner was told about an enrolment: the newest, at most (with listMetaOf's meta). */
export const ACADEMY_TOLD_MAX = 50;

export const ACADEMY_SUBSETS = Object.freeze([
    'academy_learning', 'academy_catalogue', 'academy_course', 'academy_enrolment', 'academy_instruction', 'academy_courses',
    'academy_runs', 'academy_run', 'academy_signoff', 'academy_records', 'academy_transcript', 'academy_lesson',
] as const);
export type AcademySubset = typeof ACADEMY_SUBSETS[number];

/** The five whose reader decides who may open them; each answers ONE 404 otherwise. */
export const ACADEMY_RECORD_SUBSETS = Object.freeze(['academy_course', 'academy_enrolment', 'academy_run', 'academy_transcript', 'academy_lesson'] as const);

/**
 * `academy_lesson?id=`, one lesson's body and its video link, for the lesson form on a course's Build. Only to a viewer
 * who may edit the course (assertCanEditCourse: a Learning Manager, or one of the course's instructors); the ONE 404 to
 * anyone else. The player's lessons carry the same columns (LESSON_BODY_SELECT).
 */
export interface AcademyLessonBody { lessonId: number; content: string | null; videoUrl: string | null }

/** One band of a read: what it read, or that it could not. */
export type AcademyBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** A person, for MemberChip hydration: an allowlist rebuild, never a user row. A departed member reads "Former member 4821". */
export interface AcademyPerson { id: number; name: string; avatarUrl: string | null; former?: true }
export interface AcademyCertRef { id: number; name: string }
export interface AcademyRef { id: number; name: string }
/** A signed act on an enrolment: who and when (a departed signer keeps their force, under the label). */
export interface AcademyAct { by: AcademyPerson | null; at: string }
/** How a member stands against a course's bar: absent when the course asks nothing. */
export interface AcademyMeets { met: number; of: number; gaps: RequirementGap[] }
/** What would close a certificate gap: the published course that awards it and its next open intake. */
export interface AcademyRemedy { certificationId: number; courseId: string; courseTitle: string; nextIntake: AcademyIntake | null }
export interface AcademyIntake { sessionId: string; title: string; startsAt: string | null; endsAt: string | null; location: string | null; seatsLeft: number | null }

// ── academy_learning ──────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyResume {
    enrollmentId: string; courseId: string; courseTitle: string;
    /** The first lesson not ticked, in outline order, with its length; null when every lesson is ticked. */
    lesson: { id: number; title: string; minutes: number | null } | null;
    lessonsDone: number; lessonsTotal: number;
    /** The second track: the course's competencies with a verdict on this enrolment, of all of them. */
    judged: { done: number; total: number };
    /** Who teaches it: the run's instructors (else the course's), the first ACADEMY_RESUME_INSTRUCTORS; `more` when there are others. */
    instructors: { people: AcademyPerson[]; more: boolean };
}
/** Instructors the resume line names at most. */
export const ACADEMY_RESUME_INSTRUCTORS = 3;
export interface AcademyDateRun {
    sessionId: string; enrollmentId: string; courseId: string; courseTitle: string; runTitle: string;
    startsAt: string | null; endsAt: string | null; location: string | null; status: string; answer: AcademyRsvp | null;
}
export interface AcademyWatchLine { courseId: string; courseTitle: string; sessionId: string | null; runTitle: string | null }
export interface AcademyAskLine {
    id: string; sessionId: string; courseId: string | null; courseTitle: string | null; runTitle: string | null;
    status: string; reason: string | null; askedAt: string; decidedAt: string | null;
}
export interface AcademyHeldCert { certificate: AcademyCertRef; awardedAt: string; reviewedAt: string | null; currency: CertCurrency; dueAt: string | null }
export interface AcademyLearning {
    resume: AcademyBlock<AcademyResume | null>;
    dates: AcademyBlock<{ runs: AcademyDateRun[]; watches: AcademyWatchLine[] }>;
    asks: AcademyBlock<{ rows: AcademyAskLine[]; meta: ListMeta }>;
    held: AcademyBlock<AcademyHeldCert[]>;
    counts: AcademyBlock<{ finished: number; withdrawn: number }>;
}

// ── academy_catalogue ─────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyCatalogueRow {
    id: string; title: string; description: string | null; icon: string | null; imageUrl: string | null;
    delivery: AcademyDelivery; access: string; duration: CourseDuration; award: AcademyCertRef | null;
    /** Your meets, computed per row, never a filter. Absent: the course asks nothing. */
    meets?: AcademyMeets;
}
export interface AcademyPage<T> { rows: T[]; meta: ListMeta; next: string | null }

// ── academy_course ────────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyCourseRecord {
    id: string; title: string; description: string | null; icon: string | null; imageUrl: string | null;
    status: string; delivery: AcademyDelivery; access: string; duration: CourseDuration;
    award: AcademyBlock<{ certificate: AcademyCertRef; holders: number; positions: AcademyRef[] } | null>;
    requirements: {
        unit: AcademyRef | null; minRank: AcademyRef | null; items: PositionRequirement[];
        meets?: AcademyMeets; remedies: AcademyRemedy[];
        /** The names of the certificates and specialisations the items ask for (absent when that read failed). */
        names?: { certifications: AcademyRef[]; specialisations: AcademyRef[] };
    };
    /** The next open intakes, at most ACADEMY_INTAKES_MAX, soonest first. */
    intakes: AcademyIntake[];
    /** How many intakes are open in all (exact), so a page that names five says there are more; 0 when not published. */
    intakesOpen: number;
    /** Each lesson's author's minutes, and its required reading's: the pages this reader may read, null when none. */
    outline: Array<{ id: number; title: string; lessons: Array<{ id: number; title: string; minutes: number | null; requiredMinutes: number | null }> }>;
    competencies: Array<{ id: number; title: string; description: string | null; required: boolean }>;
    taughtBy: AcademyBlock<Array<{ person: AcademyPerson; runs: number; certified: number }>>;
    /** Where the viewer stands on it, from their own rows alone (the course page's seat, ask and reminder). */
    you: AcademyBlock<AcademyCourseYou>;
    /** Present for its authors (the course's instructors) and Learning Managers only. */
    staff?: {
        build: {
            links: Array<{ lessonId: number; outcomeIds: number[] }>;
            checks: PublishCheck[];
            settings: { unitId: number | null; minRankId: number | null; certificationId: number | null; instructors: AcademyPerson[] };
            reviews: AcademyPage<{ id: number; decision: string; note: string | null; by: AcademyPerson | null; at: string }>;
        };
        runs: AcademyPage<AcademyRunRow>;
        record: AcademyBlock<{ inFlight: number; completed: number; notAwarded: number; withdrawn: number }>;
        /** A self-paced course's one hidden run, whatever its state; null for a dated course or none yet. */
        hiddenRun: string | null;
        /** Who may be picked to teach (academy:instruct holders, by id); null when that could not be told. */
        teachable?: number[] | null;
        /** On an archived course, what Restore brings it back as (published while it was and its checks pass); else null. */
        restoresTo?: 'published' | 'draft' | null;
    };
}

/** The viewer's own standing on a course: their rows only, never another member's. */
export interface AcademyCourseYou {
    /** Their newest enrolment on a run of it that is not withdrawn; null for none. */
    enrolment: { id: string; sessionId: string; status: string } | null;
    /** The runs of it they asked to join and are still waiting on. */
    asked: string[];
    /** They asked to hear when its next intake opens (the course-wide reminder). */
    watching: boolean;
    /** A self-paced course's one hidden run while it takes people: the seat taken, or asked for, there. Null otherwise. */
    selfPaced: { sessionId: string } | null;
}

// ── academy_enrolment ─────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyVerdictLine {
    outcomeId: number; title: string; required: boolean;
    verdict: 'competent' | 'not_yet_competent' | null; assessor: AcademyPerson | null; at: string | null; note: string | null;
    /** A not-yet with no note: assessed before notes were kept. */
    beforeNotes?: true;
}
export interface AcademyEnrolmentRecord {
    id: string; status: string; source: string; enrolledAt: string; learner: AcademyPerson;
    course: { id: string; title: string; delivery: AcademyDelivery; certificate: AcademyCertRef | null };
    run: { id: string; title: string; status: string; isImplicit: boolean; startsAt: string | null; endsAt: string | null };
    answer: AcademyRsvp | null; attendance: AcademyAttendance | null; presentMinutes: number | null;
    /**
     * Each lesson's body and video link too (the player; read-parity with v15's get_enrollment). Its required
     * reading's minutes beside the author's (the pages this reader may read, null when none; 1q).
     */
    lessons: Array<{ moduleId: number; moduleTitle: string; id: number; title: string; minutes: number | null; requiredMinutes: number | null; tickedAt: string | null; content: string | null; videoUrl: string | null }>;
    /** Withdrawn: none. */
    competencies: AcademyVerdictLine[];
    recommended: AcademyAct | null; completed: AcademyAct | null; awarded: AcademyAct | null;
    /** A completion of a course awarding a certificate, no award stamped: who can issue it. */
    notAwarded: { issuers: AcademyBlock<{ people: AcademyPerson[]; more: boolean }> } | null;
    /** The learner's own, only to them: their lesson notes and what they were told about it (13a). */
    mine?: {
        notes: Array<{ lessonId: number; body: string; updatedAt: string }>;
        told: Array<{ id: number; type: string; title: string; at: string }>;
        /** listMetaOf over `told` (newest first, at most ACADEMY_TOLD_MAX; the filter is SQL). */
        toldMeta: ListMeta;
    };
}

// ── academy_instruction ───────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyOwedAsk {
    requestId: string; at: string; learner: AcademyPerson; courseId: string; courseTitle: string; sessionId: string; runTitle: string;
    seatsLeft: number | null; meets?: { met: number; of: number };
    /** What the learner said with the ask; null when they said nothing. */
    message: string | null;
}
export interface AcademyOwedVerdicts { sessionId: string; runTitle: string; courseId: string; courseTitle: string; endedAt: string | null; blocked: AcademyPerson[] }
export interface AcademyOwedConfirm {
    sessionId: string; runTitle: string; courseId: string; courseTitle: string; startsAt: string; silent: number; of: number;
    /** When its silent were last nudged; null when never (the nudge is refused inside a day of it, so not offered then). */
    nudgedAt: string | null;
}
export interface AcademyOwedDraft { courseId: string; title: string; returnedAt: string }
export interface AcademyInstruction {
    asks: AcademyBlock<AcademyOwedAsk[]>;
    verdicts: AcademyBlock<AcademyOwedVerdicts[]>;
    confirmations: AcademyBlock<AcademyOwedConfirm[]>;
    returned: AcademyBlock<AcademyOwedDraft[]>;
}

// ── academy_courses, academy_runs, academy_run ────────────────────────────────────────────────────────────────────

export const ACADEMY_COURSE_SORTS = ['title', 'stage', 'updated'] as const;
export type AcademyCourseSort = typeof ACADEMY_COURSE_SORTS[number];
export const ACADEMY_STAGES: readonly CourseStage[] = Object.freeze(['draft', 'review', 'published', 'running', 'archived']);
export interface AcademyCourseRow {
    id: string; title: string; stage: CourseStage; delivery: AcademyDelivery; access: string; updatedAt: string; award: AcademyCertRef | null;
}
export interface AcademyCoursesPage extends AcademyPage<AcademyCourseRow> { counts: Record<CourseStage, number> }

export const ACADEMY_RUN_TABS = ['upcoming', 'running', 'finished', 'cancelled'] as const;
export type AcademyRunTab = typeof ACADEMY_RUN_TABS[number];
export interface AcademyRunRow {
    id: string; title: string; courseId: string; courseTitle: string; status: string;
    startsAt: string | null; endsAt: string | null; location: string | null; capacity: number | null; taken: number;
    /** Whether the viewer holds it (one of its or its course's instructors). */
    held: boolean;
}
export interface AcademyRosterLine {
    enrollmentId: string; learner: AcademyPerson; status: string; answer: AcademyRsvp | null; attendance: AcademyAttendance | null;
    presentMinutes: number | null; lessonsDone: number; lessonsTotal: number;
    verdicts: Array<{ outcomeId: number; verdict: 'competent' | 'not_yet_competent' }>;
    readyToRecommend: boolean; recommendedAt: string | null;
    /** The last lesson ticked (a self-paced run's stall). */
    lastActivityAt: string | null;
}
export interface AcademyRunRecord {
    id: string; title: string; courseId: string; courseTitle: string; delivery: AcademyDelivery; status: string; isImplicit: boolean;
    startsAt: string | null; endsAt: string | null; location: string | null; capacity: number | null; enrolmentOpen: boolean;
    counts: {
        taken: number; confirmed: number; declined: number; silent: number;
        present: number; late: number; absent: number; excused: number;
        verdictsRecorded: number; verdictsTotal: number;
    };
    competencies: Array<{ id: number; title: string; required: boolean }>;
    roster: AcademyPage<AcademyRosterLine>;
    /** Whether the viewer holds it (one of its or its course's instructors), as a Runs row says. */
    held: boolean;
    /** When its silent were last nudged; null when never (the nudge is refused inside a day of it, so not offered then). */
    nudgedAt: string | null;
    /**
     * The run's OWN instructors (academy_session_instructors; its course's teachers hold it too and are not listed
     * here), by name, a departed one under the former label. Every reader of the record holds the run's gate.
     */
    instructors: AcademyPerson[];
    /** Who may be picked as an instructor (academy:instruct holders, by id); null when that could not be told. */
    teachable?: number[] | null;
}

// ── academy_signoff ───────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademySignoff {
    curricula: AcademyBlock<{ rows: Array<{ courseId: string; title: string; submittedAt: string; authors: AcademyPerson[]; checks: PublishCheck[] }>; meta: ListMeta }>;
    recommended: AcademyBlock<{
        rows: Array<{
            enrollmentId: string; learner: AcademyPerson; courseId: string; courseTitle: string; sessionId: string; runTitle: string;
            recommended: AcademyAct; certificate: AcademyCertRef | null;
        }>;
        meta: ListMeta;
    }>;
    /** Completed NOT AWARDED; `canAward` says whether the viewer may issue (the award only for an awarder). */
    notAwarded: AcademyBlock<{
        rows: Array<{ enrollmentId: string; learner: AcademyPerson; courseId: string; courseTitle: string; certificate: AcademyCertRef; completed: AcademyAct | null }>;
        canAward: boolean;
    }>;
    /** "You are one of N": the Learning Managers, exact. */
    managers: AcademyBlock<{ count: number }>;
}

// ── academy_records ───────────────────────────────────────────────────────────────────────────────────────────────

export const ACADEMY_DUE_STATES = ['due', 'lapsed', 'all'] as const;
export type AcademyDueState = typeof ACADEMY_DUE_STATES[number];
/** Band 1's page for a picked certificate: who lacks it (the default) or who holds it. */
export const ACADEMY_RECORDS_SIDES = ['lacks', 'holds'] as const;
export type AcademyRecordsSide = typeof ACADEMY_RECORDS_SIDES[number];
export interface AcademyRecords {
    /** Band 1: per certificate, its live non-Client holders of the org's live non-Client members (exact). */
    holders: AcademyBlock<{ of: number; rows: Array<{ certificate: AcademyCertRef; holders: number }> }>;
    /** Band 1's page of who lacks one certificate (asked for by `cert`). */
    lacking?: AcademyBlock<AcademyPage<{ member: AcademyPerson; unitId: number | null; meets?: { met: number; of: number }; asksPosition: boolean }> & { certificationId: number }>;
    /** Band 1's page of who holds one certificate (asked for by `cert` and `side=holds`): when it was awarded and by whom. */
    holding?: AcademyBlock<AcademyPage<{ member: AcademyPerson; unitId: number | null; awardedAt: string | null; awardedBy: AcademyPerson | null }> & { certificationId: number }>;
    /** Per certificate (by id), the published course that awards it and its next open intake; read with no `cert`. */
    remedies?: AcademyBlock<Record<string, AcademyRemedy>>;
    /** Band 2: each certificate with an interval. */
    currency: AcademyBlock<Array<{ certificate: AcademyCertRef; refreshMonths: number; holders: number; dueSoon: number; lapsed: number; earliestDue: string | null }>>;
    /** Band 2's page of one certificate's holders by due date (asked for by `cert` and `due`). */
    due?: AcademyBlock<{ certificationId: number; state: AcademyDueState; rows: Array<{ member: AcademyPerson; awardedAt: string; reviewedAt: string | null; dueAt: string; lapsed: boolean }>; next: string | null }>;
    /** Band 3: is the Academy working (exact counts). */
    working: AcademyBlock<{
        completedLast90: number; completedPrior90: number; finishedNotSignedOff: number; finishedOldestAt: string | null;
        showMarked: number; showPresentOrLate: number; quietCourses: number;
    }>;
}

// ── academy_transcript ────────────────────────────────────────────────────────────────────────────────────────────

export interface AcademyTranscriptEnrolment {
    enrollmentId: string; courseId: string; courseTitle: string; sessionId: string; runTitle: string; isImplicit: boolean;
    status: string; enrolledAt: string;
    /** This run's mark: present only where the reader may read it. */
    attendance?: { mark: AcademyAttendance | null; minutes: number | null; at: string | null };
    /** None on a withdrawn enrolment. */
    verdicts: AcademyVerdictLine[];
    recommended: AcademyAct | null; completed: AcademyAct | null; awarded: AcademyAct | null;
}
export interface AcademyTranscript {
    member: AcademyPerson;
    /**
     * `announcedAt` is sent to the member alone, and only when they may announce (academy:view): null, not yet
     * announced (the line's Announce it); a time, announced. Absent for every other reader.
     */
    certificates: Array<AcademyHeldCert & { awardedBy: AcademyPerson | null; announcedAt?: string | null }>;
    withdrawnCertificates: Array<{ name: string; at: string; by: AcademyPerson | null }>;
    enrolments: AcademyTranscriptEnrolment[];
    /** True when attendance is shown on every run (the member and the service-file readers). */
    attendanceEverywhere: boolean;
}

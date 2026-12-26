import * as db from '../../lib/db.js';
import type { AcademyOutcomeVerdict, AcademySessionStatus } from '../../types.js';
import type { WikiViewerCtx } from '../../lib/db/wikiGate.js';
import { announceCertificate } from '../../lib/db/academy/announce.js';

// Every handler receives the request body with actor-id fields (userId,
// organizationId) and the authed `user` injected server-side by services.ts.
// canManage / canAward / canView are derived from the actor's real permissions
// (never client-supplied) and composed with the dispatcher's single-perm gate:
//   • academy:instruct actions are BOLA-limited to the actor's assigned courses/
//     sessions in the db layer unless they hold academy:manage.
//   • academy:manage actions (approve/gating/certify) are dispatcher-gated.
//   • Awarding a certification additionally requires admin:award:certification.
//
// NO ROLE-NAME BYPASS. Each helper below used to start `u?.role === 'Admin' ||`.
// `role` is not a permission fact: inferUserRoleTier (lib/db/mappers.ts) maps any
// role whose NAME is admin/administrator/commander/director to UserRole.Admin
// BEFORE a single permission is consulted, and role names are free text. An org
// that created a role called "Commander" or "Director" was therefore handing it
// academy:manage / admin:award:certification / academy:view for free — the same
// defect already fixed in lib/db/userFilters.ts.
type Actor = { organizationId: string; userId: number; user?: { permissions?: string[] } };
const isManager = (u?: { permissions?: string[] }) => !!u?.permissions?.includes('academy:manage');
const isAwarder = (u?: { permissions?: string[] }) => !!u?.permissions?.includes('admin:award:certification');
// `isViewer` (get_session's and get_enrollment's staff test) went with those two reads; the enrolment's and the run's
// readers decide who reads them now (lib/db/academy/reads/enrolment.ts, runs.ts). The dispatcher's authed user as the
// Wiki's gate reads them (a lesson's links on save and on read); none, every link reads withheld and every new one saves
// as words.
const readerOf = (u?: Actor['user']): WikiViewerCtx | null => (u ?? null) as WikiViewerCtx | null;

export const academyActions = {
    // ── Courses ──────────────────────────────────────────────────────────────
    'academy:create_course': async ({ organizationId, userId, title, description, icon, imageUrl, delivery }: Actor & { title?: string; description?: string | null; icon?: string | null; imageUrl?: string | null; delivery?: 'cohort' | 'self_paced' | 'assessment' }) =>
        db.createCourse(organizationId, userId, { title, description, icon, imageUrl, delivery }),
    'academy:update_course': async ({ organizationId, userId, user, courseId, title, description, icon, imageUrl, sortOrder, delivery }: Actor & { courseId: string; title?: string; description?: string | null; icon?: string | null; imageUrl?: string | null; sortOrder?: number; delivery?: 'cohort' | 'self_paced' }) =>
        db.updateCourse(organizationId, courseId, userId, isManager(user), { title, description, icon, imageUrl, sortOrder, delivery }),
    'academy:delete_course': async ({ organizationId, userId, user, courseId }: Actor & { courseId: string }) =>
        db.deleteCourse(organizationId, courseId, userId, isManager(user)),
    'academy:submit_course': async ({ organizationId, userId, user, courseId }: Actor & { courseId: string }) =>
        db.submitCourseForApproval(organizationId, courseId, userId, isManager(user)),
    'academy:set_course_certification': async ({ organizationId, userId, user, courseId, certificationId }: Actor & { courseId: string; certificationId?: number | null }) =>
        db.setCourseCertification(organizationId, courseId, certificationId ?? null, userId, isAwarder(user)),
    // `userId` is dispatcher-forced (ACTOR_ID_FIELDS), so the recorded reviewer is
    // always the authed caller — never a payload field.
    'academy:approve_course': async ({ organizationId, userId, courseId, note }: Actor & { courseId: string; note?: string | null }) =>
        db.approveCourse(organizationId, courseId, userId, note),
    'academy:reject_course': async ({ organizationId, userId, courseId, note }: Actor & { courseId: string; note?: string | null }) =>
        db.rejectCourse(organizationId, courseId, userId, note),
    'academy:set_course_archived': async ({ organizationId, courseId, archived }: Actor & { courseId: string; archived?: boolean }) =>
        db.setCourseArchived(organizationId, courseId, !!archived),
    'academy:set_course_access': async ({ organizationId, courseId, access }: Actor & { courseId: string; access: 'open' | 'gated' }) =>
        db.setCourseAccess(organizationId, courseId, access),
    'academy:add_course_instructors': async ({ organizationId, userId, user, courseId, targetUserIds }: Actor & { courseId: string; targetUserIds?: number[] }) =>
        db.addCourseInstructors(organizationId, courseId, Array.isArray(targetUserIds) ? targetUserIds : [], userId, isManager(user)),
    // `alsoRuns: true` takes them off this course's runs too (anything else is false).
    'academy:remove_course_instructor': async ({ organizationId, userId, user, courseId, targetUserId, alsoRuns }: Actor & { courseId: string; targetUserId: number; alsoRuns?: unknown }) =>
        db.removeCourseInstructor(organizationId, courseId, targetUserId, userId, isManager(user), alsoRuns === true),
    // The build side. Every id below is asserted in-org in lib/db/academy/build.ts before it is used.
    'academy:set_course_requirements': async ({ organizationId, userId, user, courseId, unitId, minRankId, requirements }: Actor & { courseId: string; unitId?: unknown; minRankId?: unknown; requirements?: unknown }) =>
        db.setCourseRequirements(organizationId, courseId, userId, isManager(user), { unitId, minRankId, requirements }),
    'academy:link_lesson_outcome': async ({ organizationId, userId, user, lessonId, outcomeId, linked }: Actor & { lessonId: unknown; outcomeId: unknown; linked?: boolean }) =>
        db.linkLessonOutcome(organizationId, lessonId, outcomeId, linked !== false, userId, isManager(user)),
    // academy:manage at the dispatcher; the db layer never writes `access` and refuses once anyone has enrolled.
    'academy:set_course_delivery': async ({ organizationId, userId, courseId, delivery }: Actor & { courseId: string; delivery?: unknown }) =>
        db.setCourseDelivery(organizationId, courseId, delivery, userId),
    // The watcher is ALWAYS the dispatcher-forced userId: a member watches for themselves only.
    'academy:watch': async ({ organizationId, userId, courseId, sessionId }: Actor & { courseId: string; sessionId?: string | null }) =>
        db.watchCourse(organizationId, userId, courseId, sessionId),
    'academy:unwatch': async ({ organizationId, userId, courseId, sessionId }: Actor & { courseId: string; sessionId?: string | null }) =>
        db.unwatchCourse(organizationId, userId, courseId, sessionId),

    // ── Modules · Lessons · Outcomes ───────────────────────────────────────────
    'academy:create_module': async ({ organizationId, userId, user, courseId, title, description, sortOrder }: Actor & { courseId: string; title?: string; description?: string | null; sortOrder?: number }) =>
        db.createModule(organizationId, courseId, userId, isManager(user), { title, description, sortOrder }),
    'academy:update_module': async ({ organizationId, userId, user, moduleId, title, description, sortOrder }: Actor & { moduleId: number; title?: string; description?: string | null; sortOrder?: number }) =>
        db.updateModule(organizationId, moduleId, userId, isManager(user), { title, description, sortOrder }),
    'academy:delete_module': async ({ organizationId, userId, user, moduleId }: Actor & { moduleId: number }) =>
        db.deleteModule(organizationId, moduleId, userId, isManager(user)),
    'academy:create_lesson': async ({ organizationId, userId, user, moduleId, title, content, videoUrl, sortOrder, estimatedMinutes, outcomeIds }: Actor & { moduleId: number; title?: string; content?: string | null; videoUrl?: string | null; sortOrder?: number; estimatedMinutes?: number | null; outcomeIds?: unknown }) =>
        db.createLesson(organizationId, moduleId, userId, isManager(user), { title, content, videoUrl, sortOrder, estimatedMinutes, outcomeIds }, readerOf(user)),
    'academy:update_lesson': async ({ organizationId, userId, user, lessonId, title, content, videoUrl, sortOrder, estimatedMinutes }: Actor & { lessonId: number; title?: string; content?: string | null; videoUrl?: string | null; sortOrder?: number; estimatedMinutes?: number | null }) =>
        db.updateLesson(organizationId, lessonId, userId, isManager(user), { title, content, videoUrl, sortOrder, estimatedMinutes }, readerOf(user)),
    'academy:delete_lesson': async ({ organizationId, userId, user, lessonId }: Actor & { lessonId: number }) =>
        db.deleteLesson(organizationId, lessonId, userId, isManager(user)),
    'academy:create_outcome': async ({ organizationId, userId, user, courseId, title, description, sortOrder, required }: Actor & { courseId: string; title?: string; description?: string | null; sortOrder?: number; required?: boolean }) =>
        db.createOutcome(organizationId, courseId, userId, isManager(user), { title, description, sortOrder, required }),
    'academy:update_outcome': async ({ organizationId, userId, user, outcomeId, title, description, sortOrder, required }: Actor & { outcomeId: number; title?: string; description?: string | null; sortOrder?: number; required?: boolean }) =>
        db.updateOutcome(organizationId, outcomeId, userId, isManager(user), { title, description, sortOrder, required }),
    'academy:delete_outcome': async ({ organizationId, userId, user, outcomeId }: Actor & { outcomeId: number }) =>
        db.deleteOutcome(organizationId, outcomeId, userId, isManager(user)),

    // Reordering. `orderedIds` is a target-identity array the dispatcher deliberately
    // does not force, so it is passed through RAW and validated in the db layer —
    // capped, de-duplicated-or-refused, and proven to belong to the parent before any
    // write. Same authority rung as create/update/delete of the same rows.
    'academy:reorder_modules': async ({ organizationId, userId, user, courseId, orderedIds }: Actor & { courseId: string; orderedIds?: unknown }) =>
        db.reorderModules(organizationId, courseId, orderedIds, userId, isManager(user)),
    'academy:reorder_lessons': async ({ organizationId, userId, user, moduleId, orderedIds }: Actor & { moduleId: number; orderedIds?: unknown }) =>
        db.reorderLessons(organizationId, moduleId, orderedIds, userId, isManager(user)),
    'academy:reorder_outcomes': async ({ organizationId, userId, user, courseId, orderedIds }: Actor & { courseId: string; orderedIds?: unknown }) =>
        db.reorderOutcomes(organizationId, courseId, orderedIds, userId, isManager(user)),

    // ── Sessions (cohorts) ─────────────────────────────────────────────────────
    'academy:create_session': async ({ organizationId, userId, user, courseId, title, startsAt, endsAt, location, capacity, enrollmentOpen }: Actor & { courseId: string; title?: string; startsAt?: string | null; endsAt?: string | null; location?: string | null; capacity?: number | null; enrollmentOpen?: boolean }) =>
        db.createSession(organizationId, courseId, userId, isManager(user), { title, startsAt, endsAt, location, capacity, enrollmentOpen }),
    'academy:update_session': async ({ organizationId, userId, user, sessionId, title, startsAt, endsAt, location, capacity, enrollmentOpen }: Actor & { sessionId: string; title?: string; startsAt?: string | null; endsAt?: string | null; location?: string | null; capacity?: number | null; enrollmentOpen?: boolean }) =>
        db.updateSession(organizationId, sessionId, userId, isManager(user), { title, startsAt, endsAt, location, capacity, enrollmentOpen }),
    'academy:set_session_status': async ({ organizationId, userId, user, sessionId, status }: Actor & { sessionId: string; status: AcademySessionStatus }) =>
        db.setSessionStatus(organizationId, sessionId, status, userId, isManager(user)),
    'academy:add_session_instructor': async ({ organizationId, userId, user, sessionId, targetUserId }: Actor & { sessionId: string; targetUserId: number }) =>
        db.addSessionInstructor(organizationId, sessionId, targetUserId, userId, isManager(user)),
    'academy:remove_session_instructor': async ({ organizationId, userId, user, sessionId, targetUserId }: Actor & { sessionId: string; targetUserId: number }) =>
        db.removeSessionInstructor(organizationId, sessionId, targetUserId, userId, isManager(user)),
    // The run side. The answer is ALWAYS the dispatcher-forced userId's own; the rest are the run's holders'
    // (lib/db/academy/runs.ts assertHoldsRun), every enrolment id asserted on the run in this org.
    'academy:confirm_attendance': async ({ organizationId, userId, sessionId, answer }: Actor & { sessionId: string; answer?: unknown }) =>
        db.confirmAttendance(organizationId, sessionId, userId, answer),
    // My notes. ALWAYS the dispatcher-forced userId's own note; never a payload's member.
    'academy:save_lesson_note': async ({ organizationId, userId, lessonId, body }: Actor & { lessonId?: unknown; body?: unknown }) =>
        db.saveLessonNote(organizationId, userId, lessonId, body),
    'academy:delete_lesson_note': async ({ organizationId, userId, lessonId }: Actor & { lessonId?: unknown }) =>
        db.deleteLessonNote(organizationId, userId, lessonId),
    'academy:set_attendance': async ({ organizationId, userId, user, sessionId, entries }: Actor & { sessionId: string; entries?: unknown }) =>
        db.setAttendance(organizationId, sessionId, entries, userId, isManager(user)),
    'academy:nudge_unconfirmed': async ({ organizationId, userId, user, sessionId }: Actor & { sessionId: string }) =>
        db.nudgeUnconfirmed(organizationId, sessionId, userId, isManager(user)),
    'academy:clone_session': async ({ organizationId, userId, user, sessionId }: Actor & { sessionId: string }) =>
        db.cloneSession(organizationId, sessionId, userId, isManager(user)),

    // ── Enrolment · progress · assessment ──────────────────────────────────────
    'academy:self_enroll': async ({ organizationId, userId, sessionId }: Actor & { sessionId: string }) =>
        db.selfEnroll(organizationId, sessionId, userId),
    'academy:assign_students': async ({ organizationId, userId, user, sessionId, studentIds }: Actor & { sessionId: string; studentIds?: number[] }) =>
        db.assignStudents(organizationId, sessionId, Array.isArray(studentIds) ? studentIds : [], userId, isManager(user)),
    'academy:withdraw_enrollment': async ({ organizationId, userId, user, enrollmentId }: Actor & { enrollmentId: string }) =>
        db.withdrawEnrollment(organizationId, enrollmentId, userId, isManager(user)),

    // ── Self-nomination ────────────────────────────────────────────────────────
    // studentId is ALWAYS the dispatcher-forced userId, never a payload field: a
    // member asks for a place for themselves, and nobody asks on someone else's behalf.
    'academy:request_enrollment': async ({ organizationId, userId, sessionId, message }: Actor & { sessionId: string; message?: string | null }) =>
        db.requestEnrollment(organizationId, sessionId, userId, message),
    'academy:withdraw_enrollment_request': async ({ organizationId, userId, user, requestId }: Actor & { requestId: string }) =>
        db.withdrawEnrollmentRequest(organizationId, requestId, userId, isManager(user)),
    'academy:decide_enrollment_request': async ({ organizationId, userId, user, requestId, approve, reason }: Actor & { requestId: string; approve?: boolean; reason?: string | null }) =>
        db.decideEnrollmentRequest(organizationId, requestId, approve === true, userId, isManager(user), reason),
    'academy:list_enrollment_requests': async ({ organizationId }: Actor) =>
        db.listEnrollmentRequests(organizationId),
    'academy:mark_lesson': async ({ organizationId, userId, user, enrollmentId, lessonId, completed }: Actor & { enrollmentId: string; lessonId: number; completed?: boolean }) =>
        db.markLesson(organizationId, enrollmentId, lessonId, completed !== false, userId, isManager(user)),
    // A verdict carries what it was based on (a not yet needs it); the column and Clear are the run's holders'.
    'academy:assess_outcome': async ({ organizationId, userId, user, enrollmentId, outcomeId, verdict, note }: Actor & { enrollmentId: string; outcomeId: number; verdict: AcademyOutcomeVerdict; note?: unknown }) =>
        db.assessOutcome(organizationId, enrollmentId, outcomeId, verdict, userId, isManager(user), note),
    'academy:assess_outcomes_bulk': async ({ organizationId, userId, user, sessionId, outcomeId, verdict, note, enrollmentIds }: Actor & { sessionId: string; outcomeId: unknown; verdict: unknown; note?: unknown; enrollmentIds?: unknown }) =>
        db.assessOutcomesBulk(organizationId, { sessionId, outcomeId, verdict, note, enrollmentIds }, userId, isManager(user)),
    'academy:clear_outcomes': async ({ organizationId, userId, user, sessionId, outcomeId, enrollmentIds }: Actor & { sessionId: string; outcomeId: unknown; enrollmentIds?: unknown }) =>
        db.clearOutcomes(organizationId, { sessionId, outcomeId, enrollmentIds }, userId, isManager(user)),
    'academy:withdraw_enrollments_bulk': async ({ organizationId, userId, user, sessionId, enrollmentIds }: Actor & { sessionId: string; enrollmentIds?: string[] }) =>
        db.withdrawEnrollmentsBulk(organizationId, sessionId, Array.isArray(enrollmentIds) ? enrollmentIds : [], userId, isManager(user)),
    'academy:recommend_enrollments_bulk': async ({ organizationId, userId, user, sessionId, enrollmentIds }: Actor & { sessionId: string; enrollmentIds?: string[] }) =>
        db.recommendEnrollmentsBulk(organizationId, sessionId, Array.isArray(enrollmentIds) ? enrollmentIds : [], userId, isManager(user)),
    // `award` false completes NOT AWARDED and owes the award; true (or absent, v15's meaning) awards it and needs
    // admin:award:certification. A later award of a completion is award_completed.
    'academy:certify_and_complete': async ({ organizationId, userId, user, enrollmentId, award }: Actor & { enrollmentId: string; award?: unknown }) =>
        db.certifyAndComplete(organizationId, enrollmentId, userId, isAwarder(user), award),
    'academy:certify_enrollments_bulk': async ({ organizationId, userId, user, enrollmentIds, award }: Actor & { enrollmentIds?: unknown; award?: unknown }) =>
        db.certifyEnrollmentsBulk(organizationId, enrollmentIds, award, userId, isAwarder(user)),
    'academy:award_completed': async ({ organizationId, userId, user, enrollmentId }: Actor & { enrollmentId: string }) =>
        db.awardCompleted(organizationId, enrollmentId, userId, isAwarder(user)),
    // ALWAYS the dispatcher-forced userId's own certificate, posted once in the About me channel; the payload names a
    // certificate, never a member (lib/db/academy/announce.ts, imported directly: not the barrel's).
    'academy:announce_certificate': async ({ organizationId, userId, certificationId }: Actor & { certificationId?: unknown }) =>
        announceCertificate(organizationId, userId, certificationId),

    // The v15 reads (get_course, get_session, get_enrollment, get_catalog_course, list_recommended and the four report_*
    // actions) have no handler: api/services.ts RETIRED_ACTION_WORDS answers each in words. The Academy's subsets read
    // in their place (api/query.ts, lib/db/academy/reads/**).
};

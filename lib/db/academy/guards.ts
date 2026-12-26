// =============================================================================
// The Academy's org and authorship guards, and its refusals in words
// =============================================================================
// Moved out of lib/db/academy.ts unchanged so the build side (lib/db/academy/build.ts) and the writers there share ONE
// copy without an import cycle. Every by-id read is org-scoped (or reached through its parent's org, for the child
// tables with no organization_id of their own); a foreign or missing id is the same opaque SecurityDenial.

import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { ACADEMY_WORDS, type AcademyRefusal } from '../../academy.js';
import { recordGoneDenial } from '../recordGone.js';

// `title` rides the guard so a decision notification can name the course without a
// second round trip. It widens a selector every guard call uses, which is worth
// noting — but the column is not sensitive and the guard row never leaves the server.
const COURSE_GUARD_COLS = 'id, organization_id, title, status, access, delivery, certification_id, created_by';
const SESSION_GUARD_COLS = 'id, organization_id, course_id, status, capacity, enrollment_open, is_implicit';

export interface CourseGuard { id: string; organizationId: string; title: string; status: string; access: string; delivery: string; certificationId: number | null; createdBy: number; }
export async function loadCourseInOrg(organizationId: string, courseId: string): Promise<CourseGuard> {
    const { data, error } = await supabase.from('academy_courses')
        .select(COURSE_GUARD_COLS).eq('id', courseId).eq('organization_id', organizationId).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to load course' });
    if (!data) throw new SecurityDenial('Course does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, courseId } });
    return { id: data.id, organizationId: data.organization_id, title: data.title, status: data.status, access: data.access, delivery: data.delivery, certificationId: data.certification_id ?? null, createdBy: data.created_by };
}

export interface SessionGuard { id: string; courseId: string; status: string; capacity: number | null; enrollmentOpen: boolean; isImplicit: boolean; }
export async function loadSessionInOrg(organizationId: string, sessionId: string): Promise<SessionGuard> {
    const { data, error } = await supabase.from('academy_sessions')
        .select(SESSION_GUARD_COLS).eq('id', sessionId).eq('organization_id', organizationId).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to load session' });
    if (!data) throw new SecurityDenial('Session does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, sessionId } });
    return { id: data.id, courseId: data.course_id, status: data.status, capacity: data.capacity ?? null, enrollmentOpen: data.enrollment_open !== false, isImplicit: data.is_implicit === true };
}

export async function isCourseInstructor(courseId: string, userId: number): Promise<boolean> {
    const { data } = await supabase.from('academy_course_instructors').select('id').eq('course_id', courseId).eq('user_id', userId).maybeSingle();
    return !!data;
}

// The enrolment and run guards, moved here from lib/db/academy.ts unchanged (bar `attendance` on the enrolment's, which
// the single certify reads) so the run side (runs.ts, verdicts.ts) shares them without an import cycle. `recommended_at`
// rides the guard: a recommended learner's verdicts stand (verdicts.ts).
const ENROLLMENT_GUARD_COLS = 'id, organization_id, session_id, student_id, status, recommended_at, attendance';
export interface EnrollmentGuard { id: string; sessionId: string; studentId: number; status: string; recommendedAt: string | null; attendance: string | null; }
export async function loadEnrollmentInOrg(organizationId: string, enrollmentId: string): Promise<EnrollmentGuard> {
    const { data, error } = await supabase.from('academy_enrollments')
        .select(ENROLLMENT_GUARD_COLS).eq('id', enrollmentId).eq('organization_id', organizationId).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to load enrolment' });
    if (!data) throw new SecurityDenial('Enrolment does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, enrollmentId } });
    return { id: data.id, sessionId: data.session_id, studentId: data.student_id, status: data.status, recommendedAt: data.recommended_at ?? null, attendance: data.attendance ?? null };
}

export async function isSessionInstructor(sessionId: string, userId: number): Promise<boolean> {
    const { data } = await supabase.from('academy_session_instructors').select('id').eq('session_id', sessionId).eq('user_id', userId).maybeSingle();
    return !!data;
}

/** Whether `userId` holds this run: one of its instructors, or one of its course's. */
export async function holdsRun(sessionId: string, courseId: string, userId: number): Promise<boolean> {
    return await isSessionInstructor(sessionId, userId) || await isCourseInstructor(courseId, userId);
}

/** Session exists in org AND (manage OR session instructor OR the course's instructor). */
export async function assertCanRunSession(organizationId: string, sessionId: string, userId: number, canManage: boolean): Promise<SessionGuard> {
    const session = await loadSessionInOrg(organizationId, sessionId);
    if (canManage || await holdsRun(sessionId, session.courseId, userId)) return session;
    throw new SecurityDenial('You are not an instructor of this session.', { auditEvent: 'authz.permission_denied', fields: { organizationId, sessionId, userId } });
}

/**
 * The run in this org (a foreign or missing one is the opaque cross-org denial), and the actor one of its or its
 * course's instructors, or a Learning Manager.
 */
export async function assertHoldsRun(organizationId: string, sessionId: string, userId: number, canManage: boolean): Promise<SessionGuard> {
    const session = await loadSessionInOrg(organizationId, sessionId);
    if (canManage || await holdsRun(sessionId, session.courseId, userId)) return session;
    throw academyRefusal(organizationId, 'NOT_YOUR_RUN', { sessionId, userId });
}

/**
 * The ONE 404 of a reader-decided read (RECORD_GONE, "That is no longer available."): the record missing, in another
 * org, or not the reader's to open all answer the same, so no answer tells them apart.
 */
export function recordGone(organizationId: string, fields: Record<string, string | number>): RenderableDenial {
    const spec = ACADEMY_WORDS.RECORD_GONE;
    return new RenderableDenial(spec.words, {
        auditEvent: 'academy.read.refused',
        outcome: 'refused',
        clientCode: 'RECORD_GONE',
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

/** Course exists in org AND (actor holds academy:manage OR is an assigned course instructor). */
export async function assertCanEditCourse(organizationId: string, courseId: string, userId: number, canManage: boolean): Promise<CourseGuard> {
    const course = await loadCourseInOrg(organizationId, courseId);
    if (canManage || await isCourseInstructor(courseId, userId)) return course;
    throw new SecurityDenial('You are not an instructor of this course.', { auditEvent: 'authz.permission_denied', fields: { organizationId, courseId, userId } });
}

/**
 * A row id from the wire, refused unless it is a positive safe integer: the ONE 404 every other guard gives a value that is no
 * id, the raw value never audited. The published course's checks compare ids as numbers, so a "1" that PostgREST would coerce
 * and write must never reach them as a string. `_words` is no longer shown (the one 404's are); callers keep it.
 */
export function wireId(organizationId: string, field: string, raw: unknown, _words?: string): number {
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
    throw recordGoneDenial(organizationId, { fn: 'wireId', [field]: null });
}

// Resolve a child row's owning course, asserting it's in the caller's org.
export async function moduleCourseInOrg(organizationId: string, moduleId: number): Promise<string> {
    const { data } = await supabase.from('academy_modules').select('course_id').eq('id', moduleId).maybeSingle();
    // Same opaque message as loadCourseInOrg's cross-org branch, so a not-found id
    // is indistinguishable from an id owned by another org (no existence oracle).
    if (!data) throw new SecurityDenial('Course does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, moduleId } });
    await loadCourseInOrg(organizationId, data.course_id);
    return data.course_id;
}
export async function lessonCourseInOrg(organizationId: string, lessonId: number): Promise<{ courseId: string; moduleId: number }> {
    const { data } = await supabase.from('academy_lessons').select('module_id').eq('id', lessonId).maybeSingle();
    if (!data) throw new SecurityDenial('Course does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, lessonId } });
    const courseId = await moduleCourseInOrg(organizationId, data.module_id);
    return { courseId, moduleId: data.module_id };
}
export async function outcomeCourseInOrg(organizationId: string, outcomeId: number): Promise<string> {
    const { data } = await supabase.from('academy_outcomes').select('course_id').eq('id', outcomeId).maybeSingle();
    if (!data) throw new SecurityDenial('Course does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, outcomeId } });
    await loadCourseInOrg(organizationId, data.course_id);
    return data.course_id;
}

/**
 * Its code, its status and its words (or `words` when the refusal names what failed). `fields` carries ids only (the
 * audit record's data-minimisation rule).
 */
export function academyRefusal(organizationId: string, code: AcademyRefusal, fields: Record<string, string | number>, words?: string): RenderableDenial {
    const spec = ACADEMY_WORDS[code];
    return new RenderableDenial(words ?? spec.words, {
        auditEvent: 'academy.write.refused',
        outcome: 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

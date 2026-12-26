// Academy (LMS) data layer. Server-role only (deny_all RLS) — every read/write
// is org-scoped fail-closed, child rows are BOLA-guarded through their parent's
// org, and all list reads are capped. Mutations emit an id-only `academy_update`
// on the staff realtime channel. The original design rationale, not current
// behaviour; the code and tests are).
import { supabase, handleSupabaseError, getSystemRoles } from './common.js';
import { userHoldsPermission } from './permissionHolders.js';
import { isMissingRelationError } from './missingRelation.js';
import { MAX_REORDER, normalizeOrder, runChunked, REORDER_CONCURRENCY } from './reorder.js';
import { chunksOf } from './exactReads.js';
import { SecurityDenial } from '../errors.js';
import { isHeldOwn } from '../academy.js';
import { auditId, recordGoneDenial } from './recordGone.js';
import { log } from '../log.js';
import { sanitizeTiptapJson, tryParseTiptapJson } from '../tiptapValidate.js';
import { scalarMediaForStorage, signScalarMediaOne } from '../orgMediaScalar.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
// Every notice and every resolve is lib/db/academy/notices.ts's; the staff realtime signal is signal.ts's.
import {
    ACADEMY_CLOSED, oweAsk, resolveAsk, tellAskDecided, tellEnrolled, tellCourseDecision,
    oweRecommendations, oweAward, resolveRecommended, closePendingAsks, readPendingAsks, settleClosedAsks, tellAskClosed, approveAsksOnRun,
    oweCourseReview, resolveCourseReview, owedAwards, resolveAwardOwedOf, resolveAwardOwedEach, tellRunCancelled,
} from './academy/notices.js';
// The build side (the review freeze, the publish checks, assessment's refusals, watches firing, the archive rule).
import {
    assertCanBuildCourse, assertNotInReview, assertChangeKeepsChecks, assertTakesLessons, assertPublishChecks,
    assertArchivable, outcomeIdsOfCourse, linkNewLesson, fireIntakeOpen, readPublishChecks,
} from './academy/build.js';
import { signalAcademy, signalAcademyCatalogue } from './academy/signal.js';
// A lesson is a Wiki link source (its links, the reading cards' required rows, their projection for a reader).
import { writeLinksFrom, clearLinksFrom, clearLinksFromEach } from './wikiLinks.js';
import { planLessonLinks, projectLessonContents } from './wikiReading.js';
import type { WikiViewerCtx } from './wikiGate.js';
import {
    loadCourseInOrg, loadSessionInOrg, isCourseInstructor, assertCanEditCourse, moduleCourseInOrg, lessonCourseInOrg, outcomeCourseInOrg,
    wireId, loadEnrollmentInOrg, isSessionInstructor, assertCanRunSession, holdsRun, recordGone, academyRefusal, type CourseGuard,
} from './academy/guards.js';
// The verdicts (notes, the column, Clear) and the one recommend rule the recommend path and the roster read.
import { recommendReadiness } from './academy/verdicts.js';
export { assessOutcome, certifyAndComplete } from './academy/verdicts.js';
import {
    toAcademyCourse, toAcademyModule, toAcademyLesson, toAcademyOutcome,
    toAcademySession, toAcademyEnrollment, toAcademyLessonProgress, toAcademyCourseReview,
    toAcademyEnrollmentRequest,
    toAcademyOutcomeResultNoted, toAcademyRunFacts,
} from './mappers.js';
import type {
    AcademyCourse, AcademyModule, AcademySession, AcademyEnrollment,
    AcademyUserRef, AcademyOutcomeVerdict, AcademySessionStatus, AcademyCourseDelivery,
    AcademyCertHolder, AcademyCertHoldersReport, AcademyCompletionRow, AcademyCourseActivityReport,
    AcademyTranscript, AcademyTranscriptRow, AcademyCourseStatus, AcademyEnrollmentRequest,
} from '../../types.js';

// ── Explicit column selectors ──────────────────────────────────────
const COURSE_COLS = 'id, organization_id, title, description, icon, image_url, status, access, delivery, certification_id, created_by, approved_by, published_at, sort_order, created_at, updated_at';
const MODULE_COLS = 'id, course_id, title, description, sort_order, created_at';
const LESSON_COLS = 'id, module_id, title, content, video_url, sort_order, estimated_minutes, created_at';
const OUTCOME_COLS = 'id, course_id, title, description, sort_order, required, created_at';
const SESSION_COLS = 'id, organization_id, course_id, title, status, starts_at, ends_at, location, capacity, enrollment_open, is_implicit, created_by, created_at, updated_at';
const ENROLLMENT_COLS = 'id, organization_id, session_id, student_id, source, status, assigned_by, recommended_by, recommended_at, certified_by, completed_at, enrolled_at';
// A run's reads (the roster, one enrolment) carry this run's answer and attendance beside it (033): their readers are the
// learner, the run's holders and a Learning Manager, never another run's instructor.
const RUN_ENROLLMENT_COLS = 'id, organization_id, session_id, student_id, source, status, assigned_by, recommended_by, recommended_at, certified_by, completed_at, enrolled_at, rsvp, rsvp_at, attendance, present_minutes, attendance_at';
const LESSON_PROGRESS_COLS = 'id, enrollment_id, lesson_id, completed_by, completed_at';
// A verdict is read with what it was based on (the learner and the run's holders read their own enrolment's).
const OUTCOME_RESULT_COLS = 'id, enrollment_id, outcome_id, verdict, assessed_by, assessed_at, note';
const REVIEW_COLS = 'id, course_id, decision, note, reviewed_by, created_at';
const USER_REF_COLS = 'id, name, avatar_url, rsi_handle';
const CERT_REF_COLS = 'id, name, icon, image_url';

const MAX_LIST = 500;
// Hard backstop for the v15 readers' fan-out .in(...) aggregate reads. At PostgREST's own 1,000-row cut, not above it, so a
// saturation check against it can fire (reportCourseActivity's `truncated`); the Academy's v16 reads
// (lib/db/academy/reads/**) page every fan-out exactly instead.
const MAX_AGG = 1000;
const MAX_REVIEWS = 20; // approval history shown on a course
const MAX_ASSIGN = 200; // students assignable in one batch, and the membership-check cap
const MAX_REVIEW_NOTE = 1000;

/**
 * A review note is PLAIN TEXT, deliberately — not Tiptap. It is one paragraph from
 * one staff member to another; React escapes it on render, and the rich-text path
 * would drag in sanitizeTiptapJson, an editor instance and a JSON blob for no user
 * benefit. Same idiom as the cancel_reason fields elsewhere in lib/db.
 */
function sanitizeReviewNote(raw: unknown): string | null {
    const t = typeof raw === 'string' ? raw.trim() : '';
    return t ? t.slice(0, MAX_REVIEW_NOTE) : null;
}

// ── Curriculum ordering ─────────────────────────────────────────────────────
// Rows are spaced by SORT_STEP so a later insert-between does not need to rewrite the
// whole list. sortOrderOf VALIDATES rather than coerces: every caller rejects a bad
// value instead of substituting one, because 0 is a meaningful position — silently
// writing it would move a lesson and return 200. The upper bound keeps
// `max(sort_order) + SORT_STEP` far below the int4 ceiling: a single row at 2147483647
// would otherwise wedge every subsequent create on that parent with an opaque 22003.
const SORT_STEP = 10;
const MAX_SORT = 1_000_000;
const sortOrderOf = (raw: unknown): number | undefined =>
    (Number.isInteger(raw) && (raw as number) >= 0 && (raw as number) <= MAX_SORT) ? raw as number : undefined;
/** Validate a client-supplied sortOrder, or throw. Never defaults. */
function requireSortOrder(raw: unknown): number {
    const n = sortOrderOf(raw);
    if (n === undefined) throw new Error(`sortOrder must be a whole number between 0 and ${MAX_SORT}.`);
    return n;
}

// ── video_url: public link restricted to a YouTube/Vimeo host allowlist ──────
const VIDEO_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com', 'vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
function sanitizeVideoUrl(raw: unknown): string | null {
    const url = sanitizePublicLinkUrl(raw);
    if (!url) return null;
    try {
        return VIDEO_HOSTS.has(new URL(url).hostname.toLowerCase()) ? url : null;
    } catch { return null; }
}

// Lesson content is stored as a validated Tiptap-JSON string: parse -> sanitize -> stringify. Whatever the client sends
// can only ever persist as a clean, allow-listed doc; its links then go through planLessonLinks (lib/db/wikiReading.ts)
// before the write.
function sanitizeLessonContent(raw: unknown): string | null {
    if (raw == null) return null;
    const doc = typeof raw === 'string' ? tryParseTiptapJson(raw) : (typeof raw === 'object' ? raw as Record<string, unknown> : null);
    if (!doc) return null;
    try {
        return JSON.stringify(sanitizeTiptapJson(doc, 'lesson'));
    } catch {
        return null; // not a valid Tiptap document
    }
}

/** A lesson's own lesson ids under a module or a course (read before a cascade takes them; their link rows go too). */
async function lessonIdsUnder(by: { moduleId: number } | { courseId: string }): Promise<string[]> {
    let moduleIds: number[];
    if ('moduleId' in by) {
        moduleIds = [by.moduleId];
    } else {
        const { data, error } = await supabase.from('academy_modules').select('id').eq('course_id', by.courseId).limit(MAX_AGG);
        handleSupabaseError({ error, message: 'Failed to read the course\'s modules' });
        moduleIds = (data ?? []).map((m) => m.id);
        if (moduleIds.length >= MAX_AGG) throw new Error('Failed to read the course\'s modules');
    }
    const out: string[] = [];
    for (const chunk of chunksOf(moduleIds)) {
        const { data, error } = await supabase.from('academy_lessons').select('id').in('module_id', chunk).limit(MAX_AGG);
        handleSupabaseError({ error, message: 'Failed to read the lessons' });
        if ((data ?? []).length >= MAX_AGG) throw new Error('Failed to read the lessons');
        out.push(...(data ?? []).map((l) => String(l.id)));
    }
    return out;
}

function req(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
}

// ── User-ref hydration (batch; avoids fragile FK-embed strings) ──────────────
async function fetchUserRefs(ids: Array<number | null | undefined>): Promise<Map<number, AcademyUserRef>> {
    const map = new Map<number, AcademyUserRef>();
    const unique = [...new Set(ids)].filter((n): n is number => typeof n === 'number');
    if (unique.length === 0) return map;
    const { data, error } = await supabase.from('users').select(USER_REF_COLS).in('id', unique);
    if (error && error.code === '42P01') return map;
    handleSupabaseError({ error, message: 'Failed to load academy user refs' });
    for (const u of data || []) {
        map.set(u.id, { id: u.id, name: u.name ?? '', avatarUrl: u.avatar_url ?? '', rsiHandle: u.rsi_handle ?? '' });
    }
    return map;
}

// ── Org / BOLA guards (the course, child-row, enrolment and run guards are ./academy/guards.ts's, shared with the build
// and run sides) ──
async function assertUserInOrg(organizationId: string, userId: number, label: string): Promise<void> {
    const { data } = await supabase.from('users').select('id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!data) throw new SecurityDenial(`${label} does not belong to this organisation.`, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId } });
}

/**
 * Who may teach a course or a run: members of this org (`rows`, read with their role_id), never one on the system Client role, read
 * by its ROLE ID as assertEnrollableStudents does. A Client role that cannot be placed refuses (503 TEACH_CHECK_UNAVAILABLE, fail
 * closed) and nobody is made an instructor. And only a member who holds academy:instruct (userHoldsPermission: role, ladder or
 * office), refused CANT_TEACH in words; a holders read that failed is TEACH_CHECK_UNAVAILABLE.
 */
async function assertTeacherRows(
    organizationId: string, ids: readonly number[], rows: ReadonlyArray<{ id: number; role_id: number | null }>, fields: Record<string, string>,
): Promise<void> {
    const inOrg = new Set(rows.map(m => m.id));
    const invalid = ids.find(id => !inOrg.has(id));
    if (invalid !== undefined) throw new SecurityDenial('Instructor does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: invalid } });
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (typeof clientRoleId !== 'number' || !Number.isSafeInteger(clientRoleId)) throw academyRefusal(organizationId, 'TEACH_CHECK_UNAVAILABLE', fields);
    const clientId = rows.find(m => m.role_id === clientRoleId)?.id;
    if (clientId !== undefined) {
        throw new SecurityDenial('Clients cannot teach in the Academy.', { auditEvent: 'authz.permission_denied', fields: { organizationId, ...fields, userId: clientId } });
    }
    for (const id of ids) {
        let holds: boolean;
        try {
            holds = await userHoldsPermission(organizationId, id, 'academy:instruct');
        } catch {
            throw academyRefusal(organizationId, 'TEACH_CHECK_UNAVAILABLE', fields);
        }
        if (!holds) throw academyRefusal(organizationId, 'CANT_TEACH', { ...fields, userId: id });
    }
}
/**
 * One teacher: assertTeacherRows over their own row. A departed member (deleted_at set) is no member here; a read that
 * failed is "could not tell" (503 TEACH_CHECK_UNAVAILABLE), never "not in this organisation" with its audit.
 */
async function assertTeacher(organizationId: string, userId: number, fields: Record<string, string>): Promise<void> {
    const { data, error } = await supabase.from('users').select('id, role_id').eq('id', userId).eq('organization_id', organizationId)
        .is('deleted_at', null).maybeSingle();
    if (error) throw academyRefusal(organizationId, 'TEACH_CHECK_UNAVAILABLE', fields);
    await assertTeacherRows(organizationId, [userId], data ? [data] : [], fields);
}

// ── Course review decisions (approve / reject, with feedback) ────────────────
/** Record one decision. Explicit column set, never a spread of client input.
 *  Swallows 42P01 so an org whose migration has not run yet can still approve a
 *  course — losing the audit row is better than blocking the workflow. */
async function recordCourseReview(
    organizationId: string, courseId: string,
    decision: 'approved' | 'rejected', note: string | null, reviewerId: number,
): Promise<void> {
    const { error } = await supabase.from('academy_course_reviews').insert({
        organization_id: organizationId,
        course_id: courseId,
        decision,
        note,
        reviewed_by: reviewerId,
    });
    if (error && !isMissingRelationError(error)) handleSupabaseError({ error, message: 'Failed to record the review decision' });
}

// ════════════════════════════════════════════════════════════════════════════
// COURSES
// ════════════════════════════════════════════════════════════════════════════
/** A course read behind its gate, its cover's own key signed; an address of an older upload passes through. */
const signCourseCover = (org: string, course: AcademyCourse): Promise<AcademyCourse> =>
    signScalarMediaOne(org, 'academy', course, (c) => c.imageUrl, (c, imageUrl) => ({ ...c, imageUrl }));

export interface CourseInput { title?: string; description?: string | null; icon?: string | null; imageUrl?: string | null; sortOrder?: number; delivery?: AcademyCourseDelivery; }

export async function createCourse(organizationId: string, userId: number, input: CourseInput): Promise<AcademyCourse> {
    const org = req(organizationId, 'createCourse');
    const title = (input.title || '').trim();
    if (!title) throw new Error('Course title is required.');
    // Just an assessment is a third way: competencies and no lessons, run on a date, gated as a cohort.
    const delivery: AcademyCourseDelivery = input.delivery === 'self_paced' || input.delivery === 'assessment' ? input.delivery : 'cohort';
    const { data, error } = await supabase.from('academy_courses').insert({
        organization_id: org,
        title,
        description: input.description?.trim() || null,
        icon: input.icon?.trim() || null,
        // An upload of ours is stored as its key (lib/orgMediaScalar.ts), signed on each gated read.
        image_url: scalarMediaForStorage(org, 'academy', input.imageUrl),
        status: 'draft',
        // Self-paced courses are open-access so members can enrol straight from the catalogue.
        access: delivery === 'self_paced' ? 'open' : 'gated',
        delivery,
        created_by: userId,
    }).select(COURSE_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create course' });
    if (!data) throw new Error('Failed to create course');
    // The creator is the first course instructor.
    await supabase.from('academy_course_instructors').insert({ course_id: data.id, user_id: userId, assigned_by: userId });
    signalAcademy(org, { kind: 'course', courseId: data.id });
    return signCourseCover(org, toAcademyCourse(data));
}

export async function updateCourse(organizationId: string, courseId: string, userId: number, canManage: boolean, input: CourseInput): Promise<AcademyCourse> {
    const org = req(organizationId, 'updateCourse');
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.title !== undefined) { const t = input.title.trim(); if (!t) throw new Error('Course title is required.'); patch.title = t; }
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    if (input.icon !== undefined) patch.icon = input.icon?.trim() || null;
    if (input.imageUrl !== undefined) patch.image_url = scalarMediaForStorage(org, 'academy', input.imageUrl);
    if (input.sortOrder !== undefined) patch.sort_order = requireSortOrder(input.sortOrder);
    if (input.delivery !== undefined) {
        // DELIVERY IS SET AT CREATION AND NEVER CHANGED. An instruct-only holder could
        // flip a course to open self-enrolment with no manage authority, and the value
        // survived publication.
        //
        // Simply dropping the `access` write was not enough: it also dropped the TIGHTENING half. A course created
        // self_paced lands access='open' (createCourse), so self_paced -> cohort would have left a cohort course open
        // to self-enrolment by anyone — a new fail-open on the very column this guard exists to protect. Refusing the
        // transition outright closes both directions, keeps `access` out of every instruct-gated path, and matches the
        // product rule the UI states: delivery mode is chosen once, at creation. A Learning Manager changes it through
        // academy:set_course_delivery (academy_set_delivery, which never writes `access` and locks once anyone has
        // enrolled); this instruct-gated path still refuses it.
        throw new Error('How a course runs cannot be changed here. A Learning Manager changes it.');
    }
    const { data, error } = await supabase.from('academy_courses').update(patch)
        .eq('id', courseId).eq('organization_id', org).select(COURSE_COLS).single();
    handleSupabaseError({ error, message: 'Failed to update course' });
    if (!data) throw new Error('Failed to update course');
    signalAcademy(org, { kind: 'course', courseId });
    // A published course's title, words or picture are the catalogue's too.
    if (data.status === 'published') signalAcademyCatalogue(org);
    return signCourseCover(org, toAcademyCourse(data));
}

/** Deletable only while draft/archived (never mid-run). Cascade removes children. */
export async function deleteCourse(organizationId: string, courseId: string, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'deleteCourse');
    const course = await assertCanEditCourse(org, courseId, userId, canManage);
    if (course.status !== 'draft' && course.status !== 'archived') throw new Error('Only draft or archived courses can be deleted.');
    // The exit the pair's list does not name: an ARCHIVED course can still hold an
    // enrolment that was recommended and never certified, and the cascade below takes
    // that enrolment with it — leaving the managers' action row open with no subject
    // left to resolve it. Find those enrolments while they still exist and resolve
    // them as closed by the system. Two capped reads on a rare path; a draft course
    // has no sessions and skips straight through.
    const strandable = await recommendedOpenEnrollmentIds(org, courseId);
    // The course's pending asks go with the cascade too. Read them first (a failed read refuses the delete, nothing
    // changed), settle them once the delete has landed: each owed ask resolves `closed`, its member is told.
    const asks = await readPendingAsks(org, { sessionIds: await courseSessionIds(org, courseId) });
    // Its completions still owed an award go with the cascade too, and once it has landed no finder reaches their rows.
    // So they close (`system:closed`) BEFORE the delete: a failed read, or a row that would not close, refuses the delete
    // in words, nothing changed (a retry closes the rest). A course awarding nothing owes nothing.
    if (course.certificationId !== null) await closeOwedAwardsOfCourse(org, courseId);
    // No link row of its lessons outlives it (the cascade takes the lessons, never their rows).
    await clearLinksFromEach(org, 'lesson', await lessonIdsUnder({ courseId }));
    const { error } = await supabase.from('academy_courses').delete().eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to delete course' });
    signalAcademy(org, { kind: 'course', courseId });
    await runChunked(strandable, REORDER_CONCURRENCY, id => resolveRecommended(org, id, ACADEMY_CLOSED));
    await settleClosedAsks(org, asks, true, new Map(asks.map(a => [a.session_id, course.title])));
    // A review still owed on it (an archived course's, normally resolved by the archive) cannot outlive it.
    await resolveCourseReview(org, courseId, ACADEMY_CLOSED);
}

/** A course's run ids, org-scoped and capped (the course already asserted in-org). */
async function courseSessionIds(organizationId: string, courseId: string): Promise<string[]> {
    const { data, error } = await supabase.from('academy_sessions').select('id')
        .eq('organization_id', organizationId).eq('course_id', courseId)
        .order('id', { ascending: true }).limit(MAX_LIST);
    handleSupabaseError({ error, message: 'Failed to read the course\'s runs' });
    return ((data ?? []) as Array<{ id: string }>).map(s => s.id);
}

/** Enrolments of this course that carry an open recommendation (recommended, neither
 *  completed nor withdrawn) — the ones with a live `academy` action row. Org-scoped. */
async function recommendedOpenEnrollmentIds(organizationId: string, courseId: string): Promise<string[]> {
    const { data: sessions } = await supabase.from('academy_sessions').select('id')
        .eq('organization_id', organizationId).eq('course_id', courseId).limit(MAX_LIST);
    const sessionIds = (sessions || []).map(s => s.id);
    if (sessionIds.length === 0) return [];
    const { data: enrs } = await supabase.from('academy_enrollments').select('id')
        .eq('organization_id', organizationId).in('session_id', sessionIds)
        .not('recommended_at', 'is', null).in('status', ['enrolled', 'in_progress'])
        .limit(MAX_AGG);
    return (enrs || []).map(e => e.id);
}

/** Link/unlink the reward certification. Requires cert-award authority (privilege gate). */
export async function setCourseCertification(organizationId: string, courseId: string, certificationId: number | null, userId: number, canAward: boolean): Promise<void> {
    const org = req(organizationId, 'setCourseCertification');
    const course = await loadCourseInOrg(org, courseId);
    if (!canAward) throw new SecurityDenial('Linking a certification requires the Award Certification permission.', { auditEvent: 'authz.escalation.denied', fields: { organizationId: org, courseId } });
    // The award is a settings write: frozen while the course is in review.
    assertNotInReview(org, course);
    if (certificationId != null) {
        const { data } = await supabase.from('certifications').select('id').eq('id', certificationId).eq('organization_id', org).maybeSingle();
        if (!data) throw new SecurityDenial('Certification does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, certId: certificationId } });
    }
    // A completion NOT AWARDED is owed the certificate this course awards. Relinked or cleared, that award is no longer
    // this course's to give: its owed rows close (`system:closed`) BEFORE the link changes, while every finder still
    // reaches them. A failed read, or a row that would not close, refuses the change in words, nothing changed (a retry
    // closes the rest; a row already closed matches nothing).
    if (course.certificationId !== null && course.certificationId !== certificationId) await closeOwedAwardsOfCourse(org, courseId);
    const { error } = await supabase.from('academy_courses').update({ certification_id: certificationId, updated_at: new Date().toISOString() })
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to set course certification' });
    signalAcademy(org, { kind: 'course', courseId });
}

/** Close (`system:closed`) every award still owed by this course's completions NOT AWARDED; OWED_AWARDS_UNCLOSED when one could not be. */
async function closeOwedAwardsOfCourse(organizationId: string, courseId: string): Promise<void> {
    let owed: string[];
    try {
        owed = (await owedAwards(organizationId, { courseId })).map(o => o.id);
    } catch (err) {
        log.warn('academy: the awards a course owes could not be read', { organizationId, courseId, err });
        throw academyRefusal(organizationId, 'OWED_AWARDS_UNCLOSED', { courseId });
    }
    if (owed.length === 0) return;
    const { failed } = await resolveAwardOwedEach(organizationId, owed, ACADEMY_CLOSED);
    if (failed.length > 0) throw academyRefusal(organizationId, 'OWED_AWARDS_UNCLOSED', { courseId });
}

/** Instructor submits a draft for Learning-Admin approval. */
export async function submitCourseForApproval(organizationId: string, courseId: string, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'submitCourseForApproval');
    const course = await assertCanEditCourse(org, courseId, userId, canManage);
    if (course.status !== 'draft') throw new Error('Only draft courses can be submitted for approval.');
    // The five checks refuse on Submit exactly as on Publish, naming each failing check.
    await assertPublishChecks(org, course);
    const { error } = await supabase.from('academy_courses').update({ status: 'pending_approval', updated_at: new Date().toISOString() })
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to submit course' });
    signalAcademy(org, { kind: 'course', courseId });
    // The review is owed to the Learning Managers (less the submitter) until approve, return, archive or delete.
    await oweCourseReview(org, { courseId, courseTitle: course.title, actorUserId: userId });
}

/** Learning Admin (academy:manage, dispatcher-gated) approves + publishes. */
/** A self-paced course is backed by one hidden, auto-managed session that members
 *  enrol into directly from the catalogue. Idempotent: created once, on publish. */
async function ensureImplicitSession(organizationId: string, courseId: string, userId: number): Promise<void> {
    const { data: existing } = await supabase.from('academy_sessions')
        .select('id').eq('organization_id', organizationId).eq('course_id', courseId).eq('is_implicit', true).limit(1).maybeSingle();
    if (existing) return;
    const { error } = await supabase.from('academy_sessions').insert({
        organization_id: organizationId,
        course_id: courseId,
        title: 'Self-paced',
        status: 'in_progress',
        enrollment_open: true,
        capacity: null,
        is_implicit: true,
        created_by: userId,
    });
    handleSupabaseError({ error, message: 'Failed to create self-paced session' });
}

export async function approveCourse(organizationId: string, courseId: string, userId: number, note?: string | null): Promise<void> {
    const org = req(organizationId, 'approveCourse');
    const course = await loadCourseInOrg(org, courseId);
    if (course.status !== 'pending_approval') throw new Error('Only courses pending approval can be approved.');
    // The same five checks, the same words, as Submit (a course in review is frozen, so this rarely refuses).
    await assertPublishChecks(org, course);
    const { error } = await supabase.from('academy_courses').update({ status: 'published', approved_by: userId, published_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to approve course' });
    // Self-paced courses need their evergreen enrolment session to exist once published.
    if (course.delivery === 'self_paced') await ensureImplicitSession(org, courseId, userId);
    // Approve was silent too. An author who submits a course and hears nothing cannot
    // tell "approved" from "not looked at yet"; the note is optional here (unlike a
    // rejection, publication speaks for itself).
    const reviewNote = sanitizeReviewNote(note);
    await recordCourseReview(org, courseId, 'approved', reviewNote, userId);
    signalAcademy(org, { kind: 'course', courseId });
    signalAcademyCatalogue(org);
    await resolveCourseReview(org, courseId, { by: 'user', userId });
    await tellCourseDecision(org, { courseId, courseTitle: course.title, decision: 'approved', hasNote: !!reviewNote, actorUserId: userId });
}

export async function rejectCourse(organizationId: string, courseId: string, userId: number, note?: string | null): Promise<void> {
    const org = req(organizationId, 'rejectCourse');
    const course = await loadCourseInOrg(org, courseId);
    // Mirror approveCourse's precondition. Without it "reject" doubled as an un-publish
    // primitive: it accepted ANY status, so a direct RPC on a PUBLISHED course walked it
    // back to 'draft' — dropping it out of the member catalogue (the catalogue reads
    // status='published') while its live sessions and enrolments carried on, with no
    // archive semantics and nothing recording that it happened. Not an escalation (an
    // academy:manage holder can already archive), but a state machine with a hole in it.
    if (course.status !== 'pending_approval') throw new Error('Only courses pending approval can be rejected.');
    // MANDATORY. A rejection with no reason is the whole complaint: the course flipped
    // back to draft and its authors were told nothing about what to fix. An optional
    // field would be skipped under time pressure and the complaint would return.
    const reviewNote = sanitizeReviewNote(note);
    if (!reviewNote) throw new Error('Tell the authors why the course is being returned. A reason is required.');
    const { error } = await supabase.from('academy_courses').update({ status: 'draft', updated_at: new Date().toISOString() })
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to reject course' });
    await recordCourseReview(org, courseId, 'rejected', reviewNote, userId);
    signalAcademy(org, { kind: 'course', courseId });
    await resolveCourseReview(org, courseId, { by: 'user', userId });
    await tellCourseDecision(org, { courseId, courseTitle: course.title, decision: 'rejected', hasNote: true, actorUserId: userId });
}

/**
 * Whether an archived course comes back published: it was published when archived (its published_at kept, see
 * setCourseArchived) and its five checks still pass. Strict: a failed read throws, never a guess.
 */
export async function restoresPublished(organizationId: string, course: CourseGuard): Promise<boolean> {
    const { data, error } = await supabase.from('academy_courses').select('published_at')
        .eq('id', course.id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the course' });
    if (!(data as { published_at: string | null } | null)?.published_at) return false;
    return (await readPublishChecks(organizationId, course)).every((c) => c.state !== 'fail');
}

export async function setCourseArchived(organizationId: string, courseId: string, archived: boolean): Promise<void> {
    const org = req(organizationId, 'setCourseArchived');
    const course = await loadCourseInOrg(org, courseId);
    const archiving = archived && course.status !== 'archived';
    // Refused while a dated run is scheduled or running.
    if (archiving) await assertArchivable(org, courseId);
    const patch: { status: string; updated_at: string; published_at?: null } = { status: course.status, updated_at: new Date().toISOString() };
    if (archived) patch.status = 'archived';
    // No migration. A course archived while published keeps its published_at, the mark Restore reads; one archived from
    // any other stage loses it. Restore brings a published one back published (while the five checks still pass), any
    // other back a draft.
    if (archiving && course.status !== 'published') patch.published_at = null;
    if (!archived && course.status === 'archived') patch.status = (await restoresPublished(org, course)) ? 'published' : 'draft';
    const { error } = await supabase.from('academy_courses').update(patch)
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to archive course' });
    if (patch.status === 'published' && course.status === 'archived' && course.delivery === 'self_paced') await ensureImplicitSession(org, courseId, course.createdBy);
    signalAcademy(org, { kind: 'course', courseId });
    // The catalogue gains or loses the course: members off the staff stream read again.
    if (course.status === 'published' || patch.status === 'published') signalAcademyCatalogue(org);
    if (!archiving) return;
    // Archiving ends the course's open work. Its pending asks close undecided (owed rows resolved, each member told),
    // its open recommendations and its review stop being owed (system:closed). Best-effort, logged: a missed close
    // stays decidable, so nothing is stranded.
    try {
        await closePendingAsks(org, { sessionIds: await courseSessionIds(org, courseId) }, true);
    } catch (err) {
        log.warn('academy: closing an archived course\'s asks failed', { organizationId: org, courseId, err });
    }
    await runChunked(await recommendedOpenEnrollmentIds(org, courseId), REORDER_CONCURRENCY, id => resolveRecommended(org, id, ACADEMY_CLOSED));
    await resolveCourseReview(org, courseId, ACADEMY_CLOSED);
}

export async function setCourseAccess(organizationId: string, courseId: string, access: 'open' | 'gated'): Promise<void> {
    const org = req(organizationId, 'setCourseAccess');
    if (access !== 'open' && access !== 'gated') throw new Error('Invalid access value.');
    await loadCourseInOrg(org, courseId);
    const { error } = await supabase.from('academy_courses').update({ access, updated_at: new Date().toISOString() })
        .eq('id', courseId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to set course access' });
    signalAcademy(org, { kind: 'course', courseId });
}

// ── Course instructors ──────────────────────────────────────────────────────
/** Batch-add course instructors: one edit-authority check + one in-org check + one insert. */
export async function addCourseInstructors(organizationId: string, courseId: string, targetUserIds: number[], actorUserId: number, canManage: boolean): Promise<number> {
    const org = req(organizationId, 'addCourseInstructors');
    await assertCanBuildCourse(org, courseId, actorUserId, canManage);
    const ids = [...new Set(targetUserIds)].filter((n): n is number => typeof n === 'number').slice(0, 100);
    if (ids.length === 0) return 0;
    // Live members only (a departed one is no member here); a read that failed is "could not tell", never "not in this
    // organisation" or "nobody teaches it yet".
    const { data: members, error: membersError } = await supabase.from('users').select('id, role_id').eq('organization_id', org)
        .is('deleted_at', null).in('id', ids);
    if (membersError) throw academyRefusal(org, 'TEACH_CHECK_UNAVAILABLE', { courseId });
    await assertTeacherRows(org, ids, members || [], { courseId });
    const { data: existingInstr, error: existingError } = await supabase.from('academy_course_instructors').select('user_id')
        .eq('course_id', courseId).in('user_id', ids);
    if (existingError) throw academyRefusal(org, 'TEACH_CHECK_UNAVAILABLE', { courseId });
    const already = new Set((existingInstr || []).map(r => r.user_id));
    const toAdd = ids.filter(id => !already.has(id));
    if (toAdd.length === 0) { signalAcademy(org, { kind: 'course', courseId }); return 0; }
    // One pair already taken (a racing press) refuses a plain multi-row INSERT whole: ON CONFLICT DO NOTHING writes the
    // rest, and only the rows RETURNING names are counted.
    const { data: written, error } = await supabase.from('academy_course_instructors').upsert(
        toAdd.map(uid => ({ course_id: courseId, user_id: uid, assigned_by: actorUserId })),
        { onConflict: 'course_id,user_id', ignoreDuplicates: true },
    ).select('user_id');
    handleSupabaseError({ error, message: 'Failed to add instructors' });
    signalAcademy(org, { kind: 'course', courseId });
    return (written ?? []).length;
}

const WITHDRAWN = { by: 'system', reason: 'withdrawn' } as const;

/** Close (`system:withdrawn`) any award owed on these enrolments BEFORE they are withdrawn, while every finder still
 *  reads them; AWARD_OWED_UNCLOSED (nobody withdrawn) when one would not close. A retry closes the rest. */
async function closeAwardsOwedBeforeWithdraw(organizationId: string, enrollmentIds: readonly string[], fields: Record<string, string>): Promise<void> {
    if (enrollmentIds.length === 0) return;
    const { failed } = await resolveAwardOwedEach(organizationId, enrollmentIds, WITHDRAWN);
    if (failed.length > 0) throw academyRefusal(organizationId, 'AWARD_OWED_UNCLOSED', fields);
}

/** Bulk-withdraw enrolments within one session (one session guard + one scoped update).
 *  The update is org+session scoped so a spoofed id from elsewhere is a silent no-op. */
export async function withdrawEnrollmentsBulk(organizationId: string, sessionId: string, enrollmentIds: string[], actorUserId: number, canManage: boolean): Promise<number> {
    const org = req(organizationId, 'withdrawEnrollmentsBulk');
    await assertCanRunSession(org, sessionId, actorUserId, canManage);
    const ids = [...new Set(enrollmentIds)].filter((s): s is string => typeof s === 'string' && s.length > 0).slice(0, 500);
    if (ids.length === 0) return 0;
    // An award owed on a completion named here (or left on one already withdrawn) closes BEFORE the flip, while every
    // finder still reads it (they read `completed` only).
    const holding: string[] = [];
    for (const chunk of chunksOf(ids)) {
        const { data: held, error: readError } = await supabase.from('academy_enrollments').select('id')
            .eq('organization_id', org).eq('session_id', sessionId).in('id', chunk).in('status', ['completed', 'withdrawn'])
            .order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error: readError, message: 'Failed to withdraw enrolments' });
        holding.push(...(held ?? []).map(e => e.id));
    }
    await closeAwardsOwedBeforeWithdraw(org, holding, { sessionId });
    const { data, error } = await supabase.from('academy_enrollments').update({ status: 'withdrawn' })
        .eq('organization_id', org).eq('session_id', sessionId).in('id', ids).neq('status', 'withdrawn').select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw enrolments' });
    signalAcademy(org, { kind: 'run', sessionId });
    // A withdrawn enrolment can no longer be certified, so the managers' owed-work row
    // for it (if it was recommended) is obsolete. One resolve per withdrawn id — the
    // subject is the enrolment, and a source-wide resolve would clear every other
    // enrolment's recommendation in the org. Bounded by the 500-id slice above; most
    // ids were never recommended and match nothing (one indexed no-op UPDATE each).
    const withdrawn = (data || []).map(r => r.id);
    await runChunked(withdrawn, REORDER_CONCURRENCY, id => resolveRecommended(org, String(id), { by: 'system', reason: 'withdrawn' }));
    // And again after the flip, every one withdrawn: a completion claimed by a certify after the read above, or its owed
    // row landing after the close, is resolved here (oweAward reads the enrolment again after its own write, so between
    // the two one sees the other). Best-effort: the close above already refused a failure.
    await resolveAwardOwedOf(org, withdrawn.map(String), WITHDRAWN);
    return withdrawn.length;
}

/**
 * Bulk-recommend enrolments in one session for certification. Only enrolments `readyToRecommend` accepts (the
 * roster's count, one function) are recommended; returns { recommended, skipped, own }: the actor's own is left out
 * (`isHeldOwn`: someone else recommends them), and refused in words (SELF_RECOMMEND) when it is the only one named.
 */
export async function recommendEnrollmentsBulk(organizationId: string, sessionId: string, enrollmentIds: string[], actorUserId: number, canManage: boolean): Promise<{ recommended: number; skipped: number; own: number }> {
    const org = req(organizationId, 'recommendEnrollmentsBulk');
    const session = await assertCanRunSession(org, sessionId, actorUserId, canManage);
    const ids = [...new Set(enrollmentIds)].filter((s): s is string => typeof s === 'string' && s.length > 0).slice(0, 500);
    if (ids.length === 0) return { recommended: 0, skipped: 0, own: 0 };
    // Only enrolments that really are in this session (org+session scoped), with what the rule reads of each.
    const rows: Array<{ id: string; status: string; recommendedAt: string | null; attendance: string | null }> = [];
    let own = 0;
    for (const chunk of chunksOf(ids)) {
        const { data: enrRows, error: readError } = await supabase.from('academy_enrollments').select('id, student_id, status, recommended_at, attendance')
            .eq('organization_id', org).eq('session_id', sessionId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error: readError, message: 'Failed to recommend enrolments' });
        const others = (enrRows ?? []).filter(e => !isHeldOwn(e.student_id, actorUserId, canManage));
        own += (enrRows ?? []).length - others.length;
        rows.push(...others.map(e => ({ id: e.id, status: e.status, recommendedAt: e.recommended_at ?? null, attendance: e.attendance ?? null })));
    }
    if (own === ids.length) throw academyRefusal(org, 'SELF_RECOMMEND', { sessionId, userId: actorUserId });
    // readyToRecommend over each (active, not recommended, not absent, competent in every required competency); a
    // withdrawn enrolment's verdicts are never read.
    const ready = await recommendReadiness(session.courseId, rows);
    const eligible = rows.filter(r => ready.get(r.id) === true).map(r => r.id);
    if (eligible.length === 0) return { recommended: 0, skipped: ids.length - own, own };
    // Claim-first on `recommended_at IS NULL` per row (a double click, a stale tab), so a row already
    // recommended is never owed twice; only the rows THIS call stamped are owed.
    const recommended: string[] = [];
    for (const chunk of chunksOf(eligible)) {
        const { data: stamped, error } = await supabase.from('academy_enrollments').update({ recommended_by: actorUserId, recommended_at: new Date().toISOString() })
            .eq('organization_id', org).eq('session_id', sessionId).in('id', chunk).in('status', ['enrolled', 'in_progress']).is('recommended_at', null)
            .select('id');
        handleSupabaseError({ error, message: 'Failed to recommend enrolments' });
        recommended.push(...((stamped ?? []) as Array<{ id: string }>).map(r => r.id));
    }
    signalAcademy(org, { kind: 'run', sessionId });
    // One owed row per enrolment, action to academy:manage less the recommender, subject the enrolment, so
    // certifying, withdrawing or deleting one clears exactly that one.
    await oweRecommendations(org, { sessionId, enrollmentIds: recommended, actorUserId });
    return { recommended: recommended.length, skipped: ids.length - own - recommended.length, own };
}

/**
 * `alsoRuns` takes them off this course's runs too (the runs they teach as their own instructor), asked in place on the
 * workspace's Remove. A course's teachers hold its runs, so whoever may remove a teacher may take them off its runs. The runs
 * are this org's and this course's (courseSessionIds, org-scoped); the instructor rows have no org of their own.
 */
export async function removeCourseInstructor(organizationId: string, courseId: string, targetUserId: number, actorUserId: number, canManage: boolean, alsoRuns = false): Promise<void> {
    const org = req(organizationId, 'removeCourseInstructor');
    const target = wireId(org, 'userId', targetUserId, 'Instructor does not belong to this organisation.');
    await assertCanBuildCourse(org, courseId, actorUserId, canManage, { kind: 'remove_instructor', userId: target });
    const { data, error } = await supabase.from('academy_course_instructors').delete().eq('course_id', courseId).eq('user_id', target).select('user_id');
    handleSupabaseError({ error, message: 'Failed to remove instructor' });
    // Not an instructor (or removed in another tab): the ONE 404, nothing signalled.
    if (!Array.isArray(data) || data.length === 0) throw recordGoneDenial(org, { courseId, targetUserId: target });
    signalAcademy(org, { kind: 'course', courseId });
    if (alsoRuns !== true) return;
    for (const chunk of chunksOf(await courseSessionIds(org, courseId))) {
        const { data: off, error: offError } = await supabase.from('academy_session_instructors').delete()
            .eq('user_id', target).in('session_id', chunk).select('session_id');
        handleSupabaseError({ error: offError, message: "Failed to take them off the course's runs" });
        for (const r of (off ?? []) as Array<{ session_id: string }>) signalAcademy(org, { kind: 'run', sessionId: r.session_id });
    }
}

// ════════════════════════════════════════════════════════════════════════════
// MODULES · LESSONS · OUTCOMES  (curriculum; edits gated to course instructors)
// ════════════════════════════════════════════════════════════════════════════

// ── Append position for a new curriculum row ────────────────────────────────
// Every curriculum row shipped with sort_order 0; create wrote `input.sortOrder ?? 0`
// and no UI ever sent one, so the `.order('sort_order')` reads below were ordering a
// column where every value tied; these keep new ones coherent by appending after the
// current maximum within the same parent.
//
// Each runs only AFTER its caller has proven the parent course is in the caller's org
// (assertCanEditCourse / moduleCourseInOrg), so the parent-id filter alone is a
// sufficient scope here. A real read failure must NOT be swallowed: falling back to
// SORT_STEP would silently tie the new row with the FIRST existing one.
async function nextModuleSortOrder(courseId: string): Promise<number> {
    const { data, error } = await supabase.from('academy_modules').select('sort_order')
        .eq('course_id', courseId).order('sort_order', { ascending: false }).limit(1).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to resolve module order' });
    return (data?.sort_order ?? 0) + SORT_STEP;
}
async function nextLessonSortOrder(moduleId: number): Promise<number> {
    const { data, error } = await supabase.from('academy_lessons').select('sort_order')
        .eq('module_id', moduleId).order('sort_order', { ascending: false }).limit(1).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to resolve lesson order' });
    return (data?.sort_order ?? 0) + SORT_STEP;
}
async function nextOutcomeSortOrder(courseId: string): Promise<number> {
    const { data, error } = await supabase.from('academy_outcomes').select('sort_order')
        .eq('course_id', courseId).order('sort_order', { ascending: false }).limit(1).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to resolve outcome order' });
    return (data?.sort_order ?? 0) + SORT_STEP;
}

export interface ModuleInput { title?: string; description?: string | null; sortOrder?: number; }
export async function createModule(organizationId: string, courseId: string, userId: number, canManage: boolean, input: ModuleInput): Promise<AcademyModule> {
    const org = req(organizationId, 'createModule');
    // Frozen in review; an empty module cannot fail a check; an assessment has no lessons, so no modules.
    assertTakesLessons(org, await assertCanBuildCourse(org, courseId, userId, canManage));
    const title = (input.title || '').trim();
    if (!title) throw new Error('Module title is required.');
    const { data, error } = await supabase.from('academy_modules').insert({
        course_id: courseId, title, description: input.description?.trim() || null,
        sort_order: sortOrderOf(input.sortOrder) ?? await nextModuleSortOrder(courseId),
    }).select(MODULE_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create module' });
    if (!data) throw new Error('Failed to create module');
    signalAcademy(org, { kind: 'course', courseId });
    return toAcademyModule(data);
}
export async function updateModule(organizationId: string, moduleId: number, userId: number, canManage: boolean, input: ModuleInput): Promise<void> {
    const org = req(organizationId, 'updateModule');
    const courseId = await moduleCourseInOrg(org, moduleId);
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) { const t = input.title.trim(); if (!t) throw new Error('Module title is required.'); patch.title = t; }
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    if (input.sortOrder !== undefined) patch.sort_order = requireSortOrder(input.sortOrder);
    const { error } = await supabase.from('academy_modules').update(patch).eq('id', moduleId);
    handleSupabaseError({ error, message: 'Failed to update module' });
    signalAcademy(org, { kind: 'course', courseId });
}
export async function deleteModule(organizationId: string, rawModuleId: number, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'deleteModule');
    const moduleId = wireId(org, 'moduleId', rawModuleId);
    const courseId = await moduleCourseInOrg(org, moduleId);
    await assertCanBuildCourse(org, courseId, userId, canManage, { kind: 'delete_module', moduleId });
    // Its lessons' link rows go before the cascade takes the lessons.
    await clearLinksFromEach(org, 'lesson', await lessonIdsUnder({ moduleId }));
    const { error } = await supabase.from('academy_modules').delete().eq('id', moduleId);
    handleSupabaseError({ error, message: 'Failed to delete module' });
    signalAcademy(org, { kind: 'course', courseId });
}

export interface LessonInput { title?: string; content?: string | null; videoUrl?: string | null; sortOrder?: number; estimatedMinutes?: number | null; }
/**
 * `outcomeIds` (create only) are the competencies of this course the new lesson teaches, linked in the same write,
 * so a published course can take a lesson (one that teaches nothing would fail check 4 and is refused there).
 */
/**
 * `writer` is the acting member as the Wiki's gate reads them (the dispatcher's user): a new link in the body lives only
 * when its target is this org's and one they may see (planWikiLinks), else it is red words or plain text; absent, every new
 * link is (fail closed). The rows (each reading card's `required`) are written once the lesson row is.
 */
export async function createLesson(organizationId: string, rawModuleId: number, userId: number, canManage: boolean, input: LessonInput & { outcomeIds?: unknown }, writer: WikiViewerCtx | null = null): Promise<void> {
    const org = req(organizationId, 'createLesson');
    const moduleId = wireId(org, 'moduleId', rawModuleId);
    const courseId = await moduleCourseInOrg(org, moduleId);
    const course = await assertCanBuildCourse(org, courseId, userId, canManage);
    assertTakesLessons(org, course);
    const title = (input.title || '').trim();
    if (!title) throw new Error('Lesson title is required.');
    const outcomeIds = await outcomeIdsOfCourse(org, courseId, input.outcomeIds);
    await assertChangeKeepsChecks(org, course, { kind: 'add_lesson', moduleId, title, outcomeIds });
    const body = await planLessonLinks(org, writer, sanitizeLessonContent(input.content), null, null);
    const { data, error } = await supabase.from('academy_lessons').insert({
        module_id: moduleId, title,
        content: body.content,
        video_url: sanitizeVideoUrl(input.videoUrl),
        sort_order: sortOrderOf(input.sortOrder) ?? await nextLessonSortOrder(moduleId),
        estimated_minutes: input.estimatedMinutes ?? null,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create lesson' });
    if (!data) throw new Error('Failed to create lesson');
    try {
        await writeLinksFrom(org, 'lesson', String(data.id), body.rows);
        await linkNewLesson(org, data.id, outcomeIds);
    } catch (err) {
        // Never leave a lesson that teaches nothing behind a refused link (a published course would then fail check 4), nor
        // link rows of a lesson that is not there.
        await supabase.from('academy_lessons').delete().eq('id', data.id).eq('module_id', moduleId);
        await clearLinksFrom(org, 'lesson', String(data.id)).catch((e) => log.warn('academy: a refused lesson\'s link rows could not be cleared', { organizationId: org, err: e }));
        throw err;
    }
    signalAcademy(org, { kind: 'course', courseId });
}
export async function updateLesson(organizationId: string, lessonId: number, userId: number, canManage: boolean, input: LessonInput, writer: WikiViewerCtx | null = null): Promise<void> {
    const org = req(organizationId, 'updateLesson');
    const { courseId } = await lessonCourseInOrg(org, lessonId);
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) { const t = input.title.trim(); if (!t) throw new Error('Lesson title is required.'); patch.title = t; }
    let rows: Awaited<ReturnType<typeof planLessonLinks>>['rows'] | null = null;
    if (input.content !== undefined) {
        // The stored body is the round trip's (a withheld node comes back by its nid, as stored).
        const { data: stored, error: storedError } = await supabase.from('academy_lessons').select('content').eq('id', lessonId).maybeSingle();
        handleSupabaseError({ error: storedError, message: 'Failed to update lesson' });
        const body = await planLessonLinks(org, writer, sanitizeLessonContent(input.content), stored?.content ?? null, lessonId);
        patch.content = body.content;
        rows = body.rows;
    }
    if (input.videoUrl !== undefined) patch.video_url = sanitizeVideoUrl(input.videoUrl);
    if (input.sortOrder !== undefined) patch.sort_order = requireSortOrder(input.sortOrder);
    if (input.estimatedMinutes !== undefined) patch.estimated_minutes = input.estimatedMinutes ?? null;
    const { error } = await supabase.from('academy_lessons').update(patch).eq('id', lessonId);
    handleSupabaseError({ error, message: 'Failed to update lesson' });
    if (rows !== null) await writeLinksFrom(org, 'lesson', String(lessonId), rows);
    signalAcademy(org, { kind: 'course', courseId });
}
export async function deleteLesson(organizationId: string, rawLessonId: number, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'deleteLesson');
    const lessonId = wireId(org, 'lessonId', rawLessonId);
    const { courseId } = await lessonCourseInOrg(org, lessonId);
    await assertCanBuildCourse(org, courseId, userId, canManage, { kind: 'delete_lesson', lessonId });
    // Its link rows go with it (a lesson has no page row to cascade them).
    await clearLinksFrom(org, 'lesson', String(lessonId));
    const { error } = await supabase.from('academy_lessons').delete().eq('id', lessonId);
    handleSupabaseError({ error, message: 'Failed to delete lesson' });
    signalAcademy(org, { kind: 'course', courseId });
}

// ── Reordering ───────────────────────────────────────────────────────────────
// ONE batched action per entity rather than N per-item nudges. A per-item
// `update_module {sortOrder}` costs three guard round-trips EACH (moduleCourseInOrg
// → loadCourseInOrg → isCourseInstructor) times N per drag, is non-atomic so a
// failure mid-sequence leaves duplicate or holed sort_orders, cannot express "here
// is the whole intended order", and fires N broadcasts. MAX_REORDER / normalizeOrder
// now live in ./reorder.js — the fleet and government reorders needed the same
// validation and copying it a fourth time is how the four handlers drifted apart in
// the first place.

/**
 * Prove every id really belongs to `parent` BEFORE writing anything, and throw on a
 * mismatch. These child tables carry no organization_id of their own — the tenant
 * boundary IS this parent check — so relying on a scoped UPDATE to silently no-op
 * would let a caller mix a foreign id into the list and learn nothing happened to it
 * while everything else moved.
 */
async function assertAllInParent(
    table: 'academy_modules' | 'academy_lessons' | 'academy_outcomes',
    parentCol: 'course_id' | 'module_id',
    parentId: string | number,
    ids: number[],
    fields: Record<string, unknown>,
): Promise<void> {
    // The .in() already bounds this to ids.length (<= MAX_REORDER), but the cap is
    // explicit anyway: an unbounded-looking read is one refactor away from being one,
    // and tests/listQueryCaps.test.ts ratchets on exactly that shape.
    const { data, error } = await supabase.from(table)
        .select('id').eq(parentCol, parentId).in('id', ids)
        .order('id', { ascending: true }).limit(MAX_REORDER);
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to verify the reorder list' });
    if ((data || []).length !== ids.length) {
        throw new SecurityDenial('Those items do not all belong to this course.', { auditEvent: 'authz.cross_org.denied', fields });
    }
}

async function applyOrder(
    table: 'academy_modules' | 'academy_lessons' | 'academy_outcomes',
    parentCol: 'course_id' | 'module_id',
    parentId: string | number,
    ids: number[],
): Promise<void> {
    // Every UPDATE is re-scoped by the parent (defence in depth against a TOCTOU
    // between the membership proof and the write). Chunked, not an unbounded
    // Promise.all: N simultaneous UPDATEs go into the connection pool every
    // tenant on this process shares.
    const results = await runChunked(ids, REORDER_CONCURRENCY, (id, i) =>
        supabase.from(table).update({ sort_order: (i + 1) * SORT_STEP }).eq('id', id).eq(parentCol, parentId),
    );
    for (const r of results) handleSupabaseError({ error: r.error, message: 'Failed to reorder' });
}

export async function reorderModules(organizationId: string, courseId: string, orderedIds: unknown, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'reorderModules');
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const ids = normalizeOrder(orderedIds, 'reorderModules');
    await assertAllInParent('academy_modules', 'course_id', courseId, ids, { organizationId: org, courseId });
    await applyOrder('academy_modules', 'course_id', courseId, ids);
    signalAcademy(org, { kind: 'course', courseId });
}

export async function reorderLessons(organizationId: string, moduleId: number, orderedIds: unknown, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'reorderLessons');
    // moduleCourseInOrg resolves the owning course AND asserts it is in-org, with a
    // deliberately opaque denial so a foreign module id is indistinguishable from a
    // missing one (no existence oracle).
    const courseId = await moduleCourseInOrg(org, moduleId);
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const ids = normalizeOrder(orderedIds, 'reorderLessons');
    await assertAllInParent('academy_lessons', 'module_id', moduleId, ids, { organizationId: org, moduleId });
    await applyOrder('academy_lessons', 'module_id', moduleId, ids);
    signalAcademy(org, { kind: 'course', courseId });
}

export async function reorderOutcomes(organizationId: string, courseId: string, orderedIds: unknown, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'reorderOutcomes');
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const ids = normalizeOrder(orderedIds, 'reorderOutcomes');
    await assertAllInParent('academy_outcomes', 'course_id', courseId, ids, { organizationId: org, courseId });
    await applyOrder('academy_outcomes', 'course_id', courseId, ids);
    signalAcademy(org, { kind: 'course', courseId });
}

export interface OutcomeInput { title?: string; description?: string | null; sortOrder?: number; required?: boolean; }
export async function createOutcome(organizationId: string, courseId: string, userId: number, canManage: boolean, input: OutcomeInput): Promise<void> {
    const org = req(organizationId, 'createOutcome');
    await assertCanBuildCourse(org, courseId, userId, canManage);
    const title = (input.title || '').trim();
    if (!title) throw new Error('Outcome title is required.');
    const { error } = await supabase.from('academy_outcomes').insert({
        course_id: courseId, title, description: input.description?.trim() || null,
        sort_order: sortOrderOf(input.sortOrder) ?? await nextOutcomeSortOrder(courseId),
        required: input.required !== false,
    });
    handleSupabaseError({ error, message: 'Failed to create outcome' });
    signalAcademy(org, { kind: 'course', courseId });
}
export async function updateOutcome(organizationId: string, rawOutcomeId: number, userId: number, canManage: boolean, input: OutcomeInput): Promise<void> {
    const org = req(organizationId, 'updateOutcome');
    const outcomeId = wireId(org, 'outcomeId', rawOutcomeId);
    // Taken only as a boolean: the check below reads `false`, so a 0 or a null must never be written as one.
    if (input.required !== undefined && typeof input.required !== 'boolean') throw new Error('Whether a competency is required is a yes or a no.');
    const courseId = await outcomeCourseInOrg(org, outcomeId);
    await assertCanBuildCourse(org, courseId, userId, canManage, input.required === false ? { kind: 'set_required', outcomeId, required: false } : undefined);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) { const t = input.title.trim(); if (!t) throw new Error('Outcome title is required.'); patch.title = t; }
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    if (input.sortOrder !== undefined) patch.sort_order = requireSortOrder(input.sortOrder);
    if (input.required !== undefined) patch.required = input.required;
    const { error } = await supabase.from('academy_outcomes').update(patch).eq('id', outcomeId);
    handleSupabaseError({ error, message: 'Failed to update outcome' });
    signalAcademy(org, { kind: 'course', courseId });
}
export async function deleteOutcome(organizationId: string, rawOutcomeId: number, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'deleteOutcome');
    const outcomeId = wireId(org, 'outcomeId', rawOutcomeId);
    const courseId = await outcomeCourseInOrg(org, outcomeId);
    await assertCanBuildCourse(org, courseId, userId, canManage, { kind: 'delete_outcome', outcomeId });
    const { error } = await supabase.from('academy_outcomes').delete().eq('id', outcomeId);
    handleSupabaseError({ error, message: 'Failed to delete outcome' });
    signalAcademy(org, { kind: 'course', courseId });
}

// ════════════════════════════════════════════════════════════════════════════
// SESSIONS (cohorts)
// ════════════════════════════════════════════════════════════════════════════
export interface SessionInput { title?: string; startsAt?: string | null; endsAt?: string | null; location?: string | null; capacity?: number | null; enrollmentOpen?: boolean; }
/** A stored or sent time as an instant; null for none, NaN for one that is no time (the database refuses it). */
const instantOf = (v: unknown): number | null => (typeof v === 'string' && v ? Date.parse(v) : null);
/** A run ends after it starts: both times known and the end not after the start is refused in words. */
function assertEndsAfterStart(organizationId: string, startsAt: unknown, endsAt: unknown, fields: Record<string, string | number>): void {
    const starts = instantOf(startsAt);
    const ends = instantOf(endsAt);
    if (starts !== null && ends !== null && ends <= starts) throw academyRefusal(organizationId, 'RUN_ENDS_FIRST', fields);
}
export async function createSession(organizationId: string, courseId: string, userId: number, canManage: boolean, input: SessionInput): Promise<AcademySession> {
    const org = req(organizationId, 'createSession');
    const course = await assertCanEditCourse(org, courseId, userId, canManage);
    if (course.status !== 'published') throw new Error('Only published courses can be run as a session.');
    // A self-paced course already carries its implicit enrolment session; a scheduled
    // cohort of one is a contradiction, and the extra row would sit alongside the
    // implicit one in every session list. The UI picker already filters these out —
    // this is the boundary behind it.
    if (course.delivery === 'self_paced') throw new Error('A self-paced course cannot be run as a scheduled cohort. Members enrol into it directly from the catalogue.');
    const title = (input.title || '').trim();
    if (!title) throw new Error('Session title is required.');
    assertEndsAfterStart(org, input.startsAt, input.endsAt, { courseId });
    const { data, error } = await supabase.from('academy_sessions').insert({
        organization_id: org, course_id: courseId, title, status: 'scheduled',
        starts_at: input.startsAt || null, ends_at: input.endsAt || null,
        location: input.location?.trim() || null,
        capacity: input.capacity != null && input.capacity > 0 ? Math.floor(input.capacity) : null,
        enrollment_open: input.enrollmentOpen !== false, created_by: userId,
    }).select(SESSION_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create session' });
    if (!data) throw new Error('Failed to create session');
    await supabase.from('academy_session_instructors').insert({ session_id: data.id, user_id: userId, assigned_by: userId });
    signalAcademy(org, { kind: 'run', sessionId: data.id });
    // A run created open is an intake opening (never a course published): its course's watchers hear of it.
    if (data.enrollment_open) await fireIntakeOpen(org, data.id, userId);
    return toAcademySession(data);
}
export async function updateSession(organizationId: string, sessionId: string, userId: number, canManage: boolean, input: SessionInput): Promise<void> {
    const org = req(organizationId, 'updateSession');
    const session = await assertCanRunSession(org, sessionId, userId, canManage);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.title !== undefined) { const t = input.title.trim(); if (!t) throw new Error('Session title is required.'); patch.title = t; }
    if (input.startsAt !== undefined || input.endsAt !== undefined) {
        if (input.startsAt !== undefined) patch.starts_at = input.startsAt || null;
        if (input.endsAt !== undefined) patch.ends_at = input.endsAt || null;
        const { data: current, error: readError } = await supabase.from('academy_sessions').select('starts_at, ends_at')
            .eq('id', sessionId).eq('organization_id', org).maybeSingle();
        handleSupabaseError({ error: readError, message: 'Failed to update session' });
        // The time not sent is judged as stored, so one half of the pair cannot slip past the other.
        assertEndsAfterStart(org, input.startsAt !== undefined ? patch.starts_at : current?.starts_at, input.endsAt !== undefined ? patch.ends_at : current?.ends_at, { sessionId });
        // A run moved to another start is a new time to remind and to nudge for, so the clock's and the nudge's claim
        // stamps clear (the clock claims only `reminded_at IS NULL`). An edit that keeps the same instant re-arms
        // nothing, so saving the form again never reminds twice.
        if (input.startsAt !== undefined && instantOf(current?.starts_at) !== instantOf(patch.starts_at)) { patch.reminded_at = null; patch.nudged_at = null; }
    }
    if (input.location !== undefined) patch.location = input.location?.trim() || null;
    if (input.capacity !== undefined) patch.capacity = input.capacity != null && input.capacity > 0 ? Math.floor(input.capacity) : null;
    if (input.enrollmentOpen !== undefined) patch.enrollment_open = !!input.enrollmentOpen;
    const { error } = await supabase.from('academy_sessions').update(patch).eq('id', sessionId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to update session' });
    signalAcademy(org, { kind: 'run', sessionId });
    // Its enrolment switched on is an intake opening: the course's watchers and this run's hear of it, once.
    if (input.enrollmentOpen === true && !session.enrollmentOpen) await fireIntakeOpen(org, sessionId, userId);
}
const SESSION_TRANSITIONS: Record<string, AcademySessionStatus[]> = {
    scheduled: ['in_progress', 'cancelled'],
    in_progress: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
};
export async function setSessionStatus(organizationId: string, sessionId: string, status: AcademySessionStatus, userId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'setSessionStatus');
    const session = await assertCanRunSession(org, sessionId, userId, canManage);
    // An IMPLICIT session is the auto-managed enrolment pool behind a self-paced
    // course, not a cohort anyone runs — and its lifecycle is a trapdoor:
    // SESSION_TRANSITIONS.completed is empty and ensureImplicitSession returns early on
    // any existing row, so 'completed' is unreachable in reverse and selfEnroll then
    // refuses the session forever. That kills the course's only enrolment route with no
    // in-app way back. The UI stopped offering the buttons; this is the actual boundary
    // (an old browser tab or a direct RPC would otherwise still land it).
    if (session.isImplicit) throw new Error('A self-paced course’s enrolment session has no cohort lifecycle. Use the enrolment open/closed switch instead.');
    if (!(SESSION_TRANSITIONS[session.status] || []).includes(status)) throw new Error(`Cannot move a ${session.status} session to ${status}.`);
    const { error } = await supabase.from('academy_sessions').update({ status, updated_at: new Date().toISOString() }).eq('id', sessionId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to update session status' });
    signalAcademy(org, { kind: 'run', sessionId });
    // A run that finished or was cancelled takes no more asks: its pending ones close undecided, their owed rows resolve
    // and each member is told. Best-effort (logged): a missed close stays decidable, so it is never stranded.
    if (status === 'completed' || status === 'cancelled') {
        try {
            await closePendingAsks(org, { sessionIds: [sessionId] }, true);
        } catch (err) {
            log.warn('academy: closing a finished run\'s asks failed', { organizationId: org, sessionId, err });
        }
    }
    // The clock never reminds a cancelled run, so whoever holds a place on it is told here (best-effort, as the close is).
    if (status === 'cancelled') {
        try {
            await tellRunCancelled(org, { sessionId, actorUserId: userId });
        } catch (err) {
            log.warn('academy: telling a cancelled run\'s learners failed', { organizationId: org, sessionId, err });
        }
    }
}
export async function addSessionInstructor(organizationId: string, sessionId: string, targetUserId: number, actorUserId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'addSessionInstructor');
    await assertCanRunSession(org, sessionId, actorUserId, canManage);
    await assertTeacher(org, targetUserId, { sessionId });
    const { error } = await supabase.from('academy_session_instructors').insert({ session_id: sessionId, user_id: targetUserId, assigned_by: actorUserId });
    if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to add session instructor' });
    signalAcademy(org, { kind: 'run', sessionId });
}
export async function removeSessionInstructor(organizationId: string, sessionId: string, targetUserId: number, actorUserId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'removeSessionInstructor');
    await assertCanRunSession(org, sessionId, actorUserId, canManage);
    const { data, error } = await supabase.from('academy_session_instructors').delete().eq('session_id', sessionId).eq('user_id', targetUserId).select('user_id');
    handleSupabaseError({ error, message: 'Failed to remove session instructor' });
    // Not an instructor on this run (or removed in another tab): the ONE 404, nothing signalled.
    if (!Array.isArray(data) || data.length === 0) throw recordGoneDenial(org, { sessionId, targetUserId: auditId(targetUserId) });
    signalAcademy(org, { kind: 'run', sessionId });
}

// ════════════════════════════════════════════════════════════════════════════
// ENROLMENTS
// ════════════════════════════════════════════════════════════════════════════
async function sessionEnrollmentCount(sessionId: string): Promise<number> {
    const { count } = await supabase.from('academy_enrollments').select('id', { count: 'exact', head: true })
        .eq('session_id', sessionId).neq('status', 'withdrawn');
    return count ?? 0;
}

/**
 * Take one seat, atomically.
 *
 * The check-then-insert this replaces was a genuine race: two callers interleaving
 * between "count the enrolments" and "insert mine" both passed the capacity check and
 * both inserted, so a session with one seat left took two people.
 * UNIQUE(session_id, student_id) never helped — it stops the same student twice, not
 * two DIFFERENT students racing.
 *
 * academy_claim_seat does the whole thing behind a row lock on the SESSION, so
 * concurrent claimers serialise and each one counts a state that already includes
 * every claim before it. Contention is per-session, so unrelated enrolments never
 * queue behind each other.
 */
type SeatOutcome = 'claimed' | 'already' | 'full';

/**
 * Whether this database holds academy_claim_seat_keep, 033's claim whose rejoin keeps the record. A call with no run (the nil
 * id) answers -1 and writes nothing; a missing-function answer (PostgREST PGRST202, Postgres 42883) is "the paste has not
 * landed": 033's claim then runs as it did, and staff keep their refusal in words (anyKeptOnRejoin) rather than wipe a record.
 * Only a yes is remembered (a paste landing later takes effect with no restart); any other failure throws, never "not there"
 * (that would pick the wiping claim).
 */
let seatKeepFnHeld = false;
async function seatKeepsRecord(): Promise<boolean> {
    if (seatKeepFnHeld) return true;
    const NIL = '00000000-0000-0000-0000-000000000000';
    const { error } = await supabase.rpc('academy_claim_seat_keep', { p_org: NIL, p_session_id: NIL, p_student_id: 0, p_source: 'assigned', p_assigned_by: null });
    if (!error) { seatKeepFnHeld = true; return true; }
    if (error.code === 'PGRST202' || error.code === '42883') return false;
    handleSupabaseError({ error, message: 'Failed to enrol' });
    return false;
}

/**
 * A withdraw closed the owed rows of a recommended or signed-off learner (closeAwardsOwedBeforeWithdraw, resolveRecommended);
 * the keep claim then restores the row as it was, so what its state owes is owed again, through the same owe functions;
 * recommended and not certified, the certify row to the managers; certified, owed an award and not awarded, the award row. A
 * row still open is closed first (resolve is idempotent), so there is never a second one. Nothing owed for a learner with
 * nothing owed. The row is read org-scoped after the claim; a read that fails throws (the press refuses).
 */
async function oweAgainAfterKeptRejoin(organizationId: string, sessionId: string, studentId: number, actorUserId: number | null): Promise<void> {
    const { data, error } = await supabase.from('academy_enrollments').select('id, status, recommended_at, completed_at, awarded_at')
        .eq('organization_id', organizationId).eq('session_id', sessionId).eq('student_id', studentId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the run' });
    const row = data as { id: string; status: string; recommended_at: string | null; completed_at: string | null; awarded_at: string | null } | null;
    if (!row || row.status === 'withdrawn') return;
    const actor = actorUserId ?? studentId;
    if (row.completed_at === null && row.recommended_at !== null) {
        await resolveRecommended(organizationId, row.id, ACADEMY_CLOSED);
        await oweRecommendations(organizationId, { sessionId, enrollmentIds: [row.id], actorUserId: actor });
    } else if (row.completed_at !== null && row.awarded_at === null) {
        const session = await loadSessionInOrg(organizationId, sessionId);
        const course = await loadCourseInOrg(organizationId, session.courseId);
        if (course.certificationId === null) return;
        await resolveAwardOwedOf(organizationId, [row.id], ACADEMY_CLOSED);
        await oweAward(organizationId, { enrollmentId: row.id, sessionId, studentId, actorUserId: actor });
    }
}

async function claimSeat(
    organizationId: string, sessionId: string, studentId: number,
    source: 'self' | 'assigned', assignedBy: number | null, keepsRecord: boolean,
): Promise<SeatOutcome> {
    const { data, error } = await supabase.rpc(keepsRecord ? 'academy_claim_seat_keep' : 'academy_claim_seat', {
        p_org: organizationId,
        p_session_id: sessionId,
        p_student_id: studentId,
        p_source: source,
        p_assigned_by: assignedBy,
    });
    handleSupabaseError({ error, message: 'Failed to enrol' });
    switch (data) {
        case 1:
            // The keep claim restored a withdrawn row's record: what that record owes is owed again. Best effort: the place
            // is taken whatever happens here, so a failure is logged and the claim still answers true.
            if (keepsRecord) {
                try { await oweAgainAfterKeptRejoin(organizationId, sessionId, studentId, assignedBy); }
                catch (err) { log.warn('academy: what a kept record owes could not be owed again', { organizationId, sessionId, studentId, err }); }
            }
            return 'claimed';
        case 2: return 'already';
        case 0: return 'full';
        default:
            // -1 (or anything unexpected) means the session is not in this org. The
            // callers below have already asserted that, so reaching here is a
            // genuine anomaly rather than a user error — fail closed and loudly.
            throw new SecurityDenial('Session does not belong to this organisation.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, sessionId },
            });
    }
}

/** The same refusal to a learner re-enrolling themselves (no database 069 yet). */
const SELF_REJOIN_WORDS = 'You finished or were marked on this run before leaving it, and taking a place again would clear that, so it is closed to you for now.';

/** The same refusal on an ask, said to the instructor deciding it. */
const REJOIN_ASK_WORDS = 'This member finished or was marked on this run before being withdrawn. A place would clear that, so decline and point them to another run.';

/**
 * Whether ANY of these members was withdrawn from this run after finishing or being marked on it (a completion, a signature, an award, a
 * recommendation, or any verdict). 033's rejoin clears all of that, so while the database lacks 069's academy_claim_seat_keep
 * (seatKeepsRecord) staff never put them back: Add members and an approved ask refuse in words, nobody put on. With 069 this is not asked. A
 * yes or no, never a list: the verdict read is cut at one row per enrolment in the chunk, so the first marked enrolment (in id order) is
 * always seen, never every one. Their own self-enrol asks it too. Strict: a failed read throws. Verdicts have no org of their own; the
 * enrolment ids are this org's (read org-scoped first).
 */
async function anyKeptOnRejoin(organizationId: string, sessionId: string, studentIds: readonly number[]): Promise<boolean> {
    if (studentIds.length === 0) return false;
    const { data, error } = await supabase.from('academy_enrollments').select('id, student_id, completed_at, certified_by, awarded_at, recommended_at')
        .eq('organization_id', organizationId).eq('session_id', sessionId).eq('status', 'withdrawn').in('student_id', [...studentIds])
        .order('id', { ascending: true }).limit(studentIds.length);
    handleSupabaseError({ error, message: 'Failed to read the run' });
    const left = (data ?? []) as Array<{ id: string; student_id: number; completed_at: string | null; certified_by: number | null; awarded_at: string | null; recommended_at: string | null }>;
    if (left.some((e) => e.completed_at || e.certified_by != null || e.awarded_at || e.recommended_at)) return true;
    for (const chunk of chunksOf(left.map((e) => e.id))) {
        const { data: marks, error: marksError } = await supabase.from('academy_outcome_results').select('enrollment_id')
            .in('enrollment_id', chunk).order('enrollment_id', { ascending: true }).limit(1);
        handleSupabaseError({ error: marksError, message: 'Failed to read the run' });
        if ((marks ?? []).length > 0) return true;
    }
    return false;
}

/** Student self-enrols: course published + open, session accepting + not full. */
export async function selfEnroll(organizationId: string, sessionId: string, studentId: number): Promise<void> {
    const org = req(organizationId, 'selfEnroll');
    const session = await loadSessionInOrg(org, sessionId);
    const course = await loadCourseInOrg(org, session.courseId);
    if (course.status !== 'published' || course.access !== 'open') throw new SecurityDenial('This course is not open for self-enrolment.', { auditEvent: 'authz.permission_denied', fields: { organizationId: org, sessionId } });
    if (!session.enrollmentOpen || session.status === 'completed' || session.status === 'cancelled') throw new Error('This session is not accepting enrolments.');
    // Capacity is enforced INSIDE the claim, under the session lock — checking it out
    // here as well would just be a friendlier-failing duplicate of a race.
    // Without 069 a learner's own re-enrol onto a run they finished or were marked on would run 033's wiping claim: refused in
    // plain words as staff are (another run is open to them), so no path wipes a record in either order of paste and deploy.
    const keepsRecord = await seatKeepsRecord();
    if (!keepsRecord && await anyKeptOnRejoin(org, sessionId, [studentId])) throw academyRefusal(org, 'REJOIN_KEEPS_RECORD', { sessionId }, SELF_REJOIN_WORDS);
    const outcome = await claimSeat(org, sessionId, studentId, 'self', null, keepsRecord);
    // Full: no place, so an ask of theirs to join this run stays for an instructor to decide.
    if (outcome === 'full') throw academyRefusal(org, 'RUN_FULL', { sessionId }, 'This run is full.');
    if (outcome === 'claimed') signalAcademy(org, { kind: 'run', sessionId });
    // On the run now (taken, or held already): an ask of theirs to join it is settled as given (approved by them, its
    // owed rows resolved), never left for a Decline to tell a learner on the run "declined". Nobody is told.
    const settled = await approveAsksOnRun(org, sessionId, [studentId], studentId);
    if (outcome === 'already') {
        if (settled > 0) signalAcademy(org, { kind: 'run', sessionId });
        throw new Error('You are already enrolled in this session.');
    }
    // No notice. The member took the seat themselves, and the actor is never told of their own act.
}

/**
 * Every id must be an in-org member who is NOT a Client. One query, not N.
 *
 * Extracted from assignStudents so the enrolment-request approval path can reuse it
 * verbatim rather than reimplementing it. The two must not drift: a second copy of
 * this check is a second place for the Client boundary to be got wrong.
 *
 * CLIENTS ARE NOT STUDENTS. The Academy is the org's internal training programme and
 * the server refuses a Client every academy read and write (CLIENT_DENIED_NAMESPACES /
 * SUBSET_DENIED_TO_CLIENTS), so an enrolment on a client account names someone who can
 * never open it — and the enrolment notification would push them the course title,
 * which is exactly the academy data they are not entitled to. Refuse rather than create
 * a row nobody can act on.
 *
 * The discriminator is the SYSTEM CLIENT ROLE ID, matching isClientCaller
 * (lib/db/common.ts) — the same answer every other Client gate in the app uses. It
 * previously used inferUserRoleTier over the target's permissions, which disagreed in
 * BOTH directions: a permissionless custom role ("Applicant", "Trial Recruit") falls
 * through to the Client tier and was refused enrolment it should have got, while a
 * Client role an org had granted a tier-bearing permission to would have passed. Tier
 * is not the Client boundary anywhere else and must not be here.
 */
async function assertEnrollableStudents(organizationId: string, sessionId: string, ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    // role_id rides along for the Client check rather than costing a second round
    // trip; callers cap `ids` before getting here.
    // A departed member (deleted_at set) is no member here: never put back on a run or enrolled.
    const { data: members, error } = await supabase.from('users')
        .select('id, role_id')
        .eq('organization_id', organizationId).is('deleted_at', null).in('id', ids)
        .order('id', { ascending: true }).limit(MAX_ASSIGN);
    // A read that failed is "could not tell", never "nobody here" (that would read every id as foreign).
    if (error) throw academyRefusal(organizationId, 'ENROL_CHECK_UNAVAILABLE', { sessionId });
    const inOrg = new Set((members || []).map(m => m.id));
    const invalid = ids.find(id => !inOrg.has(id));
    if (invalid !== undefined) {
        throw new SecurityDenial('Student does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: invalid } });
    }
    const sysRoles = await getSystemRoles(organizationId).catch(() => null);
    const clientRoleId = sysRoles?.client?.id;
    // FAIL CLOSED. A Client role that cannot be placed used to return here ("nothing to refuse"), enrolling a Client
    // and telling them the course; it refuses now (503, in words), and nobody is enrolled.
    if (typeof clientRoleId !== 'number' || !Number.isSafeInteger(clientRoleId)) {
        throw academyRefusal(organizationId, 'ENROL_CHECK_UNAVAILABLE', { sessionId });
    }
    const clientId = (members || []).find(m => m.role_id === clientRoleId)?.id;
    if (clientId !== undefined) {
        throw new SecurityDenial('Clients cannot be enrolled in Academy courses.', {
            auditEvent: 'authz.permission_denied',
            fields: { organizationId, sessionId, userId: clientId },
        });
    }
}

/** Instructor/admin batch-assigns students into a session. */
export async function assignStudents(organizationId: string, sessionId: string, studentIds: number[], actorUserId: number, canManage: boolean): Promise<number> {
    const org = req(organizationId, 'assignStudents');
    const session = await assertCanRunSession(org, sessionId, actorUserId, canManage);
    // A run that was cancelled or has finished takes nobody (the screen offers Add members only while it takes people;
    // a crafted call or a stale Records intake is refused here, nobody put on or told).
    if (session.status === 'cancelled') throw academyRefusal(org, 'RUN_CANCELLED', { sessionId });
    if (session.status === 'completed') throw academyRefusal(org, 'RUN_FINISHED', { sessionId });
    const ids = [...new Set(studentIds)].filter((n): n is number => typeof n === 'number').slice(0, MAX_ASSIGN);
    if (ids.length === 0) return 0;
    // Batched BOLA guard: every id must belong to the org (one query, not N).
    // The role embed rides along for the CLIENT-TIER guard below rather than
    // costing a second round trip; ids are capped at 200 above.
    await assertEnrollableStudents(org, sessionId, ids);
    // With 069 a rejoin keeps the record.
    const keepsRecord = await seatKeepsRecord();
    if (!keepsRecord && await anyKeptOnRejoin(org, sessionId, ids)) throw academyRefusal(org, 'REJOIN_KEEPS_RECORD', { sessionId });
    // Skip students already on the run so we claim once and notify only the newcomers. A read that failed is "could not
    // tell", never "nobody is on it" (that would count every id sent as added).
    const { data: existing, error: existingError } = await supabase.from('academy_enrollments').select('student_id, status')
        .eq('organization_id', org).eq('session_id', sessionId).in('student_id', ids);
    handleSupabaseError({ error: existingError, message: 'Failed to read the run' });
    const live = new Set((existing || []).filter(e => e.status !== 'withdrawn').map(e => e.student_id));
    // Everyone not on the run takes a seat through the seat claim, one at a time under the run's lock, as every other seat
    // taker does: the run's capacity holds against all of them, and a delivery change waits for them. A newcomer's row
    // is written by the claim; a learner withdrawn from this run is put back (033's rejoin: their lesson ticks kept,
    // everything about the run they left cleared), never counted as on it. 'already' is a racing press or a self-enrol
    // that took the place first: on the run, never counted or told. 'full' is refused below.
    const added: number[] = [];
    const onRun: number[] = ids.filter(id => live.has(id));
    const full = new Set<number>();
    let failed: { error: unknown } | null = null;
    try {
        for (const sid of ids.filter(id => !live.has(id))) {
            const outcome = await claimSeat(org, sessionId, sid, 'assigned', actorUserId, keepsRecord);
            if (outcome === 'claimed') added.push(sid);
            else if (outcome === 'full') full.add(sid);
            else onRun.push(sid);
        }
    } catch (error) {
        // A claim that failed part way: whoever this press already put on is still told and has their ask settled
        // below, and the failure refuses after; a second press finds them on the run and tells them nothing twice.
        failed = { error };
    }
    if (added.length > 0) signalAcademy(org, { kind: 'run', sessionId });
    // Subject: the session (about_me: each newcomer's own enrolment). One spine call for every newcomer, the actor
    // left out (never told of their own act).
    if (added.length > 0) await tellEnrolled(org, added.filter(id => id !== actorUserId), sessionId);
    // Everyone on the run now, bar those it was too full to take: an ask of theirs to join it is settled (approved, its
    // owed rows resolved), never left for a Decline to tell a learner on the run "declined". After the tell, so a failed
    // close refuses with everyone told, and a second press settles it.
    const settled = await approveAsksOnRun(org, sessionId, [...onRun, ...added], actorUserId);
    if (added.length === 0 && settled > 0) signalAcademy(org, { kind: 'run', sessionId });
    if (failed) throw failed.error;
    // Nobody put on because the run is full: refused in words, never "already on the run".
    if (added.length === 0 && full.size > 0) throw academyRefusal(org, 'RUN_FULL', { sessionId });
    return added.length;
}

// ════════════════════════════════════════════════════════════════════════════
// ENROLMENT REQUESTS (self-nomination)
// ════════════════════════════════════════════════════════════════════════════
// These new-table reads must tolerate a not-yet-migrated relation or an org whose
// migration has not run yet 500s the whole subset instead of degrading to empty.

const REQUEST_COLS = 'id, organization_id, session_id, student_id, status, message, decided_by, decision_reason, decided_at, created_at';
const MAX_REQUEST_MESSAGE = 500;

const sanitizeRequestText = (raw: unknown, cap: number): string | null => {
    const t = typeof raw === 'string' ? raw.trim() : '';
    return t ? t.slice(0, cap) : null;
};

interface RequestGuard { id: string; sessionId: string; studentId: number; status: string; }
async function loadRequestInOrg(organizationId: string, requestId: string): Promise<RequestGuard> {
    const { data, error } = await supabase.from('academy_enrollment_requests')
        .select('id, organization_id, session_id, student_id, status')
        .eq('id', requestId).eq('organization_id', organizationId).maybeSingle();
    if (error && !isMissingRelationError(error)) handleSupabaseError({ error, message: 'Failed to load the request' });
    if (!data) throw new SecurityDenial('Request does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId } });
    return { id: data.id, sessionId: data.session_id, studentId: data.student_id, status: data.status };
}

/**
 * A member asks for a place. Deliberately does NOT check capacity: a request is a
 * waitlist entry, and refusing to let someone ask because a session is currently full
 * is exactly the dead end this feature exists to remove. Capacity is re-checked at
 * approval, where it actually matters.
 */
export async function requestEnrollment(organizationId: string, sessionId: string, studentId: number, message?: string | null): Promise<void> {
    const org = req(organizationId, 'requestEnrollment');
    const session = await loadSessionInOrg(org, sessionId);
    const course = await loadCourseInOrg(org, session.courseId);
    if (course.status !== 'published') throw new SecurityDenial('This course is not available.', { auditEvent: 'authz.permission_denied', fields: { organizationId: org, sessionId } });
    // An implicit session is a self-paced course's enrolment pool. Asking for a place
    // on an OPEN one is pointless — the member can just start it. But a GATED
    // self-paced course is assignment-only, and refusing the request outright left it
    // as the one course shape nobody could ask about at all.
    if (session.isImplicit && course.access === 'open') {
        throw new Error('This course is self-paced and open. You can start it from the catalogue whenever you like.');
    }
    if (session.status === 'completed' || session.status === 'cancelled') throw new Error('That session has already finished.');

    // Already on it? Then there is nothing to ask for.
    const { data: existing } = await supabase.from('academy_enrollments')
        .select('id, status').eq('organization_id', org).eq('session_id', sessionId).eq('student_id', studentId).maybeSingle();
    if (existing && existing.status !== 'withdrawn') throw new Error('You are already enrolled in this session.');

    const { data: asked, error } = await supabase.from('academy_enrollment_requests').insert({
        organization_id: org,
        session_id: sessionId,
        student_id: studentId,
        status: 'pending',
        message: sanitizeRequestText(message, MAX_REQUEST_MESSAGE),
    }).select('id').single();
    // The partial unique index (pending only) is the real duplicate guard.
    if (error && error.code === '23505') throw new Error('You have already asked for a place on this session.');
    handleSupabaseError({ error, message: 'Failed to request a place' });
    if (!asked) throw new Error('Failed to request a place');
    signalAcademy(org, { kind: 'run', sessionId });

    // The ask is OWED work (subject the request) to the run's and the course's instructors, or the Learning Managers
    // when it has none; every path that ends an ask resolves it (lib/db/academy/notices.ts). Body generic: who asked,
    // and their message, are behind the gated queue.
    await oweAsk(org, { requestId: (asked as { id: string }).id, sessionId, studentId });
}

/** The member changes their mind, or staff clear a stale ask. */
export async function withdrawEnrollmentRequest(organizationId: string, requestId: string, actorUserId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'withdrawEnrollmentRequest');
    const request = await loadRequestInOrg(org, requestId);
    if (request.studentId !== actorUserId) {
        // Not yours ⇒ you must be able to run the session it targets.
        await assertCanRunSession(org, request.sessionId, actorUserId, canManage);
    }
    if (request.status !== 'pending') throw new Error('That request has already been decided.');
    // Claim-first on `pending`: a decision racing the withdrawal wins or loses whole, so one of them settles the ask.
    const { data: withdrawn, error } = await supabase.from('academy_enrollment_requests')
        .update({ status: 'withdrawn', decided_at: new Date().toISOString() })
        .eq('id', requestId).eq('organization_id', org).eq('status', 'pending')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw the request' });
    if (((withdrawn ?? []) as unknown[]).length === 0) throw new Error('That request has already been decided.');
    signalAcademy(org, { kind: 'run', sessionId: request.sessionId });
    // Nobody owes a decision on a withdrawn ask. Withdrawn by staff, the member hears it was closed.
    await resolveAsk(org, requestId, { by: 'system', reason: 'withdrawn' });
    if (request.studentId !== actorUserId) {
        await tellAskClosed(org, { id: requestId, session_id: request.sessionId, student_id: request.studentId });
    }
}

/**
 * An instructor or Learning Manager decides.
 *
 * Approval reuses the SAME two pieces the batch-assign path uses —
 * assertEnrollableStudents for the in-org + Client-tier boundary, and claimSeat for
 * the enrolment itself — so neither check can drift between the two routes into a
 * roster.
 *
 * Capacity is now decided INSIDE the session lock, so two approvers acting on two
 * different requests for the last seat can no longer both succeed — the second one
 * gets 'full' and is told so.
 */
export async function decideEnrollmentRequest(
    organizationId: string, requestId: string, approve: boolean,
    actorUserId: number, canManage: boolean, reason?: string | null,
): Promise<void> {
    const org = req(organizationId, 'decideEnrollmentRequest');
    const request = await loadRequestInOrg(org, requestId);
    const session = await assertCanRunSession(org, request.sessionId, actorUserId, canManage);
    if (request.status !== 'pending') throw new Error('That request has already been decided.');
    // A decline needs a reason, 1 to 500 characters, never cut. The member reads it in the app in the instructor's
    // words; it is never in a notice or a push (tellAskDecided).
    let declineReason: string | null = null;
    if (!approve) {
        const said = typeof reason === 'string' ? reason.trim() : '';
        if (!said) throw academyRefusal(org, 'DECLINE_NEEDS_REASON', { requestId });
        if ([...said].length > MAX_REQUEST_MESSAGE) throw academyRefusal(org, 'REASON_TOO_LONG', { requestId });
        declineReason = said;
    }

    if (approve) {
        if (session.status === 'completed' || session.status === 'cancelled') throw new Error('That session has already finished.');
        await assertEnrollableStudents(org, request.sessionId, [request.studentId]);
        const keepsRecord = await seatKeepsRecord();
        if (!keepsRecord && await anyKeptOnRejoin(org, request.sessionId, [request.studentId])) throw academyRefusal(org, 'REJOIN_KEEPS_RECORD', { requestId }, REJOIN_ASK_WORDS);
        const outcome = await claimSeat(org, request.sessionId, request.studentId, 'assigned', actorUserId, keepsRecord);
        if (outcome === 'full') throw academyRefusal(org, 'RUN_FULL', { requestId });
        // 'already' is not an error here: the member got in by another route while the
        // request sat in the queue. Fall through and close the request as approved.
        // (No `academy_enrolled` beside the decision: "You have a place" below says it once.)
    }

    // Claim-first on `pending`: two deciders, or a decision racing a withdrawal, settle the ask once.
    const { data: decided, error } = await supabase.from('academy_enrollment_requests').update({
        status: approve ? 'approved' : 'denied',
        decided_by: actorUserId,
        decision_reason: approve ? sanitizeRequestText(reason, MAX_REQUEST_MESSAGE) : declineReason,
        decided_at: new Date().toISOString(),
    }).eq('id', requestId).eq('organization_id', org).eq('status', 'pending').select('id');
    handleSupabaseError({ error, message: 'Failed to record the decision' });
    if (((decided ?? []) as unknown[]).length === 0) throw new Error('That request has already been decided.');
    signalAcademy(org, { kind: 'run', sessionId: request.sessionId });

    // The decision is the owed work done, for every instructor told (by the decider).
    await resolveAsk(org, requestId, { by: 'user', userId: actorUserId });
    // Tell the member either way (a silent "no" is the thing this feature fixed); never the reason.
    await tellAskDecided(org, { requestId, sessionId: request.sessionId, studentId: request.studentId, approved: approve });
}

/** Pending requests across the org — the staff queue. Gated academy:instruct; the db
 *  layer does NOT narrow further here because a bare instructor needs to see what is
 *  waiting before they can act, and deciding is separately re-gated per session. */
export async function listEnrollmentRequests(organizationId: string): Promise<AcademyEnrollmentRequest[]> {
    const org = req(organizationId, 'listEnrollmentRequests');
    const { data, error } = await supabase.from('academy_enrollment_requests').select(REQUEST_COLS)
        .eq('organization_id', org).eq('status', 'pending')
        .order('created_at', { ascending: true }).limit(MAX_LIST);
    if (error && isMissingRelationError(error)) return [];
    handleSupabaseError({ error, message: 'Failed to load enrolment requests' });
    const rows = (data || []).map(toAcademyEnrollmentRequest);
    if (rows.length === 0) return [];
    await attachRequestContext(org, rows);
    return rows;
}

/** The caller's own requests, for "you asked, here is where it got to". */
export async function getMyEnrollmentRequests(organizationId: string, userId: number): Promise<AcademyEnrollmentRequest[]> {
    const org = req(organizationId, 'getMyEnrollmentRequests');
    const { data, error } = await supabase.from('academy_enrollment_requests').select(REQUEST_COLS)
        .eq('organization_id', org).eq('student_id', userId)
        .in('status', ['pending', 'denied'])
        .order('created_at', { ascending: false }).limit(MAX_LIST);
    if (error && isMissingRelationError(error)) return [];
    handleSupabaseError({ error, message: 'Failed to load your requests' });
    const rows = (data || []).map(toAcademyEnrollmentRequest);
    if (rows.length === 0) return [];
    await attachRequestContext(org, rows);
    return rows;
}

/** Session/course titles + student and decider names, in two batched reads. */
async function attachRequestContext(organizationId: string, rows: AcademyEnrollmentRequest[]): Promise<void> {
    const sessionIds = [...new Set(rows.map(r => r.sessionId))];
    const { data: sessions } = await supabase.from('academy_sessions')
        .select('id, title, course_id, starts_at').eq('organization_id', organizationId).in('id', sessionIds).limit(MAX_AGG);
    const sessionMap = new Map((sessions || []).map(s => [s.id, s]));
    const courseIds = [...new Set((sessions || []).map(s => s.course_id))];
    const courseTitle = new Map<string, string>();
    if (courseIds.length > 0) {
        const { data: courses } = await supabase.from('academy_courses')
            .select('id, title').eq('organization_id', organizationId).in('id', courseIds).limit(MAX_AGG);
        for (const c of courses || []) courseTitle.set(c.id, c.title);
    }
    const refs = await fetchUserRefs([...rows.map(r => r.studentId), ...rows.map(r => r.decidedBy)]);
    for (const r of rows) {
        const s = sessionMap.get(r.sessionId);
        r.sessionTitle = s?.title ?? null;
        r.startsAt = s?.starts_at ?? null;
        r.courseTitle = s ? (courseTitle.get(s.course_id) ?? null) : null;
        r.student = refs.get(r.studentId) ?? null;
        r.decidedByName = r.decidedBy != null ? (refs.get(r.decidedBy)?.name ?? null) : null;
    }
}

/** Student self-withdraws, or an instructor/admin removes them. */
export async function withdrawEnrollment(organizationId: string, enrollmentId: string, actorUserId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'withdrawEnrollment');
    const enr = await loadEnrollmentInOrg(org, enrollmentId);
    const isSelf = enr.studentId === actorUserId;
    if (!isSelf) {
        // Non-self withdrawal requires instructor/admin authority over the session.
        await assertCanRunSession(org, enr.sessionId, actorUserId, canManage);
    }
    // An award owed on it closes BEFORE the flip, whatever the status read (none open matches nothing), while every
    // finder still reads it (they read `completed` only); one that would not close refuses, nothing changed.
    await closeAwardsOwedBeforeWithdraw(org, [enrollmentId], { enrollmentId });
    const { error } = await supabase.from('academy_enrollments').update({ status: 'withdrawn' }).eq('id', enrollmentId).eq('organization_id', org);
    handleSupabaseError({ error, message: 'Failed to withdraw enrolment' });
    signalAcademy(org, { kind: 'enrolment', enrollmentId, sessionId: enr.sessionId });
    // Nobody can certify a withdrawn enrolment, so a recommendation row for it is
    // obsolete — by the system, with the reason the centre prints ("was withdrawn").
    await resolveRecommended(org, enrollmentId, WITHDRAWN);
    // And again after the flip, whatever the status read: a certify that completed it after that read, or its owed row
    // landing after the close, is resolved here (oweAward reads the enrolment again after its own write, so between the
    // two one sees the other). Best-effort: the close above already refused a failure.
    await resolveAwardOwedOf(org, [enrollmentId], WITHDRAWN);
}

// ── Lesson progress (self-paced; student-markable, instructor-overridable) ────
export async function markLesson(organizationId: string, enrollmentId: string, lessonId: number, completed: boolean, actorUserId: number, canManage: boolean): Promise<void> {
    const org = req(organizationId, 'markLesson');
    const enr = await loadEnrollmentInOrg(org, enrollmentId);
    const { courseId } = await lessonCourseInOrg(org, lessonId);
    // The lesson must belong to the enrolment's session's course.
    const session = await loadSessionInOrg(org, enr.sessionId);
    if (session.courseId !== courseId) throw new SecurityDenial('Lesson does not belong to this enrolment.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, enrollmentId, lessonId } });
    const isSelf = enr.studentId === actorUserId;
    if (!isSelf && !canManage && !(await isSessionInstructor(enr.sessionId, actorUserId)) && !(await isCourseInstructor(courseId, actorUserId))) {
        throw new SecurityDenial('Not authorised to mark this lesson.', { auditEvent: 'authz.permission_denied', fields: { organizationId: org, enrollmentId, lessonId } });
    }
    if (completed) {
        const { error } = await supabase.from('academy_lesson_progress').insert({ enrollment_id: enrollmentId, lesson_id: lessonId, completed_by: actorUserId });
        if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to mark lesson' });
        if (enr.status === 'enrolled') await supabase.from('academy_enrollments').update({ status: 'in_progress' }).eq('id', enrollmentId).eq('organization_id', org);
    } else {
        const { error } = await supabase.from('academy_lesson_progress').delete().eq('enrollment_id', enrollmentId).eq('lesson_id', lessonId);
        handleSupabaseError({ error, message: 'Failed to unmark lesson' });
    }
    signalAcademy(org, { kind: 'enrolment', enrollmentId, sessionId: enr.sessionId });
}

// ── Competency assessment: lib/db/academy/verdicts.ts (notes, the column, Clear), re-exported above ───

// ── Sign-off: lib/db/academy/verdicts.ts (certify with or without the award, the bulk certify, award_completed), re-exported above ───

// ════════════════════════════════════════════════════════════════════════════
// READS
// ════════════════════════════════════════════════════════════════════════════

async function attachCourseInstructors(courses: AcademyCourse[]): Promise<void> {
    if (courses.length === 0) return;
    const { data } = await supabase.from('academy_course_instructors').select('course_id, user_id').in('course_id', courses.map(c => c.id)).limit(MAX_AGG);
    const rows = data || [];
    const refs = await fetchUserRefs(rows.map(r => r.user_id));
    const byCourse = new Map<string, AcademyUserRef[]>();
    for (const r of rows) {
        const ref = refs.get(r.user_id);
        if (!ref) continue;
        const arr = byCourse.get(r.course_id) || [];
        arr.push(ref);
        byCourse.set(r.course_id, arr);
    }
    for (const c of courses) c.instructors = byCourse.get(c.id) || [];
}

/** Certify queue: enrolments recommended for certification but not yet completed,
 *  across every session in the org, newest recommendation last. Gated academy:manage. */
export async function listRecommendedEnrollments(organizationId: string): Promise<AcademyEnrollment[]> {
    const org = req(organizationId, 'listRecommendedEnrollments');
    const { data: enrRows, error } = await supabase.from('academy_enrollments').select(ENROLLMENT_COLS)
        .eq('organization_id', org)
        .not('recommended_at', 'is', null)
        .in('status', ['enrolled', 'in_progress'])
        .order('recommended_at', { ascending: true })
        .limit(MAX_LIST);
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load certify queue' });
    const enrollments = (enrRows || []).map(toAcademyEnrollment);
    if (enrollments.length === 0) return [];
    await attachEnrollmentContext(org, enrollments);
    const studentRefs = await fetchUserRefs(enrollments.map(e => e.studentId));
    for (const e of enrollments) e.student = studentRefs.get(e.studentId) ?? null;
    return enrollments;
}

/** Reporting (academy:manage): every member holding a given certification, with
 *  award date + awarding user, newest award first. `certificationId` is BOLA-
 *  asserted in-org — `user_certifications` carries no organization_id of its own,
 *  so the in-org cert assertion IS the tenant boundary (a member can only ever be
 *  awarded an in-org cert). All returned holder fields are roster-safe; capped. */
export async function reportCertificationHolders(organizationId: string, certificationId: number): Promise<AcademyCertHoldersReport> {
    const org = req(organizationId, 'reportCertificationHolders');
    if (typeof certificationId !== 'number' || !Number.isFinite(certificationId)) {
        throw new Error('reportCertificationHolders: certificationId is required');
    }
    // BOLA/tenant boundary: the certification must belong to the caller's org.
    const { data: cert, error: cErr } = await supabase.from('certifications')
        .select('id, name, icon, image_url').eq('id', certificationId).eq('organization_id', org).maybeSingle();
    // Migration-lag (table absent) is an empty report, NOT a cross-org denial —
    // only a successful query returning no row is a genuine authz miss.
    if (cErr && cErr.code === '42P01') return { certification: { id: certificationId, name: '', icon: null, imageUrl: null }, holders: [] };
    if (cErr) handleSupabaseError({ error: cErr, message: 'Failed to load certification' });
    if (!cert) throw new SecurityDenial('Certification does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, certId: certificationId } });
    const certification = { id: cert.id, name: cert.name, icon: cert.icon ?? null, imageUrl: cert.image_url ?? null };

    const { data: rows, error } = await supabase.from('user_certifications')
        .select('user_id, awarded_at, awarded_by')
        .eq('certification_id', certificationId)
        .order('awarded_at', { ascending: false })
        .limit(MAX_AGG);
    if (error && error.code === '42P01') return { certification, holders: [] };
    handleSupabaseError({ error, message: 'Failed to load certification holders' });
    const list = rows || [];
    if (list.length === 0) return { certification, holders: [] };

    // Hydrate holder + awarder names in one batch (all in-org; roster-safe fields).
    const refs = await fetchUserRefs([...list.map(r => r.user_id), ...list.map(r => r.awarded_by)]);
    const holders: AcademyCertHolder[] = list.map(r => {
        const who = refs.get(r.user_id);
        const by = r.awarded_by != null ? refs.get(r.awarded_by) : undefined;
        return {
            userId: r.user_id,
            name: who?.name ?? '',
            avatarUrl: who?.avatarUrl ?? '',
            rsiHandle: who?.rsiHandle ?? '',
            awardedAt: r.awarded_at ?? null,
            awardedByName: by?.name ?? null,
        };
    });
    return { certification, holders };
}

/**
 * Upcoming sessions a MEMBER may see: runs of PUBLISHED courses that have not
 * finished. Rides the existing academy_my subset rather than adding a new one — that
 * subset is already permission-gated (academy:view), feature-gated and Client-denied,
 * and a new `?subset=` target would need all three wired again.
 *
 * WHY GATED COURSES ARE INCLUDED: getCatalogCourse already returns a gated course's
 * sessions to any member, one course at a time, and the whole point of the coming
 * self-nomination flow is that a member can ask for a place on a course they were not
 * assigned. Hiding the dates would leave them asking blind. `enrollmentOpen` and the
 * course's access mode ride along so the UI can say what they can actually DO.
 *
 * Explicit columns, ordered, capped (Rules 1 and 3).
 */
export async function getMyAcademySchedule(organizationId: string, userId: number): Promise<AcademySession[]> {
    const org = req(organizationId, 'getMyAcademySchedule');
    const { data: courseRows, error: cErr } = await supabase.from('academy_courses')
        .select('id, title, access, delivery').eq('organization_id', org).eq('status', 'published').limit(MAX_LIST);
    if (cErr && cErr.code === '42P01') return [];
    handleSupabaseError({ error: cErr, message: 'Failed to load the schedule' });
    const courses = new Map((courseRows || []).map(c => [c.id, c]));
    if (courses.size === 0) return [];

    // Cohorts only: an implicit self-paced pool has no date and belongs on no schedule.
    // (A gated self-paced course is asked about from the CATALOGUE instead, where it
    // is visible without needing a date.)
    // A short grace window keeps a session that started this morning visible.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: sessRows, error: sErr } = await supabase.from('academy_sessions').select(SESSION_COLS)
        .eq('organization_id', org)
        .eq('is_implicit', false)
        .in('status', ['scheduled', 'in_progress'])
        .not('starts_at', 'is', null)
        .gte('starts_at', since)
        .in('course_id', [...courses.keys()])
        .order('starts_at', { ascending: true })
        .limit(MAX_LIST);
    if (sErr && sErr.code === '42P01') return [];
    handleSupabaseError({ error: sErr, message: 'Failed to load the schedule' });

    const sessions = (sessRows || []).map(toAcademySession);
    if (sessions.length === 0) return [];
    for (const s of sessions) s.courseTitle = courses.get(s.courseId)?.title ?? null;

    // Seat counts, and which of these the viewer is already on.
    const ids = sessions.map(s => s.id);
    const [{ data: counts }, { data: mine }] = await Promise.all([
        supabase.from('academy_enrollments').select('session_id, status').in('session_id', ids).limit(MAX_AGG),
        supabase.from('academy_enrollments').select('session_id, status')
            .eq('organization_id', org).eq('student_id', userId).in('session_id', ids).limit(MAX_LIST),
    ]);
    const seat = new Map<string, number>();
    for (const e of counts || []) if (e.status !== 'withdrawn') seat.set(e.session_id, (seat.get(e.session_id) || 0) + 1);
    const enrolled = new Set((mine || []).filter(e => e.status !== 'withdrawn').map(e => e.session_id));
    for (const s of sessions) {
        s.enrollmentCount = seat.get(s.id) || 0;
        s.viewerEnrolled = enrolled.has(s.id);
        s.courseAccess = (courses.get(s.courseId)?.access as 'open' | 'gated') ?? 'gated';
    }
    return sessions;
}

// ════════════════════════════════════════════════════════════════════════════
// REPORTING (academy:manage)
// ════════════════════════════════════════════════════════════════════════════

/** Everyone who completed a course in a recent window. `completed_at` and
 *  `certified_by` are written on every certification and were read back by nothing. */
export async function reportCompletions(
    organizationId: string,
    opts?: { sinceDays?: number; limit?: number },
): Promise<AcademyCompletionRow[]> {
    const org = req(organizationId, 'reportCompletions');
    // Caller-supplied paging is clamped server-side with a hard default.
    const sinceDays = Math.min(Math.max(Math.floor(opts?.sinceDays ?? 90), 1), 730);
    const limit = Math.min(Math.max(Math.floor(opts?.limit ?? 200), 1), MAX_LIST);
    const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();

    const { data, error } = await supabase.from('academy_enrollments').select(ENROLLMENT_COLS)
        .eq('organization_id', org).eq('status', 'completed')
        .not('completed_at', 'is', null).gte('completed_at', since)
        .order('completed_at', { ascending: false }).limit(limit);
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load completions' });
    const enrollments = (data || []).map(toAcademyEnrollment);
    if (enrollments.length === 0) return [];

    await attachEnrollmentContext(org, enrollments);
    const refs = await fetchUserRefs([
        ...enrollments.map(e => e.studentId),
        ...enrollments.map(e => e.certifiedBy),
    ]);
    return enrollments.map(e => ({
        enrollmentId: e.id,
        studentId: e.studentId,
        studentName: refs.get(e.studentId)?.name ?? '',
        rsiHandle: refs.get(e.studentId)?.rsiHandle ?? '',
        courseTitle: e.courseTitle ?? '',
        sessionTitle: e.sessionTitle ?? '',
        completedAt: e.completedAt,
        certifiedByName: e.certifiedBy != null ? (refs.get(e.certifiedBy)?.name ?? null) : null,
    }));
}

/** Per-course rollup: which courses are actually being used, and which are stuck at
 *  sign-off. One capped fact scan aggregated in JS rather than N per-course counts. */
export async function reportCourseActivity(organizationId: string): Promise<AcademyCourseActivityReport> {
    const org = req(organizationId, 'reportCourseActivity');
    const { data: courseRows, error: cErr } = await supabase.from('academy_courses')
        .select('id, title, status, delivery').eq('organization_id', org)
        .order('title', { ascending: true }).limit(MAX_LIST);
    if (cErr && cErr.code === '42P01') return { courses: [], totalEnrollments: 0, truncated: false };
    handleSupabaseError({ error: cErr, message: 'Failed to load course activity' });
    const courses = courseRows || [];
    if (courses.length === 0) return { courses: [], totalEnrollments: 0, truncated: false };

    const { data: sessionRows } = await supabase.from('academy_sessions')
        .select('id, course_id, is_implicit').eq('organization_id', org).limit(MAX_AGG);
    const sessions = sessionRows || [];
    const courseOfSession = new Map(sessions.map(s => [s.id, s.course_id]));

    // Minimal projection: only the columns actually aggregated.
    const { data: enrRows } = await supabase.from('academy_enrollments')
        .select('session_id, status, recommended_at')
        .eq('organization_id', org).order('id', { ascending: true }).limit(MAX_AGG);
    const enrolments = enrRows || [];
    // A truncated scan makes every number below a FLOOR, not a total. Say so rather
    // than presenting a capped count as the answer.
    const truncated = enrolments.length >= MAX_AGG;

    const blank = () => ({ sessions: 0, enrolled: 0, inProgress: 0, completed: 0, awaitingCertification: 0 });
    const acc = new Map(courses.map(c => [c.id, blank()]));
    for (const s of sessions) {
        if (s.is_implicit) continue; // an implicit pool is not a scheduled session
        const a = acc.get(s.course_id);
        if (a) a.sessions += 1;
    }
    for (const e of enrolments) {
        const courseId = courseOfSession.get(e.session_id);
        const a = courseId ? acc.get(courseId) : undefined;
        if (!a) continue;
        if (e.status === 'enrolled') a.enrolled += 1;
        else if (e.status === 'in_progress') a.inProgress += 1;
        else if (e.status === 'completed') a.completed += 1;
        // Same predicate as listRecommendedEnrollments, so this number reconciles
        // with the Sign-off queue rather than quietly disagreeing with it.
        if (e.recommended_at && (e.status === 'enrolled' || e.status === 'in_progress')) a.awaitingCertification += 1;
    }

    return {
        courses: courses.map(c => ({
            courseId: c.id,
            courseTitle: c.title,
            status: c.status as AcademyCourseStatus,
            delivery: (c.delivery as AcademyCourseDelivery) || 'cohort',
            ...(acc.get(c.id) ?? blank()),
        })),
        totalEnrollments: enrolments.length,
        truncated,
    };
}

/** One member's full training record. The ONLY report taking a client-supplied target
 *  identity, so `targetUserId` is BOLA-asserted in-org before a single row is read. */
export async function reportMemberTranscript(organizationId: string, targetUserId: number): Promise<AcademyTranscript> {
    const org = req(organizationId, 'reportMemberTranscript');
    if (typeof targetUserId !== 'number' || !Number.isInteger(targetUserId)) {
        throw new Error('reportMemberTranscript: targetUserId is required');
    }
    await assertUserInOrg(org, targetUserId, 'Member');

    const refs = await fetchUserRefs([targetUserId]);
    const member = refs.get(targetUserId) ?? { id: targetUserId, name: '', avatarUrl: '', rsiHandle: '' };

    const { data: enrRows, error } = await supabase.from('academy_enrollments').select(ENROLLMENT_COLS)
        .eq('organization_id', org).eq('student_id', targetUserId)
        .order('enrolled_at', { ascending: false }).limit(MAX_LIST);
    if (error && error.code === '42P01') return { member, rows: [], certifications: [] };
    handleSupabaseError({ error, message: 'Failed to load transcript' });
    const enrollments = (enrRows || []).map(toAcademyEnrollment);
    await attachEnrollmentContext(org, enrollments);

    // Competency verdicts per enrolment, plus the outcome titles they refer to.
    const rows: AcademyTranscriptRow[] = [];
    if (enrollments.length > 0) {
        // A withdrawn enrolment's verdicts count for nothing and show nowhere, so they are not read.
        const enrIds = enrollments.filter(e => e.status !== 'withdrawn').map(e => e.id);
        const courseIds = [...new Set(enrollments.map(e => e.courseId).filter((c): c is string => !!c))];
        const [{ data: results }, { data: outcomes }] = await Promise.all([
            enrIds.length
                ? supabase.from('academy_outcome_results').select('enrollment_id, outcome_id, verdict').in('enrollment_id', enrIds).limit(MAX_AGG)
                : Promise.resolve({ data: [] as Array<{ enrollment_id: string; outcome_id: number; verdict: string }> }),
            courseIds.length
                ? supabase.from('academy_outcomes').select('id, course_id, title').in('course_id', courseIds).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(MAX_AGG)
                : Promise.resolve({ data: [] as Array<{ id: number; course_id: string; title: string }> }),
        ]);
        const verdictOf = new Map<string, AcademyOutcomeVerdict>();
        for (const r of results || []) verdictOf.set(`${r.enrollment_id}:${r.outcome_id}`, r.verdict as AcademyOutcomeVerdict);
        const outcomesByCourse = new Map<string, Array<{ id: number; title: string }>>();
        for (const o of outcomes || []) {
            const arr = outcomesByCourse.get(o.course_id) || [];
            arr.push({ id: o.id, title: o.title });
            outcomesByCourse.set(o.course_id, arr);
        }
        for (const e of enrollments) {
            rows.push({
                enrollmentId: e.id,
                courseTitle: e.courseTitle ?? '',
                sessionTitle: e.sessionTitle ?? '',
                status: e.status,
                enrolledAt: e.enrolledAt,
                completedAt: e.completedAt,
                lessonsCompleted: e.lessonsCompleted ?? 0,
                lessonsTotal: e.lessonsTotal ?? 0,
                outcomes: (e.courseId && e.status !== 'withdrawn' ? outcomesByCourse.get(e.courseId) ?? [] : []).map(o => ({
                    title: o.title,
                    verdict: verdictOf.get(`${e.id}:${o.id}`) ?? null,
                })),
            });
        }
    }

    // Certifications the member holds, scoped to this org's certification definitions.
    const { data: certDefs } = await supabase.from('certifications').select('id, name').eq('organization_id', org).limit(MAX_LIST);
    const defs = new Map((certDefs || []).map(c => [c.id, c.name]));
    let certifications: AcademyTranscript['certifications'] = [];
    if (defs.size > 0) {
        const { data: held } = await supabase.from('user_certifications')
            .select('certification_id, awarded_at').eq('user_id', targetUserId)
            .in('certification_id', [...defs.keys()])
            .order('awarded_at', { ascending: false }).limit(MAX_LIST);
        certifications = (held || []).map(h => ({ id: h.certification_id, name: defs.get(h.certification_id) ?? '', awardedAt: h.awarded_at ?? null }));
    }

    return { member, rows, certifications };
}

async function attachEnrollmentContext(organizationId: string, enrollments: AcademyEnrollment[]): Promise<void> {
    if (enrollments.length === 0) return;
    const sessionIds = [...new Set(enrollments.map(e => e.sessionId))];
    const enrollmentIds = enrollments.map(e => e.id);
    const completedByEnrollment = new Map<string, number>();
    // Phase 1: the session lookup and per-enrolment progress counts are independent.
    const [{ data: sessions }] = await Promise.all([
        supabase.from('academy_sessions').select('id, title, course_id').in('id', sessionIds).limit(MAX_AGG),
        (async () => {
            const { data: prog } = await supabase.from('academy_lesson_progress').select('enrollment_id').in('enrollment_id', enrollmentIds).limit(MAX_AGG);
            for (const p of prog || []) completedByEnrollment.set(p.enrollment_id, (completedByEnrollment.get(p.enrollment_id) || 0) + 1);
        })(),
    ]);
    const sessionMap = new Map((sessions || []).map(s => [s.id, s]));
    const courseIds = [...new Set((sessions || []).map(s => s.course_id))];
    const courseTitle = new Map<string, string>();
    const lessonTotalByCourse = new Map<string, number>();
    // Phase 2: course titles and per-course lesson totals both depend on courseIds — run concurrently.
    if (courseIds.length > 0) {
        await Promise.all([
            (async () => {
                const { data: courses } = await supabase.from('academy_courses').select('id, title').in('id', courseIds).limit(MAX_AGG);
                for (const c of courses || []) courseTitle.set(c.id, c.title);
            })(),
            (async () => {
                const { data: mods } = await supabase.from('academy_modules').select('id, course_id').in('course_id', courseIds).limit(MAX_AGG);
                const moduleCourse = new Map((mods || []).map(m => [m.id, m.course_id]));
                const moduleIds = (mods || []).map(m => m.id);
                if (moduleIds.length > 0) {
                    const { data: lessons } = await supabase.from('academy_lessons').select('module_id').in('module_id', moduleIds).limit(MAX_AGG);
                    for (const l of lessons || []) {
                        const cid = moduleCourse.get(l.module_id);
                        if (cid) lessonTotalByCourse.set(cid, (lessonTotalByCourse.get(cid) || 0) + 1);
                    }
                }
            })(),
        ]);
    }
    for (const e of enrollments) {
        const s = sessionMap.get(e.sessionId);
        e.sessionTitle = s?.title ?? null;
        const cid = s?.course_id;
        // Resolved here anyway for courseTitle + lessonsTotal, and previously discarded.
        e.courseId = cid ?? null;
        e.courseTitle = cid ? (courseTitle.get(cid) ?? null) : null;
        e.lessonsTotal = cid ? (lessonTotalByCourse.get(cid) ?? 0) : 0;
        e.lessonsCompleted = completedByEnrollment.get(e.id) ?? 0;
    }
}

/** Full course tree for the builder / catalog detail. Gated academy:instruct (staff)
 *  via academy:get_course; also reached by the member-facing getCatalogCourse, which
 *  asserts the course is PUBLISHED before calling in. */
export async function getCourseDetail(
    organizationId: string,
    courseId: string,
    /**
     * OPT-IN review history. Absent means no reviews are attached, which is what
     * every member-facing path passes — getCatalogCourse calls this with nothing, so
     * a manager's critique of an instructor is structurally unreachable from the
     * catalogue rather than merely un-rendered. Default deny, by construction.
     */
    reviewsFor?: { userId: number; canManage: boolean },
    /**
     * Who the lessons' bodies are projected for (the acting member as the Wiki's gate reads them): a link they may not
     * read leaves withheld, never its title or id. Absent, every link leaves withheld (fail closed).
     */
    reader: WikiViewerCtx | null = null,
): Promise<AcademyCourse> {
    const org = req(organizationId, 'getCourseDetail');
    const { data, error } = await supabase.from('academy_courses').select(COURSE_COLS).eq('id', courseId).eq('organization_id', org).maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to load course' });
    if (!data) throw new SecurityDenial('Course does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, courseId } });
    const course = await signCourseCover(org, toAcademyCourse(data));
    // Instructors, cert ref, module/lesson tree, and outcomes are independent — run concurrently.
    await Promise.all([
        attachCourseInstructors([course]),
        (async () => {
            if (course.certificationId == null) return;
            const { data: cert } = await supabase.from('certifications').select(CERT_REF_COLS).eq('id', course.certificationId).eq('organization_id', org).maybeSingle();
            if (cert) course.certification = { id: cert.id, name: cert.name, icon: cert.icon ?? null, imageUrl: cert.image_url ?? null };
        })(),
        (async () => {
            // `id` is the tiebreak on every curriculum read: sort_order shipped as 0 on
            // every row, so without it Postgres was free to return a different order on
            // each load — and the CoursePlayer's "resume at the first incomplete lesson"
            // walks exactly this sequence. `id` is already in MODULE_COLS / LESSON_COLS /
            // OUTCOME_COLS, so no selector widens.
            const { data: modRows } = await supabase.from('academy_modules').select(MODULE_COLS).eq('course_id', courseId).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(MAX_LIST);
            const modules = (modRows || []).map(toAcademyModule);
            if (modules.length > 0) {
                const { data: lessonRows } = await supabase.from('academy_lessons').select(LESSON_COLS).in('module_id', modules.map(m => m.id)).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(MAX_AGG);
                const byModule = new Map<number, ReturnType<typeof toAcademyLesson>[]>();
                const lessons = (lessonRows || []).map(toAcademyLesson);
                const bodies = await projectLessonContents(org, reader, lessons.map((l) => ({ id: l.id, content: l.content ?? null })));
                for (const l of lessons) { l.content = bodies.get(l.id) ?? null; const arr = byModule.get(l.moduleId) || []; arr.push(l); byModule.set(l.moduleId, arr); }
                for (const m of modules) m.lessons = byModule.get(m.id) || [];
            }
            course.modules = modules;
        })(),
        (async () => {
            const { data: outRows } = await supabase.from('academy_outcomes').select(OUTCOME_COLS).eq('course_id', courseId).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(MAX_LIST);
            course.outcomes = (outRows || []).map(toAcademyOutcome);
        })(),
        (async () => {
            if (!reviewsFor) return;
            // Readable by a Learning Manager, or by an instructor OF THIS COURSE.
            // Not by every academy:view holder: these are notes about one person's work.
            if (!reviewsFor.canManage && !(await isCourseInstructor(courseId, reviewsFor.userId))) return;
            const { data, error } = await supabase.from('academy_course_reviews').select(REVIEW_COLS)
                .eq('organization_id', org).eq('course_id', courseId)
                .order('created_at', { ascending: false }).limit(MAX_REVIEWS);
            if (error) return; // includes 42P01 before the migration runs
            const reviews = (data || []).map(toAcademyCourseReview);
            const refs = await fetchUserRefs(reviews.map(r => r.reviewedBy));
            for (const r of reviews) r.reviewer = refs.get(r.reviewedBy) ?? null;
            course.reviews = reviews;
        })(),
    ]);
    return course;
}

/**
 * Session + roster (enrolments with student refs, this run's answer and attendance, and `readyToRecommend`, the bulk
 * recommend's own rule, so the grid's N is what the server accepts) + instructors. Gated academy:instruct at the
 * dispatcher; a Learning Manager reads any run, an instructor only a run they hold (its instructors' or its
 * course's), and anyone else gets the ONE 404 a missing or foreign run gets.
 */
export async function getSessionDetail(
    organizationId: string, sessionId: string, actorUserId: number, canManage: boolean, canInstruct: boolean,
): Promise<{ session: AcademySession; enrollments: AcademyEnrollment[] }> {
    const org = req(organizationId, 'getSessionDetail');
    const { data, error } = await supabase.from('academy_sessions').select(SESSION_COLS).eq('id', sessionId).eq('organization_id', org).maybeSingle();
    if (error) handleSupabaseError({ error, message: 'Failed to load session' });
    if (!data) throw recordGone(org, { sessionId });
    if (!canManage && !(canInstruct && await holdsRun(sessionId, data.course_id, actorUserId))) throw recordGone(org, { sessionId });
    const session = toAcademySession(data);
    // Instructors and roster are independent — hydrate concurrently.
    const [, enrollments] = await Promise.all([
        (async () => {
            const { data: instr } = await supabase.from('academy_session_instructors').select('user_id').eq('session_id', sessionId).limit(MAX_LIST);
            const instrRefs = await fetchUserRefs((instr || []).map(i => i.user_id));
            session.instructors = (instr || []).map(i => instrRefs.get(i.user_id)).filter((r): r is AcademyUserRef => !!r);
        })(),
        (async (): Promise<AcademyEnrollment[]> => {
            const { data: enrRows, error: rosterError } = await supabase.from('academy_enrollments').select(RUN_ENROLLMENT_COLS).eq('organization_id', org).eq('session_id', sessionId).order('enrolled_at', { ascending: true }).limit(MAX_LIST);
            handleSupabaseError({ error: rosterError, message: 'Failed to load the roster' });
            const rows = (enrRows || []).map(r => ({ ...toAcademyEnrollment(r), ...toAcademyRunFacts(r) }));
            const [studentRefs, ready] = await Promise.all([
                fetchUserRefs(rows.map(e => e.studentId)),
                recommendReadiness(session.courseId, rows.map(e => ({ id: e.id, status: e.status, recommendedAt: e.recommendedAt, attendance: e.attendance ?? null }))),
            ]);
            for (const e of rows) {
                e.student = studentRefs.get(e.studentId) ?? null;
                e.readyToRecommend = !isHeldOwn(e.studentId, actorUserId, canManage) && ready.get(e.id) === true;
            }
            return rows;
        })(),
    ]);
    session.enrollmentCount = enrollments.filter(e => e.status !== 'withdrawn').length;
    return { session, enrollments };
}

/**
 * Full enrolment detail (progress, verdicts with their notes, this run's answer and attendance). The learner themselves;
 * a Learning Manager; an instructor (academy:instruct) only of a run they hold, its instructors' or its course's. Anyone
 * else, an instructor of another run included, gets the ONE 404 a missing or foreign enrolment gets. NOT academy:view
 * alone: that is the member baseline every non-Client role holds. A withdrawn enrolment's verdicts are never read: they
 * count for nothing and show nowhere, to the learner included.
 */
export async function getEnrollmentDetail(
    organizationId: string, enrollmentId: string, actorUserId: number, canManage: boolean, canInstruct: boolean, reader: WikiViewerCtx | null = null,
): Promise<{ enrollment: AcademyEnrollment; course: AcademyCourse }> {
    const org = req(organizationId, 'getEnrollmentDetail');
    const { data, error } = await supabase.from('academy_enrollments').select(RUN_ENROLLMENT_COLS).eq('id', enrollmentId).eq('organization_id', org).maybeSingle();
    if (error) handleSupabaseError({ error, message: 'Failed to load enrolment' });
    if (!data) throw recordGone(org, { enrollmentId });
    const enrollment = { ...toAcademyEnrollment(data), ...toAcademyRunFacts(data) };
    const session = await loadSessionInOrg(org, enrollment.sessionId);
    const isSelf = enrollment.studentId === actorUserId;
    if (!isSelf && !canManage && !(canInstruct && await holdsRun(enrollment.sessionId, session.courseId, actorUserId))) {
        throw recordGone(org, { enrollmentId });
    }
    // Progress, results, student ref, and the course tree are all independent.
    const [, , , course] = await Promise.all([
        (async () => {
            const { data: prog } = await supabase.from('academy_lesson_progress').select(LESSON_PROGRESS_COLS).eq('enrollment_id', enrollmentId);
            enrollment.lessonProgress = (prog || []).map(toAcademyLessonProgress);
        })(),
        (async () => {
            if (enrollment.status === 'withdrawn') { enrollment.outcomeResults = []; return; }
            const { data: results, error: resultsError } = await supabase.from('academy_outcome_results').select(OUTCOME_RESULT_COLS)
                .eq('enrollment_id', enrollmentId).order('outcome_id', { ascending: true }).limit(MAX_LIST);
            handleSupabaseError({ error: resultsError, message: 'Failed to load enrolment' });
            enrollment.outcomeResults = (results || []).map(toAcademyOutcomeResultNoted);
        })(),
        (async () => {
            const studentRef = await fetchUserRefs([enrollment.studentId]);
            enrollment.student = studentRef.get(enrollment.studentId) ?? null;
        })(),
        getCourseDetail(org, session.courseId, undefined, reader),
    ]);
    return { enrollment, course };
}

/** Student-facing catalog detail: a published course + its open, enrollable sessions. */
export async function getCatalogCourse(organizationId: string, courseId: string, reader: WikiViewerCtx | null = null): Promise<{ course: AcademyCourse; sessions: AcademySession[] }> {
    const org = req(organizationId, 'getCatalogCourse');
    const { data } = await supabase.from('academy_courses').select('status').eq('id', courseId).eq('organization_id', org).maybeSingle();
    if (!data || data.status !== 'published') throw new SecurityDenial('Course is not available.', { auditEvent: 'authz.permission_denied', fields: { organizationId: org, courseId } });
    const course = await getCourseDetail(org, courseId, undefined, reader);
    const { data: sessRows } = await supabase.from('academy_sessions').select(SESSION_COLS)
        .eq('organization_id', org).eq('course_id', courseId).eq('enrollment_open', true)
        // starts_at is nullable (implicit self-paced sessions carry none, and PostgREST
        // sorts NULLs last on ASC), so created_at breaks the tie deterministically.
        .in('status', ['scheduled', 'in_progress']).order('starts_at', { ascending: true }).order('created_at', { ascending: true }).limit(100);
    const sessions = (sessRows || []).map(toAcademySession);
    if (sessions.length > 0) {
        const { data: enr } = await supabase.from('academy_enrollments').select('session_id, status').in('session_id', sessions.map(s => s.id)).limit(MAX_AGG);
        const counts = new Map<string, number>();
        for (const e of enr || []) { if (e.status !== 'withdrawn') counts.set(e.session_id, (counts.get(e.session_id) || 0) + 1); }
        for (const s of sessions) s.enrollmentCount = counts.get(s.id) || 0;
    }
    return { course, sessions };
}

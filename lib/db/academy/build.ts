// =============================================================================
// The build side
// =============================================================================
// What a course asks of a learner (requirements: advice, never a gate), which lesson teaches which competency (the
// links check 4 reads), the five publish checks on Submit AND on Publish (the same refusal in the same words), the
// delivery change (academy_set_delivery, academy:manage, refused once anyone has enrolled or asked), assessment's
// refusals, the review freeze (a course in review refuses every outline and settings write, for authors and managers
// alike; a published course refuses a change that would newly fail a check), watches ("Tell me when it opens") and
// their firing, and the archive rule.
//
// Every client-supplied id is asserted in this org before it is read through or written: the unit, the rank, each
// certificate and specialisation, the lesson and the competency (through their course), a watch's course and run.

import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial } from '../../errors.js';
import { log as baseLog } from '../../log.js';
import { chunksOf } from '../exactReads.js';
import { usersHoldingPermission, userHoldsPermission, HOLDER_CAP_MAX } from '../permissionHolders.js';
import { parseRequirements, requirementKey, POSITION_REQUIREMENTS_MAX, type PositionRequirement } from '../../structure/requirements.js';
import {
    ACADEMY_DELIVERIES, newlyFailing, publishChecks, publishRefusalWords, wouldFailWords,
    type AcademyDelivery, type PublishCheck, type PublishCheckInput,
} from '../../academy.js';
import {
    assertCanEditCourse, academyRefusal, loadCourseInOrg, loadSessionInOrg, lessonCourseInOrg, outcomeCourseInOrg,
    type CourseGuard, type SessionGuard,
} from './guards.js';
import { signalAcademy } from './signal.js';
import { tellIntakeOpen } from './notices.js';

const log = baseLog.child({ module: 'db.academy.build' });

/** A read the checks rest on failed, or came back larger than it can be judged from: refused, never guessed. */
export const COURSE_UNCHECKABLE = "This course couldn't be checked. Try again.";
/** The most rows one outline read takes; a course larger than this is refused in words, never judged on a part. */
const OUTLINE_CAP = 500;
/** The most competencies one new lesson is linked to in its create. */
const LESSON_LINKS_MAX = 50;
/** Watches claimed per page when an intake opens, and the runaway backstop on the loop. */
const WATCH_PAGE = 500;
const WATCH_MAX_PAGES = 40;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

const crossOrg = (organizationId: string, words: string, field: string, id: unknown): SecurityDenial =>
    new SecurityDenial(words, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, [field]: isId(id) ? id : null } });

type RefTable = 'units' | 'ranks' | 'certifications' | 'specialization_tags';

/** A structure id from the wire, asserted this org's (a malformed id is the same denial). */
async function assertRefInOrg(organizationId: string, table: RefTable, id: unknown, field: string, words: string): Promise<number> {
    if (!isId(id)) throw crossOrg(organizationId, words, field, id);
    // One table type for the checker (the four share the shape this read uses).
    const { data, error } = await supabase.from(table as 'units').select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('academy: an in-org check failed', { organizationId, table, code: error.code });
        throw new Error(COURSE_UNCHECKABLE);
    }
    if (!data) throw crossOrg(organizationId, words, field, id);
    return id;
}

// ── The outline the checks read ──────────────────────────────────────────────

interface OutlineLesson { id: number; title: string; outcomeIds: number[] }
/** A course as the five checks and an in-memory change read it (richer than PublishCheckInput: ids to change by). */
interface Outline extends PublishCheckInput {
    delivery: AcademyDelivery;
    modules: Array<{ id: number; lessons: OutlineLesson[] }>;
    outcomes: Array<{ id: number; required: boolean }>;
    instructors: Array<{ userId: number; qualified: boolean }>;
    certificate: { exists: boolean } | null;
}

function rowsOrRefuse<T>(what: string, r: { data: unknown; error: unknown }, cap = OUTLINE_CAP): T[] {
    if (r.error) {
        log.warn('academy: a check read failed', { what });
        throw new Error(COURSE_UNCHECKABLE);
    }
    const rows = (r.data ?? []) as T[];
    if (rows.length > cap) throw new Error(COURSE_UNCHECKABLE);
    return rows;
}

/**
 * Of a course's instructors, those who can run it: live members, never on the system Client role, holding
 * academy:instruct (the permission set's answer, never a role name). A saturated holder list asks after the rest one
 * by one; a failed read refuses (an instructor who could not be read is never "not qualified").
 */
async function qualifiedInstructors(organizationId: string, ids: readonly number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set();
    try {
        const { ids: holders, saturated } = await usersHoldingPermission(organizationId, 'academy:instruct', { cap: HOLDER_CAP_MAX });
        const held = new Set(holders);
        const out = new Set(ids.filter((id) => held.has(id)));
        if (saturated) {
            for (const id of ids) if (!out.has(id) && await userHoldsPermission(organizationId, id, 'academy:instruct')) out.add(id);
        }
        return out;
    } catch (err) {
        log.warn('academy: the course\'s instructors could not be checked', { organizationId, err });
        throw new Error(COURSE_UNCHECKABLE, { cause: err });
    }
}

/** The course's outline, links, competencies, instructors and certificate, read strictly (the course is in-org). */
async function loadOutline(organizationId: string, course: CourseGuard): Promise<Outline> {
    const [mods, outs, instr] = await Promise.all([
        supabase.from('academy_modules').select('id').eq('course_id', course.id)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(OUTLINE_CAP + 1),
        supabase.from('academy_outcomes').select('id, required').eq('course_id', course.id)
            .order('id', { ascending: true }).limit(OUTLINE_CAP + 1),
        supabase.from('academy_course_instructors').select('user_id').eq('course_id', course.id)
            .order('user_id', { ascending: true }).limit(OUTLINE_CAP + 1),
    ]);
    const moduleRows = rowsOrRefuse<{ id: number }>('modules', mods);
    const outcomeRows = rowsOrRefuse<{ id: number; required: boolean | null }>('competencies', outs);
    const instructorRows = rowsOrRefuse<{ user_id: number }>('instructors', instr);

    const lessons: Array<{ id: number; module_id: number; title: string }> = [];
    for (const chunk of chunksOf(moduleRows.map((m) => m.id))) {
        const r = await supabase.from('academy_lessons').select('id, module_id, title').in('module_id', chunk)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(OUTLINE_CAP + 1);
        lessons.push(...rowsOrRefuse<{ id: number; module_id: number; title: string }>('lessons', r));
        if (lessons.length > OUTLINE_CAP) throw new Error(COURSE_UNCHECKABLE);
    }
    const linksOf = new Map<number, number[]>();
    for (const chunk of chunksOf(lessons.map((l) => l.id))) {
        const r = await supabase.from('academy_lesson_outcomes').select('lesson_id, outcome_id')
            .eq('organization_id', organizationId).in('lesson_id', chunk)
            .order('lesson_id', { ascending: true }).order('outcome_id', { ascending: true }).limit(999);
        for (const l of rowsOrRefuse<{ lesson_id: number; outcome_id: number }>('links', r, 998)) {
            const list = linksOf.get(l.lesson_id) ?? [];
            list.push(l.outcome_id);
            linksOf.set(l.lesson_id, list);
        }
    }
    let certificate: Outline['certificate'] = null;
    if (course.certificationId !== null) {
        const { data, error } = await supabase.from('certifications').select('id')
            .eq('id', course.certificationId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw new Error(COURSE_UNCHECKABLE);
        certificate = { exists: !!data };
    }
    const qualified = await qualifiedInstructors(organizationId, instructorRows.map((i) => i.user_id));
    return {
        delivery: course.delivery as AcademyDelivery,
        modules: moduleRows.map((m) => ({
            id: m.id,
            lessons: lessons.filter((l) => l.module_id === m.id).map((l) => ({ id: l.id, title: l.title, outcomeIds: linksOf.get(l.id) ?? [] })),
        })),
        outcomes: outcomeRows.map((o) => ({ id: o.id, required: o.required !== false })),
        instructors: instructorRows.map((i) => ({ userId: i.user_id, qualified: qualified.has(i.user_id) })),
        certificate,
    };
}

// ── The review freeze and the published course's checks ───

/** A write that could fail a check, as the in-memory copy of the course applies it. */
export type BuildChange =
    | { kind: 'delete_module'; moduleId: number }
    | { kind: 'delete_lesson'; lessonId: number }
    | { kind: 'add_lesson'; moduleId: number; title: string; outcomeIds: readonly number[] }
    | { kind: 'delete_outcome'; outcomeId: number }
    | { kind: 'set_required'; outcomeId: number; required: boolean }
    | { kind: 'unlink'; lessonId: number; outcomeId: number }
    | { kind: 'remove_instructor'; userId: number }
    | { kind: 'delivery'; delivery: AcademyDelivery };

function applyChange(o: Outline, c: BuildChange): Outline {
    const lessonsMap = (f: (l: OutlineLesson) => OutlineLesson | null): Outline['modules'] =>
        o.modules.map((m) => ({ ...m, lessons: m.lessons.map(f).filter((l): l is OutlineLesson => l !== null) }));
    switch (c.kind) {
        case 'delete_module': return { ...o, modules: o.modules.filter((m) => m.id !== c.moduleId) };
        case 'delete_lesson': return { ...o, modules: lessonsMap((l) => (l.id === c.lessonId ? null : l)) };
        case 'add_lesson': return {
            ...o,
            modules: o.modules.map((m) => (m.id === c.moduleId
                ? { ...m, lessons: [...m.lessons, { id: 0, title: c.title, outcomeIds: [...c.outcomeIds] }] } : m)),
        };
        case 'delete_outcome': return { ...o, outcomes: o.outcomes.filter((x) => x.id !== c.outcomeId) };
        case 'set_required': return { ...o, outcomes: o.outcomes.map((x) => (x.id === c.outcomeId ? { ...x, required: c.required } : x)) };
        case 'unlink': return {
            ...o, modules: lessonsMap((l) => (l.id === c.lessonId ? { ...l, outcomeIds: l.outcomeIds.filter((id) => id !== c.outcomeId) } : l)),
        };
        case 'remove_instructor': return { ...o, instructors: o.instructors.filter((i) => i.userId !== c.userId) };
        case 'delivery': return { ...o, delivery: c.delivery };
    }
}

/** A course waiting for review refuses every outline and settings write, in words, for authors and managers alike. */
export function assertNotInReview(organizationId: string, course: CourseGuard): void {
    if (course.status === 'pending_approval') throw academyRefusal(organizationId, 'COURSE_IN_REVIEW', { courseId: course.id });
}

/** On a published course, `change` applied in memory must not newly fail a check; refused in words naming it. */
export async function assertChangeKeepsChecks(organizationId: string, course: CourseGuard, change: BuildChange): Promise<void> {
    if (course.status !== 'published') return;
    const before = await loadOutline(organizationId, course);
    const failing = newlyFailing(publishChecks(before), publishChecks(applyChange(before, change)));
    if (failing.length > 0) throw academyRefusal(organizationId, 'WOULD_FAIL_CHECK', { courseId: course.id }, wouldFailWords(failing));
}

/**
 * The gate on every outline and settings write: the course in this org, the actor one of its authors or a Learning
 * Manager, the course not in review, and (given the change it makes) a published course still passing its checks.
 */
export async function assertCanBuildCourse(organizationId: string, courseId: string, userId: number, canManage: boolean, change?: BuildChange): Promise<CourseGuard> {
    const course = await assertCanEditCourse(organizationId, courseId, userId, canManage);
    assertNotInReview(organizationId, course);
    if (change) await assertChangeKeepsChecks(organizationId, course, change);
    return course;
}

/** A module or lesson written on a course that is just an assessment is refused. */
export function assertTakesLessons(organizationId: string, course: CourseGuard): void {
    if (course.delivery === 'assessment') throw academyRefusal(organizationId, 'ASSESSMENT_NO_LESSONS', { courseId: course.id });
}

/** Submit and Publish: the same five checks, refused in the same words naming each failing check. */
/** The five checks as the Build card and Sign-off read them (the same outline the refusal reads; strict). */
export async function readPublishChecks(organizationId: string, course: CourseGuard): Promise<PublishCheck[]> {
    return publishChecks(await loadOutline(organizationId, course));
}

export async function assertPublishChecks(organizationId: string, course: CourseGuard): Promise<void> {
    const words = publishRefusalWords(publishChecks(await loadOutline(organizationId, course)));
    if (words !== null) throw academyRefusal(organizationId, 'PUBLISH_CHECKS', { courseId: course.id }, words);
}

/**
 * The competencies a new lesson is linked to in its create: ids of THIS course (a foreign or missing one is the opaque
 * cross-org denial; one of another course here is refused in words). Deduplicated, at most LESSON_LINKS_MAX.
 */
export async function outcomeIdsOfCourse(organizationId: string, courseId: string, raw: unknown): Promise<number[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error('The competencies a lesson teaches are a list.');
    if (raw.length > LESSON_LINKS_MAX) throw new Error(`A lesson can teach at most ${LESSON_LINKS_MAX} competencies.`);
    const ids = [...new Set(raw)];
    const bad = ids.find((id) => !isId(id));
    if (bad !== undefined) throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'outcomeId', bad);
    const want = ids as number[];
    if (want.length === 0) return [];
    const { data, error } = await supabase.from('academy_outcomes').select('id, course_id').in('id', want)
        .order('id', { ascending: true }).limit(LESSON_LINKS_MAX);
    if (error) throw new Error(COURSE_UNCHECKABLE);
    const found = (data ?? []) as Array<{ id: number; course_id: string }>;
    const missing = want.find((id) => !found.some((o) => o.id === id));
    if (missing !== undefined) throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'outcomeId', missing);
    const otherCourses = [...new Set(found.filter((o) => o.course_id !== courseId).map((o) => o.course_id))];
    if (otherCourses.length > 0) {
        // Another course's competency: another org's is the opaque denial; this org's is refused in words.
        const { data: here, error: courseError } = await supabase.from('academy_courses').select('id')
            .eq('organization_id', organizationId).in('id', otherCourses).limit(LESSON_LINKS_MAX);
        if (courseError) throw new Error(COURSE_UNCHECKABLE);
        const foreign = found.find((o) => otherCourses.includes(o.course_id) && !((here ?? []) as Array<{ id: string }>).some((c) => c.id === o.course_id));
        if (foreign) throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'outcomeId', foreign.id);
        throw new Error('A competency it names is not part of this course.');
    }
    return want;
}

/** Link a lesson just made to its competencies (the org's, as the course's). */
export async function linkNewLesson(organizationId: string, lessonId: number, outcomeIds: readonly number[]): Promise<void> {
    if (outcomeIds.length === 0) return;
    const { error } = await supabase.from('academy_lesson_outcomes')
        .insert(outcomeIds.map((outcomeId) => ({ organization_id: organizationId, lesson_id: lessonId, outcome_id: outcomeId })));
    handleSupabaseError({ error, message: 'Failed to link the lesson' });
}

// ── Requirements (advice, never a gate) ──────────────────────────────────────

export interface CourseRequirementsInput { unitId?: unknown; minRankId?: unknown; requirements?: unknown }

/** A unit or rank binding as sent: undefined = not sent, null = clear, else an id asserted this org's. */
async function bindingOf(organizationId: string, raw: unknown, table: 'units' | 'ranks', field: string, words: string): Promise<number | null | undefined> {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    return assertRefInOrg(organizationId, table, raw, field, words);
}

interface RequirementRow { id: string; kind: string; certification_id: number | null; specialisation_id: number | null; tenure_days: number | null }
const REQUIREMENT_COLS = 'id, kind, certification_id, specialisation_id, tenure_days';

const rowKey = (r: RequirementRow): string =>
    r.kind === 'certification' ? `certification:${r.certification_id}` : r.kind === 'specialisation' ? `specialisation:${r.specialisation_id}` : 'tenure_days';

/**
 * academy:set_course_requirements: who a course is meant for (a unit, a minimum rank) and what it asks (017's kinds,
 * parsed by parseRequirements). Advice only: no enrolment path reads it as a gate. Every id is asserted in-org before
 * anything is written; the stored list changes by its difference (a row kept is never rewritten).
 */
export async function setCourseRequirements(organizationId: string, courseId: string, actorUserId: number, canManage: boolean, input: CourseRequirementsInput): Promise<void> {
    if (!organizationId) throw new Error('setCourseRequirements: organizationId is required');
    await assertCanBuildCourse(organizationId, courseId, actorUserId, canManage);
    if (Array.isArray(input.requirements) && input.requirements.length > POSITION_REQUIREMENTS_MAX) {
        throw new Error(`A course can ask for at most ${POSITION_REQUIREMENTS_MAX} things.`);
    }
    const reqs: PositionRequirement[] | undefined = input.requirements === undefined ? undefined : parseRequirements(input.requirements);
    const unitId = await bindingOf(organizationId, input.unitId, 'units', 'unitId', 'That unit is not in this organisation.');
    const minRankId = await bindingOf(organizationId, input.minRankId, 'ranks', 'rankId', 'That rank is not in this organisation.');
    for (const r of reqs ?? []) {
        if (r.kind === 'certification') await assertRefInOrg(organizationId, 'certifications', r.certificationId, 'certificationId', 'That certification is not in this organisation.');
        else if (r.kind === 'specialisation') await assertRefInOrg(organizationId, 'specialization_tags', r.specialisationId, 'specialisationId', 'That specialisation is not in this organisation.');
    }

    if (unitId !== undefined || minRankId !== undefined) {
        const patch: { updated_at: string; unit_id?: number | null; min_rank_id?: number | null } = { updated_at: new Date().toISOString() };
        if (unitId !== undefined) patch.unit_id = unitId;
        if (minRankId !== undefined) patch.min_rank_id = minRankId;
        const { error } = await supabase.from('academy_courses').update(patch).eq('id', courseId).eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to save who the course is for' });
    }
    if (reqs !== undefined) await replaceRequirements(organizationId, courseId, reqs);
    signalAcademy(organizationId, { kind: 'course', courseId });
}

async function replaceRequirements(organizationId: string, courseId: string, reqs: readonly PositionRequirement[]): Promise<void> {
    const { data, error } = await supabase.from('academy_course_requirements').select(REQUIREMENT_COLS)
        .eq('organization_id', organizationId).eq('course_id', courseId).order('id', { ascending: true }).limit(OUTLINE_CAP + 1);
    const stored = rowsOrRefuse<RequirementRow>('requirements', { data, error });
    const wanted = new Map(reqs.map((r) => [requirementKey(r), r]));
    const kept = new Set<string>();
    const gone: string[] = [];
    for (const row of stored) {
        const key = rowKey(row);
        const want = wanted.get(key);
        const same = want !== undefined && (want.kind !== 'tenure_days' || want.days === row.tenure_days) && !kept.has(key);
        if (same) kept.add(key); else gone.push(row.id);
    }
    if (gone.length > 0) {
        const { error: delError } = await supabase.from('academy_course_requirements').delete()
            .eq('organization_id', organizationId).eq('course_id', courseId).in('id', gone);
        handleSupabaseError({ error: delError, message: 'Failed to save what the course asks for' });
    }
    const added = reqs.filter((r) => !kept.has(requirementKey(r)));
    if (added.length === 0) return;
    const { error: insError } = await supabase.from('academy_course_requirements').insert(added.map((r) => ({
        organization_id: organizationId,
        course_id: courseId,
        kind: r.kind,
        certification_id: r.kind === 'certification' ? r.certificationId : null,
        specialisation_id: r.kind === 'specialisation' ? r.specialisationId : null,
        tenure_days: r.kind === 'tenure_days' ? r.days : null,
    })));
    if (insError && (insError.code === '23503' || insError.code === '23505')) {
        throw new Error('What the course asks for changed while you were saving. Reload and try again.');
    }
    handleSupabaseError({ error: insError, message: 'Failed to save what the course asks for' });
}

// ── Lesson links ("Prepares for", check 4) ───────────────────────────────────

/**
 * academy:link_lesson_outcome: a lesson and a competency of the same course, both reached through that course's org.
 * Unlinking on a published course is refused when it would leave a lesson teaching nothing.
 */
export async function linkLessonOutcome(organizationId: string, lessonId: unknown, outcomeId: unknown, linked: boolean, actorUserId: number, canManage: boolean): Promise<void> {
    if (!organizationId) throw new Error('linkLessonOutcome: organizationId is required');
    if (!isId(lessonId)) throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'lessonId', lessonId);
    if (!isId(outcomeId)) throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'outcomeId', outcomeId);
    const { courseId } = await lessonCourseInOrg(organizationId, lessonId);
    const outcomeCourse = await outcomeCourseInOrg(organizationId, outcomeId);
    if (outcomeCourse !== courseId) throw new Error('That competency is not part of this course.');
    await assertCanBuildCourse(organizationId, courseId, actorUserId, canManage, linked ? undefined : { kind: 'unlink', lessonId, outcomeId });
    if (linked) {
        const { error } = await supabase.from('academy_lesson_outcomes').insert({ organization_id: organizationId, lesson_id: lessonId, outcome_id: outcomeId });
        if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to link the lesson' });
    } else {
        const { error } = await supabase.from('academy_lesson_outcomes').delete()
            .eq('organization_id', organizationId).eq('lesson_id', lessonId).eq('outcome_id', outcomeId);
        handleSupabaseError({ error, message: 'Failed to unlink the lesson' });
    }
    signalAcademy(organizationId, { kind: 'course', courseId });
}

// ── How a course runs ───────────────────────────────────

/**
 * academy:set_course_delivery (academy:manage): through academy_set_delivery, which locks the course and every run of
 * it (a seat claim and the change go one after the other), refuses once anyone has enrolled or asked, makes or removes
 * the implicit run, and never writes `access`. Refused in review; on a published course, refused when the new way
 * would fail a check. Nothing here writes a course column itself.
 */
export async function setCourseDelivery(organizationId: string, courseId: string, rawDelivery: unknown, actorUserId: number): Promise<{ delivery: AcademyDelivery; changed: boolean }> {
    if (!organizationId) throw new Error('setCourseDelivery: organizationId is required');
    const delivery = ACADEMY_DELIVERIES.find((d) => d === rawDelivery);
    if (!delivery) throw new Error('A course runs as a cohort, self-paced, or as just an assessment.');
    await assertCanBuildCourse(organizationId, courseId, actorUserId, true, { kind: 'delivery', delivery });
    const { data, error } = await supabase.rpc('academy_set_delivery', {
        p_org: organizationId, p_course: courseId, p_delivery: delivery, p_actor: actorUserId,
    });
    if (error) {
        const refusal = ({ enrolled: 'DELIVERY_LOCKED', has_modules: 'DELIVERY_HAS_MODULES', has_runs: 'DELIVERY_HAS_RUNS' } as const)[error.message as 'enrolled'];
        if (refusal) throw academyRefusal(organizationId, refusal, { courseId });
        if (error.message === 'not_found') throw crossOrg(organizationId, 'Course does not belong to this organisation.', 'courseId', null);
        handleSupabaseError({ error, message: 'Failed to change how the course runs' });
    }
    const r = (data ?? {}) as { changed?: boolean; runMade?: string | null; runsRemoved?: string[] | null };
    signalAcademy(organizationId, { kind: 'course', courseId });
    for (const sessionId of [...(r.runMade ? [r.runMade] : []), ...(r.runsRemoved ?? [])]) signalAcademy(organizationId, { kind: 'run', sessionId });
    // The implicit run a published course moved to self-paced is made open: a run created open, so its watchers are told
    // (after the move no dated run can be made and that run is already open, so nothing later could fire their watch).
    if (r.runMade) await fireIntakeOpen(organizationId, r.runMade, actorUserId);
    return { delivery, changed: r.changed === true };
}

// ── The archive rule ────────────────────────────────────────────

/** Archiving is refused while a dated run of the course is scheduled or running ("Finish or cancel its runs first"). */
export async function assertArchivable(organizationId: string, courseId: string): Promise<void> {
    const { count, error } = await supabase.from('academy_sessions').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('course_id', courseId).eq('is_implicit', false)
        .in('status', ['scheduled', 'in_progress']);
    if (error || count === null || count === undefined) throw new Error(COURSE_UNCHECKABLE);
    if (count > 0) throw academyRefusal(organizationId, 'ARCHIVE_RUNS_OPEN', { courseId });
}

// ── Watches: "Tell me when it opens" and "Remind me" ─────────────────────────

/** A watch's course (published) and run (of that course, not over), asserted in this org. One 404 otherwise. */
async function watchTarget(organizationId: string, courseId: string, sessionId: string | null): Promise<{ course: CourseGuard; session: SessionGuard | null }> {
    const course = await loadCourseInOrg(organizationId, courseId);
    if (sessionId === null) return { course, session: null };
    const session = await loadSessionInOrg(organizationId, sessionId);
    if (session.courseId !== course.id) throw academyRefusal(organizationId, 'RECORD_GONE', { courseId, sessionId });
    return { course, session };
}

/** academy:watch (academy:view): the member's own watch on a published course, or on one of its runs. Idempotent. */
export async function watchCourse(organizationId: string, userId: number, courseId: string, sessionId?: string | null): Promise<void> {
    if (!organizationId) throw new Error('watchCourse: organizationId is required');
    const run = sessionId ?? null;
    const { course, session } = await watchTarget(organizationId, courseId, run);
    if (course.status !== 'published') throw academyRefusal(organizationId, 'RECORD_GONE', { courseId });
    if (session && (session.status === 'completed' || session.status === 'cancelled')) {
        throw academyRefusal(organizationId, 'RECORD_GONE', { courseId, sessionId: session.id });
    }
    const { error } = await supabase.from('academy_course_watches')
        .insert({ organization_id: organizationId, course_id: courseId, session_id: run, user_id: userId });
    if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to save the reminder' });
}

/** academy:unwatch (academy:view): the member's own watch, gone. The course and run asserted in-org first. */
export async function unwatchCourse(organizationId: string, userId: number, courseId: string, sessionId?: string | null): Promise<void> {
    if (!organizationId) throw new Error('unwatchCourse: organizationId is required');
    const run = sessionId ?? null;
    await watchTarget(organizationId, courseId, run);
    let q = supabase.from('academy_course_watches').delete()
        .eq('organization_id', organizationId).eq('user_id', userId).eq('course_id', courseId);
    q = run === null ? q.is('session_id', null) : q.eq('session_id', run);
    const { error } = await q;
    handleSupabaseError({ error, message: 'Failed to remove the reminder' });
}

/**
 * An intake opened: a run created open (the implicit run a delivery change makes included), or its enrolment switched on
 * (never a course published). Its course's watches
 * and the run's own are claimed (deleted, RETURNING who held them, a page at a time) and only the members this call
 * claimed are told `academy_intake_open`, so two replicas never tell anyone twice. Best-effort: never fails its caller.
 */
export async function fireIntakeOpen(organizationId: string, sessionId: string, actorUserId: number): Promise<number> {
    try {
        const session = await loadSessionInOrg(organizationId, sessionId);
        if (!session.enrollmentOpen || session.status === 'completed' || session.status === 'cancelled') return 0;
        const course = await loadCourseInOrg(organizationId, session.courseId);
        if (course.status !== 'published') return 0;
        let told = 0;
        for (let page = 0; page < WATCH_MAX_PAGES; page++) {
            const { data, error } = await supabase.from('academy_course_watches').select('id')
                .eq('organization_id', organizationId).eq('course_id', course.id)
                .or(`session_id.is.null,session_id.eq.${session.id}`)
                .order('id', { ascending: true }).limit(WATCH_PAGE);
            handleSupabaseError({ error, message: 'Failed to read the watches' });
            const ids = ((data ?? []) as Array<{ id: string }>).map((w) => w.id);
            if (ids.length === 0) break;
            const { data: claimed, error: claimError } = await supabase.from('academy_course_watches').delete()
                .eq('organization_id', organizationId).in('id', ids).select('user_id');
            handleSupabaseError({ error: claimError, message: 'Failed to claim the watches' });
            const userIds = ((claimed ?? []) as Array<{ user_id: number }>).map((w) => w.user_id);
            told += await tellIntakeOpen(organizationId, { courseId: course.id, courseTitle: course.title, sessionId: session.id, userIds, actorUserId });
        }
        return told;
    } catch (err) {
        log.warn('academy: an intake\'s watchers could not all be told', { organizationId, sessionId, err });
        return 0;
    }
}

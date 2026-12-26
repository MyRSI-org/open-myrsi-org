// `academy_signoff`: the Learning Manager's queue, each band its own `unavailable`.
//   - curricula awaiting publication (in review), oldest first, each with the five checks (listMetaOf: the filter is SQL);
//   - recommended enrolments still to sign off, oldest recommendation first (listMetaOf);
//   - completions NOT AWARDED of a course that awards a certificate (read exactly); the award is offered only to an
//     awarder (`canAward`, admin:award:certification), everyone else completes without it;
//   - "You are one of N": the Learning Managers, an exact count.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import { usersHoldingPermission } from '../../permissionHolders.js';
import { ACADEMY_PAGE_MAX, type AcademySignoff } from '../../../academyReads.js';
import { readPublishChecks } from '../build.js';
import {
    FAN_OUT_CAP, actOf, block, certRef, fanOut, holds, personOf, readCertRefs, readCoursesById, readPeople, readRunsById, requireOrg, rowsOf,
    type AcademyViewer, type FanOutQuery,
} from './common.js';

async function readCurricula(organizationId: string): Promise<NonNullable<Extract<AcademySignoff['curricula'], { state: 'ok' }>['data']>> {
    const rows = rowsOf<{ id: string; title: string; status: string; access: string; delivery: string; certification_id: number | null; created_by: number; updated_at: string }>(
        await supabase.from('academy_courses').select('id, title, status, access, delivery, certification_id, created_by, updated_at')
            .eq('organization_id', organizationId).eq('status', 'pending_approval')
            .order('updated_at', { ascending: true }).order('id', { ascending: true }).limit(ACADEMY_PAGE_MAX), 'the courses in review');
    const authors = await fanOut<{ id: number; course_id: string; user_id: number }>('the authors', rows.map((r) => r.id), 'id, course_id, user_id',
        (chunk, cols, head) => supabase.from('academy_course_instructors').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    const people = await readPeople(organizationId, authors.map((a) => a.user_id));
    const checks = await Promise.all(rows.map((r) => readPublishChecks(organizationId, {
        id: r.id, organizationId, title: r.title, status: r.status, access: r.access, delivery: r.delivery,
        certificationId: r.certification_id ?? null, createdBy: r.created_by,
    })));
    return {
        rows: rows.map((r, i) => ({
            courseId: r.id, title: r.title, submittedAt: r.updated_at, checks: checks[i],
            authors: authors.filter((a) => a.course_id === r.id).flatMap((a) => { const p = personOf(people, a.user_id); return p ? [p] : []; }),
        })),
        meta: listMetaOf(rows, ACADEMY_PAGE_MAX, (r) => r.updated_at),
    };
}

async function readRecommended(organizationId: string): Promise<NonNullable<Extract<AcademySignoff['recommended'], { state: 'ok' }>['data']>> {
    const rows = rowsOf<{ id: string; session_id: string; student_id: number; recommended_at: string; recommended_by: number | null }>(
        await supabase.from('academy_enrollments').select('id, session_id, student_id, recommended_at, recommended_by')
            .eq('organization_id', organizationId).in('status', ['enrolled', 'in_progress']).not('recommended_at', 'is', null)
            .order('recommended_at', { ascending: true }).order('id', { ascending: true }).limit(ACADEMY_PAGE_MAX), 'the recommendations');
    const runs = await readRunsById(organizationId, rows.map((r) => r.session_id));
    const courses = await readCoursesById(organizationId, [...runs.values()].map((r) => r.course_id));
    const [certs, people] = await Promise.all([
        readCertRefs(organizationId, [...courses.values()].map((c) => c.certification_id)),
        readPeople(organizationId, rows.flatMap((r) => [r.student_id, r.recommended_by])),
    ]);
    return {
        rows: rows.flatMap((r) => {
            const run = runs.get(r.session_id);
            const course = run ? courses.get(run.course_id) : undefined;
            const learner = personOf(people, r.student_id);
            const recommended = actOf(people, r.recommended_by, r.recommended_at);
            if (!run || !course || !learner || !recommended) return [];
            return [{
                enrollmentId: r.id, learner, courseId: course.id, courseTitle: course.title, sessionId: run.id, runTitle: run.title, recommended,
                certificate: course.certification_id == null ? null : certRef(certs.get(course.certification_id)),
            }];
        }),
        meta: listMetaOf(rows, ACADEMY_PAGE_MAX, (r) => r.recommended_at),
    };
}

async function readNotAwarded(organizationId: string, canAward: boolean): Promise<NonNullable<Extract<AcademySignoff['notAwarded'], { state: 'ok' }>['data']>> {
    // Only courses that award a certificate can owe one: their runs first, then the completions on them with no award.
    const awarding = await readExactly<{ id: string; title: string; certification_id: number }>('the courses that award', FAN_OUT_CAP,
        () => supabase.from('academy_courses').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).not('certification_id', 'is', null),
        (from, to) => supabase.from('academy_courses').select('id, title, certification_id')
            .eq('organization_id', organizationId).not('certification_id', 'is', null)
            .order('id', { ascending: true }).range(from, to));
    const runs = await fanOut<{ id: string; course_id: string }>('their runs', awarding.map((c) => c.id), 'id, course_id',
        (chunk, cols, head) => supabase.from('academy_sessions').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    const owed = await fanOut<{ id: string; session_id: string; student_id: number; completed_at: string | null; certified_by: number | null }>(
        'the completions not awarded', runs.map((r) => r.id), 'id, session_id, student_id, completed_at, certified_by',
        (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('session_id', chunk).eq('status', 'completed').is('awarded_at', null) as unknown as FanOutQuery, ['id']);
    const courseOfRun = new Map(runs.map((r) => [r.id, r.course_id]));
    const courses = new Map(awarding.map((c) => [c.id, c]));
    const [certs, people] = await Promise.all([
        readCertRefs(organizationId, awarding.map((c) => c.certification_id)),
        readPeople(organizationId, owed.flatMap((e) => [e.student_id, e.certified_by])),
    ]);
    const rows = owed.flatMap((e) => {
        const course = courses.get(courseOfRun.get(e.session_id) ?? '');
        const certificate = course ? certRef(certs.get(course.certification_id)) : null;
        const learner = personOf(people, e.student_id);
        if (!course || !certificate || !learner) return [];
        return [{ enrollmentId: e.id, learner, courseId: course.id, courseTitle: course.title, certificate, completed: actOf(people, e.certified_by, e.completed_at) }];
    }).sort((a, b) => String(a.completed?.at ?? '').localeCompare(String(b.completed?.at ?? '')) || a.enrollmentId.localeCompare(b.enrollmentId));
    return { rows, canAward };
}

export async function readAcademySignoff(organizationId: string, viewer: AcademyViewer): Promise<AcademySignoff> {
    requireOrg('readAcademySignoff', organizationId);
    const [curricula, recommended, notAwarded, managers] = await Promise.all([
        block(organizationId, 'the curricula in review', () => readCurricula(organizationId)),
        block(organizationId, 'the recommendations', () => readRecommended(organizationId)),
        block(organizationId, 'the completions not awarded', () => readNotAwarded(organizationId, holds(viewer, 'admin:award:certification'))),
        block(organizationId, 'the Learning Managers', async () => {
            const { count, saturated } = await usersHoldingPermission(organizationId, 'academy:manage', { countOnly: true });
            if (saturated) throw new Error('the Learning Managers: not an exact count');
            return { count };
        }),
    ]);
    return { curricula, recommended, notAwarded, managers };
}

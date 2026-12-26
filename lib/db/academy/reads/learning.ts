// `academy_learning`: the member's own Learning page, the viewer always the caller (no subject taken from the request). Each band its own `unavailable`: the resume
// target; the dates band (dated runs you are on with your answer, the intakes you asked to be told about); your asks with the decision words (newest first,
// listMetaOf: the filter is SQL); what you hold (due, needs review); finished and withdrawn counts (exact).
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import {
    ACADEMY_PAGE_MAX, ACADEMY_RESUME_INSTRUCTORS, type AcademyAskLine, type AcademyDateRun, type AcademyLearning, type AcademyResume, type AcademyWatchLine,
} from '../../../academyReads.js';
import type { AcademyRsvp } from '../../../academy.js';
import {
    block, countOf, oneOf, personOf, readCoursesById, readHeldCertificates, readOutlines, readPeople, readRunsById, readTicks, requireOrg, rowsOf,
    LEARNING_ACTIVE_ENROLMENTS, LEARNING_OWN_CAP,
} from './common.js';
import { readOutcomes, readVerdicts } from './enrolment.js';

/** The live enrolments (Learning's own rule). */
const ACTIVE = LEARNING_ACTIVE_ENROLMENTS;
/** A member's own enrolments and watches, read exactly; more than this is a read refused, never a part. */
const OWN_CAP = LEARNING_OWN_CAP;

async function readResume(organizationId: string, viewerId: number): Promise<AcademyResume | null> {
    const latest = rowsOf<{ id: string; session_id: string }>(await supabase.from('academy_enrollments')
        .select('id, session_id')
        .eq('organization_id', organizationId).eq('student_id', viewerId).in('status', [...ACTIVE])
        .order('enrolled_at', { ascending: false }).order('id', { ascending: false }).limit(1), 'your enrolments')[0];
    if (!latest) return null;
    const run = oneOf<{ course_id: string }>(await supabase.from('academy_sessions').select('course_id')
        .eq('organization_id', organizationId).eq('id', latest.session_id).maybeSingle(), 'your run');
    if (!run) throw new Error('your run: not in this organisation');
    const course = oneOf<{ id: string; title: string }>(await supabase.from('academy_courses').select('id, title')
        .eq('organization_id', organizationId).eq('id', run.course_id).maybeSingle(), 'your course');
    if (!course) throw new Error('your course: not in this organisation');
    const [outlines, ticks, outcomes, verdicts, instructors] = await Promise.all([
        readOutlines([course.id]), readTicks([latest.id]), readOutcomes([course.id]), readVerdicts([latest.id]),
        readResumeInstructors(latest.session_id, course.id),
    ]);
    const lessons = (outlines.get(course.id)?.modules ?? []).flatMap((m) => m.lessons);
    const ticked = new Set(ticks.map((t) => t.lesson_id));
    const next = lessons.find((l) => !ticked.has(l.id));
    const judged = new Set(verdicts.map((v) => v.outcome_id));
    return {
        enrollmentId: latest.id, courseId: course.id, courseTitle: course.title,
        lesson: next ? { id: next.id, title: next.title, minutes: next.estimated_minutes ?? null } : null,
        lessonsDone: lessons.filter((l) => ticked.has(l.id)).length, lessonsTotal: lessons.length,
        judged: { done: outcomes.filter((o) => judged.has(o.id)).length, total: outcomes.length },
        instructors: await peopleOfIds(organizationId, instructors),
    };
}

/**
 * Who teaches the resume line's run: its own instructors, else (a self-paced course's run has none of its own) the
 * course's. Child rows of a run and a course this org's read already placed; the first few, and whether there are more.
 */
async function readResumeInstructors(sessionId: string, courseId: string): Promise<number[]> {
    const take = ACADEMY_RESUME_INSTRUCTORS + 1;
    const run = rowsOf<{ user_id: number }>(await supabase.from('academy_session_instructors').select('user_id')
        .eq('session_id', sessionId).order('user_id', { ascending: true }).limit(take), 'the run\'s instructors');
    if (run.length > 0) return run.map((r) => r.user_id);
    const course = rowsOf<{ user_id: number }>(await supabase.from('academy_course_instructors').select('user_id')
        .eq('course_id', courseId).order('user_id', { ascending: true }).limit(take), 'the course\'s instructors');
    return course.map((r) => r.user_id);
}

async function peopleOfIds(organizationId: string, ids: readonly number[]): Promise<AcademyResume['instructors']> {
    const shown = ids.slice(0, ACADEMY_RESUME_INSTRUCTORS);
    const people = await readPeople(organizationId, shown);
    return { people: shown.flatMap((id) => { const p = personOf(people, id); return p ? [p] : []; }), more: ids.length > ACADEMY_RESUME_INSTRUCTORS };
}

async function readDates(organizationId: string, viewerId: number): Promise<{ runs: AcademyDateRun[]; watches: AcademyWatchLine[] }> {
    const own = await readExactly<{ id: string; session_id: string; rsvp: string | null }>('your enrolments', OWN_CAP,
        () => supabase.from('academy_enrollments').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('student_id', viewerId).in('status', [...ACTIVE]),
        (from, to) => supabase.from('academy_enrollments').select('id, session_id, rsvp')
            .eq('organization_id', organizationId).eq('student_id', viewerId).in('status', [...ACTIVE])
            .order('id', { ascending: true }).range(from, to));
    const watches = await readExactly<{ id: string; course_id: string; session_id: string | null }>('your watches', OWN_CAP,
        () => supabase.from('academy_course_watches').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_id', viewerId),
        (from, to) => supabase.from('academy_course_watches').select('id, course_id, session_id')
            .eq('organization_id', organizationId).eq('user_id', viewerId)
            .order('id', { ascending: true }).range(from, to));
    const runs = await readRunsById(organizationId, [...own.map((e) => e.session_id), ...watches.flatMap((w) => (w.session_id ? [w.session_id] : []))]);
    const courses = await readCoursesById(organizationId, [...[...runs.values()].map((r) => r.course_id), ...watches.map((w) => w.course_id)]);
    const dated: AcademyDateRun[] = [];
    for (const e of own) {
        const run = runs.get(e.session_id);
        if (!run || run.is_implicit || (run.status !== 'scheduled' && run.status !== 'in_progress')) continue;
        dated.push({
            sessionId: run.id, enrollmentId: e.id, courseId: run.course_id, courseTitle: courses.get(run.course_id)?.title ?? '',
            runTitle: run.title, startsAt: run.starts_at ?? null, endsAt: run.ends_at ?? null, location: run.location ?? null,
            status: run.status, answer: (e.rsvp === 'yes' || e.rsvp === 'no' ? e.rsvp : null) as AcademyRsvp | null,
        });
    }
    dated.sort((a, b) => String(a.startsAt ?? '￿').localeCompare(String(b.startsAt ?? '￿')) || a.sessionId.localeCompare(b.sessionId));
    return {
        runs: dated,
        watches: watches.flatMap((w): AcademyWatchLine[] => {
            const course = courses.get(w.course_id);
            if (!course) return [];
            return [{ courseId: course.id, courseTitle: course.title, sessionId: w.session_id ?? null, runTitle: w.session_id ? runs.get(w.session_id)?.title ?? null : null }];
        }),
    };
}

async function readAsks(organizationId: string, viewerId: number): Promise<{ rows: AcademyAskLine[]; meta: ReturnType<typeof listMetaOf> }> {
    const rows = rowsOf<{ id: string; session_id: string; status: string; decision_reason: string | null; created_at: string; decided_at: string | null }>(
        await supabase.from('academy_enrollment_requests')
            .select('id, session_id, status, decision_reason, created_at, decided_at')
            .eq('organization_id', organizationId).eq('student_id', viewerId)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(ACADEMY_PAGE_MAX), 'your asks');
    const runs = await readRunsById(organizationId, rows.map((r) => r.session_id));
    const courses = await readCoursesById(organizationId, [...runs.values()].map((r) => r.course_id));
    return {
        rows: rows.map((r) => {
            const run = runs.get(r.session_id);
            const course = run ? courses.get(run.course_id) : undefined;
            return {
                id: r.id, sessionId: r.session_id, courseId: course?.id ?? null, courseTitle: course?.title ?? null, runTitle: run?.title ?? null,
                status: r.status, reason: r.decision_reason ?? null, askedAt: r.created_at, decidedAt: r.decided_at ?? null,
            };
        }),
        meta: listMetaOf(rows, ACADEMY_PAGE_MAX, (r) => r.created_at),
    };
}

export async function readAcademyLearning(organizationId: string, viewerId: number, nowMs: number = Date.now()): Promise<AcademyLearning> {
    requireOrg('readAcademyLearning', organizationId);
    const [resume, dates, asks, held, counts] = await Promise.all([
        block(organizationId, 'the resume line', () => readResume(organizationId, viewerId)),
        block(organizationId, 'the dates band', () => readDates(organizationId, viewerId)),
        block(organizationId, 'your asks', () => readAsks(organizationId, viewerId)),
        block(organizationId, 'what you hold', async () => (await readHeldCertificates(organizationId, viewerId, nowMs))
            .map(({ awardedBy: _awardedBy, announcedAt: _announcedAt, ...h }) => h)),
        block(organizationId, 'your counts', async () => {
            const count = (status: string) => countOf(`your ${status} enrolments`, () => supabase.from('academy_enrollments')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('student_id', viewerId).eq('status', status));
            const [finished, withdrawn] = await Promise.all([count('completed'), count('withdrawn')]);
            return { finished, withdrawn };
        }),
    ]);
    return { resume, dates, asks, held, counts };
}

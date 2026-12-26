// `academy_instruction`: the owed work on the runs and courses the viewer HOLDS (a Learning Manager's own queue is
// Sign-off), oldest first, each line saying what it blocks. Each kind its own band, read exactly (complete, or
// `unavailable`).
//   - asks: pending asks on a held run, with what the learner said, the seats left and how they meet the course's bar (advice);
//   - verdicts: a held run that has finished with learners still on it missing a verdict on a required competency
//     (who cannot be certified), never the viewer themselves unless a Learning Manager (someone else assesses them);
//   - confirmations: a held run starting within 24 hours with learners who have not answered, and when it was last nudged;
//   - returned: a held course sent back to draft by its last review.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { isHeldOwn } from '../../../academy.js';
import { meetsPosition } from '../../../structure/requirements.js';
import { awardIdsOf, readMemberFacts, readRankLadder } from '../../structureMeets.js';
import type {
    AcademyInstruction, AcademyOwedAsk, AcademyOwedConfirm, AcademyOwedDraft, AcademyOwedVerdicts,
} from '../../../academyReads.js';
import { readOutcomes, readVerdicts } from './enrolment.js';
import {
    FAN_OUT_CAP, barOf, block, fanOut, holds, personOf, placesTaken, readCourseRequirements, readCoursesById, readPeople, readRunsById,
    requireOrg, type AcademyViewer, type FanOutQuery, type SessionRow,
} from './common.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The runs and courses the viewer holds, in this org. */
export async function readHeld(organizationId: string, viewerId: number): Promise<{ runs: Map<string, SessionRow>; courseIds: Set<string> }> {
    const [bySession, byCourse] = await Promise.all([
        readExactly<{ id: number; session_id: string }>('the runs you teach', FAN_OUT_CAP,
            () => supabase.from('academy_session_instructors').select('id', { count: 'exact', head: true }).eq('user_id', viewerId),
            (from, to) => supabase.from('academy_session_instructors').select('id, session_id').eq('user_id', viewerId)
                .order('id', { ascending: true }).range(from, to)),
        readExactly<{ id: number; course_id: string }>('the courses you teach', FAN_OUT_CAP,
            () => supabase.from('academy_course_instructors').select('id', { count: 'exact', head: true }).eq('user_id', viewerId),
            (from, to) => supabase.from('academy_course_instructors').select('id, course_id').eq('user_id', viewerId)
                .order('id', { ascending: true }).range(from, to)),
    ]);
    // A course is this org's only when this org's courses say so (the instructor table carries no organization_id).
    const courses = await readCoursesById(organizationId, byCourse.map((r) => r.course_id));
    const courseRuns = await fanOut<{ id: string }>('the runs of the courses you teach', [...courses.keys()], 'id',
        (chunk, cols, head) => supabase.from('academy_sessions').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    const runs = await readRunsById(organizationId, [...bySession.map((r) => r.session_id), ...courseRuns.map((r) => r.id)]);
    return { runs, courseIds: new Set(courses.keys()) };
}

async function readAsks(organizationId: string, runs: Map<string, SessionRow>, nowMs: number): Promise<AcademyOwedAsk[]> {
    const asks = await fanOut<{ id: string; session_id: string; student_id: number; message: string | null; created_at: string }>('the asks', [...runs.keys()],
        'id, session_id, student_id, message, created_at',
        (chunk, cols, head) => supabase.from('academy_enrollment_requests').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('session_id', chunk).eq('status', 'pending') as unknown as FanOutQuery, ['id']);
    if (asks.length === 0) return [];
    const courseIds = [...new Set(asks.map((a) => runs.get(a.session_id)?.course_id).filter((c): c is string => !!c))];
    const [courses, requirements, taken, people] = await Promise.all([
        readCoursesById(organizationId, courseIds),
        readCourseRequirements(organizationId, courseIds),
        placesTaken(organizationId, [...new Set(asks.map((a) => a.session_id))]),
        readPeople(organizationId, asks.map((a) => a.student_id)),
    ]);
    const bars = new Map(courseIds.map((id) => {
        const c = courses.get(id);
        return [id, c ? barOf({ unit_id: c.unit_id, min_rank_id: c.min_rank_id }, requirements.get(id)) : null] as const;
    }));
    const asked = [...bars.values()].filter((b) => b !== null);
    let facts: Map<number, Awaited<ReturnType<typeof readMemberFacts>>[number]> = new Map();
    let ladder: ReadonlyMap<number, number> = new Map();
    if (asked.length > 0) {
        const ids = awardIdsOf(asked);
        const [members, l] = await Promise.all([readMemberFacts(organizationId, ids.certificationIds, ids.specialisationIds, nowMs), readRankLadder(organizationId)]);
        facts = new Map(members.map((m) => [m.userId, m]));
        ladder = l;
    }
    return asks.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).flatMap((a): AcademyOwedAsk[] => {
        const run = runs.get(a.session_id);
        const course = run ? courses.get(run.course_id) : undefined;
        const learner = personOf(people, a.student_id);
        if (!run || !course || !learner) return [];
        const line: AcademyOwedAsk = {
            requestId: a.id, at: a.created_at, learner, courseId: course.id, courseTitle: course.title, sessionId: run.id, runTitle: run.title,
            seatsLeft: run.capacity == null ? null : Math.max(0, run.capacity - (taken.get(run.id) ?? 0)),
            message: a.message ?? null,
        };
        const bar = bars.get(course.id);
        const f = facts.get(a.student_id);
        // A learner the facts do not hold (departed, or now a Client) has no meets line, never a made-up one.
        if (bar && f) {
            const r = meetsPosition(f, bar, ladder, nowMs);
            line.meets = { met: r.met, of: r.of };
        }
        return [line];
    });
}

async function readVerdictsOwed(organizationId: string, viewer: AcademyViewer, runs: Map<string, SessionRow>): Promise<AcademyOwedVerdicts[]> {
    const ended = [...runs.values()].filter((r) => r.status === 'completed' && !r.is_implicit);
    if (ended.length === 0) return [];
    const onEnded = await fanOut<{ id: string; session_id: string; student_id: number }>('the learners on ended runs', ended.map((r) => r.id),
        'id, session_id, student_id',
        (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('session_id', chunk).in('status', ['enrolled', 'in_progress']) as unknown as FanOutQuery, ['id']);
    const learners = onEnded.filter((l) => !isHeldOwn(l.student_id, viewer.userId, holds(viewer, 'academy:manage')));
    const courseIds = [...new Set(ended.map((r) => r.course_id))];
    const [outcomes, verdicts, courses, people] = await Promise.all([
        readOutcomes(courseIds), readVerdicts(learners.map((l) => l.id)), readCoursesById(organizationId, courseIds),
        readPeople(organizationId, learners.map((l) => l.student_id)),
    ]);
    const out: AcademyOwedVerdicts[] = [];
    for (const run of ended) {
        const required = outcomes.filter((o) => o.course_id === run.course_id && o.required !== false).map((o) => o.id);
        const blocked = learners.filter((l) => l.session_id === run.id).filter((l) => {
            const assessed = new Set(verdicts.filter((v) => v.enrollment_id === l.id).map((v) => v.outcome_id));
            return required.some((id) => !assessed.has(id));
        });
        if (blocked.length === 0) continue;
        out.push({
            sessionId: run.id, runTitle: run.title, courseId: run.course_id, courseTitle: courses.get(run.course_id)?.title ?? '',
            endedAt: run.ends_at ?? run.starts_at ?? null,
            blocked: blocked.flatMap((l) => { const p = personOf(people, l.student_id); return p ? [p] : []; }),
        });
    }
    return out.sort((a, b) => String(a.endedAt ?? '').localeCompare(String(b.endedAt ?? '')) || a.sessionId.localeCompare(b.sessionId));
}

async function readConfirmations(organizationId: string, runs: Map<string, SessionRow>, nowMs: number): Promise<AcademyOwedConfirm[]> {
    const soon = [...runs.values()].filter((r) => {
        if (r.status !== 'scheduled' || r.is_implicit || !r.starts_at) return false;
        const t = Date.parse(r.starts_at);
        return t > nowMs && t <= nowMs + DAY_MS;
    });
    if (soon.length === 0) return [];
    const [learners, nudges] = await Promise.all([
        fanOut<{ id: string; session_id: string; rsvp: string | null }>('the learners starting soon', soon.map((r) => r.id), 'id, session_id, rsvp',
            (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).in('session_id', chunk).neq('status', 'withdrawn') as unknown as FanOutQuery, ['id']),
        // When each was last nudged: the nudge is refused inside a day of it (NUDGED), so the line does not offer it then.
        fanOut<{ id: string; nudged_at: string | null }>('the runs\' last nudge', soon.map((r) => r.id), 'id, nudged_at',
            (chunk, cols, head) => supabase.from('academy_sessions').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).in('id', chunk) as unknown as FanOutQuery, ['id']),
    ]);
    const nudgedAt = new Map(nudges.map((n) => [n.id, n.nudged_at ?? null] as const));
    const courses = await readCoursesById(organizationId, soon.map((r) => r.course_id));
    return soon.flatMap((r): AcademyOwedConfirm[] => {
        const on = learners.filter((l) => l.session_id === r.id);
        const silent = on.filter((l) => l.rsvp === null).length;
        if (silent === 0) return [];
        return [{ sessionId: r.id, runTitle: r.title, courseId: r.course_id, courseTitle: courses.get(r.course_id)?.title ?? '', startsAt: r.starts_at as string, silent, of: on.length, nudgedAt: nudgedAt.get(r.id) ?? null }];
    }).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.sessionId.localeCompare(b.sessionId));
}

async function readReturned(organizationId: string, courseIds: ReadonlySet<string>): Promise<AcademyOwedDraft[]> {
    const courses = await readCoursesById(organizationId, [...courseIds]);
    const drafts = [...courses.values()].filter((c) => c.status === 'draft');
    if (drafts.length === 0) return [];
    const reviews = await fanOut<{ id: number; course_id: string; decision: string; created_at: string }>('the reviews', drafts.map((c) => c.id),
        'id, course_id, decision, created_at',
        (chunk, cols, head) => supabase.from('academy_course_reviews').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    return drafts.flatMap((c): AcademyOwedDraft[] => {
        const last = reviews.filter((r) => r.course_id === c.id).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)[0];
        return last && last.decision === 'rejected' ? [{ courseId: c.id, title: c.title, returnedAt: last.created_at }] : [];
    }).sort((a, b) => a.returnedAt.localeCompare(b.returnedAt) || a.courseId.localeCompare(b.courseId));
}

export async function readAcademyInstruction(organizationId: string, viewer: AcademyViewer, nowMs: number = Date.now()): Promise<AcademyInstruction> {
    requireOrg('readAcademyInstruction', organizationId);
    let held: Awaited<ReturnType<typeof readHeld>> | null = null;
    try {
        held = await readHeld(organizationId, viewer.userId);
    } catch {
        held = null;
    }
    const of = <T>(what: string, read: (h: NonNullable<typeof held>) => Promise<T>) =>
        block(organizationId, what, async () => {
            if (!held) throw new Error('the runs and courses you hold could not be read');
            return read(held);
        });
    const [asks, verdicts, confirmations, returned] = await Promise.all([
        of('the asks', (h) => readAsks(organizationId, h.runs, nowMs)),
        of('the verdicts owed', (h) => readVerdictsOwed(organizationId, viewer, h.runs)),
        of('the confirmations', (h) => readConfirmations(organizationId, h.runs, nowMs)),
        of('the returned drafts', (h) => readReturned(organizationId, h.courseIds)),
    ]);
    return { asks, verdicts, confirmations, returned };
}

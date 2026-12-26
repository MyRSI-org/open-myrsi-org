// `academy_enrolment?id=`: academy:view in the map; the reader decides the rest. The learner, the run's or its course's
// instructors (holding academy:instruct), or a Learning Manager; ONE 404 (null here) for everyone else, an instructor of
// another run included. Lessons and ticks; competencies with verdict, assessor, time and note; the three acts with names and
// dates (the award from awarded_at and awarded_by); NOT AWARDED and who can issue it; for the learner alone, their notes and
// what they were told about it (their own inbox rows on this enrolment or its run, 13a). Each lesson carries its body and
// video link (the player reads them here).
import { supabase } from '../../common.js';
import { usersHoldingPermission, HOLDER_CAP_MAX } from '../../permissionHolders.js';
import { listMetaOf } from '../../../listMeta.js';
import { INBOX_SHOWN_FILTER } from '../../../notificationSpine.js';
import type { AcademyAttendance, AcademyDelivery, AcademyRsvp } from '../../../academy.js';
import { ACADEMY_TOLD_MAX, type AcademyEnrolmentRecord, type AcademyPerson, type AcademyVerdictLine } from '../../../academyReads.js';
import { holdsRun } from '../guards.js';
// Each lesson's body is projected for this reader (a link they may not read is withheld; a reading card reads live).
import { requiredReadingMinutes } from '../../wikiReading.js';
import { lessonBodiesFor } from './lesson.js';
import {
    actOf, block, certRef, fanOut, holds, isUuid, oneOf, personOf, readCertRefs, readOutlines, readPeople, readTicks, requireOrg, rowsOf,
    type AcademyViewer, type FanOutQuery,
} from './common.js';

/** Issuers named on a NOT AWARDED line, at most. */
const ISSUERS_SHOWN = 10;

export const ENROLMENT_COLS = 'id, session_id, student_id, status, source, enrolled_at, rsvp, attendance, present_minutes, attendance_at, '
    + 'recommended_at, recommended_by, completed_at, certified_by, awarded_at, awarded_by';
export interface EnrolmentRow {
    id: string; session_id: string; student_id: number; status: string; source: string; enrolled_at: string;
    rsvp: string | null; attendance: string | null; present_minutes: number | null; attendance_at: string | null;
    recommended_at: string | null; recommended_by: number | null; completed_at: string | null; certified_by: number | null;
    awarded_at: string | null; awarded_by: number | null;
}

export interface OutcomeRow { id: number; course_id: string; title: string; required: boolean | null }
export interface VerdictRow { id: number; enrollment_id: string; outcome_id: number; verdict: string; assessed_by: number; assessed_at: string; note: string | null }

/** The verdicts of these enrolments (their org asserted by the caller's read). Never asked for a withdrawn one. */
export const readVerdicts = (enrollmentIds: readonly string[]): Promise<VerdictRow[]> =>
    fanOut<VerdictRow>('the verdicts', enrollmentIds, 'id, enrollment_id, outcome_id, verdict, assessed_by, assessed_at, note',
        (chunk, cols, head) => supabase.from('academy_outcome_results').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('enrollment_id', chunk) as unknown as FanOutQuery, ['id']);

/** The competencies of these courses (their org asserted by the caller's read), in order. */
export async function readOutcomes(courseIds: readonly string[]): Promise<OutcomeRow[]> {
    const rows = await fanOut<OutcomeRow & { sort_order: number }>('the competencies', courseIds, 'id, course_id, title, required, sort_order',
        (chunk, cols, head) => supabase.from('academy_outcomes').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    return rows.sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
}

/** The verdict lines of one enrolment over its course's competencies; a not-yet with no note was assessed before notes. */
export function verdictLines(outcomes: readonly OutcomeRow[], verdicts: readonly VerdictRow[], people: ReadonlyMap<number, AcademyPerson>): AcademyVerdictLine[] {
    return outcomes.map((o) => {
        const v = verdicts.find((r) => r.outcome_id === o.id);
        const line: AcademyVerdictLine = {
            outcomeId: o.id, title: o.title, required: o.required !== false,
            verdict: v ? (v.verdict as AcademyVerdictLine['verdict']) : null, assessor: v ? personOf(people, v.assessed_by) : null,
            at: v?.assessed_at ?? null, note: v?.note ?? null,
        };
        if (v && v.verdict === 'not_yet_competent' && (v.note ?? null) === null) line.beforeNotes = true;
        return line;
    });
}

/** The lessons' bodies as this reader may read them, and their video links: the lesson form's own path. */
const readLessonBodiesFor = (organizationId: string, viewer: AcademyViewer, lessonIds: readonly number[]) =>
    lessonBodiesFor(organizationId, viewer.reader ?? null, lessonIds);

export async function readAcademyEnrolment(organizationId: string, viewer: AcademyViewer, enrollmentId: string): Promise<AcademyEnrolmentRecord | null> {
    requireOrg('readAcademyEnrolment', organizationId);
    if (!isUuid(enrollmentId)) return null;
    const e = oneOf<EnrolmentRow>(await supabase.from('academy_enrollments').select(ENROLMENT_COLS)
        .eq('organization_id', organizationId).eq('id', enrollmentId).maybeSingle(), 'the enrolment');
    if (!e) return null;
    const run = oneOf<{ id: string; course_id: string; title: string; status: string; is_implicit: boolean; starts_at: string | null; ends_at: string | null }>(
        await supabase.from('academy_sessions').select('id, course_id, title, status, is_implicit, starts_at, ends_at')
            .eq('organization_id', organizationId).eq('id', e.session_id).maybeSingle(), 'the enrolment\'s run');
    if (!run) return null;
    const isSelf = e.student_id === viewer.userId;
    const admitted = isSelf || holds(viewer, 'academy:manage')
        || (holds(viewer, 'academy:instruct') && await holdsRun(run.id, run.course_id, viewer.userId));
    if (!admitted) return null;
    const course = oneOf<{ id: string; title: string; delivery: string; certification_id: number | null }>(
        await supabase.from('academy_courses').select('id, title, delivery, certification_id')
            .eq('organization_id', organizationId).eq('id', run.course_id).maybeSingle(), 'the enrolment\'s course');
    if (!course) return null;

    const withdrawn = e.status === 'withdrawn';
    const [outlines, ticks, outcomes, verdicts, certs] = await Promise.all([
        readOutlines([course.id]),
        readTicks([e.id]),
        readOutcomes([course.id]),
        withdrawn ? Promise.resolve([] as VerdictRow[]) : readVerdicts([e.id]),
        readCertRefs(organizationId, [course.certification_id]),
    ]);
    const lessonIds = (outlines.get(course.id)?.modules ?? []).flatMap((m) => m.lessons.map((l) => l.id));
    const [people, bodies, required] = await Promise.all([
        readPeople(organizationId, [e.student_id, e.recommended_by, e.certified_by, e.awarded_by, ...verdicts.map((v) => v.assessed_by)]),
        readLessonBodiesFor(organizationId, viewer, lessonIds),
        // Each lesson's required reading counts toward its time, over the pages this reader may read.
        requiredReadingMinutes(organizationId, viewer.reader ?? null, lessonIds),
    ]);
    const certificate = course.certification_id == null ? null : certRef(certs.get(course.certification_id));
    const tickedAt = new Map(ticks.map((t) => [t.lesson_id, t.completed_at]));
    const record: AcademyEnrolmentRecord = {
        id: e.id, status: e.status, source: e.source, enrolledAt: e.enrolled_at,
        learner: personOf(people, e.student_id) ?? { id: e.student_id, name: '', avatarUrl: null },
        course: { id: course.id, title: course.title, delivery: course.delivery as AcademyDelivery, certificate },
        run: { id: run.id, title: run.title, status: run.status, isImplicit: run.is_implicit === true, startsAt: run.starts_at ?? null, endsAt: run.ends_at ?? null },
        answer: (e.rsvp === 'yes' || e.rsvp === 'no' ? e.rsvp : null) as AcademyRsvp | null,
        attendance: (e.attendance ?? null) as AcademyAttendance | null, presentMinutes: e.present_minutes ?? null,
        lessons: (outlines.get(course.id)?.modules ?? []).flatMap((m) => m.lessons.map((l) => ({
            moduleId: m.id, moduleTitle: m.title, id: l.id, title: l.title, minutes: l.estimated_minutes ?? null, requiredMinutes: required.get(l.id) ?? null, tickedAt: tickedAt.get(l.id) ?? null,
            content: bodies.get(l.id)?.content ?? null, videoUrl: bodies.get(l.id)?.videoUrl ?? null,
        }))),
        competencies: withdrawn ? [] : verdictLines(outcomes, verdicts, people),
        recommended: actOf(people, e.recommended_by, e.recommended_at),
        completed: actOf(people, e.certified_by, e.completed_at),
        awarded: actOf(people, e.awarded_by, e.awarded_at),
        notAwarded: e.status === 'completed' && certificate !== null && !e.awarded_at
            ? { issuers: await block(organizationId, 'who can issue it', () => readIssuers(organizationId)) }
            : null,
    };
    if (isSelf) record.mine = await readMine(organizationId, viewer.userId, e.id, run.id, record.lessons.map((l) => l.id));
    return record;
}

/** Who can issue a certificate (admin:award:certification): the first few by id, and whether there are more. */
async function readIssuers(organizationId: string): Promise<{ people: AcademyPerson[]; more: boolean }> {
    const { ids, saturated } = await usersHoldingPermission(organizationId, 'admin:award:certification', { cap: HOLDER_CAP_MAX });
    const shown = [...ids].sort((a, b) => a - b).slice(0, ISSUERS_SHOWN);
    const people = await readPeople(organizationId, shown);
    return { people: shown.flatMap((id) => { const p = people.get(id); return p ? [p] : []; }), more: saturated || ids.length > ISSUERS_SHOWN };
}

/** The learner's own: their notes on this course's lessons, and their own inbox rows about this enrolment or its run. */
async function readMine(organizationId: string, viewerId: number, enrollmentId: string, sessionId: string, lessonIds: readonly number[]): Promise<NonNullable<AcademyEnrolmentRecord['mine']>> {
    const [notes, told] = await Promise.all([
        fanOut<{ id: string; lesson_id: number; body: string; updated_at: string }>('your notes', lessonIds, 'id, lesson_id, body, updated_at',
            (chunk, cols, head) => supabase.from('academy_lesson_notes').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).eq('user_id', viewerId).in('lesson_id', chunk) as unknown as FanOutQuery, ['id']),
        supabase.from('notifications').select('id, type, title, created_at')
            .eq('organization_id', organizationId).eq('user_id', viewerId).eq('source', 'academy').in('source_id', [enrollmentId, sessionId])
            .or(INBOX_SHOWN_FILTER)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(ACADEMY_TOLD_MAX)
            .then((r) => rowsOf<{ id: number; type: string; title: string; created_at: string }>(r, 'what you were told')),
    ]);
    return {
        notes: notes.map((n) => ({ lessonId: n.lesson_id, body: n.body, updatedAt: n.updated_at })),
        told: told.map((t) => ({ id: t.id, type: t.type, title: t.title, at: t.created_at })),
        toldMeta: listMetaOf(told, ACADEMY_TOLD_MAX, (t) => t.created_at),
    };
}

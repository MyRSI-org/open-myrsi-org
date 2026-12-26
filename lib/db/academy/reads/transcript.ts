// `academy_transcript?member=`: NOT in the permission map, because a service-file reader may hold no academy permission at
// all. The reader decides, under the Academy switch and the Client role id (both the dispatcher's): the member themselves;
// a Learning Manager; an instructor (academy:instruct) of a run the member was on; the service-file readers
// (PROBATION_VISIBLE_PERMS: admin:user:update and HR's case-file rungs, literal), who read and never issue. ONE 404 (null
// here) for everyone else, and for a member who is not this org's.
//
// Certificates (with their currency) and each withdrawn one's line; per enrolment the verdict, recommendation, completion
// and award lines with names and dates (a not-yet with no note was assessed before notes were kept). An instructor, and a
// Learning Manager by default, read it only on runs they hold.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { PROBATION_VISIBLE_PERMS, holdsAnyOf } from '../../../personnelVisibility.js';
import type { AcademyAttendance } from '../../../academy.js';
import type { AcademyTranscript, AcademyTranscriptEnrolment } from '../../../academyReads.js';
import { heldRunIds } from './runs.js';
import { ENROLMENT_COLS, readOutcomes, readVerdicts, verdictLines, type EnrolmentRow } from './enrolment.js';
import {
    actOf, holds, isId, oneOf, personOf, readCoursesById, readHeldCertificates, readPeople, readRunsById, requireOrg, rowsOf,
    type AcademyViewer,
} from './common.js';

/** A member's enrolments read exactly; more than this is a read refused, never a part. */
const TRANSCRIPT_CAP = 1_000;

/** Whether the viewer reads every run's attendance on this member's record: the member and the service-file readers. */
export const readsAllAttendance = (viewer: AcademyViewer, memberId: number): boolean =>
    viewer.userId === memberId || holdsAnyOf(viewer.permissions, PROBATION_VISIBLE_PERMS);

export async function readAcademyTranscript(organizationId: string, viewer: AcademyViewer, memberId: number, nowMs: number = Date.now()): Promise<AcademyTranscript | null> {
    requireOrg('readAcademyTranscript', organizationId);
    if (!isId(memberId)) return null;
    const member = oneOf<{ id: number }>(await supabase.from('users').select('id')
        .eq('organization_id', organizationId).eq('id', memberId).maybeSingle(), 'the member');
    if (!member) return null;

    const enrolments = await readExactly<EnrolmentRow>('the member\'s enrolments', TRANSCRIPT_CAP,
        () => supabase.from('academy_enrollments').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('student_id', memberId),
        (from, to) => supabase.from('academy_enrollments').select(ENROLMENT_COLS)
            .eq('organization_id', organizationId).eq('student_id', memberId)
            .order('id', { ascending: true }).range(from, to));
    const runs = await readRunsById(organizationId, enrolments.map((e) => e.session_id));
    const runRefs = [...runs.values()].map((r) => ({ id: r.id, course_id: r.course_id }));
    // The runs this viewer holds (as one of its or its course's instructors), whoever they are.
    const held = holds(viewer, 'academy:instruct') ? await heldRunIds(viewer.userId, runRefs) : new Set<string>();
    const everywhere = readsAllAttendance(viewer, memberId);
    const instructorOfTheirs = enrolments.some((e) => e.status !== 'withdrawn' && held.has(e.session_id));
    if (!everywhere && !holds(viewer, 'academy:manage') && !instructorOfTheirs) return null;

    const live = enrolments.filter((e) => e.status !== 'withdrawn');
    const courses = await readCoursesById(organizationId, runRefs.map((r) => r.course_id));
    const [outcomes, verdicts, certificates, withdrawnLines] = await Promise.all([
        readOutcomes([...courses.keys()]),
        readVerdicts(live.map((e) => e.id)),
        readHeldCertificates(organizationId, memberId, nowMs),
        supabase.from('member_record_events').select('id, from_label, actor_user_id, created_at')
            .eq('organization_id', organizationId).eq('user_id', memberId).eq('kind', 'certification')
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1_000)
            .then((r) => rowsOf<{ id: string; from_label: string | null; actor_user_id: number | null; created_at: string }>(r, 'the withdrawn certificates')),
    ]);
    if (withdrawnLines.length >= 1_000) throw new Error('the withdrawn certificates: more than one page');
    const people = await readPeople(organizationId, [
        memberId, ...enrolments.flatMap((e) => [e.recommended_by, e.certified_by, e.awarded_by]), ...verdicts.map((v) => v.assessed_by),
        ...certificates.map((c) => c.awardedBy), ...withdrawnLines.map((w) => w.actor_user_id),
    ]);

    const lines = [...enrolments].sort((a, b) => b.enrolled_at.localeCompare(a.enrolled_at) || a.id.localeCompare(b.id)).flatMap((e): AcademyTranscriptEnrolment[] => {
        const run = runs.get(e.session_id);
        const course = run ? courses.get(run.course_id) : undefined;
        if (!run || !course) return [];
        const line: AcademyTranscriptEnrolment = {
            enrollmentId: e.id, courseId: course.id, courseTitle: course.title, sessionId: run.id, runTitle: run.title, isImplicit: run.is_implicit === true,
            status: e.status, enrolledAt: e.enrolled_at,
            verdicts: e.status === 'withdrawn' ? [] : verdictLines(outcomes.filter((o) => o.course_id === course.id), verdicts.filter((v) => v.enrollment_id === e.id), people),
            recommended: actOf(people, e.recommended_by, e.recommended_at),
            completed: actOf(people, e.certified_by, e.completed_at),
            awarded: actOf(people, e.awarded_by, e.awarded_at),
        };
        if (everywhere || held.has(run.id)) {
            line.attendance = { mark: (e.attendance ?? null) as AcademyAttendance | null, minutes: e.present_minutes ?? null, at: e.attendance_at ?? null };
        }
        return [line];
    });
    // When each certificate was announced goes to the member alone, and only when they may announce (academy:view): its
    // presence is the screen's Announce it (null) or Announced (a time); every other reader is sent neither.
    const announces = viewer.userId === memberId && holds(viewer, 'academy:view');
    return {
        member: personOf(people, memberId) ?? { id: memberId, name: '', avatarUrl: null },
        certificates: certificates.map(({ awardedBy, announcedAt, ...c }) => ({
            ...c, awardedBy: personOf(people, awardedBy), ...(announces ? { announcedAt } : {}),
        })),
        withdrawnCertificates: withdrawnLines.map((w) => ({ name: w.from_label ?? '', at: w.created_at, by: personOf(people, w.actor_user_id) })),
        enrolments: lines,
        attendanceEverywhere: everywhere,
    };
}

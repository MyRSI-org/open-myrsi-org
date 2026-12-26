// course.ts reaches the Wiki's reading (wikiReading), whose graph reaches the support module, so frameRelation importing
// course.ts closed a module cycle. Keep this file's imports free of course.ts and wikiReading.
import { supabase } from '../../common.js';
import { isCourseInstructor } from '../guards.js';
import { holds, isUuid, oneOf, requireOrg, type AcademyViewer } from './common.js';

/** Whether the viewer reads a course's staff side: a Learning Manager, or one of its instructors holding academy:instruct. */
export async function isCourseStaff(viewer: AcademyViewer, courseId: string): Promise<boolean> {
    if (holds(viewer, 'academy:manage')) return true;
    return holds(viewer, 'academy:instruct') && await isCourseInstructor(courseId, viewer.userId);
}

/**
 * Whether this viewer reads the course now, by readAcademyCourse's own gate: this org's, and published or theirs to staff
 * (isCourseStaff). Strict: a failed read throws.
 */
export async function courseReadableBy(organizationId: string, viewer: AcademyViewer, courseId: unknown): Promise<boolean> {
    requireOrg('courseReadableBy', organizationId);
    if (!isUuid(courseId)) return false;
    const course = oneOf<{ id: string; status: string }>(await supabase.from('academy_courses').select('id, status')
        .eq('organization_id', organizationId).eq('id', courseId).maybeSingle(), 'the course');
    if (!course) return false;
    if (course.status === 'published' || holds(viewer, 'academy:manage')) return true;
    if (!holds(viewer, 'academy:instruct')) return false;
    // isCourseStaff's instructor leg, read strictly: a failed read throws ("Couldn't load the picture."), never "not staff".
    const seat = oneOf<{ id: string }>(await supabase.from('academy_course_instructors').select('id')
        .eq('course_id', course.id).eq('user_id', viewer.userId).maybeSingle(), "the course's instructors");
    return seat !== null;
}

// `academy_lesson?id=`: one lesson's body and video link, for the lesson form on a course's Build. The map's
// academy:instruct stands in front; the reader admits only a viewer who may edit the lesson's course (assertCanEditCourse:
// a Learning Manager, or one of the course's instructors), and answers the ONE 404 (null here) to anyone else, for a lesson
// that is missing and for one of another org. It replaces v15's academy:get_course for the form. The body is projected for
// the reader (a link they may not read is withheld) through the player's own path (`lessonBodiesFor`, LESSON_BODY_SELECT),
// so the form and the player read the same columns the same way.
import { supabase } from '../../common.js';
import { SecurityDenial } from '../../../errors.js';
import type { AcademyLessonBody } from '../../../academyReads.js';
import type { WikiViewerCtx } from '../../wikiGate.js';
import { projectLessonContents } from '../../wikiReading.js';
import { assertCanEditCourse } from '../guards.js';
import { fanOut, holds, isId, oneOf, requireOrg, type AcademyViewer, type FanOutQuery } from './common.js';

/** A lesson's body and video link: the columns v15's get_course sent a lesson's editor for them, and the player reads. */
export const LESSON_BODY_SELECT = 'id, content, video_url';

/**
 * These lessons' bodies and video links, read exactly (their course's org asserted by the caller's read). The player's
 * (`academy_enrolment`) and the lesson form's (`academy_lesson`) one path.
 */
export async function lessonBodiesFor(
    organizationId: string, reader: WikiViewerCtx | null, lessonIds: readonly number[],
): Promise<Map<number, { content: string | null; videoUrl: string | null }>> {
    const rows = await fanOut<{ id: number; content: string | null; video_url: string | null }>('the lessons\' bodies', lessonIds, LESSON_BODY_SELECT,
        (chunk, cols, head) => supabase.from('academy_lessons').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('id', chunk) as unknown as FanOutQuery, ['id']);
    const projected = await projectLessonContents(organizationId, reader, rows.map((r) => ({ id: r.id, content: r.content ?? null })));
    return new Map(rows.map((r) => [r.id, { content: projected.get(r.id) ?? null, videoUrl: r.video_url ?? null }]));
}

export async function readAcademyLesson(organizationId: string, viewer: AcademyViewer, lessonId: number): Promise<AcademyLessonBody | null> {
    requireOrg('readAcademyLesson', organizationId);
    if (!isId(lessonId)) return null;
    // The lesson's course, through its module (neither carries an organization_id; the course's org is asserted below).
    const lesson = oneOf<{ module_id: number }>(await supabase.from('academy_lessons').select('module_id').eq('id', lessonId).maybeSingle(), 'the lesson');
    if (!lesson) return null;
    const mod = oneOf<{ course_id: string }>(await supabase.from('academy_modules').select('course_id').eq('id', lesson.module_id).maybeSingle(), 'the lesson\'s module');
    if (!mod) return null;
    try {
        // The writers' own guard: the course in this org, and the viewer a Learning Manager or one of its instructors.
        await assertCanEditCourse(organizationId, mod.course_id, viewer.userId, holds(viewer, 'academy:manage'));
    } catch (err) {
        if (err instanceof SecurityDenial) return null;
        throw err;
    }
    const body = (await lessonBodiesFor(organizationId, viewer.reader ?? null, [lessonId])).get(lessonId);
    return body ? { lessonId, content: body.content, videoUrl: body.videoUrl } : null;
}

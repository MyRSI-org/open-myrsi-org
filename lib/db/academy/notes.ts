// =============================================================================
// The player's My notes
// =============================================================================
// A member's note on a lesson is theirs alone: written for the dispatcher-forced userId, never read by an instructor or an
// officer, never exported, and it tells nobody (no notice, no realtime signal). The lesson is asserted in this org first
// (the opaque cross-org denial), and a note is written only on a lesson of a course the member holds an enrolment on that
// is not withdrawn (else the ONE 404's words). One note per member and lesson (033's unique key): a second save replaces
// the first. A body is 1 to LESSON_NOTE_MAX characters, never blank (033's CHECK, refused first in words, nothing
// written).

import { supabase, handleSupabaseError } from '../common.js';
import { LESSON_NOTE_MAX, noteFits } from '../../academy.js';
import { academyRefusal, lessonCourseInOrg, recordGone, wireId } from './guards.js';

/** Enrolments a note may hang from: any but a withdrawn one. */
const HOLDING = ['enrolled', 'in_progress', 'completed'];

function req(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
}

/** The lesson's course, in this org, on which the member holds an enrolment that is not withdrawn; else the ONE 404. */
async function assertOnLessonCourse(org: string, userId: number, lessonId: number): Promise<void> {
    const { courseId } = await lessonCourseInOrg(org, lessonId);
    const { data: runs, error } = await supabase.from('academy_sessions').select('id')
        .eq('organization_id', org).eq('course_id', courseId).order('id', { ascending: true }).limit(1_000);
    handleSupabaseError({ error, message: 'Failed to read the course' });
    const ids = ((runs ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (ids.length === 0) throw recordGone(org, { lessonId });
    const { data: mine, error: mineError } = await supabase.from('academy_enrollments').select('id')
        .eq('organization_id', org).eq('student_id', userId).in('status', HOLDING).in('session_id', ids).limit(1);
    handleSupabaseError({ error: mineError, message: 'Failed to read your enrolment' });
    if (((mine ?? []) as unknown[]).length === 0) throw recordGone(org, { lessonId });
}

/** academy:save_lesson_note (academy:view): the member's own note on a lesson, written or replaced. */
export async function saveLessonNote(organizationId: string, userId: number, rawLessonId: unknown, rawBody: unknown): Promise<{ lessonId: number; updatedAt: string }> {
    const org = req(organizationId, 'saveLessonNote');
    const lessonId = wireId(org, 'lessonId', rawLessonId);
    const body = typeof rawBody === 'string' ? rawBody.trim() : '';
    if (!noteFits(body, LESSON_NOTE_MAX)) throw academyRefusal(org, 'LESSON_NOTE_BAD', { lessonId });
    await assertOnLessonCourse(org, userId, lessonId);
    const updatedAt = new Date().toISOString();
    const replace = async (): Promise<boolean> => {
        const { data, error } = await supabase.from('academy_lesson_notes').update({ body, updated_at: updatedAt })
            .eq('organization_id', org).eq('user_id', userId).eq('lesson_id', lessonId).select('id');
        handleSupabaseError({ error, message: 'Failed to save your note' });
        return ((data ?? []) as unknown[]).length > 0;
    };
    if (await replace()) return { lessonId, updatedAt };
    const { error } = await supabase.from('academy_lesson_notes')
        .insert({ organization_id: org, user_id: userId, lesson_id: lessonId, body, updated_at: updatedAt });
    // Two saves racing: the other wrote the row first (the unique key), so this one replaces it.
    if (error && error.code === '23505' && await replace()) return { lessonId, updatedAt };
    handleSupabaseError({ error, message: 'Failed to save your note' });
    return { lessonId, updatedAt };
}

/** academy:delete_lesson_note (academy:view): the member's own note on a lesson, gone (none is not an error). */
export async function deleteLessonNote(organizationId: string, userId: number, rawLessonId: unknown): Promise<void> {
    const org = req(organizationId, 'deleteLessonNote');
    const lessonId = wireId(org, 'lessonId', rawLessonId);
    await lessonCourseInOrg(org, lessonId);
    const { error } = await supabase.from('academy_lesson_notes').delete()
        .eq('organization_id', org).eq('user_id', userId).eq('lesson_id', lessonId);
    handleSupabaseError({ error, message: 'Failed to delete your note' });
}

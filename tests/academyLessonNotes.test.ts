// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The player's My notes. The REAL writers against the row store (tests/fixtures/academyWorld.ts). A note is the member's
// own (the dispatcher-forced userId), on a lesson of this org (the opaque cross-org denial otherwise), of a course they
// hold an enrolment on that is not withdrawn (the ONE 404's words otherwise); 1 to 4,000 characters, never blank,
// refused in words before anything is written; a second save replaces the first; it tells nobody.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, seedPassingOutline, enrolment, ORG, U } = await import('./fixtures/academyWorld');
const { saveLessonNote, deleteLessonNote } = await import('../lib/db/academy/notes');
const { ACADEMY_WORDS, LESSON_NOTE_MAX } = await import('../lib/academy');

const notes = () => world.store.tables.academy_lesson_notes;
const LESSON = 11;
const FOREIGN_LESSON = 99;

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    const t = world.store.tables;
    t.academy_lesson_notes = [];
    t.academy_enrollments.push(enrolment('e1', U.student, { status: 'in_progress' }), enrolment('e2', U.student2, { status: 'withdrawn' }));
    // Another org's course, module and lesson.
    t.academy_courses.push({ id: 'cx', organization_id: 'org-other', title: 'Theirs', status: 'published', access: 'open', delivery: 'cohort', certification_id: null, created_by: 900 });
    t.academy_modules.push({ id: 9, course_id: 'cx', title: 'Theirs', sort_order: 1 });
    t.academy_lessons.push({ id: FOREIGN_LESSON, module_id: 9, title: 'Theirs', sort_order: 1 });
});

describe('My notes: the member\'s own, on a course they are on', () => {
    it('saves a note, and a second save replaces it: one row, theirs, in this org; nobody is told', async () => {
        await saveLessonNote(ORG, U.student, LESSON, '  Seal first, then stabilise.  ');
        expect(notes()).toHaveLength(1);
        expect(notes()[0]).toMatchObject({ organization_id: ORG, user_id: U.student, lesson_id: LESSON, body: 'Seal first, then stabilise.' });
        await saveLessonNote(ORG, U.student, LESSON, 'Check the compartment is worth keeping.');
        expect(notes()).toHaveLength(1);
        expect(notes()[0].body).toBe('Check the compartment is worth keeping.');
        expect(world.broadcasts).toEqual([]);
        expect(world.store.tables.notifications).toEqual([]);
    });

    it('a lesson of a course they are not on, or left, is the ONE 404 in its words; nothing written', async () => {
        await expect(saveLessonNote(ORG, 77, LESSON, 'a note')).rejects.toThrow(ACADEMY_WORDS.RECORD_GONE.words);
        await expect(saveLessonNote(ORG, U.student2, LESSON, 'a note')).rejects.toThrow(ACADEMY_WORDS.RECORD_GONE.words);
        expect(notes()).toEqual([]);
    });

    it('another org\'s lesson, or a lesson id that is not one, is the opaque cross-org denial; nothing written', async () => {
        await expect(saveLessonNote(ORG, U.student, FOREIGN_LESSON, 'a note')).rejects.toThrow('Course does not belong to this organisation.');
        // A lesson id that is no id is the ONE 404 (tests/academyWireIdGone.test.ts).
        await expect(saveLessonNote(ORG, U.student, '11', 'a note')).rejects.toThrow(ACADEMY_WORDS.RECORD_GONE.words);
        await expect(deleteLessonNote(ORG, U.student, FOREIGN_LESSON)).rejects.toThrow('Course does not belong to this organisation.');
        expect(notes()).toEqual([]);
    });

    it('a blank note, or one over 4,000 characters, is refused in words before anything is read', async () => {
        const from = world.store.calls.length;
        for (const body of ['', '   \n\t ', 'x'.repeat(LESSON_NOTE_MAX + 1), 42]) {
            await expect(saveLessonNote(ORG, U.student, LESSON, body)).rejects.toThrow(ACADEMY_WORDS.LESSON_NOTE_BAD.words);
        }
        expect(world.store.calls.slice(from)).toEqual([]);
        await saveLessonNote(ORG, U.student, LESSON, 'x'.repeat(LESSON_NOTE_MAX));
        expect(notes()).toHaveLength(1);
    });

    it('delete removes the member\'s own note only', async () => {
        notes().push({ id: 'n-other', organization_id: ORG, user_id: U.student2, lesson_id: LESSON, body: 'theirs', updated_at: '2026-10-01T00:00:00.000Z' });
        await saveLessonNote(ORG, U.student, LESSON, 'mine');
        await deleteLessonNote(ORG, U.student, LESSON);
        expect(notes().map((n) => n.body)).toEqual(['theirs']);
    });

    it('needs an org: the writer refuses to run without one', async () => {
        await expect(saveLessonNote('', U.student, LESSON, 'a note')).rejects.toThrow('organizationId is required');
        await expect(deleteLessonNote('', U.student, LESSON)).rejects.toThrow('organizationId is required');
    });
});

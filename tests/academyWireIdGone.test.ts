// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Academy refuses a value that is no id with the ONE 404 every other guard gives (recordGoneDenial; 404, "That is no longer
// available.", one audit record with no value in it), never the cross-org audit and a 500 in old words. Through the REAL
// lesson-note writer (saveLessonNote) over the Academy row store.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, seedPassingOutline, enrolment, ORG, U } = await import('./fixtures/academyWorld');
const { saveLessonNote } = await import('../lib/db/academy/notes');
const { RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

const LESSON = 11;

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    world.store.tables.academy_lesson_notes = [];
    world.store.tables.academy_enrollments.push(enrolment('e1', U.student, { status: 'in_progress' }));
});

describe('A value that is no id is the one 404', () => {
    it('a string, a fraction, a negative or an object as the lesson id: 404, its words, one record naming no value; nothing written', async () => {
        for (const raw of ['11', 11.5, -3, { id: 11 }]) {
            const err = await saveLessonNote(ORG, U.student, raw, 'a note').catch((e: unknown) => e);
            expect(err).toBeInstanceOf(RenderableDenial);
            const d = err as InstanceType<typeof RenderableDenial>;
            expect(d.httpStatus).toBe(404);
            expect(d.message).toBe(RECORD_GONE_WORDS);
            expect(d.auditEvent).toBe('authz.not_found.denied');
            expect(d.auditFields).toEqual({ organizationId: ORG, fn: 'wireId', lessonId: null });
        }
        expect(world.store.tables.academy_lesson_notes).toEqual([]);
    });

    it('a valid id: written as today', async () => {
        await saveLessonNote(ORG, U.student, LESSON, 'Seal first.');
        expect(world.store.tables.academy_lesson_notes).toHaveLength(1);
    });
});

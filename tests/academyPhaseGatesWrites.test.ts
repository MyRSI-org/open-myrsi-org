// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The phase gates writes (1h's "Editing is frozen")
// =============================================================================
// In review (`pending_approval`) every outline write (modules, lessons, competencies, links, order) and every settings
// write (details, requirements, instructors, award, how it runs) is refused in words, for an author and for a Learning
// Manager alike, and writes nothing; deciding and archiving still work. On a published course the writer applies the
// change in memory and refuses one that would newly fail a check, in words naming it, and takes one that would not.
// The REAL writers against the row store (tests/fixtures/academyWorld.ts).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, seedPassingOutline, ORG, C1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const build = await import('../lib/db/academy/build');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const FROZEN = 'Editing is frozen until a Learning Manager decides.';

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    t().academy_outcomes.push({ id: 22, course_id: C1, title: 'Second', required: false, sort_order: 20 });
});

function writes(actor: number, manager: boolean): Array<[string, () => Promise<unknown>]> {
    return [
        ['update_course', () => academy.updateCourse(ORG, C1, actor, manager, { title: 'Renamed' })],
        ['create_module', () => academy.createModule(ORG, C1, actor, manager, { title: 'M2' })],
        ['update_module', () => academy.updateModule(ORG, 1, actor, manager, { title: 'M1b' })],
        ['delete_module', () => academy.deleteModule(ORG, 1, actor, manager)],
        ['create_lesson', () => academy.createLesson(ORG, 1, actor, manager, { title: 'L2', outcomeIds: [21] })],
        ['update_lesson', () => academy.updateLesson(ORG, 11, actor, manager, { title: 'L1b' })],
        ['delete_lesson', () => academy.deleteLesson(ORG, 11, actor, manager)],
        ['create_outcome', () => academy.createOutcome(ORG, C1, actor, manager, { title: 'O3' })],
        ['update_outcome', () => academy.updateOutcome(ORG, 22, actor, manager, { title: 'O2b' })],
        ['delete_outcome', () => academy.deleteOutcome(ORG, 22, actor, manager)],
        ['reorder_modules', () => academy.reorderModules(ORG, C1, [1], actor, manager)],
        ['reorder_lessons', () => academy.reorderLessons(ORG, 1, [11], actor, manager)],
        ['reorder_outcomes', () => academy.reorderOutcomes(ORG, C1, [21, 22], actor, manager)],
        ['link', () => build.linkLessonOutcome(ORG, 11, 22, true, actor, manager)],
        ['unlink', () => build.linkLessonOutcome(ORG, 11, 21, false, actor, manager)],
        ['set_course_requirements', () => build.setCourseRequirements(ORG, C1, actor, manager, { unitId: 3, requirements: [{ kind: 'certification', certificationId: 5 }] })],
        ['add_course_instructors', () => academy.addCourseInstructors(ORG, C1, [U.manager2], actor, manager)],
        ['remove_course_instructor', () => academy.removeCourseInstructor(ORG, C1, U.instructor, actor, manager)],
        ...(manager ? [
            ['set_course_certification', () => academy.setCourseCertification(ORG, C1, 5, actor, true)],
            ['set_course_delivery', () => build.setCourseDelivery(ORG, C1, 'self_paced', actor)],
        ] as Array<[string, () => Promise<unknown>]> : []),
    ];
}

describe('in review, every outline and settings write is refused in words, and writes nothing', () => {
    for (const [who, actor, manager] of [['an author', U.instructor, false], ['a Learning Manager', U.manager, true]] as const) {
        it(`${who}: each write refused with COURSE_IN_REVIEW (409)`, async () => {
            course().status = 'pending_approval';
            const cases = writes(actor, manager);
            expect(cases.length).toBeGreaterThanOrEqual(manager ? 20 : 18);
            for (const [name, write] of cases) {
                const before = world.store.writes().length;
                const e = await caught(write());
                expect(e, name).toBeInstanceOf(RenderableDenial);
                expect(e, name).toMatchObject({ clientCode: 'COURSE_IN_REVIEW', httpStatus: 409 });
                expect((e as Error).message, name).toBe(FROZEN);
                expect(world.store.writes().slice(before), name).toEqual([]);
                expect(world.rpcCalls.filter((c) => c.fn === 'academy_set_delivery'), name).toEqual([]);
            }
        });
    }

    it('the same writes, each on a fresh draft, go through (the gate is the phase, not the writer)', async () => {
        const count = writes(U.manager, true).length;
        for (let i = 0; i < count; i++) {
            resetAcademyWorld();
            seedPassingOutline();
            t().academy_outcomes.push({ id: 22, course_id: C1, title: 'Second', required: false, sort_order: 20 });
            course().status = 'draft';
            t().academy_sessions[0].status = 'cancelled';
            const [name, write] = writes(U.manager, true)[i];
            expect(await caught(write()), name).toBeNull();
        }
    });

    it('deciding still works: Publish and Return', async () => {
        course().status = 'pending_approval';
        await academy.rejectCourse(ORG, C1, U.manager, 'Link module two');
        expect(course().status).toBe('draft');
        course().status = 'pending_approval';
        await academy.approveCourse(ORG, C1, U.manager, null);
        expect(course().status).toBe('published');
    });

    it('archiving still works (with no dated run open)', async () => {
        course().status = 'pending_approval';
        t().academy_sessions[0].status = 'completed';
        await academy.setCourseArchived(ORG, C1, true);
        expect(course().status).toBe('archived');
    });
});

describe('a published course refuses a change that would fail a check, and takes one that would not', () => {
    const refusedWith = async (p: Promise<unknown>, words: string) => {
        const before = world.store.writes().length;
        const e = await caught(p);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'WOULD_FAIL_CHECK', httpStatus: 409 });
        expect((e as Error).message).toBe(words);
        expect(world.store.writes().slice(before)).toEqual([]);
    };
    const would = (what: string) => `That change would stop this course passing its checks: ${what}.`;

    beforeEach(() => { course().status = 'published'; });

    it('deleting the only lesson, or the only module', async () => {
        await refusedWith(academy.deleteLesson(ORG, 11, U.instructor, false), would('it needs a module with a lesson in it'));
        await refusedWith(academy.deleteModule(ORG, 1, U.instructor, false), would('it needs a module with a lesson in it'));
        expect(t().academy_lessons.map((l) => l.id)).toEqual([11]);
    });

    it('unlinking a lesson\'s only competency; linking another is taken, then the first unlink is too', async () => {
        await refusedWith(build.linkLessonOutcome(ORG, 11, 21, false, U.instructor, false), would('every lesson must teach a competency (Lesson 11)'));
        await build.linkLessonOutcome(ORG, 11, 22, true, U.instructor, false);
        await build.linkLessonOutcome(ORG, 11, 21, false, U.instructor, false);
        expect(t().academy_lesson_outcomes.map((l) => [l.lesson_id, l.outcome_id])).toEqual([[11, 22]]);
    });

    it('a new lesson teaching nothing is refused; one linked in its create is taken, with its link', async () => {
        await refusedWith(academy.createLesson(ORG, 1, U.instructor, false, { title: 'Bandaging' }), would('every lesson must teach a competency (Bandaging)'));
        await academy.createLesson(ORG, 1, U.instructor, false, { title: 'Bandaging', outcomeIds: [21] });
        const made = t().academy_lessons.find((l) => l.title === 'Bandaging')!;
        expect(t().academy_lesson_outcomes.filter((l) => l.lesson_id === made.id).map((l) => l.outcome_id)).toEqual([21]);
    });

    it('the last required competency made optional, or deleted', async () => {
        await refusedWith(academy.updateOutcome(ORG, 21, U.instructor, false, { required: false }), would('it needs a required competency'));
        await refusedWith(academy.deleteOutcome(ORG, 21, U.instructor, false),
            would('it needs a required competency; every lesson must teach a competency (Lesson 11)'));
        // An optional one goes.
        await academy.deleteOutcome(ORG, 22, U.instructor, false);
        expect(t().academy_outcomes.map((o) => o.id)).toEqual([21]);
    });

    it('removing the only instructor who can run it; with a second one, the removal is taken', async () => {
        await refusedWith(academy.removeCourseInstructor(ORG, C1, U.instructor, U.manager, true), would('it needs an instructor who can run it'));
        await academy.addCourseInstructors(ORG, C1, [U.manager2], U.manager, true);
        await academy.removeCourseInstructor(ORG, C1, U.instructor, U.manager, true);
        expect(t().academy_course_instructors.map((r) => r.user_id)).toEqual([U.manager2]);
    });

    it('a change that cannot fail a check is taken (details, order, a new competency)', async () => {
        await academy.updateCourse(ORG, C1, U.instructor, false, { title: 'Field Medicine II' });
        await academy.createOutcome(ORG, C1, U.instructor, false, { title: 'Triage' });
        await academy.reorderOutcomes(ORG, C1, [22, 21], U.instructor, false);
        expect(course().title).toBe('Field Medicine II');
    });

    it('a check the course already fails (published before v16) refuses only a change that makes it worse', async () => {
        t().academy_lessons.push({ id: 12, module_id: 1, title: 'Old lesson', sort_order: 20 });
        // Still failing on Old lesson alone: a title edit and a new competency are taken.
        await academy.updateLesson(ORG, 12, U.instructor, false, { title: 'Old lesson, revised' });
        await academy.createOutcome(ORG, C1, U.instructor, false, { title: 'Triage' });
        // A second lesson teaching nothing makes it worse: refused.
        await refusedWith(academy.createLesson(ORG, 1, U.instructor, false, { title: 'Another' }),
            would('every lesson must teach a competency (Old lesson, revised, Another)'));
        // Mending it is taken.
        await build.linkLessonOutcome(ORG, 12, 21, true, U.instructor, false);
    });

    it('how it runs: a move that would leave it failing is refused before the function is called', async () => {
        course().delivery = 'assessment';
        t().academy_modules = [];
        t().academy_lessons = [];
        t().academy_lesson_outcomes = [];
        t().academy_sessions[0].status = 'cancelled';
        await refusedWith(build.setCourseDelivery(ORG, C1, 'cohort', U.manager), would('it needs a module with a lesson in it'));
        expect(world.rpcCalls).toEqual([]);
    });

    // The checks compare ids as numbers; PostgREST would coerce a "1" and write it. Each change kind, its id a string
    // (and `required` as anything but a boolean), is refused before any read the checks make, and writes nothing.
    it('an id sent as a string, or `required` as anything but a boolean, is refused for every change kind', async () => {
        const S = (n: number) => String(n) as unknown as number;
        // A value that is no id is the ONE 404 (lib/db/academy/guards.ts wireId).
        const COURSE = 'That is no longer available.';
        const cases: Array<[string, () => Promise<unknown>, string]> = [
            ['delete_module', () => academy.deleteModule(ORG, S(1), U.instructor, false), COURSE],
            ['delete_lesson', () => academy.deleteLesson(ORG, S(11), U.instructor, false), COURSE],
            ['add_lesson', () => academy.createLesson(ORG, S(1), U.instructor, false, { title: 'Unlinked' }), COURSE],
            ['delete_outcome', () => academy.deleteOutcome(ORG, S(21), U.instructor, false), COURSE],
            ['set_required (id)', () => academy.updateOutcome(ORG, S(21), U.instructor, false, { required: false }), COURSE],
            // Its own guard, outside wireId: the cross-org words still.
            ['unlink', () => build.linkLessonOutcome(ORG, S(11), 21, false, U.instructor, false), 'Course does not belong to this organisation.'],
            ['remove_instructor', () => academy.removeCourseInstructor(ORG, C1, S(U.instructor), U.manager, true), COURSE],
        ];
        for (const [name, write, words] of cases) {
            const before = world.store.writes().length;
            const e = await caught(write());
            expect(e, name).toBeInstanceOf(SecurityDenial);
            expect((e as Error).message, name).toBe(words);
            expect(world.store.writes().slice(before), name).toEqual([]);
        }
        for (const required of [0, null, 'false']) {
            const before = world.store.writes().length;
            const e = await caught(academy.updateOutcome(ORG, 21, U.instructor, false, { required: required as unknown as boolean }));
            expect((e as Error).message, String(required)).toBe('Whether a competency is required is a yes or a no.');
            expect(world.store.writes().slice(before)).toEqual([]);
        }
        expect(t().academy_modules.map((m) => m.id)).toEqual([1]);
        expect(t().academy_lessons.map((l) => l.id)).toEqual([11]);
        expect(t().academy_outcomes.map((o) => [o.id, o.required])).toEqual([[21, true], [22, false]]);
        expect(t().academy_course_instructors.map((r) => r.user_id)).toEqual([U.instructor]);
    });
});

describe('just an assessment takes no modules or lessons', () => {
    it('a module or a lesson written on one is refused in words', async () => {
        course().status = 'draft';
        course().delivery = 'assessment';
        const e = await caught(academy.createModule(ORG, C1, U.instructor, false, { title: 'M' }));
        expect(e).toMatchObject({ clientCode: 'ASSESSMENT_NO_LESSONS', httpStatus: 409, message: 'An assessment has no lessons.' });
        const l = await caught(academy.createLesson(ORG, 1, U.instructor, false, { title: 'L', outcomeIds: [21] }));
        expect(l).toMatchObject({ clientCode: 'ASSESSMENT_NO_LESSONS' });
        expect(t().academy_modules).toHaveLength(1);
        expect(t().academy_lessons).toHaveLength(1);
    });

    it('a course can be created as one, gated like a cohort', async () => {
        const made = await academy.createCourse(ORG, U.instructor, { title: 'Check ride', delivery: 'assessment' });
        expect(t().academy_courses.find((c) => c.id === made.id)).toMatchObject({ delivery: 'assessment', access: 'gated', status: 'draft' });
    });
});

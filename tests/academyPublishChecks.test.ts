// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The five publish checks refuse on Submit AND on Publish, the same refusal in the same words. The REAL writers
// (lib/db/academy.ts, lib/db/academy/build.ts) against the row store (tests/fixtures/academyWorld.ts): a course
// failing exactly one check is refused by both paths with one sentence naming it, and nothing moves; a passing
// course (and just an assessment, whose two lesson checks are "not needed") goes through. A read the checks rest on
// that fails refuses in words, never judges on a part.
// =============================================================================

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

const { resetAcademyWorld, world, seedPassingOutline, openOwed, ORG, C1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { COURSE_UNCHECKABLE } = await import('../lib/db/academy/build');
const { RenderableDenial } = await import('../lib/errors');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
});

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };

/** Submit (an author) and Publish (a manager), each from its own stage; both must refuse with `words`, moving nothing. */
async function bothRefuse(words: string): Promise<void> {
    course().status = 'draft';
    const onSubmit = await caught(academy.submitCourseForApproval(ORG, C1, U.instructor, false));
    expect(course().status).toBe('draft');
    expect(openOwed('academy_course_review', C1)).toEqual([]);
    course().status = 'pending_approval';
    const onPublish = await caught(academy.approveCourse(ORG, C1, U.manager, null));
    expect(course().status).toBe('pending_approval');
    expect(t().academy_course_reviews).toEqual([]);
    for (const e of [onSubmit, onPublish]) {
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'PUBLISH_CHECKS', httpStatus: 409 });
        expect((e as Error).message).toBe(words);
    }
}

describe('the same five checks refuse Submit and Publish, in the same words', () => {
    it('1: a module with a lesson in it', async () => {
        t().academy_lessons = [];
        t().academy_lesson_outcomes = [];
        await bothRefuse("This course can't be published yet: it needs a module with a lesson in it.");
    });

    it('2: a required competency', async () => {
        t().academy_outcomes[0].required = false;
        await bothRefuse("This course can't be published yet: it needs a required competency.");
    });

    it('3: an instructor who can run it (holding academy:instruct, by the permission set)', async () => {
        world.instructors = [];
        world.managers = [];
        await bothRefuse("This course can't be published yet: it needs an instructor who can run it.");
    });

    it('4: every lesson linked to a competency, naming the lessons that teach nothing', async () => {
        t().academy_lessons.push({ id: 12, module_id: 1, title: 'Lesson 12', sort_order: 20 });
        await bothRefuse("This course can't be published yet: every lesson must teach a competency (Lesson 12).");
    });

    it('4: a lesson linked only to another course\'s competency teaches nothing here', async () => {
        t().academy_lesson_outcomes = [{ id: 'lo9', organization_id: ORG, lesson_id: 11, outcome_id: 99 }];
        await bothRefuse("This course can't be published yet: every lesson must teach a competency (Lesson 11).");
    });

    it('5: the certificate it awards still exists', async () => {
        course().certification_id = 77;
        await bothRefuse("This course can't be published yet: the certification it awards no longer exists.");
    });

    it('several failing checks are named together, once each', async () => {
        t().academy_outcomes[0].required = false;
        course().certification_id = 77;
        await bothRefuse("This course can't be published yet: it needs a required competency; the certification it awards no longer exists.");
    });
});

describe('a course that passes goes through both', () => {
    it('Submit moves it to review (owed to the managers); Publish publishes it', async () => {
        course().status = 'draft';
        await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
        expect(course().status).toBe('pending_approval');
        expect(openOwed('academy_course_review', C1).map((r) => r.user_id)).toEqual([U.manager, U.manager2]);
        await academy.approveCourse(ORG, C1, U.manager, null);
        expect(course().status).toBe('published');
    });

    it('just an assessment: no lessons, the two lesson checks not needed, still needs its competency and instructor', async () => {
        course().delivery = 'assessment';
        t().academy_modules = [];
        t().academy_lessons = [];
        t().academy_lesson_outcomes = [];
        course().status = 'draft';
        await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
        expect(course().status).toBe('pending_approval');
        t().academy_outcomes[0].required = false;
        const e = await caught(academy.approveCourse(ORG, C1, U.manager, null));
        expect((e as Error).message).toBe("This course can't be published yet: it needs a required competency.");
    });
});

describe('a check that cannot be read refuses in words', () => {
    it('a failed link read is "couldn\'t be checked", never a pass or a named failure', async () => {
        world.store.fail = (c) => (c.table === 'academy_lesson_outcomes' ? { code: '57014', message: 'timeout' } : null);
        course().status = 'draft';
        await expect(academy.submitCourseForApproval(ORG, C1, U.instructor, false)).rejects.toThrow(COURSE_UNCHECKABLE);
        expect(course().status).toBe('draft');
    });

    it('a failed instructor lookup is "couldn\'t be checked", never "needs an instructor"', async () => {
        world.holdersFail = true;
        course().status = 'pending_approval';
        await expect(academy.approveCourse(ORG, C1, U.manager, null)).rejects.toThrow(COURSE_UNCHECKABLE);
        expect(course().status).toBe('pending_approval');
    });
});

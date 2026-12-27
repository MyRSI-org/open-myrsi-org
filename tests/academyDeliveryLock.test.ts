// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// How a course runs, and the lock
// =============================================================================
// academy:set_course_delivery is a Learning Manager's (academy:manage at the dispatcher; an instructor's
// update_course still refuses a delivery). The db layer goes through academy_set_delivery (033), which locks the
// course and every run of it and is the only judge of "anyone enrolled": the writer answers with the function's
// verdict, in words, and writes no course column itself, so `access` (who may take a seat) is never touched. The
// function is modelled in tests/fixtures/academyWorld.ts; a seat claim that wins the lock lands in
// `beforeSetDelivery`, after every read the writer made.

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

const { resetAcademyWorld, world, seedPassingOutline, enrolment, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { setCourseDelivery } = await import('../lib/db/academy/build');
const { fullPermissionMap } = await import('../api/services');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { RenderableDenial } = await import('../lib/errors');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const refused = async (p: Promise<unknown>, code: string, words: string) => {
    const e = await caught(p);
    expect(e).toBeInstanceOf(RenderableDenial);
    expect(e).toMatchObject({ clientCode: code, httpStatus: 409 });
    expect((e as Error).message).toBe(words);
};
/** No course column is written by the TS side: every change is the function's. */
const noCourseWrite = () => expect(world.store.writes().filter((c) => c.table === 'academy_courses')).toEqual([]);

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
});

describe('a Learning Manager\'s act, never an instructor\'s', () => {
    it('the dispatcher gates it on academy:manage, which academy:instruct does not satisfy', () => {
        expect(fullPermissionMap['academy:set_course_delivery']).toBe('academy:manage');
        expect(permissionSatisfied(['academy:view', 'academy:instruct'], fullPermissionMap['academy:set_course_delivery'])).toBe(false);
        expect(permissionSatisfied(['academy:manage'], fullPermissionMap['academy:set_course_delivery'])).toBe(true);
    });

    it('an instructor\'s update_course still refuses a delivery, writing nothing', async () => {
        course().status = 'draft';
        await expect(academy.updateCourse(ORG, C1, U.instructor, false, { delivery: 'self_paced' })).rejects.toThrow(/Only a Learning Manager can change the format/);
        noCourseWrite();
        expect(world.rpcCalls).toEqual([]);
    });
});

describe('through academy_set_delivery: access never written', () => {
    it('the call carries the course, the way and the actor, and nothing about access', async () => {
        course().status = 'draft';
        t().academy_sessions[0].status = 'cancelled';
        course().access = 'gated';
        const r = await setCourseDelivery(ORG, C1, 'self_paced', U.manager);
        expect(r).toEqual({ delivery: 'self_paced', changed: true });
        expect(world.rpcCalls).toEqual([{ fn: 'academy_set_delivery', args: { p_org: ORG, p_course: C1, p_delivery: 'self_paced', p_actor: U.manager } }]);
        expect(course()).toMatchObject({ delivery: 'self_paced', access: 'gated' });
        noCourseWrite();
    });

    it('the same way again changes nothing', async () => {
        course().status = 'draft';
        expect(await setCourseDelivery(ORG, C1, 'cohort', U.manager)).toEqual({ delivery: 'cohort', changed: false });
    });

    it('a way that is not one of the three is refused before the function', async () => {
        await expect(setCourseDelivery(ORG, C1, 'open', U.manager)).rejects.toThrow('A course runs as a cohort, self-paced, or as just an assessment.');
        expect(world.rpcCalls).toEqual([]);
    });
});

describe('refused once anyone has enrolled or asked (DELIVERY_LOCKED)', () => {
    it('an enrolment on any run, a withdrawn one too', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        t().academy_sessions[0].status = 'cancelled';
        await refused(setCourseDelivery(ORG, C1, 'self_paced', U.manager), 'DELIVERY_LOCKED', 'The format is locked once members have enrolled.');
        expect(course().delivery).toBe('cohort');
    });

    it('an ask, in any state', async () => {
        t().academy_enrollment_requests.push({ id: 'rq1', organization_id: ORG, session_id: S1, student_id: U.student, status: 'denied' });
        await refused(setCourseDelivery(ORG, C1, 'assessment', U.manager), 'DELIVERY_LOCKED', 'The format is locked once members have enrolled.');
        expect(course().delivery).toBe('cohort');
    });

    it('the race: a seat claimed after every read the writer made still locks it (the function\'s verdict, under its lock)', async () => {
        t().academy_sessions[0].status = 'cancelled';
        world.beforeSetDelivery = () => { t().academy_enrollments.push(enrolment('e-raced', U.student2)); };
        await refused(setCourseDelivery(ORG, C1, 'self_paced', U.manager), 'DELIVERY_LOCKED', 'The format is locked once members have enrolled.');
        expect(course().delivery).toBe('cohort');
        expect(t().academy_sessions.filter((s) => s.is_implicit)).toEqual([]);
    });
});

describe('the implicit run: made and removed by the function', () => {
    it('a published course moved to self-paced gets its open implicit run; moved back, it goes', async () => {
        t().academy_sessions[0].status = 'cancelled';
        await setCourseDelivery(ORG, C1, 'self_paced', U.manager);
        const implicit = t().academy_sessions.filter((s) => s.is_implicit);
        expect(implicit).toHaveLength(1);
        expect(implicit[0]).toMatchObject({ course_id: C1, enrollment_open: true, status: 'in_progress', created_by: U.manager });
        expect(world.broadcasts).toContainEqual({ event: 'academy_update', payload: { kind: 'run', sessionId: implicit[0].id } });
        await setCourseDelivery(ORG, C1, 'cohort', U.manager);
        expect(t().academy_sessions.filter((s) => s.is_implicit)).toEqual([]);
        expect(world.broadcasts).toContainEqual({ event: 'academy_update', payload: { kind: 'run', sessionId: implicit[0].id } });
    });

    it('a draft moved to self-paced gets none (publishing makes it)', async () => {
        course().status = 'draft';
        t().academy_sessions[0].status = 'cancelled';
        await setCourseDelivery(ORG, C1, 'self_paced', U.manager);
        expect(t().academy_sessions.filter((s) => s.is_implicit)).toEqual([]);
    });
});

describe('the function\'s other refusals, in words', () => {
    it('to an assessment while a module exists', async () => {
        course().status = 'draft';
        await refused(setCourseDelivery(ORG, C1, 'assessment', U.manager), 'DELIVERY_HAS_MODULES', "Assessment-only courses can't have lessons. Remove the modules first.");
    });

    it('to self-paced while a dated run is not cancelled', async () => {
        course().status = 'draft';
        await refused(setCourseDelivery(ORG, C1, 'self_paced', U.manager), 'DELIVERY_HAS_RUNS', "Cancel this course's runs first.");
        expect(course().delivery).toBe('cohort');
    });

    it('in review: frozen, the function never called', async () => {
        course().status = 'pending_approval';
        await refused(setCourseDelivery(ORG, C1, 'self_paced', U.manager), 'COURSE_IN_REVIEW', 'Editing is locked while the course is in review.');
        expect(world.rpcCalls).toEqual([]);
    });
});

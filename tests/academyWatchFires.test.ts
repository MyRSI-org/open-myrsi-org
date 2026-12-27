// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Watches and their firing
// =============================================================================
// A watch is a member's own, on a published course ("Tell me when it opens") or one of its runs ("Set reminder"). It
// fires when an intake opens: a run created open (the implicit run a published course moved to self-paced included),
// or a run's enrolment switched on. Never on a course published (a watch needs a published course, and the implicit
// run publishing makes is not an intake anyone asked about). The watches are claimed (deleted) as they fire, so each is
// told once; the actor is not told of their own act; a Client or a member who is gone (their watches go) hears nothing. The REAL writers against the row store (tests/fixtures/academyWorld.ts).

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

const { resetAcademyWorld, world, seedPassingOutline, rowsOf, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { watchCourse, unwatchCourse, setCourseDelivery } = await import('../lib/db/academy/build');
const { academyMemberGone } = await import('../lib/db/academy/gone');
const { RenderableDenial } = await import('../lib/errors');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];
const intake = () => rowsOf('academy_intake_open');
const watchers = () => t().academy_course_watches.map((w) => [w.user_id, w.session_id ?? null]);

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    t().academy_sessions[0].enrollment_open = false;
});

describe('an intake opening fires the watches, once', () => {
    it('a run created open: the course\'s watchers are told (subject the new run) and their watches consumed', async () => {
        await watchCourse(ORG, U.student, C1);
        await watchCourse(ORG, U.student2, C1);
        const run = await academy.createSession(ORG, C1, U.instructor, false, { title: 'Run two' });
        expect(intake().map((r) => [r.user_id, r.source_id])).toEqual([[U.student, run.id], [U.student2, run.id]]);
        expect(intake()[0]).toMatchObject({ kind: 'fyi', category: 'about_me', title: 'Enrolment open', body: 'Field Medicine is open for enrolment.' });
        expect(watchers()).toEqual([]);
        // Another run created open finds no watch left: nobody is told twice.
        await academy.createSession(ORG, C1, U.instructor, false, { title: 'Run three' });
        expect(intake()).toHaveLength(2);
    });

    it('a run created closed fires nothing; switching its enrolment on fires; switching it on again fires nothing', async () => {
        await watchCourse(ORG, U.student, C1);
        const run = await academy.createSession(ORG, C1, U.instructor, false, { title: 'Run two', enrollmentOpen: false });
        expect(intake()).toEqual([]);
        expect(watchers()).toEqual([[U.student, null]]);
        await academy.updateSession(ORG, run.id, U.instructor, false, { enrollmentOpen: true });
        expect(intake().map((r) => [r.user_id, r.source_id])).toEqual([[U.student, run.id]]);
        await watchCourse(ORG, U.student2, C1);
        await academy.updateSession(ORG, run.id, U.instructor, false, { enrollmentOpen: true });
        expect(intake()).toHaveLength(1);
        expect(watchers()).toEqual([[U.student2, null]]);
    });

    it('a run\'s own watch fires with that run; another run\'s watch is left', async () => {
        t().academy_sessions.push({ ...t().academy_sessions[0], id: 's2', title: 'Run two' });
        await watchCourse(ORG, U.student, C1, S1);
        await watchCourse(ORG, U.student2, C1, 's2');
        await academy.updateSession(ORG, S1, U.instructor, false, { enrollmentOpen: true });
        expect(intake().map((r) => [r.user_id, r.source_id])).toEqual([[U.student, S1]]);
        expect(watchers()).toEqual([[U.student2, 's2']]);
    });

    it('an edit that does not switch enrolment on fires nothing', async () => {
        await watchCourse(ORG, U.student, C1);
        await academy.updateSession(ORG, S1, U.instructor, false, { title: 'Run one, room B' });
        await academy.updateSession(ORG, S1, U.instructor, false, { enrollmentOpen: false });
        expect(intake()).toEqual([]);
        expect(watchers()).toEqual([[U.student, null]]);
    });

    it('the actor\'s own watch is consumed and they are not told; a Client or a member gone is not told', async () => {
        t().academy_course_watches.push(
            { id: 'w-actor', organization_id: ORG, course_id: C1, session_id: null, user_id: U.instructor },
            { id: 'w-client', organization_id: ORG, course_id: C1, session_id: null, user_id: U.client },
        );
        await watchCourse(ORG, U.student, C1);
        // A permanent ban runs academyMemberGone and leaves the users row as it was: their watches go with their work.
        await watchCourse(ORG, U.student2, C1, S1);
        await watchCourse(ORG, U.student2, C1);
        await academyMemberGone(ORG, U.student2);
        expect(t().users.find((u) => u.id === U.student2)).toMatchObject({ deleted_at: null });
        expect(watchers().filter(([u]) => u === U.student2)).toEqual([]);
        await academy.updateSession(ORG, S1, U.instructor, false, { enrollmentOpen: true });
        expect(intake().map((r) => r.user_id)).toEqual([U.student]);
        expect(watchers()).toEqual([]);
    });
});

describe('a published course moved to self-paced: its implicit run is created open, so its watchers are told', () => {
    it('the move makes the open implicit run and fires the course\'s watches (the actor not told)', async () => {
        t().academy_sessions[0].status = 'cancelled';
        await watchCourse(ORG, U.student, C1);
        t().academy_course_watches.push({ id: 'w-mgr', organization_id: ORG, course_id: C1, session_id: null, user_id: U.manager });
        await setCourseDelivery(ORG, C1, 'self_paced', U.manager);
        const implicit = t().academy_sessions.filter((s) => s.is_implicit);
        expect(implicit).toHaveLength(1);
        expect(implicit[0]).toMatchObject({ enrollment_open: true });
        expect(intake().map((r) => [r.user_id, r.source_id])).toEqual([[U.student, implicit[0].id]]);
        expect(watchers()).toEqual([]);
    });
});

describe('never on a course published', () => {
    it('publishing a self-paced course makes its open implicit run and tells no watcher', async () => {
        course().status = 'pending_approval';
        course().delivery = 'self_paced';
        t().academy_sessions = [];
        t().academy_course_watches.push({ id: 'w1', organization_id: ORG, course_id: C1, session_id: null, user_id: U.student });
        await academy.approveCourse(ORG, C1, U.manager, null);
        expect(t().academy_sessions.filter((s) => s.is_implicit && s.enrollment_open)).toHaveLength(1);
        expect(intake()).toEqual([]);
        expect(watchers()).toEqual([[U.student, null]]);
    });
});

describe('a watch is the member\'s own, on a published course and a run of it', () => {
    const gone = async (p: Promise<unknown>) => {
        const e = await p.then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404, message: 'That is no longer available.' });
    };

    it('a course not published, or a run of another course, or a run that is over, is one 404', async () => {
        course().status = 'draft';
        await gone(watchCourse(ORG, U.student, C1));
        course().status = 'published';
        t().academy_courses.push({ ...course(), id: 'c2', title: 'Other' });
        t().academy_sessions.push({ ...t().academy_sessions[0], id: 's-c2', course_id: 'c2' });
        await gone(watchCourse(ORG, U.student, C1, 's-c2'));
        t().academy_sessions[0].status = 'cancelled';
        await gone(watchCourse(ORG, U.student, C1, S1));
        expect(watchers()).toEqual([]);
    });

    it('watching twice is one watch; unwatching takes only your own', async () => {
        await watchCourse(ORG, U.student, C1);
        await watchCourse(ORG, U.student, C1);
        await watchCourse(ORG, U.student2, C1);
        await watchCourse(ORG, U.student, C1, S1);
        expect(watchers()).toEqual([[U.student, null], [U.student2, null], [U.student, S1]]);
        await unwatchCourse(ORG, U.student, C1);
        expect(watchers()).toEqual([[U.student2, null], [U.student, S1]]);
        await unwatchCourse(ORG, U.student, C1, S1);
        expect(watchers()).toEqual([[U.student2, null]]);
    });
});

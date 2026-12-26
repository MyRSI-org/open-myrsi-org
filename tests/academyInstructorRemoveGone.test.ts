// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Removing an instructor who is not one: through the real handlers on the Academy world, a member who is not an
// instructor of the course (or of the run), or one removed in another tab, answers the ONE 404 with nothing signalled;
// an instructor is removed and signalled as today.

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

const { resetAcademyWorld, world, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const { academyActions } = await import('../api/actions/academy');
const { RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

const t = () => world.store.tables;
const manager = { organizationId: ORG, userId: U.manager, user: { permissions: ['academy:manage', 'academy:view'] } };
const removeFromCourse = (targetUserId: number) => academyActions['academy:remove_course_instructor']({ ...manager, courseId: C1, targetUserId } as never);
const removeFromRun = (targetUserId: number) => academyActions['academy:remove_session_instructor']({ ...manager, sessionId: S1, targetUserId } as never);
async function refusal(p: Promise<unknown>): Promise<unknown> {
    try { await p; } catch (e) { return e; }
    throw new Error('expected a refusal');
}
function expectGone(e: unknown) {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect((e as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
    expect((e as Error).message).toBe(RECORD_GONE_WORDS);
}

beforeEach(() => {
    resetAcademyWorld();
    t().academy_courses[0].status = 'draft';
    t().academy_course_instructors.push({ id: 'ci1', course_id: C1, user_id: U.instructor });
});

describe("removing a course's instructor", () => {
    it('a member who is not an instructor: the one 404, nothing signalled, nothing removed', async () => {
        expectGone(await refusal(removeFromCourse(U.student)));
        expect(world.broadcasts).toEqual([]);
        expect(t().academy_course_instructors).toHaveLength(1);
    });
    it('an instructor: removed and signalled as today; removing them again (another tab) is the one 404', async () => {
        await removeFromCourse(U.instructor);
        expect(t().academy_course_instructors).toEqual([]);
        expect(world.broadcasts.filter((b) => b.event === 'academy_update')).toHaveLength(1);
        world.broadcasts = [];
        expectGone(await refusal(removeFromCourse(U.instructor)));
        expect(world.broadcasts).toEqual([]);
    });
});

describe("removing a run's instructor", () => {
    it('a member who is not an instructor on the run: the one 404, nothing signalled', async () => {
        expectGone(await refusal(removeFromRun(U.student)));
        expect(world.broadcasts).toEqual([]);
        expect(t().academy_session_instructors).toHaveLength(1);
    });
    it('an instructor on the run: removed and signalled as today', async () => {
        await removeFromRun(U.instructor);
        expect(t().academy_session_instructors).toEqual([]);
        expect(world.broadcasts.filter((b) => b.event === 'academy_update')).toHaveLength(1);
    });
});

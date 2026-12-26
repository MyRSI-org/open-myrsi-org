// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Through the REAL dispatcher (api/services.ts), the REAL academy handlers and the REAL lib/db/academy.ts writers
// against the Academy row store (tests/fixtures/academyWorld.ts); a course teacher or a run instructor must hold
// academy:instruct (role, ladder or office)
//         refused in words (CANT_TEACH), nobody made an instructor; a holders read that fails refuses 503. Removing a course
//         teacher with `alsoRuns: true` takes them off that course's runs too, never another course's; without it their runs
//         keep them. A learner withdrawn from a run after finishing or being marked on it is put back with their record kept
//         (the keep claim, academy_claim_seat_keep). While the database lacks 069 (the function missing) the old refusal
//         stands in words: Add members and an approved ask refuse, nobody put on, and 033's wiping claim is never called.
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
const h = vi.hoisted(() => ({ holdsFail: false }));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf,
        userHoldsPermission: async (org: string, userId: number, permission: string) => {
            if (h.holdsFail) throw new Error('holder lookup down');
            return w.holdsPermission(org, userId, permission);
        },
    };
});
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
// The handlers call these through lib/db; each reaches the REAL writer when called (a lazy import: no cycle at load).
const real = (name: string) => async (...args: unknown[]) =>
    ((await import('../lib/db/academy')) as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args);
vi.mock('../lib/db', async () => ({
    ...(await import('./fixtures/academyReadsHarness')).dbMock(),
    assignStudents: real('assignStudents'),
    addCourseInstructors: real('addCourseInstructors'),
    removeCourseInstructor: real('removeCourseInstructor'),
    addSessionInstructor: real('addSessionInstructor'),
    decideEnrollmentRequest: real('decideEnrollmentRequest'),
}));
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));

const services = (await import('../api/services')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { world, resetAcademyWorld, seedPassingOutline, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const { harness } = await import('./fixtures/academyReadsHarness');

const MANAGER = { id: U.manager, permissions: ['academy:view', 'academy:instruct', 'academy:manage'] };
const t = () => world.store.tables;

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} } as never;
    const headers: Record<string, unknown> = {};
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { headers[k] = v; return res; };
    res.getHeader = (k: string) => headers[k];
    return res;
}
async function act(action: string, payload: Record<string, unknown>) {
    harness.user = MANAGER;
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } }, res);
    return res;
}
const words = (res: { body: Record<string, unknown> }) => String(res.body.error ?? res.body.message ?? '');

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    harness.academyOn = true;
    h.holdsFail = false;
});

describe('Only academy:instruct holders teach', () => {
    it('a course teacher who does not hold it is refused in words, nobody added; a holder is added', async () => {
        const before = t().academy_course_instructors.length;
        const refused = await act('academy:add_course_instructors', { courseId: C1, targetUserIds: [U.student] });
        expect(refused.statusCode).toBe(409);
        expect(words(refused)).toBe('Someone you picked cannot instruct in the Academy, so they cannot teach.');
        expect(t().academy_course_instructors).toHaveLength(before);
        const added = await act('academy:add_course_instructors', { courseId: C1, targetUserIds: [U.manager2] });
        expect(added.statusCode).toBe(200);
        expect(t().academy_course_instructors.some((r) => r.user_id === U.manager2)).toBe(true);
    });

    it('a run instructor who does not hold it is refused; a holders read that fails refuses 503', async () => {
        const refused = await act('academy:add_session_instructor', { sessionId: S1, targetUserId: U.student2 });
        expect(refused.statusCode).toBe(409);
        h.holdsFail = true;
        const unsure = await act('academy:add_session_instructor', { sessionId: S1, targetUserId: U.manager2 });
        expect(unsure.statusCode).toBe(503);
        expect(t().academy_session_instructors.map((r) => r.user_id)).toEqual([U.instructor]);
    });
});

describe('A teacher removed from a course, and its runs when asked', () => {
    beforeEach(() => {
        t().academy_sessions.push({ id: 's-other', organization_id: ORG, course_id: 'c-other', title: 'Elsewhere', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false });
        t().academy_session_instructors.push({ id: 'si-other', session_id: 's-other', user_id: U.instructor });
        // A second teacher, so the course still passes its checks without the first.
        t().academy_course_instructors.push({ id: 'ci-two', course_id: C1, user_id: U.manager2 });
    });

    it('alsoRuns: off this course\'s runs too, never another course\'s', async () => {
        const res = await act('academy:remove_course_instructor', { courseId: C1, targetUserId: U.instructor, alsoRuns: true });
        expect(res.statusCode).toBe(200);
        expect(t().academy_course_instructors.some((r) => r.user_id === U.instructor && r.course_id === C1)).toBe(false);
        expect(t().academy_session_instructors.map((r) => r.id)).toEqual(['si-other']);
        expect(world.broadcasts).toContainEqual({ event: 'academy_update', payload: { kind: 'run', sessionId: S1 } });
    });

    it('without it, their runs keep them', async () => {
        await act('academy:remove_course_instructor', { courseId: C1, targetUserId: U.instructor });
        expect(t().academy_session_instructors.map((r) => r.id).sort()).toEqual(['si-other', 'si1']);
    });
});

describe('A learner who finished or was marked here is never put back by staff', () => {
    const withdrawn = (more: Record<string, unknown>) => ({
        id: 'e-left', organization_id: ORG, session_id: S1, student_id: U.student, status: 'withdrawn', completed_at: null, certified_by: null, awarded_at: null, ...more,
    });

    it('finished, then withdrawn: Add members refuses in words and keeps the completion', async () => {
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager }));
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student2, U.student] });
        expect(res.statusCode).toBe(409);
        expect(words(res)).toBe('Someone you picked finished or was marked on this run before being withdrawn. Putting them back would clear that, so add them to another run.');
        const left = t().academy_enrollments.find((e) => e.id === 'e-left');
        expect(left).toMatchObject({ status: 'withdrawn', completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager });
        expect(t().academy_enrollments.some((e) => e.student_id === U.student2)).toBe(false);
    });

    it('marked, then withdrawn: refused, the verdicts kept', async () => {
        t().academy_enrollments.push(withdrawn({}));
        t().academy_outcome_results.push({ id: 'r1', enrollment_id: 'e-left', outcome_id: 21, verdict: 'met' });
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(res.statusCode).toBe(409);
        expect(t().academy_outcome_results).toHaveLength(1);
    });

    it('recommended only, then withdrawn: refused, the recommendation kept', async () => {
        t().academy_enrollments.push(withdrawn({ recommended_at: '2026-11-20T10:00:00.000Z' }));
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(res.statusCode).toBe(409);
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')).toMatchObject({ status: 'withdrawn', recommended_at: '2026-11-20T10:00:00.000Z' });
    });

    it('several withdrawn, two verdicts each, the marked one second: refused, every verdict kept', async () => {
        t().academy_enrollments.push(withdrawn({ id: 'e-a', student_id: U.student2 }), withdrawn({ id: 'e-b' }));
        t().academy_outcome_results.push(
            { id: 'r1', enrollment_id: 'e-b', outcome_id: 21, verdict: 'met' },
            { id: 'r2', enrollment_id: 'e-b', outcome_id: 22, verdict: 'not_met' },
        );
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student2, U.student] });
        expect(res.statusCode).toBe(409);
        expect(t().academy_outcome_results).toHaveLength(2);
        expect(t().academy_enrollments.filter((e) => e.status === 'withdrawn')).toHaveLength(2);
    });

    it('withdrawn with nothing to lose: put back as before', async () => {
        t().academy_enrollments.push(withdrawn({}));
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(res.statusCode).toBe(200);
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')?.status).toBe('enrolled');
    });

    it('the refusal never calls the wiping claim, and a database is probed, never written', async () => {
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z' }));
        await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat')).toEqual([]);
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat_keep')).toEqual([]);
    });

    it('an ask from them is not given a place: refused in the decider\'s words, the ask still pending', async () => {
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z' }));
        t().academy_enrollment_requests.push({ id: 'q1', organization_id: ORG, session_id: S1, student_id: U.student, status: 'pending', message: null, created_at: '2026-12-01T00:00:00.000Z' });
        const res = await act('academy:decide_enrollment_request', { requestId: 'q1', approve: true });
        expect(res.statusCode).toBe(409);
        expect(words(res)).toBe('This member finished or was marked on this run before being withdrawn. A place would clear that, so decline and point them to another run.');
        expect(t().academy_enrollment_requests[0].status).toBe('pending');
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')?.completed_at).toBe('2026-11-20T10:00:00.000Z');
    });
});

describe('A learner put back on a run keeps their record', () => {
    const withdrawn = (more: Record<string, unknown>) => ({
        id: 'e-left', organization_id: ORG, session_id: S1, student_id: U.student, status: 'withdrawn', completed_at: null, certified_by: null, awarded_at: null, ...more,
    });
    const keepCalls = () => world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat_keep' && c.args.p_student_id !== 0);
    beforeEach(() => { world.seatKeepApplied = true; });

    it('finished, then withdrawn: Add members puts them back, completed again, the completion and award kept', async () => {
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager, awarded_at: '2026-11-20T10:00:00.000Z' }));
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student2, U.student] });
        expect(res.statusCode).toBe(200);
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')).toMatchObject({
            status: 'completed', completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager, awarded_at: '2026-11-20T10:00:00.000Z',
        });
        expect(keepCalls().map((c) => c.args.p_student_id).sort()).toEqual([U.student, U.student2].sort());
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat')).toEqual([]);
    });

    it('marked, then withdrawn: put back, enrolled, every verdict kept', async () => {
        t().academy_enrollments.push(withdrawn({}));
        t().academy_outcome_results.push({ id: 'r1', enrollment_id: 'e-left', outcome_id: 21, verdict: 'met' }, { id: 'r2', enrollment_id: 'e-left', outcome_id: 22, verdict: 'not_met' });
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(res.statusCode).toBe(200);
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')?.status).toBe('enrolled');
        expect(t().academy_outcome_results).toHaveLength(2);
    });

    it('an approved ask from them is given the place, their record kept', async () => {
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z' }));
        t().academy_enrollment_requests.push({ id: 'q1', organization_id: ORG, session_id: S1, student_id: U.student, status: 'pending', message: null, created_at: '2026-12-01T00:00:00.000Z' });
        const res = await act('academy:decide_enrollment_request', { requestId: 'q1', approve: true });
        expect(res.statusCode).toBe(200);
        expect(t().academy_enrollment_requests[0].status).toBe('approved');
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')).toMatchObject({ status: 'completed', completed_at: '2026-11-20T10:00:00.000Z' });
    });
});

describe('What a kept record owes is owed again after a put back', () => {
    const withdrawn = (more: Record<string, unknown>) => ({
        id: 'e-left', organization_id: ORG, session_id: S1, student_id: U.student, status: 'withdrawn', completed_at: null, certified_by: null, awarded_at: null, recommended_at: null, ...more,
    });
    const owedOf = (type: string) => world.notifies.filter((n) => n.type === type && n.sourceId === 'e-left');
    beforeEach(() => { world.seatKeepApplied = true; });

    it('recommended and not certified: the certify row to the managers again, once', async () => {
        t().academy_enrollments.push(withdrawn({ recommended_at: '2026-11-20T10:00:00.000Z', recommended_by: U.instructor }));
        expect((await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] })).statusCode).toBe(200);
        expect(owedOf('academy_recommended')).toHaveLength(1);
        expect(owedOf('academy_award_owed')).toEqual([]);
    });

    it('certified, owed an award, not awarded: the award row again', async () => {
        t().academy_courses.find((c) => c.id === C1)!.certification_id = 5;
        world.awarders = [U.manager2];
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager }));
        expect((await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] })).statusCode).toBe(200);
        expect(owedOf('academy_award_owed').length).toBeGreaterThan(0);
        expect(owedOf('academy_recommended')).toEqual([]);
    });

    it('certified and awarded, or with nothing earned: nothing owed', async () => {
        t().academy_courses.find((c) => c.id === C1)!.certification_id = 5;
        world.awarders = [U.manager2];
        t().academy_enrollments.push(withdrawn({ completed_at: '2026-11-20T10:00:00.000Z', certified_by: U.manager, awarded_at: '2026-11-20T10:00:00.000Z' }),
            { ...withdrawn({}), id: 'e-two', student_id: U.student2 });
        await act('academy:assign_students', { sessionId: S1, studentIds: [U.student, U.student2] });
        expect(world.notifies.filter((n) => n.type === 'academy_recommended' || n.type === 'academy_award_owed')).toEqual([]);
    });

    it('the owed row could not be raised again: the learner still holds the place and is told', async () => {
        t().academy_enrollments.push(withdrawn({ recommended_at: '2026-11-20T10:00:00.000Z' }));
        world.holdersFail = true;
        const res = await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        expect(res.statusCode).toBe(200);
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')!.status).not.toBe('withdrawn');
        expect(t().academy_enrollments.find((e) => e.id === 'e-left')!.recommended_at).toBe('2026-11-20T10:00:00.000Z');
    });

    it('a certify row still open is closed first: never a second one open', async () => {
        t().academy_enrollments.push(withdrawn({ recommended_at: '2026-11-20T10:00:00.000Z' }));
        await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        t().academy_enrollments.find((e) => e.id === 'e-left')!.status = 'withdrawn';
        await act('academy:assign_students', { sessionId: S1, studentIds: [U.student] });
        const open = world.store.tables.notifications.filter((n) => n.type === 'academy_recommended' && n.source_id === 'e-left' && n.kind === 'action' && n.resolved_at === null);
        expect(new Set(open.map((n) => n.user_id)).size).toBe(open.length);
    });
});

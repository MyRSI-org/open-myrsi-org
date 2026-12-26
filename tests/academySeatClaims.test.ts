import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// academy-1206: who takes a seat on a run, and how a refusal is said
// =============================================================================
// The REAL lib/db/academy writers over the Academy row store (tests/fixtures/academyWorld, whose academy_claim_seat is
// 033's: capacity counted under the run's lock):
//   - Add members puts a newcomer on through the seat claim, as every other seat taker does, so the run's capacity
//     holds; those it was too full to take are counted short, never written.
//   - A teacher check whose members or instructors read failed answers 503 TEACH_CHECK_UNAVAILABLE in words, never
//     "does not belong to this organisation" with a cross-org audit.
//   - A departed member (deleted_at set) is no member: never put on a run, never made an instructor.
//   - Add members on a cancelled or finished run is refused in words, nobody put on or told.
//   - A full run is 409 RUN_FULL in words on all three seat takers, never a plain Error (500).
//   - A claim that fails part way still tells whoever this press put on and settles their ask, then refuses; a
//     second press tells nobody twice.
//   - Take a seat settles the member's own pending ask to join that run (taken, or already on it); full leaves it.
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

const { resetAcademyWorld, world, ORG, C1, S1, U, enrolment, rowsOf, openOwed, claimSeatFake } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');
const { addedWords } = await import('../components/views/academy/runs/runModel');
const t = () => world.store.tables;
const run = () => t().academy_sessions.find((s) => s.id === S1) as Record<string, unknown>;
const course = () => t().academy_courses.find((c) => c.id === C1) as Record<string, unknown>;
const statusOf = (student: number) => t().academy_enrollments.filter((e) => e.student_id === student).map((e) => e.status);
/** Every notice that reached `who`, by type. */
const noticesTo = (who: number) => world.notifies
    .filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(who) && !(n.excludeUserIds ?? []).includes(who))
    .map((n) => n.type);
const claimsFor = () => world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat').map((c) => c.args.p_student_id);

beforeEach(() => { resetAcademyWorld(); });

async function refusal(p: Promise<unknown>): Promise<Error> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    return err as Error;
}
function denial(err: Error) {
    expect(err).toBeInstanceOf(RenderableDenial);
    const d = err as InstanceType<typeof RenderableDenial>;
    return { code: d.clientCode, status: d.httpStatus, words: d.message };
}
/** pending, owed to the run's instructor. Returns the ask's id. */
async function ask(who: number): Promise<string> {
    await academy.requestEnrollment(ORG, S1, who, 'Please');
    const row = t().academy_enrollment_requests.find((r) => r.student_id === who && r.status === 'pending');
    expect(openOwed('academy_request', row?.id as string).map((r) => r.user_id)).toEqual([U.instructor]);
    return row?.id as string;
}
const askRow = (id: string) => t().academy_enrollment_requests.find((r) => r.id === id);

describe('Add members puts a newcomer on through the seat claim, so the run holds its capacity', () => {
    it('one place left, two newcomers: one put on, one counted short; never past capacity', async () => {
        run().capacity = 2;
        t().academy_enrollments.push(enrolment('e3', U.manager2));
        const n = await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 2)).toBe('1 of 2 added');
        expect(claimsFor()).toEqual([U.student, U.student2]);
        expect(statusOf(U.student)).toEqual(['enrolled']);
        expect(statusOf(U.student2)).toEqual([]);
        expect(t().academy_enrollments.filter((e) => e.status !== 'withdrawn')).toHaveLength(2);
        expect(noticesTo(U.student)).toEqual(['academy_enrolled']);
        expect(noticesTo(U.student2)).toEqual([]);
    });

    it('no place left: refused in words (RUN_FULL, 409), nobody written or told', async () => {
        run().capacity = 1;
        t().academy_enrollments.push(enrolment('e3', U.manager2));
        const err = await refusal(academy.assignStudents(ORG, S1, [U.student2], U.manager, true));
        expect(denial(err)).toEqual({ code: 'RUN_FULL', status: 409, words: 'That run is full. Free a place first.' });
        expect(statusOf(U.student2)).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it("a newcomer's row is the claim's (source assigned, by the actor)", async () => {
        expect(await academy.assignStudents(ORG, S1, [U.student2], U.instructor, false)).toBe(1);
        const row = t().academy_enrollments.find((e) => e.student_id === U.student2);
        expect({ status: row?.status, source: row?.source, assigned_by: row?.assigned_by }).toEqual({ status: 'enrolled', source: 'assigned', assigned_by: U.instructor });
    });

    it('a full one keeps their ask owed; the one put on has theirs settled', async () => {
        run().capacity = 1;
        const first = await ask(U.student);
        const second = await ask(U.student2);
        expect(await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true)).toBe(1);
        expect(askRow(first)?.status).toBe('approved');
        expect(askRow(second)?.status).toBe('pending');
        expect(openOwed('academy_request', second).map((r) => r.user_id)).toEqual([U.instructor]);
    });
});

describe('A teacher check that could not read answers "could not check", never a cross-org refusal', () => {
    const UNAVAILABLE = { code: 'TEACH_CHECK_UNAVAILABLE', status: 503, words: "Couldn't check who can teach." };
    const failOn = (table: string) => {
        world.store.fail = (call) => (call.table === table && call.verb === 'select' ? { code: 'XX000', message: 'down' } : null);
    };
    const runInstructors = () => t().academy_session_instructors.filter((r) => r.session_id === S1).map((r) => r.user_id);
    const courseInstructors = () => t().academy_course_instructors.filter((r) => r.course_id === C1).map((r) => r.user_id);

    it.each([
        ['add_session_instructor', () => academy.addSessionInstructor(ORG, S1, U.student2, U.manager, true), runInstructors],
        ['add_course_instructors', () => academy.addCourseInstructors(ORG, C1, [U.student2], U.manager, true), courseInstructors],
    ] as Array<[string, () => Promise<unknown>, () => unknown[]]>)('%s: the members read failed: 503 in words, nobody made an instructor', async (_n, act, held) => {
        const before = held();
        failOn('users');
        const err = await refusal(act());
        world.store.fail = () => null;
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('academy.write.refused');
        expect(denial(err)).toEqual(UNAVAILABLE);
        expect(held()).toEqual(before);
    });

    it("add_course_instructors: the course's instructors read failed: 503 in words, nobody added", async () => {
        failOn('academy_course_instructors');
        world.instructors = [U.instructor, U.student2];
        const err = await refusal(academy.addCourseInstructors(ORG, C1, [U.student2], U.manager, true));
        world.store.fail = () => null;
        expect(denial(err)).toEqual(UNAVAILABLE);
        expect(courseInstructors()).toEqual([]);
    });
});

describe('A departed member is no member here', () => {
    const depart = (id: number) => { (t().users.find((u) => u.id === id) as Record<string, unknown>).deleted_at = '2026-11-01T00:00:00.000Z'; };

    it('Add members: a departed member (withdrawn from the run, or new) is the cross-org refusal; nobody put on or told', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        depart(U.student);
        for (const who of [[U.student], [U.student2, U.student]]) {
            const err = await refusal(academy.assignStudents(ORG, S1, who, U.manager, true));
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        }
        expect(statusOf(U.student)).toEqual(['withdrawn']);
        expect(statusOf(U.student2)).toEqual([]);
        expect(claimsFor()).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it.each([
        ['add_session_instructor', () => academy.addSessionInstructor(ORG, S1, U.student2, U.manager, true)],
        ['add_course_instructors', () => academy.addCourseInstructors(ORG, C1, [U.student2], U.manager, true)],
    ] as Array<[string, () => Promise<unknown>]>)('%s: a departed member is never made an instructor', async (_n, act) => {
        depart(U.student2);
        const err = await refusal(act());
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect(t().academy_session_instructors.map((r) => r.user_id)).toEqual([U.instructor]);
        expect(t().academy_course_instructors).toEqual([]);
    });
});

describe("Add members follows the run's status", () => {
    it.each([
        ['cancelled', { code: 'RUN_CANCELLED', status: 409, words: 'This run was cancelled.' }],
        ['completed', { code: 'RUN_FINISHED', status: 409, words: 'This run has finished.' }],
    ])('a %s run is refused in words; nobody put on, put back or told', async (status, words) => {
        run().status = status;
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        const err = await refusal(academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true));
        expect(denial(err)).toEqual(words);
        expect(statusOf(U.student)).toEqual(['withdrawn']);
        expect(statusOf(U.student2)).toEqual([]);
        expect(claimsFor()).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it('a run under way still takes people', async () => {
        run().status = 'in_progress';
        expect(await academy.assignStudents(ORG, S1, [U.student2], U.manager, true)).toBe(1);
    });
});

describe('A full run is 409 RUN_FULL in words on every seat taker', () => {
    const fullRun = () => {
        run().capacity = 1;
        t().academy_enrollments.push(enrolment('e3', U.manager2));
    };

    it('Take a seat: "This run is full." (409)', async () => {
        course().access = 'open';
        fullRun();
        const err = await refusal(academy.selfEnroll(ORG, S1, U.student));
        expect(denial(err)).toEqual({ code: 'RUN_FULL', status: 409, words: 'This run is full.' });
        expect(statusOf(U.student)).toEqual([]);
    });

    it('Give a place: refused in words (409), the ask left to decide', async () => {
        fullRun();
        const id = await ask(U.student2);
        const err = await refusal(academy.decideEnrollmentRequest(ORG, id, true, U.instructor, false));
        expect(denial(err)).toEqual({ code: 'RUN_FULL', status: 409, words: 'That run is full. Free a place first.' });
        expect(askRow(id)?.status).toBe('pending');
        expect(openOwed('academy_request', id).map((r) => r.user_id)).toEqual([U.instructor]);
    });
});

describe('A claim that fails part way still tells whoever this press put on', () => {
    it('the one put back is told and their ask settled, then the press refuses; a second press tells only the newcomer', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        const back = await ask(U.student);
        world.rpcAnswers.academy_claim_seat = (args) => (args.p_student_id === U.student2
            ? { data: null, error: { code: 'XX000', message: 'down' } } : claimSeatFake(args));
        await refusal(academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true));
        expect(statusOf(U.student)).toEqual(['enrolled']);
        expect(noticesTo(U.student)).toEqual(['academy_enrolled']);
        expect(askRow(back)?.status).toBe('approved');
        expect(openOwed('academy_request', back)).toEqual([]);
        expect(statusOf(U.student2)).toEqual([]);
        world.rpcAnswers = {};
        expect(await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true)).toBe(1);
        expect(noticesTo(U.student)).toEqual(['academy_enrolled']);
        expect(noticesTo(U.student2)).toEqual(['academy_enrolled']);
    });
});

describe("Take a seat settles the member's own ask to join that run", () => {
    beforeEach(() => { course().access = 'open'; });

    it('taken: their pending ask is approved by them, its owed rows resolved, nobody told; a later Decline is refused', async () => {
        const id = await ask(U.student);
        await academy.selfEnroll(ORG, S1, U.student);
        expect(statusOf(U.student)).toEqual(['enrolled']);
        expect({ status: askRow(id)?.status, decided_by: askRow(id)?.decided_by }).toEqual({ status: 'approved', decided_by: U.student });
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id).map((r) => r.resolved_by)).toEqual([`user:${U.student}`]);
        expect(noticesTo(U.student)).toEqual([]);
        await expect(academy.decideEnrollmentRequest(ORG, id, false, U.instructor, false, 'No room')).rejects.toThrow(/already been decided/);
        expect(noticesTo(U.student)).toEqual([]);
    });

    it('already enrolled: still "already enrolled", and their pending ask is settled all the same', async () => {
        const id = await ask(U.student);
        t().academy_enrollments.push(enrolment('e1', U.student));
        await expect(academy.selfEnroll(ORG, S1, U.student)).rejects.toThrow('You are already enrolled in this session.');
        expect(askRow(id)?.status).toBe('approved');
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(noticesTo(U.student)).toEqual([]);
    });

    it('full: the ask stays for an instructor to decide', async () => {
        const id = await ask(U.student);
        run().capacity = 1;
        t().academy_enrollments.push(enrolment('e3', U.manager2));
        await refusal(academy.selfEnroll(ORG, S1, U.student));
        expect(askRow(id)?.status).toBe('pending');
        expect(openOwed('academy_request', id).map((r) => r.user_id)).toEqual([U.instructor]);
    });

    it("another member's ask on the run is left alone", async () => {
        const theirs = await ask(U.student2);
        await academy.selfEnroll(ORG, S1, U.student);
        expect(askRow(theirs)?.status).toBe('pending');
    });
});

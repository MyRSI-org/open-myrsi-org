import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// fix-ops verify: who a run's Add members and a course's or run's instructor acts put on
// =============================================================================
// The REAL lib/db/academy writers over the Academy row store (tests/fixtures/academyWorld):
//   - add_session_instructor and add_course_instructors refuse a member on the system Client role by its ROLE ID
//     (as assertEnrollableStudents does), and refuse everyone (503, in words) when that role cannot be placed.
//     Nobody is made an instructor either way.
//   - assign_students puts a learner withdrawn from the run back (033's rejoin, through the seat claim), counts them
//     among those it put on, and never answers 0 ("Already on the run") for them; a run too full to take them back is
//     refused in words when nobody else went on; a run it could not read is refused, never "nobody on it".
//   - M-a: a learner Add members puts on (back or fresh) has their pending ask to join that run approved by the act, its
//     owed rows resolved to the actor, and hears "enrolled" once; a later Decline or Approve is refused and tells nothing.
//   - M-b: a (session, student) or (course, user) pair a racing press wrote first is skipped, never counted or told; the
//     rest are written. Any other write error still refuses.
//   - M-c: a full one beside one put back: the one put back is counted, never refused.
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

beforeEach(() => { resetAcademyWorld(); });

const run = () => t().academy_sessions.find((s) => s.id === S1) as Record<string, unknown>;
/** A refusal in words: its code, status and words. */
function denial(err: Error) {
    expect(err).toBeInstanceOf(RenderableDenial);
    const d = err as InstanceType<typeof RenderableDenial>;
    return { code: d.clientCode, status: d.httpStatus, words: d.message };
}

async function refusal(p: Promise<unknown>): Promise<Error> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    return err as Error;
}

describe('Nobody on the Client role teaches a run or a course', () => {
    const runInstructors = () => t().academy_session_instructors.filter((r) => r.session_id === S1).map((r) => r.user_id);
    const courseInstructors = () => t().academy_course_instructors.filter((r) => r.course_id === C1).map((r) => r.user_id);
    const ACTS: Array<[string, (who: number[]) => Promise<unknown>, () => unknown[]]> = [
        ['add_session_instructor', (who) => academy.addSessionInstructor(ORG, S1, who[0], U.manager, true), runInstructors],
        ['add_course_instructors', (who) => academy.addCourseInstructors(ORG, C1, who, U.manager, true), courseInstructors],
    ];

    it.each(ACTS)('%s: a Client is refused by the role id (authz.permission_denied) and is not made an instructor', async (_name, add, held) => {
        const before = held();
        const err = await refusal(add([U.client]));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.permission_denied');
        expect(err.message).toBe('Clients cannot teach in the Academy.');
        expect(held()).toEqual(before);
        // A member is still made one (one who holds academy:instruct).
        world.instructors = [U.instructor, U.student2];
        await add([U.student2]);
        expect(held()).toEqual([...before, U.student2]);
    });

    it('add_course_instructors: a Client among members refuses the whole batch, nobody added', async () => {
        await refusal(academy.addCourseInstructors(ORG, C1, [U.student2, U.client], U.manager, true));
        expect(courseInstructors()).toEqual([]);
    });

    it.each(ACTS)('%s: the Client role unplaceable refuses everyone (503, in words), nobody made an instructor', async (_name, add, held) => {
        world.clientRoleUnplaced = true;
        const before = held();
        const err = await refusal(add([U.student2]));
        expect(err).toBeInstanceOf(RenderableDenial);
        const d = err as InstanceType<typeof RenderableDenial>;
        expect({ code: d.clientCode, status: d.httpStatus, words: d.message })
            .toEqual({ code: 'TEACH_CHECK_UNAVAILABLE', status: 503, words: "Couldn't check who can teach." });
        expect(held()).toEqual(before);
    });

    it('an id from another org is still the cross-org denial, before the role is asked', async () => {
        world.clientRoleUnplaced = true;
        const err = await refusal(academy.addSessionInstructor(ORG, S1, 999, U.manager, true));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
    });
});

describe('Add members puts a learner withdrawn from the run back, and counts them', () => {
    const statusOf = (student: number) => t().academy_enrollments.filter((e) => e.student_id === student).map((e) => e.status);
    const told = () => world.notifies.flatMap((n) => (n.to as { users?: number[] }).users ?? []);

    it('one withdrawn: put back (claimed through the seat claim, the run they left cleared), counted, told; never "Already on the run"', async () => {
        // One who finished, was recommended or was marked here is refused instead (tests/academyStaffPicks.test.ts); this one has none of it.
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn', attendance: 'absent' }));
        const n = await academy.assignStudents(ORG, S1, [U.student], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 1)).toBe('1 added');
        expect(statusOf(U.student)).toEqual(['enrolled']);
        const row = t().academy_enrollments.find((e) => e.id === 'e1');
        expect({ attendance: row?.attendance, recommended_at: row?.recommended_at, source: row?.source }).toEqual({ attendance: null, recommended_at: null, source: 'assigned' });
        expect(t().academy_outcome_results).toEqual([]);
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat').map((c) => c.args.p_student_id)).toEqual([U.student]);
        expect(told()).toEqual([U.student]);
    });

    it('one withdrawn and one new: both counted (2 of 2), one row each', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        const n = await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true);
        expect(n).toBe(2);
        expect(addedWords(n, 2)).toBe('2 added');
        expect(statusOf(U.student)).toEqual(['enrolled']);
        expect(statusOf(U.student2)).toEqual(['enrolled']);
        expect(told().sort((a, b) => a - b)).toEqual([U.student, U.student2]);
    });

    it('one on the run and one withdrawn: 1 of 2, and the screen says so', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }), enrolment('e2', U.student2));
        const n = await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 2)).toBe('1 of 2 added');
        expect(statusOf(U.student2)).toEqual(['in_progress']);
    });

    it('every one sent already on it: 0, "Already on the run"', async () => {
        t().academy_enrollments.push(enrolment('e2', U.student2));
        const n = await academy.assignStudents(ORG, S1, [U.student2], U.manager, true);
        expect(n).toBe(0);
        expect(addedWords(n, 1)).toBe('Already on the run');
        expect(world.notifies).toEqual([]);
    });

    it('a run too full to take a withdrawn one back: refused in words (RUN_FULL, 409) when nobody else went on; counted short beside a newcomer', async () => {
        run().capacity = 1;
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }), enrolment('e3', U.manager2));
        const err = await refusal(academy.assignStudents(ORG, S1, [U.student], U.manager, true));
        expect(denial(err)).toEqual({ code: 'RUN_FULL', status: 409, words: 'That run is full. Free a place first.' });
        expect(statusOf(U.student)).toEqual(['withdrawn']);
        expect(world.notifies).toEqual([]);
        run().capacity = 2;
        const n = await academy.assignStudents(ORG, S1, [U.student2, U.student], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 2)).toBe('1 of 2 added');
        expect(statusOf(U.student2)).toEqual(['enrolled']);
        expect(statusOf(U.student)).toEqual(['withdrawn']);
    });

    it('a run it could not read is refused, never "nobody is on it": nothing written, nobody told', async () => {
        world.store.fail = (call) => (call.table === 'academy_enrollments' && call.verb === 'select' ? { code: 'XX000', message: 'down' } : null);
        await refusal(academy.assignStudents(ORG, S1, [U.student2], U.manager, true));
        world.store.fail = () => null;
        expect(t().academy_enrollments).toEqual([]);
        expect(world.notifies).toEqual([]);
    });
});

describe('Add members settles the ask of a learner it puts on', () => {
    const asks = () => t().academy_enrollment_requests;
    /** Every notice that reached `who`, by type. */
    const noticesTo = (who: number) => world.notifies
        .filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(who) && !(n.excludeUserIds ?? []).includes(who))
        .map((n) => n.type);
    /** pending, owed to the run's instructor. Returns the ask's id. */
    async function ask(who: number): Promise<string> {
        await academy.requestEnrollment(ORG, S1, who, 'Please');
        const row = asks().find((r) => r.student_id === who && r.status === 'pending');
        expect(openOwed('academy_request', row?.id as string).map((r) => r.user_id)).toEqual([U.instructor]);
        return row?.id as string;
    }
    /** The ask is approved by the act, its owed rows resolved to the actor; a later Decline and Approve are refused, and
     *  nothing more reaches the learner. */
    async function settledBy(id: string, actor: number, learner: number) {
        const row = asks().find((r) => r.id === id);
        expect({ status: row?.status, decided_by: row?.decided_by }).toEqual({ status: 'approved', decided_by: actor });
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id).map((r) => r.resolved_by)).toEqual([`user:${actor}`]);
        const before = noticesTo(learner);
        await expect(academy.decideEnrollmentRequest(ORG, id, false, U.instructor, false, 'No room')).rejects.toThrow(/already been decided/);
        await expect(academy.decideEnrollmentRequest(ORG, id, true, U.instructor, false)).rejects.toThrow(/already been decided/);
        expect(noticesTo(learner)).toEqual(before);
    }

    it('put back: the withdrawn learner who asked to rejoin is put back, their ask approved and no longer owed, told once', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }));
        const id = await ask(U.student);
        expect(await academy.assignStudents(ORG, S1, [U.student], U.manager, true)).toBe(1);
        expect(t().academy_enrollments.find((e) => e.id === 'e1')?.status).toBe('enrolled');
        expect(noticesTo(U.student)).toEqual(['academy_enrolled']);
        await settledBy(id, U.manager, U.student);
    });

    it('fresh: a member who asked is added, their ask approved and no longer owed, told once', async () => {
        const id = await ask(U.student2);
        expect(await academy.assignStudents(ORG, S1, [U.student2], U.instructor, false)).toBe(1);
        expect(t().academy_enrollments.filter((e) => e.student_id === U.student2).map((e) => e.status)).toEqual(['enrolled']);
        expect(noticesTo(U.student2)).toEqual(['academy_enrolled']);
        await settledBy(id, U.instructor, U.student2);
    });

    it('a close that failed refuses after the learner is on and told; a second press settles the ask and tells nobody', async () => {
        const id = await ask(U.student2);
        world.store.fail = (call) => (call.table === 'academy_enrollment_requests' && call.verb === 'update' ? { code: 'XX000', message: 'down' } : null);
        await refusal(academy.assignStudents(ORG, S1, [U.student2], U.manager, true));
        world.store.fail = () => null;
        expect(noticesTo(U.student2)).toEqual(['academy_enrolled']);
        expect(openOwed('academy_request', id)).toHaveLength(1);
        expect(await academy.assignStudents(ORG, S1, [U.student2], U.manager, true)).toBe(0);
        await settledBy(id, U.manager, U.student2);
    });

    it('an ask already decided is left as it was', async () => {
        const id = await ask(U.student2);
        await academy.decideEnrollmentRequest(ORG, id, false, U.instructor, false, 'Not this time');
        await academy.assignStudents(ORG, S1, [U.student2], U.manager, true);
        const row = asks().find((r) => r.id === id);
        expect({ status: row?.status, decided_by: row?.decided_by }).toEqual({ status: 'denied', decided_by: U.instructor });
        expect(rowsOf('academy_request', id).map((r) => r.resolved_by)).toEqual([`user:${U.instructor}`]);
    });
});

describe('A pair a racing press wrote first is never counted or told', () => {
    /**
     * `table`'s unique key as Postgres keeps it: a plain multi-row INSERT holding one taken pair is refused whole.
     * `racer` lands first, inside the write (a second press, or a self-enrol, that won).
     */
    function raceOnWrite(table: string, key: [string, string], racer: Row) {
        let landed = false;
        world.store.fail = (call) => {
            if (call.table !== table || (call.verb !== 'insert' && call.verb !== 'upsert')) return null;
            if (!landed) { landed = true; t()[table].push(racer); }
            const taken = (r: Row) => t()[table].some((x) => x[key[0]] === r[key[0]] && x[key[1]] === r[key[1]]);
            return call.verb === 'insert' && (call.rows ?? []).some(taken) ? { code: '23505', message: 'duplicate key value violates unique constraint' } : null;
        };
    }
    const told = () => world.notifies.filter((n) => n.type === 'academy_enrolled').flatMap((n) => (n.to as { users?: number[] }).users ?? []);

    /** A racing press or a self-enrol takes `racer`'s place under the run's lock just before this press's claim of them. */
    function raceOnClaim(racer: Row) {
        world.rpcAnswers.academy_claim_seat = (args) => {
            if (args.p_student_id === racer.student_id && !t().academy_enrollments.some((e) => e.id === racer.id)) t().academy_enrollments.push(racer);
            return claimSeatFake(args);
        };
    }

    it('assign_students: the rest are written; only they are counted and told', async () => {
        raceOnClaim(enrolment('e-race', U.student, { status: 'enrolled' }));
        const n = await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 2)).toBe('1 of 2 added');
        expect(t().academy_enrollments.map((e) => e.student_id).sort((a, b) => Number(a) - Number(b))).toEqual([U.student, U.student2]);
        expect(told()).toEqual([U.student2]);
    });

    it('assign_students: every one sent written first by the racer: 0, nobody told', async () => {
        raceOnClaim(enrolment('e-race', U.student2, { status: 'enrolled' }));
        expect(await academy.assignStudents(ORG, S1, [U.student2], U.manager, true)).toBe(0);
        expect(t().academy_enrollments).toHaveLength(1);
        expect(world.notifies).toEqual([]);
    });

    it('assign_students: a claim that failed refuses; nobody told', async () => {
        world.rpcAnswers.academy_claim_seat = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
        await refusal(academy.assignStudents(ORG, S1, [U.student2], U.manager, true));
        expect(world.notifies).toEqual([]);
    });

    it('add_course_instructors: the rest are written; only they are counted', async () => {
        raceOnWrite('academy_course_instructors', ['course_id', 'user_id'], { id: 'ci-race', course_id: C1, user_id: U.student });
        world.instructors = [U.instructor, U.student, U.student2];
        expect(await academy.addCourseInstructors(ORG, C1, [U.student, U.student2], U.manager, true)).toBe(1);
        expect(t().academy_course_instructors.map((r) => r.user_id)).toEqual([U.student, U.student2]);
    });

    it('add_course_instructors: any other write error refuses', async () => {
        world.store.fail = (call) => (call.table === 'academy_course_instructors' && call.verb !== 'select' ? { code: 'XX000', message: 'down' } : null);
        await refusal(academy.addCourseInstructors(ORG, C1, [U.student2], U.manager, true));
        expect(t().academy_course_instructors).toEqual([]);
    });
});

describe('The run full for one, another put back', () => {
    it('the one put back is counted and told, never refused; the full one stays withdrawn and their ask stays owed', async () => {
        t().academy_enrollments.push(enrolment('e1', U.student, { status: 'withdrawn' }), enrolment('e2', U.student2, { status: 'withdrawn' }));
        await academy.requestEnrollment(ORG, S1, U.student2, null);
        const id = t().academy_enrollment_requests[0].id as string;
        // 033's claim under the session lock: X takes the last place, so Y finds it full.
        world.rpcAnswers.academy_claim_seat = (args) => {
            if (args.p_student_id === U.student2) return { data: 0, error: null };
            const row = t().academy_enrollments.find((e) => e.session_id === args.p_session_id && e.student_id === args.p_student_id);
            if (row) row.status = 'enrolled';
            return { data: 1, error: null };
        };
        const n = await academy.assignStudents(ORG, S1, [U.student, U.student2], U.manager, true);
        expect(n).toBe(1);
        expect(addedWords(n, 2)).toBe('1 of 2 added');
        expect(t().academy_enrollments.map((e) => [e.student_id, e.status])).toEqual([[U.student, 'enrolled'], [U.student2, 'withdrawn']]);
        expect(world.notifies.filter((m) => m.type === 'academy_enrolled').flatMap((m) => (m.to as { users?: number[] }).users ?? [])).toEqual([U.student]);
        expect(t().academy_enrollment_requests[0].status).toBe('pending');
        expect(openOwed('academy_request', id).map((r) => r.user_id)).toEqual([U.instructor]);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every resolve path of every Academy owed type (an action row is written ONLY together with every path that resolves
// it)
// =============================================================================
// The REAL writers (lib/db/academy.ts, lib/db/academy/notices.ts, lib/db/academy/gone.ts) against a row store
// (tests/fixtures/academyWorld.ts); the spine is a fake that writes one row per recipient and resolves OPEN action rows
// by subject and type, so each path is proved by the rows it leaves: open before the act, resolved after it, and
// nothing else touched. Begun here: academy_request and academy_recommended, and academy_award_owed's resolver (no
// creator yet).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
/**
 * The next `resolveFailsLeft` resolves throw (the spine down for a moment), then the fake answers again.
 * `beforeOwedSend` runs once just before an academy_award_owed row is written, `afterOwedResolve` once just after the
 * first resolve of that type has gone through (each cleared as it fires).
 */
const spine = vi.hoisted(() => ({
    resolveFailsLeft: 0,
    beforeOwedSend: null as null | (() => Promise<unknown>),
    afterOwedResolve: null as null | (() => Promise<unknown>),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/notifications')>()),
        notify: async (input: Parameters<typeof w.fakeNotify>[0]) => {
            const hook = spine.beforeOwedSend;
            if (hook && input.type === 'academy_award_owed') { spine.beforeOwedSend = null; await hook(); }
            return w.fakeNotify(input);
        },
        resolveNotifications: async (input: Parameters<typeof w.fakeResolve>[0]) => {
            if (spine.resolveFailsLeft > 0) { spine.resolveFailsLeft--; throw new Error('the spine is down'); }
            const n = await w.fakeResolve(input);
            const hook = spine.afterOwedResolve;
            if (hook && input.types?.includes('academy_award_owed')) { spine.afterOwedResolve = null; await hook(); }
            return n;
        },
    };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
    };
});
// lib/db/system.ts is the real one (it was a no-op award until the Academy's own award settled what was owed).
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, rowsOf, openOwed, enrolment, seedPassingOutline, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { academyMemberGone } = await import('../lib/db/academy/gone');
const { resolveAwardOwed, resolveAwardOwedOf, owedAwards } = await import('../lib/db/academy/notices');
const { certifyEnrollmentsBulk, awardCompleted } = await import('../lib/db/academy/verdicts');

beforeEach(() => { resetAcademyWorld(); spine.resolveFailsLeft = 0; spine.beforeOwedSend = null; spine.afterOwedResolve = null; });

const table = (t: string) => world.store.tables[t];
const askRow = () => table('academy_enrollment_requests')[0];
const session = () => table('academy_sessions')[0];
const course = () => table('academy_courses')[0];

/** The ask is owed to the run's instructor. Returns the ask's id. */
async function ask(studentId: number = U.student): Promise<string> {
    await academy.requestEnrollment(ORG, S1, studentId, 'Keen to learn');
    const id = askRow().id as string;
    expect(openOwed('academy_request', id).map((r) => r.user_id)).toEqual([U.instructor]);
    return id;
}

describe('academy_request: written with every path that resolves it', () => {
    it('the ask is owed to the run\'s instructors only (a live member, never a Client, never the asker)', async () => {
        table('academy_course_instructors').push({ id: 'ci1', course_id: C1, user_id: U.client }, { id: 'ci2', course_id: C1, user_id: U.student });
        const id = await ask();
        expect(rowsOf('academy_request', id)).toHaveLength(1);
    });

    it('a run with no instructor: owed to the Learning Managers instead', async () => {
        table('academy_session_instructors').length = 0;
        await academy.requestEnrollment(ORG, S1, U.student, null);
        expect(openOwed('academy_request', askRow().id as string).map((r) => r.user_id)).toEqual([U.manager, U.manager2]);
    });

    it('owed only to instructors who can decide it (academy:instruct); an instructor whose role lost it is not owed it', async () => {
        // A live course instructor on a role without academy:instruct: not owed, the run's instructor is.
        table('users').push({ id: 58, organization_id: ORG, role_id: 7, name: 'Member 58', deleted_at: null });
        table('academy_course_instructors').push({ id: 'ci1', course_id: C1, user_id: 58 });
        await ask();
        // The run's instructor loses academy:instruct too: nobody on the run can decide it, so the Learning Managers owe it.
        world.instructors = [];
        await academy.requestEnrollment(ORG, S1, U.student2, null);
        const second = table('academy_enrollment_requests')[1].id as string;
        expect(openOwed('academy_request', second).map((r) => r.user_id)).toEqual([U.manager, U.manager2]);
    });

    it('a saturated holder list is not read as "no": each instructor is asked after one by one', async () => {
        world.holdersSaturated = true;
        await ask();
    });

    it.each([true, false])('a decision (approve %s) resolves it for everyone, named to the decider, and tells the member', async (approve) => {
        const id = await ask();
        await academy.decideEnrollmentRequest(ORG, id, approve, U.instructor, false, approve ? null : 'Declined');
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id)[0].resolved_by).toBe(`user:${U.instructor}`);
        expect(askRow().status).toBe(approve ? 'approved' : 'denied');
        expect(rowsOf(approve ? 'academy_request_approved' : 'academy_request_denied', id).map((r) => r.user_id)).toEqual([U.student]);
    });

    it('a second decision on a decided ask is refused and writes nothing more', async () => {
        const id = await ask();
        await academy.decideEnrollmentRequest(ORG, id, false, U.instructor, false, 'No');
        const before = table('notifications').length;
        await expect(academy.decideEnrollmentRequest(ORG, id, true, U.manager, true)).rejects.toThrow(/already been decided/);
        expect(table('notifications')).toHaveLength(before);
    });

    it('the member withdrawing it resolves it (system:withdrawn), and the member is not told of their own act', async () => {
        const id = await ask();
        await academy.withdrawEnrollmentRequest(ORG, id, U.student, false);
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id)[0].resolved_by).toBe('system:withdrawn');
        expect(rowsOf('academy_request_closed', id)).toEqual([]);
    });

    it('staff withdrawing it resolves it, and the member hears it closed', async () => {
        const id = await ask();
        await academy.withdrawEnrollmentRequest(ORG, id, U.instructor, false);
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request_closed', id).map((r) => r.user_id)).toEqual([U.student]);
    });

    it.each([
        ['finishing', 'in_progress', 'completed'],
        ['cancelled', 'scheduled', 'cancelled'],
    ] as const)('the run %s closes its pending asks: resolved system:closed, the member told', async (_what, from, to) => {
        const id = await ask();
        const other = await (async () => {
            // A second ask on another run must be left alone.
            table('academy_sessions').push({ ...session(), id: 's2' });
            await academy.requestEnrollment(ORG, 's2', U.student2, null);
            return table('academy_enrollment_requests').find((r) => r.session_id === 's2')!.id as string;
        })();
        session().status = from;
        await academy.setSessionStatus(ORG, S1, to, U.instructor, false);
        expect(askRow().status).toBe('closed');
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id)[0].resolved_by).toBe('system:closed');
        expect(rowsOf('academy_request_closed', id).map((r) => r.user_id)).toEqual([U.student]);
        // s2 has no instructor, so its ask went to the two Learning Managers; it is still open.
        expect(openOwed('academy_request', other)).toHaveLength(2);
        expect(table('academy_enrollment_requests').find((r) => r.id === other)!.status).toBe('pending');
    });

    it('the run merely starting closes nothing', async () => {
        const id = await ask();
        await academy.setSessionStatus(ORG, S1, 'in_progress', U.instructor, false);
        expect(openOwed('academy_request', id)).toHaveLength(1);
        expect(askRow().status).toBe('pending');
    });

    it('the course deleted resolves its asks (read before the cascade) and tells the member', async () => {
        const id = await ask();
        course().status = 'archived';
        await academy.deleteCourse(ORG, C1, U.manager, true);
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id)[0].resolved_by).toBe('system:closed');
        expect(rowsOf('academy_request_closed', id).map((r) => r.user_id)).toEqual([U.student]);
    });

    it('the member gone closes their asks, resolves the owed rows and tells nobody', async () => {
        const id = await ask();
        const others = await (async () => { await academy.requestEnrollment(ORG, S1, U.student2, null); return table('academy_enrollment_requests')[1].id as string; })();
        await academyMemberGone(ORG, U.student);
        expect(askRow().status).toBe('closed');
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request_closed', id)).toEqual([]);
        expect(openOwed('academy_request', others)).toHaveLength(1);
    });
});

/** Seed an active enrolment and recommend it. */
async function recommended(id = 'e1', studentId: number = U.student): Promise<string> {
    table('academy_enrollments').push(enrolment(id, studentId));
    await academy.recommendEnrollmentsBulk(ORG, S1, [id], U.instructor, false);
    expect(openOwed('academy_recommended', id).map((r) => r.user_id)).toEqual([U.manager, U.manager2]);
    return id;
}

describe('academy_recommended: written with every path that resolves it', () => {
    it('the recommender is never owed their own recommendation; a repeat owes nothing more', async () => {
        world.managers = [U.instructor, U.manager];
        table('academy_enrollments').push(enrolment('e1', U.student));
        await academy.recommendEnrollmentsBulk(ORG, S1, ['e1'], U.instructor, false);
        await academy.recommendEnrollmentsBulk(ORG, S1, ['e1'], U.instructor, false);
        expect(rowsOf('academy_recommended', 'e1').map((r) => r.user_id)).toEqual([U.manager]);
    });

    it('the bulk path owes one row per enrolment it stamped, and never again for one already recommended', async () => {
        table('academy_enrollments').push(enrolment('e1', U.student), enrolment('e2', U.student2), enrolment('e3', 57, { status: 'withdrawn' }));
        const first = await academy.recommendEnrollmentsBulk(ORG, S1, ['e1', 'e2', 'e3'], U.instructor, false);
        expect(first).toEqual({ recommended: 2, skipped: 1, own: 0 });
        expect(openOwed('academy_recommended', 'e1')).toHaveLength(2);
        expect(openOwed('academy_recommended', 'e2')).toHaveLength(2);
        expect(rowsOf('academy_recommended', 'e3')).toEqual([]);
        const again = await academy.recommendEnrollmentsBulk(ORG, S1, ['e1', 'e2'], U.instructor, false);
        expect(again.recommended).toBe(0);
        expect(rowsOf('academy_recommended')).toHaveLength(4);
        // Certifying one clears exactly that one.
        await academy.certifyAndComplete(ORG, 'e1', U.manager, true);
        expect(openOwed('academy_recommended', 'e1')).toEqual([]);
        expect(openOwed('academy_recommended', 'e2')).toHaveLength(2);
    });

    it('certify and complete resolves it, named to the certifier', async () => {
        const id = await recommended();
        await academy.certifyAndComplete(ORG, id, U.manager, true);
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(rowsOf('academy_recommended', id)[0].resolved_by).toBe(`user:${U.manager}`);
    });

    it('the learner withdrawing resolves it (system:withdrawn)', async () => {
        const id = await recommended();
        await academy.withdrawEnrollment(ORG, id, U.student, false);
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(rowsOf('academy_recommended', id)[0].resolved_by).toBe('system:withdrawn');
    });

    it('the bulk withdraw resolves it', async () => {
        const id = await recommended();
        await academy.withdrawEnrollmentsBulk(ORG, S1, [id], U.instructor, false);
        expect(openOwed('academy_recommended', id)).toEqual([]);
    });

    it('the course deleted resolves it (system:closed)', async () => {
        const id = await recommended();
        course().status = 'archived';
        await academy.deleteCourse(ORG, C1, U.manager, true);
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(rowsOf('academy_recommended', id)[0].resolved_by).toBe('system:closed');
    });

    it('the member gone withdraws their active enrolments and resolves it; a completed enrolment stays', async () => {
        const id = await recommended();
        table('academy_enrollments').push(enrolment('e-done', U.student, { status: 'completed', awarded_at: '2026-01-01T00:00:00.000Z' }));
        const other = await recommended('e2', U.student2);
        await academyMemberGone(ORG, U.student);
        expect(table('academy_enrollments').find((e) => e.id === id)!.status).toBe('withdrawn');
        expect(table('academy_enrollments').find((e) => e.id === 'e-done')!.status).toBe('completed');
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(rowsOf('academy_recommended', id)[0].resolved_by).toBe('system:closed');
        expect(openOwed('academy_recommended', other)).toHaveLength(2);
    });

    it('a recommendation\'s resolve never touches another owed type on the same enrolment', async () => {
        const id = await recommended();
        world.store.tables.notifications.push({ id: 9001, organization_id: ORG, user_id: U.manager, type: 'academy_award_owed', kind: 'action', source: 'academy', source_id: id, resolved_at: null });
        // certify, not a withdraw (a withdraw now closes an award owed on it too, by its own named type).
        await academy.certifyAndComplete(ORG, id, U.manager, true);
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(openOwed('academy_award_owed', id)).toHaveLength(1);
    });
});

describe('no Academy notice reaches a Client or a member who is gone (send() re-reads every named audience)', () => {
    /** A departed author sits on the Client role (recordDeparture); a deleted one carries deleted_at. */
    const DELETED = 62;
    beforeEach(() => {
        table('users').push({ id: DELETED, organization_id: ORG, role_id: 7, name: 'Member 62', deleted_at: '2026-10-01T00:00:00.000Z' });
    });

    it.each(['approve', 'reject'] as const)('the course decision (%s) tells only its live, non-Client authors', async (act) => {
        seedPassingOutline();
        course().status = 'pending_approval';
        table('academy_course_instructors').push(
            { id: 'ci1', course_id: C1, user_id: U.instructor }, { id: 'ci2', course_id: C1, user_id: U.client }, { id: 'ci3', course_id: C1, user_id: DELETED },
        );
        if (act === 'approve') await academy.approveCourse(ORG, C1, U.manager, null);
        else await academy.rejectCourse(ORG, C1, U.manager, 'Needs work');
        expect(rowsOf(act === 'approve' ? 'academy_course_approved' : 'academy_course_rejected').map((r) => r.user_id)).toEqual([U.instructor]);
    });

    /** An ask left open by a member since moved to the Client role (it closes on every such move; this proves the tell holds anyway). */
    const clientAsk = (id: string) => {
        table('academy_enrollment_requests').push({ id, organization_id: ORG, session_id: S1, student_id: U.client, status: 'pending', message: null });
        world.store.tables.notifications.push({ id: 7000, organization_id: ORG, user_id: U.instructor, type: 'academy_request', kind: 'action', source: 'academy', source_id: id, resolved_at: null });
    };

    it('declining a Client\'s ask resolves it and tells the Client nothing', async () => {
        clientAsk('rq1');
        await academy.decideEnrollmentRequest(ORG, 'rq1', false, U.instructor, false, 'No');
        expect(openOwed('academy_request', 'rq1')).toEqual([]);
        expect(rowsOf('academy_request_denied', 'rq1')).toEqual([]);
    });

    it('the run cancelled closes a Client\'s ask and tells the Client nothing', async () => {
        clientAsk('rq2');
        await academy.setSessionStatus(ORG, S1, 'cancelled', U.instructor, false);
        expect(openOwed('academy_request', 'rq2')).toEqual([]);
        expect(rowsOf('academy_request_closed', 'rq2')).toEqual([]);
    });

    it('certifying a Client\'s enrolment pushes no completion to them', async () => {
        table('academy_enrollments').push(enrolment('e-client', U.client, { recommended_at: '2026-10-19T00:00:00.000Z' }));
        await academy.certifyAndComplete(ORG, 'e-client', U.manager, true);
        expect(table('academy_enrollments').find((e) => e.id === 'e-client')!.status).toBe('completed');
        expect(rowsOf('academy_completed', 'e-client')).toEqual([]);
    });
});

describe('academy_award_owed: the resolver before any creator', () => {
    /** A completed enrolment NOT AWARDED and its action row. */
    const owed = (id: string, studentId: number, sessionId = S1) => {
        table('academy_enrollments').push(enrolment(id, studentId, { status: 'completed', session_id: sessionId }));
        world.store.tables.notifications.push({ id: 8000 + world.store.tables.notifications.length, organization_id: ORG, user_id: U.manager, type: 'academy_award_owed', kind: 'action', source: 'academy', source_id: id, resolved_at: null });
    };

    it('the member gone resolves every award still owed about them, and no one else\'s', async () => {
        owed('a1', U.student);
        owed('a2', U.student2);
        await academyMemberGone(ORG, U.student);
        expect(openOwed('academy_award_owed', 'a1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'a1')[0].resolved_by).toBe('system:closed');
        expect(openOwed('academy_award_owed', 'a2')).toHaveLength(1);
    });

    it('by certificate: only the member\'s owed awards on courses that award it', async () => {
        course().certification_id = 5;
        table('academy_courses').push({ id: 'c2', organization_id: ORG, title: 'Other', status: 'published', certification_id: 6 });
        table('academy_sessions').push({ id: 's-c2', organization_id: ORG, course_id: 'c2', status: 'completed', is_implicit: false });
        owed('a1', U.student);
        owed('a2', U.student, 's-c2');
        expect(await resolveAwardOwed(ORG, { memberId: U.student, certificationId: 5 }, { by: 'user', userId: U.manager })).toBe(1);
        expect(openOwed('academy_award_owed', 'a1')).toEqual([]);
        expect(openOwed('academy_award_owed', 'a2')).toHaveLength(1);
    });

    it('an award already stamped is not read as owed; the by-id resolver names only its type', async () => {
        owed('a1', U.student);
        table('academy_enrollments').find((e) => e.id === 'a1')!.awarded_at = '2026-10-01T00:00:00.000Z';
        expect(await resolveAwardOwed(ORG, { memberId: U.student }, { by: 'system', reason: 'closed' })).toBe(0);
        expect(await resolveAwardOwedOf(ORG, ['a1'], { by: 'user', userId: U.manager })).toBe(1);
        expect(world.resolves.at(-1)).toMatchObject({ source: 'academy', sourceId: 'a1', types: ['academy_award_owed'], scope: 'group' });
    });

    it('fails closed without an org', async () => {
        await expect(resolveAwardOwed(undefined as unknown as string, { memberId: U.student }, { by: 'system', reason: 'closed' })).rejects.toThrow(/organizationId is required/);
        await expect(academyMemberGone(undefined as unknown as string, U.student)).rejects.toThrow(/organizationId is required/);
    });
});

// =============================================================================
// academy_course_review (written on submit; resolved by approve, return, archive and delete, and no other way) and
// the archive's resolves of academy_request and academy_recommended.
// =============================================================================

/** The review is owed to both managers. */
async function submitted(): Promise<void> {
    seedPassingOutline();
    course().status = 'draft';
    await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
    expect(openOwed('academy_course_review', C1).map((r) => r.user_id)).toEqual([U.manager, U.manager2]);
}

describe('academy_course_review: written with every path that resolves it', () => {
    it('written on submit to the Learning Managers less the submitter (a manager submitting is not owed it)', async () => {
        seedPassingOutline();
        course().status = 'draft';
        await academy.submitCourseForApproval(ORG, C1, U.manager, true);
        expect(openOwed('academy_course_review', C1).map((r) => r.user_id)).toEqual([U.manager2]);
        expect(rowsOf('academy_course_review', C1)[0]).toMatchObject({ kind: 'action', category: 'work', source: 'academy' });
    });

    it('a submit the checks refuse owes nothing', async () => {
        course().status = 'draft';
        await expect(academy.submitCourseForApproval(ORG, C1, U.manager, true)).rejects.toThrow(/can't be published yet/);
        expect(rowsOf('academy_course_review', C1)).toEqual([]);
    });

    it('approve resolves it for every manager, named to the approver', async () => {
        await submitted();
        await academy.approveCourse(ORG, C1, U.manager, null);
        expect(openOwed('academy_course_review', C1)).toEqual([]);
        expect(rowsOf('academy_course_review', C1).map((r) => r.resolved_by)).toEqual([`user:${U.manager}`, `user:${U.manager}`]);
    });

    it('return resolves it, named to the reviewer; the next submit owes a fresh review', async () => {
        await submitted();
        await academy.rejectCourse(ORG, C1, U.manager2, 'Link the new lesson');
        expect(openOwed('academy_course_review', C1)).toEqual([]);
        expect(rowsOf('academy_course_review', C1)[0].resolved_by).toBe(`user:${U.manager2}`);
        await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
        expect(openOwed('academy_course_review', C1)).toHaveLength(2);
    });

    it('archive resolves it (system:closed)', async () => {
        await submitted();
        session().status = 'completed';
        await academy.setCourseArchived(ORG, C1, true);
        expect(openOwed('academy_course_review', C1)).toEqual([]);
        expect(rowsOf('academy_course_review', C1)[0].resolved_by).toBe('system:closed');
    });

    it('delete resolves one still open (system:closed)', async () => {
        await submitted();
        course().status = 'archived';
        await academy.deleteCourse(ORG, C1, U.manager, true);
        expect(openOwed('academy_course_review', C1)).toEqual([]);
    });

    it('nothing else resolves it: an edit is refused in review, and an archive refused for an open run leaves it owed', async () => {
        await submitted();
        await expect(academy.updateCourse(ORG, C1, U.instructor, false, { title: 'x' })).rejects.toThrow('Editing is locked');
        await expect(academy.setCourseArchived(ORG, C1, true)).rejects.toThrow("Finish or cancel the course's runs first.");
        expect(openOwed('academy_course_review', C1)).toHaveLength(2);
        expect(course().status).toBe('pending_approval');
    });
});

describe('the course archived resolves its asks and its recommendations', () => {
    it('refused while a dated run is scheduled or running: nothing closes', async () => {
        const id = await ask();
        await expect(academy.setCourseArchived(ORG, C1, true)).rejects.toThrow("Finish or cancel the course's runs first.");
        session().status = 'in_progress';
        await expect(academy.setCourseArchived(ORG, C1, true)).rejects.toThrow("Finish or cancel the course's runs first.");
        expect(openOwed('academy_request', id)).toHaveLength(1);
        expect(course().status).toBe('published');
    });

    it('a pending ask closes undecided: resolved system:closed, the member told', async () => {
        const id = await ask();
        session().status = 'completed';
        askRow().status = 'pending';
        await academy.setCourseArchived(ORG, C1, true);
        expect(askRow().status).toBe('closed');
        expect(openOwed('academy_request', id)).toEqual([]);
        expect(rowsOf('academy_request', id)[0].resolved_by).toBe('system:closed');
        expect(rowsOf('academy_request_closed', id).map((r) => r.user_id)).toEqual([U.student]);
    });

    it('an open recommendation stops being owed (system:closed); a self-paced course\'s implicit run never blocks', async () => {
        const id = await recommended();
        session().is_implicit = true;
        session().status = 'in_progress';
        await academy.setCourseArchived(ORG, C1, true);
        expect(course().status).toBe('archived');
        expect(openOwed('academy_recommended', id)).toEqual([]);
        expect(rowsOf('academy_recommended', id)[0].resolved_by).toBe('system:closed');
    });

    it('un-archiving closes nothing more', async () => {
        course().status = 'archived';
        await academy.setCourseArchived(ORG, C1, false);
        expect(course().status).toBe('draft');
        expect(world.resolves).toEqual([]);
    });
});

// =============================================================================
// academy_award_owed's Admin resolves: any Admin award of the certificate to the member, single or bulk, stamps the NOT
// AWARDED enrolment (awarded_at / awarded_by) and resolves its owed row, named to the awarder; the certificate deleted
// closes every owed row of it (`system:closed`). The REAL lib/db/system.ts and lib/db/structure.ts writers over this
// world.
// =============================================================================
describe('academy_award_owed: the Admin award paths and the certificate delete resolve it', () => {
    const owedAward = (id: string, studentId: number) => {
        table('academy_enrollments').push(enrolment(id, studentId, { status: 'completed', awarded_by: null }));
        world.store.tables.notifications.push({ id: 8500 + world.store.tables.notifications.length, organization_id: ORG, user_id: U.manager2, type: 'academy_award_owed', kind: 'action', source: 'academy', source_id: id, resolved_at: null });
    };
    const enr = (id: string) => table('academy_enrollments').find((e) => e.id === id)!;
    const real = () => vi.importActual<typeof import('../lib/db/system')>('../lib/db/system');
    beforeEach(() => {
        world.store.tables.user_certifications = [];
        course().certification_id = 5;
        owedAward('aw1', U.student);
        owedAward('aw2', U.student2);
    });

    it('a single Admin award stamps the member\'s NOT AWARDED enrolment and resolves its owed row, and no one else\'s', async () => {
        const { awardCertification } = await real();
        await awardCertification(U.student, 5, U.manager, ORG);
        expect(enr('aw1')).toMatchObject({ awarded_by: U.manager });
        expect(enr('aw1').awarded_at).toEqual(expect.any(String));
        expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'aw1')[0].resolved_by).toBe(`user:${U.manager}`);
        expect(enr('aw2').awarded_at).toBeNull();
        expect(openOwed('academy_award_owed', 'aw2')).toHaveLength(1);
    });

    it('an award of a certificate the member already holds renews it, and still settles what was owed', async () => {
        table('user_certifications').push({ user_id: U.student, certification_id: 5, awarded_at: '2024-01-01T00:00:00.000Z', awarded_by: U.manager2, reviewed_at: null, reviewed_by: null });
        const { awardCertification } = await real();
        await awardCertification(U.student, 5, U.manager, ORG);
        expect(table('user_certifications')).toHaveLength(1);
        expect(table('user_certifications')[0]).toMatchObject({ awarded_by: U.manager2, reviewed_by: U.manager });
        expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
    });

    it('a bulk Admin award settles each member (a holder renewed, a new holder awarded)', async () => {
        table('user_certifications').push({ user_id: U.student, certification_id: 5, awarded_at: '2024-01-01T00:00:00.000Z', awarded_by: U.manager2, reviewed_at: null, reviewed_by: null });
        const { bulkAwardCertification } = await real();
        const res = await bulkAwardCertification([U.student, U.student2], 5, U.manager, ORG);
        expect(res).toEqual({ updated: 2, total: 2, skipped: 0, renewed: 1 });
        expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
        expect(openOwed('academy_award_owed', 'aw2')).toEqual([]);
        expect(enr('aw2')).toMatchObject({ awarded_by: U.manager });
    });

    it('an award of another certificate settles nothing', async () => {
        table('certifications').push({ id: 7, organization_id: ORG, name: 'Pilot' });
        const { awardCertification } = await real();
        await awardCertification(U.student, 7, U.manager, ORG);
        expect(openOwed('academy_award_owed', 'aw1')).toHaveLength(1);
        expect(enr('aw1').awarded_at).toBeNull();
    });

    it('the certificate deleted closes every owed row of it (system:closed)', async () => {
        const { deleteCertification } = await real();
        await deleteCertification(5, ORG);
        expect(table('certifications').some((c) => c.id === 5)).toBe(false);
        for (const id of ['aw1', 'aw2']) {
            expect(openOwed('academy_award_owed', id)).toEqual([]);
            expect(rowsOf('academy_award_owed', id)[0].resolved_by).toBe('system:closed');
        }
    });

    // Review fix: a resolve that fails once must not leave a stamped enrolment behind an open row. Every finder reads
    // awarded_at NULL, so the stamp would hide the row from every later path for good.
    describe('a resolve that fails once: the award stands, the enrolment stays NOT AWARDED with its row open, and a later path settles it', () => {
        const failOnceThenAward = async () => {
            const { awardCertification } = await real();
            spine.resolveFailsLeft = 1;
            await awardCertification(U.student, 5, U.manager, ORG); // the award stands: the miss is logged, not thrown
            expect(table('user_certifications').filter((h) => h.user_id === U.student && h.certification_id === 5)).toHaveLength(1);
            expect(enr('aw1').awarded_at).toBeNull();
            expect(openOwed('academy_award_owed', 'aw1')).toHaveLength(1);
        };

        it('the next award of it (a renewal) resolves and stamps it', async () => {
            await failOnceThenAward();
            const { awardCertification } = await real();
            await awardCertification(U.student, 5, U.manager2, ORG);
            expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'aw1')[0].resolved_by).toBe(`user:${U.manager2}`);
            expect(enr('aw1')).toMatchObject({ awarded_by: U.manager2 });
        });

        it('a bulk award resolves and stamps it', async () => {
            await failOnceThenAward();
            const { bulkAwardCertification } = await real();
            await bulkAwardCertification([U.student], 5, U.manager, ORG);
            expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
            expect(enr('aw1').awarded_at).toEqual(expect.any(String));
        });

        it('the member gone resolves it', async () => {
            await failOnceThenAward();
            await academyMemberGone(ORG, U.student);
            expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'aw1')[0].resolved_by).toBe('system:closed');
        });

        it('the certificate withdrawn and deleted closes it', async () => {
            await failOnceThenAward();
            const { revokeCertification, deleteCertification } = await real();
            await revokeCertification(U.student, 5, ORG, U.manager);
            await deleteCertification(5, ORG);
            expect(openOwed('academy_award_owed', 'aw1')).toEqual([]);
        });

        it('a bulk award stamps the members whose rows resolved and leaves only the one that failed', async () => {
            const { bulkAwardCertification } = await real();
            spine.resolveFailsLeft = 1;
            await bulkAwardCertification([U.student, U.student2], 5, U.manager, ORG);
            const open = ['aw1', 'aw2'].filter((id) => openOwed('academy_award_owed', id).length > 0);
            expect(open).toHaveLength(1);
            for (const id of ['aw1', 'aw2']) expect(enr(id).awarded_at === null).toBe(open.includes(id));
        });
    });

    it('a row that will not close refuses the certificate delete; the retry closes it and deletes', async () => {
        const { deleteCertification } = await real();
        spine.resolveFailsLeft = 1;
        await expect(deleteCertification(5, ORG)).rejects.toThrow(/couldn't be checked/);
        expect(table('certifications').some((c) => c.id === 5)).toBe(true);
        expect(['aw1', 'aw2'].filter((id) => openOwed('academy_award_owed', id).length > 0)).toHaveLength(1);
        await deleteCertification(5, ORG);
        expect(table('certifications').some((c) => c.id === 5)).toBe(false);
        for (const id of ['aw1', 'aw2']) expect(openOwed('academy_award_owed', id)).toEqual([]);
    });
});

// =============================================================================
// academy_award_owed's creators (certify and complete without the award, single and bulk) and its academy-side
// resolves: award_completed and a later academy award (named to the awarder, then the stamp), the course's certificate
// relinked or cleared (`system:closed`, before the link changes; a row that will not close refuses it), the completion
// withdrawn (`system:withdrawn`, single and bulk), the course deleted (`system:closed`) and the member gone.
// =============================================================================
describe('academy_award_owed: written by certify without the award, with every Academy path that resolves it', () => {
    const enr = (id: string) => table('academy_enrollments').find((e) => e.id === id)!;
    beforeEach(() => {
        world.store.tables.user_certifications = [];
        course().certification_id = 5;
        world.awarders = [U.manager, U.manager2];
    });
    /** Owed to U.manager2 (the other awarder). */
    const unawarded = async (id: string, studentId: number = U.student): Promise<string> => {
        table('academy_enrollments').push(enrolment(id, studentId));
        await academy.certifyAndComplete(ORG, id, U.manager, false, false);
        expect(openOwed('academy_award_owed', id).map((r) => r.user_id)).toEqual([U.manager2]);
        return id;
    };
    /** A second course awarding certificate 5, with one run. */
    const secondCourse = () => {
        table('academy_courses').push({ id: 'c2', organization_id: ORG, title: 'Refresher', status: 'published', access: 'gated', delivery: 'cohort', certification_id: 5, created_by: U.instructor });
        table('academy_sessions').push({ id: 's-c2', organization_id: ORG, course_id: 'c2', title: 'Run', status: 'in_progress', is_implicit: false });
    };

    it('the single creator: subject the enrolment, to the awarders less the completer; with no one else to award it, no row', async () => {
        await unawarded('e1');
        world.awarders = [U.manager];
        table('academy_enrollments').push(enrolment('e2', U.student2));
        await academy.certifyAndComplete(ORG, 'e2', U.manager, false, false);
        expect(enr('e2').status).toBe('completed');
        expect(rowsOf('academy_award_owed', 'e2')).toEqual([]);
    });

    it('the bulk creator: one row per enrolment per awarder (a repeated id once); the bulk with the award owes nothing', async () => {
        table('academy_enrollments').push(enrolment('e1', U.student), enrolment('e2', U.student2), enrolment('e3', U.instructor));
        await certifyEnrollmentsBulk(ORG, ['e1', 'e2', 'e1'], false, U.manager, true);
        for (const id of ['e1', 'e2']) expect(rowsOf('academy_award_owed', id).map((r) => r.user_id)).toEqual([U.manager2]);
        await certifyEnrollmentsBulk(ORG, ['e3'], true, U.manager, true);
        expect(rowsOf('academy_award_owed', 'e3')).toEqual([]);
    });

    it('award_completed resolves it, named to the awarder, then stamps it; nobody else\'s', async () => {
        await unawarded('e1');
        await unawarded('e2', U.student2);
        await awardCompleted(ORG, 'e1', U.manager2, true);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe(`user:${U.manager2}`);
        expect(enr('e1')).toMatchObject({ awarded_by: U.manager2 });
        expect(openOwed('academy_award_owed', 'e2')).toHaveLength(1);
        expect(enr('e2').awarded_at).toBeNull();
    });

    it('a later academy award of the certificate settles it: the learner certified with the award on another course giving it', async () => {
        await unawarded('e1');
        secondCourse();
        table('academy_enrollments').push(enrolment('e9', U.student, { session_id: 's-c2' }));
        await academy.certifyAndComplete(ORG, 'e9', U.manager2, true, true);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe(`user:${U.manager2}`);
        expect(enr('e1')).toMatchObject({ awarded_by: U.manager2 });
        expect(enr('e9')).toMatchObject({ status: 'completed', awarded_by: U.manager2 });
    });

    it.each([
        ['relinked to another certificate', 7],
        ['cleared', null],
    ] as const)('the course\'s certificate %s: closed (system:closed) before the link changes; another course\'s owed award untouched', async (_what, target) => {
        await unawarded('e1');
        secondCourse();
        table('academy_enrollments').push(enrolment('e8', U.student2, { session_id: 's-c2', status: 'completed' }));
        world.store.tables.notifications.push({ id: 9100, organization_id: ORG, user_id: U.manager2, type: 'academy_award_owed', kind: 'action', source: 'academy', source_id: 'e8', resolved_at: null });
        table('certifications').push({ id: 7, organization_id: ORG, name: 'Pilot' });
        await academy.setCourseCertification(ORG, C1, target, U.manager, true);
        expect(course().certification_id).toBe(target);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:closed');
        expect(openOwed('academy_award_owed', 'e8')).toHaveLength(1);
    });

    it('relinked to the same certificate: nothing closes', async () => {
        await unawarded('e1');
        await academy.setCourseCertification(ORG, C1, 5, U.manager, true);
        expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
    });

    it('a row that will not close refuses the change in words, nothing changed; the retry closes it and changes it', async () => {
        await unawarded('e1');
        spine.resolveFailsLeft = 1;
        const err = await academy.setCourseCertification(ORG, C1, null, U.manager, true).then(() => null, (e: unknown) => e);
        expect((err as { clientCode?: string }).clientCode).toBe('OWED_AWARDS_UNCLOSED');
        expect(course().certification_id).toBe(5);
        expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
        await academy.setCourseCertification(ORG, C1, null, U.manager, true);
        expect(course().certification_id).toBeNull();
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
    });

    it('the completion withdrawn resolves it (system:withdrawn), single and bulk', async () => {
        await unawarded('e1');
        await unawarded('e2', U.student2);
        await academy.withdrawEnrollment(ORG, 'e1', U.instructor, false);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:withdrawn');
        await academy.withdrawEnrollmentsBulk(ORG, S1, ['e2'], U.instructor, false);
        expect(openOwed('academy_award_owed', 'e2')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e2')[0].resolved_by).toBe('system:withdrawn');
    });

    it('the course deleted resolves it (system:closed)', async () => {
        await unawarded('e1');
        course().status = 'archived';
        await academy.deleteCourse(ORG, C1, U.manager, true);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:closed');
    });

    it('the member gone resolves one it wrote (system:closed)', async () => {
        await unawarded('e1');
        await academyMemberGone(ORG, U.student);
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:closed');
    });

    // The review's strands: a path that changes the enrolment first and resolves after, best-effort, left a row no finder
    // reads again (every finder reads `completed` only, and a deleted course cascades its enrolments away).
    describe('a row that will not close: closed before the change, or the change refused (nothing strands it)', () => {
        const refusedWith = async (p: Promise<unknown>): Promise<string | undefined> =>
            ((await p.then(() => null, (e: unknown) => e)) as { clientCode?: string } | null)?.clientCode;

        it('the single withdraw is refused in words, still a completion its finders read; the retry closes it and withdraws', async () => {
            await unawarded('e1');
            spine.resolveFailsLeft = 1;
            expect(await refusedWith(academy.withdrawEnrollment(ORG, 'e1', U.instructor, false))).toBe('AWARD_OWED_UNCLOSED');
            expect(enr('e1').status).toBe('completed');
            expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
            expect((await owedAwards(ORG, { memberIds: [U.student] })).map((o) => o.id)).toEqual(['e1']);
            await academy.withdrawEnrollment(ORG, 'e1', U.instructor, false);
            expect(enr('e1').status).toBe('withdrawn');
            expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:withdrawn');
        });

        it('the bulk withdraw is refused in words, nobody withdrawn; the retry closes the rest and withdraws them all', async () => {
            await unawarded('e1');
            await unawarded('e2', U.student2);
            table('academy_enrollments').push(enrolment('e3', U.instructor));
            spine.resolveFailsLeft = 1;
            expect(await refusedWith(academy.withdrawEnrollmentsBulk(ORG, S1, ['e1', 'e2', 'e3'], U.instructor, false))).toBe('AWARD_OWED_UNCLOSED');
            expect(['e1', 'e2', 'e3'].map((id) => enr(id).status)).toEqual(['completed', 'completed', 'in_progress']);
            expect(openOwed('academy_award_owed', 'e1').length + openOwed('academy_award_owed', 'e2').length).toBe(1);
            expect(await academy.withdrawEnrollmentsBulk(ORG, S1, ['e1', 'e2', 'e3'], U.instructor, false)).toBe(3);
            for (const id of ['e1', 'e2']) {
                expect(openOwed('academy_award_owed', id)).toEqual([]);
                expect(rowsOf('academy_award_owed', id)[0].resolved_by).toBe('system:withdrawn');
            }
        });

        it('the course delete is refused in words (OWED_AWARDS_UNCLOSED), the course and the row still there; the retry closes it and deletes', async () => {
            await unawarded('e1');
            course().status = 'archived';
            spine.resolveFailsLeft = 1;
            expect(await refusedWith(academy.deleteCourse(ORG, C1, U.manager, true))).toBe('OWED_AWARDS_UNCLOSED');
            expect(table('academy_courses').some((c) => c.id === C1)).toBe(true);
            expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
            await academy.deleteCourse(ORG, C1, U.manager, true);
            expect(table('academy_courses').some((c) => c.id === C1)).toBe(false);
            expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:closed');
        });

        it('a certify that completes it between the withdraw\'s close and its flip: resolved after the flip', async () => {
            table('academy_enrollments').push(enrolment('e1', U.student));
            spine.afterOwedResolve = () => academy.certifyAndComplete(ORG, 'e1', U.manager, false, false);
            await academy.withdrawEnrollment(ORG, 'e1', U.instructor, false);
            expect(enr('e1').status).toBe('withdrawn');
            expect(rowsOf('academy_award_owed', 'e1')).toHaveLength(1);
            expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:withdrawn');
        });

        it.each([
            ['single', () => academy.withdrawEnrollment(ORG, 'e1', U.instructor, false)],
            ['bulk', () => academy.withdrawEnrollmentsBulk(ORG, S1, ['e1'], U.instructor, false)],
        ] as const)('the owed row landing after a %s withdraw has resolved: certify reads it again and closes it, the learner not told', async (_how, withdraw) => {
            table('academy_enrollments').push(enrolment('e1', U.student));
            spine.beforeOwedSend = withdraw;
            await academy.certifyAndComplete(ORG, 'e1', U.manager, false, false);
            expect(enr('e1').status).toBe('withdrawn');
            expect(rowsOf('academy_award_owed', 'e1')).toHaveLength(1);
            expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
            expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe('system:withdrawn');
            expect(rowsOf('academy_completed_unawarded', 'e1')).toEqual([]);
        });
    });
});

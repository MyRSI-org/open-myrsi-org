// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A withdrawn enrolment's verdicts count for nothing and show nowhere; a rejoin starts them again
// =============================================================================
// While a learner is withdrawn their verdicts on that run stay in the table (033's academy_claim_seat deletes them only
// when they take the seat again), so every reader must leave them unread: the grid (one enrolment's detail, the run's
// roster), both recommend paths and the training record. Each is proved by what it returns AND by the reads it made (no
// select of academy_outcome_results names the withdrawn enrolment). A rejoined learner is not recommendable until
// assessed again. The rejoin itself is 033's; the row store's academy_claim_seat does the same.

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

const { resetAcademyWorld, world, enrolment, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { RenderableDenial } = await import('../lib/errors');

const E = 'e-left';
const OUTCOME = 21;

beforeEach(async () => {
    resetAcademyWorld();
    const t = world.store.tables;
    t.academy_courses[0].access = 'open';
    t.academy_outcomes.push({ id: OUTCOME, course_id: C1, title: 'Splint a limb', required: true, sort_order: 10 });
    t.academy_enrollments.push(enrolment(E, U.student, { attendance: 'present', rsvp: 'yes', enrolled_at: '2026-10-01T00:00:00.000Z' }));
    await academy.assessOutcome(ORG, E, OUTCOME, 'competent', U.instructor, false, 'Clean.');
    // Competent in everything required: ready, until they leave.
    expect((await roster())[0].readyToRecommend).toBe(true);
    await academy.withdrawEnrollment(ORG, E, U.student, false);
    world.store.calls.length = 0;
});

const roster = async () => (await academy.getSessionDetail(ORG, S1, U.instructor, false, true)).enrollments;
/** Every read of the verdicts table since the last reset of the call log that names the withdrawn enrolment. */
const verdictReadsOfIt = () => world.store.calls.filter((c) => c.table === 'academy_outcome_results' && c.verb === 'select'
    && c.preds.some((p) => (p.op === 'eq' && p.val === E) || (p.op === 'in' && (p.val as unknown[]).includes(E))));

describe('while withdrawn, the verdicts are read nowhere', () => {
    it('the verdicts are still in the table (only a rejoin deletes them)', () => {
        expect(world.store.tables.academy_outcome_results.filter((r) => r.enrollment_id === E)).toHaveLength(1);
    });

    it('one enrolment\'s detail (the grid\'s, and the learner\'s own) shows no verdict', async () => {
        for (const [who, manage, instruct] of [[U.instructor, false, true], [U.manager, true, true], [U.student, false, false]] as const) {
            const { enrollment } = await academy.getEnrollmentDetail(ORG, E, who, manage, instruct);
            expect(enrollment.outcomeResults, `reader ${who}`).toEqual([]);
        }
        expect(verdictReadsOfIt()).toEqual([]);
    });

    it('the run\'s roster does not count them ready', async () => {
        expect((await roster())[0]).toMatchObject({ id: E, status: 'withdrawn', readyToRecommend: false });
        expect(verdictReadsOfIt()).toEqual([]);
    });

    it('the recommend path neither reads them nor accepts the learner', async () => {
        expect(await academy.recommendEnrollmentsBulk(ORG, S1, [E], U.instructor, false)).toEqual({ recommended: 0, skipped: 1, own: 0 });
        expect(verdictReadsOfIt()).toEqual([]);
        expect(world.store.tables.academy_enrollments[0].recommended_at).toBeNull();
    });

    it('the training record shows the enrolment with no verdict', async () => {
        const transcript = await academy.reportMemberTranscript(ORG, U.student);
        const row = transcript.rows.find((r) => r.enrollmentId === E);
        expect(row).toMatchObject({ status: 'withdrawn', outcomes: [] });
        expect(verdictReadsOfIt()).toEqual([]);
    });
});

describe('a learner re-enrolling themselves', () => {
    it('is refused in plain words and nothing of their record is cleared: no path wipes it', async () => {
        const refused = await academy.selfEnroll(ORG, S1, U.student).then(() => null, (e: unknown) => e);
        expect(refused).toBeInstanceOf(RenderableDenial);
        expect((refused as InstanceType<typeof RenderableDenial>).clientCode).toBe('REJOIN_KEEPS_RECORD');
        expect((refused as Error).message).toBe('You finished or were marked on this run before leaving it, and taking a place again would clear that, so it is closed to you for now.');
        const row = world.store.tables.academy_enrollments.find((e) => e.id === E)!;
        expect(row).toMatchObject({ status: 'withdrawn', rsvp: 'yes', attendance: 'present' });
        expect(world.store.tables.academy_outcome_results.filter((r) => r.enrollment_id === E)).toHaveLength(1);
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat')).toEqual([]);
    });
});

describe('a rejoined learner (069 applied) keeps their record', () => {
    it('taking the seat again keeps the verdicts, answer and attendance: still recommendable, the verdict read back', async () => {
        world.seatKeepApplied = true;
        await academy.selfEnroll(ORG, S1, U.student);
        const row = world.store.tables.academy_enrollments.find((e) => e.id === E)!;
        expect(row).toMatchObject({ status: 'enrolled', rsvp: 'yes', attendance: 'present' });
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat')).toEqual([]);
        expect(world.store.tables.academy_outcome_results.filter((r) => r.enrollment_id === E)).toHaveLength(1);
        expect((await roster())[0].readyToRecommend).toBe(true);
        expect(await academy.recommendEnrollmentsBulk(ORG, S1, [E], U.instructor, false)).toEqual({ recommended: 1, skipped: 0, own: 0 });
        expect(row.recommended_by).toBe(U.instructor);
    });
});

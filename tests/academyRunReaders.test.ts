// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A run and an enrolment are read only by those who hold them
// =============================================================================
// `academy:get_session` (the roster) and `academy:get_enrollment` (one learner's progress, verdicts and notes) used to
// answer any academy:instruct holder about any run in the org. Now: a Learning Manager reads any; an instructor
// (academy:instruct) only a run they hold, as one of its instructors or its course's; the learner their own enrolment.
// Anyone else, an instructor of ANOTHER run included, gets the ONE 404 that a missing or foreign record gets: the same
// code, status and words, so the answer never tells the three apart. The REAL readers against the Academy row store.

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

/** Another run of the same course, held by instructor 11 alone; and a course instructor 12 of. */
const OTHER_RUN = 's2';
const OTHER_INSTRUCTOR = 11;
const COURSE_INSTRUCTOR = 12;

beforeEach(() => {
    resetAcademyWorld();
    const t = world.store.tables;
    for (const id of [OTHER_INSTRUCTOR, COURSE_INSTRUCTOR]) t.users.push({ id, organization_id: ORG, role_id: 7, name: `Member ${id}`, deleted_at: null });
    t.academy_sessions.push({ id: OTHER_RUN, organization_id: ORG, course_id: C1, title: 'Run two', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false });
    t.academy_session_instructors.push({ id: 'si2', session_id: OTHER_RUN, user_id: OTHER_INSTRUCTOR });
    t.academy_enrollments.push(enrolment('e1', U.student, { source: 'assigned', enrolled_at: '2026-10-01T00:00:00.000Z', rsvp: 'yes', attendance: 'late', present_minutes: 40 }));
    t.academy_outcomes.push({ id: 21, course_id: C1, title: 'Splint a limb', required: true, sort_order: 10 });
    t.academy_outcome_results.push({ id: 900, enrollment_id: 'e1', outcome_id: 21, verdict: 'not_yet_competent', note: 'Splint too loose', assessed_by: U.instructor, assessed_at: '2026-10-02T00:00:00.000Z' });
    // A foreign org's enrolment and run, to read across.
    t.academy_sessions.push({ id: 's-foreign', organization_id: 'org-other', course_id: 'c-foreign', title: 'Theirs', status: 'scheduled', is_implicit: false });
    t.academy_enrollments.push(enrolment('e-foreign', 900, { organization_id: 'org-other', session_id: 's-foreign' }));
});

/** The one 404: its code, status and words, whatever the cause. */
async function gone(p: Promise<unknown>) {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected the one 404').toBeInstanceOf(RenderableDenial);
    const d = err as InstanceType<typeof RenderableDenial>;
    return { code: d.clientCode, status: d.httpStatus, words: d.message };
}
const ONE_404 = { code: 'RECORD_GONE', status: 404, words: 'That is no longer available.' };

describe('get_enrollment: the learner, a Learning Manager, or an instructor of THIS run', () => {
    it('an instructor of another run of the same course gets the one 404', async () => {
        expect(await gone(academy.getEnrollmentDetail(ORG, 'e1', OTHER_INSTRUCTOR, false, true))).toEqual(ONE_404);
    });

    it('the one 404 is the same answer as a missing enrolment and another org\'s', async () => {
        expect(await gone(academy.getEnrollmentDetail(ORG, 'e-missing', OTHER_INSTRUCTOR, false, true))).toEqual(ONE_404);
        expect(await gone(academy.getEnrollmentDetail(ORG, 'e-foreign', U.manager, true, true))).toEqual(ONE_404);
    });

    it('a member with academy:view alone, and a run\'s instructor whose role lost academy:instruct, get it too', async () => {
        expect(await gone(academy.getEnrollmentDetail(ORG, 'e1', U.student2, false, false))).toEqual(ONE_404);
        expect(await gone(academy.getEnrollmentDetail(ORG, 'e1', U.instructor, false, false))).toEqual(ONE_404);
    });

    it('the run\'s instructor, the course\'s instructor, a Learning Manager and the learner read it, with the verdict\'s note and this run\'s facts', async () => {
        world.store.tables.academy_course_instructors.push({ id: 'ci12', course_id: C1, user_id: COURSE_INSTRUCTOR });
        for (const [who, manage, instruct] of [[U.instructor, false, true], [COURSE_INSTRUCTOR, false, true], [U.manager, true, true], [U.student, false, false]] as const) {
            const { enrollment } = await academy.getEnrollmentDetail(ORG, 'e1', who, manage, instruct);
            expect(enrollment.id, `reader ${who}`).toBe('e1');
            expect(enrollment.outcomeResults).toEqual([expect.objectContaining({ outcomeId: 21, verdict: 'not_yet_competent', note: 'Splint too loose' })]);
            expect(enrollment).toMatchObject({ rsvp: 'yes', attendance: 'late', presentMinutes: 40 });
        }
    });
});

describe('get_session: a Learning Manager, or an instructor who holds the run', () => {
    it('an instructor of another run gets the one 404, the same as a missing or foreign run', async () => {
        expect(await gone(academy.getSessionDetail(ORG, S1, OTHER_INSTRUCTOR, false, true))).toEqual(ONE_404);
        expect(await gone(academy.getSessionDetail(ORG, 's-missing', OTHER_INSTRUCTOR, false, true))).toEqual(ONE_404);
        expect(await gone(academy.getSessionDetail(ORG, 's-foreign', U.manager, true, true))).toEqual(ONE_404);
    });

    it('a holder without academy:instruct gets it too', async () => {
        expect(await gone(academy.getSessionDetail(ORG, S1, U.instructor, false, false))).toEqual(ONE_404);
    });

    it('its instructor, its course\'s instructor and a Learning Manager read the roster with this run\'s answers and attendance', async () => {
        world.store.tables.academy_course_instructors.push({ id: 'ci12', course_id: C1, user_id: COURSE_INSTRUCTOR });
        for (const [who, manage] of [[U.instructor, false], [COURSE_INSTRUCTOR, false], [U.manager, true]] as const) {
            const { session, enrollments } = await academy.getSessionDetail(ORG, S1, who, manage, true);
            expect(session.id, `reader ${who}`).toBe(S1);
            expect(enrollments.map((e) => e.id)).toEqual(['e1']);
            expect(enrollments[0]).toMatchObject({ rsvp: 'yes', attendance: 'late', presentMinutes: 40, readyToRecommend: false });
        }
    });

    it('the other run\'s instructor reads their own run, never this one\'s roster', async () => {
        const { enrollments } = await academy.getSessionDetail(ORG, OTHER_RUN, OTHER_INSTRUCTOR, false, true);
        expect(enrollments).toEqual([]);
    });
});

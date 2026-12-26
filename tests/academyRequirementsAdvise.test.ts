// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// What a course asks of a learner is advice, never a gate
// =============================================================================
// academy:set_course_requirements stores who a course is meant for (a unit, a minimum rank) and what it asks (017's
// kinds, parsed by parseRequirements), changing the stored list by its difference. A member short of every one of
// them still takes a seat on an open course and still asks for a place on a gated one: neither path reads the
// requirements at all. The REAL writers against the row store (tests/fixtures/academyWorld.ts).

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

const { resetAcademyWorld, world, seedPassingOutline, openOwed, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { setCourseRequirements } = await import('../lib/db/academy/build');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];
const stored = () => t().academy_course_requirements.map((r) => [r.kind, r.certification_id ?? r.specialisation_id ?? r.tenure_days]);
const EVERYTHING = [
    { kind: 'certification', certificationId: 5 },
    { kind: 'specialisation', specialisationId: 6 },
    { kind: 'tenure_days', days: 3650 },
];

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
});

describe('a member short of every requirement still takes a seat and asks', () => {
    beforeEach(async () => {
        await setCourseRequirements(ORG, C1, U.instructor, false, { unitId: 3, minRankId: 4, requirements: EVERYTHING });
        // The learner holds nothing it asks for: no certificate, no specialisation, a day's service, no unit or rank.
        expect(stored()).toEqual([['certification', 5], ['specialisation', 6], ['tenure_days', 3650]]);
        expect(course()).toMatchObject({ unit_id: 3, min_rank_id: 4 });
    });

    it('takes a seat on an open course, and the seat path never reads the requirements', async () => {
        course().access = 'open';
        const from = world.store.calls.length;
        await academy.selfEnroll(ORG, S1, U.student);
        expect(world.rpcCalls.map((c) => c.fn)).toEqual(['academy_claim_seat']);
        expect(t().academy_enrollments.map((e) => e.student_id)).toEqual([U.student]);
        expect(world.store.calls.slice(from).filter((c) => c.table === 'academy_course_requirements')).toEqual([]);
    });

    it('asks for a place on a gated course; the ask is written and owed; the ask path never reads the requirements', async () => {
        const from = world.store.calls.length;
        await academy.requestEnrollment(ORG, S1, U.student, null);
        const ask = t().academy_enrollment_requests[0];
        expect(ask).toMatchObject({ student_id: U.student, status: 'pending' });
        expect(openOwed('academy_request', ask.id as string)).toHaveLength(1);
        expect(world.store.calls.slice(from).filter((c) => c.table === 'academy_course_requirements')).toEqual([]);
    });

    it('is assigned by an instructor all the same', async () => {
        await academy.assignStudents(ORG, S1, [U.student2], U.instructor, false);
        expect(t().academy_enrollments.map((e) => e.student_id)).toEqual([U.student2]);
    });
});

describe('the list is written by its difference, from what parseRequirements accepts', () => {
    it('a kept row is not rewritten; a changed service time and a dropped target are; a new one is added', async () => {
        await setCourseRequirements(ORG, C1, U.instructor, false, { requirements: EVERYTHING });
        const certRow = t().academy_course_requirements.find((r) => r.kind === 'certification')!;
        const from = world.store.writes().length;
        await setCourseRequirements(ORG, C1, U.instructor, false, { requirements: [{ kind: 'certification', certificationId: 5 }, { kind: 'tenure_days', days: 30 }] });
        expect(stored()).toEqual([['certification', 5], ['tenure_days', 30]]);
        expect(t().academy_course_requirements.find((r) => r.kind === 'certification')!.id).toBe(certRow.id);
        expect(world.store.writes().slice(from).map((c) => c.verb)).toEqual(['delete', 'insert']);
        expect(t().academy_course_requirements.every((r) => r.organization_id === ORG && r.course_id === C1)).toBe(true);
    });

    it('a unit and rank cleared with null; left out, left alone', async () => {
        await setCourseRequirements(ORG, C1, U.instructor, false, { unitId: 3, minRankId: 4 });
        await setCourseRequirements(ORG, C1, U.instructor, false, { unitId: null });
        expect(course()).toMatchObject({ unit_id: null, min_rank_id: 4 });
    });

    it('a malformed list is refused in parseRequirements\' words, and a list over twenty in the course\'s', async () => {
        await expect(setCourseRequirements(ORG, C1, U.instructor, false, { requirements: [{ kind: 'tenure_days', days: 0 }] }))
            .rejects.toThrow('Time in the org is 1 to 3650 days.');
        await expect(setCourseRequirements(ORG, C1, U.instructor, false, { requirements: [{ kind: 'certification', certificationId: 5 }, { kind: 'certification', certificationId: 5 }] }))
            .rejects.toThrow('A requirement is listed twice.');
        const many = Array.from({ length: 21 }, (_, i) => ({ kind: 'certification', certificationId: i + 1 }));
        await expect(setCourseRequirements(ORG, C1, U.instructor, false, { requirements: many })).rejects.toThrow('A course can ask for at most 20 things.');
        expect(t().academy_course_requirements).toEqual([]);
    });

    it('only the course\'s authors or a Learning Manager set it', async () => {
        await expect(setCourseRequirements(ORG, C1, U.student, false, { requirements: EVERYTHING })).rejects.toThrow('You are not an instructor of this course.');
        await setCourseRequirements(ORG, C1, U.manager, true, { requirements: EVERYTHING });
        expect(stored()).toHaveLength(3);
    });
});

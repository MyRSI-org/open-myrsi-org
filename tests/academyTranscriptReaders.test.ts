// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Who reads a member's training record, through the REAL router and reader. The member; a Learning Manager; an
// instructor of a run the member was on (still on it); the service-file readers (admin:user:update and HR's case-file
// rungs), who need no academy permission; nobody else. A Client never, whatever they hold; with the Academy off,
// nobody; a member of another org is not here. Every refusal is the ONE 404.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', async () => (await import('./fixtures/academyReadsHarness')).dbMock());
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));

const query = (await import('../api/query')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { ACADEMY_GONE_WORDS } = await import('../lib/academyReads');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, readAs, harness, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

const INSTRUCT = ['academy:view', 'academy:instruct'];
const ANOTHER_RUN = '00000000-0000-4000-8000-000000000053';
const ANOTHER_INSTRUCTOR = 12;

beforeEach(() => {
    seedReads();
    const t = world.store.tables;
    t.users.push({ id: ANOTHER_INSTRUCTOR, organization_id: ORG, role_id: 7, name: 'Member 12', deleted_at: null });
    t.academy_sessions.push({ id: ANOTHER_RUN, organization_id: ORG, course_id: ID.CU, title: 'Run three', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false, starts_at: '2099-02-01T10:00:00.000Z' });
    t.academy_session_instructors.push({ id: 104, session_id: ANOTHER_RUN, user_id: ANOTHER_INSTRUCTOR });
});

const transcriptOf = (viewer: { id: number; permissions: string[] }, member: number = U.student) =>
    readAs(query, viewer, { subset: 'academy_transcript', member: String(member) });
const opens = async (viewer: { id: number; permissions: string[] }, member?: number) => {
    const res = await transcriptOf(viewer, member);
    return res.statusCode === 200 && !!res.body.academyTranscript;
};
const isTheOne404 = async (viewer: { id: number; permissions: string[] }, member?: number) => {
    const res = await transcriptOf(viewer, member);
    return res.statusCode === 404 && JSON.stringify(res.body) === JSON.stringify({ message: ACADEMY_GONE_WORDS });
};

describe('the training record\'s readers', () => {
    it('the member themselves', async () => {
        expect(await opens({ id: U.student, permissions: ['academy:view'] })).toBe(true);
    });

    it('a Learning Manager', async () => {
        expect(await opens({ id: U.manager, permissions: [...ACADEMY_ALL] })).toBe(true);
    });

    it('an instructor of a run the member is on', async () => {
        expect(await opens({ id: U.instructor, permissions: INSTRUCT })).toBe(true);
    });

    it('an instructor of a course the member is on, through the course', async () => {
        world.store.tables.academy_course_instructors.push({ id: 8, course_id: ID.CU, user_id: ANOTHER_INSTRUCTOR });
        expect(await opens({ id: ANOTHER_INSTRUCTOR, permissions: INSTRUCT })).toBe(true);
    });

    it('a service-file reader holding no academy permission (admin:user:update; each HR case-file rung)', async () => {
        expect(await opens({ id: M.serviceFile, permissions: ['admin:user:update'] })).toBe(true);
        for (const rung of ['hr:recruiter', 'hr:manager', 'hr:admin']) {
            expect(await opens({ id: M.hrOfficer, permissions: [rung] }), rung).toBe(true);
        }
    });
});

describe('what the record shows', () => {
    it('a withdrawn enrolment\'s line carries no verdicts; a not-yet with no note was assessed before notes were kept', async () => {
        const t = world.store.tables;
        t.academy_outcomes.push({ id: 41, course_id: ID.CU, title: 'Splint a limb', required: true, sort_order: 10 });
        t.academy_outcome_results.push(
            { id: 901, enrollment_id: ID.EU, outcome_id: 41, verdict: 'not_yet_competent', assessed_by: U.instructor, assessed_at: '2026-09-01T12:00:00.000Z', note: null },
            { id: 902, enrollment_id: ID.EU2, outcome_id: 41, verdict: 'competent', assessed_by: M.otherInstructor, assessed_at: '2026-09-10T12:00:00.000Z', note: 'Clean' },
        );
        t.academy_enrollments.find((e) => e.id === ID.EU2)!.status = 'withdrawn';
        const res = await transcriptOf({ id: U.student, permissions: ['academy:view'] });
        const lines = (res.body.academyTranscript as { enrolments: Array<{ enrollmentId: string; verdicts: Array<Record<string, unknown>> }> }).enrolments;
        expect(lines.find((l) => l.enrollmentId === ID.EU2)?.verdicts).toEqual([]);
        expect(lines.find((l) => l.enrollmentId === ID.EU)?.verdicts).toEqual([expect.objectContaining({ verdict: 'not_yet_competent', note: null, beforeNotes: true })]);
    });

    it('When a certificate was announced goes to the member alone, and only when they may announce (academy:view)', async () => {
        world.store.tables.user_certifications = [
            { user_id: U.student, certification_id: 5, awarded_at: '2026-09-22T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, announced_at: null },
        ];
        const certsOf = async (viewer: { id: number; permissions: string[] }) =>
            ((await transcriptOf(viewer)).body.academyTranscript as { certificates: Array<Record<string, unknown>> }).certificates;
        expect((await certsOf({ id: U.student, permissions: ['academy:view'] }))[0]).toHaveProperty('announcedAt', null);
        world.store.tables.user_certifications[0].announced_at = '2026-10-29T10:00:00.000Z';
        expect((await certsOf({ id: U.student, permissions: ['academy:view'] }))[0]).toHaveProperty('announcedAt', '2026-10-29T10:00:00.000Z');
        // A Learning Manager, a service-file reader, and the member without academy:view are sent neither.
        for (const viewer of [{ id: U.manager, permissions: [...ACADEMY_ALL] }, { id: M.serviceFile, permissions: ['admin:user:update'] }, { id: U.student, permissions: [] }]) {
            const certs = await certsOf(viewer);
            expect(certs).toHaveLength(1);
            expect(certs[0]).not.toHaveProperty('announcedAt');
        }
    });
});

describe('everyone else gets the ONE 404', () => {
    it('an instructor of another run only', async () => {
        expect(await isTheOne404({ id: ANOTHER_INSTRUCTOR, permissions: INSTRUCT })).toBe(true);
    });

    it('an instructor whose run the member has left', async () => {
        const left = world.store.tables.academy_enrollments.find((e) => e.id === ID.EU)!;
        left.status = 'withdrawn';
        expect(await isTheOne404({ id: U.instructor, permissions: INSTRUCT })).toBe(true);
    });

    it('a run instructor without academy:instruct', async () => {
        expect(await isTheOne404({ id: U.instructor, permissions: ['academy:view'] })).toBe(true);
    });

    it('a member with academy:view, and one with hr:view (a Member default, not a case-file rung)', async () => {
        expect(await isTheOne404({ id: M.plain, permissions: ['academy:view'] })).toBe(true);
        expect(await isTheOne404({ id: M.plain, permissions: ['hr:view'] })).toBe(true);
    });

    it('a Client, whatever they hold, their own record included', async () => {
        const everything = [...ACADEMY_ALL, 'admin:user:update', 'hr:admin'];
        expect(await isTheOne404({ id: U.client, permissions: everything })).toBe(true);
        expect(await isTheOne404({ id: U.client, permissions: everything }, U.client)).toBe(true);
    });

    it('with the Academy off, the member and the service-file reader alike', async () => {
        harness.academyOn = false;
        expect(await isTheOne404({ id: U.student, permissions: ['academy:view'] })).toBe(true);
        expect(await isTheOne404({ id: M.serviceFile, permissions: ['admin:user:update'] })).toBe(true);
    });

    it('a member of another org, and a member who does not exist', async () => {
        expect(await isTheOne404({ id: U.manager, permissions: [...ACADEMY_ALL, 'admin:user:update'] }, M.foreign)).toBe(true);
        expect(await isTheOne404({ id: U.manager, permissions: [...ACADEMY_ALL, 'admin:user:update'] }, 4242)).toBe(true);
    });
});

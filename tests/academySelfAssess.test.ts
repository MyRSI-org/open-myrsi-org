// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Nobody assesses their own enrolment
// =============================================================================
// An instructor who is also a learner on the run cannot give or clear a verdict on, mark attendance for, or recommend
// their own enrolment: one verdict is refused in words; an act on many leaves theirs out, does the rest and answers how
// many it left out (`own`), and is refused when it names nobody else. A Learning Manager is not held, by academy:manage
// alone. The run's roster and Instruction's owed verdicts say the same. The REAL actions, writers and readers against
// the Academy row store.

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
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, enrolment, ORG, C1, S1, U, resetAcademyWorld } = await import('./fixtures/academyWorld');
const { seedReads, ID } = await import('./fixtures/academyReadsHarness');
const { academyActions } = await import('../api/actions/academy');
const { getSessionDetail } = await import('../lib/db/academy');
const reads = await import('../lib/db/academy/reads/index');
const { RenderableDenial } = await import('../lib/errors');

const OUTCOME = 21;
/** The instructor's own enrolment on the run they teach. */
const OWN = 'e-own';
const OTHER = 'e-other';
const INSTRUCT = ['academy:view', 'academy:instruct'];
const MANAGE = [...INSTRUCT, 'academy:manage'];

/** One act as the dispatcher hands it over: the actor's id forced, their permissions from the session. */
const as = (permissions: string[], role = 'Member') => (action: keyof typeof academyActions, payload: Record<string, unknown>): Promise<unknown> =>
    (academyActions[action] as (p: unknown) => Promise<unknown>)({ organizationId: ORG, userId: U.instructor, user: { permissions, role }, ...payload });
const instructor = as(INSTRUCT);
const manager = as(MANAGE);

async function refusal(p: Promise<unknown>): Promise<{ code: string; status: number; words: string }> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a refusal in words').toBeInstanceOf(RenderableDenial);
    const e = err as InstanceType<typeof RenderableDenial>;
    return { code: e.clientCode, status: e.httpStatus as number, words: e.message };
}
const results = () => world.store.tables.academy_outcome_results;
const enr = (id: string) => world.store.tables.academy_enrollments.find((e) => e.id === id)!;
const judge = (id: string, verdict = 'competent') => results().push({ id: `${id}-v`, enrollment_id: id, outcome_id: OUTCOME, verdict });

const ASSESS = { code: 'SELF_ASSESS', status: 403, words: 'Someone else assesses you.' };
const ATTENDANCE = { code: 'SELF_ATTENDANCE', status: 403, words: 'Someone else marks your attendance.' };
const RECOMMEND = { code: 'SELF_RECOMMEND', status: 403, words: 'Someone else recommends you for certification.' };

beforeEach(() => {
    resetAcademyWorld();
    const t = world.store.tables;
    t.academy_outcomes.push({ id: OUTCOME, course_id: C1, title: 'Splint a limb', required: true, sort_order: 10 });
    t.academy_enrollments.push(
        enrolment(OWN, U.instructor, { attendance: 'present' }),
        enrolment(OTHER, U.student, { attendance: 'present' }),
    );
});

describe('one act on their own enrolment is refused in words, nothing written', () => {
    it('a verdict, either word', async () => {
        for (const v of [{ verdict: 'competent' }, { verdict: 'not_yet_competent', note: 'Again' }]) {
            expect(await refusal(instructor('academy:assess_outcome', { enrollmentId: OWN, outcomeId: OUTCOME, ...v }))).toEqual(ASSESS);
        }
        expect(results()).toEqual([]);
        await instructor('academy:assess_outcome', { enrollmentId: OTHER, outcomeId: OUTCOME, verdict: 'competent' });
        expect(results()).toHaveLength(1);
    });

    it('an act on many that names nobody else: the column, Clear, attendance and the recommendation', async () => {
        const col = { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: [OWN] };
        expect(await refusal(instructor('academy:assess_outcomes_bulk', { ...col, verdict: 'competent' }))).toEqual(ASSESS);
        judge(OWN);
        expect(await refusal(instructor('academy:clear_outcomes', col))).toEqual(ASSESS);
        expect(results()).toHaveLength(1);
        expect(await refusal(instructor('academy:recommend_enrollments_bulk', { sessionId: S1, enrollmentIds: [OWN] }))).toEqual(RECOMMEND);
        expect(await refusal(instructor('academy:set_attendance', { sessionId: S1, entries: [{ enrollmentId: OWN, attendance: null }] }))).toEqual(ATTENDANCE);
        expect(enr(OWN)).toMatchObject({ attendance: 'present' });
        expect(enr(OWN).recommended_at ?? null).toBeNull();
        expect(world.notifies).toEqual([]);
    });

    it('a course\'s instructor is held as a run\'s own is, whatever their role is called', async () => {
        world.store.tables.academy_session_instructors = [];
        world.store.tables.academy_course_instructors.push({ id: 'ci1', course_id: C1, user_id: U.instructor });
        expect(await refusal(as(INSTRUCT, 'Admin')('academy:assess_outcome', { enrollmentId: OWN, outcomeId: OUTCOME, verdict: 'competent' }))).toEqual(ASSESS);
    });
});

describe('an act on many leaves theirs out, does the rest and counts it', () => {
    it('the column', async () => {
        expect(await instructor('academy:assess_outcomes_bulk', { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: [OWN, OTHER] }))
            .toEqual({ assessed: 1, notPresent: 0, standing: 0, own: 1 });
        expect(results().map((r) => r.enrollment_id)).toEqual([OTHER]);
    });

    it('Clear, and their own recommended line does not refuse the others\'', async () => {
        judge(OWN);
        judge(OTHER);
        enr(OWN).recommended_at = '2026-10-19T00:00:00.000Z';
        expect(await instructor('academy:clear_outcomes', { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: [OWN, OTHER] })).toEqual({ cleared: 1, own: 1 });
        expect(results().map((r) => r.enrollment_id)).toEqual([OWN]);
    });

    it('attendance', async () => {
        expect(await instructor('academy:set_attendance', { sessionId: S1, entries: [{ enrollmentId: OWN, attendance: 'late' }, { enrollmentId: OTHER, attendance: 'late' }] }))
            .toEqual({ marked: 1, skipped: 0, own: 1 });
        expect([enr(OWN).attendance, enr(OTHER).attendance]).toEqual(['present', 'late']);
    });

    it('the recommendation', async () => {
        judge(OWN);
        judge(OTHER);
        expect(await instructor('academy:recommend_enrollments_bulk', { sessionId: S1, enrollmentIds: [OWN, OTHER] })).toEqual({ recommended: 1, skipped: 0, own: 1 });
        expect(enr(OWN).recommended_at ?? null).toBeNull();
        expect(enr(OTHER).recommended_by).toBe(U.instructor);
    });
});

describe('a Learning Manager is not held', () => {
    it('judges, clears, marks and recommends their own', async () => {
        await manager('academy:assess_outcome', { enrollmentId: OWN, outcomeId: OUTCOME, verdict: 'competent' });
        expect(await manager('academy:clear_outcomes', { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: [OWN] })).toEqual({ cleared: 1, own: 0 });
        expect(await manager('academy:assess_outcomes_bulk', { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: [OWN] }))
            .toEqual({ assessed: 1, notPresent: 0, standing: 0, own: 0 });
        expect(await manager('academy:set_attendance', { sessionId: S1, entries: [{ enrollmentId: OWN, attendance: 'late' }] })).toEqual({ marked: 1, skipped: 0, own: 0 });
        expect(await manager('academy:recommend_enrollments_bulk', { sessionId: S1, enrollmentIds: [OWN] })).toEqual({ recommended: 1, skipped: 0, own: 0 });
        expect(enr(OWN)).toMatchObject({ attendance: 'late', recommended_by: U.instructor });
    });
});

describe('the reads say what the writers take', () => {
    it('the v15 roster: an instructor\'s own line is not ready, a Learning Manager\'s is', async () => {
        judge(OWN);
        judge(OTHER);
        const ready = async (canManage: boolean) => (await getSessionDetail(ORG, S1, U.instructor, canManage, true)).enrollments
            .filter((e) => e.readyToRecommend).map((e) => e.id).sort();
        expect(await ready(false)).toEqual([OTHER]);
        expect(await ready(true)).toEqual([OTHER, OWN]);
    });

    it('academy_run the same, and Instruction never lists the viewer as a learner they block', async () => {
        seedReads();
        const t = world.store.tables;
        const own = '00000000-0000-4000-8000-0000000000f7';
        t.academy_enrollments.push({ id: own, organization_id: ORG, session_id: ID.RU, student_id: U.instructor, status: 'in_progress', enrolled_at: '2026-08-20T00:00:00.000Z', attendance: 'present' });
        const viewer = (permissions: string[]) => ({ userId: U.instructor, permissions });
        const line = async (permissions: string[]) => (await reads.readAcademyRun(ORG, viewer(permissions), ID.RU, { after: null }))!.roster.rows.find((r) => r.enrollmentId === own)!;
        t.academy_outcomes = [];
        expect((await line(INSTRUCT)).readyToRecommend).toBe(false);
        expect((await line(MANAGE)).readyToRecommend).toBe(true);
        t.academy_outcomes.push({ id: 91, course_id: ID.CU, title: 'Splint a limb', required: true, sort_order: 1 });
        const blocked = async (permissions: string[]) => {
            const { verdicts } = await reads.readAcademyInstruction(ORG, viewer(permissions));
            expect(verdicts.state).toBe('ok');
            return verdicts.state === 'ok' ? verdicts.data.find((v) => v.sessionId === ID.RU)?.blocked.map((p) => p.id) : null;
        };
        expect(await blocked(INSTRUCT)).not.toContain(U.instructor);
        expect(await blocked(MANAGE)).toContain(U.instructor);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Verdict notes, the column and Clear
// =============================================================================
// A not yet needs a note saying what it was based on, refused in words before anything is written (033's CHECK is the
// floor under it); a competent may carry one; a changed verdict replaces the earlier one under the new assessor. The
// column judges a competency for many learners, but on a dated run only those marked present or late: the absent, the
// excused and the unmarked are counted and left, as is a learner whose verdicts stand (recommended, completed) or who
// has left. Clear takes a column back, refused whole when any of its learners is recommended or completed. The learner
// hears a not yet (the competency named, never the note). The REAL writers against the Academy row store.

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

const { resetAcademyWorld, world, enrolment, rowsOf, ORG, C1, S1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { assessOutcomesBulk, clearOutcomes } = await import('../lib/db/academy/verdicts');
const { RenderableDenial } = await import('../lib/errors');

const OUTCOME = 21;
const NOTE = 'Splint too loose; try again on the next run.';
const results = () => world.store.tables.academy_outcome_results;
const verdictOf = (enrollmentId: string) => results().find((r) => r.enrollment_id === enrollmentId && r.outcome_id === OUTCOME);

/** Refused in words: the code. */
async function refusal(p: Promise<unknown>): Promise<string> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a refusal in words').toBeInstanceOf(RenderableDenial);
    return (err as InstanceType<typeof RenderableDenial>).clientCode;
}

beforeEach(() => {
    resetAcademyWorld();
    world.store.tables.academy_outcomes.push({ id: OUTCOME, course_id: C1, title: 'Splint a limb', required: true, sort_order: 10 });
    world.store.tables.academy_enrollments.push(enrolment('e1', U.student, { attendance: 'present' }));
});

describe('one verdict: a not yet needs a note', () => {
    it('a not yet with no note, a blank one or a non-string is refused in words, nothing written, nobody told', async () => {
        for (const note of [undefined, null, '', '   \n\t ', 42]) {
            const code = await refusal(academy.assessOutcome(ORG, 'e1', OUTCOME, 'not_yet_competent', U.instructor, false, note));
            expect(code, JSON.stringify(note)).toBe(typeof note === 'number' ? 'BAD_VALUE' : 'NOT_YET_NEEDS_NOTE');
        }
        expect(results()).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it('a note over 1,000 characters is refused, never cut', async () => {
        expect(await refusal(academy.assessOutcome(ORG, 'e1', OUTCOME, 'not_yet_competent', U.instructor, false, 'x'.repeat(1001)))).toBe('NOTE_TOO_LONG');
        expect(results()).toEqual([]);
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'not_yet_competent', U.instructor, false, 'x'.repeat(1000));
        expect(verdictOf('e1')?.note).toHaveLength(1000);
    });

    it('a not yet with its note is written, and the learner is told the competency, never the note', async () => {
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'not_yet_competent', U.instructor, false, `  ${NOTE}  `);
        expect(verdictOf('e1')).toMatchObject({ verdict: 'not_yet_competent', note: NOTE, assessed_by: U.instructor });
        const told = rowsOf('academy_not_yet', 'e1');
        expect(told.map((r) => r.user_id)).toEqual([U.student]);
        expect(told[0]).toMatchObject({ kind: 'fyi', category: 'about_me', body: 'A verdict on Splint a limb is in. Open your course to read it.' });
        expect(JSON.stringify(world.notifies)).not.toContain('Splint too loose');
    });

    it('a competent may carry a note or none, and tells nobody', async () => {
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'competent', U.instructor, false);
        expect(verdictOf('e1')).toMatchObject({ verdict: 'competent', note: null });
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'competent', U.instructor, false, 'Clean and quick.');
        expect(verdictOf('e1')).toMatchObject({ verdict: 'competent', note: 'Clean and quick.' });
        expect(world.notifies).toEqual([]);
    });

    it('a changed verdict replaces the earlier one, its note with it, under the new assessor', async () => {
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'not_yet_competent', U.instructor, false, NOTE);
        await academy.assessOutcome(ORG, 'e1', OUTCOME, 'competent', U.manager, true);
        expect(results()).toHaveLength(1);
        expect(verdictOf('e1')).toMatchObject({ verdict: 'competent', note: null, assessed_by: U.manager });
    });

    it('a recommended or completed learner\'s verdicts stand; a withdrawn enrolment is the one 404', async () => {
        world.store.tables.academy_enrollments.push(
            enrolment('e2', U.student2, { recommended_at: '2026-10-19T00:00:00.000Z' }),
            enrolment('e3', 57, { status: 'completed' }),
            enrolment('e4', 58, { status: 'withdrawn' }),
        );
        expect(await refusal(academy.assessOutcome(ORG, 'e2', OUTCOME, 'competent', U.instructor, false))).toBe('CANT_CLEAR');
        expect(await refusal(academy.assessOutcome(ORG, 'e3', OUTCOME, 'competent', U.instructor, false))).toBe('COMPLETED_STANDS');
        expect(await refusal(academy.assessOutcome(ORG, 'e4', OUTCOME, 'competent', U.instructor, false))).toBe('RECORD_GONE');
        expect(results()).toEqual([]);
    });

    it('an instructor of another run is refused in words (NOT_YOUR_RUN)', async () => {
        world.store.tables.users.push({ id: 11, organization_id: ORG, role_id: 7, name: 'Member 11', deleted_at: null });
        expect(await refusal(academy.assessOutcome(ORG, 'e1', OUTCOME, 'competent', 11, false))).toBe('NOT_YOUR_RUN');
        expect(results()).toEqual([]);
    });
});

describe('the column: present and late learners only, on a dated run', () => {
    beforeEach(() => {
        world.store.tables.academy_enrollments.push(
            enrolment('e-late', 61, { attendance: 'late' }),
            enrolment('e-absent', 62, { attendance: 'absent' }),
            enrolment('e-excused', 63, { attendance: 'excused' }),
            enrolment('e-unmarked', 64, { attendance: null }),
            enrolment('e-recommended', 65, { attendance: 'present', recommended_at: '2026-10-19T00:00:00.000Z' }),
            enrolment('e-left', 66, { attendance: 'present', status: 'withdrawn' }),
        );
        for (const id of [61, 62, 63, 64, 65, 66]) world.store.tables.users.push({ id, organization_id: ORG, role_id: 7, name: `Member ${id}`, deleted_at: null });
    });
    const ALL = ['e1', 'e-late', 'e-absent', 'e-excused', 'e-unmarked', 'e-recommended', 'e-left'];

    it('"All competent" assesses only the present and the late; the rest are counted and left', async () => {
        const out = await assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: ALL }, U.instructor, false);
        expect(out).toEqual({ assessed: 2, notPresent: 3, standing: 2, own: 0 });
        expect(results().map((r) => r.enrollment_id).sort()).toEqual(['e-late', 'e1']);
    });

    it('a column of not yet needs its note (nothing written without one), and tells each learner it judged', async () => {
        expect(await refusal(assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'not_yet_competent', enrollmentIds: ALL }, U.instructor, false))).toBe('NOT_YET_NEEDS_NOTE');
        expect(results()).toEqual([]);
        await assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'not_yet_competent', note: NOTE, enrollmentIds: ALL }, U.instructor, false);
        expect(results().every((r) => r.note === NOTE)).toBe(true);
        expect(rowsOf('academy_not_yet').map((r) => r.user_id).sort((a, b) => Number(a) - Number(b))).toEqual([U.student, 61]);
    });

    it('a self-paced course\'s run has no attendance: the column judges every learner still on it', async () => {
        world.store.tables.academy_sessions[0].is_implicit = true;
        const out = await assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: ALL }, U.instructor, false);
        expect(out).toEqual({ assessed: 5, notPresent: 0, standing: 2, own: 0 });
    });

    it('more than 200 at once is refused, never cut', async () => {
        const ids = Array.from({ length: 201 }, (_, i) => `e-${i}`);
        expect(await refusal(assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: ids }, U.instructor, false))).toBe('TOO_MANY');
    });

    it('Clear takes the column back for the named learners', async () => {
        await assessOutcomesBulk(ORG, { sessionId: S1, outcomeId: OUTCOME, verdict: 'competent', enrollmentIds: ['e1', 'e-late'] }, U.instructor, false);
        expect(await clearOutcomes(ORG, { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: ['e1', 'e-late', 'e-left'] }, U.instructor, false)).toEqual({ cleared: 2, own: 0 });
        expect(results()).toEqual([]);
    });

    it('Clear is refused whole when any learner named is recommended or completed: their verdicts stand', async () => {
        results().push(
            { id: 1, enrollment_id: 'e1', outcome_id: OUTCOME, verdict: 'competent', note: null },
            { id: 2, enrollment_id: 'e-recommended', outcome_id: OUTCOME, verdict: 'competent', note: null },
        );
        expect(await refusal(clearOutcomes(ORG, { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: ['e1', 'e-recommended'] }, U.instructor, false))).toBe('CANT_CLEAR');
        expect(results()).toHaveLength(2);
        world.store.tables.academy_enrollments.find((e) => e.id === 'e-late')!.status = 'completed';
        expect(await refusal(clearOutcomes(ORG, { sessionId: S1, outcomeId: OUTCOME, enrollmentIds: ['e1', 'e-late'] }, U.instructor, false))).toBe('COMPLETED_STANDS');
        expect(results()).toHaveLength(2);
    });
});

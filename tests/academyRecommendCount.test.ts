// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The grid's "Recommend N" is what the server accepts (lib/academy.ts readyToRecommend, one rule)
// =============================================================================
// The run's roster (`academy:get_session`) carries each learner's `readyToRecommend`; the bulk recommend stamps exactly
// those learners and no other, sent together or one at a time. A
// learner is ready when on the run, not yet recommended, not marked absent, and competent in every REQUIRED competency
// (an optional one never holds them back; unmarked attendance does not either). The REAL readers and writers against
// the Academy row store, over a run holding one learner in each state.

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

const REQUIRED = [21, 22];
const OPTIONAL = 23;
/** Each learner's state, and whether the rule takes them. */
const LEARNERS: Array<{ id: string; ready: boolean; more: Record<string, unknown>; competentIn: number[]; notYetIn?: number[] }> = [
    { id: 'e-ready-present', ready: true, more: { attendance: 'present' }, competentIn: REQUIRED },
    { id: 'e-ready-unmarked', ready: true, more: { attendance: null, status: 'enrolled' }, competentIn: REQUIRED },
    { id: 'e-ready-late-optional-short', ready: true, more: { attendance: 'late' }, competentIn: REQUIRED, notYetIn: [OPTIONAL] },
    { id: 'e-absent', ready: false, more: { attendance: 'absent' }, competentIn: REQUIRED },
    { id: 'e-one-missing', ready: false, more: { attendance: 'present' }, competentIn: [21] },
    { id: 'e-not-yet', ready: false, more: { attendance: 'present' }, competentIn: [21], notYetIn: [22] },
    { id: 'e-withdrawn', ready: false, more: { status: 'withdrawn' }, competentIn: REQUIRED },
    { id: 'e-recommended', ready: false, more: { recommended_at: '2026-10-19T00:00:00.000Z' }, competentIn: REQUIRED },
    { id: 'e-completed', ready: false, more: { status: 'completed' }, competentIn: REQUIRED },
];
const READY = LEARNERS.filter((l) => l.ready).map((l) => l.id).sort();
const ALL = LEARNERS.map((l) => l.id);

beforeEach(() => {
    resetAcademyWorld();
    const t = world.store.tables;
    t.academy_outcomes.push(
        { id: 21, course_id: C1, title: 'Splint a limb', required: true, sort_order: 10 },
        { id: 22, course_id: C1, title: 'Treat a burn', required: true, sort_order: 20 },
        { id: OPTIONAL, course_id: C1, title: 'Field radio', required: false, sort_order: 30 },
    );
    LEARNERS.forEach((l, i) => {
        t.users.push({ id: 70 + i, organization_id: ORG, role_id: 7, name: `Member ${70 + i}`, deleted_at: null });
        t.academy_enrollments.push(enrolment(l.id, 70 + i, { enrolled_at: `2026-10-0${1 + (i % 9)}T00:00:00.000Z`, ...l.more }));
        for (const o of l.competentIn) t.academy_outcome_results.push({ id: `${l.id}-${o}`, enrollment_id: l.id, outcome_id: o, verdict: 'competent' });
        for (const o of l.notYetIn ?? []) t.academy_outcome_results.push({ id: `${l.id}-${o}`, enrollment_id: l.id, outcome_id: o, verdict: 'not_yet_competent', note: 'Again' });
    });
});

/** The roster's count, as the grid reads it. */
async function gridN(): Promise<string[]> {
    const { enrollments } = await academy.getSessionDetail(ORG, S1, U.instructor, false, true);
    return enrollments.filter((e) => e.readyToRecommend === true).map((e) => e.id).sort();
}

describe('the grid\'s N equals what the server accepts', () => {
    it('the roster marks exactly the learners the rule takes', async () => {
        expect(await gridN()).toEqual(READY);
    });

    it('the bulk recommend over the whole roster stamps exactly the grid\'s N, and no other', async () => {
        const n = (await gridN()).length;
        const out = await academy.recommendEnrollmentsBulk(ORG, S1, ALL, U.instructor, false);
        expect(out).toEqual({ recommended: n, skipped: ALL.length - n, own: 0 });
        const stamped = world.store.tables.academy_enrollments
            .filter((e) => e.recommended_by === U.instructor).map((e) => e.id as string).sort();
        expect(stamped).toEqual(READY);
    });

    it('sent one at a time, each learner the grid counts is stamped and each of the rest is skipped', async () => {
        for (const l of LEARNERS) {
            const out = await academy.recommendEnrollmentsBulk(ORG, S1, [l.id], U.instructor, false);
            expect(out, l.id).toEqual(l.ready ? { recommended: 1, skipped: 0, own: 0 } : { recommended: 0, skipped: 1, own: 0 });
            expect(world.store.tables.academy_enrollments.find((e) => e.id === l.id)?.recommended_by === U.instructor, l.id).toBe(l.ready);
        }
    });

    it('after the bulk recommend the grid counts none: a learner is recommended once', async () => {
        await academy.recommendEnrollmentsBulk(ORG, S1, ALL, U.instructor, false);
        expect(await gridN()).toEqual([]);
        expect(await academy.recommendEnrollmentsBulk(ORG, S1, ALL, U.instructor, false)).toEqual({ recommended: 0, skipped: ALL.length, own: 0 });
    });
});

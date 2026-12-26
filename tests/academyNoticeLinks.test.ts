// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every Academy notice opens its record. The REAL writers against the row store, on uuid ids, each notice's link read back
// through the client's own address parser (lib/addressable.ts) to a page or a record the Academy shell has mounted
// (ACADEMY_PAGES_BUILT, academyRecordBuilt) and written back to the same bytes; never the bare `academy` view, which names
// neither. Each type opens the one this file pins: its course (the way in), an author's Build, the learner's enrolment, the
// run for its instructors, or the page its owed work is done on (Instruction, Sign-off) or its answer given (Learning).
// Sweep: fakeNotify stands in for the spine, which stores a link only when isNotificationLink passes and writes null
// otherwise; so each link sent here must also pass it, and so must each ACADEMY_NOTICE_LINKS builder.
// =============================================================================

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

const { resetAcademyWorld, world, enrolment, seedPassingOutline, ORG, C1, S1, U, COURSE_TITLE } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { tellRunSoon, ACADEMY_NOTICES, ACADEMY_NOTICE_LINKS } = await import('../lib/db/academy/notices');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { watchCourse } = await import('../lib/db/academy/build');
const { nudgeUnconfirmed } = await import('../lib/db/academy/runs');
const { parseAddress, formatAddress } = await import('../lib/addressable');
const { ACADEMY_PAGES_BUILT, academyRecordBuilt } = await import('../components/views/academy/shell/academyShellModel');
const { DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { visibleSections } = await import('../lib/moduleNav');
const { canOpenView } = await import('../lib/viewGates');
const { managePermitted, blockPermitted } = await import('../components/views/personnel/record/manageGates');

const CU = '0a11c0de-0000-4000-8000-0000000000c1';
const SU = '0a11c0de-0000-4000-8000-0000000000a1';
const E1 = '0a11c0de-0000-4000-8000-0000000000e1';
const E2 = '0a11c0de-0000-4000-8000-0000000000e2';

/** The world's course and run, re-keyed onto uuids in every row that names them (the links take record ids only). */
function rekey(): void {
    for (const rows of Object.values(world.store.tables)) {
        for (const r of rows) for (const [k, v] of Object.entries(r)) { if (v === C1) r[k] = CU; else if (v === S1) r[k] = SU; }
    }
}

beforeEach(() => {
    resetAcademyWorld();
    world.store.tables.academy_course_instructors.push({ id: 'ci1', course_id: C1, user_id: U.instructor });
    world.store.tables.certifications = [{ id: 5, organization_id: ORG, name: 'Combat Medic' }];
    world.store.tables.user_certifications = [];
    rekey();
});

/** Every Academy writer that tells anyone (tests/academyNoticesGeneric.test.ts's walk, on uuid ids). */
async function driveEverything(): Promise<void> {
    const t = world.store.tables;
    await academy.requestEnrollment(ORG, SU, U.student, 'please');
    await academy.decideEnrollmentRequest(ORG, t.academy_enrollment_requests[0].id as string, false, U.instructor, false, 'not yet');
    await academy.requestEnrollment(ORG, SU, U.student, 'please');
    await academy.decideEnrollmentRequest(ORG, t.academy_enrollment_requests[1].id as string, true, U.instructor, false, 'welcome');
    await academy.requestEnrollment(ORG, SU, U.student2, 'please');
    await academy.assignStudents(ORG, SU, [U.student2], U.instructor, false);
    t.academy_enrollments.push(enrolment(E1, U.student, { session_id: SU }), enrolment(E2, U.student2, { session_id: SU }));
    t.academy_outcomes.push({ id: 31, course_id: CU, title: 'Treat a burn', required: false, sort_order: 10 });
    await academy.assessOutcome(ORG, E2, 31, 'not_yet_competent', U.instructor, false, 'based on the night');
    await nudgeUnconfirmed(ORG, SU, U.instructor, false);
    await academy.recommendEnrollmentsBulk(ORG, SU, [E1, E2], U.instructor, false);
    t.academy_courses[0].certification_id = 5;
    await academy.certifyAndComplete(ORG, E1, U.manager, true);
    world.awarders = [U.manager, U.manager2];
    await academy.certifyAndComplete(ORG, E2, U.manager, false, false);
    // Someone still on the run as it is cancelled (academy_run_cancelled).
    t.users.push({ id: 57, organization_id: ORG, role_id: 7, name: 'Member 57', deleted_at: null });
    t.academy_enrollments.push(enrolment('0a11c0de-0000-4000-8000-0000000000e3', 57, { session_id: SU, status: 'enrolled' }));
    // An ask still open: the run cancelled closes it (academy_request_closed); the reminder, learners and
    // instructors.
    await academy.requestEnrollment(ORG, SU, U.manager2, 'please');
    await academy.setSessionStatus(ORG, SU, 'cancelled', U.instructor, false);
    await tellRunSoon(ORG, { sessionId: SU, courseId: CU, courseTitle: COURSE_TITLE, learners: [U.student, U.student2], instructors: [U.instructor], confirmed: 1 });
    seedPassingOutline(CU);
    t.academy_courses[0].status = 'draft';
    await academy.submitCourseForApproval(ORG, CU, U.instructor, false);
    await academy.rejectCourse(ORG, CU, U.manager, 'module two');
    await academy.submitCourseForApproval(ORG, CU, U.instructor, false);
    await academy.approveCourse(ORG, CU, U.manager, 'good');
    await watchCourse(ORG, U.student, CU);
    await academy.createSession(ORG, CU, U.instructor, false, { title: 'Run two' });
}

type Sent = (typeof world.notifies)[number];
const meta = (n: Sent) => (n.metadata ?? {}) as Record<string, unknown>;

/** Where each type opens, written out byte for byte (lib/academyLinks.ts must write exactly these). */
const OPENS: Record<keyof typeof ACADEMY_NOTICES, (n: Sent) => string> = {
    academy_enrolled: () => `?view=academy&course=${CU}`,
    academy_request: () => '?view=academy&page=instruction',
    academy_request_approved: () => `?view=academy&course=${CU}`,
    academy_request_denied: () => '?view=academy&page=learning',
    academy_request_closed: () => '?view=academy&page=learning',
    academy_recommended: () => '?view=academy&page=signoff',
    academy_completed: (n) => `?view=academy&enrolment=${String(meta(n).enrollmentId)}`,
    academy_completed_unawarded: (n) => `?view=academy&enrolment=${String(meta(n).enrollmentId)}`,
    academy_award_owed: () => '?view=academy&page=signoff',
    academy_course_review: () => `?view=academy&course=${CU}&phase=build`,
    academy_course_approved: () => `?view=academy&course=${CU}&phase=build`,
    academy_course_rejected: () => `?view=academy&course=${CU}&phase=build`,
    academy_run_soon: (n) => (n.category === 'work' ? `?view=academy&run=${SU}` : '?view=academy&page=learning'),
    academy_intake_open: () => `?view=academy&course=${CU}`,
    academy_run_nudge: () => '?view=academy&page=learning',
    academy_run_cancelled: () => '?view=academy&page=learning',
    academy_not_yet: (n) => `?view=academy&enrolment=${String(meta(n).enrollmentId)}`,
};

/** The link read back as the client reads it: a mounted page or a mounted record, and written back to the same bytes. */
function opensMounted(link: string): boolean {
    const a = parseAddress(link);
    if (a.view !== 'academy') return false;
    const mounted = a.academyRecord ? academyRecordBuilt(a.academyRecord) : a.academyPage !== undefined && ACADEMY_PAGES_BUILT.has(a.academyPage);
    return mounted && formatAddress('', a) === link;
}

describe('every Academy notice opens its record', () => {
    it('each type opens the page or record pinned here, one the shell has mounted, round-tripping to its own bytes', async () => {
        await driveEverything();
        expect(world.notifies.length).toBeGreaterThanOrEqual(16);
        for (const n of world.notifies) {
            const type = n.type as keyof typeof ACADEMY_NOTICES;
            expect(OPENS[type], `${n.type} is an Academy type`).toBeDefined();
            expect(n.link, n.type).toBe(OPENS[type](n));
            expect(opensMounted(n.link as string), `${n.type}: ${n.link}`).toBe(true);
            expect(isNotificationLink(n.link), `${n.type}: the spine keeps ${n.link}`).toBe(true);
        }
    });

    it('every type was driven (a new type is pinned here, not skipped)', async () => {
        await driveEverything();
        const seen = new Set(world.notifies.map((n) => n.type));
        for (const type of Object.keys(ACADEMY_NOTICES)) expect(seen.has(type), `${type} was not driven`).toBe(true);
        // Both halves of the reminder: the learners' (Learning) and the instructors' (the run).
        const soon = world.notifies.filter((n) => n.type === 'academy_run_soon').map((n) => n.link);
        expect(soon.sort()).toEqual([`?view=academy&run=${SU}`, '?view=academy&page=learning'].sort());
    });

    it('an ask that falls to the Learning Managers (no instructor can decide it) opens Sign-off, where its queue is', async () => {
        world.store.tables.academy_session_instructors = [];
        world.store.tables.academy_course_instructors = [];
        world.instructors = [];
        await academy.requestEnrollment(ORG, SU, U.student, 'please');
        const ask = world.notifies.filter((n) => n.type === 'academy_request');
        expect(ask).toHaveLength(1);
        expect(ask[0].to).toEqual({ users: [U.manager, U.manager2] });
        expect(ask[0].link).toBe('?view=academy&page=signoff');
        expect(opensMounted(ask[0].link as string)).toBe(true);
    });

    it('an award owed opens Sign-off for a Learning Manager, and for the seeded Dispatcher (an awarder who cannot open Sign-off) the learner\'s record on Manage, where they award it', async () => {
        const DISPATCHER = 30;
        world.store.tables.academy_enrollments.push(enrolment(E2, U.student2, { session_id: SU }));
        world.store.tables.academy_courses[0].certification_id = 5;
        world.awarders = [U.manager, U.manager2, DISPATCHER];
        await academy.certifyAndComplete(ORG, E2, U.manager, false, false);
        const owed = world.notifies.filter((n) => n.type === 'academy_award_owed');
        expect(owed.map((n) => [n.to, n.link])).toEqual([
            [{ users: [U.manager2] }, '?view=academy&page=signoff'],
            [{ users: [DISPATCHER] }, `?view=member-record&member=${U.student2}&tab=manage`],
        ]);
        // The record link reads back as the learner's record on its Manage tab, and writes back to the same bytes.
        const record = parseAddress(owed[1].link as string);
        expect(record).toMatchObject({ view: 'member-record', entity: { kind: 'member', id: String(U.student2) }, recordTab: 'manage' });
        expect(formatAddress('', record)).toBe(owed[1].link);
        for (const n of owed) expect(isNotificationLink(n.link), String(n.link)).toBe(true);
        // The seeded Dispatcher holds the award and not academy:manage: Sign-off is not theirs to open, the member's record
        // is, and its Manage tab draws the Awards block for them.
        const has = (p: string) => permissionSatisfied(DISPATCHER_DEFAULT_PERMS, p);
        const ctx = { hasPermission: has, isClient: false, features: { academy: { enabled: true } }, governmentsEnabled: false };
        expect(has('admin:award:certification')).toBe(true);
        expect(visibleSections('academy', ctx).length).toBeGreaterThan(0);
        expect(visibleSections('academy', ctx).flatMap((s) => s.pages.map((p) => p.key))).not.toContain('signoff');
        expect(canOpenView('member-record', ctx)).toBe(true);
        expect(managePermitted(has) && blockPermitted(has, 'awards')).toBe(true);
    });

    it('the bare view opens no page and no record (so a type left on it fails the walk above)', () => {
        expect(opensMounted('academy')).toBe(false);
        expect(opensMounted('?view=academy')).toBe(false);
    });
});

const UUID = '0f9e8d7c-1a2b-4c3d-9e8f-001122334455';

describe('Academy notice links pass the spine', () => {
    const built: Array<[string, string]> = [
        ['course', ACADEMY_NOTICE_LINKS.course(UUID)],
        ['build', ACADEMY_NOTICE_LINKS.build(UUID)],
        ['enrolment', ACADEMY_NOTICE_LINKS.enrolment(UUID)],
        ['run', ACADEMY_NOTICE_LINKS.run(UUID)],
        ['learning', ACADEMY_NOTICE_LINKS.learning()],
        ['instruction', ACADEMY_NOTICE_LINKS.instruction()],
        ['signoff', ACADEMY_NOTICE_LINKS.signoff()],
        ['awardOnRecord', ACADEMY_NOTICE_LINKS.awardOnRecord(4021)],
    ];

    it('covers every builder', () => {
        expect(built.map(([k]) => k).sort()).toEqual(Object.keys(ACADEMY_NOTICE_LINKS).sort());
    });

    it.each(built)('%s: %s is a link the spine keeps', (_k, link) => {
        expect(isNotificationLink(link)).toBe(true);
    });
});

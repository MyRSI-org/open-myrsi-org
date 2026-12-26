// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every Academy notice is generic (the owner page: "No reasons or names in pushes")
// =============================================================================
// Every writer that tells anyone is driven with a sentinel in each free-text field it takes (the ask's message, the
// decline's reason, the reviewer's note) and with a learner whose name is on the users table; every notice it leaves
// is then read whole (title, body, metadata, push). None may carry a sentinel, a member's name or an amount; every one
// links the module, carries source `academy`, and pushes only its own row's words. The REAL writers against the row
// store (tests/fixtures/academyWorld.ts).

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
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
    };
});
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, enrolment, seedPassingOutline, ORG, C1, S1, U, COURSE_TITLE } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { tellRunSoon, ACADEMY_NOTICES, ACADEMY_NOTICE_WORDS } = await import('../lib/db/academy/notices');
const { watchCourse } = await import('../lib/db/academy/build');
const { nudgeUnconfirmed } = await import('../lib/db/academy/runs');

const MESSAGE = 'MSG-SENTINEL please pick me';
const REASON = 'REASON-SENTINEL you failed the check ride';
const NOTE = 'NOTE-SENTINEL fix module two';
const SENTINELS = [MESSAGE, REASON, NOTE, 'SENTINEL'];
/** Every member's name in the world (Cadet Vance is the learner). */
const names = () => world.store.tables.users.map((u) => String(u.name));
const AMOUNT = /\b(aUEC|UEC|credits?)\b|[$£€]\s?\d/i;

beforeEach(() => {
    resetAcademyWorld();
    world.store.tables.academy_course_instructors.push({ id: 'ci1', course_id: C1, user_id: U.instructor });
    world.store.tables.certifications = [{ id: 5, organization_id: ORG, name: 'Combat Medic' }];
    world.store.tables.user_certifications = [];
});

/** Drive every Academy writer that tells anyone. */
async function driveEverything(): Promise<void> {
    const t = world.store.tables;
    // The ask and its three endings (decided both ways, closed by staff, closed by the run).
    await academy.requestEnrollment(ORG, S1, U.student, MESSAGE);
    await academy.decideEnrollmentRequest(ORG, t.academy_enrollment_requests[0].id as string, false, U.instructor, false, REASON);
    await academy.requestEnrollment(ORG, S1, U.student, MESSAGE);
    await academy.withdrawEnrollmentRequest(ORG, t.academy_enrollment_requests[1].id as string, U.instructor, false);
    await academy.requestEnrollment(ORG, S1, U.student, MESSAGE);
    await academy.decideEnrollmentRequest(ORG, t.academy_enrollment_requests[2].id as string, true, U.instructor, false, REASON);
    await academy.requestEnrollment(ORG, S1, U.student2, MESSAGE);
    // Added to a course; recommended; certified with a certificate.
    await academy.assignStudents(ORG, S1, [U.student2], U.instructor, false);
    t.academy_enrollments.push(enrolment('e1', U.student), enrolment('e2', U.student2, { id: 'e2' }));
    // A not yet recorded (its note is never in the notice), and the nudge to whoever has not answered.
    t.academy_outcomes.push({ id: 31, course_id: C1, title: 'Treat a burn', required: false, sort_order: 10 });
    await academy.assessOutcome(ORG, 'e2', 31, 'not_yet_competent', U.instructor, false, NOTE);
    await nudgeUnconfirmed(ORG, S1, U.instructor, false);
    await academy.recommendEnrollmentsBulk(ORG, S1, ['e1', 'e2'], U.instructor, false);
    t.academy_courses[0].certification_id = 5;
    await academy.certifyAndComplete(ORG, 'e1', U.manager, true);
    // Completed without the award: owed to whoever else can award it, and the learner told it is still to come.
    world.awarders = [U.manager, U.manager2];
    await academy.certifyAndComplete(ORG, 'e2', U.manager, false, false);
    // The run cancelled closes the open ask and tells whoever is still on it; the reminder.
    t.users.push({ id: 57, organization_id: ORG, role_id: 7, name: 'Still On It', deleted_at: null });
    t.academy_enrollments.push(enrolment('e3', 57, { status: 'enrolled' }));
    await academy.setSessionStatus(ORG, S1, 'cancelled', U.instructor, false);
    await tellRunSoon(ORG, { sessionId: S1, courseId: C1, courseTitle: COURSE_TITLE, learners: [U.student, U.student2], instructors: [U.instructor], confirmed: 1 });
    // A course's review: submitted, returned with a note, submitted again, approved.
    seedPassingOutline();
    t.academy_courses[0].status = 'draft';
    await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
    await academy.rejectCourse(ORG, C1, U.manager, NOTE);
    await academy.submitCourseForApproval(ORG, C1, U.instructor, false);
    await academy.approveCourse(ORG, C1, U.manager, NOTE);
    // A watch fires when a run is created open.
    await watchCourse(ORG, U.student, C1);
    await academy.createSession(ORG, C1, U.instructor, false, { title: 'Run two' });
}

describe('every Academy notice is generic', () => {
    it('no sentinel, member name or amount in any title, body, metadata or push', async () => {
        await driveEverything();
        expect(world.notifies.length).toBeGreaterThanOrEqual(10);
        for (const n of world.notifies) {
            const words = JSON.stringify({ title: n.title, body: n.body, metadata: n.metadata, push: n.push ?? null });
            for (const s of SENTINELS) expect(words, `${n.type} carries "${s}"`).not.toContain(s);
            for (const name of names()) expect(words, `${n.type} names "${name}"`).not.toContain(name);
            expect(words, `${n.type} carries an amount`).not.toMatch(AMOUNT);
        }
    });

    it('every one links into the Academy, carries source academy and a subject, and pushes only its own words', async () => {
        await driveEverything();
        for (const n of world.notifies) {
            // Each type's own record or page (tests/academyNoticeLinks.test.ts pins which, on uuid ids; this world's ids are
            // not uuids, so a record link here is the bare view, lib/academyLinks.ts's fallback).
            expect(n.source).toBe('academy');
            expect(n.link, n.type).toMatch(/^(academy|\?view=academy&(page|course|run|enrolment)=[a-z0-9-]+(&(phase|tab)=[a-z]+)?)$/);
            expect(typeof n.sourceId).toBe('string');
            const spec = ACADEMY_NOTICES[n.type as keyof typeof ACADEMY_NOTICES];
            expect(spec, `${n.type} is a declared Academy type`).toBeDefined();
            expect(n.kind).toBe(spec.kind);
            if (spec.push) expect(n.push).toBeUndefined();
            else expect(n.push).toBe(false);
        }
    });

    it('every type was exercised (so a new site is driven here, not skipped)', async () => {
        await driveEverything();
        const seen = new Set(world.notifies.map((n) => n.type));
        for (const type of Object.keys(ACADEMY_NOTICES)) expect(seen.has(type), `${type} was not driven`).toBe(true);
    });

    it('the owed award\'s words are generic too', () => {
        const w = ACADEMY_NOTICE_WORDS.academy_award_owed;
        expect(w.body(COURSE_TITLE)).toBe(`A completion in ${COURSE_TITLE} is waiting for its certificate.`);
        expect(w.title).toBe('A certificate to award');
    });
});

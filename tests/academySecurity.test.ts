import { describe, it, expect, beforeEach, vi } from 'vitest';

// Behaviour-true-ish Supabase stub (mirrors handlerBolaScoping.test.ts): each
// .from(table) returns a chainable builder whose terminal maybeSingle()/single()
// resolve to a per-table seeded ROW, and whose bare-await resolves to a per-table
// seeded LIST + COUNT. Tests seed h.rows / h.lists / h.counts to steer the
// academy guards under test. lib/db/common.ts re-exports supabase + handleSupabaseError
// from ../supabaseServer.js, so mocking that source flows the stub into academy.ts.
const h = vi.hoisted(() => {
    const rows = new Map<string, unknown>();
    const lists = new Map<string, unknown[]>();
    const counts = new Map<string, number>();
    // Captured insert/update payloads, so a test can assert on the COLUMNS a write
    // actually touches — the only way to pin "this instruct-gated action must never
    // write that manage-gated column".
    const writes: Array<{ table: string; op: 'insert' | 'update'; payload: unknown }> = [];
    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        const chain = () => b;
        for (const m of ['select', 'eq', 'in', 'neq', 'not', 'is', 'order', 'limit', 'range', 'delete']) b[m] = chain;
        b.insert = (payload: unknown) => { writes.push({ table, op: 'insert', payload }); return b; };
        b.update = (payload: unknown) => { writes.push({ table, op: 'update', payload }); return b; };
        // The column writes its verdicts by upsert (captured as an insert: the columns are what is pinned).
        b.upsert = (payload: unknown) => { writes.push({ table, op: 'insert', payload }); return b; };
        b.maybeSingle = async () => ({ data: rows.get(table) ?? null, error: null });
        b.single = async () => ({ data: rows.get(table) ?? null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: lists.get(table) ?? [], error: null, count: counts.get(table) ?? 0 });
        return b;
    };
    // Postgres function calls. academy_claim_seat does the capacity check and the
    // insert atomically under a session row lock, so a test steers it by return code
    // rather than by seeding a count: 1 claimed, 2 already enrolled, 0 full, -1 not
    // in this org.
    const rpcResults = new Map<string, number>();
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        rpc: async (fn: string, args: Record<string, unknown>) => {
            // Its keep claim is missing, so these tests run 033's claim as before.
            if (fn === 'academy_claim_seat_keep') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
            rpcCalls.push({ fn, args });
            return { data: rpcResults.has(fn) ? rpcResults.get(fn) : 1, error: null };
        },
        channel: () => ({ send: async () => ({}), httpSend: async () => ({}), subscribe: () => ({}) }),
    };
    return { rows, lists, counts, writes, rpcResults, rpcCalls, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
// The publish checks ask who holds academy:instruct; member 1 does.
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    usersHoldingPermission: async () => ({ ids: [1], saturated: false }),
}));
// Stub the award path — the escalation tests deny BEFORE it would ever be called.
vi.mock('../lib/db/system.js', () => ({ awardCertification: vi.fn(async () => undefined) }));
// assertEnrollableStudents resolves the Client role the same way isClientCaller does —
// by the SYSTEM ROLE ID, not by inferring a tier from permissions. Role 1 is Client.
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common.js')>();
    return { ...actual, getSystemRoles: async () => ({ client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } }) };
});

import {
    setCourseCertification, certifyAndComplete, updateCourse, selfEnroll,
    createCourse, createSession, assessOutcome, markLesson, assignStudents,
    rejectCourse, approveCourse, updateModule, getEnrollmentDetail, setSessionStatus,
    getCourseDetail, getCatalogCourse, reorderModules, reorderLessons, reorderOutcomes,
    requestEnrollment, withdrawEnrollmentRequest, decideEnrollmentRequest, listEnrollmentRequests,
} from '../lib/db/academy';
import { confirmAttendance, setAttendance, cloneSession, nudgeUnconfirmed } from '../lib/db/academy/runs';
import { assessOutcomesBulk, clearOutcomes } from '../lib/db/academy/verdicts';
import { SecurityDenial } from '../lib/errors';

beforeEach(() => { h.rows.clear(); h.lists.clear(); h.counts.clear(); h.writes.length = 0; h.rpcResults.clear(); h.rpcCalls.length = 0; });

const courseRow = (over: Record<string, unknown> = {}) => ({
    id: 'c1', organization_id: 'org1', title: 'Course', description: null, icon: null,
    image_url: null, status: 'draft', access: 'gated', delivery: 'cohort',
    certification_id: null, created_by: 1, approved_by: null, published_at: null,
    sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    ...over,
});
const lastUpdateTo = (table: string): Record<string, unknown> | undefined =>
    [...h.writes].reverse().find(w => w.table === table && w.op === 'update')?.payload as Record<string, unknown> | undefined;

// Every academy write is org-fail-closed (the req() guard throws before any DB
// call), so an undefined org can never drop the tenant filter under the
// RLS-bypassing service-role key.
describe('academy writers require organizationId (fail closed)', () => {
    const u = undefined as unknown as string;
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['createCourse', () => createCourse(u, 1, { title: 'x' })],
        ['updateCourse', () => updateCourse(u, 'c1', 1, true, { title: 'x' })],
        ['createSession', () => createSession(u, 'c1', 1, true, { title: 'x' })],
        ['selfEnroll', () => selfEnroll(u, 's1', 1)],
        ['assignStudents', () => assignStudents(u, 's1', [2], 1, true)],
        ['markLesson', () => markLesson(u, 'e1', 1, true, 1, false)],
        ['assessOutcome', () => assessOutcome(u, 'e1', 1, 'competent', 1, false)],
        ['setCourseCertification', () => setCourseCertification(u, 'c1', 9, 1, true)],
        ['certifyAndComplete', () => certifyAndComplete(u, 'e1', 1, true)],
        ['approveCourse', () => approveCourse(u, 'c1', 1)],
        ['rejectCourse', () => rejectCourse(u, 'c1', 1, 'why')],
        // The run side.
        ['confirmAttendance', () => confirmAttendance(u, 's1', 1, 'yes')],
        ['setAttendance', () => setAttendance(u, 's1', [], 1, true)],
        ['nudgeUnconfirmed', () => nudgeUnconfirmed(u, 's1', 1, true)],
        ['cloneSession', () => cloneSession(u, 's1', 1, true)],
        ['assessOutcomesBulk', () => assessOutcomesBulk(u, { sessionId: 's1', outcomeId: 1, verdict: 'competent', enrollmentIds: [] }, 1, true)],
        ['clearOutcomes', () => clearOutcomes(u, { sessionId: 's1', outcomeId: 1, enrollmentIds: [] }, 1, true)],
    ];
    for (const [name, fn] of cases) {
        it(`${name} rejects without organizationId`, async () => {
            await expect(fn()).rejects.toThrow(/organizationId is required/);
        });
    }
});

// The novel control: linking OR awarding a course certification requires
// admin:award:certification (canAward), composed on top of academy:manage.
describe('academy — certification-award escalation gate', () => {
    it('setCourseCertification denies without cert-award authority', async () => {
        h.rows.set('academy_courses', { id: 'c1', organization_id: 'org1', status: 'draft', access: 'gated', certification_id: null, created_by: 1 });
        await expect(setCourseCertification('org1', 'c1', 9, 1, /* canAward */ false))
            .rejects.toThrow(/Award Certification permission/);
    });

    it('certifyAndComplete denies awarding a cert without cert-award authority', async () => {
        h.rows.set('academy_enrollments', { id: 'e1', organization_id: 'org1', session_id: 's1', student_id: 2, status: 'in_progress' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'in_progress', capacity: null, enrollment_open: true });
        h.rows.set('academy_courses', { id: 'c1', organization_id: 'org1', status: 'published', access: 'gated', certification_id: 9, created_by: 1 });
        h.lists.set('academy_outcomes', []); // no required outcomes → allRequiredOutcomesCompetent() true
        await expect(certifyAndComplete('org1', 'e1', 1, /* canAward */ false))
            .rejects.toThrow(/Award Certification permission/);
    });
});

// This asserts on the PATCH, not the outcome, because the escalation is precisely
// "which columns does this write touch".
describe('academy — updateCourse must not write the manage-gated `access` column', () => {
    // Refusing the transition outright is what closes BOTH directions. Dropping only the
    // `access` write would have kept the escalating direction shut but opened a new
    // fail-open: a course created self_paced lands access='open' (createCourse), so
    // self_paced -> cohort would leave a COHORT course self-enrollable by any member,
    // reachable by an instruct-only holder with no manager ever touching access.
    it('refuses a delivery change on a draft, writing nothing at all', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'draft', access: 'open', delivery: 'self_paced' }));
        // An assigned instructor holding academy:instruct and NOT academy:manage — the
        // exact actor the escalation was reachable by.
        h.rows.set('academy_course_instructors', { id: 1 });
        await expect(updateCourse('org1', 'c1', 1, /* canManage */ false, { delivery: 'cohort' }))
            .rejects.toThrow(/Only a Learning Manager can change/);
        expect(lastUpdateTo('academy_courses')).toBeUndefined();
    });

    it('refuses a delivery change even for a manager on a published course', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'published' }));
        await expect(updateCourse('org1', 'c1', 1, true, { delivery: 'self_paced' }))
            .rejects.toThrow(/Only a Learning Manager can change/);
        expect(lastUpdateTo('academy_courses')).toBeUndefined();
    });

    it('an ordinary edit writes no access either', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        await updateCourse('org1', 'c1', 1, true, { title: 'Renamed', description: 'x' });
        const patch = lastUpdateTo('academy_courses');
        expect(patch).toBeDefined();
        expect(patch).not.toHaveProperty('access');
        expect(patch).not.toHaveProperty('delivery');
    });
});

// sortOrder is a client-supplied integer the dispatcher does not type-check. It must be
// REJECTED when malformed, never defaulted: 0 is a meaningful position (the front of the
// list once the backfill puts every real row at >= 10), so silently coercing to it would
// move a lesson and return 200. The upper bound stops one poisoned row near the int4
// ceiling wedging every later create on that parent via max+10 overflow.
describe('academy — sortOrder is validated, not coerced', () => {
    beforeEach(() => {
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        h.rows.set('academy_modules', { id: 5, course_id: 'c1' });
    });

    const bad: Array<[string, unknown]> = [
        ['a numeric string', '20'],
        ['a float', 1.5],
        ['null', null],
        ['NaN', NaN],
        ['Infinity', Infinity],
        ['a boolean', true],
        ['a negative', -5],
        ['beyond the cap', 2147483647],
    ];
    for (const [label, value] of bad) {
        it(`updateModule rejects ${label}`, async () => {
            await expect(updateModule('org1', 5, 1, true, { sortOrder: value as number }))
                .rejects.toThrow(/whole number between/);
            expect(lastUpdateTo('academy_modules')).toBeUndefined();
        });
    }

    it('accepts a valid integer', async () => {
        await expect(updateModule('org1', 5, 1, true, { sortOrder: 30 })).resolves.toBeUndefined();
        expect(lastUpdateTo('academy_modules')!.sort_order).toBe(30);
    });

    it('accepts 0 explicitly — it is a real position, just never a default', async () => {
        await expect(updateModule('org1', 5, 1, true, { sortOrder: 0 })).resolves.toBeUndefined();
        expect(lastUpdateTo('academy_modules')!.sort_order).toBe(0);
    });
});

// Reject is a state-machine transition out of pending_approval, exactly like approve.
// Without the precondition it accepted ANY status, so a direct RPC on a PUBLISHED
// course walked it back to draft — dropping it from the member catalogue while its
// sessions and enrolments carried on, with no archive semantics and no record.
describe('academy — rejectCourse is pending_approval-only', () => {
    it('refuses to reject a published course', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'published' }));
        await expect(rejectCourse('org1', 'c1', 1, 'Needs more work')).rejects.toThrow(/pending approval/);
        expect(lastUpdateTo('academy_courses')).toBeUndefined();
    });

    it('refuses to reject a draft that was never submitted', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        await expect(rejectCourse('org1', 'c1', 1, 'Needs more work')).rejects.toThrow(/pending approval/);
    });

    it('rejects a pending_approval course back to draft', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'pending_approval' }));
        await expect(rejectCourse('org1', 'c1', 1, 'Needs more work')).resolves.toBeUndefined();
        expect(lastUpdateTo('academy_courses')!.status).toBe('draft');
    });
});

// getEnrollmentDetail is self-OR-STAFF. `canView` comes from isViewer
// (api/actions/academy.ts), which asks for academy:instruct; any member could read
// any other member's lesson progress, the competency verdicts an instructor filed
// on them, and the full unpublished course tree (getCourseDetail applies no status
// filter). The mirror failure is just as real — an Instructor holding only
// academy:instruct must be able to open every student on their own roster.
describe('academy — enrolment detail is self-or-staff, and staff means instruct', () => {
    const otherStudentsEnrolment = () => {
        h.rows.set('academy_enrollments', { id: 'e1', organization_id: 'org1', session_id: 's1', student_id: 99, status: 'in_progress', source: 'assigned' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'in_progress', capacity: null, enrollment_open: true });
        h.rows.set('academy_courses', courseRow({ status: 'published' }));
    };

    it('refuses a baseline member reading someone else\'s enrolment', async () => {
        otherStudentsEnrolment();
        // actor 7 is not student 99; neither a manager nor academy:instruct (a bare academy:view holder).
        await expect(getEnrollmentDetail('org1', 'e1', 7, /* canManage */ false, /* canInstruct */ false))
            .rejects.toBeInstanceOf(SecurityDenial);
    });

    it('allows the student to read their own', async () => {
        otherStudentsEnrolment();
        await expect(getEnrollmentDetail('org1', 'e1', 99, false, false)).resolves.toBeTruthy();
    });

    // Staff means a Learning Manager, or an instructor of THIS run (tests/academyRunReaders).
    it('allows a Learning Manager to read anyone\'s', async () => {
        otherStudentsEnrolment();
        await expect(getEnrollmentDetail('org1', 'e1', 7, /* canManage */ true, true)).resolves.toBeTruthy();
    });

    it('allows an instructor who holds the run, and refuses one who does not (the one 404)', async () => {
        otherStudentsEnrolment();
        await expect(getEnrollmentDetail('org1', 'e1', 7, false, /* canInstruct */ true)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        h.rows.set('academy_session_instructors', { id: 1 });
        await expect(getEnrollmentDetail('org1', 'e1', 7, false, true)).resolves.toBeTruthy();
    });
});

// The IMPLICIT session is a self-paced course's auto-managed enrolment pool, not a
// cohort. Its lifecycle is a trapdoor: SESSION_TRANSITIONS.completed is empty and
// ensureImplicitSession returns early on any existing row, so 'completed' cannot be
// undone — and selfEnroll then refuses the session forever, killing the course's only
// enrolment route. The UI stopped offering the buttons; these pin the actual boundary,
// because an old browser tab or a direct RPC does not read our JSX.
describe('academy — a self-paced enrolment session has no cohort lifecycle', () => {
    const implicitSession = (over: Record<string, unknown> = {}) => ({
        id: 's1', organization_id: 'org1', course_id: 'c1', status: 'in_progress',
        capacity: null, enrollment_open: true, is_implicit: true, ...over,
    });

    it('refuses to complete an implicit session', async () => {
        h.rows.set('academy_sessions', implicitSession());
        await expect(setSessionStatus('org1', 's1', 'completed', 1, /* canManage */ true))
            .rejects.toThrow(/no cohort lifecycle/);
        expect(lastUpdateTo('academy_sessions')).toBeUndefined();
    });

    it('refuses to cancel one too', async () => {
        h.rows.set('academy_sessions', implicitSession());
        await expect(setSessionStatus('org1', 's1', 'cancelled', 1, true)).rejects.toThrow(/no cohort lifecycle/);
    });

    it('still allows a real cohort session to transition', async () => {
        h.rows.set('academy_sessions', implicitSession({ is_implicit: false, status: 'scheduled' }));
        await expect(setSessionStatus('org1', 's1', 'in_progress', 1, true)).resolves.toBeUndefined();
        expect(lastUpdateTo('academy_sessions')!.status).toBe('in_progress');
    });

    it('refuses to run a self-paced course as a scheduled cohort', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'published', delivery: 'self_paced' }));
        await expect(createSession('org1', 'c1', 1, true, { title: 'Intake #1' }))
            .rejects.toThrow(/cannot be run as a scheduled cohort/);
        expect(h.writes.find(w => w.table === 'academy_sessions')).toBeUndefined();
    });
});

// A rejection without a reason is the original complaint: the course flipped back to
// draft and its authors were told nothing about what to fix. The reason is MANDATORY
// server-side, not merely required by the form.
describe('academy — returning a course requires a reason', () => {
    beforeEach(() => { h.rows.set('academy_courses', courseRow({ status: 'pending_approval' })); });

    const empty: Array<[string, unknown]> = [
        ['undefined', undefined],
        ['null', null],
        ['an empty string', ''],
        ['whitespace only', '   \n  '],
        ['a non-string', 42],
    ];
    for (const [label, value] of empty) {
        it(`refuses to reject with ${label}`, async () => {
            await expect(rejectCourse('org1', 'c1', 1, value as string))
                .rejects.toThrow(/Enter a reason/);
            // ...and the course is NOT moved: a refused rejection must not half-apply.
            expect(lastUpdateTo('academy_courses')).toBeUndefined();
        });
    }

    it('rejects with a reason, recording the decision', async () => {
        await expect(rejectCourse('org1', 'c1', 1, 'Module 3 has no lessons.')).resolves.toBeUndefined();
        expect(lastUpdateTo('academy_courses')!.status).toBe('draft');
        const review = h.writes.find(w => w.table === 'academy_course_reviews' && w.op === 'insert')?.payload as Record<string, unknown>;
        expect(review).toMatchObject({
            organization_id: 'org1', course_id: 'c1', decision: 'rejected',
            note: 'Module 3 has no lessons.', reviewed_by: 1,
        });
    });

    it('caps the note rather than letting an unbounded blob reach the column', async () => {
        await rejectCourse('org1', 'c1', 1, 'x'.repeat(5000));
        const review = h.writes.find(w => w.table === 'academy_course_reviews' && w.op === 'insert')?.payload as Record<string, unknown>;
        expect((review.note as string).length).toBe(1000);
    });

    // Approval keeps the note OPTIONAL — publication speaks for itself — but still
    // records the decision, so an author can tell "approved" from "not looked at".
    it('approves with no note and still records the decision', async () => {
        // Publish runs the five checks (tests/academyPublishChecks.test.ts); this course passes them.
        h.lists.set('academy_modules', [{ id: 1 }]);
        h.lists.set('academy_lessons', [{ id: 2, module_id: 1, title: 'Lesson' }]);
        h.lists.set('academy_lesson_outcomes', [{ lesson_id: 2, outcome_id: 3 }]);
        h.lists.set('academy_outcomes', [{ id: 3, required: true }]);
        h.lists.set('academy_course_instructors', [{ user_id: 1 }]);
        await expect(approveCourse('org1', 'c1', 1)).resolves.toBeUndefined();
        const review = h.writes.find(w => w.table === 'academy_course_reviews' && w.op === 'insert')?.payload as Record<string, unknown>;
        expect(review).toMatchObject({ decision: 'approved', note: null, reviewed_by: 1 });
    });
});

// The note is a manager's written critique of an instructor's work. getCourseDetail
// attaches it ONLY when asked AND only for a manager or an instructor of that course;
// getCatalogCourse — the member-facing path — passes nothing, so it is structurally
// unreachable from the catalogue rather than merely un-rendered.
describe('academy — review notes are opt-in and re-gated', () => {
    beforeEach(() => {
        h.rows.set('academy_courses', courseRow({ status: 'published' }));
        h.lists.set('academy_course_reviews', [
            { id: 1, course_id: 'c1', decision: 'rejected', note: 'secret critique', reviewed_by: 9, created_at: '2026-01-01T00:00:00Z' },
        ]);
    });

    it('attaches nothing when the caller does not ask', async () => {
        const course = await getCourseDetail('org1', 'c1');
        expect(course.reviews).toBeUndefined();
    });

    it('attaches nothing for a non-instructor who is not a manager', async () => {
        h.rows.set('academy_course_instructors', null); // not an instructor of this course
        const course = await getCourseDetail('org1', 'c1', { userId: 7, canManage: false });
        expect(course.reviews).toBeUndefined();
    });

    it('attaches for a manager', async () => {
        const course = await getCourseDetail('org1', 'c1', { userId: 7, canManage: true });
        expect(course.reviews).toHaveLength(1);
        expect(course.reviews![0].note).toBe('secret critique');
    });

    it('attaches for an instructor of that course', async () => {
        h.rows.set('academy_course_instructors', { id: 1 });
        const course = await getCourseDetail('org1', 'c1', { userId: 7, canManage: false });
        expect(course.reviews).toHaveLength(1);
    });

    // The one that matters: the member catalogue path.
    it('getCatalogCourse never carries reviews', async () => {
        h.rows.set('academy_course_instructors', { id: 1 }); // even if the viewer IS an instructor
        const { course } = await getCatalogCourse('org1', 'c1');
        expect(course.reviews).toBeUndefined();
    });
});

// academy_modules / academy_lessons / academy_outcomes carry NO organization_id of
// their own, so the parent assert IS the tenant boundary. `orderedIds` is a
// target-identity array the dispatcher deliberately does not force, which makes the
// membership proof the load-bearing control: without it a caller could slip a foreign
// id into the list and rely on the scoped UPDATE silently no-op'ing.
describe('academy — reordering proves every id belongs to the parent', () => {
    beforeEach(() => {
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        h.rows.set('academy_course_instructors', { id: 1 });
    });

    it('reorders when every id belongs to the course', async () => {
        h.lists.set('academy_modules', [{ id: 3 }, { id: 1 }, { id: 2 }]);
        await expect(reorderModules('org1', 'c1', [3, 1, 2], 1, false)).resolves.toBeUndefined();
        const writes = h.writes.filter(w => w.table === 'academy_modules' && w.op === 'update');
        expect(writes).toHaveLength(3);
        // Positions are spaced, and follow the SUBMITTED order.
        expect(writes.map(w => (w.payload as Record<string, unknown>).sort_order)).toEqual([10, 20, 30]);
    });

    it('denies when an id does not belong to the course, writing nothing', async () => {
        // The membership query returns fewer rows than were submitted.
        h.lists.set('academy_modules', [{ id: 1 }, { id: 2 }]);
        await expect(reorderModules('org1', 'c1', [1, 2, 999], 1, false))
            .rejects.toBeInstanceOf(SecurityDenial);
        expect(h.writes.filter(w => w.table === 'academy_modules' && w.op === 'update')).toHaveLength(0);
    });

    it('REJECTS an over-cap list rather than truncating it', async () => {
        // Truncating a reorder array silently writes an order nobody asked for.
        const tooMany = Array.from({ length: 201 }, (_, i) => i + 1);
        await expect(reorderModules('org1', 'c1', tooMany, 1, false)).rejects.toThrow(/more than 200/);
        expect(h.writes.filter(w => w.op === 'update')).toHaveLength(0);
    });

    it('rejects duplicates rather than de-duplicating them', async () => {
        await expect(reorderModules('org1', 'c1', [1, 2, 2], 1, false)).rejects.toThrow(/duplicates/);
    });

    it('rejects a list containing something that is not an id', async () => {
        await expect(reorderModules('org1', 'c1', [1, '2', 3], 1, false)).rejects.toThrow(/not an id/);
        await expect(reorderModules('org1', 'c1', [1, 2.5], 1, false)).rejects.toThrow(/not an id/);
        await expect(reorderModules('org1', 'c1', [0, 1], 1, false)).rejects.toThrow(/not an id/);
    });

    it('rejects an empty or non-array payload', async () => {
        await expect(reorderModules('org1', 'c1', [], 1, false)).rejects.toThrow(/ordered list of ids is required/);
        await expect(reorderModules('org1', 'c1', undefined, 1, false)).rejects.toThrow(/ordered list of ids is required/);
    });

    it('refuses a caller who is neither a manager nor an instructor of the course', async () => {
        h.rows.set('academy_course_instructors', null);
        await expect(reorderModules('org1', 'c1', [1], 7, /* canManage */ false))
            .rejects.toBeInstanceOf(SecurityDenial);
    });

    it('outcomes and lessons enforce the same membership proof', async () => {
        h.lists.set('academy_outcomes', [{ id: 1 }]);
        await expect(reorderOutcomes('org1', 'c1', [1, 2], 1, false)).rejects.toBeInstanceOf(SecurityDenial);
        // Lessons enter via the module → course resolution, so a module row is needed.
        h.rows.set('academy_modules', { id: 5, course_id: 'c1' });
        h.lists.set('academy_lessons', [{ id: 1 }]);
        await expect(reorderLessons('org1', 5, [1, 2], 1, false)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

// THE CAPACITY RACE. Enrolling used to be count-then-insert: two callers interleaving
// between the count and the insert both passed the check and both inserted, so a
// session with one seat left took two people. UNIQUE(session_id, student_id) never
// helped — it stops the same student twice, not two DIFFERENT students racing.
//
// academy_claim_seat does the check and the write together behind a row lock on the
// SESSION. These tests pin that the decision now comes FROM that function, not from a
// separate read the caller does first — a re-introduced client-side pre-check would be
// a friendlier-failing duplicate of the race.
describe('academy — seat capacity is decided atomically', () => {
    const openSession = (over: Record<string, unknown> = {}) => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: 1, enrollment_open: true, is_implicit: false, ...over });
        h.rows.set('academy_courses', courseRow({ status: 'published', access: 'open' }));
    };

    it('selfEnroll claims through the locking function, not a count-then-insert', async () => {
        openSession();
        await expect(selfEnroll('org1', 's1', 7)).resolves.toBeUndefined();
        const call = h.rpcCalls.find(c => c.fn === 'academy_claim_seat');
        expect(call).toBeDefined();
        expect(call!.args).toMatchObject({ p_org: 'org1', p_session_id: 's1', p_student_id: 7, p_source: 'self' });
        // The enrolment row is written INSIDE the function, never by the caller.
        expect(h.writes.find(w => w.table === 'academy_enrollments' && w.op === 'insert')).toBeUndefined();
    });

    it('reports a full session from the claim result', async () => {
        openSession();
        h.rpcResults.set('academy_claim_seat', 0);
        await expect(selfEnroll('org1', 's1', 7)).rejects.toThrow(/full/);
    });

    it('reports an existing place from the claim result', async () => {
        openSession();
        h.rpcResults.set('academy_claim_seat', 2);
        await expect(selfEnroll('org1', 's1', 7)).rejects.toThrow(/already enrolled/);
    });

    it('fails CLOSED if the function reports the session is not in this org', async () => {
        openSession();
        h.rpcResults.set('academy_claim_seat', -1);
        await expect(selfEnroll('org1', 's1', 7)).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('approving a request claims through the same function, and refuses when full', async () => {
        h.rows.set('academy_enrollment_requests', { id: 'r1', organization_id: 'org1', session_id: 's1', student_id: 7, status: 'pending' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: 1, enrollment_open: false, is_implicit: false });
        h.lists.set('users', [{ id: 7, role_id: 2 }]);
        h.rpcResults.set('academy_claim_seat', 0);
        await expect(decideEnrollmentRequest('org1', 'r1', true, 1, true)).rejects.toThrow(/full/);
        // Refused mid-way ⇒ the request must NOT have been marked approved.
        expect(h.writes.find(w => w.table === 'academy_enrollment_requests' && w.op === 'update')).toBeUndefined();
    });

    it('approving still refuses a Client-tier target, before any seat is claimed', async () => {
        h.rows.set('academy_enrollment_requests', { id: 'r1', organization_id: 'org1', session_id: 's1', student_id: 7, status: 'pending' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: false, is_implicit: false });
        h.lists.set('users', [{ id: 7, role_id: 1 }]); // the system Client role
        await expect(decideEnrollmentRequest('org1', 'r1', true, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.rpcCalls.find(c => c.fn === 'academy_claim_seat')).toBeUndefined();
    });
});

// Self-nomination. A request is NOT an enrolment: it lives in its own table precisely
// so it cannot consume session capacity or be mistaken for a place by the six paths
// that trust every academy_enrollments row.
describe('academy — enrolment requests', () => {
    const publishedGated = () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: 2, enrollment_open: false, is_implicit: false });
        h.rows.set('academy_courses', courseRow({ status: 'published', access: 'gated' }));
        // The insert returns the ask's id (its owed row's subject).
        h.rows.set('academy_enrollment_requests', { id: 'r1' });
    };

    it('lets a member ask for a place on a gated session they cannot self-enrol into', async () => {
        publishedGated();
        await expect(requestEnrollment('org1', 's1', 7, 'Keen to learn')).resolves.toBeUndefined();
        const insert = h.writes.find(w => w.table === 'academy_enrollment_requests' && w.op === 'insert')?.payload as Record<string, unknown>;
        expect(insert).toMatchObject({ organization_id: 'org1', session_id: 's1', student_id: 7, status: 'pending', message: 'Keen to learn' });
        // Crucially: NO enrolment row. A request must not take a seat.
        expect(h.writes.find(w => w.table === 'academy_enrollments' && w.op === 'insert')).toBeUndefined();
    });

    it('caps the message rather than letting an unbounded blob through', async () => {
        publishedGated();
        await requestEnrollment('org1', 's1', 7, 'x'.repeat(2000));
        const insert = h.writes.find(w => w.table === 'academy_enrollment_requests')?.payload as Record<string, unknown>;
        expect((insert.message as string).length).toBe(500);
    });

    it('refuses a request against an unpublished course', async () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false });
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        await expect(requestEnrollment('org1', 's1', 7)).rejects.toBeInstanceOf(SecurityDenial);
    });

    // The implicit session is a self-paced course's enrolment pool, so whether asking
    // makes sense turns on the COURSE's access, not on the session being implicit.
    it('refuses a request against an OPEN self-paced pool — there is nothing to ask for', async () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'in_progress', capacity: null, enrollment_open: true, is_implicit: true });
        h.rows.set('academy_courses', courseRow({ status: 'published', access: 'open', delivery: 'self_paced' }));
        await expect(requestEnrollment('org1', 's1', 7)).rejects.toThrow(/open for enrolment/);
    });

    // A GATED self-paced course was the one course shape nobody could ask about at
    // all: assignment-only by design, and refused by the implicit-session check on
    // the way in. That combination is a dead end, not a policy.
    it('lets a member ask for a place on a GATED self-paced course', async () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'in_progress', capacity: null, enrollment_open: true, is_implicit: true });
        h.rows.set('academy_courses', courseRow({ status: 'published', access: 'gated', delivery: 'self_paced' }));
        h.rows.set('academy_enrollment_requests', { id: 'r1' });
        await expect(requestEnrollment('org1', 's1', 7)).resolves.toBeUndefined();
        expect(h.writes.find(w => w.table === 'academy_enrollment_requests' && w.op === 'insert')).toBeDefined();
        expect(h.writes.find(w => w.table === 'academy_enrollments' && w.op === 'insert')).toBeUndefined();
    });

    it('refuses a request from someone already enrolled', async () => {
        publishedGated();
        h.rows.set('academy_enrollments', { id: 'e1', status: 'enrolled' });
        await expect(requestEnrollment('org1', 's1', 7)).rejects.toThrow(/already enrolled/);
    });

    it('is org-fail-closed on every writer', async () => {
        const u = undefined as unknown as string;
        await expect(requestEnrollment(u, 's1', 7)).rejects.toThrow(/organizationId is required/);
        await expect(withdrawEnrollmentRequest(u, 'r1', 1, true)).rejects.toThrow(/organizationId is required/);
        await expect(decideEnrollmentRequest(u, 'r1', true, 1, true)).rejects.toThrow(/organizationId is required/);
        await expect(listEnrollmentRequests(u)).rejects.toThrow(/organizationId is required/);
    });

    it('denies a cross-org request id', async () => {
        h.rows.set('academy_enrollment_requests', null);
        await expect(decideEnrollmentRequest('org1', 'foreign', true, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
    });

    // (Approving into a full session is covered by the capacity-race block above,
    // which pins that the refusal comes from academy_claim_seat rather than a
    // caller-side count.)

    it('refuses to decide a request that is already decided', async () => {
        h.rows.set('academy_enrollment_requests', { id: 'r1', organization_id: 'org1', session_id: 's1', student_id: 7, status: 'denied' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: false, is_implicit: false });
        await expect(decideEnrollmentRequest('org1', 'r1', true, 1, true)).rejects.toThrow(/already been decided/);
    });

    it('lets the member withdraw their own request but not someone else\'s', async () => {
        h.rows.set('academy_enrollment_requests', { id: 'r1', organization_id: 'org1', session_id: 's1', student_id: 7, status: 'pending' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: false, is_implicit: false });
        // The withdrawal is claim-first on pending; the claimed row comes back.
        h.lists.set('academy_enrollment_requests', [{ id: 'r1' }]);
        await expect(withdrawEnrollmentRequest('org1', 'r1', 7, false)).resolves.toBeUndefined();
        // A different member with no session authority is refused.
        h.writes.length = 0;
        h.rows.set('academy_session_instructors', null);
        h.rows.set('academy_course_instructors', null);
        await expect(withdrawEnrollmentRequest('org1', 'r1', 99, false)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

// Cross-org BOLA: a by-id write on a resource outside the caller's org must be
// denied (loadCourseInOrg returns nothing → SecurityDenial), even for a manager.
describe('academy — cross-org BOLA', () => {
    it('updateCourse denies a course not in the caller org', async () => {
        h.rows.set('academy_courses', null);
        await expect(updateCourse('org1', 'foreign-course', 1, /* canManage */ true, { title: 'x' }))
            .rejects.toBeInstanceOf(SecurityDenial);
    });
});

// Self-enrol respects course gating + session capacity (server-enforced, never
// just UI).
describe('academy — self-enrol gating + capacity', () => {
    it('denies self-enrol into a gated course', async () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: true });
        h.rows.set('academy_courses', { id: 'c1', organization_id: 'org1', status: 'published', access: 'gated', certification_id: null, created_by: 1 });
        await expect(selfEnroll('org1', 's1', 2)).rejects.toThrow(/not open for self-enrolment/);
    });

    it('denies self-enrol when the session is at capacity', async () => {
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: 1, enrollment_open: true });
        h.rows.set('academy_courses', { id: 'c1', organization_id: 'org1', status: 'published', access: 'open', certification_id: null, created_by: 1 });
        // Capacity now lives INSIDE academy_claim_seat, under the session row lock —
        // it is the function that reports "full", not a count the caller took first.
        h.rpcResults.set('academy_claim_seat', 0);
        await expect(selfEnroll('org1', 's1', 2)).rejects.toThrow(/full/);
    });
});

// A Client is refused every academy read and write at the dispatcher and the
// query handler (tests/academyClientGate.test.ts), so an enrolment on a client
// account names someone who can never open it — and the enrolment notification
// would push them the course title, which is precisely the academy data they are
// not entitled to. The db layer refuses the assignment rather than creating that
// row. Tier comes from the SHARED inferUserRoleTier, so this cannot disagree with
// the dispatcher's `user.role === 'Client'` check.
describe('academy — clients are not students', () => {
    const session = { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: true };
    const course = { id: 'c1', organization_id: 'org1', status: 'published', access: 'open', certification_id: null, created_by: 1 };
    // THE DISCRIMINATOR IS THE SYSTEM CLIENT ROLE ID, mocked above as role 1 — the
    // same answer isClientCaller gives, and the same one every other Client gate in
    // the app uses.
    //
    // Tier is not the Client boundary anywhere else and must not be here.
    const CLIENT_ROLE = 1;
    const MEMBER_ROLE = 2;

    beforeEach(() => {
        h.rows.set('academy_sessions', session);
        h.rows.set('academy_courses', course);
        h.lists.set('academy_enrollments', []);
    });

    it('refuses to assign a Client-role member as a student', async () => {
        h.lists.set('users', [{ id: 2, role_id: CLIENT_ROLE }]);
        await expect(assignStudents('org1', 's1', [2], 1, /* canManage */ true))
            .rejects.toBeInstanceOf(SecurityDenial);
    });

    it('refuses the whole batch when ANY member of it is a Client', async () => {
        h.lists.set('users', [{ id: 2, role_id: MEMBER_ROLE }, { id: 3, role_id: CLIENT_ROLE }]);
        await expect(assignStudents('org1', 's1', [2, 3], 1, true))
            .rejects.toBeInstanceOf(SecurityDenial);
    });

    // The direction the old tier check got WRONG. A restricted custom role with no
    // tier-bearing permission is an ordinary member as far as the Academy is
    // concerned — it is not the Client role, so it enrols.
    it('allows a permissionless CUSTOM role — it is not the Client role', async () => {
        h.lists.set('users', [{ id: 2, role_id: 77 }]);
        await expect(assignStudents('org1', 's1', [2], 1, true)).resolves.toBeTypeOf('number');
    });

    it('allows ordinary members whatever their role is called', async () => {
        h.lists.set('users', [{ id: 2, role_id: MEMBER_ROLE }, { id: 3, role_id: 42 }]);
        await expect(assignStudents('org1', 's1', [2, 3], 1, true)).resolves.toBeTypeOf('number');
    });
});

// The run side writes only its own columns, and what it makes sits in the caller's org under an in-org parent. Extra
// fields sent beside an entry (a status, a recommendation, a student) are dropped, never written.
describe('The run side writes only its own columns', () => {
    const run = { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: 6, enrollment_open: true, is_implicit: false, title: 'Run one', location: 'Port Olisar' };
    const keysOf = (table: string, op: 'insert' | 'update') => h.writes.filter(w => w.table === table && w.op === op)
        .flatMap(w => (Array.isArray(w.payload) ? w.payload : [w.payload]) as Array<Record<string, unknown>>).map(p => Object.keys(p).sort());
    beforeEach(() => {
        h.rows.set('academy_sessions', run);
        h.rows.set('academy_courses', courseRow({ status: 'published' }));
    });

    it('the answer writes rsvp and its time, nothing else', async () => {
        h.rows.set('academy_enrollments', { id: 'e1' });
        h.lists.set('academy_enrollments', [{ id: 'e1' }]);
        await confirmAttendance('org1', 's1', 7, 'yes');
        expect(keysOf('academy_enrollments', 'update')).toEqual([['rsvp', 'rsvp_at']]);
    });

    it('attendance writes the mark, its time, who marked it and the minutes, whatever else the entry carries', async () => {
        h.lists.set('academy_enrollments', [{ id: 'e1', status: 'in_progress' }]);
        await setAttendance('org1', 's1', [{ enrollmentId: 'e1', attendance: 'present', minutes: 30, status: 'completed', recommended_at: 'x', student_id: 99, organization_id: 'org-other' }], 1, true);
        expect(keysOf('academy_enrollments', 'update')).toEqual([['attendance', 'attendance_at', 'attendance_by', 'present_minutes']]);
        const payload = h.writes.find(w => w.table === 'academy_enrollments' && w.op === 'update')?.payload as Record<string, unknown>;
        expect(payload).toMatchObject({ attendance: 'present', attendance_by: 1, present_minutes: 30 });
    });

    it('a column writes the verdict, its note, the assessor and the time, per learner, nothing else', async () => {
        h.rows.set('academy_outcomes', { course_id: 'c1' });
        h.lists.set('academy_enrollments', [{ id: 'e1', student_id: 7, status: 'in_progress', recommended_at: null, attendance: 'present' }]);
        await assessOutcomesBulk('org1', { sessionId: 's1', outcomeId: 21, verdict: 'competent', enrollmentIds: ['e1'] }, 1, true);
        expect(keysOf('academy_outcome_results', 'insert')).toEqual([['assessed_at', 'assessed_by', 'enrollment_id', 'note', 'outcome_id', 'verdict']]);
    });

    it('Run again makes a run in the caller\'s org on the source\'s course, copying only title, place and capacity', async () => {
        h.lists.set('academy_session_instructors', []);
        h.lists.set('users', []);
        await cloneSession('org1', 's1', 1, true);
        expect(keysOf('academy_sessions', 'insert')).toEqual([[
            'capacity', 'course_id', 'created_by', 'ends_at', 'enrollment_open', 'location', 'organization_id', 'starts_at', 'status', 'title',
        ]]);
        const made = h.writes.find(w => w.table === 'academy_sessions' && w.op === 'insert')?.payload as Record<string, unknown>;
        expect(made).toMatchObject({ organization_id: 'org1', course_id: 'c1', title: 'Run one', location: 'Port Olisar', capacity: 6, starts_at: null, ends_at: null, enrollment_open: false });
        // The copied instructors are children of the new run only: session and member, never an org of their own.
        expect(keysOf('academy_session_instructors', 'insert')).toEqual([['assigned_by', 'session_id', 'user_id']]);
    });
});

// A decline needs a reason, 1 to 500 characters, never cut. It is written for the member to read in the app;
// tests/academyNoticesGeneric holds it out of every notice and push.
describe('academy — a decline needs a reason', () => {
    beforeEach(() => {
        h.rows.set('academy_enrollment_requests', { id: 'r1', organization_id: 'org1', session_id: 's1', student_id: 7, status: 'pending' });
        h.rows.set('academy_sessions', { id: 's1', organization_id: 'org1', course_id: 'c1', status: 'scheduled', capacity: null, enrollment_open: false, is_implicit: false });
        h.lists.set('academy_enrollment_requests', [{ id: 'r1' }]);
    });
    const decided = () => h.writes.find(w => w.table === 'academy_enrollment_requests' && w.op === 'update')?.payload as Record<string, unknown> | undefined;

    it.each([undefined, null, '', '   \n '])('a decline with %j is refused in words, nothing written', async (reason) => {
        await expect(decideEnrollmentRequest('org1', 'r1', false, 1, true, reason as string | null | undefined))
            .rejects.toMatchObject({ clientCode: 'DECLINE_NEEDS_REASON', httpStatus: 400 });
        expect(decided()).toBeUndefined();
    });

    it('a reason over 500 characters is refused, never cut', async () => {
        await expect(decideEnrollmentRequest('org1', 'r1', false, 1, true, 'x'.repeat(501)))
            .rejects.toMatchObject({ clientCode: 'REASON_TOO_LONG', httpStatus: 400 });
        expect(decided()).toBeUndefined();
    });

    it('a decline with its reason is written as the instructor typed it', async () => {
        await decideEnrollmentRequest('org1', 'r1', false, 1, true, '  Full this time; the next run has room.  ');
        expect(decided()).toMatchObject({ status: 'denied', decision_reason: 'Full this time; the next run has room.' });
    });

    it('an approval needs none', async () => {
        h.lists.set('users', [{ id: 7, role_id: 2 }]);
        await decideEnrollmentRequest('org1', 'r1', true, 1, true);
        expect(decided()).toMatchObject({ status: 'approved', decision_reason: null });
    });
});

// The row-store fake of the service client (./upliftRowStore) seeded with one org's Academy, plus the pieces each
// test file's vi.mock factories hand out, so every file mocks the same way.
//   - `fakeNotify`: one `notifications` row per recipient (the `{ users }` audience less `excludeUserIds`), every input
//     kept, so a test reads the rows a notice left;
//   - `fakeResolve`: closes the matching OPEN action rows (org, source, sourceId, and `types` when named), like the
//     spine's resolveNotifications, every input kept;
//   - `managers`: who holds academy:manage (the permission-holder lookup's answer);
//   - `instructors`: who holds academy:instruct by their role (the managers hold it too, by the ladder);
//   - `awarders`: who holds admin:award:certification.
//   - `holdersOf` / `holdsPermission`: the permissionHolders mocks every file hands out, read off those two lists;
//     `holdersSaturated` makes the list lookup answer saturated and empty, so only the one-by-one check can say yes.
// The system Client role 1 (getSystemRoles is mocked to it).
import { makeRowStore, type RowStore, type Row } from './upliftRowStore';
import type { NotifyInput, NotifyResult, ResolveInput } from '../../lib/db/notifications';

export const ORG = 'org-academy-a1';
export const C1 = 'c1';
export const S1 = 's1';
export const COURSE_TITLE = 'Field Medicine';
export const CLIENT_ROLE = 1;
export const MEMBER_ROLE = 7;
export const U = { instructor: 10, manager: 20, manager2: 21, student: 55, student2: 56, client: 60 } as const;

export const world = {
    store: null as unknown as RowStore,
    notifies: [] as NotifyInput[],
    resolves: [] as ResolveInput[],
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
    managers: [] as number[],
    instructors: [] as number[],
    /** Who holds admin:award:certification (nobody unless a test says). */
    awarders: [] as number[],
    holdersSaturated: false,
    /** The permission-holder lookups fail (a read that could not be answered). */
    holdersFail: false,
    /** Every rpc the writers called, with its arguments. */
    rpcCalls: [] as Array<{ fn: string; args: Row }>,
    /** Runs inside academy_set_delivery's "lock", before its checks (a racing seat claim lands here). */
    beforeSetDelivery: null as null | (() => void),
    /** An answer per rpc the readers call (Records' three functions), by name; none is the 42883 'no fake'. */
    rpcAnswers: {} as Record<string, (args: Row) => { data: unknown; error: { code: string; message: string } | null }>,
    /** The system roles read answers no Client slot (the Client role cannot be placed). */
    clientRoleUnplaced: false,
    /** Off: the function is missing (PGRST202) and no call is recorded. */
    seatKeepApplied: false,
};

/** Who holds `permission` here: academy:manage the managers; academy:instruct the instructors and the managers. */
const holding = (permission: string): number[] =>
    permission === 'academy:manage' ? [...world.managers]
        : permission === 'academy:instruct' ? [...new Set([...world.instructors, ...world.managers])].sort((a, b) => a - b)
            : permission === 'admin:award:certification' ? [...world.awarders]
                : [];

/** The usersHoldingPermission mock (the list lookup). */
export const holdersOf = async (_org: string, permission: string) => {
    if (world.holdersFail) throw new Error('holder lookup down');
    return holdersAnswer(permission);
};
const holdersAnswer = (permission: string) =>
    (world.holdersSaturated ? { ids: [] as number[], saturated: true } : { ids: holding(permission), saturated: false });

/** The userHoldsPermission mock (one member). */
export const holdsPermission = async (_org: string, userId: number, permission: string) => holding(permission).includes(userId);

let nextNotification = 1;

const member = (id: number, more: Row = {}): Row => ({
    id, organization_id: ORG, role_id: MEMBER_ROLE, name: `Member ${id}`, deleted_at: null, ...more,
});

/** A fresh world: the org's members, the course, its run and the run's instructor. */
export function resetAcademyWorld(): RowStore {
    const store = makeRowStore({
        users: [
            member(U.instructor), member(U.manager), member(U.manager2), member(U.student, { name: 'Cadet Vance' }),
            member(U.student2), member(U.client, { role_id: CLIENT_ROLE }),
        ],
        academy_courses: [{
            id: C1, organization_id: ORG, title: COURSE_TITLE, status: 'published', access: 'gated', delivery: 'cohort',
            certification_id: null, created_by: U.instructor,
        }],
        academy_sessions: [{
            id: S1, organization_id: ORG, course_id: C1, title: 'Run one', status: 'scheduled', capacity: null,
            enrollment_open: true, is_implicit: false, starts_at: '2099-01-01T10:00:00.000Z', reminded_at: null,
        }],
        academy_session_instructors: [{ id: 'si1', session_id: S1, user_id: U.instructor }],
        academy_course_instructors: [],
        academy_enrollments: [],
        academy_enrollment_requests: [],
        academy_outcomes: [],
        academy_outcome_results: [],
        academy_course_reviews: [],
        // The outline, its links, requirements, watches; the org's structure rows.
        academy_modules: [],
        academy_lessons: [],
        academy_lesson_outcomes: [],
        academy_course_requirements: [],
        academy_course_watches: [],
        certifications: [{ id: 5, organization_id: ORG, name: 'Medic' }],
        specialization_tags: [{ id: 6, organization_id: ORG, name: 'Search' }],
        units: [{ id: 3, organization_id: ORG, name: 'Rescue 3' }],
        ranks: [{ id: 4, organization_id: ORG, name: 'Lieutenant' }],
        notifications: [],
    });
    world.store = store;
    world.notifies = [];
    world.resolves = [];
    world.broadcasts = [];
    world.managers = [U.manager, U.manager2];
    world.instructors = [U.instructor];
    world.awarders = [];
    world.holdersSaturated = false;
    world.holdersFail = false;
    world.rpcCalls = [];
    world.beforeSetDelivery = null;
    world.rpcAnswers = {};
    world.clientRoleUnplaced = false;
    world.seatKeepApplied = false;
    return store;
}

/**
 * Module 1 with lesson 11 linked to required competency 21, and U.instructor (who holds academy:instruct) as its
 * course instructor. Returns the ids.
 */
export function seedPassingOutline(courseId: string = C1) {
    const t = world.store.tables;
    t.academy_modules.push({ id: 1, course_id: courseId, title: 'Module one', sort_order: 10 });
    t.academy_lessons.push({ id: 11, module_id: 1, title: 'Lesson 11', sort_order: 10 });
    t.academy_outcomes.push({ id: 21, course_id: courseId, title: 'Splint a limb', required: true, sort_order: 10 });
    t.academy_lesson_outcomes.push({ id: 'lo1', organization_id: ORG, lesson_id: 11, outcome_id: 21 });
    // Once per course and member (the table's unique key).
    if (!t.academy_course_instructors.some((r) => r.course_id === courseId && r.user_id === U.instructor)) {
        t.academy_course_instructors.push({ id: 'ci-pass', course_id: courseId, user_id: U.instructor });
    }
    return { moduleId: 1, lessonId: 11, outcomeId: 21 };
}

/**
 * academy_set_delivery as 033 writes it (the PGlite proof is the SQL's): refused `enrolled` when any enrolment or ask
 * sits on a run of the course, `has_modules` for a move to assessment with a module, `has_runs` for a move to
 * self-paced with a dated run not cancelled; removes the implicit run on a move off self-paced; makes it on a move to
 * self-paced of a published course; never writes `access`. `beforeSetDelivery` runs first, inside the "lock" (a seat
 * claim that won the race lands there).
 */
function setDelivery(args: Row): { data: unknown; error: { code: string; message: string } | null } {
    world.beforeSetDelivery?.();
    const t = world.store.tables;
    const course = t.academy_courses.find((c) => c.id === args.p_course && c.organization_id === args.p_org);
    if (!course) return { data: null, error: { code: 'P0001', message: 'not_found' } };
    const runs = t.academy_sessions.filter((s) => s.course_id === course.id);
    const runIds = new Set(runs.map((s) => s.id));
    if (course.delivery === args.p_delivery) return { data: { delivery: args.p_delivery, changed: false, runMade: null, runsRemoved: [] }, error: null };
    if (t.academy_enrollments.some((e) => runIds.has(e.session_id)) || t.academy_enrollment_requests.some((r) => runIds.has(r.session_id))) {
        return { data: null, error: { code: 'P0001', message: 'enrolled' } };
    }
    if (args.p_delivery === 'assessment' && t.academy_modules.some((m) => m.course_id === course.id)) return { data: null, error: { code: 'P0001', message: 'has_modules' } };
    if (args.p_delivery === 'self_paced' && runs.some((s) => !s.is_implicit && s.status !== 'cancelled')) return { data: null, error: { code: 'P0001', message: 'has_runs' } };
    const from = course.delivery;
    course.delivery = args.p_delivery;
    let runsRemoved: unknown[] = [];
    if (from === 'self_paced') {
        runsRemoved = runs.filter((s) => s.is_implicit).map((s) => s.id);
        t.academy_sessions = t.academy_sessions.filter((s) => !(s.course_id === course.id && s.is_implicit));
    }
    let runMade: string | null = null;
    if (args.p_delivery === 'self_paced' && course.status === 'published' && !t.academy_sessions.some((s) => s.course_id === course.id && s.is_implicit)) {
        runMade = `implicit-${String(course.id)}`;
        t.academy_sessions.push({ id: runMade, organization_id: args.p_org, course_id: course.id, title: 'Self-paced', status: 'in_progress', enrollment_open: true, capacity: null, is_implicit: true, created_by: args.p_actor });
    }
    return { data: { delivery: args.p_delivery, changed: true, runMade, runsRemoved }, error: null };
}

export async function fakeNotify(input: NotifyInput): Promise<NotifyResult> {
    world.notifies.push(input);
    const to = input.to as { users?: number[]; permission?: string };
    const audience = to.users ?? [];
    const exclude = new Set(input.excludeUserIds ?? []);
    const recipientIds = audience.filter((id) => !exclude.has(id));
    const notificationIds: number[] = [];
    for (const userId of recipientIds) {
        const id = nextNotification++;
        world.store.tables.notifications.push({
            id, organization_id: input.organizationId, user_id: userId, type: input.type, kind: input.kind,
            category: input.category, source: input.source ?? null, source_id: input.sourceId ?? null,
            title: input.title, body: input.body ?? null, resolved_at: null, resolved_by: null,
        });
        notificationIds.push(id);
    }
    return { recipientIds, notificationIds };
}

export async function fakeResolve(input: ResolveInput): Promise<number> {
    world.resolves.push(input);
    const by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
    let n = 0;
    for (const r of world.store.tables.notifications) {
        if (r.organization_id === input.organizationId && r.source === input.source && r.source_id === input.sourceId
            && r.kind === 'action' && r.resolved_at === null
            && (!input.types || input.types.includes(r.type as string))) {
            r.resolved_at = '2026-10-20T00:00:00.000Z';
            r.resolved_by = by;
            n++;
        }
    }
    return n;
}

/** Rows of one type (optionally one subject). */
export const rowsOf = (type: string, sourceId?: string) =>
    world.store.tables.notifications.filter((r) => r.type === type && (sourceId === undefined || r.source_id === sourceId));
/** The open action rows of one type and subject. */
export const openOwed = (type: string, sourceId: string) => rowsOf(type, sourceId).filter((r) => r.kind === 'action' && r.resolved_at === null);

/**
 * academy_claim_seat as 033 writes it (the PGlite proof is the SQL's): -1 no such run here, 2 a live place held, 0 the
 * run full (every place not withdrawn counted against its capacity), else 1 and the place taken. A test that wraps it
 * (`world.rpcAnswers.academy_claim_seat`) may land a racing claim first and then call it.
 */
export function claimSeatFake(args: Row, keepRecord = false): { data: unknown; error: { code: string; message: string } | null } {
    // 033's rejoin: a live place answers 2; a withdrawn row taken again keeps its lesson ticks and loses
    // everything about the run it left (its verdicts deleted; the answer, attendance, recommendation,
    // sign-off and award cleared).
    const t = world.store.tables;
    const run = t.academy_sessions.find((s) => s.id === args.p_session_id && s.organization_id === args.p_org);
    if (!run) return { data: -1, error: null };
    const held = t.academy_enrollments.find((e) => e.session_id === args.p_session_id && e.student_id === args.p_student_id);
    if (held && held.status !== 'withdrawn') return { data: 2, error: null };
    // 033: the run's capacity counts every place not withdrawn, under the run's lock.
    const taken = t.academy_enrollments.filter((e) => e.session_id === args.p_session_id && e.status !== 'withdrawn').length;
    if (typeof run.capacity === 'number' && taken >= run.capacity) return { data: 0, error: null };
    if (held && keepRecord) {
        // 069's academy_claim_seat_keep: only the place changes; the completion, award, answer, attendance and verdicts stay.
        Object.assign(held, { status: held.completed_at ? 'completed' : 'enrolled', source: args.p_source, assigned_by: args.p_assigned_by });
        return { data: 1, error: null };
    }
    if (held) {
        t.academy_outcome_results = t.academy_outcome_results.filter((r) => r.enrollment_id !== held.id);
        Object.assign(held, {
            status: 'enrolled', source: args.p_source, assigned_by: args.p_assigned_by, recommended_by: null, recommended_at: null,
            certified_by: null, completed_at: null, rsvp: null, rsvp_at: null, attendance: null, attendance_at: null,
            attendance_by: null, present_minutes: null, awarded_at: null, awarded_by: null,
        });
        return { data: 1, error: null };
    }
    world.store.tables.academy_enrollments.push({
        id: `e-claimed-${args.p_student_id}`, organization_id: args.p_org, session_id: args.p_session_id,
        student_id: args.p_student_id, status: 'enrolled', source: args.p_source, assigned_by: args.p_assigned_by,
        recommended_at: null, awarded_at: null,
    });
    return { data: 1, error: null };
}

export const supabaseServerMock = () => ({
    supabase: {
        from: (t: string) => (world.store.client as unknown as { from: (t: string) => unknown }).from(t),
        // academy_claim_seat: the seat is claimed (1) and the enrolment written, as the function does.
        rpc: async (fn: string, args: Row) => {
            if (fn === 'academy_claim_seat_keep' && !world.seatKeepApplied) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.academy_claim_seat_keep' } };
            world.rpcCalls.push({ fn, args });
            if (fn === 'academy_set_delivery') return setDelivery(args);
            const answer = world.rpcAnswers[fn];
            if (answer) return answer(args);
            if (fn === 'academy_claim_seat') return claimSeatFake(args);
            if (fn === 'academy_claim_seat_keep') return claimSeatFake(args, true);
            return { data: null, error: { code: '42883', message: `no fake for ${fn}` } };
        },
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
});

/** The common.ts overrides: the system Client role placed, the broadcast captured. */
export const commonOverrides = () => ({
    getSystemRoles: async () => (world.clientRoleUnplaced ? { member: { id: MEMBER_ROLE } } : { client: { id: CLIENT_ROLE }, member: { id: MEMBER_ROLE } }),
    broadcastToOrg: (_org: unknown, event: string, payload: unknown) => { world.broadcasts.push({ event, payload }); return Promise.resolve(); },
});

/** An enrolment row on. */
export const enrolment = (id: string, studentId: number, more: Row = {}): Row => ({
    id, organization_id: ORG, session_id: S1, student_id: studentId, status: 'in_progress',
    recommended_at: null, recommended_by: null, awarded_at: null, rsvp: null, ...more,
});

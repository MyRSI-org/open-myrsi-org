import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';

// =============================================================================
// The academy's owed-work pair on the notification spine
// =============================================================================
//
// "Nine learning managers, one certification, one act required." A recommendation for
// certification is the canonical ACTION: any one manager certifying makes it obsolete for
// all of them. This file proves the pair from lib/db/academy.ts
// (tests/academyNoticePairs.test.ts walks every resolve path against stored rows).
//
//   create  — recommendEnrollmentsBulk writes ONE spine call per enrolment to every manager with
//             kind 'action', source 'academy', sourceId = the enrolment, a
//             GENERIC body (no student name to the group), the ids the queue
//             needs, and the recommending actor excluded (they created the work;
//             they are not owed it). It SKIPS an enrolment its resolve paths
//             cannot reach (completed / withdrawn) and is a no-op on a repeat —
//             an action row written without a resolve path is a permanent,
//             undeletable badge item. resolve — certifyAndComplete resolves that
//             subject by the acting user AFTER the completion write (and heals a
//             stranded row on an already-completed enrolment); withdrawEnrollment
//             / withdrawEnrollmentsBulk resolve it as system 'withdrawn';
//             deleteCourse (the cascade exit) as system 'closed'.
//
// and the two rules every other academy site now obeys: every notice carries a
// CATEGORY and a SUBJECT, fans out through ONE call per event (not N writes), and a
// notification / resolve failure never fails the mutation that did the work.
//
// The spine itself (lib/db/notifications.ts) is mocked: this is a test of the SITES,
// and it must stay green whatever the spine's internals do. The supabase stub is the
// per-table row/list map from tests/academySecurity.test.ts, extended with:
//   - ONE ordered timeline (`h.writes`): every write, every bare-await read and every
//     spine resolve land in it in call order, so "after the write" and "before the
//     delete" are index comparisons, not two lists that never meet.
//   - `h.errors` — `<table>:<op>` → the error a write's bare await resolves with, so a
//     failed write can be proven NOT to resolve.
//   - `h.honour` — tables whose seeded list is filtered by the chain's recorded
//     predicates (eq / neq / is / in / not), so a filter is proven by BEHAVIOUR: rows
//     the query must skip are seeded alongside the ones it must find.

type Op = 'insert' | 'update' | 'delete' | 'read' | 'resolve';
type Pred = { m: string; args: unknown[] };

const h = vi.hoisted(() => {
    const rows = new Map<string, unknown>();
    const lists = new Map<string, unknown[]>();
    const writes: Array<{ table: string; op: Op; payload: unknown }> = [];
    const errors = new Map<string, unknown>();
    const honour = new Set<string>();
    const matches = (row: Record<string, unknown>, p: Pred): boolean => {
        const [col, a, b] = p.args as [string, unknown, unknown];
        const v = row[col];
        const isNull = (x: unknown) => x === null || x === undefined;
        switch (p.m) {
            case 'eq': return v === a;
            case 'neq': return v !== a;
            case 'is': return a === null ? isNull(v) : v === a;
            case 'in': return Array.isArray(a) && a.includes(v);
            // A keyset cursor (owedAwards pages to an empty page).
            case 'gt': return typeof v === 'string' && typeof a === 'string' && v > a;
            case 'not':
                if (a === 'is') return b === null ? !isNull(v) : v !== b;
                if (a === 'eq') return v !== b;
                if (a === 'in') return !(Array.isArray(b) && b.includes(v));
                return true;
            default: return true;
        }
    };
    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        let op: Op | null = null;
        const preds: Pred[] = [];
        const chain = () => b;
        for (const m of ['select', 'order', 'limit', 'range']) b[m] = chain;
        for (const m of ['eq', 'in', 'neq', 'not', 'is', 'gt']) b[m] =(...args: unknown[]) => { preds.push({ m, args }); return b; };
        b.insert = (payload: unknown) => { op = 'insert'; writes.push({ table, op, payload }); return b; };
        b.update = (payload: unknown) => { op = 'update'; writes.push({ table, op, payload }); return b; };
        b.delete = () => { op = 'delete'; writes.push({ table, op, payload: null }); return b; };
        // An ON CONFLICT DO NOTHING upsert (captured as an insert) RETURNS the rows it wrote, here every one sent
        // (nothing seeded clashes).
        let upserted: unknown[] | null = null;
        b.upsert = (payload: unknown) => { op = 'insert'; upserted = Array.isArray(payload) ? payload : [payload]; writes.push({ table, op, payload }); return b; };
        b.maybeSingle = async () => ({ data: rows.get(table) ?? null, error: null });
        b.single = async () => ({ data: rows.get(table) ?? null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => {
            if (op) {
                const err = errors.get(`${table}:${op}`);
                if (err) return resolve({ data: null, error: err, count: null });
                if (upserted) return resolve({ data: upserted, error: null, count: 0 });
                return resolve({ data: lists.get(table) ?? [], error: null, count: 0 });
            }
            writes.push({ table, op: 'read', payload: preds.slice() });
            const seeded = lists.get(table) ?? [];
            const data = honour.has(table)
                ? seeded.filter(r => preds.every(p => matches(r as Record<string, unknown>, p)))
                : seeded;
            return resolve({ data, error: null, count: 0 });
        };
        return b;
    };
    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        rpc: async () => ({ data: 1, error: null }),
        channel: () => ({ send: async () => ({}), httpSend: async () => ({}), subscribe: () => ({}) }),
    };
    return { rows, lists, writes, errors, honour, supabaseStub };
});

const spine = vi.hoisted(() => ({
    notify: vi.fn(async (_input: NotifyInput) => ({ recipientIds: [] as number[], notificationIds: [] as number[] })),
    resolveNotifications: vi.fn(async (_input: ResolveInput) => 0),
    createNotification: vi.fn(async () => null),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
vi.mock('../lib/db/system.js', () => ({ awardCertification: vi.fn(async () => undefined) }));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common.js')>();
    return { ...actual, getSystemRoles: async () => ({ client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } }) };
});
vi.mock('../lib/db/notifications.js', () => spine);

import {
    recommendEnrollmentsBulk, certifyAndComplete, withdrawEnrollment, withdrawEnrollmentsBulk,
    deleteCourse, requestEnrollment, assignStudents, selfEnroll,
} from '../lib/db/academy';

const ORG = 'org1';
const SESSION = 's1';
const COURSE = 'c1';
const ENROLMENT = 'e1';
const STUDENT = 55;
const STUDENT_NAME = 'Cadet Vance';
const INSTRUCTOR = 10;
const ADMIN = 30;
const MANAGERS = [20, 21, 22];
const RECOMMENDED_AT = '2026-09-01T00:00:00.000Z';

const courseRow = (over: Record<string, unknown> = {}) => ({
    id: COURSE, organization_id: ORG, title: 'Field Medicine', status: 'published', access: 'gated',
    delivery: 'cohort', certification_id: null, created_by: INSTRUCTOR, ...over,
});
const sessionRow = (over: Record<string, unknown> = {}) => ({
    id: SESSION, organization_id: ORG, course_id: COURSE, status: 'in_progress', capacity: null,
    enrollment_open: true, is_implicit: false, ...over,
});
const enrolmentRow = (over: Record<string, unknown> = {}) => ({
    id: ENROLMENT, organization_id: ORG, session_id: SESSION, student_id: STUDENT, status: 'in_progress', recommended_at: null, ...over,
});

/**
 * The org-roles-first permission lookup resolves to MANAGERS: the grant row names the permission by
 * id, and the role rule reads its name.
 */
function seedManagers() {
    h.lists.set('permissions', [{ id: 1, name: 'academy:manage' }]);
    h.lists.set('roles', [{ id: 7 }]);
    h.lists.set('role_permissions', [{ role_id: 7, permission_id: 1 }]);
    h.lists.set('users', MANAGERS.map(id => ({ id, role_id: 7, name: `Manager ${id}` })));
}

const dbError = (message: string, code: string) => Object.assign(new Error(message), { code });
const enrolmentUpdates = () => h.writes.filter(w => w.table === 'academy_enrollments' && w.op === 'update');
const timelineIndex = (table: string, op: Op) => h.writes.findIndex(w => w.table === table && w.op === op);
const resolveIndexes = () => h.writes.map((w, i) => (w.table === 'spine' && w.op === 'resolve' ? i : -1)).filter(i => i >= 0);

beforeEach(() => {
    h.rows.clear(); h.lists.clear(); h.writes.length = 0; h.errors.clear(); h.honour.clear();
    spine.notify.mockClear(); spine.resolveNotifications.mockClear(); spine.createNotification.mockClear();
    spine.notify.mockImplementation(async () => ({ recipientIds: [], notificationIds: [] }));
    // The resolve lands in the SAME timeline as the db writes, at call time.
    spine.resolveNotifications.mockImplementation(async (input: ResolveInput) => {
        h.writes.push({ table: 'spine', op: 'resolve', payload: input });
        return 0;
    });
    h.rows.set('academy_courses', courseRow());
    h.rows.set('academy_sessions', sessionRow());
    h.rows.set('academy_enrollments', enrolmentRow());
    // No required outcomes ⇒ allRequiredOutcomesCompetent is true. The recommend write is claim-first
    // (recommended_at IS NULL); the stamped row comes back.
    h.lists.set('academy_enrollments', [enrolmentRow()]);
    h.lists.set('academy_outcomes', []);
});

const onlyNotify = () => { expect(spine.notify).toHaveBeenCalledTimes(1); return spine.notify.mock.calls[0][0]; };

/** Recommend the one enrolment, as the run's grid sends it. */
const recommend = () => recommendEnrollmentsBulk(ORG, SESSION, [ENROLMENT], INSTRUCTOR, true);

describe('recommendEnrollmentsBulk is an ACTION to the people who can certify', () => {
    it('writes ONE spine call to every academy:manage holder with kind action + the enrolment as subject', async () => {
        seedManagers();
        await recommend();
        const input = onlyNotify();
        expect(input).toMatchObject({
            organizationId: ORG,
            to: { users: MANAGERS },
            kind: 'action',
            category: 'work',
            source: 'academy',
            sourceId: ENROLMENT,
            type: 'academy_recommended',
            title: 'Ready for certification',
            // Certified on Sign-off (tests/academyNoticeLinks.test.ts pins every type's link).
            link: '?view=academy&page=signoff',
        });
    });

    it('A Client whose role drifted onto academy:manage is not owed the work — the audience is the gate\'s (the system Client ROLE ID)', async () => {
        // The four lookup tables HONOUR their filters here, so the role walk and the Client
        // exclusion are proven by behaviour: role 1 is the system Client role (getSystemRoles above).
        for (const t of ['permissions', 'roles', 'role_permissions', 'users']) h.honour.add(t);
        h.lists.set('permissions', [{ id: 1, name: 'academy:manage' }, { id: 2, name: 'academy:view' }]);
        h.lists.set('roles', [{ id: 1, organization_id: ORG }, { id: 7, organization_id: ORG }]);
        h.lists.set('role_permissions', [{ role_id: 7, permission_id: 1 }, { role_id: 1, permission_id: 1 }, { role_id: 1, permission_id: 2 }]);
        h.lists.set('users', [
            ...MANAGERS.map(id => ({ id, role_id: 7, organization_id: ORG, deleted_at: null })),
            { id: 99, role_id: 1, organization_id: ORG, deleted_at: null },
        ]);
        await recommend();
        expect(onlyNotify().to).toEqual({ users: MANAGERS });
    });

    it('the recommending actor is not owed the work they just created: excludeUserIds carries the actor', async () => {
        // A manager who also instructs would otherwise see "N people can do this · nobody
        // has" for their own recommendation. The spine drops the id after audience
        // resolution, so the site passes it rather than pre-filtering the audience.
        seedManagers();
        await recommend();
        expect(onlyNotify()).toMatchObject({ kind: 'action', excludeUserIds: [INSTRUCTOR] });
    });

    it('the body is GENERIC — the student\'s name never fans to the group; only queue ids ride in metadata', async () => {
        seedManagers();
        // fetchUserRefs used to name the student from `users`; make sure a name IS on the
        // table so the assertion is that the site no longer reads it, not that it was absent.
        h.lists.set('users', [...MANAGERS.map(id => ({ id, role_id: 7, name: `Manager ${id}` })), { id: STUDENT, role_id: 2, name: STUDENT_NAME }]);
        await recommend();
        const input = onlyNotify();
        expect(input.body).toBe('A student has been recommended for certification in Field Medicine.');
        expect(input.body).not.toContain(STUDENT_NAME);
        expect(input.metadata).toEqual({ courseId: COURSE, sessionId: SESSION, enrollmentId: ENROLMENT });
        expect(input.metadata).not.toHaveProperty('studentId');
    });

    it('nobody holds the permission ⇒ no spine call (and the recommendation still lands)', async () => {
        h.lists.set('permissions', [{ id: 1 }]);
        h.lists.set('roles', []);
        await recommend();
        expect(spine.notify).not.toHaveBeenCalled();
        expect(enrolmentUpdates()).toHaveLength(1);
    });

    it('a spine failure never fails the recommendation (best-effort)', async () => {
        seedManagers();
        spine.notify.mockRejectedValueOnce(new Error('spine down'));
        expect(await recommend()).toEqual({ recommended: 1, skipped: 0, own: 0 });
        expect(enrolmentUpdates()).toHaveLength(1);
    });

    // The rule: an action row is written ONLY together with its resolve path.
    it.each(['completed', 'withdrawn'])('a %s enrolment cannot be recommended: it is skipped, writes nothing and tells nobody', async (status) => {
        seedManagers();
        h.lists.set('academy_enrollments', [enrolmentRow({ status })]);
        expect(await recommend()).toEqual({ recommended: 0, skipped: 1, own: 0 });
        expect(spine.notify).not.toHaveBeenCalled();
        expect(enrolmentUpdates()).toHaveLength(0);
    });

    it('an `enrolled` (not yet started) enrolment is still recommendable', async () => {
        seedManagers();
        h.lists.set('academy_enrollments', [enrolmentRow({ status: 'enrolled' })]);
        await recommend();
        expect(onlyNotify()).toMatchObject({ kind: 'action', sourceId: ENROLMENT });
        expect(enrolmentUpdates()).toHaveLength(1);
    });

    it('a second recommend of an already-recommended enrolment is a no-op: no second action batch, no write', async () => {
        // The spine has no open-row dedupe: a repeat (double click, stale tab) would put a
        // second open row per manager on the same subject — the badge shows 2 for one task.
        seedManagers();
        h.lists.set('academy_enrollments', [enrolmentRow({ recommended_at: RECOMMENDED_AT })]);
        expect(await recommend()).toEqual({ recommended: 0, skipped: 1, own: 0 });
        expect(spine.notify).not.toHaveBeenCalled();
        expect(enrolmentUpdates()).toHaveLength(0);
    });
});

describe('The subject clears when the work is done or can no longer be done', () => {
    it('certifyAndComplete resolves academy/<enrolment> by the acting user, group scope, AFTER the completion write, then tells the student (about_me)', async () => {
        // The learner is a live member off the Client role (every Academy tell re-reads its audience: notices.ts send()).
        h.lists.set('users', [{ id: STUDENT, role_id: 2 }]);
        await certifyAndComplete(ORG, ENROLMENT, ADMIN, true);
        expect(spine.resolveNotifications).toHaveBeenCalledTimes(1);
        expect(spine.resolveNotifications).toHaveBeenCalledWith({
            organizationId: ORG, source: 'academy', sourceId: ENROLMENT,
            resolvedBy: { by: 'user', userId: ADMIN }, scope: 'group', types: ['academy_recommended'],
        });
        // One timeline: the enrolment IS completed before anyone's row fades. A resolve
        // ahead of the write would clear the managers' work on a completion that then failed.
        const completion = timelineIndex('academy_enrollments', 'update');
        const resolved = timelineIndex('spine', 'resolve');
        expect(completion).toBeGreaterThanOrEqual(0);
        expect(resolved).toBeGreaterThan(completion);
        expect(h.writes[completion].payload).toMatchObject({ status: 'completed', certified_by: ADMIN });
        const input = onlyNotify();
        expect(input).toMatchObject({ to: { users: [STUDENT] }, category: 'about_me', source: 'academy', sourceId: ENROLMENT, type: 'academy_completed' });
        expect(input.kind ?? 'fyi').toBe('fyi');
    });

    it('the completion write fails ⇒ certify rejects, nothing resolves, nobody is told (the work is still owed)', async () => {
        h.errors.set('academy_enrollments:update', dbError('canceling statement due to statement timeout', '57014'));
        await expect(certifyAndComplete(ORG, ENROLMENT, ADMIN, true)).rejects.toThrow('statement timeout');
        expect(spine.resolveNotifications).not.toHaveBeenCalled();
        expect(spine.notify).not.toHaveBeenCalled();
    });

    it('an already-completed enrolment writes nothing and tells nobody, but STILL resolves the subject (heals a stranded row)', async () => {
        // Defence in depth for the create-side guard: a row left open on a completed
        // enrolment would be a permanent badge item. The resolve matches only open action
        // rows, so on the common path this is one no-op UPDATE.
        h.rows.set('academy_enrollments', enrolmentRow({ status: 'completed', recommended_at: RECOMMENDED_AT }));
        await expect(certifyAndComplete(ORG, ENROLMENT, ADMIN, true)).resolves.toBeUndefined();
        expect(spine.resolveNotifications).toHaveBeenCalledTimes(1);
        expect(spine.resolveNotifications).toHaveBeenCalledWith({
            organizationId: ORG, source: 'academy', sourceId: ENROLMENT,
            resolvedBy: { by: 'user', userId: ADMIN }, scope: 'group', types: ['academy_recommended'],
        });
        expect(spine.notify).not.toHaveBeenCalled();
        expect(enrolmentUpdates()).toHaveLength(0);
    });

    it('a resolve failure never fails the certification', async () => {
        spine.resolveNotifications.mockRejectedValueOnce(new Error('spine down'));
        await expect(certifyAndComplete(ORG, ENROLMENT, ADMIN, true)).resolves.toBeUndefined();
        expect(enrolmentUpdates()).toHaveLength(1);
    });

    it('withdrawEnrollment resolves the same subject as system "withdrawn"', async () => {
        await withdrawEnrollment(ORG, ENROLMENT, STUDENT, false); // the student, self
        // The recommendation once; an award owed on it before the flip and again after (each by its named type).
        const typesOf = spine.resolveNotifications.mock.calls.map(c => c[0].types);
        expect(typesOf).toEqual([['academy_award_owed'], ['academy_recommended'], ['academy_award_owed']]);
        for (const c of spine.resolveNotifications.mock.calls) {
            expect(c[0]).toMatchObject({ organizationId: ORG, source: 'academy', sourceId: ENROLMENT, resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'group' });
        }
    });

    it('withdrawEnrollmentsBulk resolves EACH withdrawn enrolment (never the whole source)', async () => {
        // The scoped update's `.select('id')` reports which rows actually flipped.
        h.lists.set('academy_enrollments', [{ id: 'e1' }, { id: 'e2' }]);
        const n = await withdrawEnrollmentsBulk(ORG, SESSION, ['e1', 'e2', 'e3'], INSTRUCTOR, true);
        expect(n).toBe(2);
        const all = spine.resolveNotifications.mock.calls.map(c => c[0]);
        // Each withdrawn id resolves its recommendation and, by its own named type, any award owed on it: before the flip
        // (the harness answers the completions read with the same two rows) and again after it.
        expect(all.filter(c => c.types?.includes('academy_award_owed')).map(c => c.sourceId).sort()).toEqual(['e1', 'e1', 'e2', 'e2']);
        const calls = all.filter(c => c.types?.includes('academy_recommended'));
        expect(calls).toHaveLength(2);
        expect(calls.map(c => c.sourceId).sort()).toEqual(['e1', 'e2']);
        for (const c of all) {
            expect(c).toMatchObject({ organizationId: ORG, source: 'academy', resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'group' });
            expect(c.sourceId).toBeDefined(); // a source-wide resolve would clear every other recommendation in the org
        }
    });

    /** An enrolment of this course as the sweep's query sees it; every column the chain filters on is present. */
    const courseEnrolment = (id: string, over: Record<string, unknown> = {}) => ({
        id, organization_id: ORG, session_id: SESSION, recommended_at: RECOMMENDED_AT, status: 'in_progress', ...over,
    });

    it('deleteCourse (the cascade exit) finds every OPEN recommendation of the course BEFORE the delete, and resolves exactly those as system "closed" once the delete has succeeded', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'archived' }));
        h.lists.set('academy_sessions', [{ id: SESSION }]);
        // The stub honours the chain's predicates for this table, so "only OPEN
        // recommendations" is proven by behaviour. Dropping `.not('recommended_at',
        // 'is', null)` or `.in('status', …)` from the query resolves e2/e3/e4 and goes
        // red.
        h.honour.add('academy_enrollments');
        h.lists.set('academy_enrollments', [
            courseEnrolment('e1'),                                    // open: in_progress, recommended
            courseEnrolment('e9', { status: 'enrolled' }),            // open: enrolled, recommended
            courseEnrolment('e2', { status: 'completed' }),           // certified — its row already resolved
            courseEnrolment('e3', { recommended_at: null }),          // never recommended — no row exists
            courseEnrolment('e4', { status: 'withdrawn' }),           // withdrawn — resolved by the withdrawal
            courseEnrolment('e5', { session_id: 'another-course' }),  // not this course's session
        ]);
        await deleteCourse(ORG, COURSE, ADMIN, true);
        // The delete also resolves the course's own review (academy_course_review), a separate type and subject.
        const all = spine.resolveNotifications.mock.calls.map(c => c[0]);
        expect(all.filter(c => c.types?.includes('academy_course_review')).map(c => c.sourceId)).toEqual([COURSE]);
        const calls = all.filter(c => c.types?.includes('academy_recommended'));
        expect(calls.map(c => c.sourceId).sort()).toEqual(['e1', 'e9']);
        for (const c of calls) expect(c).toMatchObject({ organizationId: ORG, source: 'academy', resolvedBy: { by: 'system', reason: 'closed' }, scope: 'group' });
        // One ordered timeline. The sweep's READ precedes the course delete (the cascade
        // takes the enrolments with it — read after and there is nothing left to find), and
        // every resolve follows the delete (a failed delete must leave the work owed).
        const read = timelineIndex('academy_enrollments', 'read');
        const del = timelineIndex('academy_courses', 'delete');
        expect(read).toBeGreaterThanOrEqual(0);
        expect(del).toBeGreaterThan(read);
        const resolves = resolveIndexes();
        expect(resolves).toHaveLength(3);
        for (const i of resolves) expect(i).toBeGreaterThan(del);
    });

    it('a failed course delete leaves the work owed: rejects, nothing resolves', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'archived' }));
        h.lists.set('academy_sessions', [{ id: SESSION }]);
        h.lists.set('academy_enrollments', [courseEnrolment('e1')]);
        h.errors.set('academy_courses:delete', dbError('update or delete on table violates foreign key constraint', '23503'));
        await expect(deleteCourse(ORG, COURSE, ADMIN, true)).rejects.toThrow('foreign key');
        expect(spine.resolveNotifications).not.toHaveBeenCalled();
    });

    it('deleteCourse with no sessions resolves no recommendation', async () => {
        h.rows.set('academy_courses', courseRow({ status: 'draft' }));
        h.lists.set('academy_sessions', []);
        await deleteCourse(ORG, COURSE, ADMIN, true);
        expect(spine.resolveNotifications.mock.calls.map(c => c[0].types)).toEqual([['academy_course_review']]);
    });
});

describe('every other academy site: a category, a subject, one call per event, fyi', () => {
    it('requestEnrollment is OWED work to the run\'s instructors (not the managers while it has one), subject = the ask, GENERIC body', async () => {
        // No existing enrolment for the student (the guard's maybeSingle must be null).
        h.rows.delete('academy_enrollments');
        h.rows.set('academy_sessions', sessionRow({ status: 'scheduled' }));
        h.rows.set('academy_enrollment_requests', { id: 'r1' });
        seedManagers();
        // The live, non-Client filter honours its predicates here: the instructor is a member (role 7).
        h.honour.add('users');
        h.lists.set('users', [{ id: INSTRUCTOR, role_id: 7, organization_id: ORG, deleted_at: null, name: 'Instructor' }]);
        h.lists.set('academy_session_instructors', [{ user_id: INSTRUCTOR }]);
        h.lists.set('academy_course_instructors', []);
        await requestEnrollment(ORG, SESSION, STUDENT, 'please');
        const input = onlyNotify();
        expect(input).toMatchObject({
            kind: 'action', category: 'work', source: 'academy', sourceId: 'r1', type: 'academy_request',
            to: { users: [INSTRUCTOR] }, excludeUserIds: [STUDENT], push: false,
        });
        expect(input.body).toBe('A member has asked for a place on Field Medicine.');
        expect(input.body).not.toContain(STUDENT_NAME);
        expect(input.body).not.toContain('please');
    });

    it('assignStudents tells N newcomers through ONE call (about_me, subject = the session)', async () => {
        h.lists.set('users', [41, 42, 43].map(id => ({ id, role_id: 2 })));
        h.lists.set('academy_enrollments', []);
        const n = await assignStudents(ORG, SESSION, [41, 42, 43, 42], INSTRUCTOR, true);
        expect(n).toBe(3);
        const input = onlyNotify();
        expect(input).toMatchObject({ to: { users: [41, 42, 43] }, category: 'about_me', source: 'academy', sourceId: SESSION, type: 'academy_enrolled', link: 'academy' });
    });

    it('selfEnroll tells nobody (the actor is never told of their own act)', async () => {
        h.rows.set('academy_courses', courseRow({ access: 'open' }));
        await selfEnroll(ORG, SESSION, STUDENT);
        expect(spine.notify).not.toHaveBeenCalled();
    });

    it('no site in this module writes through the single-recipient wrapper any more', async () => {
        seedManagers();
        await recommend();
        await certifyAndComplete(ORG, ENROLMENT, ADMIN, true);
        expect(spine.createNotification).not.toHaveBeenCalled();
    });
});

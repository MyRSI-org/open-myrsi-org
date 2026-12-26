// The REAL read router (api/query.ts) over the Academy row store (./academyWorld), so a test drives a subset end to end,
// the dispatcher's gates and the real reader both. Each test file mocks with these factories (vi.mock is hoisted per
// file): vi.mock('./lib/supabaseServer.js', ...academyWorld.supabaseServerMock) vi.mock('./lib/db/common',
// ...academyWorld.commonOverrides) vi.mock('./lib/db/permissionHolders', ...academyWorld.holdersOf / holdsPermission)
// vi.mock('./lib/db', () => dbMock()) the barrel's dispatcher-side answers, read off the world vi.mock('./lib/context',
// () => contextMock()) vi.mock('./lib/auth', (orig) => authMock(orig)) Seeded here (seedReads): uuid-keyed records,
// since the readers refuse any other id shape before a read: CU a published cohort course, run RU (instructor 10 on the
// run) and RU2 (instructor 11), the learner 55 on both; CD a draft course (no instructors); CF / RF / EF a course, run
// and enrolment of another org (member 900 there).
import { world, ORG, CLIENT_ROLE, U, resetAcademyWorld } from './academyWorld';
import type { Row } from './upliftRowStore';

export const harness = {
    user: null as null | { id: number; permissions: string[] },
    academyOn: true,
};

export const OTHER_ORG = 'org-academy-other';
const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, '0')}`;
export const ID = {
    CU: uuid('c1'), CD: uuid('c2'), CF: uuid('cf'),
    RU: uuid('51'), RU2: uuid('52'), RF: uuid('5f'),
    EU: uuid('e1'), EU2: uuid('e2'), EF: uuid('ef'),
} as const;
/** Members beyond the world's: another run's instructor, a service-file reader, an HR officer, a plain member, another org's. */
export const M = { otherInstructor: 11, serviceFile: 30, hrOfficer: 31, plain: 56, foreign: 900 } as const;

export const ACADEMY_ALL = ['academy:view', 'academy:instruct', 'academy:manage'];

export function seedReads(): void {
    resetAcademyWorld();
    const t = world.store.tables;
    // Only uuid-keyed records: the world's own course and run (ids "c1", "s1") would never be read by id here.
    t.academy_courses = [];
    t.academy_sessions = [];
    t.academy_session_instructors = [];
    for (const id of [M.otherInstructor, M.serviceFile, M.hrOfficer]) t.users.push({ id, organization_id: ORG, role_id: 7, name: `Member ${id}`, deleted_at: null });
    t.users.push({ id: M.foreign, organization_id: OTHER_ORG, role_id: 7, name: 'Elsewhere', deleted_at: null });
    t.academy_courses.push(
        { id: ID.CU, organization_id: ORG, title: 'Field Medicine', status: 'published', access: 'gated', delivery: 'cohort', certification_id: null, created_by: U.instructor, unit_id: null, min_rank_id: null, updated_at: '2026-10-01T00:00:00.000Z' },
        { id: ID.CD, organization_id: ORG, title: 'Draft Course', status: 'draft', access: 'open', delivery: 'cohort', certification_id: null, created_by: U.manager, unit_id: null, min_rank_id: null, updated_at: '2026-10-02T00:00:00.000Z' },
        { id: ID.CF, organization_id: OTHER_ORG, title: 'Theirs', status: 'published', access: 'open', delivery: 'cohort', certification_id: null, created_by: M.foreign, unit_id: null, min_rank_id: null, updated_at: '2026-10-03T00:00:00.000Z' },
    );
    t.academy_sessions.push(
        { id: ID.RU, organization_id: ORG, course_id: ID.CU, title: 'Run one', status: 'completed', capacity: 10, enrollment_open: true, is_implicit: false, starts_at: '2026-09-01T10:00:00.000Z', ends_at: '2026-09-01T12:00:00.000Z' },
        { id: ID.RU2, organization_id: ORG, course_id: ID.CU, title: 'Run two', status: 'completed', capacity: 10, enrollment_open: true, is_implicit: false, starts_at: '2026-09-10T10:00:00.000Z', ends_at: '2026-09-10T12:00:00.000Z' },
        { id: ID.RF, organization_id: OTHER_ORG, course_id: ID.CF, title: 'Their run', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false, starts_at: '2099-01-01T10:00:00.000Z' },
    );
    t.academy_session_instructors.push(
        { id: 101, session_id: ID.RU, user_id: U.instructor },
        { id: 102, session_id: ID.RU2, user_id: M.otherInstructor },
        { id: 103, session_id: ID.RF, user_id: M.foreign },
    );
    const enrolment = (id: string, session: string, student: number, more: Row = {}): Row => ({
        id, organization_id: ORG, session_id: session, student_id: student, status: 'in_progress', source: 'assigned',
        enrolled_at: '2026-08-20T00:00:00.000Z', rsvp: 'yes', attendance: null, present_minutes: null, attendance_at: null,
        recommended_at: null, recommended_by: null, completed_at: null, certified_by: null, awarded_at: null, awarded_by: null, ...more,
    });
    t.academy_enrollments.push(
        enrolment(ID.EU, ID.RU, U.student, { attendance: 'late', present_minutes: 40, attendance_at: '2026-09-01T12:00:00.000Z' }),
        enrolment(ID.EU2, ID.RU2, U.student, { attendance: 'present', present_minutes: 120, attendance_at: '2026-09-10T12:00:00.000Z', enrolled_at: '2026-09-05T00:00:00.000Z' }),
        enrolment(ID.EF, ID.RF, M.foreign, { organization_id: OTHER_ORG }),
    );
    world.instructors = [U.instructor, M.otherInstructor];
    harness.academyOn = true;
    harness.user = null;
}

export const dbMock = () => ({
    isClientCaller: async (_o: unknown, u: { id?: number } | null) => world.store.tables.users.some((r) => r.id === u?.id && r.role_id === CLIENT_ROLE),
    // people_openings reads the placement itself (the org's Client role is placed here).
    placedClientRoleId: async () => CLIENT_ROLE,
    // Openings' advertising prompt: none here.
    readAdvertisingPrompt: async () => null,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => (harness.user ? { ...harness.user, auth_user_id: `auth-${harness.user.id}`, organizationId: ORG, tokensValidFrom: null } : null),
    resolveActingUser: async (u: unknown) => u,
    getUserByAuthId: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async (_o: string, feature: string) => (feature === 'academy' ? harness.academyOn : true),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
});

export const contextMock = () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' }) });

export const authMock = <T extends object>(actual: T) => ({
    ...actual,
    verifyToken: () => ({ userId: harness.user?.id }),
    tokenIssuedAt: () => new Date(),
});

export interface Res { statusCode: number; body: Record<string, unknown> }
function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as Record<string, unknown> & Res;
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b as Record<string, unknown>; return res; };
    res.setHeader = (k: string, v: unknown) => { (res.headers as Record<string, unknown>)[k] = v; return res; };
    res.getHeader = (k: string) => (res.headers as Record<string, unknown>)[k];
    return res;
}

type Handler = (req: unknown, res: unknown) => Promise<unknown>;

/** One GET /api/query?target=state as this member, through the real router. */
export async function readAs(query: Handler, user: { id: number; permissions: string[] }, q: Record<string, string>): Promise<Res> {
    harness.user = user;
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } }, res);
    return res;
}

/** The Academy tables any read touched. */
export const academyReads = (): string[] => world.store.calls.filter((c) => c.table.startsWith('academy_')).map((c) => c.table);

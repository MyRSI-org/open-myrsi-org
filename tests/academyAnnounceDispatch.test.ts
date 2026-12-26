import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// academy:announce_certificate through the REAL dispatcher, the REAL handler and the REAL db layer against the Academy row
// store; the post captured at postAnnouncementToRoom. Self only at the action layer (forged member ids name nobody but the
// caller), another org's certificate, a Client holding academy:view, Academy off, no academy:view.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    academyOn: true,
    posts: [] as Array<{ organizationId: string; category: string; line: string; link: string | null }>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notificationRooms', () => ({
    postAnnouncementToRoom: async (organizationId: string, category: string, a: { line: string; link: string | null }) => {
        h.posts.push({ organizationId, category, line: a.line, link: a.link });
        return 'posted';
    },
}));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => h.academyOn,
    isModuleOn: async () => h.academyOn,
    getOrgFeatures: async () => ({ academy: { enabled: h.academyOn } }),
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));

const handler = (await import('../api/services')).default;
const { resetAcademyWorld, world, ORG, U } = await import('./fixtures/academyWorld');

const MEDIC = 5;
const PILOT = 8;
const FOREIGN_CERT = 77;
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const STUDENT = { id: U.student, auth_user_id: 'a', organizationId: ORG, role: 'Member', permissions: ['academy:view'], tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(payload: Record<string, unknown>) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action: 'academy:announce_certificate', payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const holdingOf = (userId: number, certId: number) => world.store.tables.user_certifications.find((r) => r.user_id === userId && r.certification_id === certId);

beforeEach(() => {
    resetAcademyWorld();
    h.ctx = { ...TENANT };
    h.user = { ...STUDENT };
    h.academyOn = true;
    h.posts = [];
    const t = world.store.tables;
    t.users.find((u) => u.id === U.student)!.display_name = 'Vance';
    t.users.find((u) => u.id === U.student2)!.display_name = 'Other Member';
    t.users.find((u) => u.id === U.manager)!.display_name = 'T. Aldren';
    t.certifications.push({ id: PILOT, organization_id: ORG, name: 'SAR Pilot II' }, { id: FOREIGN_CERT, organization_id: 'org-other', name: 'Theirs' });
    t.user_certifications = [
        { user_id: U.student, certification_id: MEDIC, awarded_at: '2026-09-22T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.student2, certification_id: PILOT, awarded_at: '2026-09-23T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.student2, certification_id: MEDIC, awarded_at: '2026-09-23T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.student, certification_id: FOREIGN_CERT, awarded_at: '2026-09-25T09:00:00.000Z', awarded_by: null, reviewed_at: null, reviewed_by: null, announced_at: null },
    ];
});

describe('Self only, through the dispatcher', () => {
    it('forged member ids on another member\'s certificate: refused, nothing posted, theirs untouched', async () => {
        const res = await dispatch({ certificationId: PILOT, userId: U.student2, memberId: U.student2, targetUserId: U.student2, actorId: U.student2, organizationId: 'org-other' });
        expect(res.statusCode).toBe(409);
        expect(h.posts).toEqual([]);
        expect(holdingOf(U.student2, PILOT)!.announced_at).toBeNull();
    });

    it('forged member ids on a certificate both hold: only the caller\'s own holding is announced, named as the caller', async () => {
        const res = await dispatch({ certificationId: MEDIC, userId: U.student2, memberId: U.student2, targetUserId: U.student2 });
        expect(res.statusCode).toBe(200);
        expect(h.posts).toEqual([{ organizationId: ORG, category: 'about_me', line: 'Vance holds Medic, issued by T. Aldren', link: null }]);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toEqual(expect.any(String));
        expect(holdingOf(U.student2, MEDIC)!.announced_at).toBeNull();
    });

    it('another org\'s certificate id (one the caller even has a row of): the cross-org denial, nothing posted', async () => {
        const res = await dispatch({ certificationId: FOREIGN_CERT });
        expect(res.statusCode).toBe(500); // the codebase's historic status for a cross-org SecurityDenial
        expect(res.body.message).toBe('Certification does not belong to this organisation.');
        expect(h.posts).toEqual([]);
        expect(holdingOf(U.student, FOREIGN_CERT)!.announced_at).toBeNull();
    });

    it('a Client holding academy:view: refused, nothing posted', async () => {
        h.user = { ...STUDENT, role: 'Client' };
        const res = await dispatch({ certificationId: MEDIC });
        expect(res.statusCode).toBe(403);
        expect(h.posts).toEqual([]);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBeNull();
    });

    it('Academy off: refused in words, nothing posted', async () => {
        h.academyOn = false;
        const res = await dispatch({ certificationId: MEDIC });
        expect(res.statusCode).toBe(403);
        expect(String(res.body?.message ?? res.body?.error ?? '')).toMatch(/Academy/);
        expect(h.posts).toEqual([]);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBeNull();
    });

    it('a member without academy:view: refused, nothing posted', async () => {
        h.user = { ...STUDENT, permissions: [] };
        const res = await dispatch({ certificationId: MEDIC });
        expect(res.statusCode).toBe(403);
        expect(h.posts).toEqual([]);
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A People Ops list that keeps readable rows only (readReadableOnly) and runs into more windows of rows the reader may
// not see than its scan reads says "Could not tell if there are more": the answer carries `…Unsure: true` and NO cursor,
// never a confident end and never the position of a row the reader may not see. End to end through the real read router
// and readers over tests/fixtures/peopleOpsReadsWorld: red if the bound answers as complete again, or sends a cursor.
// =============================================================================

const h = vi.hoisted(() => ({ user: null as any }));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, W, uuid, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const query = (await import('../api/query')).default;
const { sealCaseHandle } = await import('../lib/caseHandle');

const member = (id: number, permissions: string[]) => ({ id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const CONTROL = '00000000-0000-4000-8000-0000000fffff';
const DAY = 86_400_000;
const NOW_MS = Date.parse('2026-10-16T12:00:00.000Z');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    const before = W.db.selects('hr_applications').length;
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return { statusCode: res.statusCode as number, body: res.body as any, appReads: W.db.selects('hr_applications').length - before };
}
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => { resetWorld(); });

const LATER = Date.parse('2026-10-20T12:00:00.000Z');
/** Sealed cases about the subject (withheld for a caseworker), newer than every case of the world. */
function pushSealed(n: number, from: number): void {
    const m = W.db.tables.hr_applications.find((r: any) => r.id === CASE.overdue) as Record<string, unknown>;
    for (let i = 0; i < n; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(5000 + from + i), sensitivity: 'sealed', created_at: iso(LATER - (from + i) * 60_000) });
}
function pushRoutine(n: number, from: number): void {
    const m = W.db.tables.hr_applications.find((r: any) => r.id === CASE.overdue) as Record<string, unknown>;
    for (let i = 0; i < n; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(6000 + from + i), sensitivity: 'routine', created_at: iso(LATER - (from + i) * 60_000) });
}

describe('a readable-only People Ops list past its scan says it could not tell, with no cursor', () => {
    it('member_casework: more withheld cases ahead than the scan reads answer unsure, never an empty and complete list', async () => {
        pushSealed(120, 0);
        h.user = member(U.worker, ['hr:recruiter']);
        const r = await read({ subset: 'member_casework', id: String(U.subject) });
        expect(r.statusCode).toBe(200);
        expect(r.body.memberCasework).toEqual([]);
        expect(r.body.memberCaseworkNext).toBeNull();
        expect(r.body.memberCaseworkUnsure).toBe(true);
    });

    it('people_casework with a facet: the rows shown, then the bound: unsure, and no cursor past them', async () => {
        pushRoutine(2, 0);
        pushSealed(120, 2);
        h.user = member(U.worker, ['hr:recruiter']);
        const r = await read({ subset: 'people_casework', kind: 'conduct' });
        expect(r.statusCode).toBe(200);
        expect(r.body.peopleCasework.length).toBeGreaterThan(0);
        expect(r.body.peopleCasework.length).toBeLessThan(25);
        expect(r.body.peopleCaseworkNext).toBeNull();
        expect(r.body.peopleCaseworkUnsure).toBe(true);
    });

    it('a scan that reaches the end, or a further readable row, is sure: no unsure key', async () => {
        h.user = member(U.worker, ['hr:recruiter']);
        const end = await read({ subset: 'member_casework', id: String(U.subject) });
        expect(end.statusCode).toBe(200);
        expect('memberCaseworkUnsure' in end.body).toBe(false);
        pushRoutine(30, 0);
        const more = await read({ subset: 'people_casework', kind: 'conduct' });
        expect(more.body.peopleCasework).toHaveLength(25);
        expect(typeof more.body.peopleCaseworkNext).toBe('string');
        expect('peopleCaseworkUnsure' in more.body).toBe(false);
    });
});

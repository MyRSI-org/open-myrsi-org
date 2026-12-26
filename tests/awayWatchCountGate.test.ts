import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The away dialog's watch count on the wire (`personnel:away_watch_count`), through the REAL dispatcher
// =============================================================================
// This is its wire, mapped as its siblings personnel:set_away / end_away are.
//   - a Client (the system Client ROLE ID) is refused whatever its role holds, and nothing is counted;
//   - SELF ONLY: the member counted is the forced caller; no member id the payload carries is read, and only the two days
//     travel to the counter;
//   - the permission gate: user:manage:self, as the spell it previews (any signed-in member session; none, refused);
//   - the feature gate as its siblings: `personnel:` is no optional module, so a switched-off module never stops it, while
//     a locked org refuses it as it refuses the save;
//   - "could not tell" travels as null, never 0.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    enforcement: { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null } as any,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    count: 2 as number | null,
    modulesOn: true,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => h.enforcement,
    isGovernmentEnabled: async () => h.modulesOn,
    isModuleOn: async () => h.modulesOn,
    getOrgFeatures: async () => (h.modulesOn ? {} : { operations: { enabled: false }, hr: { enabled: false }, fleet: { enabled: false } }),
    awayWatchCount: async (...args: unknown[]) => { h.calls.push(['awayWatchCount', args]); return h.count; },
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, isLockExemptAction, perUserActionLimiter } = await import('../api/services');

const ORG = 'org-1';
const ACTION = 'personnel:away_watch_count';
// A fresh object per call: the dispatcher writes the forced ids onto the payload it is given.
const DAYS = () => ({ startsOn: '2026-10-22', endsOn: '2026-10-25' });
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, roleId: 2, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, roleId: 1, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action: ACTION, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member(['user:manage:self', 'user:toggle_duty']);
    h.enforcement = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null };
    h.audits = [];
    h.calls = [];
    h.count = 2;
    h.modulesOn = true;
    perUserActionLimiter._reset();
});

describe('a Client is refused by the Client ROLE ID, whatever its role holds', () => {
    it('refused in the namespace\'s words, audited, and nothing is counted', async () => {
        h.user = client(['user:manage:self', 'user:toggle_duty', 'request:dispatch', 'admin:access']);
        const res = await dispatch(DAYS());
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.calls).toEqual([]);
        expect(CLIENT_DENIED_NAMESPACES).toContain('personnel:');
    });
});

describe('self only: the caller\'s own held watches, never another member\'s', () => {
    it('counts the forced caller; no member id the payload carries is read; only the two days travel', async () => {
        const res = await dispatch({
            ...DAYS(), userId: 999, targetUserId: 7, memberId: 7, holderId: 7, holder_id: 7, organizationId: 'org-evil', viewerId: 7,
        });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['awayWatchCount', [ORG, 6, DAYS()]]]);
        expect(JSON.stringify(res.body)).toContain('"count":2');
    });

    it('"could not tell" travels as null, never 0', async () => {
        h.count = null;
        const res = await dispatch(DAYS());
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).toContain('"count":null');
    });
});

describe('the permission and feature gates, as its siblings', () => {
    it('is user:manage:self, as the spell it previews: any signed-in member session; no session is refused, nothing counted', async () => {
        expect(fullPermissionMap[ACTION]).toBe(fullPermissionMap['personnel:set_away']);
        expect(fullPermissionMap[ACTION]).toBe('user:manage:self');
        h.user = member([]);
        expect((await dispatch(DAYS())).statusCode).toBe(200);
        h.calls = [];
        const res = mockRes();
        await services({ method: 'POST', body: { action: ACTION, payload: DAYS() }, headers: {} } as any, res);
        expect(res.statusCode).toBeGreaterThanOrEqual(401);
        expect(res.statusCode).toBeLessThanOrEqual(403);
        expect(h.calls).toEqual([]);
    });

    it('no optional module stands in front of it (personnel: is core), so a switched-off module never stops it', async () => {
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES).some((ns) => ACTION.startsWith(ns))).toBe(false);
        h.modulesOn = false;
        const res = await dispatch(DAYS());
        expect(res.statusCode).toBe(200);
        expect(h.calls).toHaveLength(1);
    });

    it('a locked org refuses it as it refuses the save (not lock-exempt)', async () => {
        expect(isLockExemptAction(ACTION)).toBe(isLockExemptAction('personnel:set_away'));
        h.enforcement = { ...h.enforcement, locked: true, lockedSince: '2026-09-01T00:00:00.000Z' };
        const res = await dispatch(DAYS());
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
        expect(h.calls).toEqual([]);
    });
});

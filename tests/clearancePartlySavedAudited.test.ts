// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The record's clearance save that wrote (a level, or marker additions that could not be taken back off) and then failed
// throws WroteThenFailed (lib/db/users.ts updateUserClearance). Through the REAL api/services.ts dispatcher: its words
// still reach the caller (500, the message), and the console's audit line for the act is still filed (recordConsoleChange,
// as on success); a save that failed with nothing written files no line.
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, throwWith: null as unknown, recorded: [] as unknown[][], owedRan: [] as unknown[], owedAnswer: null as unknown }));
const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: () => anyBuilder(() => ({ data: [], error: null })) },
    isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
    isModuleOn: async () => true,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/auditLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/auditLog')>()),
    consoleAuditBefore: async () => undefined,
    recordConsoleChange: async (...args: unknown[]) => { h.recorded.push(args); },
}));
vi.mock('../api/actions/admin', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/admin')>();
    return {
        adminActions: {
            ...Object.fromEntries(Object.keys(actual.adminActions).map((name) => [name, async () => ({ ok: true })])),
            'admin:update_user_clearance': async () => { throw h.throwWith; },
            'admin:write_owed_clearance': async (payload: unknown) => { h.owedRan.push(payload); return h.owedAnswer; },
        },
    };
});
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
    supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
}));

const services = await import('../api/services');
const { cache } = await import('../lib/cache');
const { WroteThenFailed } = await import('../lib/errors');
const { clearanceMarkersUnsavedWords } = await import('../lib/db/users');

const ORG = 'org-1';
const ACTION = 'admin:update_user_clearance';
const OFFICER = {
    organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u', clearanceLevel: { level: 5 }, limitingMarkers: [],
    id: 8, roleId: 2, role: 'Member', permissions: [services.fullPermissionMap[ACTION], 'admin:access'],
};

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function save() {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action: ACTION, payload: { targetUserId: 9, levelId: 5, markerIds: [8] } }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.user = { ...OFFICER };
    h.recorded = [];
    cache.clear();
    services.perUserActionLimiter._reset();
});

describe('a clearance save that wrote and then failed still files its console line', () => {
    it('WroteThenFailed: the words reach the officer, and the line is filed for this member, signed by the officer', async () => {
        h.throwWith = new WroteThenFailed(clearanceMarkersUnsavedWords(true));
        const res = await save();
        expect(res.statusCode).toBe(500);
        expect(res.body).toMatchObject({ success: false, message: clearanceMarkersUnsavedWords(true) });
        expect(h.recorded).toEqual([[ORG, OFFICER.id, ACTION, expect.objectContaining({ targetUserId: 9 }), {}]]);
    });

    it('a failure with nothing written files no line, and still says its words', async () => {
        h.throwWith = new Error(clearanceMarkersUnsavedWords(false));
        const res = await save();
        expect(res.statusCode).toBe(500);
        expect(res.body).toMatchObject({ success: false, message: clearanceMarkersUnsavedWords(false) });
        expect(h.recorded).toEqual([]);
    });
});

// An owed clearance grant is set from its Action required row (admin:write_owed_clearance, lib/db/users.ts
// writeOwedClearance). Through the real dispatcher: only a holder of admin:user:manage_clearance reaches it (a caseworker who
// decided the vetting does not), the officer is who acts, and the console is handed the act for its line.
describe('the owed grant set from its row', () => {
    const OWED = 'admin:write_owed_clearance';
    async function setOwed() {
        const res = mockRes();
        await services.default({ method: 'POST', body: { action: OWED, payload: { targetUserId: 9, levelId: 5, userId: 77 } }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
        return res;
    }
    beforeEach(() => { h.owedRan = []; h.owedAnswer = { wrote: 'set', changed: 1 }; });

    it('a clearance writer sets it: the handler runs as them, and the console line is filed for the member', async () => {
        const res = await setOwed();
        expect(res.statusCode).not.toBe(403);
        expect(h.owedRan).toEqual([expect.objectContaining({ targetUserId: 9, levelId: 5, userId: OFFICER.id })]);
        // The console's own judge (recordConsoleChange) files no line for a result that changed nothing (`changed: 0`, held).
        expect(h.recorded).toEqual([[ORG, OFFICER.id, OWED, expect.objectContaining({ targetUserId: 9 }), { wrote: 'set', changed: 1 }, undefined]]);
    });

    it('a caseworker without admin:user:manage_clearance is refused before the handler', async () => {
        h.user = { ...OFFICER, permissions: ['hr:recruiter', 'hr:manager', 'hr:view', 'admin:access'] };
        const res = await setOwed();
        expect(res.statusCode).toBe(403);
        expect(h.owedRan).toEqual([]);
    });
});

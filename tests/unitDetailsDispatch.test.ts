import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// `unit:*` through the REAL dispatcher (api/services.ts)
// =============================================================================
// The dispatcher is the code under test; lib/db is mocked at its boundary (the ownership assert and
// the bounds are executed for real in tests/unitDetailsOwnership.test.ts). Pinned here:
//   - `unit:` is Client-denied as a namespace — a Client whose role drifted to user:view:roster
//     or unit:manage:own is refused every unit action above the permission gate.
//   - a unit's LEAD with no unit:manage:own passes the dispatcher's leader bypass and reaches the
//     handler, which is where ownership is decided; a unit:manage:own holder reaches it too;
//   - the handler hands the db the dispatcher-FORCED caller (a crafted userId / organizationId is
//     overwritten) and only the four cosmetic fields;
//   - The lead is read off the UNIT (getUnitLeaderId, in the server's org), not off the
//     caller's own `unit`; a lead who sits in another unit used to get 403; a permission
//     holder never triggers the read; a failed read is not a 403.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    /** unit id → its lead, as getUnitLeaderId reads it (in-org). */
    leaders: new Map<number, number>(),
    leaderReadFails: false,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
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
    getFullOperationDetails: async () => null,
    hasFeature: async () => true,
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    getUnitLeaderId: async (unitId: unknown, organizationId: string) => {
        h.calls.push(['getUnitLeaderId', [unitId, organizationId]]);
        if (h.leaderReadFails) throw new Error("This unit couldn't be checked. Try again.");
        return typeof unitId === 'number' ? (h.leaders.get(unitId) ?? null) : null;
    },
    updateUnitDetails: spy('updateUnitDetails', { id: 5 }),
    assertUnitAccess: spy('assertUnitAccess', undefined),
    getUnitFeed: spy('getUnitFeed', []),
    createUnitPost: spy('createUnitPost', { id: 'p' }),
    deleteUnitPost: spy('deleteUnitPost', undefined),
}));

const services = await import('../api/services');
const handler = services.default;
const { CLIENT_DENIED_NAMESPACES, perUserActionLimiter, fullPermissionMap } = services;

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const LEAD = { id: 7, auth_user_id: 'lead-auth', organizationId: ORG, role: 'Member', permissions: ['user:view:roster'], unit: { id: 5, leaderId: 7 }, tokensValidFrom: null };
const DISPATCHER = { id: 8, auth_user_id: 'disp-auth', organizationId: ORG, role: 'Dispatcher', permissions: ['user:view:roster', 'unit:manage:own'], unit: { id: 3, leaderId: 1 }, tokensValidFrom: null };
const PLAIN = { id: 9, auth_user_id: 'plain-auth', organizationId: ORG, role: 'Member', permissions: ['user:view:roster'], unit: { id: 3, leaderId: 1 }, tokensValidFrom: null };
const DRIFTED_CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: ['user:view:roster', 'unit:manage:own', 'units:view_all'], unit: { id: 5, leaderId: 5 }, tokensValidFrom: null };
/** Leads unit 5 while sitting in unit 3 (whose lead is somebody else). */
const LEAD_ELSEWHERE = { id: 31, auth_user_id: 'lead2-auth', organizationId: ORG, role: 'Member', permissions: ['user:view:roster'], unit: { id: 3, leaderId: 1 }, tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...DISPATCHER };
    h.audits = [];
    h.calls = [];
    h.leaders = new Map([[5, 7], [6, 1]]);
    h.leaderReadFails = false;
    perUserActionLimiter._reset();
});

describe('unit: through the dispatcher', () => {
    it('unit: is a Client-denied namespace, and unit:update_details stays on unit:manage:own', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('unit:');
        expect(fullPermissionMap['unit:update_details']).toBe('unit:manage:own');
    });

    it('a Client whose role drifted to the unit permissions is refused every unit action, and nothing runs', async () => {
        h.user = { ...DRIFTED_CLIENT };
        for (const action of ['unit:update_details', 'unit:get_feed', 'unit:create_post', 'unit:delete_post']) {
            const res = await dispatch(action, { unitId: 5, postId: 'p', content: 'hi', updates: { name: 'X' } });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
    });

    it('a unit\'s LEAD without unit:manage:own reaches the handler (the leader bypass); ownership is decided there', async () => {
        h.user = { ...LEAD };
        const res = await dispatch('unit:update_details', { unitId: 5, updates: { name: 'Renamed' } });
        expect(res.statusCode).toBe(200);
        expect(called('updateUnitDetails')).toEqual([[ORG, 5, { name: 'Renamed', motto: undefined, description: undefined, logoUrl: undefined }, { id: LEAD.id, permissions: LEAD.permissions }]]);
    });

    it('a member with neither the permission nor the lead is refused 403 before the handler', async () => {
        h.user = { ...PLAIN };
        const res = await dispatch('unit:update_details', { unitId: 5, updates: { name: 'X' } });
        expect(res.statusCode).toBe(403);
        expect(called('updateUnitDetails')).toEqual([]);
    });

    it('the caller and the org are the server\'s: a crafted userId / organizationId is overwritten; only four fields go down', async () => {
        const res = await dispatch('unit:update_details', {
            unitId: 5, userId: 999, organizationId: 'org-evil',
            updates: { name: 'N', motto: 'M', description: 'D', logoUrl: 'https://x.test/a.png', leaderId: 999, parentUnitId: 1, isRestricted: false },
        });
        expect(res.statusCode).toBe(200);
        const [[org, unitId, fields, caller]] = called('updateUnitDetails') as Array<[string, number, Record<string, unknown>, { id: number }]>;
        expect(org).toBe(ORG);
        expect(unitId).toBe(5);
        expect(Object.keys(fields).sort()).toEqual(['description', 'logoUrl', 'motto', 'name']);
        expect(caller.id).toBe(DISPATCHER.id);
    });
});

describe('The lead is read off the unit, not off the caller\'s own unit', () => {
    it('a lead who sits in ANOTHER unit reaches the handler (it was 403), with the forced caller', async () => {
        h.user = { ...LEAD_ELSEWHERE };
        h.leaders.set(5, LEAD_ELSEWHERE.id);
        const res = await dispatch('unit:update_details', { unitId: 5, updates: { name: 'Renamed' } });
        expect(res.statusCode).toBe(200);
        expect(called('updateUnitDetails')).toEqual([[ORG, 5, { name: 'Renamed', motto: undefined, description: undefined, logoUrl: undefined }, { id: LEAD_ELSEWHERE.id, permissions: LEAD_ELSEWHERE.permissions }]]);
    });

    it('the same person on a unit somebody else leads is refused 403, and the handler never runs', async () => {
        h.user = { ...LEAD_ELSEWHERE };
        h.leaders.set(5, LEAD_ELSEWHERE.id);
        const res = await dispatch('unit:update_details', { unitId: 6, updates: { name: 'X' } });
        expect(res.statusCode).toBe(403);
        expect(called('updateUnitDetails')).toEqual([]);
    });

    it('the caller\'s own `unit.leaderId` grants nothing: a member of unit 5 whose unit object says they lead it, but the unit does not', async () => {
        h.user = { ...PLAIN, unit: { id: 5, leaderId: PLAIN.id } };
        const res = await dispatch('unit:update_details', { unitId: 5, updates: { name: 'X' } });
        expect(res.statusCode).toBe(403);
        expect(called('updateUnitDetails')).toEqual([]);
    });

    it('the lead is looked up in the SERVER\'s org, never a payload organizationId', async () => {
        h.user = { ...LEAD_ELSEWHERE };
        h.leaders.set(5, LEAD_ELSEWHERE.id);
        await dispatch('unit:update_details', { unitId: 5, organizationId: 'org-evil', updates: { name: 'X' } });
        expect(called('getUnitLeaderId')).toEqual([[5, ORG]]);
    });

    it('a unit:manage:own holder never triggers the lookup', async () => {
        h.user = { ...DISPATCHER };
        const res = await dispatch('unit:update_details', { unitId: 5, updates: { name: 'X' } });
        expect(res.statusCode).toBe(200);
        expect(called('getUnitLeaderId')).toEqual([]);
    });

    it('a failed lookup is not a 403 (the route answers an opaque 500), and the handler never runs', async () => {
        h.user = { ...LEAD_ELSEWHERE };
        h.leaderReadFails = true;
        const res = mockRes();
        const outcome = await handler({ method: 'POST', body: { action: 'unit:update_details', payload: { unitId: 5, updates: { name: 'X' } } }, headers: { cookie: 'myrsi_session=tok' } } as any, res)
            .then(() => 'resolved', (e: unknown) => (e instanceof Error ? e.message : 'rejected'));
        expect(outcome).toBe("This unit couldn't be checked. Try again.");
        expect(res.statusCode).not.toBe(403);
        expect(called('updateUnitDetails')).toEqual([]);
    });
});

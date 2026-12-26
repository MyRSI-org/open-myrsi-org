import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Reading 6 — the two stand-downs through the REAL dispatcher (api/services.ts), lib/db mocked at the barrel
// (tests/dutyActions.test.ts's harness).
//   - the lead's `duty:stand_down` sits on user:toggle_duty (the handler checks the lead: tests/crewLifecycle);
//   - the officer's `duty:stand_down_crew` sits on request:dispatch ALONE: a dispatch desk with no user:toggle_duty
//     reaches it, a member with only user:toggle_duty does not; the actor is the forced caller, never a payload's word;
//     the crew id passes through to the db layer, which asserts it in-org (tests/crewLifecycle, crossOrgFkValidation);
//   - a Client is refused above the gate by the namespace, whatever the role holds;
//   - neither is lock-exempt (only start, top up and end are).
//   - the crew net's count sits on comms:board's permission (lib/db/dutyCrews.ts COMMS_BOARD_PERMISSION).
// The behaviour behind the gate (attributed, told, nobody off duty) is tests/crewLifecycle.test.ts's.
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, audits: [] as any[], calls: [] as Array<{ fn: string; input: any }> }));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    standDownOwnCrew: vi.fn(async (input: any) => { h.calls.push({ fn: 'standDownOwnCrew', input }); return { elementId: input.elementId }; }),
    standDownCrewByOfficer: vi.fn(async (input: any) => { h.calls.push({ fn: 'standDownCrewByOfficer', input }); return { elementId: input.elementId }; }),
    bringOnShift: vi.fn(async (input: any) => { h.calls.push({ fn: 'bringOnShift', input }); return { shiftId: 's-1', endsAt: 'later' }; }),
    taskElement: vi.fn(async (...args: any[]) => { h.calls.push({ fn: 'taskElement', input: args }); return { added: [], moved: false }; }),
}));

const services = await import('../api/services');
const handler = services.default;
const { fullPermissionMap, LOCK_EXEMPT_ACTIONS, CLIENT_DENIED_NAMESPACES, CLIENT_DENIED_ACTIONS } = services;
const { isNeverOfficeGrantable } = await import('../lib/officeGrants');
const { COMMS_BOARD_PERMISSION } = await import('../lib/db/dutyCrews');

const ORG = 'org-1';
const CREW = '0c0c0c0c-0000-4000-8000-000000000001';
const base = { organizationId: ORG, tokensValidFrom: null };
const LEAD = { ...base, id: 6, roleId: 2, role: 'Member', permissions: ['user:toggle_duty'] };
const DESK = { ...base, id: 7, roleId: 3, role: 'Dispatcher', permissions: ['request:dispatch'] };
const CLIENT = { ...base, id: 5, roleId: 1, role: 'Client', permissions: ['request:dispatch', 'user:toggle_duty'] };
const NOBODY = { ...base, id: 9, roleId: 2, role: 'Member', permissions: [] as string[] };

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

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.audits = [];
    h.calls = [];
});

describe('the map', () => {
    it("the lead's stand-down is the member's permission; the officer's is the dispatch desk's, as admin:clear_duty", () => {
        expect(fullPermissionMap['duty:stand_down']).toBe('user:toggle_duty');
        expect(fullPermissionMap['duty:stand_down_crew']).toBe('request:dispatch');
        expect(fullPermissionMap['duty:stand_down_crew']).toBe(fullPermissionMap['admin:clear_duty']);
    });

    it('neither stand-down is lock-exempt, and the namespace is Client-refused', () => {
        expect(LOCK_EXEMPT_ACTIONS).not.toContain('duty:stand_down');
        expect(LOCK_EXEMPT_ACTIONS).not.toContain('duty:stand_down_crew');
        expect(CLIENT_DENIED_NAMESPACES).toContain('duty:');
    });

    it("a crew net's connected count sits on comms:board's own permission", () => {
        expect(COMMS_BOARD_PERMISSION).toBe(fullPermissionMap['comms:board']);
    });
});

describe('the gate, executed', () => {
    it('a dispatch desk with no user:toggle_duty stands any crew down; the actor is the forced caller', async () => {
        h.user = { ...DESK };
        const res = await dispatch('duty:stand_down_crew', { elementId: CREW, actorId: 666, userId: 666 });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([{ fn: 'standDownCrewByOfficer', input: { organizationId: ORG, elementId: CREW, actorId: DESK.id } }]);
    });

    it("a member with only user:toggle_duty cannot use the officer's verb", async () => {
        h.user = { ...LEAD };
        const res = await dispatch('duty:stand_down_crew', { elementId: CREW });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it("the lead's verb needs user:toggle_duty: the desk without it is refused; the member reaches the handler", async () => {
        h.user = { ...DESK };
        expect((await dispatch('duty:stand_down', { elementId: CREW })).statusCode).toBe(403);
        h.user = { ...LEAD };
        expect((await dispatch('duty:stand_down', { elementId: CREW, userId: 666 })).statusCode).toBe(200);
        expect(h.calls).toEqual([{ fn: 'standDownOwnCrew', input: { organizationId: ORG, userId: LEAD.id, elementId: CREW } }]);
    });

    it('a Client is refused both, by the namespace, whatever the role holds', async () => {
        h.user = { ...CLIENT };
        for (const a of ['duty:stand_down_crew', 'duty:stand_down']) expect((await dispatch(a, { elementId: CREW })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('a member with nothing is refused both', async () => {
        h.user = { ...NOBODY };
        for (const a of ['duty:stand_down_crew', 'duty:stand_down']) expect((await dispatch(a, { elementId: CREW })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

// The behaviour behind the gates is tests/dutyBringOn.test.ts's and tests/taskElementWrite.test.ts's.
describe('the bring-on and the tasking, gated', () => {
    const MANAGER = { ...base, id: 11, roleId: 2, role: 'Member', permissions: ['request:manage_responders'] };

    it("the bring-on is the dispatch desk's, never office-granted, not lock-exempt, Client-refused by the namespace", () => {
        expect(fullPermissionMap['duty:bring_on']).toBe('request:dispatch');
        expect(fullPermissionMap['duty:bring_on']).toBe(fullPermissionMap['admin:clear_duty']);
        expect(isNeverOfficeGrantable(fullPermissionMap['duty:bring_on'])).toBe(true);
        expect(LOCK_EXEMPT_ACTIONS).not.toContain('duty:bring_on');
        expect(CLIENT_DENIED_NAMESPACES).toContain('duty:');
    });

    it('a desk with no user:toggle_duty brings a member on: the target passes unforced, the actor is the forced caller', async () => {
        h.user = { ...DESK };
        const res = await dispatch('duty:bring_on', { targetUserId: 8, capability: 'Medical', actorId: 666, userId: 666 });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([{ fn: 'bringOnShift', input: { organizationId: ORG, targetUserId: 8, actorId: DESK.id, capability: 'Medical' } }]);
    });

    it('a member with only user:toggle_duty, a member with nothing and a Client holding everything are refused', async () => {
        for (const u of [LEAD, NOBODY, CLIENT]) {
            h.user = { ...u };
            expect((await dispatch('duty:bring_on', { targetUserId: 8 })).statusCode, u.role).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });

    it('tasking is crew management, named in CLIENT_DENIED_ACTIONS; the lead bypass does not reach it', async () => {
        expect(fullPermissionMap['request:task_element']).toBe('request:manage_responders');
        expect(fullPermissionMap['request:task_element']).toBe(fullPermissionMap['request:add_responder']);
        expect(CLIENT_DENIED_ACTIONS.has('request:task_element')).toBe(true);
        h.user = { ...CLIENT, permissions: [...CLIENT.permissions, 'request:manage_responders'] };
        expect((await dispatch('request:task_element', { requestId: 'SR-AAAAAA', elementId: CREW })).statusCode).toBe(403);
        h.user = { ...LEAD };
        expect((await dispatch('request:task_element', { requestId: 'SR-AAAAAA', elementId: CREW })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = { ...MANAGER };
        expect((await dispatch('request:task_element', { requestId: 'SR-AAAAAA', elementId: CREW, userId: 666 })).statusCode).toBe(200);
        expect(h.calls.map((c) => c.fn)).toEqual(['taskElement']);
        expect((h.calls[0].input as any[]).slice(0, 4)).toEqual(['SR-AAAAAA', CREW, MANAGER.id, ORG]);
    });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OPERATOR_UID, ORG, OTHER_ORG, OWNER_DISCORD_ID, jwtClaiming, mockRes, storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The maintenance pause on the dispatcher
// =============================================================================
// The real api/services.ts handler and the real passesMaintenance over a lib/db mock; every assertion is on the status and
// body the dispatcher produces and on whether the handler ran. GET reads untouched: tests/queryAuthGate.test.ts ("the pause
// leaves reads alone"), whose harness holds the read path.
//
// Mutation-proved: the gate given its own copied exemption list (the new-lock-exemption case goes red); the gate removed
// (every refusal goes red); the pass check removed from it (the owner and operator cases go red).

const h = vi.hoisted(() => {
    const state = {
        settings: {} as Record<string, unknown>,
        ctx: null as any,
        decoded: { userId: 5 } as any,
        user: null as any,
        memberReadFails: false,
        memberReadHangs: false,
        locked: false,
        audits: [] as any[],
        ran: [] as string[],
    };
    return state;
});

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async (token: string) => ({ data: { user: token === 'bad' ? null : { id: OPERATOR_UID } }, error: token === 'bad' ? { message: 'no' } : null }) } },
    getPlatformSettings: async () => h.settings,
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    liveMemberRoleId: async () => {
        if (h.memberReadFails) throw new Error('users unreadable');
        if (h.memberReadHangs) await new Promise(() => undefined);
        return h.user?.roleId ?? null;
    },
    resolveActingUser: async (u: any) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: h.locked, lockedSince: h.locked ? '2026-11-01T00:00:00.000Z' : null, memberCount: 10, memberLimit: 20, graceUntil: null }),
}));

vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 4 }));

const ranAs = (name: string) => async () => { h.ran.push(name); return { ok: true }; };
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:create': ranAs('request:create') } }));
vi.mock('../api/actions/user', () => ({
    userActions: { 'user:logout': ranAs('user:logout'), 'user:heartbeat': ranAs('user:heartbeat'), 'user:sync_roles': ranAs('user:sync_roles'), 'user:update_preferences': ranAs('user:update_preferences') },
}));
vi.mock('../api/actions/duty', () => ({
    dutyActions: { 'duty:start': ranAs('duty:start'), 'duty:top_up': ranAs('duty:top_up'), 'duty:end': ranAs('duty:end') },
}));
vi.mock('../api/actions/eam', () => ({
    eamActions: {
        'broadcast:eam': ranAs('broadcast:eam'), 'broadcast:eam_reach': ranAs('broadcast:eam_reach'), 'broadcast:eam_stand_down': ranAs('broadcast:eam_stand_down'),
        'broadcast:eam_ack': ranAs('broadcast:eam_ack'), 'broadcast:eam_receipt': ranAs('broadcast:eam_receipt'),
    },
}));
vi.mock('../api/actions/admin', () => ({ adminActions: { 'admin:bulk_demote_to_client': ranAs('admin:bulk_demote_to_client'), 'admin:update_user': ranAs('admin:update_user') } }));
vi.mock('../api/actions/personnel', () => ({ personnelActions: { 'personnel:record_departure': ranAs('personnel:record_departure') } }));
// The plain operation reads, which the pause leaves working as it leaves every GET read.
vi.mock('../api/actions/operations', () => ({
    operationActions: {
        'operation:get_details': ranAs('operation:get_details'), 'operation:get_alert': ranAs('operation:get_alert'),
        'operation:get_participant_ships': ranAs('operation:get_participant_ships'), 'operation:get_awards': ranAs('operation:get_awards'),
        'operation:update': ranAs('operation:update'),
    },
}));
vi.mock('../api/actions/auth', () => ({
    authActions: { 'auth:refresh_session': ranAs('auth:refresh_session'), 'org:claim': ranAs('org:claim'), 'radio:auth': ranAs('radio:auth'), 'radio:op_auth': ranAs('radio:op_auth') },
}));
// The voice dock's own actions. The lease and its end are presence; the rest are not.
vi.mock('../api/actions/voice', () => ({
    voiceActions: {
        'radio:lease': ranAs('radio:lease'), 'radio:lease_end': ranAs('radio:lease_end'),
        'radio:set_listen': ranAs('radio:set_listen'), 'radio:answer_move': ranAs('radio:answer_move'),
    },
}));

const services = await import('../api/services');
const handler = services.default;
const { LOCK_EXEMPT_ACTIONS, LOCK_REFUSED_ACTIONS, fullPermissionMap, isLockExemptAction } = services;

const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
/** Every permission the fixture actions ask for, so a pass here is the pause's answer and not a 403 from the map. */
const ALL_PERMS = [...new Set(Object.values(fullPermissionMap))];
const MEMBER = { id: 5, organizationId: ORG, roleId: 2, permissions: ALL_PERMS, role: 'Member', tokensValidFrom: null, discordId: '222222222222222222' };

const request = (action: string, token = 'tok') =>
    ({ method: 'POST', body: { action, payload: {} }, headers: { cookie: `myrsi_session=${token}` } } as any);
async function dispatch(action: string, token?: string) {
    const res = mockRes();
    await handler(request(action, token), res);
    return res;
}

beforeEach(() => {
    h.settings = { maintenance_window: storedWindow('paused') };
    h.ctx = { ...TENANT };
    h.decoded = { userId: 5 };
    h.user = { ...MEMBER };
    h.memberReadFails = false;
    h.memberReadHangs = false;
    h.locked = false;
    h.audits = [];
    h.ran = [];
    process.env.ADMIN_UID = OPERATOR_UID;
    process.env.ADMIN_DISCORD_ID = OWNER_DISCORD_ID;
});
afterEach(() => { delete process.env.ADMIN_UID; delete process.env.ADMIN_DISCORD_ID; });

describe('the pause refuses saves in words', () => {
    it('a save: 403 PLATFORM_PAUSED, the plan\'s sentence, the public window, and the handler never runs', async () => {
        const res = await dispatch('request:create');
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({ success: false, code: 'PLATFORM_PAUSED' });
        expect(res.body.message).toMatch(/^Saving is paused for maintenance until \d\d:\d\d UTC\. Nothing was saved\.$/);
        expect(res.body.window).toMatchObject({ phase: 'paused', title: 'Moving the database', stillWorks: 'Nothing else changes.' });
        expect(JSON.stringify(res.body)).not.toContain(OPERATOR_UID);
        expect(JSON.stringify(res.body)).not.toContain(OWNER_DISCORD_ID);
        expect(h.ran).toEqual([]);
    });

    it('is not a security denial: no audit record, the member did nothing wrong', async () => {
        await dispatch('request:create');
        expect(h.audits).toEqual([]);
    });

    it('every action the plan lock refuses, the pause refuses, and none of them runs', async () => {
        const refused = Object.keys(fullPermissionMap).filter((a) => !isLockExemptAction(a));
        expect(refused.length).toBeGreaterThan(100);
        let id = 1000;
        for (const action of refused) {
            // Each its own member: the per-user limiter is not what is being asked about.
            id += 1;
            h.decoded = { userId: id };
            h.user = { ...MEMBER, id };
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.code, action).toBe('PLATFORM_PAUSED');
        }
        expect(h.ran).toEqual([]);
    });

    it('it follows the clock: a paused_at mark pauses early, and an announced window refuses nothing', async () => {
        h.settings = { maintenance_window: storedWindow('announced') };
        expect((await dispatch('request:create')).statusCode).toBe(200);
        h.settings = { maintenance_window: storedWindow('announced', { paused_at: new Date().toISOString() }) };
        expect((await dispatch('request:create')).body.code).toBe('PLATFORM_PAUSED');
    });

    it('a tenants-only window pauses the same: this dispatcher is tenant surface', async () => {
        h.settings = { maintenance_window: storedWindow('paused', { scope: 'tenants_only' }) };
        expect((await dispatch('request:create')).body.code).toBe('PLATFORM_PAUSED');
    });
});

describe('what the pause leaves working: the lock\'s own list', () => {
    const EAM = ['broadcast:eam', 'broadcast:eam_reach', 'broadcast:eam_stand_down', 'broadcast:eam_ack', 'broadcast:eam_receipt'];
    const DUTY = ['duty:start', 'duty:top_up', 'duty:end'];

    it.each(EAM)('the emergency message: %s runs', async (action) => {
        const res = await dispatch(action);
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual([action]);
    });

    it.each(DUTY)('a member\'s own duty: %s runs', async (action) => {
        const res = await dispatch(action);
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual([action]);
    });

    it.each(['auth:refresh_session', 'user:logout', 'user:heartbeat', 'user:update_preferences'])('sign-in and self-service: %s runs', async (action) => {
        const res = await dispatch(action);
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual([action]);
    });

    it.each(['admin:bulk_demote_to_client', 'personnel:record_departure'])('the two cap tools ride the same list: %s runs', async (action) => {
        const res = await dispatch(action);
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual([action]);
    });

    it('user:sync_roles is refused: the lock refuses it inside the prefix, so the pause does', async () => {
        expect(LOCK_REFUSED_ACTIONS).toContain('user:sync_roles');
        const res = await dispatch('user:sync_roles');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual([]);
    });

    it('The plain operation reads run through the pause; a write on the operation does not', async () => {
        const reads = ['operation:get_details', 'operation:get_alert', 'operation:get_participant_ships', 'operation:get_awards'];
        for (const action of reads) expect((await dispatch(action)).statusCode, action).toBe(200);
        expect(h.ran).toEqual(reads);
        expect((await dispatch('operation:update')).body.code).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual(reads);
    });

    it('the voice dock\'s lease renews through the pause and the lock; a new net and the other voice saves do not', async () => {
        // Presence, like the heartbeat: refused, every dock on voice would say it could not tell dispatch which nets it is on.
        // Each its own member: the limiter is not the question.
        let id = 7000;
        const as = async (action: string) => { id += 1; h.decoded = { userId: id }; h.user = { ...MEMBER, id }; return dispatch(action); };
        const PRESENCE = ['radio:lease', 'radio:lease_end'];
        const NOT = ['radio:auth', 'radio:op_auth', 'radio:set_listen', 'radio:answer_move'];
        for (const action of PRESENCE) expect((await as(action)).statusCode, action).toBe(200);
        expect(h.ran).toEqual(PRESENCE);
        for (const action of NOT) expect((await as(action)).body.code, action).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual(PRESENCE);
        // The plan lock answers alike: the pause is its gate, so one list.
        h.settings = {};
        h.locked = true;
        h.ran = [];
        for (const action of PRESENCE) expect((await as(action)).statusCode, action).toBe(200);
        expect(h.ran).toEqual(PRESENCE);
        for (const action of NOT) expect((await as(action)).body.code, action).toBe('ORG_LOCKED');
        expect(h.ran).toEqual(PRESENCE);
    });

    it('reused, never copied: an exemption added to the lock is honoured by the pause, with no edit here', async () => {
        expect((await dispatch('request:create')).body.code).toBe('PLATFORM_PAUSED');
        const list = LOCK_EXEMPT_ACTIONS as string[];
        list.push('request:create');
        try {
            const res = await dispatch('request:create');
            expect(res.statusCode).toBe(200);
            expect(h.ran).toEqual(['request:create']);
        } finally {
            list.pop();
        }
    });
});

describe('who passes the pause: the Admin role, and nobody else', () => {
    it('a member on another role is held, whatever their Discord id', async () => {
        h.user = { ...MEMBER, discordId: OWNER_DISCORD_ID };
        expect((await dispatch('request:create')).body.code).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual([]);
    });

    it('the Admin role saves', async () => {
        for (const organizationId of [ORG, OTHER_ORG]) {
            h.ran = [];
            h.user = { ...MEMBER, organizationId, roleId: 4 };
            h.ctx = { ...TENANT, organizationId };
            const res = await dispatch('request:create');
            expect(res.statusCode, organizationId).toBe(200);
            expect(h.ran, organizationId).toEqual(['request:create']);
        }
    });



    it('a read that never answers holds the owner, at the bound', async () => {
        h.user = { ...MEMBER, roleId: 4 };
        h.memberReadHangs = true;
        vi.useFakeTimers();
        const res = mockRes();
        const answered = handler(request('request:create'), res);
        await vi.advanceTimersByTimeAsync(2_000);
        await answered;
        vi.useRealTimers();
        expect(res.body.code).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual([]);
    });

    it('a failed member read holds the owner', async () => {
        h.user = { ...MEMBER, roleId: 4 };
        h.memberReadFails = true;
        expect((await dispatch('request:create')).body.code).toBe('PLATFORM_PAUSED');
        expect(h.ran).toEqual([]);
    });

    it("the operator's portal token is no member session here (he saves on /api/portal): 401, nothing runs", async () => {
        h.decoded = null;
        const res = await dispatch('request:create', jwtClaiming(OPERATOR_UID));
        expect(res.statusCode).toBe(401);
        expect(h.ran).toEqual([]);
    });
});

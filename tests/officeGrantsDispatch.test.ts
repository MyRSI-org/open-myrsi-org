// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// =============================================================================
// 1. The acting member is resolved ONCE per request by the REAL resolver (lib/db/officeGrants.ts, over a row store):
//    a live seat in an office that names a released permission opens that permission's gate; the switch off, a Client
//    or a denylisted name opens nothing.
// 2. The org's office grant policy: both actions and the subset sit on admin:config:roles (never office-grantable) and
//    are refused to a Client by the system Client ROLE ID whatever the role was given; the dispatcher forces the org and
//    the actor.

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as unknown as Record<string, unknown> | null,
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => (h.user ? { userId: h.user.id } : null), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/intelAiRead', () => ({ generateAiRead: async (...args: unknown[]) => { h.calls.push(['generateAiRead', args]); return { generatedAt: 'T', model: 'm' }; } }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: MEMBER_ROLE, name: 'Member' } }),
    };
});
vi.mock('../lib/db', async () => {
    const officeGrants = await import('../lib/db/officeGrants');
    const spy = (name: string, result: unknown = { ok: true }) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
    return {
        // The system Client ROLE ID check, as the real one decides it.
        isClientCaller: async (_o: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        // THE REAL resolver, over the row store below.
        resolveActingUser: officeGrants.resolveActingUser,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        hasFeature: async () => true,
        isGovernmentEnabled: async () => true,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        searchIntelReports: spy('searchIntelReports', { stats: true }),
        updateOfficeGrantPolicy: spy('updateOfficeGrantPolicy', { grantsEnabled: true, released: [], baseVersion: 'ogp1:x' }),
        previewOfficeGrantPolicy: spy('previewOfficeGrantPolicy', { members: [] }),
        getOfficeGrantPolicy: spy('getOfficeGrantPolicy', { grantsEnabled: false, released: [], baseVersion: 'ogp1:none' }),
        // The three office writers (the delegation rule reads the actor they are handed).
        createGovernmentPosition: spy('createGovernmentPosition', null),
        updateGovernmentPosition: spy('updateGovernmentPosition', null),
        appointPositionHolder: spy('appointPositionHolder', null),
        // The election writers read the dispatcher's actor (its ROLE id at certify, gov:admin for the window).
        certifyElection: spy('certifyElection', null),
        advanceElection: spy('advanceElection', null),
        updateElection: spy('updateElection', null),
    };
});

const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;

const services = await import('../api/services');
const dispatcher = services.default;
const { fullPermissionMap, CLIENT_DENIED_ACTIONS, perUserActionLimiter } = services;
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { toUser } = await import('../lib/db/mappers');

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const EVIL_ORG = 'bbbbbbbb-0000-4000-8000-00000000000b';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };

/** The caller as the request's read hands them over (the REAL toUser, role grants embedded). */
function caller(roleId: number, grants: string[]) {
    return {
        ...toUser({
            id: 42, organization_id: ORG, role_id: roleId, name: 'Nova', discord_id: '99', created_at: '2026-01-01T00:00:00Z',
            role: { id: roleId, name: 'r', description: null, role_permissions: grants.map((name) => ({ permission: { name } })) },
        } as unknown as Parameters<typeof toUser>[0]),
        auth_user_id: 'member-auth',
    } as unknown as Record<string, unknown>;
}

function seedDb(policy: Row | null, granted: string[] = ['intel:view']) {
    h.db = makeOfficeGrantsDb({
        office_grant_policy: policy ? [policy] : [],
        government_positions: [{ id: 10, organization_id: ORG, name: 'Spymaster', archived_at: null, permissions_granted: granted }],
        government_position_holders: [{ id: 100, organization_id: ORG, position_id: 10, user_id: 42, ended_at: null, term_ends_at: null }],
    });
}
const ON = (released: string[] = ['intel:view']): Row => ({ organization_id: ORG, grants_enabled: true, released, updated_at: '2026-10-01T00:00:00+00:00' });

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined; headers: Record<string, unknown> } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    res.cookie = () => res;
    res.clearCookie = () => res;
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await dispatcher({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
async function read(subset: string) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, a]) => a);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.calls = [];
    seedDb(ON());
    h.user = caller(MEMBER_ROLE, ['gov:view']);
    perUserActionLimiter._reset();
});

describe('the gate reads the acting member as resolved, once, from the live seat', () => {
    it('a live seat in an office naming a released permission opens its gate', async () => {
        const res = await dispatch('intel:search');
        expect(res.statusCode).toBe(200);
        expect(called('searchIntelReports')).toHaveLength(1);
        // One policy read for the request: the switch is read once, uncached.
        expect(h.db.reads('office_grant_policy')).toHaveLength(1);
    });

    it('the switch off: the same member is refused at the gate', async () => {
        seedDb(null);
        expect((await dispatch('intel:search')).statusCode).toBe(403);
        seedDb({ ...ON(), grants_enabled: false });
        expect((await dispatch('intel:search')).statusCode).toBe(403);
        expect(called('searchIntelReports')).toEqual([]);
    });

    it('a name the org did not release opens nothing', async () => {
        seedDb(ON(['fleet:manage']));
        expect((await dispatch('intel:search')).statusCode).toBe(403);
    });

    it('a member on the system Client ROLE ID is granted nothing by the seat', async () => {
        h.user = caller(CLIENT_ROLE, ['gov:view']);
        expect((await dispatch('intel:search')).statusCode).toBe(403);
    });

    it('an office can never open admin:config:roles, even if a row released it (the store has no CHECK)', async () => {
        seedDb(ON(['admin:config:roles']), ['admin:config:roles']);
        const res = await dispatch('admin:update_office_grant_policy', { grantsEnabled: true, released: [], baseVersion: 'ogp1:none' });
        expect(res.statusCode).toBe(403);
        expect(called('updateOfficeGrantPolicy')).toEqual([]);
    });

    it('a policy read that fails is role grants only: the member is refused, never a 500', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        expect((await dispatch('intel:search')).statusCode).toBe(403);
    });
});

describe('the policy actions: admin:config:roles, never a Client, the org and the actor forced', () => {
    it('both are mapped to admin:config:roles and both are refused to a Client by name', () => {
        for (const a of ['admin:update_office_grant_policy', 'admin:preview_office_grant_policy']) {
            expect(fullPermissionMap[a], a).toBe('admin:config:roles');
            expect(CLIENT_DENIED_ACTIONS.has(a), a).toBe(true);
        }
    });

    it('a roles owner writes, with the org and the actor the server decided', async () => {
        h.user = caller(MEMBER_ROLE, ['admin:config:roles']);
        const res = await dispatch('admin:update_office_grant_policy', {
            grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none', organizationId: EVIL_ORG, userId: 999,
        });
        expect(res.statusCode).toBe(200);
        const [[input]] = called('updateOfficeGrantPolicy') as Array<[Record<string, unknown>]>;
        expect(input.organizationId).toBe(ORG);
        expect((input.actor as { id: number }).id).toBe(42);
        expect(input).toMatchObject({ grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none' });
    });

    it('a Dispatcher (admin:access, admin:config:notices) is refused, nothing written', async () => {
        h.user = caller(MEMBER_ROLE, ['admin:access', 'admin:config:notices', 'admin:user:update_role']);
        for (const a of ['admin:update_office_grant_policy', 'admin:preview_office_grant_policy']) {
            const res = await dispatch(a, { grantsEnabled: true, released: [] });
            expect(res.statusCode, a).toBe(403);
            expect(res.body?.message).toBe('Insufficient permissions');
        }
        expect(called('updateOfficeGrantPolicy')).toEqual([]);
        expect(called('previewOfficeGrantPolicy')).toEqual([]);
    });

    it('a Client whose role drifted into admin:config:roles is refused by the Client ROLE ID', async () => {
        h.user = caller(CLIENT_ROLE, ['admin:config:roles']);
        for (const a of ['admin:update_office_grant_policy', 'admin:preview_office_grant_policy']) {
            const res = await dispatch(a, { grantsEnabled: true, released: [] });
            expect(res.statusCode, a).toBe(403);
            expect(res.body?.message).toBe('This area is not available to clients.');
        }
        expect(called('updateOfficeGrantPolicy')).toEqual([]);
    });

    it('the preview reaches its reader with the org forced', async () => {
        h.user = caller(MEMBER_ROLE, ['admin:config:roles']);
        const res = await dispatch('admin:preview_office_grant_policy', { grantsEnabled: true, released: ['intel:view'], organizationId: EVIL_ORG });
        expect(res.statusCode).toBe(200);
        const [[input]] = called('previewOfficeGrantPolicy') as Array<[Record<string, unknown>]>;
        expect(input.organizationId).toBe(ORG);
    });
});

describe('the subset office_grant_policy', () => {
    it('is on admin:config:roles and Client-denied', () => {
        expect(SUBSET_REQUIRED_PERMISSION.office_grant_policy).toBe('admin:config:roles');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('office_grant_policy');
    });

    it('answers the roles owner, the org forced', async () => {
        h.user = caller(MEMBER_ROLE, ['admin:config:roles']);
        const res = await read('office_grant_policy');
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ grantsEnabled: false, released: [], baseVersion: 'ogp1:none' });
        expect(called('getOfficeGrantPolicy')).toEqual([[ORG]]);
    });

    it('refuses everyone else, and a Client by the Client ROLE ID', async () => {
        h.user = caller(MEMBER_ROLE, ['admin:access']);
        expect((await read('office_grant_policy')).statusCode).toBe(403);
        h.user = caller(CLIENT_ROLE, ['admin:config:roles']);
        const res = await read('office_grant_policy');
        expect(res.statusCode).toBe(403);
        expect(res.body?.message).toBe('This area is not available to clients.');
        expect(called('getOfficeGrantPolicy')).toEqual([]);
    });
});

describe('a handler reads the caller as the gate did', () => {
    it('intel:generate_summary writes the AI read as the office-granted intel:manage holder the gate saw', async () => {
        seedDb(ON(['intel:manage']), ['intel:manage']);
        h.user = caller(MEMBER_ROLE, ['gov:view']);
        const res = await dispatch('intel:generate_summary', { subjectId: '5ab1ec70-0000-4000-8000-000000000001' });
        expect(res.statusCode).toBe(200);
        const [args] = called('generateAiRead');
        // The actor the writer reads as holds the office's intel:manage, as the gate saw (the feed itself is at their own
        // clearance: tests/intelAiRead.test.ts).
        expect((args[1] as { permissions?: string[] }).permissions).toContain('intel:manage');
        expect(args[2]).toEqual({ subjectId: '5ab1ec70-0000-4000-8000-000000000001' });
        // Resolved once for the request: the handler took the dispatcher's object, never a second, role-only read.
        expect(h.db.reads('office_grant_policy')).toHaveLength(1);
    });

    it('the read handlers (search) get the same resolved caller', async () => {
        const res = await dispatch('intel:search');
        expect(res.statusCode).toBe(200);
        const [args] = called('searchIntelReports');
        // intel:hub_stats is retired; intel:search reads its viewer as the fourth argument.
        expect((args[3] as { permissions?: string[] }).permissions).toContain('intel:view');
    });
});

describe('the per-user throttle and the tenant check come BEFORE the office grants are resolved', () => {
    it('a request the per-user limiter refuses reads nothing: 429, no policy, switch or seat read', async () => {
        for (let i = 0; i < 150; i++) perUserActionLimiter.check('u:42');
        const res = await dispatch('intel:search');
        expect(res.statusCode).toBe(429);
        expect(h.db.calls).toEqual([]);
        expect(called('searchIntelReports')).toEqual([]);
    });

    it('a caller from another org on this tenant is refused 403 with no office read', async () => {
        h.user = { ...caller(MEMBER_ROLE, ['gov:view']), organizationId: EVIL_ORG };
        const res = await dispatch('intel:search');
        expect(res.statusCode).toBe(403);
        expect(h.db.calls).toEqual([]);
    });

    it('an admitted request still resolves exactly once (the control)', async () => {
        const res = await dispatch('intel:search');
        expect(res.statusCode).toBe(200);
        expect(h.db.reads('office_grant_policy')).toHaveLength(1);
    });
});

describe("the office writers are handed the dispatcher's actor (its ROLE id is the delegation rule's)", () => {
    beforeEach(() => { h.user = caller(MEMBER_ROLE, ['gov:admin', 'gov:manage', 'gov:view']); });
    const actorOf = (args: unknown[] | undefined, at: number) => args?.[at] as { id?: number; roleId?: number } | undefined;

    it('gov:create_position, gov:update_position and gov:appoint_holder pass the caller, never a client-sent one', async () => {
        const forged = { id: 1, roleId: 999, permissions: ['admin:config:roles'] };
        expect((await dispatch('gov:create_position', { positionData: { name: 'X', permissionsGranted: ['intel:view'] }, user: forged })).statusCode).toBe(200);
        expect((await dispatch('gov:update_position', { positionId: 10, updates: { permissionsGranted: [] }, user: forged })).statusCode).toBe(200);
        expect((await dispatch('gov:appoint_holder', { positionId: 10, targetUserId: 43, user: forged })).statusCode).toBe(200);
        const [create] = called('createGovernmentPosition');
        const [update] = called('updateGovernmentPosition');
        const [appoint] = called('appointPositionHolder');
        for (const actor of [actorOf(create, 2), actorOf(update, 3), actorOf(appoint, 2)]) {
            expect(actor).toMatchObject({ id: 42, roleId: MEMBER_ROLE });
        }
    });

    it('gov:certify_results, gov:advance_election and gov:update_election pass the caller, never a client-sent one', async () => {
        h.user = caller(MEMBER_ROLE, ['gov:admin', 'gov:manage', 'gov:view', 'gov:electoral_officer']);
        const forged = { id: 1, roleId: 999, permissions: ['gov:admin'] };
        expect((await dispatch('gov:certify_results', { electionId: 5, user: forged })).statusCode).toBe(200);
        expect((await dispatch('gov:advance_election', { electionId: 5, user: forged })).statusCode).toBe(200);
        expect((await dispatch('gov:update_election', { electionId: 5, updates: { title: 'x' }, user: forged })).statusCode).toBe(200);
        const [certify] = called('certifyElection');
        const [advance] = called('advanceElection');
        const [update] = called('updateElection');
        for (const actor of [actorOf(certify, 3), actorOf(advance, 3), actorOf(update, 4)]) {
            expect(actor).toMatchObject({ id: 42, roleId: MEMBER_ROLE });
        }
    });

    it('gov:update_position hands the writer the named list the editor loaded (its compare-and-set base)', async () => {
        expect((await dispatch('gov:update_position', { positionId: 10, updates: { permissionsGranted: [] }, baseNamed: ['intel:view'] })).statusCode).toBe(200);
        const [update] = called('updateGovernmentPosition');
        expect(update?.[4]).toEqual({ baseNamed: ['intel:view'] });
    });
});

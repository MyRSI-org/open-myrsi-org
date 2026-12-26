import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Client belt over Government: refused by the Client ROLE ID, whatever the role holds
// =============================================================================
// The belt.
//   - the dispatcher refuses the whole `gov:` namespace to a Client (CLIENT_DENIED_NAMESPACES), above the permission
//     gate, so no handler runs whatever the Client was given;
//   - the read path refuses the `government` subset (SUBSET_DENIED_TO_CLIENTS);
//   - the upload endpoint refuses the constitution's and a bill's uploads (it imports the same registry);
//   - the electorate and the quorum leave Clients out by the same role id (tests/electionAdvanceAndQuorum).

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, audits: [] as any[], ran: [] as string[] }));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    // The real isClientCaller keys on the system Client ROLE ID (tests/clientRoleLock.test.ts); here the role stands in.
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    // Government is ON: the switch is not what keeps a Client out.
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));
// Every real government action replaced by a spy of the same name, so the belt is proven only if NONE runs.
vi.mock('../api/actions/government', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/government')>();
    const spied: Record<string, unknown> = {};
    for (const name of Object.keys(actual.governmentActions)) spied[name] = async () => { h.ran.push(name); return { ok: true }; };
    return { governmentActions: spied };
});

const handler = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES } = await import('../api/services');
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { FEATURE_NAMESPACE } = await import('../api/orgUploadPerms');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const GOV_ACTIONS = Object.keys(fullPermissionMap).filter((a) => a.startsWith('gov:'));
const EVERY_GOV_PERM = [...new Set(GOV_ACTIONS.map((a) => fullPermissionMap[a]))];
// A Client role that DRIFTED into every permission the government actions sit on.
const DRIFTED_CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: EVERY_GOV_PERM, tokensValidFrom: null };
const MEMBER = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ['gov:view', 'gov:participate'], tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload: {} }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => { h.ctx = { ...TENANT }; h.user = { ...DRIFTED_CLIENT }; h.audits = []; h.ran = []; });

describe('the dispatcher refuses a Client the whole gov: namespace', () => {
    it('has the government actions to test (vacuity)', () => {
        expect(GOV_ACTIONS.length).toBeGreaterThan(45);
        expect(CLIENT_DENIED_NAMESPACES).toContain('gov:');
    });

    it('403s every gov:* action for a Client whose role holds every permission they sit on, and none runs', async () => {
        for (const action of GOV_ACTIONS) {
            const res = await dispatch(action);
            expect(res.statusCode, `${action} must be refused for a Client`).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.ran).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toHaveLength(GOV_ACTIONS.length);
    });

    it('the belt does not catch a Member: a gov:view action runs, the seat decides inside', async () => {
        h.user = { ...MEMBER };
        for (const action of ['gov:propose_legislation', 'gov:cast_legislation_vote', 'gov:create_order', 'gov:create_motion', 'gov:create_election']) {
            expect((await dispatch(action)).statusCode, action).toBe(200);
        }
        expect(h.ran).toEqual(['gov:propose_legislation', 'gov:cast_legislation_vote', 'gov:create_order', 'gov:create_motion', 'gov:create_election']);
    });

    it('a Member without the officer permission is refused the officer\'s acts at the gate', async () => {
        h.user = { ...MEMBER };
        for (const action of ['gov:advance_election', 'gov:certify_results', 'gov:void_election', 'gov:cancel_election', 'gov:update_election']) {
            expect((await dispatch(action)).statusCode, action).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });
});

describe('the read and upload halves', () => {
    it('the government subset is refused to a Client on the read path, beside its gov:view gate', () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('government');
        expect(SUBSET_REQUIRED_PERMISSION.government).toBe('gov:view');
    });

    it('the government and legislation uploads ride the gov: namespace the dispatcher refuses', () => {
        expect(FEATURE_NAMESPACE.government).toBe('gov:');
        expect(FEATURE_NAMESPACE.legislation).toBe('gov:');
    });
});

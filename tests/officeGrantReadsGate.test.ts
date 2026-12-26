// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The three new reads, behind their gates (behaviour through the REAL router and dispatcher, never the map's text)
// =============================================================================
//   - subset gov_office_grants (the office editor's list): gov:admin, never a Client (by the system Client ROLE ID, whatever
//     the role holds), never while Government is off; admin:config:roles alone does not read it;
//   - subset member_office_grants?id= (one member's office grants): admin:config:roles, never a Client, gov:admin alone does
//     not read it; a malformed id is a 400 and a subject that is not here ONE 404;
//   - action gov:preview_office_grants: gov:admin, never a Client, never while Government is off, and the reader gets the
//     dispatcher's forced caller (id and ROLE id) and the resolved org, never the payload's.
// Each refusal is proven by NOTHING being read.

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as null | { id: number; auth_user_id: string; organizationId: string; role: string; roleId: number; permissions: string[]; tokensValidFrom: null },
    govOn: true,
    editorReads: [] as unknown[][],
    memberReads: [] as unknown[][],
    previews: [] as unknown[],
    memberAnswer: { userId: 41, grantsEnabled: true, governmentOn: true, grants: [] } as unknown,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    // The harness's stand-in for the system Client ROLE ID check (the real one: tests/clientRoleLock.test.ts).
    isClientCaller: async (_o: unknown, u: { role?: string } | null) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: unknown) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => h.govOn,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
}));
vi.mock('../lib/db/officeGrantReads', () => ({
    readOfficeGrantsEditor: async (...args: unknown[]) => { h.editorReads.push(args); return { grantsEnabled: true, governmentOn: true, released: [], branches: [], unbranched: [], labels: {}, saturated: false }; },
    readMemberOfficeGrants: async (...args: unknown[]) => { h.memberReads.push(args); return h.memberAnswer; },
    previewOfficeGrantChange: async (input: unknown) => { h.previews.push(input); return { officeId: 10, live: true, seated: 0, members: [], saturated: false }; },
}));

const query = (await import('../api/query')).default;
const services = (await import('../api/services')).default;

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const person = (role: string, permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role, roleId: role === 'Client' ? 1 : 5, permissions, tokensValidFrom: null });

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(subset: string, extra: Record<string, string> = {}) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset, ...extra }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: { message?: string } };
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: { message?: string } };
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = person('Admin', ['gov:view', 'gov:admin', 'admin:config:roles']);
    h.govOn = true;
    h.editorReads = [];
    h.memberReads = [];
    h.previews = [];
    h.memberAnswer = { userId: 41, grantsEnabled: true, governmentOn: true, grants: [] };
});

describe('gov_office_grants (the office editor’s list)', () => {
    it('gov:admin reads it, for this org', async () => {
        expect((await read('gov_office_grants')).statusCode).toBe(200);
        expect(h.editorReads).toEqual([[ORG]]);
    });

    it('a Client holding gov:admin is refused, nothing read', async () => {
        h.user = person('Client', ['gov:view', 'gov:admin']);
        expect((await read('gov_office_grants')).statusCode).toBe(403);
        expect(h.editorReads).toEqual([]);
    });

    it('admin:config:roles alone, or a Government manager, is refused', async () => {
        for (const perms of [['admin:config:roles'], ['gov:view', 'gov:manage', 'gov:electoral_officer']]) {
            h.user = person('Member', perms);
            expect((await read('gov_office_grants')).statusCode, perms.join(',')).toBe(403);
        }
        expect(h.editorReads).toEqual([]);
    });

    it('with Government off it is refused, gov:admin or not', async () => {
        h.govOn = false;
        expect((await read('gov_office_grants')).statusCode).toBe(403);
        expect(h.editorReads).toEqual([]);
    });
});

describe('member_office_grants (one member’s office grants)', () => {
    it('admin:config:roles reads it for this org and that id', async () => {
        const res = await read('member_office_grants', { id: '41' });
        expect(res.statusCode).toBe(200);
        expect(h.memberReads).toEqual([[ORG, 41]]);
    });

    it('a Client holding admin:config:roles is refused; gov:admin alone is refused; nothing read', async () => {
        h.user = person('Client', ['admin:config:roles']);
        expect((await read('member_office_grants', { id: '41' })).statusCode).toBe(403);
        h.user = person('Member', ['gov:view', 'gov:admin']);
        expect((await read('member_office_grants', { id: '41' })).statusCode).toBe(403);
        expect(h.memberReads).toEqual([]);
    });

    it('a malformed id is a 400 and nothing is read', async () => {
        for (const id of ['abc', '-1', '0', '1.5', '']) expect((await read('member_office_grants', { id })).statusCode, id).toBe(400);
        expect((await read('member_office_grants')).statusCode).toBe(400);
        expect(h.memberReads).toEqual([]);
    });

    it('a subject who is not here (another org’s, departed, a Client) is ONE 404', async () => {
        h.memberAnswer = null;
        const res = await read('member_office_grants', { id: '90' });
        expect(res.statusCode).toBe(404);
        expect(res.body.message).toBe('That member is not here.');
    });

    it('is not behind the Government switch: it says Government is off itself', async () => {
        h.govOn = false;
        expect((await read('member_office_grants', { id: '41' })).statusCode).toBe(200);
    });
});

describe('gov:preview_office_grants (one office’s preview)', () => {
    it('gov:admin runs it, as themselves (id and ROLE id), in this org, whatever the payload claims', async () => {
        const res = await dispatch('gov:preview_office_grants', { positionId: 10, permissions: ['qm:manage'], organizationId: 'someone-else', user: { id: 99, roleId: 4 } });
        expect(res.statusCode).toBe(200);
        expect(h.previews).toEqual([{ organizationId: ORG, positionId: 10, permissions: ['qm:manage'], actor: { id: 6, roleId: 5 } }]);
    });

    it('a Client holding gov:admin is refused; a member without gov:admin is refused; nothing runs', async () => {
        h.user = person('Client', ['gov:view', 'gov:admin']);
        expect((await dispatch('gov:preview_office_grants', { positionId: 10, permissions: [] })).statusCode).toBe(403);
        h.user = person('Member', ['gov:view', 'gov:manage', 'admin:config:roles']);
        expect((await dispatch('gov:preview_office_grants', { positionId: 10, permissions: [] })).statusCode).toBe(403);
        expect(h.previews).toEqual([]);
    });

    it('with Government off it is refused', async () => {
        h.govOn = false;
        expect((await dispatch('gov:preview_office_grants', { positionId: 10, permissions: [] })).statusCode).toBe(403);
        expect(h.previews).toEqual([]);
    });
});

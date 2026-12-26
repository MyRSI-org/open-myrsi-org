// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The restructure preview and the structure acts, behind their gates (behaviour, not the map's text)
// =============================================================================
// The preview names every office holder and every vote under way and hands back the restructure's base, so it is
// gov:admin's alone, never a Client's (by the system Client ROLE ID, whatever the role drifted into), and never while
// Government is off. Driven through the REAL read router (api/query.ts) and the REAL dispatcher (api/services.ts):
//   - subset gov_restructure_preview: a Client holding gov:admin is refused, a gov:view member is refused, Government off
//     is refused; gov:admin with Government on reads it, for this org, as themselves;
//   - actions gov:apply_template, gov:delete_branch, gov:delete_position: a gov:view member (a
//     seat holder, an officer without gov:admin) is refused at the gate and nothing runs; gov:admin runs.

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as null | { id: number; auth_user_id: string; organizationId: string; role: string; permissions: string[]; tokensValidFrom: null },
    govOn: true,
    previews: [] as unknown[][],
    ran: [] as string[],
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
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => h.govOn,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    previewRestructure: async (...args: unknown[]) => { h.previews.push(args); return { founding: false, baseVersion: 'v1..', offices: [] }; },
}));
// Every real government action replaced by a spy of the same name: a refusal is proven only if NONE runs.
vi.mock('../api/actions/government', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/government')>();
    const spied: Record<string, unknown> = {};
    for (const name of Object.keys(actual.governmentActions)) spied[name] = async () => { h.ran.push(name); return { ok: true }; };
    return { governmentActions: spied };
});

const query = (await import('../api/query')).default;
const services = (await import('../api/services')).default;

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const person = (role: string, permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role, permissions, tokensValidFrom: null });
const ADMIN = person('Admin', ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer']);

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function readPreview(template = 'two_chamber') {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset: 'gov_restructure_preview', template }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: { message?: string } };
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: { message?: string } };
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...ADMIN };
    h.govOn = true;
    h.previews = [];
    h.ran = [];
});

describe('the gov_restructure_preview subset', () => {
    it('gov:admin with Government on reads it, for this org, as themselves', async () => {
        const res = await readPreview();
        expect(res.statusCode).toBe(200);
        expect(h.previews).toEqual([[ORG, { id: 6, permissions: ADMIN.permissions }, 'two_chamber']]);
    });

    it('a Client is refused by role, even holding gov:admin, before anything is read', async () => {
        h.user = person('Client', ['gov:view', 'gov:admin']);
        expect((await readPreview()).statusCode).toBe(403);
        expect(h.previews).toEqual([]);
    });

    it('a member who can see Government but not restructure it (gov:view, a seat, an officer) is refused', async () => {
        for (const perms of [['gov:view'], ['gov:view', 'gov:participate', 'gov:manage', 'gov:electoral_officer']]) {
            h.user = person('Member', perms);
            expect((await readPreview()).statusCode, perms.join(',')).toBe(403);
        }
        expect(h.previews).toEqual([]);
    });

    it('with Government off it is refused, gov:admin or not', async () => {
        h.govOn = false;
        const res = await readPreview();
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This module is not enabled for this organization.');
        expect(h.previews).toEqual([]);
    });

    it('an unknown template is a 400 in words, nothing read', async () => {
        const res = await readPreview('military_junta');
        expect(res.statusCode).toBe(400);
        expect(h.previews).toEqual([]);
    });
});

describe('the structure acts are gov:admin\'s', () => {
    const ACTS = ['gov:apply_template', 'gov:delete_branch', 'gov:delete_position'];

    it('a member without gov:admin (a seat holder, an officer, a manager) is refused each one at the gate; nothing runs', async () => {
        h.user = person('Member', ['gov:view', 'gov:participate', 'gov:manage', 'gov:electoral_officer']);
        for (const action of ACTS) expect((await dispatch(action)).statusCode, action).toBe(403);
        expect(h.ran).toEqual([]);
    });

    it('a Client holding gov:admin is refused each one', async () => {
        h.user = person('Client', ['gov:view', 'gov:admin']);
        for (const action of ACTS) expect((await dispatch(action)).statusCode, action).toBe(403);
        expect(h.ran).toEqual([]);
    });

    it('gov:admin runs each one', async () => {
        for (const action of ACTS) expect((await dispatch(action)).statusCode, action).toBe(200);
        expect(h.ran).toEqual(ACTS);
    });
});

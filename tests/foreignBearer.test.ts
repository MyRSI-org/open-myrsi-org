import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mockRes, jwtClaiming, OPERATOR_UID } from './fixtures/maintenanceDispatcher';
import { FakeSink } from './helpers/liveSink';

// =============================================================================
// A bearer that is not ours is refused, and nobody is asked about it (the keyless browser C). The dispatcher and the org
// upload once handed such a token to Supabase Auth and looked the answer up on users.auth_user_id, which no code path
// writes: one outbound call per bad token, always ending in a 401. The fallback is gone; every tenant door (the browser's
// RPC through the real handler, the org upload, the live stream) verifies OUR signed token and no other. lib/auth.ts is
// real here: the tokens are really signed and really verified.
//
// The proof that it changes no live answer: our own token in the session cookie still passes every door, and Supabase
// Auth is asked about it never. 16.0.6: the session is the cookie alone, so a token (ours or not) in an Authorization
// header is no session at all: 401 missing, nothing read.
//
// Mutation-proved: the Auth lookup put back in identifySession (lib/live/admit.ts), vouching for the token or not.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    authAsked: [] as string[],
    byAuthId: 0,
    byId: 0,
    ran: 0,
    audits: [] as any[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    // Supabase Auth would vouch for every token, and the member row would be found by its id: the refusal may not depend on either.
    supabase: { auth: { getUser: async (t: string) => { h.authAsked.push(t); return { data: { user: { id: 'sb-user-1' } }, error: null }; } } },
    getUserByAuthId: async () => { h.byAuthId++; return h.user; },
    getUserById: async () => { h.byId++; return h.user; },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    liveMemberDiscordId: async () => null,
    resolveActingUser: async (u: any) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
    grantingPolicyMemo: () => new Map(),
    batchedSeatSource: () => async () => [],
    LIVE_RECHECK_MEMBER_CHUNK: 200,
}));
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:accept': async () => { h.ran++; return { ok: true }; } } }));

const services = await import('../api/services');
const { authenticateTenantRequest } = await import('../api/tenantAuth');
const { handleLive } = await import('../api/live');
const { LiveHub } = await import('../lib/live/hub');
const { signToken } = await import('../lib/auth');
const { SESSION_COOKIE, SESSION_COOKIE_HOST } = await import('../lib/sessionCookie');

const HOST = 'org.myrsi.org';
type Headers = Record<string, string>;

/** The three tenant doors, each answering the status and the body it refused with (or 200). */
const DOORS: Array<[name: string, knock: (headers: Headers) => Promise<{ status: number; body: any }>]> = [
    ['the browser RPC (POST /api/services)', async (headers) => {
        const res = mockRes();
        await services.default({ method: 'POST', body: { action: 'request:accept', payload: {} }, headers: { host: HOST, ...headers } } as never, res);
        return { status: res.statusCode, body: res.body };
    }],
    ['the org upload', async (headers) => {
        const r = await authenticateTenantRequest({ headers: { host: HOST, ...headers } } as never, h.ctx);
        return r.ok ? { status: 200, body: null } : { status: r.status, body: r.body };
    }],
    ['the live stream (GET /api/live)', async (headers) => {
        const hub = new LiveHub();
        const sink = new FakeSink();
        const res: any = { statusCode: 0, body: undefined, writableLength: 0, headersSent: false };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        res.removeHeader = () => undefined;
        res.flushHeaders = () => { res.headersSent = true; };
        res.write = (c: string) => sink.write(c);
        res.end = () => sink.end();
        res.on = () => res;
        await handleLive({ method: 'GET', headers: { 'x-myrsi-live': '1', host: HOST, ...headers }, socket: { remoteAddress: '198.51.100.7' } } as never, res as never, hub);
        hub.resetForTests();
        return { status: res.statusCode, body: res.body };
    }],
];

const FOREIGN: Array<[name: string, token: string]> = [
    ['a Supabase access token', jwtClaiming('sb-user-1')],
    ["a Supabase access token claiming the operator's id", jwtClaiming(OPERATOR_UID)],
    ['a publishable key', 'sb_publishable_0123456789abcdef'],
    ['a secret key', 'sb_secret_0123456789abcdef'],
    ['one of ours with the signature changed', `${signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' }).split('.')[0]}.${'0'.repeat(64)}`],
    ['nonsense', 'nonsense'],
];

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.user = { id: 5, organizationId: ORG, roleId: 2, role: 'Member', permissions: [services.fullPermissionMap['request:accept']], tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: 'sb-user-1' };
    h.authAsked = [];
    h.byAuthId = 0;
    h.byId = 0;
    h.ran = 0;
    h.audits = [];
    services.perUserActionLimiter._reset();
    fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(DOORS)('%s', (_door, knock) => {
    it.each(FOREIGN)('%s: 401, one audit record, and nothing asked of anyone', async (_name, token) => {
        const answer = await knock({ cookie: `${SESSION_COOKIE}=${token}` });
        expect(answer).toEqual({ status: 401, body: { message: 'Unauthorized: Invalid token signature' } });
        expect(h.audits.map((a) => a.event)).toEqual(['auth.token.invalid']);
        expect(JSON.stringify(h.audits)).not.toContain(token);
        expect(h.authAsked).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect([h.byId, h.byAuthId, h.ran]).toEqual([0, 0, 0]);
    });

    it('no token: 401', async () => {
        expect(await knock({})).toEqual({ status: 401, body: { message: 'Unauthorized: Missing token' } });
        expect(h.authAsked).toEqual([]);
    });

    // 16.0.6: the session is the cookie alone. A bearer header is no session at all, ours included (a token lifted from a
    // tab and replayed from another machine), and a foreign one with it: the door answers "missing", reads nobody.
    it.each([
        ['our own session token', () => signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' })],
        ...FOREIGN.map(([name, token]) => [name, () => token] as [string, () => string]),
    ])('%s as an Authorization bearer: no session (401 missing), nothing read, nothing asked', async (_name, tokenOf) => {
        const answer = await knock({ authorization: `Bearer ${tokenOf()}` });
        expect(answer).toEqual({ status: 401, body: { message: 'Unauthorized: Missing token' } });
        expect(h.audits).toEqual([]);
        expect(h.authAsked).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect([h.byId, h.byAuthId, h.ran]).toEqual([0, 0, 0]);
    });

    it.each([
        ['our cookie', (t: string): Headers => ({ cookie: `${SESSION_COOKIE}=${t}`, 'x-forwarded-proto': 'https' })],
        ['our __Host- cookie', (t: string): Headers => ({ cookie: `${SESSION_COOKIE_HOST}=${t}`, 'x-forwarded-proto': 'https' })],
    ])('%s still passes, with no Auth call', async (_name, headersFor) => {
        const answer = await knock(headersFor(signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        expect(answer.status).toBe(200);
        expect(h.authAsked).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { mockRes } from './fixtures/maintenanceDispatcher';
import { FakeSink } from './helpers/liveSink';

// =============================================================================
// A sign-in token belongs to one member, even after a restore. A restore winds the users id sequence back, so the next
// member to join takes the number of a member created after the snapshot; a token signed for that member then named the
// newcomer, with their org and their rights. The token now carries the member row's own creation time (lib/auth.ts
// AuthToken.memberCreatedAt), and the session read finds the member only by both (lib/live/admit.ts sessionMember,
// lib/db/users.ts getUserById's SessionBinding). Every door is driven here with the stage 3 story: X's token, signed before
// the restore, presented after Y took X's number. lib/auth.ts is real: the tokens are really signed.
//
// The member read below answers as lib/db/users.ts getUserById does (tests/tokenIdentityRead.test.ts drives the real one): the row
// only when the number AND the creation time match, and word back when the number is held by another row. A token signed before
// tokens carried the time (v15's: the owner's release-day sessions from step 3.1, until 3.5's rotation) is bound by when it was
// issued instead (lib/auth.ts tokenMemberBinding): the member is a row made no later than that, so X's v15 token opens nothing
// once Y took the number, and the owner's own v15 session still passes the close. Mutation-proved: sessionMember reading by the
// number alone (every door admits X's token as Y); verifyToken refusing a token without the creation time again (the owner's v15
// session is refused); a token without the time read by the number alone (X's v15 token opens Y); the maintenance pass reading by
// the number alone.
// =============================================================================

const ORG_B = '22222222-2222-4222-8222-222222222222';
const X_BORN = '2026-11-20T10:00:00.111111+00:00'; // X joined A after the snapshot; the restore erased the row
const Y_BORN = '2026-11-28T09:00:00.222222+00:00'; // Y founded B after the restore and took X's number
const NUMBER = 5_000_000;
const OWNER_DISCORD = '300000000000000003';

const h = vi.hoisted(() => ({
    ctx: null as any,
    holder: null as any,
    holderBorn: '',
    reads: [] as Array<{ id: number; bound: unknown }>,
    ran: 0,
    audits: [] as any[],
}));

type Bound = { memberCreatedAt?: unknown; bornBy?: unknown; heldByAnother?: boolean };
/** The users table after the restore: the number is Y's, with Y's creation time. A v15 token's binding: a row made by then. */
const rowFor = (id: number, session?: Bound) => {
    h.reads.push({ id, bound: !session ? 'unbound read' : session.memberCreatedAt !== undefined ? session.memberCreatedAt : { bornBy: session.bornBy } });
    if (!h.holder || h.holder.id !== id) return null;
    const theirs = !session || (session.memberCreatedAt !== undefined
        ? session.memberCreatedAt === h.holderBorn
        : typeof session.bornBy === 'string' && Date.parse(h.holderBorn) <= Date.parse(session.bornBy));
    if (!theirs) {
        (session as Bound).heldByAnother = true;
        return null;
    }
    return h.holder;
};

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 2 }));
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: null }) } },
    getUserByAuthId: async () => null,
    getUserById: async (id: number, _org?: string, _deleted?: boolean, session?: Bound) => rowFor(id, session),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    liveMemberRoleId: async (id: number, session: Bound) => rowFor(id, session)?.roleId ?? null,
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
const { sessionMember } = await import('../lib/live/admit');
const { sessionsEndedBefore } = await import('../lib/endedSessions');
const { passesMaintenance } = await import('../lib/maintenanceAdmin');
const { signToken, verifyToken } = await import('../lib/auth');
const { SESSION_COOKIE } = await import('../lib/sessionCookie');

const HOST = 'cnry-b.myrsi.org';
type Headers = Record<string, string>;

/** X's token, signed when X joined A (before the restore). */
const xToken = () => signToken({ userId: NUMBER, memberCreatedAt: X_BORN });
/** Y's own token, signed at Y's sign-in. */
const yToken = () => signToken({ userId: NUMBER, memberCreatedAt: Y_BORN });
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const signedByUs = (claims: Record<string, unknown>) => {
    const data = Buffer.from(JSON.stringify(claims)).toString('base64');
    return `${data}.${createHmac('sha256', process.env.JWT_SECRET as string).update(data).digest('hex')}`;
};
/** A token signed before tokens named their member's row (v15's): { userId, exp } under our own key, issued this long ago. */
const preChangeToken = (issuedAgoMs: number) => signedByUs({ userId: NUMBER, exp: Date.now() - issuedAgoMs + WEEK });
/** The v15 story: the number's holder (Y, or the owner) made two hours ago; X's v15 token is older, the owner's own is newer. */
const holderMadeTwoHoursAgo = () => { h.holderBorn = new Date(Date.now() - 2 * HOUR).toISOString(); };
const xV15Token = () => preChangeToken(3 * HOUR);
const ownV15Token = () => preChangeToken(HOUR);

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
    ['the live stream and the board (GET /api/live)', async (headers) => {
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

const ENDED = { message: 'Session expired. Please log in again.', force_logout: true };

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG_B, ownerId: 'owner-auth', slug: 'cnry-b' };
    h.holder = { id: NUMBER, organizationId: ORG_B, roleId: 2, role: 'Admin', permissions: [services.fullPermissionMap['request:accept']], tokensValidFrom: null, discordId: OWNER_DISCORD };
    h.holderBorn = Y_BORN;
    h.reads = [];
    h.ran = 0;
    h.audits = [];
    services.perUserActionLimiter._reset();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.ADMIN_DISCORD_ID; });

describe('the token', () => {
    it('carries the member row\'s creation time, and signToken refuses a member without one', () => {
        expect(verifyToken(yToken())).toEqual({ userId: NUMBER, memberCreatedAt: Y_BORN, exp: expect.any(Number) });
        expect(() => signToken({ userId: NUMBER, memberCreatedAt: '' })).toThrow(/creation time/);
        expect(() => signToken({ userId: NUMBER, memberCreatedAt: undefined as unknown as string })).toThrow(/creation time/);
    });

    it('a token signed before tokens carried the creation time (v15\'s) is ours, with no creation time to name', () => {
        expect(verifyToken(ownV15Token())).toEqual({ userId: NUMBER, exp: expect.any(Number) });
    });

    it('a token whose creation time is anything but a time is not ours', () => {
        for (const memberCreatedAt of [null, '', 'yesterday', 1_700_000_000_000]) {
            expect(verifyToken(signedByUs({ userId: NUMBER, memberCreatedAt, exp: Date.now() + HOUR }))).toBeNull();
        }
    });
});

describe('sessionMember: the one place a token becomes a member', () => {
    it('asks for the row by the number AND the creation time', async () => {
        const s = await sessionMember(yToken());
        expect(s.kind).toBe('member');
        expect(h.reads[0]).toEqual({ id: NUMBER, bound: Y_BORN });
    });

    it('X\'s token after the restore is unbound: Y holds the number, the token opens nobody, and Y\'s sessions are not marked ended', async () => {
        const s = await sessionMember(xToken());
        expect(s).toEqual({ kind: 'unbound' });
        expect(sessionsEndedBefore(NUMBER)).toBeNull();
    });

    it('a v15 token asks for a row made no later than it was issued: X\'s, older than Y\'s row, is unbound; the owner\'s own is the member', async () => {
        holderMadeTwoHoursAgo();
        expect(await sessionMember(xV15Token())).toEqual({ kind: 'unbound' });
        expect(sessionsEndedBefore(NUMBER)).toBeNull();
        expect((await sessionMember(ownV15Token())).kind).toBe('member');
        expect(h.reads.at(-1)).toEqual({ id: NUMBER, bound: { bornBy: expect.any(String) } });
    });

    it('when nobody holds the number the member is gone, as before (and the request allowance hears it)', async () => {
        h.holder = null;
        expect(await sessionMember(xToken())).toEqual({ kind: 'gone' });
        expect(sessionsEndedBefore(NUMBER)).not.toBeNull();
    });
});

describe.each(DOORS)('%s', (_door, knock) => {
    it('X\'s token, signed before the restore, opens nothing after Y took the number: an ended session', async () => {
        const answer = await knock({ cookie: `myrsi_session=${xToken()}` });
        expect(answer).toEqual({ status: 401, body: ENDED });
        expect(h.audits.map((a) => a.event)).toEqual(['session.unbound']);
        expect(JSON.stringify(h.audits)).not.toContain(String(NUMBER));
        expect(h.ran).toBe(0);
    });

    it('the same by cookie', async () => {
        const answer = await knock({ cookie: `${SESSION_COOKIE}=${xToken()}`, 'x-forwarded-proto': 'https' });
        expect(answer).toEqual({ status: 401, body: ENDED });
    });

    it('X\'s v15 token, issued before Y\'s row was made, opens nothing: an ended session', async () => {
        holderMadeTwoHoursAgo();
        const answer = await knock({ cookie: `myrsi_session=${xV15Token()}` });
        expect(answer).toEqual({ status: 401, body: ENDED });
        expect(h.audits.map((a) => a.event)).toEqual(['session.unbound']);
        expect(h.ran).toBe(0);
    });

    it('a v15 token issued after its member\'s row was made still passes (release day\'s lyra sessions, until the rotation)', async () => {
        holderMadeTwoHoursAgo();
        const answer = await knock({ cookie: `myrsi_session=${ownV15Token()}` });
        expect(answer.status).toBe(200);
    });

    it('Y\'s own token still passes', async () => {
        const answer = await knock({ cookie: `myrsi_session=${yToken()}` });
        expect(answer.status).toBe(200);
    });
});

describe('the maintenance pass (the Admin role)', () => {
    it('X\'s token never passes as the admin who took X\'s number; the admin\'s own token does', async () => {
        expect(await passesMaintenance(xToken())).toBe(false);
        expect(await passesMaintenance(yToken())).toBe(true);
        expect(h.reads.filter((r) => r.bound === 'unbound read')).toEqual([]);
    });

    it('release day: the admin\'s own v15 session passes the close; X\'s v15 token, older than the admin\'s row, never does', async () => {
        holderMadeTwoHoursAgo();
        expect(await passesMaintenance(ownV15Token())).toBe(true);
        expect(await passesMaintenance(xV15Token())).toBe(false);
        expect(h.reads.filter((r) => r.bound === 'unbound read')).toEqual([]);
    });
});

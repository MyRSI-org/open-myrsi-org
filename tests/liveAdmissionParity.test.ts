// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LIVE_RECHECK_OMITS, SESSION_READ_OMITS } from '../lib/sessionUser';
import { carryTripwire, sessionTripwire, trippedReads } from './helpers/sessionTripwire';
import { mockRes } from './fixtures/maintenanceDispatcher';
import { FakeSink } from './helpers/liveSink';

// =============================================================================
// One admission, whatever the door. The browser's RPC through the real handler (api/services.ts) and the live door
// (api/live.ts handleLive) meet the same fixtures and answer alike, because both run lib/live/admit.ts: who the session is
// (identifySession), then tenant isolation, the live office grants, the org ban gate and the suspension
// (admitResolvedMember). The same refusal (status, body, audit event) for: cross-org, banned, the ban read failing,
// revoked, force-logout, a suspended org, the enforcement read failing, an unknown member, a bad token. Then the two cases
// that are not refusals: a Client (and a departed member, moved to the Client role) is admitted with no staff signals,
// where the dispatcher refuses a staff namespace by the same role id; staff through an office grant is staff on the stream
// and holds the permission in the dispatcher's handler. A locked org keeps its streams (a read), as the dispatcher keeps
// its lock-exempt acts.
//
// Mutation-proved: the ban gate removed from admitResolvedMember (banned goes red on both doors); the suspension check
// removed; tenant isolation removed; the per-member revocation removed from identifySession; the door switched to its own
// copy of the ban check that skips the read (the ban-read-failing case goes red on the door only).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CLIENT_ROLE = 9;
const ISSUED = new Date('2026-11-01T00:00:00Z');

const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    ctx: null as any,
    user: null as any,
    tokenValid: true,
    ban: null as any,
    banThrows: false,
    enforcement: { suspended: false, locked: false, lockedSince: null } as any,
    enforcementThrows: false,
    ran: [] as Array<{ action: string; payload: any }>,
    audits: [] as any[],
    supabaseAsked: 0,
}));

// The minute pass reads the org row once (contextAndEnforcementForOrg): its verdict is the same enforcement fixture the door's
// getOrgEnforcement answers, judged when a gate asks.
vi.mock('../lib/context', () => ({
    resolveContext: async () => h.ctx,
    contextForOrg: async () => h.ctx,
    contextAndEnforcementForOrg: async () => ({
        ctx: h.ctx,
        enforcement: async () => {
            if (h.enforcementThrows) throw new Error('down');
            return h.enforcement;
        },
    }),
}));
vi.mock('../lib/db/auditLog.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    recordConsoleChange: async () => undefined,
    consoleAuditBefore: async () => ({}),
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: (t: string | undefined) => (t && h.tokenValid ? { userId: h.user?.id ?? 5, exp: Date.now() + 3_600_000 } : null),
        tokenIssuedAt: () => ISSUED,
    };
});
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => { h.supabaseAsked++; return { data: { user: null }, error: { message: 'no' } }; } } },
    getPlatformSettings: async () => h.settings,
    getSessionRevocationWatermark: async () => ({ timestamp: (h.settings.force_logout_timestamp as string) ?? null, degraded: false }),
    // The session's member as the lean read hands it (a read of a dropped field throws: tests/helpers/sessionTripwire.ts).
    getUserById: async () => sessionTripwire(h.user, SESSION_READ_OMITS),
    getUserByAuthId: async () => h.user,
    liveMemberDiscordId: async () => h.user?.discordId ?? null,
    resolveActingUser: async (u: any) => carryTripwire(u, { ...u, permissions: [...(u.permissions ?? []), ...(u.officeOnly ?? [])] }),
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => h.user?.roleId === CLIENT_ROLE,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    findActiveBan: async () => {
        if (h.banThrows) throw new Error('down');
        return h.ban;
    },
    getOrgEnforcement: async () => {
        if (h.enforcementThrows) throw new Error('down');
        return h.enforcement;
    },
    commsUnitLeadCovers: async () => false,
    // The minute pass's batched reads (lib/live/recheck.ts): the same member, ban and enforcement fixtures.
    getMembersForLiveRecheck: async (org: string, ids: number[]) =>
        // Re-judging's member is leaner still (LIVE_RECHECK_OMITS): armed on a copy, so the door's own read stays as it is.
        new Map(h.user && h.user.organizationId === org && ids.includes(h.user.id) ? [[h.user.id, sessionTripwire({ ...h.user }, LIVE_RECHECK_OMITS)]] : []),
    findActiveBansFor: async (_org: string, subjects: Array<{ userId: number }>) => {
        if (h.banThrows) throw new Error('down');
        return new Map(h.ban ? subjects.map(s => [s.userId, h.ban]) : []);
    },
    grantingPolicyMemo: () => new Map(),
    batchedSeatSource: () => async () => [],
    LIVE_RECHECK_MEMBER_CHUNK: 200,
}));

const ran = (action: string) => async (payload: any) => { h.ran.push({ action, payload }); return { ok: true }; };
vi.mock('../api/actions/duty', () => ({ dutyActions: { 'duty:start': ran('duty:start') } }));
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:accept': ran('request:accept') } }));
vi.mock('../api/actions/comms', () => ({ commsActions: { 'comms:board': ran('comms:board') } }));

const services = await import('../api/services');
const handler = services.default;
const { fullPermissionMap, perUserActionLimiter } = services;
const { handleLive } = await import('../api/live');
const { LiveHub } = await import('../lib/live/hub');
const { minutePass } = await import('../lib/live/recheck');

const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (over: Record<string, unknown> = {}) => ({
    id: 5, organizationId: ORG, roleId: 2, permissions: [fullPermissionMap['request:accept'], fullPermissionMap['comms:board'], fullPermissionMap['duty:start']],
    role: 'Member', tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: null, ...over,
});

/** The browser's RPC through the real handler. */
async function browser(action: string) {
    h.audits = [];
    h.ran = [];
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload: {} }, headers: { cookie: 'myrsi_session=tok' } } as never, res);
    return { status: res.statusCode, body: res.body, audits: h.audits.map(a => a.event), ran: h.ran };
}

/** An Express response the live door can stream to. */
function streamRes() {
    const sink = new FakeSink();
    const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, unknown>, writableLength: 0, headersSent: false };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k.toLowerCase()] = v; return res; };
    res.removeHeader = (k: string) => { delete res.headers[k.toLowerCase()]; };
    res.flushHeaders = () => { res.headersSent = true; };
    res.write = (c: string) => sink.write(c);
    res.end = () => sink.end();
    res.on = () => res;
    return { res, sink };
}

/** The live door, on a hub of its own. */
async function door(hub = new LiveHub()) {
    h.audits = [];
    const { res, sink } = streamRes();
    const req = { method: 'GET', headers: { 'x-myrsi-live': '1', host: 'org.myrsi.org', cookie: 'myrsi_session=tok' }, socket: { remoteAddress: '198.51.100.7' } };
    await handleLive(req as never, res as never, hub);
    const stream = hub.streams()[0];
    hub.resetForTests();
    return { status: res.statusCode, body: res.body, audits: h.audits.map(a => a.event), staff: stream?.staff, ready: sink.controls()[0] };
}

beforeEach(() => {
    h.settings = {};
    h.ctx = { ...TENANT };
    h.user = member();
    h.tokenValid = true;
    h.ban = null;
    h.banThrows = false;
    h.enforcement = { suspended: false, locked: false, lockedSince: null };
    h.enforcementThrows = false;
    h.supabaseAsked = 0;
    perUserActionLimiter._reset();
});

const REFUSALS: Array<[string, () => void, number, string | null]> = [
    ['cross-org', () => { h.user = member({ organizationId: OTHER }); }, 403, 'authz.cross_org.denied'],
    ['banned', () => { h.ban = { id: 'ban-1', reason: 'r', expiresAt: null, bannedAt: '2026-11-01' }; }, 403, 'authz.org_ban.denied'],
    ['the ban read failing', () => { h.banThrows = true; }, 503, null],
    ['revoked (tokens_valid_from after the issue)', () => { h.user = member({ tokensValidFrom: '2026-11-02T00:00:00Z' }); }, 401, 'session.revoked'],
    ['force-logout (the platform watermark after the issue)', () => { h.settings = { force_logout_timestamp: '2026-11-02T00:00:00.000Z' }; }, 401, 'session.force_logout'],
    ['a suspended org', () => { h.enforcement = { suspended: true, locked: false, lockedSince: null }; }, 403, 'authz.org_suspended.denied'],
    ['a suspended org seen on the context', () => { h.ctx = { ...TENANT, suspended: true }; }, 403, 'authz.org_suspended.denied'],
    ['the enforcement read failing', () => { h.enforcementThrows = true; }, 503, null],
    ['an unknown member', () => { h.user = null; }, 401, 'auth.user.not_found'],
    ['a bad token', () => { h.tokenValid = false; }, 401, 'auth.token.invalid'],
];

describe('the dispatcher and the live door refuse alike', () => {
    it.each(REFUSALS)('%s', async (_name, arrange, status, event) => {
        arrange();
        const viaRpc = await browser('request:accept');
        const viaLive = await door();
        expect(viaRpc.status).toBe(status);
        expect(viaLive.status).toBe(status);
        expect(viaLive.body).toEqual(viaRpc.body);
        expect(viaRpc.ran).toEqual([]);
        expect(viaLive.ready).toBeUndefined();
        if (event) {
            expect(viaRpc.audits).toContain(event);
            expect(viaLive.audits).toEqual([event]);
        }
    });

    it('neither door falls back to a Supabase token (no Auth call for a bad token)', async () => {
        h.tokenValid = false;
        await browser('request:accept');
        await door();
        expect(h.supabaseAsked).toBe(0);
    });
});

describe('the cases that are not refusals', () => {
    it('a member: the dispatcher runs the act; the door opens with `ready` and base signals only when the member holds no staff permission', async () => {
        const viaRpc = await browser('request:accept');
        expect(viaRpc.status).toBe(200);
        const viaLive = await door();
        expect(viaLive.status).toBe(200);
        expect(viaLive.ready).toEqual({ control: 'ready', data: { heartbeatMs: 25_000 } });
        expect(viaLive.staff).toBe(false);
    });

    it.each([
        ['a Client', () => { h.user = member({ roleId: CLIENT_ROLE, permissions: ['operations:view', fullPermissionMap['comms:board']] }); }],
        ['a departed member (moved to the Client role)', () => { h.user = member({ roleId: CLIENT_ROLE, permissions: ['hr:view', fullPermissionMap['comms:board']], departedAt: '2026-11-01' }); }],
    ])('%s: the dispatcher refuses a staff namespace by role id; the door admits with no staff signals', async (_n, arrange) => {
        arrange();
        const viaRpc = await browser('comms:board');
        expect(viaRpc.status).toBe(403);
        expect(viaRpc.ran).toEqual([]);
        const viaLive = await door();
        expect(viaLive.status).toBe(200);
        expect(viaLive.staff).toBe(false);
    });

    it('staff through a live office grant: staff on the stream, and the permission in the dispatcher\'s handler', async () => {
        h.user = member({ officeOnly: ['operations:view'] });
        const viaRpc = await browser('request:accept');
        expect(viaRpc.status).toBe(200);
        expect(viaRpc.ran[0].payload.user.permissions).toContain('operations:view');
        const viaLive = await door();
        expect(viaLive.staff).toBe(true);
    });

    it('a locked org keeps its streams (a read), as the dispatcher keeps a lock-exempt act; a write is refused', async () => {
        h.enforcement = { suspended: false, locked: true, lockedSince: '2026-10-01' };
        expect((await browser('duty:start')).status).toBe(200);
        expect((await browser('request:accept')).status).toBe(403);
        expect((await door()).status).toBe(200);
    });
});

// The minute pass is admission again over batched reads, not a second resolver: a stream opened before the fixture is
// ended by the pass exactly where the dispatcher refuses, held where the dispatcher answers a retryable 503, and its
// staff verdict follows the same fixtures. (A bad token is the open's alone: the pass never sees a token.
// Mutation-proved: the pass's ban loader answering null; its suspension skipped by a loader that reads `suspended:
// false`; the session check removed.)
describe('the minute pass answers the dispatcher\'s fixtures alike', () => {
    async function openThenPass(arrange: () => void) {
        const hub = new LiveHub();
        const { res, sink } = streamRes();
        const req = { method: 'GET', headers: { 'x-myrsi-live': '1', host: 'org.myrsi.org', cookie: 'myrsi_session=tok' }, socket: { remoteAddress: '198.51.100.7' } };
        await handleLive(req as never, res as never, hub);
        const stream = hub.streams()[0];
        expect(stream).toBeDefined();
        arrange();
        await minutePass(hub);
        const last = sink.controls().at(-1);
        const out = { ended: sink.ended, reason: last?.control === 'end' ? (last.data as { reason?: string }).reason : undefined, staff: stream.staff };
        hub.resetForTests();
        return out;
    }

    it.each(REFUSALS.filter(([name]) => name !== 'a bad token'))('%s', async (_name, arrange, status, event) => {
        const after = await openThenPass(arrange);
        if (status === 503) {
            expect(after.ended).toBe(false);
            return;
        }
        expect(after.ended).toBe(true);
        expect(after.reason).toBe(event === 'session.revoked' || event === 'session.force_logout' ? 'revoked' : 'access');
    });

    it('a member who became a Client keeps the stream with no staff signals; staff through an office grant is staff', async () => {
        h.user = member({ permissions: ['hr:view'] });
        const demoted = await openThenPass(() => { h.user = member({ roleId: CLIENT_ROLE, permissions: ['hr:view'] }); });
        expect(demoted).toEqual({ ended: false, reason: undefined, staff: false });
        h.user = member();
        const granted = await openThenPass(() => { h.user = member({ officeOnly: ['operations:view'] }); });
        expect(granted).toEqual({ ended: false, reason: undefined, staff: true });
    });

    it('a locked org keeps its streams at the pass, as at the open', async () => {
        const after = await openThenPass(() => { h.enforcement = { suspended: false, locked: true, lockedSince: '2026-10-01' }; });
        expect(after.ended).toBe(false);
    });
});

// No gate the suite drives reads a field the member read leaves out (a gate's catch would hide the throw: the record shows it).
beforeEach(() => { trippedReads.length = 0; });
afterEach(() => { expect(trippedReads).toEqual([]); });

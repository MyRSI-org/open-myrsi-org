// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// Events EA: a Client reaches none of the events server, by the system Client ROLE ID and whatever the role holds, on both
// paths: the four `event:` acts through the real dispatcher (CLIENT_DENIED_NAMESPACES) and the `events` / `event_detail`
// reads through the real read gates (SUBSET_DENIED_TO_CLIENTS). Operations off refuses both paths too
// (OPTIONAL_FEATURE_NAMESPACES 'event:' and SUBSET_REQUIRED_FEATURE). A member with the map's permission passes; one
// without it is refused. The handler / reader is never reached on a refusal.
//
// Mutation-proved: 'event:' taken out of CLIENT_DENIED_NAMESPACES (the Client's post runs: red); 'events' taken out of
// SUBSET_DENIED_TO_CLIENTS (the Client's list is read: red); 'event:' taken out of OPTIONAL_FEATURE_NAMESPACES (a post with
// Operations off runs: red); event_detail taken out of SUBSET_REQUIRED_FEATURE (read with Operations off: red).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ user: null as any, client: false, moduleOn: true, ran: [] as string[], reached: [] as string[] }));
const TENANT = { type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' };

vi.mock('../lib/context', () => ({ resolveContext: async () => TENANT, contextForOrg: async () => TENANT }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 60_000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db', () => new Proxy({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    liveMemberDiscordId: async () => h.user?.discordId ?? null,
    resolveActingUser: async (u: unknown) => u,
    hasFeature: async () => h.moduleOn,
    isModuleOn: async () => h.moduleOn,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => h.client,
    isClientCallerFailClosed: async () => h.client,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    listEvents: async () => { h.reached.push('listEvents'); return { rows: [] }; },
    readEventDetail: async () => { h.reached.push('readEventDetail'); return { event: {} }; },
    EVENT_WORDS: { notFound: 'That event could not be found.' },
} as Record<string, unknown>, {
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => null;
    },
    has: () => true,
}));
const ran = (action: string) => async () => { h.ran.push(action); return { ok: true }; };
vi.mock('../api/actions/events', () => ({
    eventActions: { 'event:post': ran('event:post'), 'event:update': ran('event:update'), 'event:cancel': ran('event:cancel'), 'event:answer': ran('event:answer') },
}));

const { default: services, fullPermissionMap } = await import('../api/services');
const { default: query } = await import('../api/query');

const member = (permissions: string[]) => ({ id: 5, organizationId: ORG, roleId: 2, permissions, role: 'Member', tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: null });
const EVERYTHING = ['operations:view', 'operations:create', 'operations:manage', 'admin:config:branding'];
const ACTS = ['event:post', 'event:update', 'event:cancel', 'event:answer'];
const SUBSETS = ['events', 'event_detail'];

async function post(action: string) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload: { eventId: '12345678-1234-4234-8234-123456789012' } }, headers: { cookie: 'myrsi_session=tok' } } as never, res);
    return res.statusCode as number;
}
async function read(subset: string) {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', subset, id: '12345678-1234-4234-8234-123456789012' }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return res.statusCode as number;
}

beforeEach(() => {
    h.user = member(EVERYTHING);
    h.client = false;
    h.moduleOn = true;
    h.ran = [];
    h.reached = [];
});

describe('the map: and the read', () => {
    it('post is operations:create; change, cancel and answer are operations:view (the author check is the writer\'s)', () => {
        expect(ACTS.map((a) => fullPermissionMap[a])).toEqual(['operations:create', 'operations:view', 'operations:view', 'operations:view']);
    });
});

describe('a member with the permissions reaches every act and read', () => {
    it('each act runs, each read is reached', async () => {
        for (const a of ACTS) expect(await post(a)).toBe(200);
        expect(h.ran).toEqual(ACTS);
        for (const s of SUBSETS) expect(await read(s)).toBe(200);
        expect(h.reached).toEqual(['listEvents', 'readEventDetail']);
    });

    it('without operations:create a post is refused; without operations:view nothing is reached', async () => {
        h.user = member(['operations:view']);
        expect(await post('event:post')).toBe(403);
        h.user = member([]);
        for (const a of ACTS) expect(await post(a)).toBe(403);
        for (const s of SUBSETS) expect(await read(s)).toBe(403);
        expect(h.ran).toEqual([]);
        expect(h.reached).toEqual([]);
    });
});

describe('a Client, whatever the role holds, reaches nothing', () => {
    it('every act refused by the role id, before the map; every read refused', async () => {
        h.client = true;
        for (const a of ACTS) expect(await post(a)).toBe(403);
        for (const s of SUBSETS) expect([403, 404]).toContain(await read(s));
        expect(h.ran).toEqual([]);
        expect(h.reached).toEqual([]);
    });
});

describe('Operations off refuses both paths', () => {
    it('every act and every read', async () => {
        h.moduleOn = false;
        for (const a of ACTS) expect(await post(a)).toBe(403);
        for (const s of SUBSETS) expect([403, 404]).toContain(await read(s));
        expect(h.ran).toEqual([]);
        expect(h.reached).toEqual([]);
    });
});

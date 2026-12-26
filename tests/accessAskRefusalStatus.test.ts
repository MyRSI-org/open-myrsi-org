// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A refusal in words reaches the screen in its words. The REAL dispatcher (api/services.ts), the REAL personnel actions and
// the REAL lib/db/accessAsks.ts over the access asks fake: a refusal is a 400 carrying its words with no audit record, and the
// browser's askRefusal (components/views/home/accessAskClient.ts), given the error apiService.rpc builds from that answer,
// prints those words. A read or a write that failed stays the 500, and the screen's own retry line. Before the fix every
// refusal was a plain Error, so the dispatcher sent a 500 and the screen drew "Could not save the ask."
// =============================================================================

const ORG = '22222222-2222-4222-8222-222222222222';

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/accessAsksDb')).supabaseServerMock());

const h = vi.hoisted(() => ({
    user: null as null | Record<string, unknown>,
    audits: [] as unknown[],
}));

vi.mock('../lib/context', () => ({
    resolveContext: async () => ({ type: 'TENANT', organizationId: '22222222-2222-4222-8222-222222222222', ownerId: 'owner-auth', slug: 'org' }),
    contextForOrg: async () => ({ type: 'TENANT', organizationId: '22222222-2222-4222-8222-222222222222', ownerId: 'owner-auth', slug: 'org' }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: (e: unknown) => { h.audits.push(e); }, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (orig) => ({ ...(await orig<Record<string, unknown>>()), verifyToken: () => ({ userId: 20 }), tokenIssuedAt: () => new Date() }));
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    liveMemberDiscordId: async () => null,
    resolveActingUser: async (u: unknown) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
}));
vi.mock('../lib/db/notifications', async (orig) => {
    const { db } = await import('./fixtures/accessAsksDb');
    return {
        ...(await orig<typeof import('../lib/db/notifications')>()),
        notify: async (i: Record<string, unknown>) => {
            const users = (i.to as { users: number[] }).users ?? [];
            for (const u of users) {
                db.tables.notifications.push({ id: ++db.seq, organization_id: i.organizationId, user_id: u, kind: i.kind, source: i.source ?? null, source_id: i.sourceId ?? null, resolved_at: null, resolved_by: null });
            }
            return { recipientIds: users, notificationIds: [] };
        },
        resolveNotifications: async () => 0,
    };
});
vi.mock('../lib/db/officeGrants', async (orig) => ({
    ...(await orig<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async () => ({ state: 'none' }),
    memberOfficeHold: async () => 'not_held',
}));
vi.mock('../lib/db/common', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    moduleSwitchOf: async () => true,
}));

const { db, seedOrg } = await import('./fixtures/accessAsksDb');
const services = await import('../api/services');
const { askRefusal } = await import('../components/views/home/accessAskClient');
const { ACCESS_ASK_WORDS } = await import('../lib/accessAsks');

type Res = { statusCode: number; body: { message?: string; requestId?: string; data?: { id?: string } }; headers: Record<string, unknown> };
function mockRes(): Res & Record<string, unknown> {
    const res = { statusCode: 0, body: {}, headers: {} } as Res & Record<string, unknown>;
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Res['body']) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const member = (id: number, permissions: string[]) => ({ id, organizationId: ORG, roleId: 2, permissions, role: 'Member', tokensValidFrom: null, auth_user_id: null });
async function call(as: number, permissions: string[], action: string, payload: Record<string, unknown>): Promise<Res> {
    h.user = member(as, permissions);
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
/** What apiService.rpc throws for an answer that is not ok (services/apiService.ts): the words, the ref, the status. */
const rpcError = (res: Res) => Object.assign(new Error(`${res.body.message} (ref: ${res.body.requestId})`), { status: res.statusCode });
const SELF = ['user:manage:self'];
const MANAGER = ['user:manage:self', 'admin:config:roles'];

beforeEach(() => {
    services.perUserActionLimiter.prune(Number.MAX_SAFE_INTEGER);
    seedOrg(ORG);
    h.audits = [];
});

describe('a refusal is a 400 in its words, and the screen prints them', () => {
    it('ask: already held, already asked; withdraw: already closed; decline: their own ask, already closed', async () => {
        const cases: Array<[Res, string, string]> = [];
        cases.push([await call(13, SELF, 'personnel:ask_access', { key: 'recruitment', reason: 'x' }), ACCESS_ASK_WORDS.alreadyHeld, ACCESS_ASK_WORDS.failed]);
        const made = await call(20, SELF, 'personnel:ask_access', { key: 'recruitment', reason: 'I run onboarding' });
        expect(made.statusCode).toBe(200);
        const id = made.body.data?.id as string;
        cases.push([await call(20, SELF, 'personnel:ask_access', { key: 'view:people-ops', reason: 'again' }), ACCESS_ASK_WORDS.alreadyAsked, ACCESS_ASK_WORDS.failed]);
        db.tables.users.find((u) => u.id === 10)!.role_id = 2; // no Admin left: nobody can give intel:view
        cases.push([await call(11, MANAGER, 'personnel:ask_access', { key: 'intel', reason: 'x' }), ACCESS_ASK_WORDS.nobody, ACCESS_ASK_WORDS.failed]);
        const own = await call(12, MANAGER, 'personnel:ask_access', { key: 'recruitment', reason: 'mine' });
        cases.push([await call(12, MANAGER, 'personnel:decline_access_ask', { id: own.body.data?.id, words: 'no' }), ACCESS_ASK_WORDS.ownAsk, 'Could not decline it. Try again.']);
        expect((await call(20, SELF, 'personnel:withdraw_access_ask', { id })).statusCode).toBe(200);
        cases.push([await call(20, SELF, 'personnel:withdraw_access_ask', { id }), ACCESS_ASK_WORDS.notFound, ACCESS_ASK_WORDS.failed]);
        cases.push([await call(11, MANAGER, 'personnel:decline_access_ask', { id, words: 'no' }), ACCESS_ASK_WORDS.notFound, 'Could not decline it. Try again.']);
        cases.push([await call(20, SELF, 'personnel:ask_access', { key: 'recruitment', reason: 'again' }), ACCESS_ASK_WORDS.coolingDown, ACCESS_ASK_WORDS.failed]);

        for (const [res, words, fallback] of cases) {
            expect({ status: res.statusCode, message: res.body.message }).toEqual({ status: 400, message: words });
            expect(askRefusal(rpcError(res), fallback)).toBe(words);
        }
        // Not an authorization event: no audit record for any of them.
        expect(h.audits).toEqual([]);
    });

    it('a write that failed stays the 500, and the screen says its own retry line', async () => {
        db.faults.add('access_asks:insert');
        const res = await call(20, SELF, 'personnel:ask_access', { key: 'recruitment', reason: 'I run onboarding' });
        expect({ status: res.statusCode, message: res.body.message }).toEqual({ status: 500, message: ACCESS_ASK_WORDS.failed });
        expect(askRefusal(rpcError(res))).toBe(ACCESS_ASK_WORDS.failed);
        expect(h.audits).toEqual([]);
    });
});

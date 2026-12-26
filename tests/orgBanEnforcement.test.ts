import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Org ban — dispatcher enforcement
// =============================================================================
// A ban is a LOCKOUT. These pin the properties that make it one, several of
// which are consequences of WHERE the gate sits rather than what it does:
//
//   • It runs after tenant isolation and BEFORE the permission block. The
//     permission block only runs for PROTECTED_PREFIXES, and `user:` is not one —
//     so a gate placed there would leave user:heartbeat (a banned member keeps
//     showing as on duty) and, critically, org:claim reachable. org:claim maps to
//     `user:manage:self` (any authenticated session) and writes the Admin role_id
//     directly, so a banned member with a live token could promote out of the ban.
//   • The org OWNER is never locked out. The lift action is itself behind the
//     gate, so an owner-banning bug would be unrecoverable in-app.
//   • A ban-read fault denies but does NOT claim the user is banned.
//   • The response is 403 with a payload, never 401 — apiService hard-redirects
//     on 401, which would replace the ban screen with the login form.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: { userId: 5 } as any,
    user: null as any,
    ban: null as any,
    banThrows: false,
    audits: [] as any[],
    calls: { create_report: 0, logout: 0, heartbeat: 0, claim: 0, delete_self: 0, check_delete_self: 0, update_display_name: 0 },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    // intel: is Client-denied by the system Client ROLE ID, so the dispatcher asks; nobody here is a Client.
    isClientCaller: async () => false,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    // The gate reads isModuleOn (registry default).
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    getFullOperationDetails: async () => null,
    findActiveBan: async () => {
        if (h.banThrows) throw new Error('db down');
        return h.ban;
    },
    // The org-enforcement gate (suspend / post-grace lock) sits directly below the
    // ban gate and reads this on every authed request. Neither stop applies here;
    // its own behaviour is pinned in tests/orgEnforcementGate.test.ts.
    getOrgEnforcement: async () => ({
        suspended: false, suspendedAt: null, locked: false, lockedSince: null,
        memberCount: 1, memberLimit: null, graceUntil: null,
    }),
}));
// ban:submit_appeal opens the appeal's case (lib/db/banAppealCases.ts); here only the gate is under test.
vi.mock('../lib/db/banAppealCases.js', () => ({ submitBanAppeal: async () => ({ id: 1 }) }));
vi.mock('../api/actions/intel', () => ({
    intelActions: { 'intel:create_report': async () => { h.calls.create_report++; return { ok: true }; } },
}));
vi.mock('../api/actions/user', () => ({
    userActions: {
        'user:logout': async () => { h.calls.logout++; return { ok: true }; },
        'user:heartbeat': async () => { h.calls.heartbeat++; return { ok: true }; },
        'user:delete_self': async () => { h.calls.delete_self++; return { ok: true }; },
        'user:check_delete_self': async () => { h.calls.check_delete_self++; return { rolesAdmin: 'not_last' }; },
        'user:update_display_name': async () => { h.calls.update_display_name++; return { ok: true }; },
    },
}));
vi.mock('../api/actions/auth', () => ({
    authActions: { 'org:claim': async () => { h.calls.claim++; return { ok: true }; } },
}));

const handler = (await import('../api/services')).default;

const ORG = 'org-1';
const OWNER_AUTH = 'owner-auth-uid';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: OWNER_AUTH, slug: 'org' };
const MEMBER = { id: 5, auth_user_id: 'member-auth', organizationId: ORG, permissions: ['intel:create'], role: 'Member', discordId: '123456789', tokensValidFrom: null };
const ACTIVE_BAN = { id: 77, reason: 'Repeated no-shows', expiresAt: null, bannedAt: '2026-08-01T00:00:00.000Z' };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const req = (action: string, payload: any = {}) =>
    ({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any);

async function dispatch(action: string) {
    const res = mockRes();
    await handler(req(action), res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...MEMBER };
    h.ban = null;
    h.banThrows = false;
    h.audits = [];
    h.calls = { create_report: 0, logout: 0, heartbeat: 0, claim: 0, delete_self: 0, check_delete_self: 0, update_display_name: 0 };
});

describe('a banned member is refused, with a renderable payload', () => {
    it('403 + ORG_BANNED + the ban detail, and the action never runs', async () => {
        h.ban = ACTIVE_BAN;
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
        expect(res.body.ban).toEqual({
            banId: 77, reason: 'Repeated no-shows', expiresAt: null, bannedAt: '2026-08-01T00:00:00.000Z',
        });
        expect(h.calls.create_report).toBe(0);
    });

    // 401 would make services/apiService.ts clear the token and
    // window.location.replace('/') — the ban screen would never render.
    it('is NOT a 401 and does not set force_logout', async () => {
        h.ban = ACTIVE_BAN;
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).not.toBe(401);
        expect(res.body.force_logout).toBeUndefined();
    });

    it('emits one audit record carrying only non-identifying ids', async () => {
        h.ban = ACTIVE_BAN;
        await dispatch('intel:create_report');
        const rec = h.audits.filter(a => a.event === 'authz.org_ban.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0].organizationId).toBe(ORG);
        expect(rec[0].actorUserId).toBe(5);
        expect(rec[0].banId).toBe(77);
        // The Discord id is what the ban keys on and must never reach an audit field.
        expect(JSON.stringify(rec[0])).not.toContain('123456789');
    });

    it('lets an unbanned member through untouched', async () => {
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });
});

describe('gate placement — what a lower gate would have missed', () => {
    // THE escalation path. fullPermissionMap maps org:claim to 'user:manage:self'
    // (any authenticated session) and the handler writes Admin role_id directly.
    it('blocks org:claim, so a banned member cannot promote out of the ban', async () => {
        h.ban = ACTIVE_BAN;
        const res = await dispatch('org:claim');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
        expect(h.calls.claim).toBe(0);
    });

    // `user:` is absent from PROTECTED_PREFIXES, so the permission block never
    // sees these. A banned member pinging presence would keep showing on duty.
    it('blocks user:heartbeat, which the permission block never evaluates', async () => {
        h.ban = ACTIVE_BAN;
        const res = await dispatch('user:heartbeat');
        expect(res.statusCode).toBe(403);
        expect(h.calls.heartbeat).toBe(0);
    });
});

describe('the deliberate holes', () => {
    // Without this a banned user cannot clear their own session and is stuck.
    it('still allows user:logout', async () => {
        h.ban = ACTIVE_BAN;
        const res = await dispatch('user:logout');
        expect(res.statusCode).toBe(200);
        expect(h.calls.logout).toBe(1);
    });

    // The ban-notice actions must survive the gate so the blocking screen can
    // explain itself and take one appeal. (They are wired up in a later phase;
    // what matters here is that the GATE does not refuse them.)
    it('lets the ban-notice actions past the gate', async () => {
        h.ban = ACTIVE_BAN;
        for (const action of ['ban:my_notice', 'ban:submit_appeal']) {
            const res = await dispatch(action);
            expect(res.body?.code, `${action} must not be refused as ORG_BANNED`).not.toBe('ORG_BANNED');
        }
    });
});

// banExemptThree: three routes off the wall and no fourth. Appeal (the two ban-notice actions, above), Delete my
// account (the action and the dialog's advice) and Sign out.
describe('the three routes off the wall, and no fourth', () => {
    it('a banned member can delete their account: the action and its advice both run', async () => {
        h.ban = ACTIVE_BAN;
        for (const action of ['user:check_delete_self', 'user:delete_self']) {
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(200);
        }
        expect(h.calls.check_delete_self).toBe(1);
        expect(h.calls.delete_self).toBe(1);
    });

    it('every other user: action stays behind the wall', async () => {
        h.ban = ACTIVE_BAN;
        for (const action of ['user:heartbeat', 'user:update_display_name']) {
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.code).toBe('ORG_BANNED');
        }
        expect(h.calls.heartbeat + h.calls.update_display_name).toBe(0);
    });
});

describe('no member is un-bannable (no org-owner bypass)', () => {
    it('a member whose auth id equals the org owner id is held by a ban like anyone', async () => {
        h.user = { ...MEMBER, auth_user_id: OWNER_AUTH };
        h.ban = ACTIVE_BAN;
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
        expect(h.calls.create_report).toBe(0);
    });

    // A TENANT context with no ownerId and a user with no auth_user_id is held too.
    it('does not treat an identity-less user as the owner', async () => {
        h.ctx = { ...TENANT, ownerId: undefined };
        h.user = { ...MEMBER, auth_user_id: undefined };
        h.ban = ACTIVE_BAN;
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
    });
});

describe('fail closed, but never mislabel', () => {
    it('refuses the request when the ban state cannot be read', async () => {
        h.banThrows = true;
        const res = await dispatch('intel:create_report');
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('BAN_CHECK_UNAVAILABLE');
        expect(h.calls.create_report).toBe(0);
    });

    // Telling an innocent user they are banned because a query blipped is its own
    // incident — the failure must be retryable and must not render as a ban.
    it('does not report a read fault as a ban', async () => {
        h.banThrows = true;
        const res = await dispatch('intel:create_report');
        expect(res.body.code).not.toBe('ORG_BANNED');
        expect(res.body.ban).toBeUndefined();
        expect(h.audits.filter(a => a.event === 'authz.org_ban.denied')).toHaveLength(0);
    });
});

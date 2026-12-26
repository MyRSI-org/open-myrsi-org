import { describe, it, expect, vi, beforeEach } from 'vitest';

// End-to-end regression tests for the POST /api/services dispatcher's SECURITY
// WIRING (api/services.ts). These do NOT re-test the already-unit-tested helpers
// (validatePermissionMap, stripActorFields, the rate limiter); they pin the
// ORDER and the FACT of the guards as the request flows through the handler:
//
//   auth → tenant-isolation → payload org-injection → actor-id force → perm gate → handler
//
// The handler dispatches to a SPY action we install via the mocked intel action
// module, so we can observe the exact payload the handler receives after all
// server-side rewrites — proving the server, not the client body, is the
// boundary.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    platformSettings: {} as any,
    // Captures the payload the dispatched action handler actually received.
    received: null as any,
    // How many times each spy action was invoked (0 ⇒ a gate refused before dispatch).
    calls: { create_report: 0, unmapped: 0, user_probe: 0, public_probe: 0 },
}));

// resolveContext is the tenant resolver — we drive ctx directly per test.
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));

// JWT verify: return the decoded token we set; tokenIssuedAt only matters for
// the force-logout branch (epoch 0 keeps it before any force_logout_timestamp).
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: () => h.decoded,
        tokenIssuedAt: () => new Date(0),
    };
});

// Spy securityAudit (keep SecurityDenial + the rest real) so the failed-auth
// audit emissions can be asserted without a real persistence sink.
vi.mock('../lib/audit', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/audit')>();
    return { ...actual, securityAudit: vi.fn() };
});

// Aggregate db module. Every db.* the dispatcher calls along the happy path is
// stubbed; getUserById feeds the authed user; the supabase auth fallback is only
// hit when verifyToken returns null (we don't exercise that here).
vi.mock('../lib/db', () => ({
    // intel: is Client-denied by the system Client ROLE ID, so the dispatcher asks; nobody here is a Client.
    isClientCaller: async () => false,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => h.platformSettings,
    getUserById: async (_id: any) => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async (_a: any, _o?: any) => h.user,
    hasFeature: async () => true,
    // intel: / starcomms: are module-gated namespaces; the gate reads isModuleOn since.
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    getFullOperationDetails: async () => null,
    // Not-banned by default; the dispatcher's org-ban gate runs before dispatch.
    findActiveBan: async () => null,
    // The enforcement gate reads this on every authed request and fails closed (503) when
    // it is missing — a clear org here keeps these cases about what they test.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));

// Replace the intel action module with controllable spies. The dispatcher builds
// its `actions` registry by spreading every action module, so installing spies
// here gives us:
//   - intel:create_report — a real, perm-gated (intel:create), protected-prefix
//     action with NO special bypass DB lookup → clean perm-gate + payload probe.
//   - intel:__test_unmapped — registered (so it clears the "invalid action" 400)
//     and protected-prefix (intel:) but ABSENT from fullPermissionMap → exercises
//     the fail-closed unmapped-action branch.
vi.mock('../api/actions/intel', () => ({
    intelActions: {
        'intel:create_report': async (payload: any) => {
            h.calls.create_report++;
            h.received = payload;
            return { ok: true };
        },
        'intel:__test_unmapped': async (payload: any) => {
            h.calls.unmapped++;
            h.received = payload;
            return { ok: true };
        },
    },
}));

// A non-protected (user:) action spy to verify the org-FORCE (fix A): user: is NOT
// a PROTECTED_PREFIX, so the generalized deny (fix B) does not fire and we can
// observe the organizationId the handler actually received.
vi.mock('../api/actions/user', () => ({
    userActions: {
        'user:__test_probe': async (payload: any) => {
            h.calls.user_probe++;
            h.received = payload;
            return { ok: true };
        },
        // This action deliberately returns a well-formed session token under a
        // NON-allowlisted name.
        'user:__test_token': async () => ({ token: 'issued.sessiontoken' }),
        'user:logout': async () => ({ ok: true }),
    },
}));

// A PUBLIC_ACTION spy to verify public actions short-circuit BEFORE the new gates
// (the about-to-reopen signup/OAuth path must stay unaffected).
vi.mock('../api/actions/system', () => ({
    systemActions: {
        'system:get_push_config': async (payload: any) => {
            h.calls.public_probe++;
            h.received = payload;
            return { ok: true };
        },
    },
}));

import handler, { ACTOR_ID_FIELDS, fullPermissionMap } from '../api/services';
import { securityAudit } from '../lib/audit';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string | string[]) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
function mockReq(action: string, payload: any, token?: string) {
    return {
        method: 'POST',
        body: { action, payload },
        headers: token ? { cookie: `myrsi_session=${token}` } : {},
    } as any;
}
// A request carrying the session token in the HttpOnly cookie, NOT the header.
function mockReqCookie(action: string, payload: any, cookieToken: string) {
    return {
        method: 'POST',
        body: { action, payload },
        headers: { cookie: `myrsi_session=${cookieToken}` },
    } as any;
}
function joinSetCookie(res: { headers: Record<string, unknown> }): string {
    const c = res.headers['Set-Cookie'];
    return Array.isArray(c) ? c.join(' ;; ') : String(c);
}

// ownerId here is an auth_user_id; the owner-bypass compares ctx.ownerId === user.auth_user_id.
const ORG_B = 'org-B';
const TENANT_B = { type: 'TENANT', organizationId: ORG_B, ownerId: 'ownerB-auth', slug: 'orgb' };

// A non-owner member of org-B holding intel:create.
const memberB = {
    id: 42,
    organizationId: ORG_B,
    role: 'Member',
    permissions: ['intel:create', 'intel:view'],
    auth_user_id: 'memberB-auth',
};
// A non-owner member of org-B holding NO intel perms.
const clientB = {
    id: 7,
    organizationId: ORG_B,
    role: 'Client',
    permissions: [],
    auth_user_id: 'clientB-auth',
};

beforeEach(() => {
    h.ctx = TENANT_B;
    h.decoded = null;
    h.user = null;
    h.platformSettings = {};
    h.received = null;
    h.calls = { create_report: 0, unmapped: 0, user_probe: 0, public_probe: 0 };
    vi.mocked(securityAudit).mockClear();
});

describe('(a) tenant isolation — org-A JWT against an org-B tenant ctx → 403', () => {
    it('an authed user whose organizationId !== ctx.organizationId is denied, action never runs', async () => {
        // Token is valid (decodes to a real user) but the user belongs to org-A
        // while the resolved tenant context is org-B.
        h.decoded = { userId: 99 };
        h.user = { ...memberB, organizationId: 'org-A', auth_user_id: 'memberA-auth' };
        const res = mockRes();
        await handler(mockReq('intel:create_report', { foo: 1 }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/do not have access to this organization/i);
        // The cross-tenant request must not reach the handler.
        expect(h.calls.create_report).toBe(0);
    });
});

describe('(b) crafted payload.organizationId is overwritten by the authed ctx org', () => {
    it('a lied organizationId in the body is replaced with ctx.organizationId before the handler sees it', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(
            mockReq('intel:create_report', { organizationId: 'org-ATTACKER', foo: 'bar' }, 'tok'),
            res,
        );
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
        // The handler received the AUTHED ctx org, not the attacker's value.
        expect(h.received.organizationId).toBe(ORG_B);
        expect(h.received.organizationId).not.toBe('org-ATTACKER');
        // Non-identity fields pass through untouched.
        expect(h.received.foo).toBe('bar');
    });
});

describe('(c) every ACTOR_ID_FIELD + userId is forced to the authed user id', () => {
    it('a body that lies about each actor-identity field is rewritten to user.id', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;

        // Build a payload that lies about EVERY actor-id field (and userId) with a
        // value that is NOT the authed user. If the dispatcher ever stops forcing
        // one of these, that field survives and the assertion below fails.
        const LIE = 999999;
        const lyingPayload: Record<string, unknown> = { keep: 'me' };
        for (const field of ACTOR_ID_FIELDS) lyingPayload[field] = LIE;
        lyingPayload.userId = LIE;

        const res = mockRes();
        await handler(mockReq('intel:create_report', lyingPayload, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);

        // Guard against a vacuous test: the list must be non-empty and must
        // include the canonical actor field.
        expect(ACTOR_ID_FIELDS.length).toBeGreaterThan(0);
        expect(ACTOR_ID_FIELDS).toContain('userId');

        // EVERY actor-id field the body lied about is now the authed user's id.
        for (const field of ACTOR_ID_FIELDS) {
            expect(h.received[field], `${field} should be forced to authed user id`).toBe(memberB.id);
            expect(h.received[field]).not.toBe(LIE);
        }
        // userId is always injected as the authed id.
        expect(h.received.userId).toBe(memberB.id);
        // Non-actor fields untouched.
        expect(h.received.keep).toBe('me');
    });

    it('userId is injected even when the body omits it entirely', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReq('intel:create_report', { onlyData: true }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.received.userId).toBe(memberB.id);
    });
});

describe('(d) permission gate — every member needs the requiredPerm, the org owner included', () => {
    it('intel:create_report carries a real perm entry (pins the action under test as gated)', () => {
        // Load-bearing precondition: if this entry is ever removed, the action
        // becomes unmapped and the perm-denial test below would pass for the WRONG
        // reason (unmapped 403 instead of insufficient-perm 403).
        expect(fullPermissionMap['intel:create_report']).toBe('intel:create');
    });

    it('a non-owner WITHOUT intel:create is denied; the action never runs', async () => {
        h.decoded = { userId: clientB.id };
        h.user = clientB; // role Client, no perms, not the owner (auth id ≠ ctx.ownerId)
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/insufficient permissions/i);
        expect(h.calls.create_report).toBe(0);
    });

    it('a non-owner WITH intel:create is allowed; the action runs', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });

    it('a member whose auth id equals the org owner id gains nothing: the SAME action is refused with no perms', async () => {
        // There is no owner bypass. auth_user_id === ctx.ownerId opens nothing.
        h.decoded = { userId: 1 };
        h.user = {
            id: 1,
            organizationId: ORG_B,
            role: 'Member',
            permissions: [], // no intel:create
            auth_user_id: TENANT_B.ownerId, // === ctx.ownerId, which grants nothing
        };
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/insufficient permissions/i);
        expect(h.calls.create_report).toBe(0);
    });
});

describe('(e) fail-closed — a protected action absent from fullPermissionMap cannot dispatch', () => {
    it('intel:__test_unmapped (registered, intel: prefix, no map entry) → 403 for a non-owner', async () => {
        // Precondition: the action IS registered (so the 400 "invalid action"
        // branch does not fire) but has NO permission-map entry.
        expect('intel:__test_unmapped' in fullPermissionMap).toBe(false);

        h.decoded = { userId: memberB.id };
        h.user = memberB; // even WITH intel perms, an unmapped action must fail closed
        const res = mockRes();
        await handler(mockReq('intel:__test_unmapped', {}, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/insufficient permissions/i);
        expect(h.calls.unmapped).toBe(0);
    });

    it('the org owner is refused the unmapped action too: the fail-closed default holds everyone', async () => {
        h.decoded = { userId: 1 };
        h.user = {
            id: 1,
            organizationId: ORG_B,
            role: 'Member',
            permissions: [],
            auth_user_id: TENANT_B.ownerId,
        };
        const res = mockRes();
        await handler(mockReq('intel:__test_unmapped', {}, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.unmapped).toBe(0);
    });
});

describe('(f) starcomms is TENANT-only — cross-context org cannot be driven', () => {
    it('a starcomms:* action on a non-TENANT (portal/unknown) ctx is 403, even for a radio:manage holder with a crafted org', async () => {
        // On a non-TENANT ctx the dispatcher does NOT force payload.organizationId,
        // so without this guard a crafted org id would reach the handler and drive
        // another org's shard. The guard must fire regardless of permission.
        h.ctx = { type: 'PORTAL', organizationId: undefined, ownerId: 'ownerX', slug: 'manage' };
        h.decoded = { userId: memberB.id };
        h.user = { ...memberB, organizationId: ORG_B, permissions: ['radio:manage'] };
        const res = mockRes();
        await handler(mockReq('starcomms:status', { organizationId: 'org-VICTIM' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/only available within an organization/i);
    });
});

describe('(g) ALL org-scoped (protected) actions are TENANT-only — generalized cross-context deny (fix B)', () => {
    // PORTAL (the server settings) and LANDING (myrsi.org) reach the dispatcher body;
    // UNKNOWN is 404'd earlier. A protected action on either, with a crafted org and
    // even a matching home-org permission, must be denied before dispatch.
    it.each(['PORTAL', 'LANDING'])('a protected action on a %s ctx with a crafted org → 403, handler never runs', async (ctxType) => {
        h.ctx = { type: ctxType, organizationId: undefined, ownerId: 'ownerX', slug: 'x' };
        h.decoded = { userId: memberB.id };
        h.user = { ...memberB, organizationId: ORG_B, permissions: ['intel:create'] };
        const res = mockRes();
        await handler(mockReq('intel:create_report', { organizationId: 'org-VICTIM', foo: 1 }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/only available within an organization/i);
        expect(h.calls.create_report).toBe(0);
    });
});

describe('(h) non-protected authed actions are org-pinned to the caller on non-TENANT (fix A)', () => {
    it('user:* on a PORTAL ctx ignores a crafted org and pins to the authed user home org', async () => {
        h.ctx = { type: 'PORTAL', organizationId: undefined, ownerId: 'ownerX', slug: 'manage' };
        h.decoded = { userId: memberB.id };
        h.user = { ...memberB, organizationId: ORG_B };
        const res = mockRes();
        await handler(mockReq('user:__test_probe', { organizationId: 'org-VICTIM', foo: 'bar' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.user_probe).toBe(1);
        expect(h.received.organizationId).toBe(ORG_B);            // pinned to the caller's own org
        expect(h.received.organizationId).not.toBe('org-VICTIM'); // crafted value discarded
        expect(h.received.foo).toBe('bar');                       // non-identity field untouched
    });

    it('a user with no home org gets no surviving client org (fails closed)', async () => {
        h.ctx = { type: 'PORTAL', organizationId: undefined, ownerId: 'ownerX', slug: 'manage' };
        h.decoded = { userId: memberB.id };
        h.user = { ...memberB, organizationId: undefined };
        const res = mockRes();
        await handler(mockReq('user:__test_probe', { organizationId: 'org-VICTIM' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.received.organizationId).not.toBe('org-VICTIM');
        expect(h.received.organizationId).toBeUndefined();
    });
});

describe('(i) PUBLIC_ACTIONS short-circuit before the new gates (signup/OAuth path stays safe)', () => {
    it('a public action on a non-TENANT ctx with NO token still runs', async () => {
        h.ctx = { type: 'LANDING' };
        h.decoded = null;
        h.user = null;
        const res = mockRes();
        await handler(mockReq('system:get_push_config', {}), res); // no token
        expect(res.statusCode).toBe(200);
        expect(h.calls.public_probe).toBe(1);
    });
});

describe('(j) inherited prototype members are NOT dispatchable', () => {
    it.each(['toString', 'constructor', 'hasOwnProperty', '__proto__'])('a valid session dispatching "%s" → 400 Invalid action', async (proto) => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReq(proto, {}, 'tok'), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toMatch(/invalid action/i);
    });
});

// An action name the dispatcher does not know was written whole into the error log (4 MB a request).
describe('(j2) an unknown action name reaches the log bounded, and an oversize one never reaches it', () => {
    async function loggedLines(run: () => Promise<unknown>): Promise<string[]> {
        const { refreshLogLevel } = await import('../lib/log');
        const saved = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'debug';
        refreshLogLevel();
        const lines: string[] = [];
        const out = vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { lines.push(String(c)); return true; });
        const err = vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => { lines.push(String(c)); return true; });
        try {
            await run();
        } finally {
            out.mockRestore();
            err.mockRestore();
            if (saved === undefined) delete process.env.LOG_LEVEL; else process.env.LOG_LEVEL = saved;
            refreshLogLevel();
        }
        return lines;
    }

    it('a name no action has is logged as its first 64 characters and its length', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        const lines = await loggedLines(() => handler(mockReq('zq9:nope', {}, 'tok'), res));
        expect([res.statusCode, res.body]).toEqual([400, { message: 'Invalid action' }]);
        const record = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((r) => r.msg === 'invalid action');
        expect(record).toMatchObject({ action: 'zq9:nope', actionLength: 8 });
    });

    it('a name longer than every action, live or retired, is refused in the same words before anything logs it', async () => {
        const { actions, RETIRED_ACTION_WORDS } = await import('../api/services');
        const longest = Math.max(...[...Object.keys(actions), ...Object.keys(RETIRED_ACTION_WORDS)].map((k) => k.length));
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        for (const name of [`zq9:${'Z'.repeat(longest)}`, `zq9:${'Z'.repeat(1024 * 1024)}`]) {
            const res = mockRes();
            const lines = await loggedLines(() => handler(mockReq(name, {}, 'tok'), res));
            expect([res.statusCode, res.body]).toEqual([400, { message: 'Invalid action' }]);
            expect(lines.filter((l) => l.includes('zq9'))).toEqual([]);
        }
        // The longest live name and the longest retired one still reach their gates: neither is refused as too long.
        const longestOf = (names: string[]) => names.reduce((a, k) => (k.length > a.length ? k : a), '');
        for (const name of [longestOf(Object.keys(actions)), longestOf(Object.keys(RETIRED_ACTION_WORDS))]) {
            const res = mockRes();
            await handler(mockReq(name, {}, 'tok'), res);
            expect(res.body, name).not.toEqual({ message: 'Invalid action' });
        }
    });
});

describe('Read from cookie + set/clear on the response', () => {
    it('authenticates from the session COOKIE when there is no Authorization header', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReqCookie('intel:create_report', {}, 'cookie-token'), res);
        // 200 proves the token was extracted from the cookie — else it 401s "Missing token".
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });

    // Production never writes the plain name (reqSecure is forced there, so every session cookie it issues is the
    // __Host- one), and a plain cookie a sibling subdomain could plant is no session. Outside production the plain
    // name still authenticates (the case above): plain-http development can set no other.
    it('in production a plain-named session cookie is no session (401, the action never runs); the __Host- one is', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('APP_URL', 'https://ops.myrsi.org');
        try {
            h.decoded = { userId: memberB.id };
            h.user = memberB;
            const plain = mockRes();
            await handler(mockReqCookie('intel:create_report', {}, 'cookie-token'), plain);
            expect(plain.statusCode).toBe(401);
            expect(h.calls.create_report).toBe(0);

            const prefixed = mockRes();
            await handler({
                method: 'POST',
                body: { action: 'intel:create_report', payload: {} },
                headers: { cookie: 'myrsi_session=planted; __Host-myrsi_session=cookie-token' },
            } as any, prefixed);
            expect(prefixed.statusCode).toBe(200);
            expect(h.calls.create_report).toBe(1);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    // The writer is keyed on the ACTION now (SESSION_COOKIE_ACTIONS), so a
    // token-bearing result from an unlisted action must be ignored. The issue path —
    // the two real login actions, which are PUBLIC and so never reach this
    // authenticated dispatch — is covered behaviourally in
    // tests/sessionCookieActions.test.ts.
    it('IGNORES a token-bearing result from a non-allowlisted action', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReq('user:__test_token', {}, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(joinSetCookie(res)).not.toContain('myrsi_session=');
    });

    it('CLEARS the session cookie on user:logout', async () => {
        h.decoded = { userId: memberB.id };
        h.user = memberB;
        const res = mockRes();
        await handler(mockReq('user:logout', {}, 'tok'), res);
        expect(joinSetCookie(res)).toMatch(/myrsi_session=;/);
        expect(joinSetCookie(res)).toContain('Max-Age=0');
    });
});

describe('(k) failed-auth 401s are audited', () => {
    it('an undecodable token that also fails the supabase fallback → 401 + auth.token.invalid audit', async () => {
        h.decoded = null; // verifyToken null → supabase fallback (mock returns an error)
        h.user = null;
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'bad-token'), res);
        expect(res.statusCode).toBe(401);
        expect(res.body.message).toMatch(/invalid token/i);
        expect(vi.mocked(securityAudit)).toHaveBeenCalledWith(expect.objectContaining({ event: 'auth.token.invalid', outcome: 'denied' }));
    });

    it('a decodable token whose user does not exist → 401 + auth.user.not_found audit', async () => {
        h.decoded = { userId: 12345 };
        h.user = null; // getUserById / getUserByAuthId both return null
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(401);
        expect(res.body.message).toMatch(/user account not found/i);
        expect(vi.mocked(securityAudit)).toHaveBeenCalledWith(expect.objectContaining({ event: 'auth.user.not_found', outcome: 'denied' }));
    });
});

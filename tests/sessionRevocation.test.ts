import { describe, it, expect, vi, beforeEach } from 'vitest';

// Dispatcher-level regression tests for PER-USER session revocation
// (api/services.ts). A stateless HMAC session token is rejected when it was
// issued BEFORE the authenticated user's `tokensValidFrom` watermark — set by
// admin:revoke_user_sessions, or stamped on soft-delete/removal in deleteUser().
// This is the per-user analogue of the platform-wide force_logout check.
//
// Harness mirrors servicesDispatchGate.test.ts: a spy action lets us observe
// whether the gate let the request through (action ran) or refused before
// dispatch (action never ran). `tokenIssuedAt` is made controllable per test so
// we can place the token's issue time before/after the watermark.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    issuedAt: new Date(0),
    user: null as any,
    platformSettings: {} as any,
    sbUser: null as any, // what Supabase Auth would answer for the bearer, were it asked
    sbAsked: 0,
    received: null as any,
    calls: { create_report: 0 },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));

// verifyToken returns our decoded HMAC token (or null: a token that is not ours);
// tokenIssuedAt is controllable so each test pins the token's issue time.
// Keep the REAL evaluateSessionRevocation (the shared helper the dispatcher,
// portal, and query paths all use) — only the token-decoding fns are stubbed so
// each test can pin the issue time / path it exercises.
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: () => h.decoded,
        tokenIssuedAt: () => h.issuedAt,
    };
});

vi.mock('../lib/db', () => ({
    // intel: is Client-denied by the system Client ROLE ID, so the dispatcher asks; nobody here is a Client.
    isClientCaller: async () => false,
    supabase: {
        auth: {
            getUser: async () => {
                h.sbAsked++;
                return h.sbUser
                    ? { data: { user: h.sbUser }, error: null }
                    : { data: { user: null }, error: { message: 'no' } };
            },
        },
    },
    getPlatformSettings: async () => h.platformSettings,
    // Derived from the SAME fixture, so these tests still drive the watermark.
    getSessionRevocationWatermark: async () => ({ timestamp: h.platformSettings?.force_logout_timestamp ?? null, degraded: false }),
    getUserById: async (_id: any) => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async (_a: any, _o?: any) => h.user,
    hasFeature: async () => true,
    // The gate reads isModuleOn (registry default).
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    getFullOperationDetails: async () => null,
    // Not-banned by default; the dispatcher's org-ban gate runs before dispatch.
    findActiveBan: async () => null,
    // The enforcement gate reads this on every authed request and fails closed (503) when
    // it is missing — a clear org here keeps these cases about what they test.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));

vi.mock('../api/actions/intel', () => ({
    intelActions: {
        'intel:create_report': async (payload: any) => {
            h.calls.create_report++;
            h.received = payload;
            return { ok: true };
        },
    },
}));

import handler from '../api/services';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
function mockReq(action: string, payload: any, token?: string) {
    return {
        method: 'POST',
        body: { action, payload },
        headers: token ? { cookie: `myrsi_session=${token}` } : {},
    } as any;
}

const ORG_B = 'org-B';
const TENANT_B = { type: 'TENANT', organizationId: ORG_B, ownerId: 'ownerB-auth', slug: 'orgb' };

// A non-owner member of org-B holding intel:create (so the perm gate passes and
// only the revocation gate is under test).
const memberB = {
    id: 42,
    organizationId: ORG_B,
    role: 'Member',
    permissions: ['intel:create', 'intel:view'],
    auth_user_id: 'memberB-auth',
};

beforeEach(() => {
    h.ctx = TENANT_B;
    h.decoded = { userId: memberB.id };
    h.issuedAt = new Date('2026-06-15T00:00:00.000Z');
    h.user = { ...memberB, tokensValidFrom: null };
    h.platformSettings = {};
    h.sbUser = null;
    h.sbAsked = 0;
    h.received = null;
    h.calls = { create_report: 0 };
});

describe('per-user session revocation gate', () => {
    it('a token issued BEFORE the watermark is rejected (401 force_logout); the action never runs', async () => {
        h.issuedAt = new Date('2026-06-01T00:00:00.000Z');     // issued earlier…
        h.user = { ...memberB, tokensValidFrom: '2026-06-10T00:00:00.000Z' }; // …than the revoke
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(401);
        expect(res.body.force_logout).toBe(true);
        expect(h.calls.create_report).toBe(0);
    });

    it('a token issued AFTER the watermark is allowed (the user already re-logged-in)', async () => {
        h.issuedAt = new Date('2026-06-15T00:00:00.000Z');     // issued after the revoke
        h.user = { ...memberB, tokensValidFrom: '2026-06-10T00:00:00.000Z' };
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });

    it('no watermark (tokensValidFrom null) ⇒ the token is accepted', async () => {
        h.user = { ...memberB, tokensValidFrom: null };
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });

    it('issued-at EQUAL to the watermark is NOT revoked (strict-less-than boundary)', async () => {
        const t = '2026-06-10T00:00:00.000Z';
        h.issuedAt = new Date(t);
        h.user = { ...memberB, tokensValidFrom: t };
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.create_report).toBe(1);
    });

    // The Supabase-token fallback that once had to be held to these watermarks is gone (the keyless browser C): a token
    // that is not ours is refused before any watermark, whoever would vouch for it (tests/foreignBearer.test.ts).
    it('a Supabase token is refused outright: no watermark is needed, nothing is asked of Supabase Auth, the action never runs', async () => {
        h.decoded = null;
        h.sbUser = { id: 'memberB-auth' };
        const res = mockRes();
        await handler(mockReq('intel:create_report', {}, 'tok'), res);
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'Unauthorized: Invalid token signature' });
        expect(h.sbAsked).toBe(0);
        expect(h.calls.create_report).toBe(0);
    });
});

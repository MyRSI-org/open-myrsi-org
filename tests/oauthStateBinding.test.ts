import { describe, it, expect, vi, beforeEach } from 'vitest';

// End-to-end regression tests for the POST /api/services SERVER-SIDE OAuth CSRF
// binding (Tier B). This pins the server half in api/services.ts.
//
//   - auth:begin_oauth mints a nonce, returns it, and sets an HttpOnly cookie.
//   - auth:discord_callback REFUSES (403, fail-closed) unless the request
//     carries a matching nonce AND the matching cookie — so a forged/bare
//     callback can't reach the code-exchange handler even if the client check
//     is bypassed.
//
// Mirrors tests/servicesDispatchGate.test.ts: the real cookie helpers run; the
// discord_callback handler is a SPY so we can assert it never runs on refusal.

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-B', ownerId: 'ownerB-auth', slug: 'orgb' } as any,
    // Captures the payload the (spied) callback handler received, and how many
    // times it ran. 0 ⇒ the CSRF gate refused before dispatch.
    received: null as any,
    calls: { callback: 0 },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => null, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db', () => ({
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => null,
    resolveActingUser: async (u: any) => u,
}));
// Deterministic: don't let the per-IP auth limiter interfere across cases.
vi.mock('../lib/authRateLimit', () => ({
    checkAuthRateLimit: () => ({ ok: true }),
    // services.ts builds a per-user limiter at module load; a no-op stub keeps this
    // OAuth-state test deterministic (never throttles).
    createRateLimiter: () => ({ check: () => ({ ok: true, retryAfter: 0 }), _reset: () => undefined, _bucketCount: () => 0 }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));

// Spy the code-exchange handler so we can prove it NEVER runs when the CSRF gate
// refuses, and DOES run on a valid round-trip. (begin_oauth is handled inline by
// the dispatcher and never dispatches to an action.)
vi.mock('../api/actions/auth', () => ({
    authActions: {
        'auth:discord_callback': async (payload: any) => {
            h.calls.callback++;
            h.received = payload;
            return { user: { id: 1 }, token: 'jwt', isNewUser: false };
        },
    },
}));

import handler from '../api/services';
import { OAUTH_STATE_COOKIE } from '../lib/oauthStateCookie';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string | string[]) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k]; // applySessionCookie reads Set-Cookie to append
    return res;
}
function mockReq(action: string, payload: any, cookie?: string) {
    return {
        method: 'POST',
        body: { action, payload },
        headers: cookie ? { cookie } : {},
    } as any;
}

beforeEach(() => {
    h.received = null;
    h.calls = { callback: 0 };
});

describe('auth:begin_oauth', () => {
    it('returns a nonce and sets the HttpOnly state cookie', async () => {
        const res = mockRes();
        await handler(mockReq('auth:begin_oauth', {}), res);
        expect(res.statusCode).toBe(200);
        const nonce = res.body?.data?.nonce;
        expect(typeof nonce).toBe('string');
        expect(nonce.length).toBeGreaterThan(0);
        const setCookie = res.headers['Set-Cookie'];
        expect(setCookie).toContain(`${OAUTH_STATE_COOKIE}=`);
        expect(setCookie).toContain('HttpOnly');
        expect(setCookie).toContain('SameSite=Lax');
        // Minting a nonce must never dispatch a real action.
        expect(h.calls.callback).toBe(0);
    });
});

describe('auth:discord_callback — server-side CSRF gate (fail-closed)', () => {
    it('refuses when no state cookie is present', async () => {
        const res = mockRes();
        await handler(mockReq('auth:discord_callback', { code: 'X', redirectUri: 'r', oauthNonce: 'n' }), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('OAUTH_STATE_INVALID');
        expect(h.calls.callback).toBe(0);
        // The one-time cookie is cleared even on refusal.
        // Set-Cookie is now an ARRAY: on https the nonce is cleared under both the
        // __Host- name and the pre-rollout plain one, or a captured nonce stays
        // replayable under whichever name was left behind.
        expect(String(res.headers['Set-Cookie'])).toContain('Max-Age=0');
    });

    it('refuses when the cookie and the presented nonce mismatch', async () => {
        const res = mockRes();
        await handler(
            mockReq('auth:discord_callback', { code: 'X', redirectUri: 'r', oauthNonce: 'attacker' }, `${OAUTH_STATE_COOKIE}=victim`),
            res,
        );
        expect(res.statusCode).toBe(403);
        expect(h.calls.callback).toBe(0);
    });

    it('refuses when the presented nonce is missing even though a cookie exists', async () => {
        const res = mockRes();
        await handler(
            mockReq('auth:discord_callback', { code: 'X', redirectUri: 'r' }, `${OAUTH_STATE_COOKIE}=victim`),
            res,
        );
        expect(res.statusCode).toBe(403);
        expect(h.calls.callback).toBe(0);
    });

    it('proceeds to the code exchange when the cookie matches the presented nonce', async () => {
        const res = mockRes();
        await handler(
            mockReq('auth:discord_callback', { code: 'X', redirectUri: 'r', oauthNonce: 'good' }, `${OAUTH_STATE_COOKIE}=good`),
            res,
        );
        expect(res.statusCode).toBe(200);
        expect(h.calls.callback).toBe(1);
        expect(h.received.code).toBe('X');
    });

    it('full round-trip: begin mints a nonce, callback with that nonce as cookie + body passes', async () => {
        const beginRes = mockRes();
        await handler(mockReq('auth:begin_oauth', {}), beginRes);
        const nonce: string = beginRes.body.data.nonce;

        const cbRes = mockRes();
        await handler(
            mockReq('auth:discord_callback', { code: 'X', redirectUri: 'r', oauthNonce: nonce }, `${OAUTH_STATE_COOKIE}=${nonce}`),
            cbRes,
        );
        expect(cbRes.statusCode).toBe(200);
        expect(h.calls.callback).toBe(1);
    });
});

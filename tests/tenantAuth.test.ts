import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mirrors the dispatcher's auth invariants; locks authenticateTenantRequest to the
// same deny/allow behaviour (invalid token, cross-org, revoked session).
const h = vi.hoisted(() => ({
    verifyToken: vi.fn(),
    tokenIssuedAt: vi.fn(() => new Date('2020-01-01T00:00:00Z')),
    evaluateSessionRevocation: vi.fn(() => ({ revoked: false } as { revoked: boolean; reason?: string })),
    getUserById: vi.fn(),
    getPlatformSettings: vi.fn(async () => ({ force_logout_timestamp: null })),
    getSessionRevocationWatermark: vi.fn(async () => ({ timestamp: null, degraded: false })),
    getUser: vi.fn(),
    securityAudit: vi.fn(),
}));
vi.mock('../lib/auth', async (orig) => ({
    tokenMemberBinding: (await orig<typeof import('../lib/auth')>()).tokenMemberBinding,
    verifyToken: h.verifyToken,
    tokenIssuedAt: h.tokenIssuedAt,
    evaluateSessionRevocation: h.evaluateSessionRevocation,
}));
vi.mock('../lib/db', () => ({
    getUserById: h.getUserById,
    resolveActingUser: async (u: any) => u,
    getPlatformSettings: h.getPlatformSettings,
    getSessionRevocationWatermark: h.getSessionRevocationWatermark,
    supabase: { auth: { getUser: h.getUser } },
    // Not-banned by default; the org-ban gate runs on this path too.
    findActiveBan: async () => null,
}));
vi.mock('../lib/audit', () => ({ securityAudit: h.securityAudit }));
vi.mock('../lib/clientIp', () => ({ getClientIp: () => '1.2.3.4' }));

import { authenticateTenantRequest, checkSameOrigin } from '../api/tenantAuth';

const ctx = { type: 'TENANT', organizationId: 'ORG1' } as never;
const mkReq = (headers: Record<string, string> = {}) => ({ headers } as never);

beforeEach(() => {
    Object.values(h).forEach((fn) => fn.mockReset());
    h.tokenIssuedAt.mockReturnValue(new Date('2020-01-01T00:00:00Z'));
    h.evaluateSessionRevocation.mockReturnValue({ revoked: false });
    h.getPlatformSettings.mockResolvedValue({ force_logout_timestamp: null });
    // mockReset above strips the factory implementation, and the caller destructures
    // .timestamp off the result — so this needs re-arming like its sibling.
    h.getSessionRevocationWatermark.mockResolvedValue({ timestamp: null, degraded: false });
});

describe('checkSameOrigin: a cookie needs the Origin a browser always sends', () => {
    const host = { host: 'org.myrsi.org' };
    it('the same Origin passes; another host, another subdomain, null and junk are refused', () => {
        expect(checkSameOrigin(mkReq({ ...host, origin: 'https://org.myrsi.org' }))).toBeNull();
        for (const origin of ['https://evil.example', 'https://manage.myrsi.org', 'https://myrsi.org', 'null', 'junk']) {
            expect(checkSameOrigin(mkReq({ ...host, origin, cookie: 's=1' })), origin).not.toBeNull();
        }
    });
    it('no Origin: refused unless the browser marks it same-origin; an Authorization header earns nothing', () => {
        expect(checkSameOrigin(mkReq({ ...host, cookie: 's=1' }))).toBe('Missing Origin header');
        expect(checkSameOrigin(mkReq({ ...host, cookie: 's=1', 'sec-fetch-site': 'same-site' }))).toBe('Missing Origin header');
        expect(checkSameOrigin(mkReq({ ...host, cookie: 's=1', 'sec-fetch-site': 'same-origin' }))).toBeNull();
        expect(checkSameOrigin(mkReq({ ...host, authorization: 'Bearer t' }))).toBe('Missing Origin header');
        expect(checkSameOrigin(mkReq({ ...host, cookie: 's=1', authorization: 'Bearer t' }))).toBe('Missing Origin header');
    });
});

describe('authenticateTenantRequest', () => {
    it('401 when no token is presented', async () => {
        const r = await authenticateTenantRequest(mkReq(), ctx);
        expect(r).toMatchObject({ ok: false, status: 401 });
    });

    it('a session token in an Authorization header is no session: 401, never verified, the member never read', async () => {
        h.verifyToken.mockReturnValue({ userId: 5 });
        h.getUserById.mockResolvedValue({ id: 5, auth_user_id: 'a5', organizationId: 'ORG1', tokensValidFrom: null });
        const r = await authenticateTenantRequest(mkReq({ authorization: 'Bearer t' }), ctx);
        expect(r).toMatchObject({ ok: false, status: 401 });
        expect(h.verifyToken).not.toHaveBeenCalled();
        expect(h.getUserById).not.toHaveBeenCalled();
        // The same token in the cookie is the session.
        const ok = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=t' }), ctx);
        expect(ok.ok).toBe(true);
    });

    it('401 + audit for a token that is not ours, and Supabase Auth is never asked about it', async () => {
        h.verifyToken.mockReturnValue(null);
        // Supabase would vouch for it: the answer may not depend on that.
        h.getUser.mockResolvedValue({ data: { user: { id: 'sb-1' } }, error: null });
        const r = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=bad' }), ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.status).toBe(401);
        expect(h.securityAudit).toHaveBeenCalledWith(expect.objectContaining({ event: 'auth.token.invalid' }));
        expect(h.getUser).not.toHaveBeenCalled();
        expect(h.getUserById).not.toHaveBeenCalled();
    });

    it('401 + audit when the user cannot be found', async () => {
        h.verifyToken.mockReturnValue({ userId: 5 });
        h.getUserById.mockResolvedValue(null);
        const r = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=t' }), ctx);
        expect(r.ok).toBe(false);
        expect(h.securityAudit).toHaveBeenCalledWith(expect.objectContaining({ event: 'auth.user.not_found' }));
    });

    it('ok for an in-org, non-revoked HMAC session', async () => {
        h.verifyToken.mockReturnValue({ userId: 5 });
        h.getUserById.mockResolvedValue({ id: 5, auth_user_id: 'a5', organizationId: 'ORG1', tokensValidFrom: null });
        const r = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=t' }), ctx);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.user.id).toBe(5);
    });

    it('403 + audit for a cross-org user', async () => {
        h.verifyToken.mockReturnValue({ userId: 5 });
        h.getUserById.mockResolvedValue({ id: 5, auth_user_id: 'a5', organizationId: 'OTHER', tokensValidFrom: null });
        const r = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=t' }), ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.status).toBe(403);
        expect(h.securityAudit).toHaveBeenCalledWith(expect.objectContaining({ event: 'authz.cross_org.denied' }));
    });

    it('401 force_logout on a revoked session', async () => {
        h.verifyToken.mockReturnValue({ userId: 5 });
        h.getUserById.mockResolvedValue({ id: 5, auth_user_id: 'a5', organizationId: 'ORG1', tokensValidFrom: '2099-01-01T00:00:00Z' });
        h.evaluateSessionRevocation.mockReturnValue({ revoked: true, reason: 'revoked' });
        const r = await authenticateTenantRequest(mkReq({ cookie: 'myrsi_session=t' }), ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) { expect(r.status).toBe(401); expect(r.body.force_logout).toBe(true); }
        expect(h.securityAudit).toHaveBeenCalledWith(expect.objectContaining({ event: 'session.revoked' }));
    });
});

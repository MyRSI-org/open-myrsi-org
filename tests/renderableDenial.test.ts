import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Denials the client is meant to RENDER
// =============================================================================
// A plain SecurityDenial reaches the browser as HTTP 500 + a bare message. That
// is fine for "Insufficient permissions" and useless for a state the user is
// supposed to have explained to them — an org ban, with its reason and expiry.
// RenderableDenial adds a status, a machine-readable code and a payload.
//
// Two traps are pinned here, both of which silently produce an empty screen:
//   1. isOpaqueServerError() returns true for ANY object with a non-empty string
//      `code` — that is how it recognises Postgrest/Node errors. If the field
//      were named `code` instead of `clientCode`, the dispatcher would classify
//      every denial as an internal error and blank the message.
//   2. The PUBLIC action catch had no SecurityDenial branch at all, so the
//      existing platform Discord ban returned 500 and emitted NO audit record,
//      despite api/actions/auth.ts documenting the opposite.

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org' } as any,
    platformSettings: {} as any,
    thrown: null as unknown,
    audits: [] as any[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({
    securityAudit: (rec: any) => { h.audits.push(rec); },
    auditLog: vi.fn(),
}));
vi.mock('../lib/db', () => ({
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => h.platformSettings,
    getUserById: async () => null,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => null,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    getFullOperationDetails: async () => null,
}));
// auth:finalize_setup is a PUBLIC_ACTION with no OAuth-nonce precondition, which
// makes it the cleanest way to drive the public catch.
vi.mock('../api/actions/auth', () => ({
    authActions: {
        'auth:finalize_setup': async () => { throw h.thrown; },
    },
}));

const { SecurityDenial, RenderableDenial, isOpaqueServerError } = await import('../lib/errors');
const handler = (await import('../api/services')).default;

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const publicReq = () => ({ method: 'POST', body: { action: 'auth:finalize_setup', payload: {} }, headers: {} } as any);

beforeEach(() => { h.audits = []; h.thrown = null; });

describe('RenderableDenial — the shape itself', () => {
    // THE trap. Rename clientCode to code and this flips, taking the message and
    // the whole rendered screen with it.
    it('is NOT classified as an opaque server error', () => {
        const denial = new RenderableDenial('You are banned from this organization.', {
            auditEvent: 'authz.org_ban.denied',
            clientCode: 'ORG_BANNED',
            data: { ban: { reason: 'spam', expiresAt: null } },
        });
        expect(isOpaqueServerError(denial)).toBe(false);
        expect((denial as unknown as { code?: unknown }).code).toBeUndefined();
        expect(denial.clientCode).toBe('ORG_BANNED');
    });

    it('is a SecurityDenial, so it still audits through the existing catch', () => {
        const denial = new RenderableDenial('x', { auditEvent: 'authz.org_ban.denied', clientCode: 'ORG_BANNED' });
        expect(denial).toBeInstanceOf(SecurityDenial);
        expect(denial.auditEvent).toBe('authz.org_ban.denied');
        expect(denial.outcome).toBe('denied');
    });

    it('defaults to 403 — never 401, which the client turns into a hard redirect', () => {
        const denial = new RenderableDenial('x', { auditEvent: 'a.b.c', clientCode: 'X' });
        expect(denial.httpStatus).toBe(403);
    });
});

describe('public action catch — SecurityDenial is audited and refused, not 500', () => {
    it('emits ONE audit record for a plain SecurityDenial and answers 403', async () => {
        h.thrown = new SecurityDenial('This Discord account is not permitted to sign in here.', {
            auditEvent: 'authz.platform_ban.discord_denied',
            fields: {},
        });
        const res = mockRes();
        await handler(publicReq(), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This Discord account is not permitted to sign in here.');
        expect(h.audits).toHaveLength(1);
        expect(h.audits[0].event).toBe('authz.platform_ban.discord_denied');
        expect(h.audits[0].outcome).toBe('denied');
        expect(h.audits[0].action).toBe('auth:finalize_setup');
    });

    it('carries the code and payload for a RenderableDenial', async () => {
        h.thrown = new RenderableDenial('You are banned from this organization.', {
            auditEvent: 'authz.org_ban.login_denied',
            clientCode: 'ORG_BANNED',
            fields: { organizationId: 'org-1' },
            data: { ban: { reason: 'Repeated no-shows', expiresAt: '2026-09-01T00:00:00.000Z' } },
        });
        const res = mockRes();
        await handler(publicReq(), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
        expect(res.body.ban).toEqual({ reason: 'Repeated no-shows', expiresAt: '2026-09-01T00:00:00.000Z' });
        expect(res.body.message).toBe('You are banned from this organization.');
        expect(h.audits).toHaveLength(1);
        expect(h.audits[0].event).toBe('authz.org_ban.login_denied');
    });

    // Data-minimisation: the wire payload is the user's OWN ban, but the AUDIT
    // record must never carry a Discord id.
    it('audits only the non-identifying fields the denial was given', async () => {
        h.thrown = new RenderableDenial('banned', {
            auditEvent: 'authz.org_ban.login_denied',
            clientCode: 'ORG_BANNED',
            fields: { organizationId: 'org-1', userId: 42 },
            data: { ban: { reason: 'r', expiresAt: null } },
        });
        await handler(publicReq(), mockRes());
        expect(h.audits[0].organizationId).toBe('org-1');
        expect(h.audits[0].userId).toBe(42);
        expect(JSON.stringify(h.audits[0])).not.toContain('discord');
    });

    // A genuine crash must keep its old behaviour: opaque 500, logged, no audit.
    it('leaves a non-authz error on the 500 path with no audit record', async () => {
        h.thrown = new Error('kaboom');
        const res = mockRes();
        await handler(publicReq(), res);
        expect(res.statusCode).toBe(500);
        expect(h.audits).toHaveLength(0);
        expect(res.body.requestId).toBeTruthy();
    });

    it('blanks the plain { message } postgrest-js makes of a non-JSON page, which names the project host', async () => {
        h.thrown = { message: '<!DOCTYPE html><title>probe.supabase.co | 522: Connection timed out</title>' };
        const res = mockRes();
        await handler(publicReq(), res);
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe('An internal server error occurred.');
        expect(JSON.stringify(res.body)).not.toContain('supabase');
    });

    it('still blanks a raw Postgrest error rather than leaking schema detail', async () => {
        h.thrown = Object.assign(new Error('relation "users" does not exist'), { code: '42P01' });
        const res = mockRes();
        await handler(publicReq(), res);
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe('An internal server error occurred.');
    });
});

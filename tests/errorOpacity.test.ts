import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * ERROR-OPACITY guard.
 *
 * Two holes this pins shut:
 *
 *  1. lib/errors.ts classified only Postgrest/Auth/Node-syscall SHAPES.
 *     "Cannot read properties of undefined (reading 'organization_id')"; to
 *     any authenticated member. That message is assembled from our own
 *     identifiers.
 *
 *  2. An allowlist widened by msg.startsWith('Cannot' | 'This ' | 'You '
 *     | 'No ' | 'Invalid'). It also under-exposed, turning real business
 *     refusals that didn't happen to start with one of those prefixes
 *     into an opaque 500.
 *
 * api/public.ts (the unauthenticated surface) is asserted to the same standard:
 * it must answer with the SAME opaque 404 whatever the cause, so a thrown message
 * is never reflected and errors can't be used as a slug/config-state oracle.
 */

const ROOT = process.cwd();

// ---------------------------------------------------------------------------
// 1. lib/errors.ts — the classifier itself (unmocked)
// ---------------------------------------------------------------------------

describe('isOpaqueServerError — native engine errors (the shared fix)', () => {
    it('flags a TypeError — the exact message the old "Cannot" prefix waved through', async () => {
        const { isOpaqueServerError } = await import('../lib/errors');
        const err = new TypeError("Cannot read properties of undefined (reading 'organization_id')");
        expect(isOpaqueServerError(err)).toBe(true);
    });

    it('flags every native engine error constructor', async () => {
        const { isOpaqueServerError } = await import('../lib/errors');
        const natives: Error[] = [
            new TypeError('x.map is not a function'),
            new RangeError('Invalid array length'),
            new ReferenceError('supabse is not defined'),
            new SyntaxError('Unexpected token < in JSON at position 0'),
            new EvalError('nope'),
            new URIError('URI malformed'),
            new AggregateError([new Error('a')], 'All promises were rejected'),
        ];
        for (const err of natives) {
            expect(isOpaqueServerError(err), `${err.name} must be opaque`).toBe(true);
        }
    });

    it('flags a name-only native shape (cross-realm / vm boundary, instanceof false)', async () => {
        const { isOpaqueServerError } = await import('../lib/errors');
        // undici surfaces `TypeError: fetch failed` from another realm; a worker
        // thread does the same. instanceof is false there, so the name check has
        // to carry it.
        expect(isOpaqueServerError({ name: 'TypeError', message: 'fetch failed' })).toBe(true);
        // The name check itself: an Error that only says it is one (any plain object is opaque already).
        expect(isOpaqueServerError(Object.assign(new Error('fetch failed'), { name: 'TypeError' }))).toBe(true);
    });

    it('still does NOT flag the deliberate business-error idiom (no over-blocking)', async () => {
        const { isOpaqueServerError } = await import('../lib/errors');
        // These are repo-authored user-facing copy thrown as plain Errors. Every
        // tier — Client, Member, Dispatcher, Admin, org owner — depends on seeing
        // them, so the fix must not swallow any of them.
        const businessCopy = [
            'Unauthorized',
            'Organization not found',
            'MEMBER_CAP_EXCEEDED',
            'You cannot transfer an organization to yourself.',
            'This transfer has expired. Ask the previous owner to start a new one.',
            'Cannot delete: this account owns 2 organization(s). Delete or transfer them first.',
            'No customer found with that email.',
            'Invalid slug format. Must be 3-32 characters.',
            'Too many transfer lookups. Please wait a moment and try again.',
            'A transfer is already pending for this organization.',
        ];
        for (const msg of businessCopy) {
            expect(isOpaqueServerError(new Error(msg)), msg).toBe(false);
        }
    });

    it('flags an outside service error by its shape, with or without a code', async () => {
        const { isOpaqueServerError } = await import('../lib/errors');
        expect(isOpaqueServerError(Object.assign(new Error('Plain words from upstream.'), { statusCode: 503 }))).toBe(true);
        expect(isOpaqueServerError(Object.assign(new Error('Plain words from upstream.'), { raw: {} }))).toBe(true);
        expect(isOpaqueServerError(Object.assign(new Error('Plain words from upstream.'), { type: 'StripeAPIError' }))).toBe(true);
        // A business refusal stays words.
        expect(isOpaqueServerError(new Error('Your plan could not be changed. Try again in a moment.'))).toBe(false);
    });

    it('still does NOT flag SecurityDenial / RenderableDenial (their message IS the client copy)', async () => {
        const { isOpaqueServerError, SecurityDenial, RenderableDenial } = await import('../lib/errors');
        expect(isOpaqueServerError(
            new SecurityDenial('That role does not belong to this organization.', { auditEvent: 'authz.cross_org.denied' }),
        )).toBe(false);
        expect(isOpaqueServerError(
            new RenderableDenial('You are banned.', { auditEvent: 'authz.org_ban.denied', clientCode: 'ORG_BANNED' }),
        )).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// 2. The dispatcher catch-all, driven end to end
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
    /** Thrown by the mocked db.getPlatformSettings when set (drives the catch-all). */
    settingsThrow: null as unknown,
    isAdmin: true,
}));

vi.mock('../lib/db/common', () => ({ supabase: { from: () => ({}) }, broadcastToOrg: () => {} }));
vi.mock('../lib/db', () => ({
    supabase: {
        from: () => ({}),
        auth: { getUser: async () => ({ data: { user: { id: 'auth-uid-1', email: 'owner@example.com', email_confirmed_at: '2026-01-01T00:00:00Z', identities: [{ provider: 'discord' }] } }, error: null }) },
    },
    broadcastToOrg: () => {},
    getSystemRoles: async () => ({}),
    // platform:get_settings surfaces this throw to the catch-all under test. The
    // force-logout watermark no longer reads through here: getSessionRevocationWatermark
    // owns that read and absorbs its own failures (lib/db/platform.ts), so it is stubbed
    // separately rather than sharing the throw.
    getPlatformSettings: async () => {
        if (h.settingsThrow) throw h.settingsThrow;
        return { force_logout_timestamp: null };
    },
    // platform:get_settings — the action this file drives to reach the catch-all — reads
    // through the origin-carrying variant now, so the injected throw has to live here too.
    getPlatformSettingsWithOrigin: async () => {
        if (h.settingsThrow) throw h.settingsThrow;
        return { settings: { force_logout_timestamp: null }, origin: 'fresh' };
    },
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getPlatformUserSessionFacts: async () => ({ tokensValidFrom: null, suspended: false }),
    getPlatformUserTokensValidFrom: async () => null,
    isPlatformUserSuspended: async () => false,
    recordAdminAction: async () => {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {} }));

function mockRes() {
    const r: any = { statusCode: 0, body: undefined as any, headers: {} as Record<string, string> };
    r.setHeader = (k: string, v: string) => { r.headers[k] = v; return r; };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: any) => { r.body = b; return r; };
    return r;
}

beforeEach(() => {
    h.settingsThrow = null;
    h.isAdmin = true;
});

// ---------------------------------------------------------------------------
// 3. Source-level drift guards
// ---------------------------------------------------------------------------

describe('source drift guards', () => {
    const publicSrc = readFileSync(join(ROOT, 'api/public.ts'), 'utf8');

    it('api/public.ts (unauthenticated) never puts an error value in a response body', () => {
        // Every catch on the public surface must funnel into the shared, identical
        // notFound(res) — no message, no code, no cause, so nothing distinguishes a
        // crash from a genuinely-missing slug.
        expect(publicSrc).not.toMatch(/res[^\n]*\.(json|send)\([^)]*\b(?:e|err|error)\b(?:\?)?\.(message|code|details|hint)/);
        const catchIdxs = [...publicSrc.matchAll(/\bcatch\s*\(/g)].map((m) => m.index as number);
        expect(catchIdxs.length, 'expected api/public.ts to still have its catch blocks').toBeGreaterThanOrEqual(1);
        for (const i of catchIdxs) {
            expect(publicSrc.slice(i, i + 300), `catch at offset ${i} must answer with notFound(res)`).toContain('notFound(res)');
        }
    });
});

// ---------------------------------------------------------------------------
// 4. api/public.ts — the unauthenticated surface, driven end to end
// ---------------------------------------------------------------------------

vi.mock('../lib/db/public', () => ({
    getPublicPageData: async () => { throw new TypeError("Cannot read properties of null (reading 'publicPageConfig')"); },
    // api/public.ts reads through the cached loader — the same crash, on the export it calls.
    getPublicPageCached: async () => { throw new TypeError("Cannot read properties of null (reading 'publicPageConfig')"); },
    getPublicStatsForOrg: async () => ({}),
    getPublicFeaturedTestimonials: async () => [],
    getPublicServicesForOrg: async () => [],
}));
vi.mock('../lib/db/platform', () => ({
    getPlatformSettings: async () => { throw Object.assign(new Error('relation "platform_settings" does not exist'), { code: '42P01' }); },
}));

import publicHandler from '../api/public';

describe('api/public.ts — unauthenticated surface stays opaque', () => {
    it('answers a crashing org-page read with the same bare 404 as a missing slug', async () => {
        const res = mockRes();
        await publicHandler({ method: 'GET', query: { resource: 'page', slug: 'some-org' } } as any, res);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ error: 'not_found' });
        expect(JSON.stringify(res.body)).not.toContain('publicPageConfig');
        expect(res.headers['Cache-Control']).toBe('no-store');
    });

    it('answers a crashing platform-settings read on news with the same bare 404', async () => {
        const res = mockRes();
        await publicHandler({ method: 'GET', query: { resource: 'news' } } as any, res);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ error: 'not_found' });
        expect(JSON.stringify(res.body)).not.toContain('platform_settings');
    });

    it('rejects a non-GET without echoing anything about the request', async () => {
        const res = mockRes();
        await publicHandler({ method: 'POST', query: {} } as any, res);
        expect(res.statusCode).toBe(405);
        expect(res.body).toEqual({ error: 'method_not_allowed' });
    });
});

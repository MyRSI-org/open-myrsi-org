// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Alliances profile upload (`?for=alliance`) retires. Identity's logo and banner upload under `branding` and
// `public-page`. The retired target answers 410 in words, with its code, before a byte of the body is read and before
// anything is stored; an unknown target is still the 404 it always was.
// =============================================================================

const h = vi.hoisted(() => ({
    user: null as unknown,
    bodyReads: 0,
    stored: [] as unknown[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org', suspended: false }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 6 }), tokenIssuedAt: () => new Date() };
});
vi.mock('../lib/db', async () => {
    const { moduleOn } = await import('../lib/modules');
    return {
        isClientCaller: async () => false,
        isClientCallerFailOpen: async () => false,
        isClientCallerFailClosed: async () => false,
        getUserById: async () => h.user,
        resolveActingUser: async (u: unknown) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        isModuleOn: async (_org: string, feature: string) => moduleOn({}, feature),
        getOrgFeatures: async () => ({}),
        isGovernmentEnabled: async () => false,
    };
});
vi.mock('../lib/uploadBody', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/uploadBody')>();
    return {
        ...actual,
        readUploadBody: async (...args: Parameters<typeof actual.readUploadBody>) => { h.bodyReads += 1; return actual.readUploadBody(...args); },
    };
});
vi.mock('../lib/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/storage')>();
    return {
        ...actual,
        uploadOrgMedia: async (organizationId: string, feature: string) => {
            h.stored.push({ organizationId, feature });
            return { url: 'https://media.test/x.webp', key: `org/${organizationId}/${feature}/x.webp`, visibility: 'public' as const };
        },
    };
});

const orgUploadHandler = (await import('../api/orgUpload')).default;
const { RETIRED_ALLIANCE_UPLOAD_WORDS } = await import('../api/orgUpload');
const { ORG_MEDIA_FEATURES } = await import('../lib/storage');
const { FEATURE_UPLOAD_PERMS } = await import('../api/orgUploadPerms');

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as Record<string, unknown> & { statusCode: number; body: unknown };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { (res.headers as Record<string, unknown>)[k] = v; return res; };
    res.getHeader = (k: string) => (res.headers as Record<string, unknown>)[k];
    return res;
}

async function upload(feature: string) {
    const res = mockRes();
    await orgUploadHandler({
        method: 'POST',
        query: { for: feature },
        headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org', origin: 'https://org.myrsi.org', 'content-type': 'image/png' },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    } as never, res as never);
    return res;
}

beforeEach(() => {
    h.user = { id: 6, auth_user_id: 'member-auth', organizationId: 'org-1', role: 'Member', permissions: ['alliance:view', 'alliance:manage', 'admin:config:branding'], tokensValidFrom: null, discordId: null };
    h.bodyReads = 0;
    h.stored = [];
});

describe('the retired Alliances profile upload', () => {
    it('?for=alliance answers 410 in words with its code; no body read, nothing stored', async () => {
        const res = await upload('alliance');
        expect(res.statusCode).toBe(410);
        expect(res.body).toEqual({ success: false, code: 'UPLOAD_RETIRED', message: RETIRED_ALLIANCE_UPLOAD_WORDS });
        expect(RETIRED_ALLIANCE_UPLOAD_WORDS).toBe('Profile images are set in Admin console › Branding now. Reload the page.');
        expect(h.bodyReads).toBe(0);
        expect(h.stored).toEqual([]);
    });

    it('is no upload feature and has no upload permission any more', () => {
        expect(Object.keys(ORG_MEDIA_FEATURES)).not.toContain('alliance');
        expect(Object.keys(FEATURE_UPLOAD_PERMS)).not.toContain('alliance');
    });

    it('an unknown target is still 404; a Branding upload still reads its body', async () => {
        const unknown = await upload('nothing-here');
        expect(unknown.statusCode).toBe(404);
        expect(h.bodyReads).toBe(0);
        await upload('branding');
        expect(h.bodyReads).toBe(1);
    });
});

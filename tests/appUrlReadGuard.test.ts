// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { publicAppUrlOr } from '../lib/ssrfGuard';

// =============================================================================
// systemConfig.appUrl — the READ half of the guard
// =============================================================================
// tests/cspConnectSrcAndAppUrl.test.ts pins the write half: updateSystemConfig
// validates with assertPublicShardUrl and refuses anything that is not a public
// https address. That protects everything written after the fix shipped, and
// nothing written before it.
//
// Every appUrl already in `settings` predates the validator — the original code
// stripped trailing slashes and persisted whatever else it was handed. Those rows
// are still live on both consumers:
//
//   * lib/db/alliances.ts builds the partner's poll URL from it, so a stored
//     http://169.254.169.254 aims the PARTNER's server at its own metadata
//     endpoint, on a schedule, with a bearer credential attached.
//   * lib/db.ts getOrgTenantUrl hands it out as the org's canonical link base, so
//     a stored javascript:/http: value is an in-org phishing primitive wearing
//     the org's own name.
//
// A backfill migration would clean the rows we know about today and do nothing
// for one restored from a pre-fix backup or written by an older build still
// running somewhere. Validating on the way out is the fail-closed half, and it
// costs one URL parse.

describe('publicAppUrlOr', () => {
    const FALLBACK = 'https://acme.myrsi.org';

    it('returns a valid stored value unchanged', () => {
        expect(publicAppUrlOr('https://ops.acme.com', FALLBACK)).toBe('https://ops.acme.com');
    });

    it('returns the ORIGINAL string, not the URL-normalised one', () => {
        // Callers concatenate a path onto this ("${base}/api/query?target=feed").
        // URL.toString() re-adds the trailing slash the write path strips, which
        // would produce a double slash in the partner's feed URL.
        expect(publicAppUrlOr('https://ops.acme.com', FALLBACK)).not.toMatch(/\/$/);
        expect(publicAppUrlOr('https://ops.acme.com/', FALLBACK)).toBe('https://ops.acme.com');
        expect(publicAppUrlOr('https://ops.acme.com///', FALLBACK)).toBe('https://ops.acme.com');
    });

    it('keeps a path, and a non-443 https port', () => {
        // The write path allows both (allowAnyHttpsPort), so the read path must
        // not be stricter — that would silently break a working configuration.
        expect(publicAppUrlOr('https://ops.acme.com:8443', FALLBACK)).toBe('https://ops.acme.com:8443');
        expect(publicAppUrlOr('https://acme.com/orgs/acme', FALLBACK)).toBe('https://acme.com/orgs/acme');
    });

    for (const bad of [
        'http://acme.myrsi.org',            // not https
        'javascript:alert(1)',              // in-org phishing primitive
        'discord://invite/xyz',             // accepted by the STRING-only link sanitiser
        'https://localhost:3000',           // loopback
        'https://127.0.0.1',                // loopback literal
        'https://169.254.169.254/latest/',  // cloud metadata — the SSRF target
        'https://10.0.0.5',                 // private range
        'https://[::1]',                    // IPv6 loopback
        'https://intranet.internal',        // internal suffix
        'https://nodot',                    // not a public domain name
        'https://user:pass@acme.com',       // embedded credentials
        'not-a-url',
        '   ',
        '',
    ]) {
        it(`falls back for ${JSON.stringify(bad)}`, () => {
            expect(publicAppUrlOr(bad, FALLBACK)).toBe(FALLBACK);
        });
    }

    it('falls back for a non-string — the column is nullable and the blob is untyped', () => {
        expect(publicAppUrlOr(null, FALLBACK)).toBe(FALLBACK);
        expect(publicAppUrlOr(undefined, FALLBACK)).toBe(FALLBACK);
        expect(publicAppUrlOr(42, FALLBACK)).toBe(FALLBACK);
        expect(publicAppUrlOr({ href: 'https://acme.com' }, FALLBACK)).toBe(FALLBACK);
    });
});

// ---------------------------------------------------------------------------
// The consumer
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => ({
    settingsValue: null as unknown,
    slug: 'acme' as string | null,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const builder: Record<string, unknown> = {
            select: () => builder,
            eq: () => builder,
            in: () => builder,
            is: () => builder,
            not: () => builder,
            order: () => builder,
            limit: () => builder,
            single: () => Promise.resolve({
                data: table === 'organizations' ? (h.slug === null ? null : { slug: h.slug }) : null,
                error: null,
            }),
            maybeSingle: () => Promise.resolve({
                data: table === 'settings' ? { value: h.settingsValue } : null,
                error: null,
            }),
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) =>
                Promise.resolve({ data: [], error: null }).then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        isClientCaller: () => false,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
        isGovernmentEnabled: async () => true,
        invalidateGovernmentEnabledCache: () => {},
    };
});

const { getOrgTenantUrl } = await import('../lib/db');

const ORG = 'org-1';

beforeEach(() => {
    h.settingsValue = null;
    h.slug = 'acme';
});

describe('getOrgTenantUrl: APP_URL, then a usable saved address, else this machine', () => {
    const NONE = 'http://localhost:3000';
    beforeEach(() => { vi.stubEnv('APP_URL', ''); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('uses a valid stored appUrl', async () => {
        h.settingsValue = { appUrl: 'https://ops.acme.com' };
        expect(await getOrgTenantUrl(ORG)).toBe('https://ops.acme.com');
    });

    it('APP_URL wins over the saved one', async () => {
        vi.stubEnv('APP_URL', 'https://new.acme.com/');
        h.settingsValue = { appUrl: 'https://ops.acme.com' };
        expect(await getOrgTenantUrl(ORG)).toBe('https://new.acme.com');
    });

    it.each([
        ['a script', 'javascript:alert(document.cookie)'], ['a chat link', 'discord://invite/xyz'],
        ['a password in it', 'https://user:pass@acme.com'], ['no address', 'not-a-url'], ['nothing', null],
    ])('never hands out %s, saved or in APP_URL', async (_, bad) => {
        h.settingsValue = { appUrl: bad };
        expect(await getOrgTenantUrl(ORG)).toBe(NONE);
        vi.stubEnv('APP_URL', bad ?? '');
        expect(await getOrgTenantUrl(ORG)).toBe(NONE);
    });
});

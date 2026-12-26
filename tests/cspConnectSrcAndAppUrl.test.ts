import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConnectSrc, connectSrcSources } from '../lib/cspConnectSrc';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Two exfil / SSRF surfaces the ten drift items walked past
// =============================================================================
// Both were found by the completeness critic rather than by the recon items.
//
// 1. CSP connect-src carried `https://*.supabase.co wss://*.supabase.co`, with a
//    comment two lines above calling it "a CONCRETE allowlist". It is a PLATFORM
//    wildcard: it matches every project on that platform, anyone can register a
//    free one, so an attacker-controlled <their-project>.supabase.co was a valid
//    fetch AND websocket destination: a working exfiltration channel for any
//    XSS. Since the keyless browser it names our project's storage object path
//    and nothing else of Supabase, or nothing at all.
//
// 2. settings.systemConfig.appUrl was persisted after a trailing-slash strip and
//    nothing else. It is not cosmetic: alliances.ts hands it to a PARTNER ORG as
//    the federation feed URL their server then polls, and getOrgTenantUrl returns
//    it as the org's canonical link base.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

describe('CSP connect-src names one Supabase path, the storage objects', () => {
    it('is exactly self, the beacon, our storage object path and LiveKit: no socket and no other path', () => {
        expect(connectSrcSources('https://abcdefgh.supabase.co')).toEqual([
            "'self'",
            'https://cloudflareinsights.com',
            'https://abcdefgh.supabase.co/storage/v1/object/',
            'https://*.livekit.cloud',
            'wss://*.livekit.cloud',
        ]);
        expect(buildConnectSrc('https://abcdefgh.supabase.co')).not.toMatch(/wss:\/\/[^ ]*supabase|\/(rest|auth|realtime|functions)\/v1/);
    });

    it('takes nothing but the host from SUPABASE_URL: no credentials, path, query or fragment of it', () => {
        expect(connectSrcSources('https://user:pass@abc.supabase.co/rest/v1?apikey=k#f')[2]).toBe('https://abc.supabase.co/storage/v1/object/');
    });

    it('KEEPS the LiveKit wildcard, the only one: LIVEKIT_URL is per-org, not per-deployment', () => {
        // Narrowing this would break voice for any tenant whose shard is not the
        // platform default: a regression, not a hardening.
        const sources = connectSrcSources('https://ours.supabase.co');
        expect(sources.filter(s => s.includes('*'))).toEqual(['https://*.livekit.cloud', 'wss://*.livekit.cloud']);
    });

    // The wildcard the old fallback emitted is what an XSS would exfiltrate through. Without the storage source the report's
    // picture draws the hatch and nothing else is lost, so a URL we cannot pin names no Supabase host at all.
    it.each([
        ['empty', ''],
        ['missing', undefined],
        ['not a URL', 'not a url'],
        ['plain http', 'http://plain.supabase.co'],
        ['a socket', 'wss://plain.supabase.co'],
        ['a wildcard host', 'https://*.supabase.co'],
        ['a wildcard project', 'https://abc*.supabase.co'],
        ['a host that would end the directive', 'https://abc.supabase.co;script-src'],
        ['a host that would add a source', 'https://abc.supabase.co,evil.example'],
    ])('%s: no Supabase source at all, never the wildcard', (_label, bad) => {
        const prior = process.env.SUPABASE_URL;
        delete process.env.SUPABASE_URL;
        try {
            expect(connectSrcSources(bad)).toEqual(["'self'", 'https://cloudflareinsights.com', 'https://*.livekit.cloud', 'wss://*.livekit.cloud']);
        } finally {
            process.env.SUPABASE_URL = prior;
        }
    });

    it('the server no longer hardcodes the supabase wildcard in the header it emits', () => {
        // Anchor on the emitted header LINE, not the file: the prose above it
        // names the wildcard it replaced, and a whole-file match would be
        // satisfied by that comment — the failure mode this repo's own notes warn
        // about, where a check is met by the text describing the thing.
        const src = readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
        const headerLine = src.split(/\r?\n/).find(l => l.includes("setHeader('Content-Security-Policy'"));
        expect(headerLine, 'CSP header line not found in server.ts').toBeDefined();
        expect(headerLine).not.toContain('supabase');
        expect(headerLine).toContain('connect-src ${connectSrc}');
    });
});

// ---------------------------------------------------------------------------
// appUrl
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => ({ upserted: [] as any[] }));

vi.mock('../lib/db/common', () => ({
    supabase: {
        from: () => ({
            upsert: (row: any) => { h.upserted.push(row); return Promise.resolve({ data: null, error: null }); },
            select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
        }),
    },
    handleSupabaseError: () => {},
    broadcastToOrg: () => {},
    safeFetch: async (_q: any, fb: any) => fb,
    getSystemRoles: async () => ({}),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    invalidateFeatureCache: () => {},
}));

const { updateSystemConfig } = await import('../lib/db/system');

const ORG = 'org-1';
beforeEach(() => { h.upserted = []; });

describe('systemConfig.appUrl is validated, not just trailing-slash stripped', () => {
    it('accepts a public https URL and strips the trailing slash', async () => {
        await updateSystemConfig({ appUrl: 'https://acme.myrsi.org/' }, ORG);
        expect(h.upserted[0].value.appUrl).toBe('https://acme.myrsi.org');
    });

    it('an address over its length is refused before it is read, and one that ends in slashes is trimmed in time proportional to it', async () => {
        await expect(updateSystemConfig({ appUrl: `https://acme.myrsi.org/${'/'.repeat(2_048)}x` }, ORG)).rejects.toThrow(/2048 characters or fewer/);
        expect(h.upserted).toEqual([]);
        const { trimEndSlashes, publicAppUrlOr } = await import('../lib/ssrfGuard');
        const t0 = performance.now();
        expect(trimEndSlashes(`${'/'.repeat(200_000)}x`)).toHaveLength(200_001);
        expect(trimEndSlashes(`x${'/'.repeat(200_000)}`)).toBe('x');
        expect(publicAppUrlOr(`https://acme.myrsi.org${'/'.repeat(200_000)}x`, 'fallback')).toBe('fallback');
        expect(performance.now() - t0).toBeLessThan(timeBudget(200));
    });

    it('allows an empty value — the slug fallback covers it', async () => {
        await updateSystemConfig({ appUrl: '' }, ORG);
        expect(h.upserted[0].value.appUrl).toBe('');
    });

    for (const bad of [
        'http://acme.myrsi.org',            // not https
        'javascript:alert(1)',              // in-org phishing primitive
        'https://localhost:3000',           // loopback
        'https://127.0.0.1',                // loopback literal
        'https://169.254.169.254/latest/',  // cloud metadata — the SSRF target
        'https://10.0.0.5',                 // private range
        'not-a-url',
        // The one input that distinguishes assertPublicShardUrl from the string-only
        // sanitizePublicLinkUrl, which ACCEPTS discord:// by design as a link scheme.
        // Persisted here it would become the org's canonical link base AND the feed
        // URL handed to a federation partner. Swapping the guards must fail.
        'discord://invite/xyz',
    ]) {
        it(`REJECTS ${bad} and writes nothing`, async () => {
            await expect(updateSystemConfig({ appUrl: bad }, ORG)).rejects.toThrow(/App URL must be a public https/i);
            expect(h.upserted).toEqual([]);
        });
    }
});

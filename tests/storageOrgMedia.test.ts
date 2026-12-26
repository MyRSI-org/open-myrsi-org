import { describe, it, expect, beforeEach, vi } from 'vitest';

// Stub the service-role client so the BOLA-guarded remove/sign paths are observable
// without touching real Storage. Pure helpers need no stubbing.
const h = vi.hoisted(() => {
    const calls = { remove: [] as { bucket: string; keys: string[] }[], sign: [] as { bucket: string; key: string; ttl: number }[] };
    // Fixture for the list-based storage accounting: bucket → feature folder → files{size}.
    // ORG1 uses 100k+50k (public) + 200k (private) = 350k total.
    const listing: Record<string, Record<string, { name: string; size: number }[]>> = {
        'org-public-media': { branding: [{ name: 'a.webp', size: 100_000 }], rank: [{ name: 'r.webp', size: 50_000 }] },
        'org-media': { wiki: [{ name: 'w.webp', size: 200_000 }] },
    };
    const supabase = {
        storage: {
            from: (bucket: string) => ({
                remove: async (keys: string[]) => { calls.remove.push({ bucket, keys }); return { data: {}, error: null }; },
                createSignedUrl: async (key: string, ttl: number) => {
                    calls.sign.push({ bucket, key, ttl });
                    return { data: { signedUrl: `https://signed.example/${bucket}/${key}` }, error: null };
                },
                // Two-level list: `org/ORG1` → feature folders (id null); `org/ORG1/{feature}`
                // → files (id set, metadata.size). Mirrors the real Storage list shape.
                list: async (path: string, opts?: { limit?: number; offset?: number }) => {
                    const b = listing[bucket] || {};
                    if (path === 'org/ORG1') return { data: Object.keys(b).map((name) => ({ name, id: null })), error: null };
                    const feature = path.startsWith('org/ORG1/') ? path.slice('org/ORG1/'.length) : '';
                    if ((opts?.offset ?? 0) > 0) return { data: [], error: null };
                    return { data: (b[feature] || []).map((f) => ({ name: f.name, id: `file-${f.name}`, metadata: { size: f.size } })), error: null };
                },
            }),
        },
    };
    return { calls, supabase, listing };
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

import {
    orgMediaKeyFromUrl, signOrgMediaUrl, isOrgMediaFeature,
    getOrgStorageBytes,
    ORG_MEDIA_FEATURES, ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET,
} from '../lib/storage';

const PUB = `https://proj.supabase.co/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/org/ORG1/branding/abc.webp`;

beforeEach(() => { h.calls.remove.length = 0; h.calls.sign.length = 0; });

describe('orgMediaKeyFromUrl', () => {
    it('parses an own public-bucket URL to {bucket, key}', () => {
        expect(orgMediaKeyFromUrl(PUB)).toEqual({ bucket: ORG_PUBLIC_BUCKET, key: 'org/ORG1/branding/abc.webp' });
    });
    it('treats a raw org/ key as a private-bucket ref', () => {
        expect(orgMediaKeyFromUrl('org/ORG1/wiki/x.webp')).toEqual({ bucket: ORG_PRIVATE_BUCKET, key: 'org/ORG1/wiki/x.webp' });
    });
    it('returns null for external URLs, other buckets, signed URLs, traversal, and non-strings', () => {
        expect(orgMediaKeyFromUrl('https://evil.example/x.webp')).toBeNull();
        expect(orgMediaKeyFromUrl('https://proj.supabase.co/storage/v1/object/public/platform-media/news/x.webp')).toBeNull();
        expect(orgMediaKeyFromUrl(`https://proj.supabase.co/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/org/../secret.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl('https://proj/storage/v1/object/sign/org-media/org/ORG1/wiki/x.webp?token=zzz')).toBeNull();
        expect(orgMediaKeyFromUrl('org/ORG1/../x.webp')).toBeNull();
        expect(orgMediaKeyFromUrl(null)).toBeNull();
        expect(orgMediaKeyFromUrl(undefined)).toBeNull();
        expect(orgMediaKeyFromUrl('')).toBeNull();
    });
});

describe('isOrgMediaFeature + ORG_MEDIA_FEATURES', () => {
    it('recognises valid features and rejects removed/unknown/non-string ones', () => {
        expect(isOrgMediaFeature('wiki')).toBe(true);
        expect(isOrgMediaFeature('branding')).toBe(true);
        expect(isOrgMediaFeature('award')).toBe(false);   // split into spec/cert/commendation
        expect(isOrgMediaFeature('avatar')).toBe(false);  // dropped (Discord-synced only)
        expect(isOrgMediaFeature('nope')).toBe(false);
        expect(isOrgMediaFeature(123)).toBe(false);
        expect(isOrgMediaFeature(undefined)).toBe(false);
    });
    it('routes wiki/government/legislation, the report pictures (support), Academy and Quartermaster to the private bucket, everything else public', () => {
        for (const [f, def] of Object.entries(ORG_MEDIA_FEATURES)) {
            const priv = ['wiki', 'government', 'legislation', 'support', 'academy', 'quartermaster'].includes(f);
            expect(def.bucket, f).toBe(priv ? ORG_PRIVATE_BUCKET : ORG_PUBLIC_BUCKET);
            expect(def.visibility, f).toBe(priv ? 'private' : 'public');
        }
    });
});

// removeOrgMedia (and its BOLA-guard suite) was deleted along with the function. See the
// rationale at the top of lib/orgMediaGc.ts; the sweep's own delete/keep behaviour is
// covered by tests/orgMediaGc.test.ts.

describe('getOrgStorageBytes — per-org quota accounting', () => {
    it('sums stored object sizes across BOTH buckets', async () => {
        expect(await getOrgStorageBytes('ORG1')).toBe(350_000); // 100k+50k public + 200k private
    });
    it('fails closed on a missing org', async () => {
        await expect(getOrgStorageBytes('')).rejects.toThrow(/organizationId is required/);
    });
});

describe('signOrgMediaUrl — BOLA guard', () => {
    it('signs an own-org private key', async () => {
        const url = await signOrgMediaUrl('ORG1', 'org/ORG1/wiki/x.webp', 900);
        expect(url).toContain('signed.example');
        expect(h.calls.sign).toEqual([{ bucket: ORG_PRIVATE_BUCKET, key: 'org/ORG1/wiki/x.webp', ttl: 900 }]);
    });
    it('refuses a foreign-org key, a traversal key, and a missing org without calling storage', async () => {
        expect(await signOrgMediaUrl('ORG1', 'org/ORG2/wiki/x.webp')).toBeNull();
        expect(await signOrgMediaUrl('ORG1', 'org/ORG1/../x.webp')).toBeNull();
        expect(await signOrgMediaUrl('', 'org/ORG1/wiki/x.webp')).toBeNull();
        expect(h.calls.sign).toEqual([]);
    });
});

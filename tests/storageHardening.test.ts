// Hardening-tier guardrails for lib/storage.ts:
//   1. Signed-URL TTLs are short enough that a link does not outlive a clearance
//      revocation by an hour, and are actually WIRED into the read + upload paths.
//   2. Our storage path markers are ANCHORED to the start of a reference's path, so an
//      attacker-supplied string that merely CONTAINS one is not mistaken for our object.
// Kept separate from tests/storageOrgMedia.test.ts (BOLA guards) and
// tests/storageUpload.test.ts (magic-byte sniffing) so each file owns one concern.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    const calls = {
        sign: [] as { bucket: string; key: string; ttl: number }[],
        signBatch: [] as { bucket: string; paths: string[]; ttl: number }[],
        upload: [] as { bucket: string; key: string }[],
    };
    const supabase = {
        storage: {
            from: (bucket: string) => ({
                upload: async (key: string) => { calls.upload.push({ bucket, key }); return { data: { path: key }, error: null }; },
                getPublicUrl: (key: string) => ({ data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${key}` } }),
                createSignedUrl: async (key: string, ttl: number) => {
                    calls.sign.push({ bucket, key, ttl });
                    return { data: { signedUrl: `https://proj.supabase.co/storage/v1/object/sign/${bucket}/${key}?token=t` }, error: null };
                },
                createSignedUrls: async (paths: string[], ttl: number) => {
                    calls.signBatch.push({ bucket, paths, ttl });
                    return { data: paths.map((p) => ({ path: p, signedUrl: `https://signed.example/${bucket}/${p}?token=t`, error: null })), error: null };
                },
                // Empty org → getOrgStorageBytes() returns 0, so the quota check passes.
                list: async () => ({ data: [], error: null }),
            }),
        },
    };
    return { calls, supabase };
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

// sharp is a native module and the transform is not what this file is about — stub the
// chain uploadOrgMedia drives so the TTL wiring can be asserted end-to-end.
vi.mock('sharp', () => {
    const api = {
        timeout: () => api,
        metadata: async () => ({ width: 16, height: 16, pages: 1 }),
        rotate: () => api,
        resize: () => api,
        webp: () => api,
        toBuffer: async () => Buffer.from('re-encoded-webp-bytes'),
    };
    return { default: () => api };
});

import * as storage from '../lib/storage';
import {
    classifyOrgMediaRef, orgMediaKeyFromUrl,
    signOrgMediaUrl, signOrgMediaUrls, uploadOrgMedia,
    ORG_MEDIA_SIGNED_URL_TTL_SECONDS, ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS,
    ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET,
} from '../lib/storage';

const ORG = 'ORG1';
const OWN_KEY = `org/${ORG}/wiki/a.webp`;
const HOST = 'https://proj.supabase.co';
const OLD_BLANKET_TTL = 3600;
/** Minimal valid PNG header (magic-byte sniff needs >= 12 bytes). */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

beforeEach(() => { h.calls.sign.length = 0; h.calls.signBatch.length = 0; h.calls.upload.length = 0; });

describe('signed-URL TTL — bounded revocation window', () => {
    it('the read TTL is well under the old 1h blanket, and long enough to browse a section', () => {
        expect(ORG_MEDIA_SIGNED_URL_TTL_SECONDS).toBe(15 * 60);
        expect(ORG_MEDIA_SIGNED_URL_TTL_SECONDS).toBeLessThan(OLD_BLANKET_TTL);
        // Floor: WikiView signs EVERY page's images in one bundle on view entry, so a
        // reader must still be able to open a not-yet-rendered page several minutes in.
        // Anything under 5 min would break images mid-read.
        expect(ORG_MEDIA_SIGNED_URL_TTL_SECONDS).toBeGreaterThanOrEqual(5 * 60);
    });

    it('the author preview TTL is longer than the read TTL but still under the old 1h', () => {
        // An unsaved Tiptap draft has no re-sign path, so this one URL has to survive the
        // whole authoring session; the recipient uploaded those exact bytes seconds ago.
        expect(ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS).toBe(30 * 60);
        expect(ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS).toBeGreaterThan(ORG_MEDIA_SIGNED_URL_TTL_SECONDS);
        expect(ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS).toBeLessThan(OLD_BLANKET_TTL);
    });

    it('signOrgMediaUrl defaults to the read TTL (no caller passes one on the read path)', async () => {
        await signOrgMediaUrl(ORG, OWN_KEY);
        expect(h.calls.sign).toEqual([{ bucket: ORG_PRIVATE_BUCKET, key: OWN_KEY, ttl: ORG_MEDIA_SIGNED_URL_TTL_SECONDS }]);
    });

    it('signOrgMediaUrls (the wiki/government read hydrate) defaults to the read TTL', async () => {
        await signOrgMediaUrls(ORG, [OWN_KEY]);
        expect(h.calls.signBatch).toEqual([{ bucket: ORG_PRIVATE_BUCKET, paths: [OWN_KEY], ttl: ORG_MEDIA_SIGNED_URL_TTL_SECONDS }]);
    });

    it('uploadOrgMedia hands the AUTHOR the longer preview TTL, not the read TTL', async () => {
        const res = await uploadOrgMedia(ORG, 'wiki', PNG);
        expect(res.visibility).toBe('private');
        expect(res.key).toMatch(new RegExp(`^org/${ORG}/wiki/.+\\.webp$`));
        expect(h.calls.sign).toHaveLength(1);
        expect(h.calls.sign[0].ttl).toBe(ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS);
    });

    it('a public-bucket upload mints no signed URL at all', async () => {
        const res = await uploadOrgMedia(ORG, 'branding', PNG);
        expect(res.visibility).toBe('public');
        expect(res.url).toContain(ORG_PUBLIC_BUCKET);
        expect(h.calls.sign).toEqual([]);
    });
});

describe('storage markers are anchored to the start of the path', () => {
    const publicMarker = `/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/`;
    const signMarker = `/storage/v1/object/sign/${ORG_PRIVATE_BUCKET}/`;

    it('orgMediaKeyFromUrl ignores the marker when it is NOT the start of the path', () => {
        // Query string, fragment, a deeper path segment, and a bare non-URL string: all
        // used to parse as one of our objects under the old indexOf() match.
        expect(orgMediaKeyFromUrl(`https://evil.example/x?next=${publicMarker}org/${ORG}/branding/a.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl(`https://evil.example/x#${publicMarker}org/${ORG}/branding/a.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl(`https://evil.example/redirect${publicMarker}org/${ORG}/branding/a.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl(`not-a-url${publicMarker}org/${ORG}/branding/a.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl(`//evil.example${publicMarker}org/${ORG}/branding/a.webp`)).toBeNull();
    });

    it('classifyOrgMediaRef treats a merely-embedded sign marker as an ordinary external image', () => {
        // Previously this was rewritten to a bare key on save (own-org tail) or silently
        // DROPPED from the doc (foreign tail). Now it passes through as what it is.
        expect(classifyOrgMediaRef(ORG, `https://cdn.example/img?u=${signMarker}org/${ORG}/wiki/a.webp`)).toEqual({ kind: 'external' });
        expect(classifyOrgMediaRef(ORG, `https://cdn.example/proxy${signMarker}org/ORG2/wiki/b.webp`)).toEqual({ kind: 'external' });
    });


    it('still parses the real forms it has to keep parsing', () => {
        // Absolute URL from our storage host.
        expect(orgMediaKeyFromUrl(`${HOST}${publicMarker}org/${ORG}/branding/a.webp`))
            .toEqual({ bucket: ORG_PUBLIC_BUCKET, key: `org/${ORG}/branding/a.webp` });
        // Same-origin relative form (marker at index 0, no authority).
        expect(orgMediaKeyFromUrl(`${publicMarker}org/${ORG}/branding/a.webp`))
            .toEqual({ bucket: ORG_PUBLIC_BUCKET, key: `org/${ORG}/branding/a.webp` });
        // Bare private key stored verbatim in a row / doc.
        expect(orgMediaKeyFromUrl(OWN_KEY)).toEqual({ bucket: ORG_PRIVATE_BUCKET, key: OWN_KEY });
        // Anchored signed URL, query trimmed.
        expect(classifyOrgMediaRef(ORG, `${HOST}${signMarker}${OWN_KEY}?token=xyz`)).toEqual({ kind: 'own-private', key: OWN_KEY });
        expect(classifyOrgMediaRef(ORG, OWN_KEY)).toEqual({ kind: 'own-private', key: OWN_KEY });
    });

    it('DOES NOT pin the storage host — a stored URL from another origin still resolves', () => {
        // Deliberate. orgMediaKeyFromUrl's only production consumer is the GC's
        // referenced-key set, where a parse MISS makes a live object look orphaned and
        // deletes it 48h later. Persisted URLs carry whatever storage origin was
        // configured when they were uploaded, so pinning to the current SUPABASE_URL
        // would destroy live branding assets on a project-URL change or CDN fronting.
        // The tenant boundary is the org-prefix check below, not the hostname.
        expect(orgMediaKeyFromUrl(`https://cdn.example.net${publicMarker}org/${ORG}/branding/a.webp`))
            .toEqual({ bucket: ORG_PUBLIC_BUCKET, key: `org/${ORG}/branding/a.webp` });
        // …and the org prefix still decides who it belongs to.
        expect(classifyOrgMediaRef(ORG, `https://cdn.example.net${signMarker}org/ORG2/wiki/b.webp`)).toEqual({ kind: 'foreign-private' });
    });

    it('keeps rejecting traversal on both forms', () => {
        expect(orgMediaKeyFromUrl(`${HOST}${publicMarker}org/../secret.webp`)).toBeNull();
        expect(orgMediaKeyFromUrl('org/ORG1/../x.webp')).toBeNull();
        expect(classifyOrgMediaRef(ORG, `${HOST}${signMarker}org/${ORG}/../ORG2/x.webp`)).toEqual({ kind: 'foreign-private' });
    });
});

describe('reclaim surface', () => {
    it('removeOrgMedia is no longer exported', () => {
        // A per-ref delete is reference-blind (the same object can be pointed at from two
        // fields or two wiki pages) and has no grace window; runOrgMediaGc is
        // reference-complete and waits out GRACE_MS. Re-adding one is a design change.
        expect('removeOrgMedia' in storage).toBe(false);
        // The whole-org purge (org deletion) and the GC's parsing helpers remain.
        expect(typeof storage.purgeOrgMediaPrefix).toBe('function');
        expect(typeof storage.listOrgMediaObjects).toBe('function');
    });
});

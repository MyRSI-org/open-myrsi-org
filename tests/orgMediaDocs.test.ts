import { describe, it, expect, vi } from 'vitest';

// Stub the service-role client so the batch-signing path is observable offline.
const h = vi.hoisted(() => ({
    supabase: {
        storage: {
            from: (bucket: string) => ({
                createSignedUrls: async (paths: string[]) => ({
                    data: paths.map((p) => ({ path: p, signedUrl: `https://signed.example/${bucket}/${p}?token=t`, error: null })),
                    error: null,
                }),
                createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed.example/${bucket}/${key}?token=t` }, error: null }),
            }),
        },
    },
}));
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

import { classifyOrgMediaRef, ORG_PRIVATE_BUCKET } from '../lib/storage';
import { collectImageSrcs, mapImageSrcs } from '../lib/tiptapValidate';
import { normalizeDocMediaForStorage, sanitizeDocKeepingOwnMedia, signDocMediaForClient, signDocMediaForPartner, assertDocImageCap } from '../lib/orgMediaDocs';

const ORG = 'ORG1';
const key = 'org/ORG1/wiki/a.webp';
const signBase = `https://proj.supabase.co/storage/v1/object/sign/${ORG_PRIVATE_BUCKET}`;
const signedOwn = `${signBase}/org/ORG1/wiki/a.webp?token=xyz`;
const signedForeign = `${signBase}/org/ORG2/wiki/b.webp?token=xyz`;
const external = 'https://cdn.example.com/x.png';

const doc = (srcs: string[]) => ({ type: 'doc', content: srcs.map((s) => ({ type: 'image', attrs: { src: s } })) });
const srcsOf = (d: any) => d.content.map((n: any) => n.attrs.src);

describe('sanitizeDocKeepingOwnMedia', () => {
    const through = (...srcs: string[]) => [...collectImageSrcs(sanitizeDocKeepingOwnMedia(ORG, doc(srcs), 'wikiPage'))];
    it('an own bare key and an own signed address come through as the key, an outside address as itself', () => {
        expect(through(key)).toEqual([key]);
        expect(through(signedOwn)).toEqual([key]);
        expect(through(external)).toEqual([external]);
    });
    it("another org's key and a traversal are the sanitiser's to drop", () => {
        expect(through('org/ORG2/wiki/b.webp')).toEqual([]);
        expect(through('org/ORG1/../ORG2/x.webp')).toEqual([]);
    });
    it('a stand-in a file wrote for itself is classified again: it lands no other org\'s key, nor anything that is no key', () => {
        expect(through('/__own-org-media__/org/ORG2/wiki/b.webp')).toEqual([]);
        expect(through('/__own-org-media__/javascript:alert(1)')).toEqual([]);
        expect(through('/__own-org-media__/org/ORG1/wiki/a.webp')).toEqual([key]);
    });
    it('the sanitiser still does its job on the rest of the doc', () => {
        const out = sanitizeDocKeepingOwnMedia(ORG, { type: 'doc', content: [{ type: 'script', content: [] }, { type: 'image', attrs: { src: key, onerror: 'x' } }] }, 'wikiPage');
        expect(out.content).toEqual([{ type: 'image', attrs: { src: key } }]);
    });
});

describe('classifyOrgMediaRef', () => {
    it('own bare key → own-private', () => {
        expect(classifyOrgMediaRef(ORG, key)).toEqual({ kind: 'own-private', key });
    });
    it('own signed URL → own-private (key extracted)', () => {
        expect(classifyOrgMediaRef(ORG, signedOwn)).toEqual({ kind: 'own-private', key });
    });
    it('foreign bare key / signed URL → foreign-private', () => {
        expect(classifyOrgMediaRef(ORG, 'org/ORG2/wiki/b.webp')).toEqual({ kind: 'foreign-private' });
        expect(classifyOrgMediaRef(ORG, signedForeign)).toEqual({ kind: 'foreign-private' });
    });
    it('traversal in an own-looking key → foreign-private (defensive)', () => {
        expect(classifyOrgMediaRef(ORG, 'org/ORG1/../ORG2/x.webp')).toEqual({ kind: 'foreign-private' });
    });
    it('external https, empty, and missing org → external', () => {
        expect(classifyOrgMediaRef(ORG, external)).toEqual({ kind: 'external' });
        expect(classifyOrgMediaRef(ORG, '')).toEqual({ kind: 'external' });
        expect(classifyOrgMediaRef('', key)).toEqual({ kind: 'external' });
    });
});

describe('mapImageSrcs', () => {
    it('replaces srcs and drops the node when fn returns null', () => {
        const out = mapImageSrcs(doc(['a', 'b', 'c']), (s) => (s === 'b' ? null : s.toUpperCase()));
        expect(srcsOf(out)).toEqual(['A', 'C']);
    });
});

describe('normalizeDocMediaForStorage (save)', () => {
    it('own signed URL → key; foreign → dropped; external → kept; own bare key → key', () => {
        const out = normalizeDocMediaForStorage(ORG, doc([signedOwn, signedForeign, external, key]));
        expect(srcsOf(out)).toEqual([key, external, key]);
    });
});

describe('signDocMediaForClient (read)', () => {
    it('own keys → signed URLs, external kept, foreign dropped', async () => {
        const out = await signDocMediaForClient(ORG, doc([key, external, 'org/ORG2/wiki/z.webp']));
        const srcs = srcsOf(out);
        expect(srcs).toHaveLength(2);
        expect(srcs[0]).toContain('signed.example');
        expect(srcs[0]).toContain('org/ORG1/wiki/a.webp');
        expect(srcs[1]).toBe(external);
    });
    it('no private keys → returns the same doc untouched (no signing round-trip)', async () => {
        const d = doc([external]);
        expect(await signDocMediaForClient(ORG, d)).toBe(d);
    });
});

describe('assertDocImageCap', () => {
    it('throws over the cap', () => {
        const many = doc(Array.from({ length: 60 }, (_, i) => `org/ORG1/wiki/${i}.webp`));
        expect(() => assertDocImageCap(many, 50)).toThrow(/Too many images/);
    });
    it('allows at/under the cap and tolerates non-doc / legacy-string bodies', () => {
        expect(() => assertDocImageCap(doc(['a', 'b']), 50)).not.toThrow();
        expect(() => assertDocImageCap(null)).not.toThrow();
        expect(() => assertDocImageCap('legacy string body')).not.toThrow();
    });
});

describe('signDocMediaForPartner', () => {
    it('signs the grantor\'s own private images and drops every other image and every embed frame, at any depth', async () => {
        const out = await signDocMediaForPartner(ORG, {
            type: 'doc',
            content: [
                { type: 'image', attrs: { src: key } },
                { type: 'image', attrs: { src: external } },
                { type: 'image', attrs: { src: signedForeign } },
                { type: 'youtube', attrs: { src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' } },
                { type: 'blockquote', content: [{ type: 'iframe', attrs: { src: 'https://player.vimeo.com/video/1' } }, { type: 'paragraph' }] },
            ],
        }, ['wiki']);
        expect(out.content.map((n: any) => n.type)).toEqual(['image', 'blockquote']);
        expect(out.content[0].attrs.src).toBe(`https://signed.example/${ORG_PRIVATE_BUCKET}/${key}?token=t`);
        expect(out.content[1].content).toEqual([{ type: 'paragraph' }]);
    });

    it('the same document for the org\'s own readers keeps its frames and its outside images', async () => {
        const out = await signDocMediaForClient(ORG, { type: 'doc', content: [{ type: 'image', attrs: { src: external } }, { type: 'youtube', attrs: { src: 'https://www.youtube-nocookie.com/embed/x' } }] }, ['wiki']);
        expect(out.content.map((n: any) => n.type)).toEqual(['image', 'youtube']);
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sizeWords } from '../lib/uploadLimits';

// 5 MB a picture and 250 MB in all, as in 15.x, unless the owner's settings say otherwise.
const h = vi.hoisted(() => ({ held: [] as Array<{ bucket: string; key: string; size: number }>, converted: null as Buffer | null }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { storage: { from: (bucket: string) => ({
        upload: async (key: string, body: Buffer) => { h.held.push({ bucket, key, size: body.length }); return { error: null }; },
        remove: async (keys: string[]) => { h.held = h.held.filter((o) => !keys.includes(o.key)); return { error: null }; },
        getPublicUrl: (key: string) => ({ data: { publicUrl: `https://pictures.example.com/${key}` } }),
        list: async (prefix: string) => {
            const inside = h.held.filter((o) => o.bucket === bucket && o.key.startsWith(`${prefix}/`)).map((o) => ({ rest: o.key.slice(prefix.length + 1), size: o.size }));
            const folders = [...new Set(inside.filter((o) => o.rest.includes('/')).map((o) => o.rest.split('/')[0]))].map((name) => ({ id: null, name }));
            return { data: [...folders, ...inside.filter((o) => !o.rest.includes('/')).map((o) => ({ id: o.rest, name: o.rest, metadata: { size: o.size } }))], error: null };
        },
    }) } },
    handleSupabaseError: () => undefined,
}));
vi.mock('sharp', () => {
    const image = { metadata: async () => ({ width: 10, height: 10, pages: 1 }), timeout: () => image, rotate: () => image, resize: () => image, webp: () => image, toBuffer: async () => h.converted ?? Buffer.alloc(1000) };
    return { default: () => image };
});

const MB = 1024 * 1024;
const ORG = '00000000-0000-4000-8000-000000000001';
const png = (bytes: number): Buffer => { const b = Buffer.alloc(bytes); Buffer.from('89504e470d0a1a0a', 'hex').copy(b); return b; };
const load = async (settings: Record<string, string> = {}) => {
    for (const name of ['MEDIA_MAX_UPLOAD_BYTES', 'MEDIA_MAX_STORAGE_BYTES']) vi.stubEnv(name, settings[name]);
    vi.resetModules();
    return import('../lib/storage');
};
beforeEach(() => { h.held = []; h.converted = null; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('the size of one picture', () => {
    it('is 5 MB when nothing is set, and one of 3 MB is taken', async () => {
        const s = await load();
        await expect(s.uploadOrgMedia(ORG, 'branding', png(3 * MB))).resolves.toMatchObject({ visibility: 'public' });
        await expect(s.uploadOrgMedia(ORG, 'branding', png(5 * MB + 1))).rejects.toThrow('Image too large');
        expect(sizeWords(s.MAX_ORG_UPLOAD_BYTES)).toBe('5 MB');
    });
    it('follows MEDIA_MAX_UPLOAD_BYTES, before and after it is converted; a value that is no size is ignored', async () => {
        const s = await load({ MEDIA_MAX_UPLOAD_BYTES: String(2 * MB) });
        await expect(s.uploadOrgMedia(ORG, 'branding', png(2 * MB + 1))).rejects.toThrow('Image too large');
        h.converted = Buffer.alloc(2 * MB + 1);
        await expect(s.uploadOrgMedia(ORG, 'branding', png(MB))).rejects.toThrow(s.REENCODED_TOO_LARGE_WORDS);
        for (const bad of ['', '5MB', '-1', '0']) expect((await load({ MEDIA_MAX_UPLOAD_BYTES: bad })).MAX_ORG_UPLOAD_BYTES, bad).toBe(5 * MB);
    });
    it('does not raise the limit of a report\'s picture', async () => {
        const s = await load({ MEDIA_MAX_UPLOAD_BYTES: String(8 * MB) });
        await expect(s.uploadOrgMedia(ORG, 'support', png(750 * 1024 + 1), { uploaderId: 7 })).rejects.toThrow('Image too large');
    });
});

describe('the room for all pictures', () => {
    it('is 250 MB, and what 15.x saved counts', async () => {
        const s = await load();
        h.held = [{ bucket: 'org-media', key: 'media/wiki/a.webp', size: 200 * MB }, { bucket: 'org-public-media', key: `org/${ORG}/rank/b.webp`, size: 49 * MB }];
        expect(await s.getOrgStorageBytes(ORG)).toBe(249 * MB);
        await expect(s.uploadOrgMedia(ORG, 'branding', png(MB))).resolves.toBeTruthy();
        h.held.push({ bucket: 'org-media', key: 'media/wiki/c.webp', size: MB });
        await expect(s.uploadOrgMedia(ORG, 'branding', png(MB))).rejects.toThrow(s.ORG_STORAGE_FULL_WORDS);
    });
    it('follows MEDIA_MAX_STORAGE_BYTES', async () => {
        const s = await load({ MEDIA_MAX_STORAGE_BYTES: String(MB) });
        h.held = [{ bucket: 'org-media', key: 'media/wiki/a.webp', size: MB }];
        await expect(s.uploadOrgMedia(ORG, 'branding', png(1000))).rejects.toThrow(s.ORG_STORAGE_FULL_WORDS);
    });
});

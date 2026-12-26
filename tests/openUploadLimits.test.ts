// The two limits of the pictures are the owner's settings.
import { beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';

const h = vi.hoisted(() => ({ used: 0, wrote: 0 }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { storage: { from: () => ({
        list: async (path: string) => ({ data: path === 'media' ? [{ id: null, name: 'wiki', metadata: null }] : path === 'media/wiki' ? [{ id: 'a', name: 'a.webp', metadata: { size: h.used } }] : [], error: null }),
        upload: async () => { h.wrote++; return { error: null }; },
        remove: async () => ({ error: null }),
        getPublicUrl: (key: string) => ({ data: { publicUrl: `https://db.example.org/${key}` } }),
    }) } },
    handleSupabaseError: () => undefined,
}));
beforeEach(() => { vi.resetModules(); vi.unstubAllEnvs(); vi.stubEnv('MEDIA_MAX_UPLOAD_BYTES', ''); vi.stubEnv('MEDIA_MAX_STORAGE_BYTES', ''); h.used = 0; h.wrote = 0; });
const ORG = '00000000-0000-4000-8000-000000000001';

it('5 MB a picture and 250 MB in all unless the settings say otherwise; a setting that is not a size is the usual', async () => {
    const { bytesFrom, sizeWords, STORAGE_BYTES, UPLOAD_BYTES } = await import('../lib/uploadLimits');
    expect([UPLOAD_BYTES, STORAGE_BYTES]).toEqual([5 * 1024 * 1024, 250 * 1024 * 1024]);
    for (const bad of ['', '0', '-5', '5mb', '1e3', '99999999999999999999']) expect(bytesFrom(bad, 7), bad).toBe(7);
    expect(bytesFrom(' 1000 ', 7)).toBe(1000);
    expect([sizeWords(5 * 1024 * 1024), sizeWords(1024 * 1024 * 2.5), sizeWords(750 * 1024), sizeWords(100)]).toEqual(['5 MB', '2.5 MB', '750 KB', '100 bytes']);
});
it('a picture over the one the owner set is refused, and so is one there is no more room for, pictures from 15.x counted', async () => {
    const picture = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#335' } }).png().toBuffer();
    vi.stubEnv('MEDIA_MAX_UPLOAD_BYTES', String(picture.length - 1));
    await expect((await import('../lib/storage')).uploadOrgMedia(ORG, 'branding', picture)).rejects.toThrow('Image too large');
    vi.resetModules();
    vi.stubEnv('MEDIA_MAX_UPLOAD_BYTES', '');
    vi.stubEnv('MEDIA_MAX_STORAGE_BYTES', '1000');
    h.used = 1000;
    await expect((await import('../lib/storage')).uploadOrgMedia(ORG, 'branding', picture)).rejects.toThrow('storage limit');
    expect(h.wrote).toBe(0);
    vi.resetModules();
    vi.stubEnv('MEDIA_MAX_STORAGE_BYTES', '');
    h.used = 30 * 1024 * 1024;
    await expect((await import('../lib/storage')).uploadOrgMedia(ORG, 'branding', picture)).resolves.toMatchObject({ visibility: 'public' });
});

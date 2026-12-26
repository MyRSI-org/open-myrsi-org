import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A photo can carry where it was taken, and a file can carry more than a picture. What is kept is drawn again from the pixels.
const h = vi.hoisted(() => ({ stored: [] as Array<{ key: string; body: Buffer; type?: string }> }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { storage: { from: () => ({
        upload: async (key: string, body: Buffer, o: { contentType?: string }) => { h.stored.push({ key, body, type: o.contentType }); return { data: { path: key }, error: null }; },
        getPublicUrl: (key: string) => ({ data: { publicUrl: `https://pictures.example.com/${key}` } }),
        list: async () => ({ data: [], error: null }),
    }) } },
    handleSupabaseError: () => undefined,
}));
const { uploadOrgMedia } = await import('../lib/storage');
const ORG = '00000000-0000-4000-8000-000000000001';
const TAIL = Buffer.from('<?php echo "more than a picture"; ?>');
beforeEach(() => { h.stored = []; });

describe('an uploaded picture', () => {
    it('is stored as a new WebP, without the camera\'s notes and without what was added after it', async () => {
        const photo = Buffer.concat([
            await sharp({ create: { width: 64, height: 48, channels: 3, background: '#884422' } }).withMetadata({ exif: { IFD0: { Artist: 'a home address' } } }).jpeg().toBuffer(),
            TAIL,
        ]);
        expect((await sharp(photo).metadata()).exif).toBeDefined();
        await uploadOrgMedia(ORG, 'branding', photo);
        expect(h.stored).toHaveLength(1);
        const [kept] = h.stored;
        const meta = await sharp(kept.body).metadata();
        expect([meta.format, meta.exif, kept.type]).toEqual(['webp', undefined, 'image/webp']);
        expect(kept.key).toMatch(/\.webp$/);
        expect(kept.body.includes(TAIL)).toBe(false);
        expect(kept.body.includes(Buffer.from('a home address'))).toBe(false);
    });

    it('that only looks like one is refused, and nothing is stored', async () => {
        const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
        await expect(uploadOrgMedia(ORG, 'branding', fake)).rejects.toThrow('Unsupported or invalid image');
        expect(h.stored).toEqual([]);
    });
});

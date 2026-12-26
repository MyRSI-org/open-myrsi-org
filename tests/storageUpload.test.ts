import { describe, it, expect } from 'vitest';
import { detectImageType } from '../lib/storage.js';

// Helper: build a buffer from a leading signature, padded to a min length.
function sig(bytes: number[], len = 16): Buffer {
    const b = Buffer.alloc(len, 0);
    Buffer.from(bytes).copy(b, 0);
    return b;
}

describe('detectImageType — magic-byte validation (trust bytes, not headers)', () => {
    it('accepts a real PNG signature', () => {
        const d = detectImageType(sig([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(d).toEqual({ ext: 'png', contentType: 'image/png' });
    });

    it('accepts a real JPEG signature', () => {
        const d = detectImageType(sig([0xff, 0xd8, 0xff, 0xe0]));
        expect(d).toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
    });

    it('accepts a GIF signature (GIF89a)', () => {
        const d = detectImageType(sig([...Buffer.from('GIF89a', 'ascii')]));
        expect(d).toEqual({ ext: 'gif', contentType: 'image/gif' });
    });

    it('accepts a WEBP (RIFF....WEBP) signature', () => {
        const b = Buffer.alloc(16, 0);
        Buffer.from('RIFF', 'ascii').copy(b, 0);
        Buffer.from('WEBP', 'ascii').copy(b, 8);
        expect(detectImageType(b)).toEqual({ ext: 'webp', contentType: 'image/webp' });
    });

    it('accepts an AVIF (ftyp + avif brand) signature', () => {
        const b = Buffer.alloc(16, 0);
        Buffer.from('ftyp', 'ascii').copy(b, 4);
        Buffer.from('avif', 'ascii').copy(b, 8);
        expect(detectImageType(b)).toEqual({ ext: 'avif', contentType: 'image/avif' });
    });

    it('REJECTS SVG (it is text — script-bearing, matches no raster signature)', () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
        expect(detectImageType(svg)).toBeNull();
    });

    it('REJECTS HTML disguised as an image (renamed non-image)', () => {
        const html = Buffer.from('<!DOCTYPE html><html><body>x</body></html>', 'utf8');
        expect(detectImageType(html)).toBeNull();
    });

    it('REJECTS a too-short buffer', () => {
        expect(detectImageType(Buffer.from([0x89, 0x50, 0x4e]))).toBeNull();
    });

    it('REJECTS an empty / non-buffer input', () => {
        expect(detectImageType(Buffer.alloc(0))).toBeNull();
        // @ts-expect-error — defensive: non-buffer
        expect(detectImageType('not a buffer')).toBeNull();
    });
});

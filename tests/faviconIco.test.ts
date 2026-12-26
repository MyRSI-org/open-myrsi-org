import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// A browser, a feed reader or a crawler that never reads the document's links asks for /favicon.ico, and it answered 404.
// public/ (served at the root by Vite and express.static) holds one: the house favicons byte for byte as PNG entries of an
// ICO, so the tab icon is the same picture whichever way it is asked for.
// =============================================================================

const pub = (f: string) => readFileSync(join(process.cwd(), 'public', f));

describe('/favicon.ico', () => {
    it('is an ICO whose entries are the house 32 and 48 px favicons', () => {
        const ico = pub('favicon.ico');
        expect(ico.readUInt16LE(0)).toBe(0);
        expect(ico.readUInt16LE(2)).toBe(1);
        const count = ico.readUInt16LE(4);
        expect(count).toBe(2);
        const entries = Array.from({ length: count }, (_, i) => {
            const at = 6 + i * 16;
            const size = ico.readUInt32LE(at + 8);
            const offset = ico.readUInt32LE(at + 12);
            return { w: ico.readUInt8(at), h: ico.readUInt8(at + 1), bits: ico.readUInt16LE(at + 6), data: ico.subarray(offset, offset + size) };
        });
        expect(entries.map((e) => `${e.w}x${e.h}@${e.bits}`)).toEqual(['32x32@32', '48x48@32']);
        expect(entries[0].data.equals(pub('favicon-32.png'))).toBe(true);
        expect(entries[1].data.equals(pub('favicon-48.png'))).toBe(true);
    });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOUSE_HEAD_ICON_LINKS, HOUSE_MANIFEST_ICONS, SHORT_NAME_MAX, manifestIcons, shortNameOf } from '../lib/pwaIcons';

// The MyRSI icons from the owner's media kit. The manifest and the head name files that exist at the size they say; the raw
// document carries the house links the server would; an org's own icon is never a mask; short_name keeps whole words.

/** A PNG's width and height, from its IHDR chunk. */
const pngSize = (file: string): string => {
    const b = readFileSync(join(process.cwd(), 'public', file));
    expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
    return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

describe('the house icons', () => {
    it('every PNG the manifest and the head name is in public/ at the size it is declared', () => {
        for (const icon of HOUSE_MANIFEST_ICONS) {
            if (icon.type === 'image/png') expect(pngSize(icon.src.slice(1)), icon.src).toBe(icon.sizes);
            else expect(readFileSync(join(process.cwd(), 'public', icon.src.slice(1)), 'utf8')).toMatch(/^<svg /);
        }
        for (const [, href, sizes] of HOUSE_HEAD_ICON_LINKS.matchAll(/href="([^"]+)" sizes="([^"]+)"/g)) {
            expect(pngSize(href.slice(1)), href).toBe(sizes);
        }
        expect(HOUSE_MANIFEST_ICONS.filter((i) => i.purpose === 'maskable').map((i) => i.src)).toEqual(['/icon-maskable-512.png']);
    });

    it('the raw document (no server in front) carries the same links the server injects', () => {
        const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
        const links = (s: string) => Array.from(s.matchAll(/<link[^>]*rel="(?:icon|apple-touch-icon)"[^>]*>/g)).map((m) => m[0]);
        expect(links(html)).toEqual(links(HOUSE_HEAD_ICON_LINKS));
        expect(links(html)).toHaveLength(4);
    });

    it("an org's own icon is offered as any alone", () => {
        expect(manifestIcons({ src: 'https://cdn.example/o.webp', type: 'image/webp' }).every((i) => i.purpose === 'any')).toBe(true);
        expect(manifestIcons({ src: '/uploads/o.png', type: 'image/png' }).map((i) => i.src)).toEqual(['/uploads/o.png', '/uploads/o.png']);
    });
});

describe('short_name', () => {
    it.each([
        ['Lyra', 'Lyra'],
        ['  Twelve Chars  ', 'Twelve Chars'],
        ['Operations Terminal', 'Operations'],
        ["Jim's Rescue Wing", "Jim's Rescue"],
        ['ACME - Mining Corp', 'ACME'],
        ['Red: Squadron Nine', 'Red'],
        ['Interstellar Industries', 'Interstellar'],
        ['Supercalifragilistic Org', 'Supercalifra'],
    ])('%j is %j', (name, short) => {
        expect(shortNameOf(name)).toBe(short);
        expect(Array.from(shortNameOf(name)).length).toBeLessThanOrEqual(SHORT_NAME_MAX);
    });
});

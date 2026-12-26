// @vitest-environment node
// A heading's level and an image's alt and title are held to a shape in every profile that keeps them, never stored as
// sent; a level is a whole number 1 to 6 (else the key is dropped), an alt or title a string of at most 500 characters
// (else dropped). The real sanitizer.
import { describe, it, expect } from 'vitest';
import { sanitizeTiptapJson } from '../lib/tiptapValidate';

const heading = (level: unknown) => ({ type: 'doc', content: [{ type: 'heading', attrs: { level }, content: [{ type: 'text', text: 'Title' }] }] });
const image = (attrs: Record<string, unknown>) => ({ type: 'doc', content: [{ type: 'image', attrs: { src: 'https://cdn.example.com/a.png', ...attrs } }] });
const first = (doc: unknown) => (doc as { content: Array<{ type: string; attrs?: Record<string, unknown> }> }).content[0];

describe('a heading\'s level', () => {
    for (const mode of ['wiki', 'blog', 'wikiPage'] as const) {
        it(`${mode}: "7", "x", 7, 0 and 2.5 are dropped; 3 is kept`, () => {
            for (const bad of ['7', 'x', 7, 0, 2.5]) {
                expect(first(sanitizeTiptapJson(heading(bad), mode)).attrs?.level, `${mode} ${JSON.stringify(bad)}`).toBeUndefined();
            }
            expect(first(sanitizeTiptapJson(heading(3), mode)).attrs?.level).toBe(3);
        });
    }
});

describe('an image\'s alt and title', () => {
    for (const mode of ['wiki', 'blog'] as const) {
        it(`${mode}: a 600-character alt or title is dropped; a 20-character one, or a number, as shaped`, () => {
            const long = 'a'.repeat(600);
            const short = 'A ship at the pad...';
            const big = first(sanitizeTiptapJson(image({ alt: long, title: long }), mode));
            expect(big.type).toBe('image');
            expect(big.attrs?.alt).toBeUndefined();
            expect(big.attrs?.title).toBeUndefined();
            expect(first(sanitizeTiptapJson(image({ alt: short, title: short }), mode)).attrs).toMatchObject({ alt: short, title: short });
            expect(first(sanitizeTiptapJson(image({ alt: 42 }), mode)).attrs?.alt).toBeUndefined();
        });
    }
});

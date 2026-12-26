import { describe, it, expect } from 'vitest';
import { collectImageSrcs } from '../lib/tiptapValidate';

const doc = {
    type: 'doc',
    content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'hi' }] },
        { type: 'image', attrs: { src: 'org/O1/wiki/a.webp', alt: 'a' } },
        {
            type: 'blockquote',
            content: [
                { type: 'image', attrs: { src: 'https://ext.example/b.png' } },
                { type: 'image', attrs: { src: 'org/O1/wiki/a.webp' } }, // duplicate
            ],
        },
        { type: 'image', attrs: {} },          // no src
        { type: 'image', attrs: { src: 123 } }, // non-string src
        { type: 'image' },                      // no attrs
    ],
};

describe('collectImageSrcs', () => {
    it('collects every image src, deep + deduped', () => {
        const s = collectImageSrcs(doc);
        expect(s).toBeInstanceOf(Set);
        expect([...s].sort()).toEqual(['https://ext.example/b.png', 'org/O1/wiki/a.webp']);
    });

    it('ignores non-image nodes and empty/non-string srcs', () => {
        const s = collectImageSrcs({ type: 'doc', content: [{ type: 'image', attrs: { src: '' } }, { type: 'paragraph' }] });
        expect(s.size).toBe(0);
    });

    it('handles null / undefined / primitive / empty input', () => {
        expect(collectImageSrcs(null).size).toBe(0);
        expect(collectImageSrcs(undefined).size).toBe(0);
        expect(collectImageSrcs({}).size).toBe(0);
        expect(collectImageSrcs('nope').size).toBe(0);
    });

    it('accumulates into a caller-supplied set', () => {
        const acc = new Set<string>(['pre']);
        collectImageSrcs(doc, acc);
        expect(acc.has('pre')).toBe(true);
        expect(acc.has('org/O1/wiki/a.webp')).toBe(true);
    });
});

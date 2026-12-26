// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { headIconsFor, syncHeadIconLinks } from '../lib/headIconLinks';
import { HOUSE_HEAD_ICONS } from '../lib/pwaIcons';

// The client failsafe's icon links on the real document's head (index.html, the MyRSI set the server also writes). A
// platform stand-in is no org icon; an org's icon replaces every icon link; taking it away brings the house set back; a head
// that already says the same is left alone.

const ICONS = 'link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]';
const freshHead = (): Document => new DOMParser().parseFromString(readFileSync(join(process.cwd(), 'index.html'), 'utf8'), 'text/html');
const links = (doc: Document) => Array.from(doc.head.querySelectorAll(ICONS));
const said = (doc: Document) => links(doc).map((l) => ({
    rel: l.getAttribute('rel'), href: l.getAttribute('href'), sizes: l.getAttribute('sizes') ?? undefined, type: l.getAttribute('type') ?? undefined,
}));
const house = HOUSE_HEAD_ICONS.map((l) => ({ rel: l.rel, href: l.href, sizes: l.sizes, type: l.type }));

describe('the head icon links once the branding lands', () => {
    it.each([['/media/cross-swords.png'], ['/icon.svg'], [''], [undefined], [null], [42]])('%j is no org icon: the MyRSI set stays, the same nodes', (own) => {
        const doc = freshHead();
        const served = links(doc);
        expect(said(doc)).toEqual(house);
        syncHeadIconLinks(doc, own);
        expect(links(doc)).toHaveLength(served.length);
        links(doc).forEach((link, i) => expect(link).toBe(served[i]));
        expect(headIconsFor(own)).toBe(HOUSE_HEAD_ICONS);
    });

    it("an org's icon takes every icon link, where the house set stood, and taking it away brings the set back", () => {
        const doc = freshHead();
        const manifest = doc.head.querySelector('link[rel="manifest"]') as Element;
        syncHeadIconLinks(doc, 'https://cdn.example/lyra.png');
        expect(said(doc)).toEqual([
            { rel: 'icon', href: 'https://cdn.example/lyra.png', sizes: undefined, type: undefined },
            { rel: 'apple-touch-icon', href: 'https://cdn.example/lyra.png', sizes: undefined, type: undefined },
        ]);
        const kids = Array.from(doc.head.children);
        expect(kids.indexOf(links(doc)[0])).toBeGreaterThan(kids.indexOf(manifest));
        syncHeadIconLinks(doc, undefined);
        expect(said(doc)).toEqual(house);
    });

    it('a stray shortcut icon or precomposed touch icon is replaced too, and a nested one never throws', () => {
        const doc = freshHead();
        doc.head.insertAdjacentHTML('afterbegin', '<link rel="shortcut icon" href="/favicon.ico"><link rel="apple-touch-icon-precomposed" href="/old.png">');
        syncHeadIconLinks(doc, '/media/cross-swords.png');
        expect(said(doc)).toEqual(house);
        const bare = new DOMParser().parseFromString('<html><head><noscript><link rel="icon" href="/x.png"></noscript></head></html>', 'text/html');
        expect(() => syncHeadIconLinks(bare, '/uploads/o.png')).not.toThrow();
    });
});

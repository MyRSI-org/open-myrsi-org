import { describe, it, expect } from 'vitest';
import { ALLOWED_IFRAME_HOSTS, EMBED_PATHS, EMBED_SANDBOX, isAllowedIframeSrc } from '../lib/embedHosts';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml } from '../lib/tiptapValidate';

// The embed allowlist admitted hosts that serve anyone's active content (codepen, stackblitz, a Google Form) on any
// path, framed with allow-popups. Media players only now, each on its embed paths, and a frame that may run its player
// and nothing else. Pages shared with a partner carry no frame at all (tests/alliancePartnerPages, tests/orgMediaDocs:
// signDocMediaForPartner).

const FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSf/viewform';
const PEN = 'https://codepen.io/someone/embed/abcd';
const PEN_FULL = 'https://codepen.io/someone/full/abcd';
const BLITZ = 'https://stackblitz.com/edit/x?embed=1';

describe('the allowlist: media players, on their embed paths', () => {
    it('refuses a Google Form, codepen and stackblitz', () => {
        for (const src of [FORM, PEN, PEN_FULL, BLITZ]) expect(isAllowedIframeSrc(src), src).toBe(false);
        expect(ALLOWED_IFRAME_HOSTS).not.toContain('codepen.io');
        expect(ALLOWED_IFRAME_HOSTS).not.toContain('stackblitz.com');
    });

    it('refuses an allowed host off its embed path, a sub-host, a port, credentials or an encoded separator', () => {
        for (const src of [
            'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            'https://www.google.com/search?q=x',
            'https://calendar.google.com/calendar/u/0/r',
            'https://drive.google.com/drive/folders/x',
            'https://player.vimeo.com/api/player.js',
            'https://evil.player.vimeo.com/video/1',
            'https://player.vimeo.com:8443/video/1',
            'https://u:p@player.vimeo.com/video/1',
            'https://docs.google.com/document/d/..%2f..%2fforms/d/e/x/viewform',
            'https://www.youtube.com/embed/..%5cwatch',
            'http://player.vimeo.com/video/1',
        ]) expect(isAllowedIframeSrc(src), src).toBe(false);
    });

    it('keeps the players on their embed paths', () => {
        for (const src of [
            'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
            'https://www.youtube.com/embed/dQw4w9WgXcQ',
            'https://player.vimeo.com/video/76979871',
            'https://open.spotify.com/embed/track/x',
            'https://calendar.google.com/calendar/embed?src=x',
            'https://www.google.com/maps/embed?pb=x',
            'https://docs.google.com/presentation/d/e/x/embed',
            'https://drive.google.com/file/d/x/preview',
        ]) expect(isAllowedIframeSrc(src), src).toBe(true);
    });

    it('every host has embed paths, and only the listed hosts do', () => {
        expect(Object.keys(EMBED_PATHS).sort()).toEqual([...ALLOWED_IFRAME_HOSTS].sort());
    });
});

describe('the write boundary and the emitter', () => {
    const doc = (...srcs: string[]) => ({ type: 'doc', content: srcs.map((src) => ({ type: 'iframe', attrs: { src } })) });

    it('a saved page keeps no Form and no pen frame; a stored one draws nothing on read', () => {
        expect(JSON.stringify(sanitizeTiptapJson(doc(FORM, PEN), 'wikiPage') ?? null)).not.toMatch(/iframe|codepen|forms/);
        const html = tiptapJsonToSafeHtml(doc(FORM, PEN), 'wiki');
        expect(html).not.toContain('<iframe');
    });

    it('a frame may run its player and nothing else: no popups, no top navigation, no forms; no referrer', () => {
        for (const banned of ['allow-popups', 'allow-top-navigation', 'allow-forms', 'allow-modals']) expect(EMBED_SANDBOX).not.toContain(banned);
        const html = tiptapJsonToSafeHtml(doc('https://player.vimeo.com/video/76979871'), 'wiki');
        expect(html).toContain(`sandbox="${EMBED_SANDBOX}"`);
        expect(html).toContain('referrerpolicy="no-referrer"');
        expect(html).not.toContain('allow-popups');
    });
});

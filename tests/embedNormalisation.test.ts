import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
    ALLOWED_IFRAME_HOSTS,
    YOUTUBE_EMBED_HOST,
    isAllowedIframeSrc,
    normalizeEmbedSrc,
} from '../lib/embedHosts';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml } from '../lib/tiptapValidate';

// WHY THIS INVARIANT MATTERS
// --------------------------
// normalizeEmbedSrc runs IN FRONT of isAllowedIframeSrc at the write boundary, so a
// sloppy normaliser would BE the embed allowlist bypass rather than a fix for it. The
// property that has to hold is narrow and testable: it may only ever map one YouTube
// URL to another YouTube URL, and it must build its output from a validated video id
// instead of editing attacker-supplied text. Everything else must come back null and
// face the allowlist unchanged.
//
// The bug it fixes: Tiptap's Youtube extension stores the URL as pasted, so
// `youtu.be/ID` and non-www `youtube.com/watch?v=ID` were DELETED on save (neither
// host is allowlisted), and `www.youtube.com/watch?v=ID` — which does pass — was
// emitted into an <iframe> that YouTube refuses to frame, i.e. a blank box on every
// public News article and Roadmap.

const VIDEO = 'dQw4w9WgXcQ';
const EMBED = `https://${YOUTUBE_EMBED_HOST}/embed/${VIDEO}`;
const doc = (content: unknown[]) => ({ type: 'doc', content });

describe('normalizeEmbedSrc — recognised YouTube shapes', () => {
    it.each([
        ['youtu.be short link', `https://youtu.be/${VIDEO}`],
        ['non-www watch', `https://youtube.com/watch?v=${VIDEO}`],
        ['www watch', `https://www.youtube.com/watch?v=${VIDEO}`],
        ['mobile watch', `https://m.youtube.com/watch?v=${VIDEO}`],
        ['music watch', `https://music.youtube.com/watch?v=${VIDEO}`],
        ['shorts', `https://www.youtube.com/shorts/${VIDEO}`],
        ['live', `https://www.youtube.com/live/${VIDEO}`],
        ['legacy /v/', `https://www.youtube.com/v/${VIDEO}`],
        ['already an embed', `https://www.youtube.com/embed/${VIDEO}`],
        ['already a nocookie embed', `https://www.youtube-nocookie.com/embed/${VIDEO}`],
        ['watch with extra params', `https://www.youtube.com/watch?v=${VIDEO}&list=PLx&index=2`],
    ])('%s -> canonical embed', (_label, input) => {
        expect(normalizeEmbedSrc(input)).toBe(EMBED);
    });

    it.each([
        [`https://youtu.be/${VIDEO}?t=90`, 90],
        [`https://www.youtube.com/watch?v=${VIDEO}&t=90s`, 90],
        [`https://www.youtube.com/embed/${VIDEO}?start=90`, 90],
    ])('preserves the start timestamp in %s', (input, seconds) => {
        expect(normalizeEmbedSrc(input)).toBe(`${EMBED}?start=${seconds}`);
    });

    it.each([
        `https://youtu.be/${VIDEO}?t=abc`,
        `https://youtu.be/${VIDEO}?t=-5`,
        `https://youtu.be/${VIDEO}?t=9999999999`,
    ])('drops an unparseable timestamp rather than passing it through: %s', (input) => {
        expect(normalizeEmbedSrc(input)).toBe(EMBED);
    });

    it('always emits an allowlisted host', () => {
        expect(ALLOWED_IFRAME_HOSTS).toContain(YOUTUBE_EMBED_HOST);
        expect(isAllowedIframeSrc(EMBED)).toBe(true);
    });
});

describe('normalizeEmbedSrc — must never manufacture an allowlisted URL', () => {
    // Each of these is refused BOTH by the normaliser (returns null) and, with the
    // caller's `?? src` fallback applied, by the allowlist. Two independent failures.
    it.each([
        ['suffix trick', `https://www.youtube.com.evil.example/watch?v=${VIDEO}`],
        ['query trick', `https://evil.example/?x=https://youtu.be/${VIDEO}`],
        ['path trick', `https://evil.example/youtu.be/${VIDEO}`],
        ['userinfo trick', `https://www.youtube.com@evil.example/watch?v=${VIDEO}`],
        ['trailing-dot host', `https://www.youtube.com./watch?v=${VIDEO}`],
        ['plaintext is never upgraded', `http://www.youtube.com/watch?v=${VIDEO}`],
        ['protocol-relative', `//www.youtube.com/watch?v=${VIDEO}`],
        ['javascript scheme', `javascript:alert(1)//youtu.be/${VIDEO}`],
        ['data scheme', `data:text/html,<b>youtu.be/${VIDEO}</b>`],
        ['not a url at all', `youtu.be/${VIDEO}`],
        ['empty string', ''],
    ])('%s is not normalised and does not become allowlisted', (_label, input) => {
        expect(normalizeEmbedSrc(input)).toBeNull();
        expect(isAllowedIframeSrc(normalizeEmbedSrc(input) ?? input)).toBe(false);
    });

    it.each([undefined, null, 42, {}, [], true])('refuses non-string input (%s)', (input) => {
        expect(normalizeEmbedSrc(input)).toBeNull();
    });

    it.each([
        ['too short an id', `https://youtu.be/abc`],
        ['too long an id', `https://youtu.be/${VIDEO}XXXX`],
        ['id with a slash', `https://youtu.be/${VIDEO}/extra`],
        ['id with a dot', `https://www.youtube.com/watch?v=${VIDEO}.evil`],
        ['a channel page', 'https://www.youtube.com/@somechannel'],
        ['a playlist page', 'https://www.youtube.com/playlist?list=PLxyz'],
    ])('leaves %s for the allowlist to judge', (_label, input) => {
        expect(normalizeEmbedSrc(input)).toBeNull();
    });

    it('only ever returns a URL on the canonical embed origin', () => {
        const probes = [
            `https://youtu.be/${VIDEO}`,
            `https://youtube.com/watch?v=${VIDEO}`,
            `https://m.youtube.com/shorts/${VIDEO}`,
            `https://music.youtube.com/watch?v=${VIDEO}`,
            `https://www.youtube-nocookie.com/embed/${VIDEO}?start=5`,
        ];
        for (const probe of probes) {
            const out = normalizeEmbedSrc(probe);
            expect(out, probe).not.toBeNull();
            expect(new URL(out as string).origin).toBe(`https://${YOUTUBE_EMBED_HOST}`);
        }
    });
});

describe('normalizeEmbedSrc — must not damage an embed that already worked', () => {
    // These inputs were ALREADY allowlisted, so they were stored and rendered verbatim
    // and worked. Rewriting them is a pure regression — and one that lands without any
    // author action, because tiptapJsonToSafeHtml re-sanitises on the READ path and
    // IframeExtension.renderHTML normalises client-side. There is no wiki revision table,
    // so the next save of an affected page would destroy the list/channel id for good.
    const RESERVED = [
        ['playlist embed', 'https://www.youtube.com/embed/videoseries?list=PLabcdefghijklmnop'],
        ['channel live embed', 'https://www.youtube.com/embed/live_stream?channel=UCabcdefghijklmnopqrst'],
    ] as const;

    it.each(RESERVED)('%s: the reserved segment is not mistaken for a video id', (_label, src) => {
        // Both 'videoseries' and 'live_stream' are, by coincidence, exactly 11 characters
        // from the video-id alphabet — so they match YOUTUBE_ID_RE and would otherwise be
        // rebuilt as /embed/videoseries, which YouTube serves as an error.
        expect('videoseries').toHaveLength(11);
        expect('live_stream').toHaveLength(11);
        expect(normalizeEmbedSrc(src)).toBeNull();
        expect(isAllowedIframeSrc(src), 'was already allowlisted, so it must stay untouched').toBe(true);
    });

    it.each([
        `https://www.youtube.com/watch?v=videoseries`,
        `https://www.youtube.com/watch?v=live_stream`,
        `https://youtu.be/videoseries`,
        `https://youtu.be/live_stream`,
        `https://www.youtube.com/embed/videoseries`,
    ])('refuses the reserved segment even where no parameter reveals it: %s', (src) => {
        // Isolates the reserved-segment check from the /embed/ parameter guard above.
        // Those two overlap on the URLs that matter in practice (a real playlist embed
        // always carries ?list=), so without this case the check would be untested code
        // — a mutation deleting it left the suite green until these were added.
        expect(normalizeEmbedSrc(src)).toBeNull();
    });

    it.each([
        ['a playlist', `https://www.youtube.com/embed/${VIDEO}?list=PLxyz&index=3`],
        ['a loop', `https://www.youtube.com/embed/${VIDEO}?loop=1&playlist=${VIDEO}`],
        ['branding options', `https://www.youtube.com/embed/${VIDEO}?rel=0&modestbranding=1`],
    ])('leaves an /embed/ URL carrying %s alone rather than dropping its parameters', (_label, src) => {
        // This function re-emits only the timestamp, so rewriting an /embed/ URL with
        // other parameters would silently discard them. The nocookie upgrade is not
        // worth losing an author's playlist over.
        expect(normalizeEmbedSrc(src)).toBeNull();
        expect(isAllowedIframeSrc(src)).toBe(true);
    });

    it('still upgrades a bare /embed/ URL, where there is nothing to lose', () => {
        expect(normalizeEmbedSrc(`https://www.youtube.com/embed/${VIDEO}`)).toBe(EMBED);
        expect(normalizeEmbedSrc(`https://www.youtube.com/embed/${VIDEO}?start=90`)).toBe(`${EMBED}?start=90`);
        expect(normalizeEmbedSrc(`https://www.youtube.com/embed/${VIDEO}?t=90`)).toBe(`${EMBED}?start=90`);
    });

    it('survives the round trip through the real write boundary and emitter', () => {
        const src = 'https://www.youtube.com/embed/videoseries?list=PLabcdefghijklmnop';
        const cleaned = sanitizeTiptapJson(doc([{ type: 'iframe', attrs: { src } }]), 'wiki');
        expect(cleaned.content[0].attrs.src).toBe(src);
        expect(tiptapJsonToSafeHtml(doc([{ type: 'iframe', attrs: { src } }]), 'blog')).toContain(`<iframe src="${src}"`);
    });
});

describe('write boundary — the share link now survives a save', () => {
    it.each(['wiki', 'blog'] as const)('%s: a youtu.be paste is kept, not deleted', (mode) => {
        const d = doc([{ type: 'youtube', attrs: { src: `https://youtu.be/${VIDEO}` } }]);
        const cleaned = sanitizeTiptapJson(d, mode);
        expect(cleaned.content).toHaveLength(1);
        expect(cleaned.content[0].attrs.src).toBe(EMBED);
    });

    it('a stored /watch URL self-heals on read — no backfill needed', () => {
        // tiptapJsonToSafeHtml re-sanitises, so a document saved before this change
        // renders as a working embed rather than the blank box YouTube serves for a
        // framed /watch page.
        const stored = doc([{ type: 'youtube', attrs: { src: `https://www.youtube.com/watch?v=${VIDEO}` } }]);
        const html = tiptapJsonToSafeHtml(stored, 'blog');
        expect(html).toContain(`<iframe src="${EMBED}"`);
        expect(html).not.toContain('/watch?v=');
    });

    it('still DROPS a non-allowlisted embed host', () => {
        const bad = [
            'https://evil.example/x',
            `https://www.youtube.com.evil.example/watch?v=${VIDEO}`,
            `http://www.youtube.com/watch?v=${VIDEO}`,
        ];
        for (const src of bad) {
            const d = doc([{ type: 'youtube', attrs: { src } }]);
            expect(sanitizeTiptapJson(d, 'blog').content || [], src).toEqual([]);
            expect(tiptapJsonToSafeHtml(d, 'blog'), src).toBe('');
        }
    });

    it('leaves a non-YouTube allowlisted embed untouched', () => {
        const src = 'https://player.vimeo.com/video/123456';
        const cleaned = sanitizeTiptapJson(doc([{ type: 'iframe', attrs: { src } }]), 'blog');
        expect(cleaned.content[0].attrs.src).toBe(src);
    });
});

describe('CSP frame-src stays aligned with the embed allowlist', () => {
    // lib/embedHosts.ts states this alignment as a requirement: a host allowed there
    // but missing from frame-src is blocked by the browser (a silently dead embed),
    // and a host in frame-src but not allowlisted is a framing capability nothing
    // grants on purpose. Nothing checked it until now.
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const SERVER_TS = readFileSync(path.join(HERE, '..', 'server.ts'), 'utf8');

    const frameSrc = (() => {
        const match = /frame-src ([^;]+);/.exec(SERVER_TS);
        return match ? match[1].trim().split(/\s+/) : [];
    })();

    it('finds the frame-src directive it means to check', () => {
        expect(frameSrc.length, 'frame-src directive not found in server.ts').toBeGreaterThan(0);
    });

    it('every allowlisted embed host is framable', () => {
        const missing = ALLOWED_IFRAME_HOSTS.filter(host => !frameSrc.includes(`https://${host}`));
        expect(missing, 'allowlisted but absent from CSP frame-src — the browser blocks these embeds').toEqual([]);
    });

    it('frame-src grants nothing the allowlist does not', () => {
        const allowed = new Set<string>(ALLOWED_IFRAME_HOSTS);
        const extra = frameSrc
            .filter(source => source.startsWith('https://'))
            .filter(source => !allowed.has(source.slice('https://'.length)));
        expect(extra, 'present in CSP frame-src but not on the embed allowlist').toEqual([]);
    });

    it('the host normalisation emits is framable', () => {
        expect(frameSrc).toContain(`https://${YOUTUBE_EMBED_HOST}`);
    });
});

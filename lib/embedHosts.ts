// Single source of truth for which iframe/embed hosts rich content may reference.
//
// Imported by BOTH the browser Tiptap editor extension
// (components/views/wiki/extensions/IframeExtension.ts) AND the server-side
// sanitizer (lib/tiptapValidate.ts) so the allowlist can't drift between the
// write boundary and the editor. MUST stay aligned with the CSP `frame-src`
// directive in server.ts — an embed allowed here but missing from frame-src
// would be blocked by the browser, and vice-versa.
//
// Matching is on the parsed URL hostname by EQUALITY (never a substring or a suffix), so `youtube.com.evil.example`,
// `evil.example/?x=youtube.com` and `x.player.vimeo.com` are all rejected; then on the path, which must start with one of
// the host's embed paths.
//
// Media players only. A host that serves anyone's active content in its frame (codepen, stackblitz, a Google Form) drew a
// sign-in prompt or a form inside the trusted page, on our own org's pages and, through pages shared with partners, on
// another org's. Those hosts are gone, and every host kept answers only on its embed paths: a Docs document, deck or
// sheet, never a Form; a Drive file's preview; Calendar's and Maps' embeds. An org's stored embed that no longer matches
// is dropped by the sanitiser on its next save and by the read-side emitter, and the editor shows its blocked line in its
// place.

/** Each embed host with the paths it answers embeds on (a prefix of the URL's pathname). */
export const EMBED_PATHS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'www.youtube.com': ['/embed/'],
    'www.youtube-nocookie.com': ['/embed/'],
    'player.vimeo.com': ['/video/'],
    'open.spotify.com': ['/embed/', '/embed-podcast/'],
    'calendar.google.com': ['/calendar/embed'],
    'www.google.com': ['/maps/embed'],
    'docs.google.com': ['/document/d/', '/presentation/d/', '/spreadsheets/d/'],
    'drive.google.com': ['/file/d/'],
});

export const ALLOWED_IFRAME_HOSTS = [
    'www.youtube.com',
    'www.youtube-nocookie.com',
    'player.vimeo.com',
    'open.spotify.com',
    'calendar.google.com',
    'www.google.com',
    'docs.google.com',
    'drive.google.com',
] as const;

/**
 * What an embed's frame may do: run its player's script in its own origin, and no more. No popups (a frame's "open" is a
 * new window outside our page), no top navigation, no forms. Shared by the editor and the read-side emitter.
 */
export const EMBED_SANDBOX = 'allow-scripts allow-same-origin allow-presentation';

export function isAllowedIframeSrc(src: unknown): boolean {
    if (typeof src !== 'string' || !src) return false;
    try {
        const url = new URL(src);
        if (url.protocol !== 'https:') return false;
        if (url.username || url.password || url.port) return false;
        const paths = Object.prototype.hasOwnProperty.call(EMBED_PATHS, url.hostname) ? EMBED_PATHS[url.hostname] : undefined;
        if (!paths) return false;
        // The path as the URL parser left it: a dot segment or an encoded slash cannot climb out of the embed path.
        if (/%2f|%5c/i.test(url.pathname)) return false;
        return paths.some((p) => url.pathname.startsWith(p));
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// YouTube share-link normalisation
// ---------------------------------------------------------------------------
// Tiptap's Youtube extension stores the URL exactly as pasted; only the browser
// render path rewrites it to an embed URL. Two bugs fell out of that:
//
//  - `youtu.be/ID` and the perfectly canonical `youtube.com/watch?v=ID` are not in
//    ALLOWED_IFRAME_HOSTS, so the sanitiser DELETED the node on save. The author
//    pasted a share link, the toolbar accepted it, and the video was silently gone
//    afterwards — on wiki pages, blog/callout content and government docs alike.
//  - The shapes that did survive (`www.youtube.com/watch?v=ID`) were emitted into an
//    <iframe> by tiptapJsonToSafeHtml. YouTube refuses to frame a /watch page, so
//    every embed on the public News article and Roadmap rendered as a blank box.
//
// Normalising at the write boundary fixes both. No backfill migration is needed:
// tiptapJsonToSafeHtml re-sanitises on read, so already-stored documents heal the
// next time they are rendered or saved.
//
// SECURITY — this runs IN FRONT of isAllowedIframeSrc, so a sloppy normaliser would
// itself BE the bypass. Two properties make that impossible:
//
//  1. Dispatch is on the PARSED url.hostname compared by EQUALITY against a fixed
//     set — never a substring test. `evil.example/?x=youtube.com`,
//     `www.youtube.com.evil.example` and `https://www.youtube.com@evil.example/x`
//     all resolve to a hostname that is not in the set and are left untouched.
//  2. The output is BUILT, not edited: a hard-coded scheme, host and path plus a
//     video id validated against /^[A-Za-z0-9_-]{11}$/. That charset contains no
//     '/', '?', '#', ':' or '.', so no input can steer the result to another origin.
//
// Anything not recognised is returned as null and the caller falls back to the
// original src, which still faces the allowlist exactly as before. Normalisation
// only ever converts an already-YouTube URL into a different YouTube URL.

/** Hosts whose YouTube share links we recognise. Compared by EQUALITY, never substring. */
const YOUTUBE_WATCH_HOSTS = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
]);

/** youtu.be carries the id as the whole path and serves no embeds itself. */
const YOUTUBE_SHORT_HOST = 'youtu.be';

/** YouTube video ids are exactly 11 chars from this alphabet. */
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** /embed/ID, /shorts/ID, /live/ID, /v/ID — the id-bearing path shapes. */
const YOUTUBE_PATH_ID_RE = /^\/(?:embed|shorts|live|v)\/([^/?#]+)$/;

/**
 * The single host we emit. Matches `Youtube.configure({ nocookie: true })` in
 * WikiEditor, and is present in BOTH ALLOWED_IFRAME_HOSTS above and the CSP
 * `frame-src` directive in server.ts.
 */
export const YOUTUBE_EMBED_HOST = 'www.youtube-nocookie.com';

/** `?t=90`, `?t=90s` or `?start=90` — preserved so normalising cannot silently move a timestamp. */
function youtubeStartSeconds(url: URL): number | null {
    const raw = url.searchParams.get('start') ?? url.searchParams.get('t');
    if (raw === null) return null;
    const match = /^(\d{1,6})s?$/.exec(raw.trim());
    if (!match) return null;
    const seconds = Number(match[1]);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/**
 * Rewrite a recognised YouTube share link to its canonical embed URL.
 * Returns null for everything else — including non-https, unrecognised hosts, and
 * YouTube URLs with no video id (a playlist or channel page) — so callers fall back
 * to the original src and the allowlist decides, exactly as before.
 *
 * http is deliberately NOT upgraded to https: doing so would let a plaintext URL
 * enter the allowlist, which is a widening, not a fix.
 */
export function normalizeEmbedSrc(src: unknown): string | null {
    if (typeof src !== 'string' || !src) return null;

    let url: URL;
    try {
        url = new URL(src);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;

    let videoId: string | null = null;
    if (url.hostname === YOUTUBE_SHORT_HOST) {
        const segment = url.pathname.slice(1);
        if (YOUTUBE_ID_RE.test(segment)) videoId = segment;
    } else if (YOUTUBE_WATCH_HOSTS.has(url.hostname)) {
        if (url.pathname === '/watch') {
            const v = url.searchParams.get('v');
            if (v && YOUTUBE_ID_RE.test(v)) videoId = v;
        } else {
            const match = YOUTUBE_PATH_ID_RE.exec(url.pathname);
            if (match && YOUTUBE_ID_RE.test(match[1])) videoId = match[1];
        }
    }
    if (!videoId) return null;

    // 'videoseries' (playlist embeds) and 'live_stream' (channel live embeds) are
    // RESERVED path segments, not video ids — and by an unhappy coincidence BOTH are
    // exactly 11 characters drawn from the id alphabet, so they sail straight through
    // YOUTUBE_ID_RE. Rebuilding them discards the ?list=/?channel= that gives them
    // meaning and produces a URL YouTube serves as an error. They are already
    // allowlisted, so hand them back untouched.
    if (videoId === 'videoseries' || videoId === 'live_stream') return null;

    // An /embed/ URL is ALREADY an embed: it is allowlisted as it stands, and the only
    // thing rewriting it can achieve is the nocookie upgrade — at the cost of dropping
    // every embed parameter the author set (list, index, loop, playlist, rel,
    // cc_load_policy, …), because this function re-emits nothing but the timestamp. So
    // only rewrite one when there is demonstrably nothing to lose.
    if (url.pathname.startsWith('/embed/')) {
        for (const key of url.searchParams.keys()) {
            if (key !== 'start' && key !== 't') return null;
        }
    }

    const start = youtubeStartSeconds(url);
    return `https://${YOUTUBE_EMBED_HOST}/embed/${videoId}${start ? `?start=${start}` : ''}`;
}

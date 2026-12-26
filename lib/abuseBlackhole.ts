import type { IncomingHttpHeaders } from 'node:http';
import { ipKeyGenerator } from 'express-rate-limit';

// What the abuse block (server.ts) counts, and under which key. A trip answers 404 to everything from an address for five
// minutes, so a count must be the address's own doing: a page elsewhere that asks us for dead pictures must not shut its visitors out.

/** IPv6 is kept by /56, as every limiter in server.ts keeps it (its note beside `clientIpKey` says why /56). */
export const IPV6_KEY_SUBNET = 56;

/** The address as the tracker keeps it: an IPv4 (or a mapped one) as itself, an IPv6 by its /56, so one holder is one entry. */
export const abuseKeyOf = (ip: string): string => (ip === 'unknown' ? ip : ipKeyGenerator(ip, IPV6_KEY_SUBNET));

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.trim().toLowerCase();

/**
 * True for a request a page made the browser send: a picture, a script, a frame, a fetch, a form or a navigation from another
 * site, and anything our own page loads. A browser marks each (Sec-Fetch-Site and Sec-Fetch-Dest, which no
 * page can set or remove). Three carry no such mark: a WebSocket's handshake (a plain GET here, nothing takes the upgrade), known by
 * its key or its upgrade, and a report the browser posts for a page, both with an Origin, which a page can neither set nor drop;
 * and a film or a playlist Safari hands to the system's player (CoreMedia), which asks with no Origin either and is known by its
 * playback session or its name. What is left is a person's own typing (`none`, a document) and whatever is not a browser, which
 * sends none of these. A tool that forges one is not counted: it meets the same 404s and the same limiters.
 */
export function pageMadeRequest(headers: IncomingHttpHeaders): boolean {
    if (headers.origin || headers['sec-websocket-key'] || one(headers.upgrade) === 'websocket') return true;
    if (headers['x-playback-session-id'] || one(headers['user-agent'])?.startsWith('applecoremedia/')) return true;
    const site = one(headers['sec-fetch-site']);
    if (site === 'cross-site' || site === 'same-site' || site === 'same-origin') return true;
    const dest = one(headers['sec-fetch-dest']);
    return dest !== undefined && dest !== '' && dest !== 'document';
}

/**
 * Hashed static assets (Vite chunks under /assets/, icons, fonts) legitimately 404
 * for a returning client running a stale service worker during a deploy window —
 * the HTML references new chunk hashes the old SW tries to fetch. Those 404s must
 * NOT count toward the abuse blackhole, or that client self-DoSes itself for 5 min.
 * Route/wordlist probes (no static extension, e.g. /admin, /backup) still count.
 */
const STATIC_ASSET_404_RE = /^\/assets\/|\.(?:js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot)$/i;
/** An API's 404 is an answer (a record gone, a feed retired), never a probe; /api has its own limiter. */
const API_PATH_RE = /^\/api(?:\/|$)/i;

/** Whether a 404 answered at `path` (the address as asked for, its query left out) counts. */
export const countable404 = (path: string): boolean => !API_PATH_RE.test(path) && !STATIC_ASSET_404_RE.test(path);

/** The bot's interactions as server.ts routes them (`POST /api/discord/interactions/:orgId`): any case, one segment, an optional trailing slash, nothing wider. */
const PROVIDER_DOOR_RE = /^\/api\/discord\/interactions\/[^/]+\/?$/i;

/**
 * The door Discord calls from its own shared addresses. A blocked address still reaches it: a stranger can make Discord itself
 * send scanner paths (an interactions URL saved as one), and the block would then stop this server's bot too. The door proves its
 * sender with a signature and has its own limit, so the block adds nothing there.
 */
export const providerDoor = (method: string, path: string): boolean => method === 'POST' && PROVIDER_DOOR_RE.test(path);

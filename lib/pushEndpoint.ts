// SSRF guard for Web Push endpoint URLs.
//
// A push `endpoint` is an attacker-supplied URL (the browser's PushManager hands
// it to us, but a malicious authenticated client can POST any string). The server
// later issues an outbound request to it (`web-push` -> https.request), so an
// unvalidated endpoint turns `user:subscribe_push` + `user:test_push` into an
// authenticated server-side request primitive against the origin's own network.
//
// Real push services are always public HTTPS FQDNs on 443, so the string is held to the one
// rule every outbound address is (lib/ssrfGuard.ts assertPublicShardUrl), and to its own: no
// name ends with a dot, which no browser gives and which would be a second row for the same
// device. The NAME it resolves to is judged at the send, where the socket is pinned to the
// vetted public address (lib/pushTransport.ts).
//
// And its host is one of the four push services every mainstream browser uses (PUSH_SERVICE_HOSTS), so a member cannot
// register a server of their own and press Send a test to learn the origin's real address. Held at the save, at the send
// (a stored row on any other host is never dialled) and by Send a test, which refuses in words while one is stored. The
// host is judged as web-push dials it (WHATWG URL's hostname) and must also be spelt as a push service spells its host
// (SPELT_HOST_RE below).

import { ECDH } from 'node:crypto';
import { assertPublicShardUrl } from './ssrfGuard.js';

/**
 * The push services' hosts, each its service's documented domain and nothing wider: Google's Firebase Cloud Messaging
 * (Chrome, Edge on Android, Opera, Samsung Internet, Brave) answers on fcm.googleapis.com alone, never another
 * googleapis.com name (a storage bucket there logs who called it); Mozilla's autopush (Firefox) on names under
 * push.services.mozilla.com (updates.push.services.mozilla.com); Microsoft's WNS (Edge on Windows) on names under
 * notify.windows.com (wns2-*.notify.windows.com); Apple's web push (Safari) on names under push.apple.com
 * (web.push.apple.com). `under` is a subdomain only: the bare parent name is not a push endpoint.
 */
export const PUSH_SERVICE_HOSTS: Readonly<{ exact: readonly string[]; under: readonly string[] }> = Object.freeze({
    exact: Object.freeze(['fcm.googleapis.com']),
    under: Object.freeze(['push.services.mozilla.com', 'notify.windows.com', 'push.apple.com']),
});

/** Whether a host name (as URL gives it: lower case, no port) is one of the push services'. */
export function isPushServiceHost(hostname: string): boolean {
    if (PUSH_SERVICE_HOSTS.exact.includes(hostname)) return true;
    return PUSH_SERVICE_HOSTS.under.some((parent) => hostname.endsWith(`.${parent}`) && hostname.length > parent.length + 1);
}

/** A push service's host name: two or more labels of letters, digits and hyphens, no trailing dot. */
const PUSH_HOST_NAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/**
 * The host as the endpoint spells it: right after `https://`, letters, digits, dots and hyphens only, then `:443`, the path,
 * the query, the fragment or the end. web-push 4 dials `new URL(endpoint).hostname`, the host the check reads, and the
 * spelling is held on top of it: WHATWG keeps or decodes a host holding anything else (`;`, `'`, `{`, `}`, `` ` ``, `"`, a
 * percent escape, a full-width dot), and no push service spells its host so. web-push 3 dialled with the legacy url.parse,
 * which cut such a host at that character: the rule closed that gap and stays, so the host dialled is the host as written,
 * lower-cased, and at most PUSH_HOST_MAX_CHARS characters.
 */
const SPELT_HOST_RE = /^https:\/\/([A-Za-z0-9.-]+)(?::443)?(?:[/?#]|$)/;
/** A DNS name's longest spelling. */
const PUSH_HOST_MAX_CHARS = 253;

export function isAllowedPushEndpoint(endpoint: unknown): boolean {
    if (typeof endpoint !== 'string' || endpoint !== endpoint.trim()) return false;
    try {
        const host = new URL(assertPublicShardUrl(endpoint)).hostname;
        const spelt = SPELT_HOST_RE.exec(endpoint)?.[1]?.toLowerCase();
        return spelt === host && host.length <= PUSH_HOST_MAX_CHARS && PUSH_HOST_NAME_RE.test(host) && isPushServiceHost(host);
    } catch {
        return false;
    }
}

// The rest of a device registration, by shape. The stored blob is rebuilt from these alone, so nothing but two key
// strings and a number can land, and each is bounded: an object where a key goes, a megabyte string, or an injected
// column inside `expirationTime` is refused.

/** Bytes a base64 or base64url string decodes to, or null when it is not one (either alphabet, padding optional). */
function decodedBytes(s: unknown): number | null {
    if (typeof s !== 'string' || s.length === 0 || s.length > 128) return null;
    const body = s.replace(/={1,2}$/, '');
    if (!/^[A-Za-z0-9+/_-]+$/.test(body) || body.length % 4 === 1) return null;
    return Math.floor((body.length * 3) / 4);
}

/** Whether a base64 or base64url string is an uncompressed point ON P-256 (Node reads both alphabets). */
function isP256Point(s: string): boolean {
    try {
        const bytes = Buffer.from(s, 'base64');
        if (bytes.length !== 65 || bytes[0] !== 0x04) return false;
        ECDH.convertKey(bytes, 'prime256v1');
        return true;
    } catch {
        return false;
    }
}

/**
 * The two Web Push keys as the browser's PushSubscription gives them, or null. p256dh is the device's P-256 public key,
 * an uncompressed point of exactly 65 bytes that lies on the curve; auth is the 16-byte secret (up to 32 accepted). web-push
 * refuses anything else at send time, so a key that could never be used is refused at registration instead.
 */
export function pushKeysOf(raw: unknown): { p256dh: string; auth: string } | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { p256dh, auth } = raw as Record<string, unknown>;
    if (decodedBytes(p256dh) !== 65 || !isP256Point(p256dh as string)) return null;
    const authBytes = decodedBytes(auth);
    if (authBytes === null || authBytes < 16 || authBytes > 32) return null;
    return { p256dh: p256dh as string, auth: auth as string };
}

/**
 * A subscription's expirationTime: absent or null is none (null here); a whole, non-negative epoch millisecond count is
 * kept; anything else (an object, a string, NaN) is `undefined`, which the caller refuses.
 */
export function pushExpiryOf(raw: unknown): number | null | undefined {
    if (raw === undefined || raw === null) return null;
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

/**
 * The device's name as Me › Settings › Alerts lists it: the browser and the system the browser itself reported
 * (`deviceLabel`, components/views/personnel/settings/settingsModel.ts), only in that closed shape, never a raw user agent.
 * Anything else is no name (null), so the column can never hold a fingerprint or free text.
 */
export const PUSH_DEVICE_LABEL_RE = /^(Edge|Opera|Firefox|Chrome|Safari) on (iOS|Android|ChromeOS|Windows|macOS|Linux)$/;

export function pushDeviceLabelOf(raw: unknown): string | null {
    return typeof raw === 'string' && PUSH_DEVICE_LABEL_RE.test(raw) ? raw : null;
}

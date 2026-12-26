// Server-side OAuth CSRF state cookie for the Discord login flow.
//
// This is the SERVER half of the OAuth CSRF defence. Defence-in-depth: the client
// check lives entirely in the victim's sessionStorage, which the server can't see
// and a determined attacker who can drive the SPA could disable. Binding the
// round-trip to an HttpOnly cookie the attacker's origin can neither READ nor SET
// makes the server itself reject a forged/replayed callback.
//
// Flow:
//   1. Before redirecting to Discord the SPA calls `auth:begin_oauth`. The
//      dispatcher mints a random nonce, returns it in the body (so the SPA can
//      embed it as the trailing `state` segment) AND sets it here as a cookie.
//   2. On the callback `auth:discord_callback` must present an `oauthNonce` that
//      matches this cookie, or the dispatcher refuses the code exchange
//      (fail-closed). The cookie is one-time: cleared on every callback,
//      pass or fail, so a captured nonce can't be replayed.
//
// Cookie attributes:
//   - HttpOnly      — JS can't read it (the SPA learns the nonce from the
//                     begin_oauth response body, never from document.cookie),
//                     so an XSS foothold still can't lift the CSRF token.
//   - SameSite=Lax  — the Discord→our-site callback is a top-level GET
//                     navigation (Lax sends the cookie); the SPA's same-origin
//                     fetch to /api/services sends it regardless. Lax (not None)
//                     keeps it off cross-site sub-resource requests.
//   - Secure        — only when the request arrived over HTTPS, so http
//                     localhost dev still works; prod is always HTTPS.
//   - Path=/        — both /api/services calls (begin + callback) can see it.
//   - Max-Age 600s  — the round-trip to Discord and back is seconds, not hours.

import { timingSafeEqual } from 'node:crypto';
import { SESSION_COOKIE_HEADER_MAX } from './sessionCookie.js';

export const OAUTH_STATE_COOKIE = 'oauth_state';
/** `__Host-` name used on HTTPS — see the rationale in lib/sessionCookie.ts. A
 *  cross-tenant-writable state nonce would let one tenant subdomain seed the
 *  nonce another tenant's callback then validates against. */
export const OAUTH_STATE_COOKIE_HOST = `__Host-${OAUTH_STATE_COOKIE}`;
const MAX_AGE_SECONDS = 600;

function cookieName(secure: boolean): string {
    return secure ? OAUTH_STATE_COOKIE_HOST : OAUTH_STATE_COOKIE;
}

function sharedAttrs(secure: boolean): string {
    return `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** Set-Cookie value that stores the nonce for the OAuth round-trip. */
export function buildOAuthStateCookie(nonce: string, secure: boolean): string {
    return `${cookieName(secure)}=${encodeURIComponent(nonce)}; Max-Age=${MAX_AGE_SECONDS}; ${sharedAttrs(secure)}`;
}

/** Set-Cookie values that expire the one-time nonce cookie (both names on https). */
export function clearOAuthStateCookie(secure: boolean): string[] {
    const names = secure ? [OAUTH_STATE_COOKIE_HOST, OAUTH_STATE_COOKIE] : [OAUTH_STATE_COOKIE];
    return names.map(n => `${n}=; Max-Age=0; ${sharedAttrs(secure)}`);
}

/**
 * Extract the OAuth-state nonce from a request Cookie header, or null.
 *
 * `secure` decides whether the UNPREFIXED name is acceptable.
 *
 * The `__Host-` prefix is a promise the BROWSER enforces — host-only, secure, path=/,
 * no Domain attribute — and that is precisely what stops a sibling subdomain planting
 * a cookie on us. Accepting the unprefixed name on an https request re-admits the
 * domain-scoped cookie the prefix exists to exclude, and this reader did so
 * unconditionally and forever.
 *
 * This is a ONE-TIME nonce that lives for the length of a login round-trip, so the
 * fallback protects nothing on https. It stays for !secure because local development
 * is plain http, where a `__Host-` cookie cannot be set at all. (The session cookie's
 * reader, lib/sessionCookie.ts, draws its line by process instead: no plain name in
 * production.)
 */
export function readOAuthStateCookie(
    cookieHeader: string | undefined | null,
    secure: boolean,
): string | null {
    // A header past SESSION_COOKIE_HEADER_MAX holds no nonce and is not split, as the session cookie's reader does.
    if (!cookieHeader || cookieHeader.length > SESSION_COOKIE_HEADER_MAX) return null;
    let fallback: string | null = null;
    for (const part of cookieHeader.split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1) continue;
        const name = part.slice(0, eq).trim();
        if (name !== OAUTH_STATE_COOKIE && name !== OAUTH_STATE_COOKIE_HOST) continue;
        // An unprefixed part that cannot be used is not decoded: on https it is never read, and after the first it never wins.
        // 880 undecodable repeats would be 880 thrown errors a read (the session cookie's reader skips its repeats the same way).
        if (name === OAUTH_STATE_COOKIE && (secure || fallback !== null)) continue;
        const raw = part.slice(eq + 1).trim();
        if (!raw) continue;
        let value: string;
        try { value = decodeURIComponent(raw); } catch { value = raw; }
        if (name === OAUTH_STATE_COOKIE_HOST) return value;
        // On https the unprefixed name is not evidence of anything — skip it entirely
        // rather than holding it as a fallback.
        if (!secure) fallback ??= value;
    }
    return fallback;
}

/**
 * Constant-time equality for the cookie nonce vs the callback-presented nonce.
 * FAIL-CLOSED: a missing cookie, a missing presented value, or any length/byte
 * mismatch all reject. Constant-time so the comparison can't be probed byte by
 * byte (both operands are server-known secrets at this point).
 */
export function nonceMatches(presented: string | null | undefined, cookieNonce: string | null | undefined): boolean {
    if (!presented || !cookieNonce) return false;
    const a = Buffer.from(presented, 'utf8');
    const b = Buffer.from(cookieNonce, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

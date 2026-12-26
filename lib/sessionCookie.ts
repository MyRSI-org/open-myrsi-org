import { cookiesAreSecure } from './installation.js';

// Server-side session cookie for the tenant (HMAC) session token.
//
// Moves the long-lived session bearer OFF localStorage (XSS-exfiltratable) into an
// HttpOnly cookie that page JS cannot read. The server reads the session from this
// cookie ONLY (sessionTokenOf, below): an Authorization header is never a session.
//
// Cookie attributes (mirroring lib/oauthStateCookie.ts):
//   - HttpOnly      — JS can't read it, so an XSS foothold can't lift the session.
//   - SameSite=Lax  — the SPA's own same-origin fetches send it; it is WITHHELD on
//                     cross-site POST/fetch, which is what closes the CSRF surface a
//                     cookie would otherwise open. (GET /api/query is read-only, so the Lax top-level-GET
//                     carve-out is not a state-change vector.)
//   - Secure        — only when the request arrived over HTTPS (http localhost dev
//                     still works; prod is always HTTPS).
//   - Path=/        — every /api/* call can see it.
//   - host-only     — no Domain attribute, so the cookie is scoped to the exact
//                     tenant subdomain and never leaks across tenants.
//   - Max-Age 7d    — matches the JWT lifetime (lib/auth.ts TOKEN_LIFETIME_MS).

/** The plain name: written only on plain http (local development), where a `__Host-` cookie cannot be set. */
export const SESSION_COOKIE = 'myrsi_session';

/**
 * The `__Host-` prefixed name used on HTTPS.
 *
 * Every attribute the prefix demands is already set — Secure, Path=/, and no
 * Domain — so the prefix costs nothing and turns three comment lines into
 * something the BROWSER enforces. That matters specifically here: this platform
 * serves every tenant from its own subdomain of one registrable domain, so a
 * cookie that ever acquired `Domain=.myrsi.org` would be writable by any tenant
 * subdomain and readable on every other — a session-fixation primitive across
 * tenants. With the prefix a browser simply refuses such a Set-Cookie, so the
 * mistake cannot ship silently.
 *
 * Only on HTTPS: `__Host-` requires Secure, and Secure is dropped on plain-http
 * local dev, so a prefixed name there would be rejected by the browser and log
 * the developer out.
 */
export const SESSION_COOKIE_HOST = `__Host-${SESSION_COOKIE}`;
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

/** The name to WRITE for this request: prefixed only where the prefix is legal. */
function cookieName(secure: boolean): string {
    return secure ? SESSION_COOKIE_HOST : SESSION_COOKIE;
}

function sharedAttrs(secure: boolean): string {
    return `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** Set-Cookie value that stores the session token. */
export function buildSessionCookie(token: string, secure: boolean): string {
    return `${cookieName(secure)}=${encodeURIComponent(token)}; Max-Age=${MAX_AGE_SECONDS}; ${sharedAttrs(secure)}`;
}

/**
 * Set-Cookie values that expire the session cookie (logout).
 *
 * Returns BOTH names on https. Outside production the reader below accepts the plain
 * name too, and a development host reached over both plain http and https (a TLS proxy
 * in front of it) can hold one of each: a logout that cleared only the prefixed name
 * would leave the plain one live there — a logout that does not log you out.
 */
export function clearSessionCookie(secure: boolean): string[] {
    const names = secure ? [SESSION_COOKIE_HOST, SESSION_COOKIE] : [SESSION_COOKIE];
    return names.map(n => `${n}=; Max-Age=0; ${sharedAttrs(secure)}`);
}

/**
 * Does this process read the plain name at all? Not in production.
 *
 * The `__Host-` prefix is a promise the BROWSER enforces — host-only, secure, path=/,
 * no Domain attribute — and that is what stops a sibling subdomain planting a cookie on
 * us. Accepting the plain name in production would re-admit exactly the domain-scoped
 * cookie the prefix exists to exclude. Production never writes the plain name: the
 * dispatcher forces Secure there (api/services.ts `reqSecure`), so every session cookie
 * it issues is the `__Host-` one, and the plain name has nothing to carry. Outside
 * production it stays, because local development is plain http, where only the plain
 * name can be set (the OAuth state cookie's reader, lib/oauthStateCookie.ts, draws the
 * same line by request).
 */
function readsPlainName(): boolean {
    // A server reached over plain http (APP_URL says so) can only ever set the plain name.
    return process.env.NODE_ENV !== 'production' || !cookiesAreSecure();
}

/** A Cookie header past this length (8 kB, well over any real one: Node's own limit is 16 kB for every header together) is read as holding no session. */
export const SESSION_COOKIE_HEADER_MAX = 8 * 1024;

/**
 * Extract the session token from a request Cookie header, or null.
 *
 * Prefers the `__Host-` name: it is the one whose attributes the browser has actually
 * vouched for. The plain name is read only outside production (readsPlainName), and
 * only as a fallback when no prefixed value is present.
 *
 * A header longer than SESSION_COOKIE_HEADER_MAX carries no session: it is not split at all
 * (the limiter reads this header on every request it refuses), and the door treats the
 * caller as signed out.
 */
export function readSessionCookie(cookieHeader: string | undefined | null): string | null {
    if (!cookieHeader || cookieHeader.length > SESSION_COOKIE_HEADER_MAX) return null;
    const plain = readsPlainName();
    let fallback: string | null = null;
    for (const part of cookieHeader.split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1) continue;
        const name = part.slice(0, eq).trim();
        if (name !== SESSION_COOKIE && name !== SESSION_COOKIE_HOST) continue;
        // A plain part that cannot be used is not decoded: in production it is never read, and after the first it never
        // wins. The limiter reads this header on every request it refuses, and 880 undecodable repeats are 880 thrown errors.
        if (name === SESSION_COOKIE && (!plain || fallback !== null)) continue;
        const raw = part.slice(eq + 1).trim();
        if (!raw) continue;
        let value: string;
        try { value = decodeURIComponent(raw); } catch { value = raw; }
        if (name === SESSION_COOKIE_HOST) return value;
        fallback ??= value;
    }
    return fallback;
}

/**
 * The session a request carries: the HttpOnly session cookie, and nothing else.
 *
 * Every tenant door reads its session here (the dispatcher, the reads, the live stream, the uploads, the import's body
 * cap, the request allowance and the maintenance pass). An `Authorization` header is never a session: the browser holds
 * no token (the sign-in's answer carries none, `withoutSessionToken`, api/services.ts), so a bearer can only be one
 * lifted from somewhere, and replaying it from another machine must earn nothing. A request that sends one and no
 * cookie is a signed-out caller. Integrations ride their own credential, never a member's session: the feed's
 * `X-API-Key`, the Discord bot's signed route.
 */
export function sessionTokenOf(headers: { cookie?: string | string[] | undefined } | undefined | null): string | undefined {
    const raw = headers?.cookie;
    return readSessionCookie(typeof raw === 'string' ? raw : undefined) || undefined;
}

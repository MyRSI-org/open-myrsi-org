import { describe, it, expect, vi } from 'vitest';
import {
    OAUTH_STATE_COOKIE,
    OAUTH_STATE_COOKIE_HOST,
    buildOAuthStateCookie,
    clearOAuthStateCookie,
    readOAuthStateCookie,
    nonceMatches,
} from '../lib/oauthStateCookie';

// Unit tests for the server-side OAuth CSRF cookie helpers (Tier B). The dispatcher
// wiring is covered separately in tests/oauthStateBinding.test.ts; here we pin the
// cookie attributes (HttpOnly / SameSite=Lax / Secure-conditional), the round-trip
// parse, and the fail-closed nonce comparison.

describe('buildOAuthStateCookie', () => {
    it('emits the security attributes and the nonce', () => {
        const c = buildOAuthStateCookie('abc123', false);
        expect(c).toContain(`${OAUTH_STATE_COOKIE}=abc123`);
        expect(c).toContain('HttpOnly');
        expect(c).toContain('SameSite=Lax');
        expect(c).toContain('Path=/');
        expect(c).toContain('Max-Age=600');
    });

    it('omits Secure on plain http and includes it on https', () => {
        expect(buildOAuthStateCookie('n', false)).not.toContain('Secure');
        expect(buildOAuthStateCookie('n', true)).toContain('Secure');
    });

    it('url-encodes the nonce value', () => {
        const c = buildOAuthStateCookie('a b/c', false);
        expect(c).toContain(`${OAUTH_STATE_COOKIE}=a%20b%2Fc`);
    });
});

describe('clearOAuthStateCookie', () => {
    it('expires the cookie immediately and keeps the security attributes', () => {
        const c = clearOAuthStateCookie(true).join('\n');
        expect(c).toContain(`${OAUTH_STATE_COOKIE}=;`);
        expect(c).toContain('Max-Age=0');
        expect(c).toContain('HttpOnly');
        expect(c).toContain('SameSite=Lax');
        expect(c).toContain('Secure');
    });
});

describe('readOAuthStateCookie', () => {
    it('reads the nonce from a single-cookie header', () => {
        expect(readOAuthStateCookie('oauth_state=abc', false)).toBe('abc');
    });

    it('finds the cookie among others', () => {
        expect(readOAuthStateCookie('foo=1; oauth_state=abc; bar=2', false)).toBe('abc');
    });

    it('returns null when absent / empty / malformed', () => {
        expect(readOAuthStateCookie(undefined, false)).toBeNull();
        expect(readOAuthStateCookie('', false)).toBeNull();
        expect(readOAuthStateCookie('foo=1; bar=2', false)).toBeNull();
        expect(readOAuthStateCookie('oauth_state=', false)).toBeNull();
    });

    it('round-trips a value written by buildOAuthStateCookie', () => {
        // The header in build is `name=value; attrs`; readOAuthStateCookie parses
        // the `name=value` segment (a request Cookie header carries no attrs).
        const value = 'x y/z';
        const setCookie = buildOAuthStateCookie(value, false);
        const nameValue = setCookie.split(';')[0];
        expect(readOAuthStateCookie(nameValue, false)).toBe(value);
    });
});

describe('nonceMatches (fail-closed, constant-time)', () => {
    it('true only for an exact match', () => {
        expect(nonceMatches('abc', 'abc')).toBe(true);
    });

    it('false for a mismatch or differing length', () => {
        expect(nonceMatches('abc', 'abd')).toBe(false);
        expect(nonceMatches('abc', 'abcd')).toBe(false);
    });

    it('false when either side is missing', () => {
        expect(nonceMatches(undefined, 'abc')).toBe(false);
        expect(nonceMatches('abc', undefined)).toBe(false);
        expect(nonceMatches(null, null)).toBe(false);
        expect(nonceMatches('', '')).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// __Host- prefix
// ---------------------------------------------------------------------------
// Same rationale as the session cookie, one step earlier in the flow: a state
// nonce writable from a sibling tenant subdomain is a nonce an attacker can seed
// before sending the victim through the callback.
describe('__Host- prefix on the state nonce', () => {
    it('uses the prefixed name on https and the plain name on http dev', () => {
        expect(buildOAuthStateCookie('n', true).startsWith(`${OAUTH_STATE_COOKIE_HOST}=`)).toBe(true);
        expect(buildOAuthStateCookie('n', false).startsWith(`${OAUTH_STATE_COOKIE}=`)).toBe(true);
    });

    it('satisfies every rule the prefix imposes', () => {
        const c = buildOAuthStateCookie('n', true);
        expect(c).toContain('Secure');
        expect(c).toContain('Path=/');
        expect(c).not.toMatch(/Domain=/i);
    });

    it('reads both names, preferring the prefixed one', () => {
        // A login begun before the rollout carries the unprefixed cookie and must
        // still be able to complete its round-trip.
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE_HOST}=new`, false)).toBe('new');
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE}=old`, false)).toBe('old');
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE}=old; ${OAUTH_STATE_COOKIE_HOST}=new`, false)).toBe('new');
    });

    it('On HTTPS the unprefixed name is REFUSED, not held as a fallback', () => {
        // The `__Host-` prefix is a promise the browser enforces — host-only, secure,
        // path=/, no Domain — and that is what stops a sibling subdomain planting a
        // cookie on us. Accepting the unprefixed name on https permanently re-admits
        // exactly the domain-scoped cookie the prefix exists to exclude, and this
        // reader did so unconditionally and forever.
        //
        // There is no transitional window left to protect here, unlike the session
        // cookie: this is a ONE-TIME nonce living for the length of a login round
        // trip, so a login begun before the prefix shipped has long since completed
        // or expired.
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE}=old`, true)).toBeNull();
        // …and the prefixed one still works on https, which is the point.
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE_HOST}=new`, true)).toBe('new');
        // A browser holding both is already migrated — take the vouched-for one.
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE}=old; ${OAUTH_STATE_COOKIE_HOST}=new`, true)).toBe('new');
    });

    it('On plain http the unprefixed name is still accepted', () => {
        // Local development is http, where a `__Host-` cookie cannot be set at all.
        expect(readOAuthStateCookie(`${OAUTH_STATE_COOKIE}=old`, false)).toBe('old');
    });

    it('the one-time clear covers both names on https', () => {
        // The nonce is single-use: leaving the unprefixed copy behind would leave a
        // captured nonce replayable on a second exchange.
        const cleared = clearOAuthStateCookie(true);
        expect(cleared).toHaveLength(2);
        expect(cleared.some(c => c.startsWith(`${OAUTH_STATE_COOKIE_HOST}=;`))).toBe(true);
        expect(cleared.some(c => c.startsWith(`${OAUTH_STATE_COOKIE}=;`))).toBe(true);
    });
});

describe('readOAuthStateCookie decodes only a part it can use', () => {
    // 500 repeats (7.5 kB): a header past 8 kB is not split at all.
    const repeats = Array.from({ length: 500 }, () => 'oauth_state=%').join('; ');

    it('on https: 500 undecodable unprefixed repeats, then the prefixed value: that value, decoded once', () => {
        const spy = vi.spyOn(globalThis, 'decodeURIComponent');
        try {
            expect(readOAuthStateCookie(`${repeats}; ${OAUTH_STATE_COOKIE_HOST}=nonce-1`, true)).toBe('nonce-1');
            expect(spy).toHaveBeenCalledTimes(1);
        } finally { spy.mockRestore(); }
    });

    it('on http: the first unprefixed value still wins, and its repeats are not decoded', () => {
        const spy = vi.spyOn(globalThis, 'decodeURIComponent');
        try {
            expect(readOAuthStateCookie(`oauth_state=first; ${repeats}`, false)).toBe('first');
            expect(spy).toHaveBeenCalledTimes(1);
        } finally { spy.mockRestore(); }
        expect(readOAuthStateCookie(`oauth_state=first; oauth_state=second; ${OAUTH_STATE_COOKIE_HOST}=nonce-2`, false)).toBe('nonce-2');
    });
});

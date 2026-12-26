// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readOAuthStateCookie, OAUTH_STATE_COOKIE_HOST } from '../lib/oauthStateCookie';
import { SESSION_COOKIE_HEADER_MAX } from '../lib/sessionCookie';

// =============================================================================
// The portal's cookie reader and the OAuth state reader split a Cookie header of any length. Each now reads a header up to
// SESSION_COOKIE_HEADER_MAX (8 kB) as the session cookie's reader does, and one past it holds nothing and is not split.
// =============================================================================

/** A header of exactly `length` characters, the named cookie first and padding after it. */
const headerOf = (name: string, value: string, length: number): string => {
    const head = `${name}=${value}; pad=`;
    return head + 'x'.repeat(length - head.length);
};

describe('a Cookie header past 8 kB holds no cookie', () => {

    it('the OAuth state reader: read at the bound, nothing past it', () => {
        const nonce = 'a'.repeat(43);
        expect(readOAuthStateCookie(headerOf(OAUTH_STATE_COOKIE_HOST, nonce, SESSION_COOKIE_HEADER_MAX), true)).toBe(nonce);
        expect(readOAuthStateCookie(headerOf(OAUTH_STATE_COOKIE_HOST, nonce, SESSION_COOKIE_HEADER_MAX + 1), true)).toBeNull();
    });
});

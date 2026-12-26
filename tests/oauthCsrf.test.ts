import { describe, it, expect } from 'vitest';
import { verifyOAuthState } from '../lib/oauthCsrf';

// Pins the FAIL-CLOSED contract for the Discord login CSRF check. The historical
// bug: the inline guard only validated `if (rawState)`, so an attacker could
// craft a callback with a `code` but NO `state` to skip CSRF validation entirely
// (login CSRF — the victim's browser completes an attacker-supplied code). The
// trailing ':'-delimited segment of state is the nonce we minted pre-redirect.
describe('verifyOAuthState — Discord login CSRF (fail-closed)', () => {
    const NONCE = '11111111-2222-3333-4444-555555555555';

    it('accepts a login state whose trailing nonce matches the stored nonce', () => {
        expect(verifyOAuthState(`login:${NONCE}`, NONCE)).toBe(true);
    });

    // The check reads the trailing segment only, so a state with more segments still verifies by
    // construction — pinned so nobody "tightens" it to `login:` alone and breaks a callback
    // minted by an older tab mid-deploy.
    it('is grammar-agnostic: only the trailing segment is the nonce', () => {
        expect(verifyOAuthState(`anything:with:segments:${NONCE}`, NONCE)).toBe(true);
    });

    it('REJECTS a missing state param — the original fail-open bypass', () => {
        expect(verifyOAuthState(null, NONCE)).toBe(false);
        expect(verifyOAuthState(undefined, NONCE)).toBe(false);
        expect(verifyOAuthState('', NONCE)).toBe(false);
    });

    it('REJECTS when no nonce was stored before redirect', () => {
        expect(verifyOAuthState(`login:${NONCE}`, null)).toBe(false);
        expect(verifyOAuthState(`login:${NONCE}`, undefined)).toBe(false);
        expect(verifyOAuthState(`login:${NONCE}`, '')).toBe(false);
    });

    it('REJECTS a mismatched nonce', () => {
        expect(verifyOAuthState(`login:${NONCE}`, 'a-different-nonce')).toBe(false);
    });

    it('REJECTS a state with an empty trailing nonce segment', () => {
        expect(verifyOAuthState('login:', NONCE)).toBe(false);
        expect(verifyOAuthState('login:something:', NONCE)).toBe(false);
    });
});

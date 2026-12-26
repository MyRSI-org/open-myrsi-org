import { describe, it, expect } from 'vitest';
import { actions, PUBLIC_ACTIONS, SESSION_COOKIE_ACTIONS, applySessionCookie } from '../api/services';
import { signToken, isSessionTokenShape } from '../lib/auth';
import { SESSION_COOKIE_HOST } from '../lib/sessionCookie';

/** Minimal Set-Cookie recorder matching the CookieRes shape the dispatcher passes. */
function makeRes() {
    const headers: Record<string, string | string[]> = {};
    return {
        headers,
        getHeader: (n: string) => headers[n],
        setHeader: (n: string, v: string | string[]) => { headers[n] = v; },
        cookies: () => {
            const v = headers['Set-Cookie'];
            return v === undefined ? [] : (Array.isArray(v) ? v : [String(v)]);
        },
    };
}

const LIVEKIT_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJyb29tSm9pbiI6dHJ1ZX0.c2ln';

/**
 * The dispatcher used to decide whether to (re)issue the session cookie from the
 * SHAPE of the handler result — any object with a string `token`. lib/radio.ts's two
 * minters returned exactly that shape, so joining a voice channel overwrote the
 * member's session cookie with a LiveKit room JWT and logged them out on their next
 * page load.
 *
 * These are cross-artifact parity assertions in the same spirit as
 * permissionMapCoverage: a typo in SESSION_COOKIE_ACTIONS is a silently broken LOGIN,
 * not a 404, so the list is pinned against the real action registry.
 */
describe('session-cookie action allowlist', () => {
    it('every allowlisted key is a real registered action', () => {
        const unknown = Object.keys(SESSION_COOKIE_ACTIONS).filter(a => !Object.hasOwn(actions, a));
        expect(unknown, `SESSION_COOKIE_ACTIONS names actions that do not exist: ${unknown.join(', ')}`).toEqual([]);
    });

    it('names exactly the three session actions — the two issuers and the clear', () => {
        // Every signToken() call site in the repo lives in api/actions/auth.ts and
        // belongs to one of these two actions. If a third issuer is ever added, this
        // goes red and forces the allowlist to be updated with it.
        expect(SESSION_COOKIE_ACTIONS).toEqual({
            'auth:discord_callback': 'issue',
            'auth:finalize_setup': 'issue',
            'user:logout': 'clear',
        });
    });

    it('both issuers are PUBLIC_ACTIONS — which is why the gate cannot live at one call site', () => {
        // The authenticated dispatch never issues a cookie; an allowlist bolted onto
        // that call site alone would break login outright.
        for (const a of ['auth:discord_callback', 'auth:finalize_setup']) {
            expect(PUBLIC_ACTIONS, `${a} must stay public for the login flow`).toContain(a);
        }
    });

    it('the radio actions are NOT allowlisted — the defect itself', () => {
        for (const a of ['radio:auth', 'radio:op_auth']) {
            expect(Object.hasOwn(actions, a), `${a} should still be a registered action`).toBe(true);
            expect(Object.hasOwn(SESSION_COOKIE_ACTIONS, a)).toBe(false);
        }
    });

    it('no action outside auth:* / user:logout may write the session cookie', () => {
        const strays = Object.keys(SESSION_COOKIE_ACTIONS)
            .filter(a => !a.startsWith('auth:') && a !== 'user:logout');
        expect(strays).toEqual([]);
    });
});

/**
 * The allowlist's CONTENTS are pinned above; these prove applySessionCookie actually
 * consults it. Without this block, deleting the `if (!intent) return;` guard leaves
 * every assertion above still green — which is the tautological-test failure mode
 * this repo deliberately converted its source-scanning suites away from.
 */
describe('session-cookie writer enforces the allowlist', () => {
    it('radio:auth writes NO cookie, even returning a string token — the defect itself', () => {
        const res = makeRes();
        applySessionCookie(res, 'radio:auth', { token: LIVEKIT_JWT, url: 'wss://x.livekit.cloud' }, true);
        expect(res.cookies()).toEqual([]);
    });

    it('radio:op_auth writes NO cookie either', () => {
        const res = makeRes();
        applySessionCookie(res, 'radio:op_auth', { token: LIVEKIT_JWT, url: 'wss://x', roomName: 'op-1' }, true);
        expect(res.cookies()).toEqual([]);
    });

    it('no unlisted action can write a cookie, whatever it returns', () => {
        for (const action of ['admin:update_user', 'intel:create_report', 'user:heartbeat', 'wiki:save_page']) {
            const res = makeRes();
            applySessionCookie(res, action, { token: signToken({ userId: 7, memberCreatedAt: '2026-01-01T00:00:00+00:00' }) }, true);
            expect(res.cookies(), `${action} must not touch the session cookie`).toEqual([]);
        }
    });

    it('auth:discord_callback DOES issue the cookie — the allowlist must not break login', () => {
        const res = makeRes();
        applySessionCookie(res, 'auth:discord_callback', { token: signToken({ userId: 7, memberCreatedAt: '2026-01-01T00:00:00+00:00' }) }, true);
        expect(res.cookies().join('\n')).toContain(SESSION_COOKIE_HOST);
    });

    it('auth:finalize_setup issues it too', () => {
        const res = makeRes();
        applySessionCookie(res, 'auth:finalize_setup', { token: signToken({ userId: 9, memberCreatedAt: '2026-01-01T00:00:00+00:00' }) }, true);
        expect(res.cookies().join('\n')).toContain(SESSION_COOKIE_HOST);
    });

    it('user:logout clears, and clears BOTH names on https', () => {
        const res = makeRes();
        applySessionCookie(res, 'user:logout', undefined, true);
        expect(res.cookies().length).toBe(2);
        expect(res.cookies().join('\n')).toContain('Max-Age=0');
    });

    it('an allowlisted action returning no token declines quietly — the new-user login branch', () => {
        const res = makeRes();
        applySessionCookie(res, 'auth:discord_callback', { isNewUser: true }, true);
        expect(res.cookies()).toEqual([]);
    });

    it('an allowlisted action returning a LiveKit-shaped token is REFUSED by the second layer', () => {
        // Belt and braces: if the allowlist were ever widened by mistake, the shape
        // check still refuses to persist a credential that is not one of ours.
        const res = makeRes();
        applySessionCookie(res, 'auth:finalize_setup', { token: LIVEKIT_JWT }, true);
        expect(res.cookies()).toEqual([]);
    });

    it('appends to an existing Set-Cookie rather than clobbering it', () => {
        // The OAuth-state clear rides the same response as the login cookie.
        const res = makeRes();
        res.setHeader('Set-Cookie', ['__Host-oauth_state=; Max-Age=0']);
        applySessionCookie(res, 'auth:discord_callback', { token: signToken({ userId: 3, memberCreatedAt: '2026-01-01T00:00:00+00:00' }) }, true);
        expect(res.cookies().length).toBe(2);
        expect(res.cookies()[0]).toContain('oauth_state');
    });
});

describe('session token shape — the independent second layer', () => {
    it('accepts a real signToken output', () => {
        expect(isSessionTokenShape(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))).toBe(true);
    });

    it('rejects a three-segment JWT, which is what a LiveKit room token is', () => {
        // Rejected on structure alone, independently of the allowlist.
        expect(isSessionTokenShape('eyJhbGciOiJIUzI1NiJ9.eyJyb29tSm9pbiI6dHJ1ZX0.c2ln')).toBe(false);
    });

    it('rejects the degenerate shapes an empty or half-built credential produces', () => {
        for (const bad of ['', 'nodot', '.sig', 'payload.', 'a.b.c.d']) {
            expect(isSessionTokenShape(bad), `should reject ${JSON.stringify(bad)}`).toBe(false);
        }
    });
});

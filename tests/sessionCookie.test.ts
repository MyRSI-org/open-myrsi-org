import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildSessionCookie, clearSessionCookie, readSessionCookie, SESSION_COOKIE, SESSION_COOKIE_HOST, SESSION_COOKIE_HEADER_MAX } from '../lib/sessionCookie';

afterEach(() => { vi.unstubAllEnvs(); });

/**
 * The session token lives in an HttpOnly + SameSite=Lax cookie. HttpOnly is the XSS
 * protection; SameSite=Lax is the CSRF protection that a cookie would otherwise undo
 * vs. the old Authorization-header scheme. These attributes are load-bearing.
 */
describe('session cookie', () => {
    it('is named myrsi_session, and __Host-myrsi_session on https', () => {
        // The tools outside this repo that sign in by cookie (the look server, the probes) name it too: a rename is theirs as well.
        expect(SESSION_COOKIE).toBe('myrsi_session');
        expect(SESSION_COOKIE_HOST).toBe('__Host-myrsi_session');
    });

    it('builds an HttpOnly, SameSite=Lax, host-only, Path=/ cookie with a 7-day Max-Age', () => {
        const c = buildSessionCookie('tok-123', true);
        expect(c).toContain(`${SESSION_COOKIE_HOST}=tok-123`);
        expect(c).toContain('HttpOnly');
        expect(c).toContain('SameSite=Lax');
        expect(c).toContain('Path=/');
        expect(c).toContain('Secure');
        expect(c).toMatch(/Max-Age=604800\b/);     // 7 days
        expect(c).not.toMatch(/Domain=/i);          // host-only → tenant-scoped, never leaks across subdomains
    });

    it('omits Secure for a non-secure (http localhost dev) request', () => {
        expect(buildSessionCookie('t', false)).not.toContain('Secure');
    });

    it('URL-encodes the token value', () => {
        expect(buildSessionCookie('a b/c', true)).toContain('a%20b%2Fc');
    });

    it('clears with Max-Age=0 (still HttpOnly/Lax)', () => {
        const c = clearSessionCookie(true).join('\n');
        expect(c).toContain(`${SESSION_COOKIE}=;`);
        expect(c).toContain('Max-Age=0');
        expect(c).toContain('HttpOnly');
        expect(c).toContain('SameSite=Lax');
    });

    it('reads + decodes the token from a Cookie header, ignoring other cookies', () => {
        expect(readSessionCookie(`other=x; ${SESSION_COOKIE}=tok-9; foo=bar`)).toBe('tok-9');
        expect(readSessionCookie(`${SESSION_COOKIE}=a%20b%2Fc`)).toBe('a b/c');
    });

    it('returns null for a missing/empty cookie', () => {
        expect(readSessionCookie('other=x')).toBeNull();
        expect(readSessionCookie('')).toBeNull();
        expect(readSessionCookie(undefined)).toBeNull();
        expect(readSessionCookie(`${SESSION_COOKIE}=`)).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// __Host- prefix
// ---------------------------------------------------------------------------
// Every attribute the prefix demands was already set — Secure, Path=/, no Domain
// — so the prefix costs nothing and moves those three properties from a comment
// into something the BROWSER enforces. It matters here specifically because this
// platform serves every tenant from its own subdomain of one registrable domain:
// a cookie that ever acquired Domain=.myrsi.org would be writable by any tenant
// subdomain and readable on every other, which is a cross-tenant session-fixation
// primitive. With the prefix, a browser refuses such a Set-Cookie outright.
describe('__Host- prefix', () => {
    it('uses the prefixed name on https and the plain name on http dev', () => {
        // __Host- REQUIRES Secure, and Secure is dropped on plain-http localhost,
        // so a prefixed name there would be rejected by the browser and log the
        // developer out on every request.
        expect(buildSessionCookie('t', true).startsWith(`${SESSION_COOKIE_HOST}=`)).toBe(true);
        expect(buildSessionCookie('t', false).startsWith(`${SESSION_COOKIE}=`)).toBe(true);
        expect(buildSessionCookie('t', false)).not.toContain('__Host-');
    });

    it('the prefixed cookie satisfies every rule the prefix imposes', () => {
        // If any of these three drifts, the browser silently drops the cookie and
        // every request arrives unauthenticated.
        const c = buildSessionCookie('t', true);
        expect(c).toContain('Secure');
        expect(c).toContain('Path=/');
        expect(c).not.toMatch(/Domain=/i);
    });

    it('outside production reads BOTH names, preferring the prefixed one', () => {
        // Plain-http development writes the plain name; a development host reached over
        // both http and https can hold both, and the prefixed one is the cookie whose
        // attributes the browser has actually vouched for.
        expect(readSessionCookie(`${SESSION_COOKIE_HOST}=new`)).toBe('new');
        expect(readSessionCookie(`${SESSION_COOKIE}=old`)).toBe('old');
        expect(readSessionCookie(`${SESSION_COOKIE}=old; ${SESSION_COOKIE_HOST}=new`)).toBe('new');
        expect(readSessionCookie(`${SESSION_COOKIE_HOST}=new; ${SESSION_COOKIE}=old`)).toBe('new');
    });

    it('in production reads the prefixed name alone: the plain one is never written there, and is not evidence', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('APP_URL', 'https://ops.myrsi.org');
        expect(readSessionCookie(`${SESSION_COOKIE_HOST}=new`)).toBe('new');
        expect(readSessionCookie(`${SESSION_COOKIE}=planted`)).toBeNull();
        expect(readSessionCookie(`other=1; ${SESSION_COOKIE}=planted`)).toBeNull();
        expect(readSessionCookie(`${SESSION_COOKIE}=planted; ${SESSION_COOKIE_HOST}=new`)).toBe('new');
        expect(readSessionCookie(`${SESSION_COOKIE_HOST}=; ${SESSION_COOKIE}=planted`)).toBeNull();
    });

    it.each([['an http address', 'http://192.168.1.20:3000', undefined], ['no address at all', '', undefined], ['told so', 'https://ops.myrsi.org', '0']])(
        'in production over plain http the plain name is the only one a browser keeps, so it is read: %s', (_, url, own) => {
            vi.stubEnv('NODE_ENV', 'production');
            vi.stubEnv('APP_URL', url);
            vi.stubEnv('SESSION_COOKIE_SECURE', own);
            expect(readSessionCookie(`${SESSION_COOKIE}=mine`)).toBe('mine');
            expect(readSessionCookie(`${SESSION_COOKIE}=mine; ${SESSION_COOKIE_HOST}=new`)).toBe('new');
        });

    it('SESSION_COOKIE_SECURE=1 refuses the plain name whatever the address says', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('APP_URL', 'http://192.168.1.20:3000');
        vi.stubEnv('SESSION_COOKIE_SECURE', '1');
        expect(readSessionCookie(`${SESSION_COOKIE}=planted`)).toBeNull();
    });

    it('reads no other name ending in _session, prefixed or not', () => {
        expect(readSessionCookie('__Host-other_session=t; other_session=t; session=t')).toBeNull();
        expect(readSessionCookie(`x${SESSION_COOKIE_HOST}=t; ${SESSION_COOKIE}x=t`)).toBeNull();
    });

    it('LOGOUT clears both names on https — or it is not a logout', () => {
        // Outside production readSessionCookie accepts either name, so clearing only the
        // prefixed one would leave a plain cookie live and still accepted there.
        const cleared = clearSessionCookie(true);
        expect(cleared).toHaveLength(2);
        expect(cleared.some(c => c.startsWith(`${SESSION_COOKIE_HOST}=;`))).toBe(true);
        expect(cleared.some(c => c.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
        expect(cleared.every(c => c.includes('Max-Age=0'))).toBe(true);
    });

    it('clears only the plain name on http, where the prefixed one cannot exist', () => {
        const cleared = clearSessionCookie(false);
        expect(cleared).toHaveLength(1);
        expect(cleared[0].startsWith(`${SESSION_COOKIE}=;`)).toBe(true);
    });

    it('an empty prefixed cookie does not mask a live plain one', () => {
        // A cleared __Host- cookie arrives as `__Host-x=`. Treating that as the
        // answer would log out a browser that still holds a valid plain cookie.
        expect(readSessionCookie(`${SESSION_COOKIE_HOST}=; ${SESSION_COOKIE}=old`)).toBe('old');
    });
});

// ---------------------------------------------------------------------------
// A repeated name
// ---------------------------------------------------------------------------
// The request limiter (api/requestAllowance.ts) reads this header on every request under /api, the ones it refuses
// included. A value that does not decode costs a thrown error, so a header of nothing but them is read as one.
// Counted in decodes, not on the clock.
describe('a repeated name', () => {
    /** What was read, and how many values were decoded to read it. */
    function read(header: string): { token: string | null; decoded: number } {
        const decode = vi.spyOn(globalThis, 'decodeURIComponent');
        try {
            return { token: readSessionCookie(header), decoded: decode.mock.calls.length };
        } finally {
            decode.mockRestore();
        }
    }
    const repeats = (n: number, value: string): string => `${SESSION_COOKIE}=${value};`.repeat(n);
    const MOST = Math.floor((SESSION_COOKIE_HEADER_MAX - 40) / `${SESSION_COOKIE}=%;`.length);

    it('decodes the first plain value alone, whether or not it decodes', () => {
        // As many as the header may hold before it carries no session at all (the bound below).
        expect(repeats(MOST, '%').length).toBeGreaterThan(SESSION_COOKIE_HEADER_MAX - 60);
        expect(read(repeats(MOST, '%'))).toEqual({ token: '%', decoded: 1 });
        expect(read(repeats(Math.floor((SESSION_COOKIE_HEADER_MAX - 40) / `${SESSION_COOKIE}=a%20b;`.length), 'a%20b'))).toEqual({ token: 'a b', decoded: 1 });
    });

    it('keeps the first plain value, as before', () => {
        expect(read(`${SESSION_COOKIE}=first; ${SESSION_COOKIE}=second`)).toEqual({ token: 'first', decoded: 1 });
        // An empty one is no value: the first that says something is the first.
        expect(read(`${SESSION_COOKIE}=; ${SESSION_COOKIE}=second; ${SESSION_COOKIE}=third`)).toEqual({ token: 'second', decoded: 1 });
    });

    it('still reads a prefixed value that comes after them', () => {
        expect(read(`${repeats(MOST, '%')} ${SESSION_COOKIE_HOST}=new`)).toEqual({ token: 'new', decoded: 2 });
        expect(read(`${SESSION_COOKIE_HOST}=; ${repeats(3, 'old')} ${SESSION_COOKIE_HOST}=new`)).toEqual({ token: 'new', decoded: 2 });
    });

    it('never decodes another cookie', () => {
        expect(read(`${'other=%;'.repeat(900)} ${SESSION_COOKIE}=t`)).toEqual({ token: 't', decoded: 1 });
    });

    it('in production decodes no plain value at all', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('APP_URL', 'https://ops.myrsi.org');
        expect(read(repeats(MOST, '%'))).toEqual({ token: null, decoded: 0 });
        expect(read(`${repeats(MOST, '%')} ${SESSION_COOKIE_HOST}=new`)).toEqual({ token: 'new', decoded: 1 });
    });
});

// ---------------------------------------------------------------------------
// The header's length
// ---------------------------------------------------------------------------
// The limiter reads this header on every request it refuses: past SESSION_COOKIE_HEADER_MAX (8 kB) it is not split at all and
// carries no session (the door treats the caller as signed out). Mutation-proved: dropping the bound (the 9 kB case red).
describe('a Cookie header past the bound', () => {
    it('a 9 kB header holding a valid session cookie: no token, nothing decoded', () => {
        const decode = vi.spyOn(globalThis, 'decodeURIComponent');
        try {
            const header = `${'pad=' + 'x'.repeat(9 * 1024)}; ${SESSION_COOKIE_HOST}=tok-123`;
            expect(header.length).toBeGreaterThan(SESSION_COOKIE_HEADER_MAX);
            expect(readSessionCookie(header)).toBeNull();
            expect(decode).not.toHaveBeenCalled();
        } finally {
            decode.mockRestore();
        }
    });

    it('a normal header, and one just under the bound: the token as today', () => {
        expect(readSessionCookie(`theme=dark; ${SESSION_COOKIE_HOST}=tok-123`)).toBe('tok-123');
        const under = `${'pad=' + 'x'.repeat(SESSION_COOKIE_HEADER_MAX - 40)}; ${SESSION_COOKIE_HOST}=tok-123`;
        expect(under.length).toBeLessThanOrEqual(SESSION_COOKIE_HEADER_MAX);
        expect(readSessionCookie(under)).toBe('tok-123');
    });
});

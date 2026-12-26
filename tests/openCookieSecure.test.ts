// The dispatcher's own answers, whole: a browser drops a Secure cookie that comes over plain http without a word, and a cookie
// without the mark travels in the open. APP_URL decides, or the owner's own setting; a header of the request never does.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncomingHttpHeaders } from 'node:http';

const w = vi.hoisted(() => ({ token: '' }));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '00000000-0000-4000-8000-000000000001', slug: 'org' }) }));
vi.mock('../lib/db', () => ({ getPlatformSettings: async () => ({}), getUserById: async () => null, resolveActingUser: async (u: unknown) => u }));
vi.mock('../lib/authRateLimit', () => ({
    checkAuthRateLimit: () => ({ ok: true }),
    createRateLimiter: () => ({ check: () => ({ ok: true, retryAfter: 0 }), _reset: () => undefined, _bucketCount: () => 0 }),
}));
vi.mock('../api/actions/auth', () => ({ authActions: { 'auth:discord_callback': async () => ({ user: { id: 1 }, token: w.token, isNewUser: false }) } }));

import handler from '../api/services';
import { signToken } from '../lib/auth';

async function cookiesOf(action: string, payload: Record<string, unknown>, headers: IncomingHttpHeaders = {}): Promise<string[]> {
    const sent: Record<string, string | string[]> = {};
    const res = { status: () => res, json: () => res, setHeader: (k: string, v: string | string[]) => { sent[k.toLowerCase()] = v; return res; }, getHeader: (k: string) => sent[k.toLowerCase()] };
    await handler({ method: 'POST', body: { action, payload }, headers } as never, res as never);
    return [sent['set-cookie'] ?? []].flat();
}
/** Both cookies of a sign-in: the one that holds the round trip together, and the session itself. */
async function signIn(headers: IncomingHttpHeaders = {}): Promise<{ begun: string; session: string }> {
    const [begun] = await cookiesOf('auth:begin_oauth', {}, headers);
    const [pair] = begun.split(';');
    w.token = signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
    const after = await cookiesOf('auth:discord_callback', { code: 'x', redirectUri: 'r', oauthNonce: pair.slice(pair.indexOf('=') + 1) }, { ...headers, cookie: pair });
    return { begun, session: after.find((c) => /myrsi_session=[^;]/.test(c)) ?? '' };
}

describe('the cookies of a sign-in', () => {
    afterEach(() => vi.unstubAllEnvs());
    const settings = (appUrl: string, own?: string) => { vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('APP_URL', appUrl); vi.stubEnv('SESSION_COOKIE_SECURE', own); };

    it('an https address: both are marked Secure and carry the name a browser holds to it', async () => {
        settings('https://ops.lyra-rescue.org');
        const { begun, session } = await signIn();
        for (const c of [begun, session]) { expect(c).toMatch(/^__Host-/); expect(c).toContain('Secure'); expect(c).toContain('HttpOnly'); }
    });

    it('an http address: neither is, or nobody could sign in; what a request says of itself changes nothing', async () => {
        settings('http://192.168.1.20:3000');
        for (const headers of [{}, { 'x-forwarded-proto': 'https' }]) {
            const { begun, session } = await signIn(headers);
            for (const c of [begun, session]) { expect(c).not.toMatch(/^__Host-/); expect(c).not.toContain('Secure'); expect(c).toContain('HttpOnly'); }
        }
        settings('https://ops.lyra-rescue.org');
        expect((await signIn({ 'x-forwarded-proto': 'http' })).session).toContain('Secure');
    });

    it('the owner\'s own setting wins over the address', async () => {
        settings('http://192.168.1.20:3000', '1');
        expect((await signIn()).session).toContain('Secure');
        settings('https://ops.lyra-rescue.org', '0');
        expect((await signIn()).session).not.toContain('Secure');
    });
});

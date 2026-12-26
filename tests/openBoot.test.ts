import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootSecretsProblems, bootSecretsWarnings, leakedKeyWords, newInstallProblems, openCookieWords } from '../lib/envGuard';
import { cookiesAreSecure, publicAddress } from '../lib/installation';
import { isAllowedOAuthRedirect } from '../api/actions/auth';
import { readSessionCookie } from '../lib/sessionCookie';
import { connectSrcSources } from '../lib/cspConnectSrc';
import { resolveGeminiModel } from '../lib/geminiModels';
import { FAKE_ANON_JWT, FAKE_PUBLISHABLE, FAKE_SECRET, FAKE_SERVICE_ROLE_JWT } from './helpers/supabaseKeyFixtures';

vi.mock('../lib/supabaseServer', () => ({ supabase: { from: () => ({}) }, handleSupabaseError: () => undefined }));

const KEY = 'kV7rQ2mZ9xT4bN8wL1cH6yD3fG5jP0sA';
const SESSION = 'hU3nW8eR1tY6iO9pB4vC7xM2qK5zJ0dF';
const env = (over: Record<string, string>) => ({ NODE_ENV: 'production', JWT_SECRET: SESSION, SECRETS_ENCRYPTION_KEY: KEY, ...over });
afterEach(() => { vi.unstubAllEnvs(); vi.doUnmock('../lib/log'); vi.resetModules(); });

describe('what production starts with', () => {
    it('15.8 settings are enough: no payment, no platform address, no admin id', () => expect(bootSecretsProblems(env({}))).toEqual([]));
    it('a session secret under 16 characters is refused; a short, repeated or well-known one starts, and is a warning', () => {
        expect(bootSecretsProblems(env({ JWT_SECRET: 'short-secret-15' }))[0]).toMatch(/JWT_SECRET/);
        expect(bootSecretsProblems(env({ JWT_SECRET: 'eighteen-characters' }))).toEqual([]);
        expect(bootSecretsWarnings(env({ JWT_SECRET: 'eighteen-characters' }))[0]).toMatch(/JWT_SECRET/);
        for (const [name, value, why] of [
            ['JWT_SECRET', 'a'.repeat(40), /repeated pattern/], ['JWT_SECRET', 'q8Zt3xWv'.repeat(5), /repeated pattern/], ['JWT_SECRET', 'our-org-Password-2026-is-a-long-one', /well-known word/],
            ['SECRETS_ENCRYPTION_KEY', 'ab'.repeat(20), /repeated pattern/], ['SECRETS_ENCRYPTION_KEY', 'myrsi-changeme-0123456789-abcdefghij', /well-known word/],
        ] as const) {
            const e = env({ [name]: value });
            expect(bootSecretsProblems(e), value).toEqual([]);
            const said = bootSecretsWarnings(e);
            expect(said.some((s) => s.startsWith(name) && why.test(s)), value).toBe(true);
            expect(said.join(' ')).not.toContain(value);
        }
        expect(bootSecretsWarnings(env({}))).toEqual([]);
    });
    it('a new install is asked for 32 bytes and 8 different characters in both, and an upgrade never is', () => {
        expect(newInstallProblems(env({}))).toEqual([]);
        expect(newInstallProblems(env({ JWT_SECRET: 'q8Zt3xWv'.repeat(4) }))).toEqual([]);
        for (const weak of ['', 'eighteen-characters', 'abcdefg'.repeat(6), 'x'.repeat(31)]) {
            expect(newInstallProblems(env({ JWT_SECRET: weak })), weak).toEqual(['JWT_SECRET']);
            expect(newInstallProblems(env({ JWT_SECRET: weak, SECRETS_ENCRYPTION_KEY: weak })), weak).toEqual(['JWT_SECRET', 'SECRETS_ENCRYPTION_KEY']);
        }
        expect(newInstallProblems({ ...env({ JWT_SECRET: 'x' }), NODE_ENV: 'development' })).toEqual([]);
    });
    it('outside production nothing is refused, and what production would refuse is a warning', () => {
        const dev = { NODE_ENV: 'development', JWT_SECRET: 'short', SECRETS_ENCRYPTION_KEY: '' };
        expect(bootSecretsProblems(dev)).toEqual([]);
        expect(bootSecretsWarnings(dev).join('\n')).toMatch(/JWT_SECRET is shorter[^\n]*\n[^]*SECRETS_ENCRYPTION_KEY is not set/);
    });
    it('a missing encryption key is refused by name', () => expect(bootSecretsProblems(env({ SECRETS_ENCRYPTION_KEY: '' }))[0]).toMatch(/^SECRETS_ENCRYPTION_KEY/));
    it('a secret key in the old browser setting is named and does not stop the start; the keys that belonged there are not', () => {
        for (const leaked of [FAKE_SECRET, FAKE_SERVICE_ROLE_JWT]) {
            const e = env({ SUPABASE_ANON_KEY: leaked });
            expect(bootSecretsProblems(e)).toEqual([]);
            expect(leakedKeyWords(e)).toMatch(/sent it to every visitor[^]*restart and check that the site works\. Then, if the old key starts with sb_secret_, delete it\.[^]*turn off the legacy keys[^]*Take SUPABASE_ANON_KEY out last/);
            expect(leakedKeyWords(e)).not.toContain(leaked);
        }
        for (const fine of ['', 'your-anon-key', FAKE_ANON_JWT, FAKE_PUBLISHABLE]) expect(leakedKeyWords(env({ SUPABASE_ANON_KEY: fine })), fine).toBeNull();
    });
    it('old Supabase settings left behind are harmless', () => expect(bootSecretsProblems(env({ SUPABASE_ANON_KEY: 'x', SUPABASE_JWT_SECRET: 'y' }))).toEqual([]));
});

describe('what the server says as it starts', () => {
    async function said(over: Record<string, string>): Promise<Array<{ level: string; line: string }>> {
        const lines: Array<{ level: string; line: string }> = [];
        const write = (level: string) => (message: string, fields?: { words?: string }) => { lines.push({ level, line: fields?.words ?? message }); };
        vi.resetModules();
        const log = { warn: write('warn'), error: write('error'), info: write('info'), debug: write('debug'), child: () => log };
        vi.doMock('../lib/log', () => ({ log }));
        for (const [k, v] of Object.entries({ APP_URL: 'https://ops.example.org', SESSION_COOKIE_SECURE: '', SUPABASE_ANON_KEY: '', VAPID_PUBLIC_KEY: '', ...env({}), ...over })) vi.stubEnv(k, v);
        await import('../lib/envGuardBoot');
        return lines;
    }
    it('nothing, with good settings', async () => expect(await said({})).toEqual([]));
    it('that it is not in production, and what would be wrong there', async () => {
        const lines = await said({ NODE_ENV: 'development', JWT_SECRET: 'short' });
        expect(lines.every((l) => l.level === 'warn')).toBe(true);
        expect(lines[0].line).toMatch(/^NODE_ENV is not set to production/);
        expect(lines[1].line).toMatch(/^JWT_SECRET is shorter/);
    });
    it('a weak key and a leaked one as errors, unprotected cookies as a warning, each once and with no value', async () => {
        const lines = await said({ JWT_SECRET: 'eighteen-characters', SUPABASE_ANON_KEY: FAKE_SECRET, APP_URL: 'http://192.0.2.10:3000' });
        expect(lines.map((l) => [l.level, l.line.split(' ')[0]])).toEqual([['error', 'JWT_SECRET'], ['error', 'SUPABASE_ANON_KEY'], ['warn', 'Sign-in']]);
        const all = JSON.stringify(lines);
        for (const value of ['eighteen-characters', FAKE_SECRET, FAKE_SECRET.slice('sb_secret_'.length)]) expect(all).not.toContain(value);
    });
});

describe('the address', () => {
    it('cookies without the Secure mark are told of in production, and not on this machine itself', () => {
        const told = (address: string, secure = '') => { vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('APP_URL', address); vi.stubEnv('SESSION_COOKIE_SECURE', secure); return openCookieWords() !== null; };
        for (const open of ['http://ops.example.org', 'http://192.0.2.10:3000', 'http://localhost.example.org', '']) expect(told(open), open).toBe(true);
        for (const fine of ['https://ops.example.org', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://ops.localhost']) expect(told(fine), fine).toBe(false);
        expect(told('https://ops.example.org', '0')).toBe(true);
        expect(told('http://ops.example.org', '1')).toBe(false);
        vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('SESSION_COOKIE_SECURE', ''); expect(openCookieWords()).toBeNull();
    });
    it('cookies are Secure on an https address and plain on http, or as SESSION_COOKIE_SECURE says', () => {
        vi.stubEnv('SESSION_COOKIE_SECURE', '');
        vi.stubEnv('APP_URL', 'https://ops.myorg.gg'); expect(cookiesAreSecure()).toBe(true);
        vi.stubEnv('APP_URL', 'http://192.0.2.10:3000'); expect(cookiesAreSecure()).toBe(false);
        vi.stubEnv('SESSION_COOKIE_SECURE', 'true'); expect(cookiesAreSecure()).toBe(true);
    });
    it('in production over http the plain session cookie is read; over https it is not', () => {
        vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('SESSION_COOKIE_SECURE', '');
        vi.stubEnv('APP_URL', 'http://192.0.2.10:3000'); expect(readSessionCookie('myrsi_session=abc')).toBe('abc');
        vi.stubEnv('APP_URL', 'https://ops.myorg.gg'); expect(readSessionCookie('myrsi_session=abc')).toBeNull();
    });
    it('a sign-in may return to a web address of this server and to nothing dressed up as one', async () => {
        vi.stubEnv('APP_URL', 'https://ops.myorg.gg');
        expect(publicAddress()).toBe('https://ops.myorg.gg');
        expect(await isAllowedOAuthRedirect('https://ops.myorg.gg', 'o')).toBe(true);
        for (const bad of ['', 'https://ops.myorg.gg/path', 'https://u:p@ops.myorg.gg', 'javascript:alert(1)', 'ftp://ops.myorg.gg', 7]) expect(await isAllowedOAuthRedirect(bad, 'o'), String(bad)).toBe(false);
    });
    it('a voice server of your own is reachable from the page, by its one host', () => {
        vi.stubEnv('LIVEKIT_URL', 'wss://voice.example.org'); expect(connectSrcSources('')).toContain('wss://voice.example.org');
        vi.stubEnv('LIVEKIT_URL', 'wss://*.example.org'); expect(connectSrcSources('').join(' ')).not.toContain('example.org');
    });
});

it('only a listed Gemini model is ever called', () => {
    expect(resolveGeminiModel('gemini-2.5-pro')).toBe('gemini-3.8-flash');
    expect(resolveGeminiModel('%2e%2e/batches/x:cancel#')).toBe('gemini-3.5-flash-lite');
});

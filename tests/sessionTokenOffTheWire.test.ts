// @vitest-environment node
// The session never reaches a page's script.
//
// The 7-day session lives in the HttpOnly cookie. Its issuers (auth:discord_callback, the ban appeal session it can hand out,
// auth:finalize_setup) used to return the same token in the JSON as well; apiService kept it and sent it as
// `Authorization: Bearer`, and every tenant door read that header ahead of the cookie, so a script in the tab could lift a
// credential that worked from another machine until sign-out. Now:
//   - the dispatcher takes the token out of every answer, centrally (withoutSessionToken), whatever the action: the real
//     sign-ins through the real handler carry the cookie and `sessionIssued: true`, never the token, and a public action
//     that returned one anywhere in its answer (a future handler) has it taken out;
//   - the single-purpose tokens the wizard needs (rsiCodeToken, adminSetupToken) and a LiveKit JWT stay;
//   - the browser client sends no Authorization header at all (the doors refusing one: tests/foreignBearer.test.ts,
//     tests/tenantAuth.test.ts, tests/bodyCaps.test.ts, tests/requestAllowance.test.ts, tests/serverProcess.test.ts).
//
// Mutation-proved: the public dispatch answering `result` as it came; withoutSessionToken walking the top level only on the
// public path; the authenticated dispatch answering `result` as it came; apiService's Authorization header put back.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
    ctx: null as Record<string, unknown> | null,
    member: null as Record<string, unknown> | null,
    ban: null as Record<string, unknown> | null,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', () => ({
    getPlatformSettings: async () => ({}),
    isDiscordIdBanned: async () => false,
    findActiveBan: async () => h.ban,
    getBanNotice: async () => (h.ban ? { banId: 'b1', reason: 'r', appealStatus: null, canAppeal: true } : null),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
    findUserByDiscordId: async () => h.member,
    refreshUserAvatar: async () => undefined,
    createUser: async (u: { discordId: string; organizationId: string }) =>
        ({ id: 77, name: 'New', discordId: u.discordId, organizationId: u.organizationId, createdAt: '2026-11-28T09:00:00.222222+00:00' }),
    resolveActingUser: async (u: unknown) => u,
    withRsiHandleHeld: async (_org: string, _user: number | null, _handle: string, work: () => Promise<unknown>) => work(),
}));
vi.mock('../lib/db/staffNoteLinks', async (o) => ({ ...(await o<Record<string, unknown>>()), projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/discord', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: '123456789012345', username: 'nova', global_name: 'Nova', avatar: 'abc' }),
}));
vi.mock('../lib/rsi', async (o) => ({ ...(await o<Record<string, unknown>>()), verifyRsiHandle: async () => true }));

const services = await import('../api/services');
const { actions, PUBLIC_ACTIONS, SESSION_COOKIE_ACTIONS, withoutSessionToken } = services;
const handler = services.default;
const { signToken, verifyToken, issueRsiVerification, signAdminSetupToken } = await import('../lib/auth');
const { OAUTH_STATE_COOKIE } = await import('../lib/oauthStateCookie');
const { _resetAuthRateLimit } = await import('../lib/authRateLimit');

const ORG = '11111111-1111-4111-8111-111111111111';
const ME = '123456789012345';
const LIVEKIT_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJyb29tSm9pbiI6dHJ1ZX0.c2ln';
const session = () => signToken({ userId: 7, memberCreatedAt: '2026-01-01T00:00:00+00:00' });

function mockRes() {
    const res: Record<string, any> = { statusCode: 0, body: undefined, headers: {} as Record<string, unknown> };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    _resetAuthRateLimit();
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload: { oauthNonce: 'n', ...payload } }, headers: { cookie: `${OAUTH_STATE_COOKIE}=n` } } as never, res as never);
    return res;
}

/** Every string anywhere in the answer that verifies as one of our sessions. */
function sessionsIn(value: unknown, found: string[] = []): string[] {
    if (typeof value === 'string') { if (verifyToken(value)) found.push(value); return found; }
    if (value && typeof value === 'object') for (const v of Object.values(value as Record<string, unknown>)) sessionsIn(v, found);
    return found;
}
/** The session cookie the answer set, if any. */
function cookieSession(res: Record<string, any>): string | null {
    const set = ([] as string[]).concat((res.headers['Set-Cookie'] as string[] | undefined) ?? []);
    const line = set.find((c) => /^(__Host-)?myrsi_session=[^;]+/.test(c));
    return line ? decodeURIComponent(line.split(';')[0].split('=').slice(1).join('=')) : null;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'o', slug: 'acme' };
    h.member = null;
    h.ban = null;
});

describe('the real sign-ins through the real dispatcher: the cookie, never the token', () => {
    it('a member signing in: the session is in the cookie; the answer says so and carries no token', async () => {
        h.member = { id: 7, discordId: ME, organizationId: ORG, createdAt: '2026-01-01T00:00:00+00:00', avatarUrl: 'https://cdn.discordapp.com/avatars/123456789012345/abc.png' };
        const res = await dispatch('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org' });
        expect(res.statusCode).toBe(200);
        expect(verifyToken(cookieSession(res) ?? undefined)?.userId).toBe(7);
        expect(res.body.data.user.id).toBe(7);
        expect(res.body.data.sessionIssued).toBe(true);
        expect('token' in res.body.data).toBe(false);
        expect(sessionsIn(res.body)).toEqual([]);
    });

    it('a banned member: the appeal session is in the cookie, the notice in the answer, no token', async () => {
        h.member = { id: 7, discordId: ME, organizationId: ORG, createdAt: '2026-01-01T00:00:00+00:00' };
        h.ban = { id: 'b1', organizationId: ORG, discordId: ME, userId: 7, expiresAt: null };
        const res = await dispatch('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org' });
        expect(res.statusCode).toBe(200);
        expect(verifyToken(cookieSession(res) ?? undefined)?.userId).toBe(7);
        expect(res.body.data.banNotice).toBeTruthy();
        expect(res.body.data.sessionIssued).toBe(true);
        expect('token' in res.body.data).toBe(false);
        expect(sessionsIn(res.body)).toEqual([]);
    });

    it('a new identity: no session yet, so no cookie and no mark; the rsiCodeToken the wizard needs stays', async () => {
        const res = await dispatch('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org' });
        expect(res.statusCode).toBe(200);
        expect(cookieSession(res)).toBeNull();
        expect(res.body.data.isNewUser).toBe(true);
        expect(typeof res.body.data.user.rsiCodeToken).toBe('string');
        expect('sessionIssued' in res.body.data).toBe(false);
        expect(sessionsIn(res.body)).toEqual([]);
    });

    it('finalizing a new account: the session is in the cookie; the answer is the member, no token', async () => {
        const { token } = issueRsiVerification(ME, ORG, { name: 'Nova', avatarUrl: 'https://cdn.discordapp.com/avatars/123456789012345/abc.png' });
        const res = await dispatch('auth:finalize_setup', { rsiHandle: 'NewPilot', discordId: ME, rsiCodeToken: token });
        expect(res.statusCode).toBe(200);
        expect(verifyToken(cookieSession(res) ?? undefined)?.userId).toBe(77);
        expect(res.body.data.id).toBe(77);
        expect(res.body.data.sessionIssued).toBe(true);
        expect('token' in res.body.data).toBe(false);
        expect(sessionsIn(res.body)).toEqual([]);
    });
});

describe('no public action can hand a session to the page, today\'s or a future one', () => {
    const laced = () => {
        const s = session();
        return {
            token: s,
            nested: { again: s, list: [s, 'kept'], deeper: { still: s } },
            rsiCodeToken: issueRsiVerification(ME, ORG).token,
            adminSetupToken: signAdminSetupToken(ORG, ME),
            livekit: { token: LIVEKIT_JWT },
            plain: 'a.b',
        };
    };
    const NAMED = [...new Set([...PUBLIC_ACTIONS, ...Object.keys(SESSION_COOKIE_ACTIONS).filter((a) => PUBLIC_ACTIONS.includes(a))])]
        .filter((a) => a !== 'auth:begin_oauth'); // answered inline: a nonce, no handler

    it.each(NAMED)('%s: its answer holds no session, whatever its handler returned', async (action) => {
        const real = actions[action];
        actions[action] = async () => laced();
        try {
            const res = await dispatch(action, {});
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(sessionsIn(res.body)).toEqual([]);
            const data = res.body.data;
            expect(data.nested.list).toEqual(['kept']);
            // What is not a session stays: the wizard's two single-purpose tokens, a LiveKit JWT, a string with a dot.
            expect(typeof data.rsiCodeToken).toBe('string');
            expect(typeof data.adminSetupToken).toBe('string');
            expect(data.livekit.token).toBe(LIVEKIT_JWT);
            expect(data.plain).toBe('a.b');
            // Only an issuer sets the cookie, and says so.
            const issues = SESSION_COOKIE_ACTIONS[action] === 'issue';
            expect(cookieSession(res) !== null).toBe(issues);
            expect(data.sessionIssued === true).toBe(issues);
        } finally {
            actions[action] = real;
        }
    });
});

describe('withoutSessionToken', () => {
    it('takes a session out at the depth asked and copies, never mutates', () => {
        const s = session();
        const answer = { token: s, a: { b: s }, keep: 1 };
        expect(withoutSessionToken(answer, 1)).toEqual({ a: { b: s }, keep: 1 });
        expect(withoutSessionToken(answer, 4)).toEqual({ a: {}, keep: 1 });
        expect(answer.token).toBe(s);
        expect(answer.a.b).toBe(s);
    });

    it('leaves an answer with no session as the same object, and a session issued says so', () => {
        const answer = { id: 1, url: 'wss://x.livekit.cloud', token: LIVEKIT_JWT };
        expect(withoutSessionToken(answer, 4)).toBe(answer);
        expect(withoutSessionToken({ token: session() }, 4, true)).toEqual({ sessionIssued: true });
        expect(withoutSessionToken(null, 4, true)).toEqual({ sessionIssued: true });
    });

    it('a token that is ours but not a session (signed for a purpose, or expired) is not taken out', () => {
        const rsi = issueRsiVerification(ME, ORG).token;
        expect(withoutSessionToken({ rsiCodeToken: rsi }, 4)).toEqual({ rsiCodeToken: rsi });
    });

    it('the authenticated dispatch answers through it too (every 200 of the handler)', () => {
        const src = readFileSync(resolve(__dirname, '../api/services.ts'), 'utf8');
        const answers = src.match(/res\.status\(200\)\.json\(\{ success: true, data: [^}]*\}\)/g) ?? [];
        expect(answers.length).toBeGreaterThanOrEqual(2);
        for (const a of answers) expect(a, a).toMatch(/data: withoutSessionToken\(/);
    });
});

describe('the browser client holds no session and sends no bearer', () => {
    const src = readFileSync(resolve(__dirname, '../services/apiService.ts'), 'utf8');
    it('apiService never builds an Authorization header and keeps no token', () => {
        expect(src).not.toMatch(/['"]?Authorization['"]?\s*\]?\s*[:=]/);
        expect(src).not.toMatch(/Bearer \$\{/);
        expect(src).not.toMatch(/setToken|private token\b|this\.token\b/);
    });
});

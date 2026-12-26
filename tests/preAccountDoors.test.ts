// The doors a person without an account reaches.
//
//  - Signing in, proving a handle, claiming and creating an account belong to ONE org: on a host with no org (the
//    landing, the portal) the dispatcher runs none of them, the handlers refuse before anything leaves the server, and the
//    reads and the write under them refuse without an org. A public action is tenant-only unless PUBLIC_ANY_HOST_ACTIONS
//    names it, so a NEW one starts refused.
//  - The RSI verification token is good for one org, one Discord identity and one account: another org refuses it, a
//    request naming no identity refuses it, and once it has made an account it makes nothing else. A failed RSI read, or a
//    write that failed, spends nothing: the same token is tried again.
//  - One account a sign-in, across a restart too: an identity given a row in the org since it signed in (a deleted one included)
//    is sent to sign in again, so a return is the old account coming back (tests/maintenanceOwnerIdentity.test.ts).
//
// Mutation-proved: the dispatcher's gate removed; an auth action added to PUBLIC_ANY_HOST_ACTIONS; requireSignInOrg removed
// from each handler; findUserByDiscordId's and createUser's org guards removed; the token's org unchecked; the identity
// check skipped when none is named; the token not taken; not given back on a failure; a spent token still verifying.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    calls: [] as string[],
    rsiAnswers: true as boolean | Error,
    createFails: null as Error | null,
    createGate: null as Promise<void> | null,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: () => undefined }));
vi.mock('../lib/db', () => ({
    getPlatformSettings: async () => ({}),
    isDiscordIdBanned: async () => { h.calls.push('isDiscordIdBanned'); return false; },
    findActiveBan: async () => { h.calls.push('findActiveBan'); return null; },
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
    findUserByDiscordId: async () => { h.calls.push('findUserByDiscordId'); return null; },
    createUser: async (u: { discordId: string; organizationId: string }) => {
        h.calls.push('createUser');
        if (h.createGate) await h.createGate;
        if (h.createFails) throw h.createFails;
        return { id: 77, name: 'New', discordId: u.discordId, organizationId: u.organizationId, createdAt: '2026-11-28T09:00:00.222222+00:00' };
    },
    resolveActingUser: async (u: unknown) => u,
    startSetupState: async () => undefined,
    // The handle's hold and check are tests/rsiHandleOncePerOrg.test.ts's: here the work runs as held.
    withRsiHandleHeld: async (_org: string, _user: number | null, _handle: string, work: () => Promise<unknown>) => work(),
}));
vi.mock('../lib/db/staffNoteLinks', async (o) => ({ ...(await o<Record<string, unknown>>()), projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/discord', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    exchangeCodeForToken: async () => { h.calls.push('exchangeCodeForToken'); return { access_token: 'at' }; },
    getDiscordUser: async () => ({ id: '123456789012345', username: 'nova', global_name: 'Nova' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/rsi', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    verifyRsiHandle: async () => { h.calls.push('verifyRsiHandle'); if (h.rsiAnswers instanceof Error) throw h.rsiAnswers; return h.rsiAnswers; },
    checkRsiHandle: async () => { h.calls.push('checkRsiHandle'); return { status: 'code_absent' }; },
}));

const services = await import('../api/services');
const { actions, PUBLIC_ACTIONS } = services;
const handler = services.default;
const { authActions } = await import('../api/actions/auth');
const { SecurityDenial } = await import('../lib/errors');
const { OAUTH_STATE_COOKIE } = await import('../lib/oauthStateCookie');
const { _resetAuthRateLimit, _resetRsiProbeGate } = await import('../lib/authRateLimit');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ME = '123456789012345';

type Handler = (p: Record<string, unknown>) => Promise<Record<string, any>>;
const run = (action: string, p: Record<string, unknown>) => (authActions as unknown as Record<string, Handler>)[action](p);
const callback = (org?: string) => run('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org', organizationId: org });
const finalize = (over: Record<string, unknown> = {}) =>
    run('auth:finalize_setup', { rsiHandle: 'NewPilot', name: 'Nova', avatarUrl: 'https://cdn.example/a.png', discordId: ME, organizationId: ORG_A, ...over });
/** A token as the callback of `org` mints it. */
const tokenFrom = async (org: string) => (await callback(org)).user.rsiCodeToken as string;

function mockRes() {
    const res: Record<string, any> = { statusCode: 0, body: undefined, headers: {} as Record<string, unknown> };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload: { oauthNonce: 'n', ...payload } }, headers: { cookie: `${OAUTH_STATE_COOKIE}=n` } } as never, res as never);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG_A, ownerId: 'o', slug: 'acme' };
    h.audits = [];
    h.calls = [];
    h.rsiAnswers = true;
    h.createFails = null;
    h.createGate = null;
    _resetAuthRateLimit();
    _resetRsiProbeGate();
});

describe('a host with no org signs nobody in and makes nobody', () => {
    const NO_ORG_HOSTS = [{ type: 'LANDING' }, { type: 'PORTAL' }, { type: 'API' }, { type: 'TENANT' }];
    // Read from the registry: a public action somebody adds tomorrow is in this walk, and refused until it is named.
    const ANY_HOST = (services as Record<string, unknown>).PUBLIC_ANY_HOST_ACTIONS as readonly string[] | undefined;

    it('only the named three answer there, and none of them reads or writes a person', () => {
        expect([...(ANY_HOST ?? [])].sort()).toEqual(['auth:begin_oauth', 'system:get_onlycitizens_feed', 'system:get_push_config']);
    });

    it.each(NO_ORG_HOSTS.map((c) => [c.type, c] as const))('%s: every other public action is a 403 and its handler never runs', async (_name, ctx) => {
        h.ctx = { ...ctx };
        const open: string[] = [];
        for (const action of PUBLIC_ACTIONS) {
            if (action === 'auth:begin_oauth') continue; // answered inline: it mints a nonce cookie and dispatches nothing
            _resetAuthRateLimit();
            const real = actions[action];
            let ran = false;
            actions[action] = async () => { ran = true; return {}; };
            try {
                const res = await dispatch(action, { code: 'c', redirectUri: 'https://acme.myrsi.org' });
                if (ran) { open.push(action); expect(res.statusCode).toBe(200); } else expect(res.statusCode, action).toBe(403);
            } finally { actions[action] = real; }
        }
        expect(open.sort()).toEqual(['system:get_onlycitizens_feed', 'system:get_push_config']);
        expect(h.audits.filter((a) => a.event === 'authz.sign_in.no_org.denied')).toHaveLength(PUBLIC_ACTIONS.length - 3);
    });

    it("an org's own host still runs them", async () => {
        const res = await dispatch('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org' });
        expect(res.statusCode).toBe(200);
        expect(res.body.data.isNewUser).toBe(true);
    });

    it('the handlers refuse without an org of their own accord, before Discord, RSI or a read', async () => {
        const token = await tokenFrom(ORG_A);
        const acts: Array<[string, Record<string, unknown>]> = [
            ['auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org' }],
            ['auth:check_rsi', { rsiHandle: 'NewPilot', discordId: ME, rsiCodeToken: token }],
            ['auth:claim_org', { code: 'SETUP-1', discordId: ME, rsiCodeToken: token }],
            ['auth:finalize_setup', { rsiHandle: 'NewPilot', name: 'Nova', avatarUrl: '', discordId: ME, rsiCodeToken: token }],
        ];
        for (const [action, payload] of acts) {
            for (const organizationId of [undefined, '']) {
                h.calls = [];
                const err: unknown = await run(action, { ...payload, organizationId }).catch((e: unknown) => e);
                expect(err, action).toBeInstanceOf(SecurityDenial);
                expect((err as { auditEvent: string }).auditEvent, action).toBe('authz.sign_in.no_org.denied');
                expect(h.calls, action).toEqual([]);
            }
        }
    });
});

describe('the reads and the write under the sign-in refuse without an org', () => {
    it('findUserByDiscordId and createUser', async () => {
        const real = await vi.importActual<typeof import('../lib/db/users')>('../lib/db/users');
        for (const org of [undefined, '', null]) {
            await expect(real.findUserByDiscordId(ME, org as never, true)).rejects.toThrow(/organizationId is required/);
            await expect(real.createUser({ discordId: ME, name: 'N', avatarUrl: '', rsiHandle: 'NewPilot', isAdmin: false, organizationId: org as never })).rejects.toThrow(/organizationId is required/);
        }
    });
});

describe('the RSI verification token: one org, one identity, one account', () => {
    it('the org that minted it takes it; another org refuses it at every door, and RSI is not asked', async () => {
        const token = await tokenFrom(ORG_A);
        h.calls = [];
        await expect(finalize({ rsiCodeToken: token, organizationId: ORG_B })).rejects.toThrow(/verification session expired/);
        await expect(run('auth:check_rsi', { rsiHandle: 'NewPilot', discordId: ME, rsiCodeToken: token, organizationId: ORG_B })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(run('auth:claim_org', { code: 'SETUP-1', discordId: ME, rsiCodeToken: token, organizationId: ORG_B })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.calls).toEqual([]);
        expect((await finalize({ rsiCodeToken: token })).token).toBeTruthy();
    });

    it('a request that names no identity, or another, refuses it', async () => {
        const token = await tokenFrom(ORG_A);
        for (const discordId of [undefined, null, '', '999999999999999', 123456789012345, [ME]]) {
            await expect(finalize({ rsiCodeToken: token, discordId }), String(discordId)).rejects.toThrow(/verification session expired/);
        }
        expect(h.calls).not.toContain('createUser');
    });

    it('once it has made an account it makes nothing else, and proves and claims nothing else', async () => {
        const token = await tokenFrom(ORG_A);
        await finalize({ rsiCodeToken: token });
        await expect(finalize({ rsiCodeToken: token, rsiHandle: 'AnotherPilot' })).rejects.toThrow(/verification session expired/);
        await expect(run('auth:check_rsi', { rsiHandle: 'NewPilot', discordId: ME, rsiCodeToken: token, organizationId: ORG_A })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(run('auth:claim_org', { code: 'SETUP-1', discordId: ME, rsiCodeToken: token, organizationId: ORG_A })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.calls.filter((c) => c === 'createUser')).toHaveLength(1);
    });

    it('two at once: one account', async () => {
        const token = await tokenFrom(ORG_A);
        let open!: () => void;
        h.createGate = new Promise<void>((r) => { open = r; });
        const both = Promise.allSettled([finalize({ rsiCodeToken: token }), finalize({ rsiCodeToken: token, rsiHandle: 'AnotherPilot' })]);
        await new Promise((r) => setTimeout(r, 20));
        open();
        const done = await both;
        expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(h.calls.filter((c) => c === 'createUser')).toHaveLength(1);
    });

    it('a failed RSI read, a code not there yet and a write that failed spend nothing: the same token goes again', async () => {
        const token = await tokenFrom(ORG_A);
        h.rsiAnswers = new Error('Could not connect to RobertsSpaceIndustries.com to verify your handle. Please try again later.');
        await expect(finalize({ rsiCodeToken: token })).rejects.toThrow(/Could not connect/);
        h.rsiAnswers = false;
        await expect(finalize({ rsiCodeToken: token })).rejects.toThrow(/Verification failed/);
        h.rsiAnswers = true;
        h.createFails = new Error('Organization has no Client role configured. Seeding error.');
        await expect(finalize({ rsiCodeToken: token })).rejects.toThrow(/Seeding error/);
        h.createFails = null;
        expect((await finalize({ rsiCodeToken: token })).token).toBeTruthy();
    });

    it('a token with no org in it (one minted before this rule) is refused', async () => {
        const { createHmac } = await import('node:crypto');
        const data = Buffer.from(JSON.stringify({ purpose: 'rsi_verify', discordId: ME, nonce: 'RSI-ABCDEF123456', exp: Date.now() + 60_000 })).toString('base64');
        const token = `${data}.${createHmac('sha256', process.env.JWT_SECRET as string).update(data).digest('hex')}`;
        await expect(finalize({ rsiCodeToken: token })).rejects.toThrow(/verification session expired/);
        expect(h.calls).not.toContain('createUser');
    });
});

/**
 * An RSI handle is one live member's in an org. Through the REAL dispatcher and the real writers on the case world's
 * row store (tests/fixtures/peopleOpsCaseWorld.ts: every member there holds `handle<id>`).
 *   - starting or verifying a handle another live member of the SAME org holds is refused 409, compared case-insensitively
 *     and trimmed, in words that never name them, and nothing is written;
 *   - your own handle, another org's member's, a deleted member's and a departed member's are free;
 *   - the verify's check and write run under one hold per org and handle; a hold that cannot be had refuses in words;
 *   - sign-up (auth:finalize_setup, the real handler) runs the same check under the same hold before the RSI token is taken
 *     and before the row is written: a live holder refuses, a departed or deleted one does not, two sign-ups at once with one
 *     handle make one account, and a hold that cannot be had refuses in words with the token still good.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, leaseFree: true, nextId: 500, createDelayMs: 0 }));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/system', async (o) => ({ ...(await o()), getAllSettings: async () => ({ brandingConfig: { name: 'Test Org' } }) }));
vi.mock('../lib/rsi', async (o) => ({ ...(await o()), verifyRsiHandle: async () => true }));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/staffNoteLinks', async (o) => ({ ...(await o<Record<string, unknown>>()), projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/db', () => ({
    isClientCaller: async () => false,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    // The real writers (their supabase is the case world's).
    initiateRsiHandleUpdate: async (...a: unknown[]) => (await import('../lib/db/users')).initiateRsiHandleUpdate(...(a as [number, string, string])),
    verifyRsiUpdate: async (...a: unknown[]) => (await import('../lib/db/users')).verifyRsiUpdate(...(a as [number, string])),
    withRsiHandleHeld: async (...a: unknown[]) => (await import('../lib/db/users')).withRsiHandleHeld(...(a as [string, number | null, string, () => Promise<unknown>])),
    // Sign-up's ban reads, and its row: written into the case world's users (the handle as createUser stores it, trimmed).
    isDiscordIdBanned: async () => false,
    createUser: async (u: { discordId: string; organizationId: string; rsiHandle: string }) => {
        const { W: world } = await import('./fixtures/peopleOpsCaseWorld');
        if (h.createDelayMs) await new Promise((r) => { setTimeout(r, h.createDelayMs); });
        const id = h.nextId++;
        world.db.tables.users.push({ id, organization_id: u.organizationId, discord_id: u.discordId, rsi_handle: u.rsiHandle.trim(), deleted_at: null, departed_at: null, role_id: null });
        return { id, name: u.rsiHandle, organizationId: u.organizationId, createdAt: new Date().toISOString() };
    },
}));

const { W, ORG, U, resetWorld, rows } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { RSI_HANDLE_TAKEN_WORDS, RSI_HANDLE_BUSY_WORDS } = await import('../lib/db/users');
const { authActions } = await import('../api/actions/auth');
const { signRsiCodeToken, verifyRsiCodeToken, takeRsiCodeToken } = await import('../lib/auth');
const { timeBudget } = await import('./helpers/timeBudget');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const as = (id: number) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions: [], tokensValidFrom: null };
};
const me = () => rows('users', { id: U.worker })[0];
const usersWritten = () => W.db.writes('users').length;

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.leaseFree = true;
    perUserActionLimiter._reset();
    h.createDelayMs = 0;
    // The short lease as the database answers it: one holder a key until its row is deleted (lib/db/shortLease.ts).
    W.db.tables.cron_locks = [];
    const rpc = W.db.rpc;
    W.db.rpc = async (fn, args) => {
        if (fn !== 'try_acquire_cron_lock') return rpc(fn, args);
        if (!h.leaseFree || W.db.tables.cron_locks.some((r) => r.job_name === args.p_job_name)) return { data: false, error: null };
        W.db.tables.cron_locks.push({ job_name: args.p_job_name, worker_id: args.p_worker_id });
        return { data: true, error: null };
    };
});

describe('starting a handle change', () => {
    it("another live member's handle, in any case and with spaces, is refused 409 in words that never name them; nothing written", async () => {
        as(U.worker);
        for (const handle of ['handle20', 'HANDLE20', '  Handle20  ']) {
            const before = usersWritten();
            const res = await dispatch('user:initiate_rsi_update', { newHandle: handle });
            expect(res.statusCode).toBe(409);
            expect(res.body.message).toBe(RSI_HANDLE_TAKEN_WORDS);
            expect(JSON.stringify(res.body)).not.toMatch(/Member 20|"20"|\b20\b/);
            expect(usersWritten()).toBe(before);
        }
        expect(me().rsi_handle_pending ?? null).toBeNull();
        expect(W.audits.map((a) => a.event)).toContain('user.rsi_handle.taken');
    });

    it("your own handle, another org's member's, a deleted member's and a departed member's are free", async () => {
        as(U.worker);
        expect((await dispatch('user:initiate_rsi_update', { newHandle: 'handle11' })).statusCode).toBe(200);
        expect((await dispatch('user:initiate_rsi_update', { newHandle: 'handle99' })).statusCode).toBe(200);
        rows('users', { id: U.other })[0].deleted_at = '2026-11-01T00:00:00.000Z';
        expect((await dispatch('user:initiate_rsi_update', { newHandle: 'Handle60' })).statusCode).toBe(200);
        expect(me().rsi_handle_pending).toBe('Handle60');
        // A member who left does not hold their handle (they may come back on a new account).
        expect((await dispatch('user:initiate_rsi_update', { newHandle: `handle${U.departed}` })).statusCode).toBe(200);
    });
});

describe('verifying a handle change', () => {
    const pend = (handle: string) => Object.assign(me(), { rsi_handle_pending: handle, rsi_verification_code: 'ORG-1234ABCD' });

    it('a handle another live member took meanwhile is refused 409 and not written', async () => {
        as(U.worker);
        pend('HANDLE20');
        const res = await dispatch('user:verify_rsi_update', {});
        expect(res.statusCode).toBe(409);
        expect(res.body.message).toBe(RSI_HANDLE_TAKEN_WORDS);
        expect(me().rsi_handle).toBe('handle11');
        expect(me().rsi_handle_pending).toBe('HANDLE20');
    });

    it('a free handle is written', async () => {
        as(U.worker);
        pend('BrandNew');
        const res = await dispatch('user:verify_rsi_update', {});
        expect(res.statusCode).toBe(200);
        expect(me()).toMatchObject({ rsi_handle: 'BrandNew', rsi_handle_pending: null, rsi_verification_code: null });
    });

    it('a hold that cannot be had refuses in words and writes nothing', async () => {
        as(U.worker);
        pend('BrandNew');
        h.leaseFree = false;
        const res = await dispatch('user:verify_rsi_update', {});
        expect(res.statusCode).toBe(503);
        expect(res.body.message).toBe(RSI_HANDLE_BUSY_WORDS);
        expect(me().rsi_handle).toBe('handle11');
    }, timeBudget(15_000));
});

describe('signing up (auth:finalize_setup)', () => {
    let n = 0;
    /** A fresh identity with a verified RSI token for this org, as the callback mints it. */
    const signUp = (rsiHandle: string) => {
        const discordId = String(900_000_000_000_000 + ++n);
        const token = signRsiCodeToken(discordId, ORG, `nonce-${n}-${Date.now()}`);
        const run = () => (authActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)['auth:finalize_setup']({
            rsiHandle, name: 'New', avatarUrl: '', discordId, organizationId: ORG, rsiCodeToken: token,
        });
        return { run, token, discordId };
    };
    const holders = (handle: string) => rows('users', {}).filter((u) => String(u.rsi_handle ?? '').toLowerCase() === handle.toLowerCase() && !u.deleted_at && !u.departed_at);

    it("a live member's handle is refused 409 in words before the token is taken or a row written", async () => {
        const before = rows('users', {}).length;
        const s = signUp('  HANDLE20 ');
        await expect(s.run()).rejects.toMatchObject({ message: RSI_HANDLE_TAKEN_WORDS, httpStatus: 409 });
        expect(rows('users', {}).length).toBe(before);
        // The token was never taken: the same sign-up can be tried again with another handle.
        const rsi = verifyRsiCodeToken(s.token, s.discordId, ORG);
        expect(rsi && takeRsiCodeToken(rsi)).toBe(true);
    });

    it("a departed or a deleted member's handle is free", async () => {
        expect(rows('users', { id: U.departed })[0].departed_at).toBeTruthy();
        await expect(signUp(`handle${U.departed}`).run()).resolves.toMatchObject({ token: expect.any(String) });
        rows('users', { id: U.other })[0].deleted_at = '2026-11-01T00:00:00.000Z';
        await expect(signUp(`Handle${U.other}`).run()).resolves.toMatchObject({ token: expect.any(String) });
    });

    it('two sign-ups at once with one handle make one account; the other is refused in words', async () => {
        h.createDelayMs = 250;
        const results = await Promise.allSettled([signUp('SameNew').run(), signUp('samenew').run()]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toBe(RSI_HANDLE_TAKEN_WORDS);
        expect(holders('SameNew')).toHaveLength(1);
    }, timeBudget(15_000));

    it('a hold that cannot be had refuses 503 in words; no row, and the token still good', async () => {
        h.leaseFree = false;
        const before = rows('users', {}).length;
        const s = signUp('FreshOne');
        await expect(s.run()).rejects.toMatchObject({ message: RSI_HANDLE_BUSY_WORDS, httpStatus: 503 });
        expect(rows('users', {}).length).toBe(before);
        const rsi = verifyRsiCodeToken(s.token, s.discordId, ORG);
        expect(rsi && takeRsiCodeToken(rsi)).toBe(true);
    }, timeBudget(15_000));
});

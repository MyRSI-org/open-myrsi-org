import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OPERATOR_UID, ORG, OWNER_DISCORD_ID, jwtClaiming, mockRes, storedWindow  } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The maintenance close on the dispatcher and the portal
// =============================================================================
// The closed boot and the read gate: tests/queryAuthGate.test.ts. The routes outside the dispatcher:
// tests/maintenanceRoutes.test.ts.
//
// Mutation-proved: the gate removed (every 503 here goes red); passesMaintenance's compare widened (the Admins held);
// lastKnownMaintenance() dropped from the degraded blob (the degraded cases); the old bypass list put back (auth:* and the
// heartbeat); the gate moved below resolveContext (the moving-database case).

const h = vi.hoisted(() => ({
    /** The settings blob, unless useRealSettings. */
    settings: {} as Record<string, unknown>,
    useRealSettings: false,
    /** platform_settings rows the fake client answers, or a thrown read. */
    rows: [] as Array<{ key: string; value: unknown }>,
    readFails: false,
    ctx: null as any,
    contextCalls: 0,
    decoded: { userId: 5 } as any,
    user: null as any,
    userThrows: false,
    userHangs: false,
    userReads: 0,
    authAsked: 0,
    ran: [] as string[],
}));

vi.mock('../lib/context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/context')>()),
    resolveContext: async () => {
        h.contextCalls++;
        if (h.ctx === 'throws') throw new Error('the database is moving');
        return h.ctx;
    },
}));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.UTC(2026, 0, 1)) };
});
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: () => ({
                select: async () => {
                    if (h.readFails) return { data: null, error: { code: '08006', message: 'connection failure' } };
                    return { data: h.rows, error: null };
                },
                upsert: async () => ({ error: null }),
            }),
        },
    };
});
vi.mock('../lib/db', async () => {
    const platform = await vi.importActual<typeof import('../lib/db/platform')>('../lib/db/platform');
    return {
        ADMIN_ROLE_TIER: 4,
        supabase: {
            auth: {
                getUser: async (token: string) => {
                    h.authAsked++;
                    if (token.includes('expired')) return { data: { user: null }, error: { message: 'expired' } };
                    return { data: { user: { id: OPERATOR_UID, email_confirmed_at: '2026-01-01T00:00:00Z', identities: [{ provider: 'discord' }] } }, error: null };
                },
            },
        },
        getPlatformSettings: async () => (h.useRealSettings ? platform.getPlatformSettings() : h.settings),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getPlatformUserSessionFacts: async () => ({ tokensValidFrom: null, suspended: false }),
        getPlatformUserTokensValidFrom: async () => null,
        isPlatformUserSuspended: async () => false,
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        liveMemberRoleId: async () => {
            h.userReads++;
            if (h.userThrows) throw new Error('users unreadable');
            if (h.userHangs) await new Promise(() => undefined);
            return h.user?.roleId ?? null;
        },
        resolveActingUser: async (u: any) => u,
        hasFeature: async () => true,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        isClientCaller: async () => false,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    };
});

vi.mock('../lib/db/clearanceGrant', async (importOriginal) => ({ ...(await importOriginal<object>()), holdsSystemAdminRole: async (_org: string, role: unknown) => role === 4 }));

const ranAs = (name: string) => async () => { h.ran.push(name); return { ok: true }; };
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:create': ranAs('request:create') } }));
vi.mock('../api/actions/user', () => ({ userActions: { 'user:logout': ranAs('user:logout'), 'user:heartbeat': ranAs('user:heartbeat') } }));
vi.mock('../api/actions/duty', () => ({ dutyActions: { 'duty:start': ranAs('duty:start'), 'duty:end': ranAs('duty:end') } }));
vi.mock('../api/actions/eam', () => ({ eamActions: { 'broadcast:eam': ranAs('broadcast:eam'), 'broadcast:eam_ack': ranAs('broadcast:eam_ack') } }));
vi.mock('../api/actions/auth', () => ({
    authActions: {
        'auth:discord_callback': ranAs('auth:discord_callback'), 'auth:finalize_setup': ranAs('auth:finalize_setup'), 'auth:check_rsi': ranAs('auth:check_rsi'),
        'auth:claim_org': ranAs('auth:claim_org'), 'auth:refresh_session': ranAs('auth:refresh_session'), 'org:claim': ranAs('org:claim'),
    },
}));
vi.mock('../api/actions/system', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, systemActions: { ...(actual.systemActions as object), 'system:get_push_config': ranAs('system:get_push_config'), 'system:get_onlycitizens_feed': ranAs('system:get_onlycitizens_feed') } };
});

const handler = (await import('../api/services')).default;
const platform = await import('../lib/db/platform');
const { cache } = await import('../lib/cache');

const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
const ADMIN = { id: 5, organizationId: ORG, roleId: 4, permissions: ['request:create'], role: 'Admin', tokensValidFrom: null, discordId: '222222222222222222' };
/** Somebody on another role, with everything the console asks for and a Discord id that was once named in the settings. */
const MEMBER = { id: 7, organizationId: ORG, roleId: 2, permissions: ['request:create'], role: 'Member', tokensValidFrom: null, discordId: OWNER_DISCORD_ID };

const request = (action: string, token: string | null = 'tok') =>
    ({ method: 'POST', body: { action, payload: {} }, headers: token ? { cookie: `myrsi_session=${token}` } : {} } as any);
async function dispatch(action: string, token?: string | null) {
    const res = mockRes();
    await handler(request(action, token), res);
    return res;
}

const expectClosed = (res: any, label?: string) => {
    expect(res.statusCode, label).toBe(503);
    expect(res.body.code, label).toBe('PLATFORM_CLOSED');
    expect(typeof res.body.message, label).toBe('string');
};

beforeEach(() => {
    h.settings = { maintenance_window: storedWindow('closed') };
    h.useRealSettings = false;
    h.rows = [];
    h.readFails = false;
    h.ctx = { ...TENANT };
    h.contextCalls = 0;
    h.decoded = { userId: 5 };
    h.user = { ...MEMBER };
    h.userThrows = false;
    h.userHangs = false;
    h.userReads = 0;
    h.authAsked = 0;
    h.ran = [];
    process.env.ADMIN_UID = OPERATOR_UID;
    process.env.ADMIN_DISCORD_ID = OWNER_DISCORD_ID;
    cache.invalidate('platform_settings');
});
afterEach(() => { delete process.env.ADMIN_UID; delete process.env.ADMIN_DISCORD_ID; vi.useRealTimers(); });

/** An Admin whose session ran out has to be able to sign in, or nobody could open the site again. */
const SIGN_IN = ['auth:begin_oauth', 'auth:discord_callback', 'user:logout'];

describe('a held caller is refused everything but signing in and out', () => {
    it('signing out runs in a close, for whoever is signed in', async () => {
        expect((await dispatch('user:logout')).statusCode).toBe(200);
        expect(h.ran).toEqual(['user:logout']);
    });

    it.each(SIGN_IN)('%s stays open in a close, and asks nothing about who is asking', async (action) => {
        const res = await dispatch(action, null);
        expect(res.body?.code).not.toBe('PLATFORM_CLOSED');
        expect(res.statusCode).not.toBe(503);
        expect(h.userReads).toBe(0);
    });

    const EVERYTHING = [
        'request:create', 'duty:start', 'duty:end', 'broadcast:eam', 'broadcast:eam_ack',
        // The old bypass: each of these rode through and wrote (a heartbeat writes presence, sign-in writes users).
        'user:heartbeat', 'auth:finalize_setup', 'auth:check_rsi', 'auth:claim_org', 'auth:refresh_session', 'system:get_push_config', 'system:get_onlycitizens_feed',
    ];

    it.each(EVERYTHING)('%s: 503 PLATFORM_CLOSED, nothing runs', async (action) => {
        const res = await dispatch(action);
        expectClosed(res, action);
        expect(res.headers['Set-Cookie'], 'not even the OAuth nonce').toBeUndefined();
        expect(h.ran).toEqual([]);
    });

    it('every action there is: all of the permission map and all the public actions, 503 and nothing runs', async () => {
        const { PUBLIC_ACTIONS, fullPermissionMap } = await import('../api/services');
        const all = [...Object.keys(fullPermissionMap), ...PUBLIC_ACTIONS];
        expect(all.length).toBeGreaterThan(100);
        for (const action of all) if (!SIGN_IN.includes(action)) expectClosed(await dispatch(action), action);
        expect(h.ran).toEqual([]);
    });

    it('a visitor with no session is held too', async () => {
        expectClosed(await dispatch('request:create', null));
        expect(h.ran).toEqual([]);
    });

    it('the answer carries the window in the public shape and nothing else of the stored object', async () => {
        const res = await dispatch('request:create');
        expect(res.body.message).toMatch(/^MyRSI is closed for maintenance until about /);
        expect(res.body.window).toMatchObject({ phase: 'closed', title: 'Moving the database', stillWorks: 'Nothing else changes.' });
        expect(res.body.window.reference).toMatch(/^MNT-\d{8}$/);
        const text = JSON.stringify(res.body);
        for (const leak of [OPERATOR_UID, OWNER_DISCORD_ID, 'notice-9', 'win-1']) expect(text, leak).not.toContain(leak);
    });

    it('a bare close (the switch, no window) holds the same and says the operator\'s words', async () => {
        h.settings = { maintenance_mode: true, maintenance_message: 'Moving the database.' };
        const res = await dispatch('request:create');
        expectClosed(res);
        expect(res.body.message).toBe('Moving the database.');
        expect(res.body.window).toBeNull();
    });

    it('the clock closes by itself: maintenance_mode is false and close_at has passed', async () => {
        expect(h.settings.maintenance_mode).toBeUndefined();
        expectClosed(await dispatch('request:create'));
    });

    it('open, an org whose lookup failed is 503 in words, never "Site not found"; no such org is still the 404', async () => {
        const { ORG_UNREADABLE_WORDS } = await import('../lib/context');
        h.settings = {};
        h.ctx = { type: 'UNKNOWN', slug: 'cnry-a', unreadable: true };
        const failed = await dispatch('request:create');
        expect([failed.statusCode, failed.body, failed.headers['Retry-After']]).toEqual([503, { message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' }, '5']);
        h.ctx = { type: 'UNKNOWN', slug: 'cnry-a' };
        const missing = await dispatch('request:create');
        expect(missing.statusCode).toBe(404);
        expect(missing.body.message).toContain('Site not found');
        expect(h.ran).toEqual([]);
    });

    it('whatever the host and the scope: a tenants-only close does not open the dispatcher to a Host header', async () => {
        h.settings = { maintenance_window: storedWindow('closed', { scope: 'tenants_only' }) };
        h.ctx = { type: 'PORTAL' };
        expectClosed(await dispatch('request:create'));
        expect(h.ran).toEqual([]);
    });

    it('decided before the context: a moving database cannot answer "Site not found", and a session asks one row, no more', async () => {
        h.settings = { maintenance_window: storedWindow('closed') };
        h.ctx = 'throws';
        expectClosed(await dispatch('request:create'));
        expect(h.contextCalls).toBe(0);
        expect(h.userReads).toBe(1);
        expect(h.authAsked).toBe(0);
    });

    it('for a visitor with no session, nothing but the settings read', async () => {
        h.ctx = 'throws';
        expectClosed(await dispatch('request:create', null));
        expect(h.contextCalls).toBe(0);
        expect(h.userReads).toBe(0);
        expect(h.authAsked).toBe(0);
    });

    it('force-logout keeps its own rule: a revoked token is 401 before the close is asked', async () => {
        h.settings = { maintenance_mode: true, force_logout_timestamp: '2026-06-01T00:00:00.000Z' };
        const res = await dispatch('request:create');
        expect(res.statusCode).toBe(401);
        expect(res.body.force_logout).toBe(true);
    });
});

describe('who passes: the Admin role, and nobody else', () => {
    it('the Admin role passes, and the action runs', async () => {
        h.user = { ...ADMIN };
        const res = await dispatch('user:heartbeat');
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual(['user:heartbeat']);
    });

    it('a member on any other role is held, whatever they may do and whatever their tier is called', async () => {
        for (const roleId of [1, 2, 3, 5, null]) {
            h.user = { ...MEMBER, roleId, role: 'Admin', permissions: ['admin:access', 'admin:config:roles', 'request:create'] };
            expectClosed(await dispatch('request:create'), String(roleId));
        }
        expect(h.ran).toEqual([]);
    });

    it('the hosted settings for one person pass nobody here', async () => {
        process.env.ADMIN_DISCORD_ID = OWNER_DISCORD_ID;
        h.user = { ...MEMBER, discordId: OWNER_DISCORD_ID };
        expectClosed(await dispatch('request:create'));
        expect(h.ran).toEqual([]);
    });

    it('a token that is not one of ours passes nobody, and nobody outside is asked about it', async () => {
        h.decoded = null;
        expectClosed(await dispatch('request:create', jwtClaiming(OPERATOR_UID)));
        expect(h.authAsked).toBe(0);
        expect(h.userReads).toBe(0);
    });

    it('a token claiming anyone else costs no auth call', async () => {
        h.decoded = null;
        expectClosed(await dispatch('request:create', jwtClaiming('a-customer')));
        expect(h.authAsked).toBe(0);
    });

    it('an answer that cannot be read passes nobody: a failed member read holds an Admin', async () => {
        h.user = { ...ADMIN };
        h.userThrows = true;
        expectClosed(await dispatch('request:create'));
        expect(h.ran).toEqual([]);
    });

    it('a read that never answers holds an Admin, at the bound', async () => {
        h.user = { ...ADMIN };
        h.userHangs = true;
        vi.useFakeTimers();
        const res = mockRes();
        const answered = handler(request('request:create'), res);
        await vi.advanceTimersByTimeAsync(2_000);
        await answered;
        vi.useRealTimers();
        expectClosed(res);
        expect(h.ran).toEqual([]);
    });

    it('a member row gone (departed, deleted) is held', async () => {
        h.user = null;
        expectClosed(await dispatch('request:create'));
        expect(h.ran).toEqual([]);
    });
});

describe('a close stays a close through a failed read (the real settings read)', () => {
    const live = (rows: Array<{ key: string; value: unknown }>) => { h.useRealSettings = true; h.rows = rows; h.readFails = false; cache.invalidate('platform_settings'); };
    const fail = () => { h.readFails = true; cache.invalidate('platform_settings'); };

    it('a window: read, then the database drops: still 503, with the window', async () => {
        live([{ key: 'maintenance_window', value: storedWindow('closed') }]);
        expectClosed(await dispatch('request:create'));
        fail();
        const res = await dispatch('request:create');
        expectClosed(res);
        expect(res.body.window?.title).toBe('Moving the database');
        expect((await platform.getPlatformSettingsWithOrigin()).origin).toBe('degraded');
    });

    it('a bare close keeps its mode, its scope and its words', async () => {
        live([{ key: 'maintenance_mode', value: true }, { key: 'maintenance_scope', value: 'platform_wide' }, { key: 'maintenance_message', value: 'Moving it.' }]);
        await dispatch('request:create');
        fail();
        const res = await dispatch('request:create');
        expectClosed(res);
        expect(res.body.message).toBe('Moving it.');
        const degraded = await platform.getPlatformSettings();
        expect(degraded.maintenance_scope).toBe('platform_wide');
    });

    it('who passes asks no setting: an Admin still passes on the failed settings read, a member does not', async () => {
        live([{ key: 'maintenance_mode', value: true }]);
        await platform.getPlatformSettings();
        fail();
        h.user = { ...ADMIN };
        expect((await dispatch('user:heartbeat')).statusCode).toBe(200);
        h.user = { ...MEMBER };
        expectClosed(await dispatch('user:heartbeat'));
    });

    it('a slow read is a failed read: the last known close serves after the bound', async () => {
        live([{ key: 'maintenance_mode', value: true }]);
        await platform.getPlatformSettings();
        cache.invalidate('platform_settings');
        const { supabase } = await import('../lib/db/common');
        const from = vi.spyOn(supabase, 'from').mockReturnValueOnce({ select: () => new Promise(() => undefined) } as never);
        vi.useFakeTimers();
        const res = mockRes();
        const answered = handler(request('request:create'), res);
        await vi.advanceTimersByTimeAsync(3_000);
        await answered;
        vi.useRealTimers();
        from.mockRestore();
        expectClosed(res);
    });

    it('a write that lands is remembered at once: Close now, then the read that fails', async () => {
        live([]);
        expect((await dispatch('user:heartbeat')).statusCode).toBe(200);
        h.ran = [];
        await platform.updatePlatformSetting('maintenance_mode', true);
        fail();
        expectClosed(await dispatch('user:heartbeat'));
        expect(h.ran).toEqual([]);
    });

    it('Open up is remembered too: a failed read after it never replays the old close', async () => {
        live([{ key: 'maintenance_mode', value: true }, { key: 'maintenance_window', value: storedWindow('closed') }]);
        await platform.getPlatformSettings();
        live([{ key: 'maintenance_mode', value: false }, { key: 'maintenance_window', value: null }]);
        await platform.getPlatformSettings();
        fail();
        expect((await dispatch('user:heartbeat')).statusCode).toBe(200);
    });

    it('a write of false or null, then a failed read, is open: the write-through ends a close as well', async () => {
        live([{ key: 'maintenance_mode', value: true }]);
        await platform.getPlatformSettings();
        await platform.updatePlatformSetting('maintenance_mode', false);
        fail();
        expect((await dispatch('user:heartbeat')).statusCode).toBe(200);
    });

    it('a process that has never had a fresh read holds, platform-wide: it may be a restart in the middle of a close (tests/maintenanceSettingsHold.test.ts)', async () => {
        vi.resetModules();
        const fresh = await vi.importActual<typeof import('../lib/db/platform')>('../lib/db/platform');
        h.readFails = true;
        expect(await fresh.getPlatformSettings()).toMatchObject({ maintenance_mode: true, maintenance_scope: 'platform_wide' });
    });
});

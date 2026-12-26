// The keyless browser C: the boot hands the browser the build and nothing else. With a probe project and a probe key in
// the environment (and the server's own key beside them), every initial-state branch answers `config` with exactly
// { buildVersion }, and the whole serialised answer holds neither the project's host nor any key. `target=config`, which
// handed out both, answers 410 in words. A settings row cannot put any of it back.
//
// Mutation-proved: a branch's `config` given supabaseUrl or the key again (landing, claim, portal, setup, the tenant
// before and after sign-in, the database unavailable, degraded, held on a tenant and on the platform's hosts); the bundle's
// `config` moved back before the state spread; target=config answering anything else; the failsafe's Supabase names or its
// value rule taken out.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const PROBE_URL = 'https://keylessprobe.supabase.co';
const PROBE_KEY = 'sb_publishable_keylessprobe_0123456789';
const PROBE_SERVER_KEY = 'sb_secret_keylessprobe_0123456789';

const h = vi.hoisted(() => ({
    ctx: null as any,
    contextThrows: false,
    decoded: null as any,
    user: null as any,
    ban: null as any,
    platformSettings: {} as Record<string, unknown>,
    adminCount: 1,
    adminReadThrows: false,
    stateThrows: false,
    /** Settings rows planted on every blob the boot reads (getAllSettings overlays each row by its key). */
    planted: {} as Record<string, unknown>,
    /** Every platform-settings read the boot makes, whichever door it asks through. */
    settingsReads: 0,
}));

function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: h.adminCount, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({
    resolveContext: async () => {
        if (h.contextThrows) throw new Error('the org lookup failed');
        return h.ctx;
    },
}));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    // A token's issue time is its `iat` where the case sets one; otherwise after every watermark a case plants.
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: (d: { iat?: number } | null) => (d?.iat ? new Date(d.iat * 1000) : new Date('2099-01-01T00:00:00.000Z')) };
});
vi.mock('../lib/maintenanceAdmin', () => ({ MAINTENANCE_READ_BOUND_MS: 2000, passesMaintenance: async () => false }));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [{ id: 'tier-1', name: 'Starter' }] }));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async () => false,
    isClientCallerFailOpen: async () => false,
    supabase: sbBuilder(),
    getPlatformSettings: async () => { h.settingsReads++; return { ...h.platformSettings, ...h.planted }; },
    getPlatformSettingsWithOrigin: async () => { h.settingsReads++; return { settings: { ...h.platformSettings, ...h.planted }, origin: 'fresh' }; },
    getSessionRevocationWatermark: async () => { h.settingsReads++; return { timestamp: (h.platformSettings.force_logout_timestamp as string | undefined) ?? null, degraded: false }; },
    getLandingStats: async () => ({ organizations: 3 }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => h.ban,
    getAllSettings: async () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg' }, discordConfig: { clientId: 'discord-client' }, themeConfig: { enabled: false }, ...h.planted }),
    getSystemRoles: async () => {
        if (h.adminReadThrows) throw new Error('supabase unreachable');
        return { admin: { id: 4 }, client: { id: 1 } };
    },
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getActiveTenantNotices: async () => [],
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 1, shifts: [] }),
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getState: async () => {
        if (h.stateThrows) throw new Error('getState failed');
        return { users: [{ id: 6, name: 'Member Six' }], requests: [], brandingConfig: { name: 'Lyra Org' }, ...h.planted };
    },
}));

import handler, { maintenanceBootPayload, stripSecrets } from '../api/query';
import { APP_VERSION } from '../lib/version';

const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
const MEMBER = { id: 6, organizationId: 'org-1', role: 'Member', roleId: 2, permissions: ['request:view'], auth_user_id: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
async function get(query: Record<string, string>, opts: { host?: string; token?: string } = {}) {
    const res = mockRes();
    const headers: Record<string, string> = { host: opts.host ?? 'lyra.myrsi.org' };
    if (opts.token) headers.cookie = `myrsi_session=${opts.token}`;
    await handler({ method: 'GET', query, headers } as any, res);
    return res;
}

const ENV = { SUPABASE_URL: PROBE_URL, SUPABASE_ANON_KEY: PROBE_KEY, SUPABASE_SERVICE_ROLE_KEY: PROBE_SERVER_KEY, SUPABASE_AUTH_KEY: PROBE_KEY };
const prior: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) { prior[k] = process.env[k]; process.env[k] = v; }
    h.ctx = TENANT;
    h.contextThrows = false;
    h.decoded = null;
    h.user = null;
    h.ban = null;
    h.platformSettings = {};
    h.adminCount = 1;
    h.adminReadThrows = false;
    h.stateThrows = false;
    h.planted = {};
});
afterEach(() => {
    for (const k of Object.keys(ENV)) {
        if (prior[k] === undefined) delete process.env[k];
        else process.env[k] = prior[k];
    }
});

/** Neither the project nor a key, anywhere in the answer. */
function expectKeyless(res: { body: unknown; headers: Record<string, unknown> }) {
    const wire = JSON.stringify(res.body) + JSON.stringify(res.headers);
    expect(wire).not.toMatch(/keylessprobe|supabase|sb_publishable_|sb_secret_|realtimePrivate|realtime_channel_mode/i);
}

const signedIn = () => { h.decoded = { userId: 6 }; h.user = MEMBER; };
const closed = (scope: 'tenants_only' | 'platform_wide') => { h.platformSettings = { maintenance_mode: true, maintenance_scope: scope }; };

/** Every initial-state branch that carries a config: how it is reached, and the key that proves it was. */
const BRANCHES: Array<[name: string, arrange: () => void, opts: { host?: string; token?: string }, proof: (b: any) => boolean]> = [
    ['claim (no such org)', () => { h.ctx = { type: 'UNKNOWN', slug: 'nobody' }; }, { host: 'nobody.myrsi.org' }, (b) => b.orgNotFound === true],
    ['setup (no admin yet)', () => { h.adminCount = 0; }, {}, (b) => b.needsSetup === true],
    ['tenant before sign-in', () => undefined, {}, (b) => b.organizationId === 'org-1' && b.currentUser === undefined],
    ['tenant, a member of another org', () => { signedIn(); h.user = { ...MEMBER, organizationId: 'org-2' }; }, { token: 'tok' }, (b) => b.currentUser === undefined],
    ['tenant, banned', () => { signedIn(); h.ban = { banId: 'ban-1' }; }, { token: 'tok' }, (b) => !!b.banNotice],
    ['tenant after sign-in', signedIn, { token: 'tok' }, (b) => b.currentUser?.id === 6 && !!b.duty],
    ['the database unavailable', () => { h.adminReadThrows = true; }, {}, (b) => b.error === 'DATABASE_UNAVAILABLE'],
    ['degraded (the state read failed)', () => { signedIn(); h.stateThrows = true; }, { token: 'tok' }, (b) => b.error === 'Database Connection Error'],
    ['held in a close, on a tenant', () => closed('tenants_only'), {}, (b) => b.maintenance?.on === true && b.brandingConfig?.name === 'Lyra Org'],
    ['held in a platform-wide close', () => closed('platform_wide'), {}, (b) => b.maintenance?.on === true && b.brandingConfig?.name === 'Lyra Org'],
    ['held in a close, the org lookup failing', () => { closed('tenants_only'); h.contextThrows = true; }, {}, (b) => b.maintenance?.on === true && b.organizationId === undefined],
];

describe('every initial-state branch answers config { buildVersion } and no Supabase address or key', () => {
    it.each(BRANCHES)('%s', async (_name, arrange, opts, proof) => {
        arrange();
        const res = await get({ target: 'initial-state' }, opts);
        expect(res.statusCode).toBe(200);
        expect(proof(res.body), JSON.stringify(res.body).slice(0, 300)).toBe(true);
        expect(res.body.config).toEqual({ buildVersion: APP_VERSION });
        expectKeyless(res);
    });

    it('the suspended org carries no config at all, and no address or key', async () => {
        h.ctx = { ...TENANT, suspended: true };
        const res = await get({ target: 'initial-state' });
        expect(res.body.suspended).toBe(true);
        expect(res.body).not.toHaveProperty('config');
        expectKeyless(res);
    });

    it('the held payload carries the config it is handed and nothing read from the environment', () => {
        const held = maintenanceBootPayload({ config: { buildVersion: APP_VERSION }, organizationId: 'org-1', slug: 'lyra', settings: null, platformSettings: {} });
        expect(held.config).toEqual({ buildVersion: APP_VERSION });
        expectKeyless({ body: held, headers: {} });
    });
});

describe('a settings row cannot put a key or an address back', () => {
    const PLANTS: Array<[string, Record<string, unknown>]> = [
        ['by name', { supabaseUrl: PROBE_URL, supabaseAnonKey: 'eyJhbGciOiJIUzI1NiJ9.anon.sig', anon_key: 'x', publishable: 'x', service_role: 'x' }],
        ['by its own shape, under any name', { mapCode: PROBE_KEY, notes: { pinned: PROBE_SERVER_KEY }, links: [{ name: 'Map', url: PROBE_KEY }, PROBE_SERVER_KEY] }],
        ['as a row called config', { config: { supabaseUrl: PROBE_URL, supabaseAnonKey: PROBE_KEY, buildVersion: 'spoofed' } }],
    ];
    it.each(PLANTS)('%s: the signed-in bundle, the door and the setup', async (_name, planted) => {
        h.planted = planted;
        const door = await get({ target: 'initial-state' });
        h.adminCount = 0;
        const setup = await get({ target: 'initial-state' });
        h.adminCount = 1;
        signedIn();
        const bundle = await get({ target: 'initial-state' }, { token: 'tok' });
        expect(bundle.body.currentUser?.id).toBe(6);
        for (const res of [door, setup, bundle]) {
            expect(res.body.config).toEqual({ buildVersion: APP_VERSION });
            const wire = JSON.stringify(res.body);
            expect(wire).not.toContain(PROBE_KEY);
            expect(wire).not.toContain(PROBE_SERVER_KEY);
            expect(wire).not.toContain('keylessprobe');
            for (const k of ['supabaseUrl', 'supabaseAnonKey', 'anon_key', 'publishable', 'service_role']) expect(wire).not.toContain(`"${k}"`);
        }
    });

    it('stripSecrets drops a planted supabaseAnonKey and a planted sb_secret_ value', () => {
        const out = stripSecrets({ supabaseAnonKey: 'eyJ...', note: PROBE_SERVER_KEY, config: { buildVersion: APP_VERSION, supabaseAnonKey: PROBE_KEY }, slug: 'lyra' });
        expect(out).toEqual({ config: { buildVersion: APP_VERSION }, slug: 'lyra' });
    });
});

describe('target=config is retired', () => {
    it.each([
        ['anyone', () => undefined, {}],
        ['a signed-in member', signedIn, { token: 'tok' }],
        ['a held caller in a close', () => closed('platform_wide'), {}],
    ] as Array<[string, () => void, { token?: string }]>)('%s: 410 in words, with no key and no address', async (_name, arrange, opts) => {
        arrange();
        const res = await get({ target: 'config' }, opts);
        expect(res.statusCode).toBe(410);
        expect(res.body).toEqual({ code: 'TARGET_RETIRED', message: 'This address was retired. Reload the page.' });
        expectKeyless(res);
    });

    it('answers the same with no Supabase address or key in the environment (it reads neither)', async () => {
        delete process.env.SUPABASE_URL;
        delete process.env.SUPABASE_ANON_KEY;
        const res = await get({ target: 'config' });
        expect(res.statusCode).toBe(410);
    });

    it('an unknown target is still a 404, and a repeated one still a 400', async () => {
        expect((await get({ target: 'configs' })).statusCode).toBe(404);
        expect((await get({ target: ['config', 'config'] as unknown as string })).statusCode).toBe(400);
    });
});

// When the platform last signed everyone out reaches a signed-in member (their open tab is signed out by it), never a
// visitor: the landing page, the claim page, the portal and every tenant boot with no member. A close's held boot
// answers before any identity is read, so it is a visitor's on every host (review-access MEDIUM 1).
describe('force_logout_timestamp reaches only a signed-in member', () => {
    const SIGNED_OUT = ['claim (no such org)', 'tenant before sign-in', 'tenant, a member of another org', 'tenant, banned',
        'held in a close, on a tenant', 'held in a close, the org lookup failing', 'held in a platform-wide close'];
    const HELD_MEMBER: (typeof BRANCHES)[number] = ['held in a close, a signed-in member\'s tab', () => { closed('tenants_only'); signedIn(); }, { token: 'tok' }, () => true];
    it('every branch it names is one of the boot\'s', () => {
        const names = new Set(BRANCHES.map(([name]) => name));
        for (const name of SIGNED_OUT) expect(names.has(name), name).toBe(true);
    });
    it.each([...BRANCHES.filter(([name]) => SIGNED_OUT.includes(name) || name === 'tenant after sign-in'), HELD_MEMBER])('%s', async (name, arrange, opts) => {
        arrange();
        h.platformSettings = { ...h.platformSettings, force_logout_timestamp: '2026-11-01T00:00:00.000Z' };
        const res = await get({ target: 'initial-state' }, opts);
        expect(res.statusCode).toBe(200);
        expect(res.body.platformSettings?.force_logout_timestamp).toBe(name === 'tenant after sign-in' ? '2026-11-01T00:00:00.000Z' : undefined);
        expect(JSON.stringify(res.body).includes('2026-11-01T00:00:00.000Z')).toBe(name === 'tenant after sign-in');
    });
});

// The boot reads the platform settings once, whoever asks. A failed read is cached by nobody, so every further read in one
// boot was one more failed read on a database that is already failing.
describe('the boot reads the platform settings once', () => {
    it.each(BRANCHES.filter(([name]) => ['claim (no such org)', 'tenant before sign-in', 'tenant after sign-in', 'tenant, banned'].includes(name)))('%s', async (_name, arrange, opts) => {
        arrange();
        h.settingsReads = 0;
        const res = await get({ target: 'initial-state' }, opts);
        expect(res.statusCode).toBe(200);
        expect(h.settingsReads).toBe(1);
    });

    it('a signed-in member signed out everywhere after their token was issued is still refused the bundle from that one read', async () => {
        signedIn();
        h.decoded = { userId: 6, iat: Math.floor(Date.parse('2026-10-01T00:00:00.000Z') / 1000) };
        h.platformSettings = { force_logout_timestamp: '2026-11-01T00:00:00.000Z' };
        h.settingsReads = 0;
        const res = await get({ target: 'initial-state' }, { token: 'tok' });
        expect(res.body.currentUser).toBeUndefined();
        expect(h.settingsReads).toBe(1);
    });
});

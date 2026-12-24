import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

// Star Comms through the REAL dispatcher, the REAL handlers, the REAL settings module and the REAL
// shard client. Only the database client and the outbound fetch are doubled, so this pins what a
// browser can cause and what it can be sent.

const h = vi.hoisted(() => {
    process.env.JWT_SECRET = 'starcomms-security-secret-0123456789abcdef';
    return {
        users: {} as Record<number, Record<string, unknown>>,
        features: {} as Record<string, boolean>,
        settings: null as unknown,
        writes: [] as unknown[],
        audits: [] as Array<Record<string, unknown>>,
        fetch: null as unknown as Mock<(...args: any[]) => any>,
    };
});

vi.mock('../lib/db/common.js', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'maybeSingle']) b[m] = () => b;
        b.upsert = (row: { value: unknown }) => { h.writes.push(row); h.settings = row.value; return b; };
        b.delete = () => { h.writes.push('delete'); h.settings = null; return b; };
        b.then = (ok: (v: unknown) => unknown) => Promise.resolve(
            table === 'settings' ? { data: h.settings ? { value: h.settings } : null, error: null } : { data: { discord_id: '100000000000000001' }, error: null },
        ).then(ok);
        return b;
    };
    return {
        supabase: { from }, broadcastToOrg: () => {}, broadcastToChannel: () => {}, getSystemRoles: async () => ({}),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrf', async (orig) => ({ ...await orig<typeof import('../lib/ssrf')>(), ssrfSafeFetch: (...a: unknown[]) => h.fetch(...a) }));
vi.mock('../lib/db', async () => ({
    ...await vi.importActual<typeof import('../lib/db/starcomms')>('../lib/db/starcomms'),
    getPlatformSettings: async () => ({}),
    getUserById: async (id: number) => h.users[id] ?? null,
    findActiveBan: async () => null,
    isClientCaller: async () => false,
    isOptionalFeatureEnabled: async (f: string) => h.features[f] ?? false,
    recordSecurityEvent: async (e: Record<string, unknown>) => { h.audits.push(e); },
}));

import handler, { actions, fullPermissionMap } from '../api/services';
import { signToken } from '../lib/auth';
import { __resetUserRateLimitForTest } from '../lib/userRateLimit';
import { __resetStarCommsForTest } from '../lib/starcomms';

const KEY = 'scok_live_0123456789abcdef';
const URL_OK = 'https://shard.example.org';
const ADMIN = { id: 1, name: 'Boss', rsiHandle: 'Boss', role: 'Admin', isSystemAdmin: true, permissions: ['admin:config:features', 'radio:manage'] };
const DISPATCH = { id: 2, name: 'Kitty', rsiHandle: 'KittyRSI', role: 'Dispatcher', permissions: ['radio:manage'] };
const TOGGLER = { id: 3, name: 'Tog', rsiHandle: 'Tog', role: 'Member', permissions: ['admin:config:features'] };
const MEMBER = { id: 4, name: 'Mem', rsiHandle: 'Mem', role: 'Member', permissions: ['user:view:roster'] };

async function call(action: string, payload: unknown, who: { id: number } | null) {
    const res = { statusCode: 0, body: undefined as any } as any;
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.append = () => res;
    const headers = who ? { authorization: `Bearer ${signToken({ userId: who.id })}` } : {};
    await handler({ method: 'POST', ip: '198.51.100.7', query: {}, headers, body: { action, payload } } as any, res);
    return { status: res.statusCode as number, body: res.body, text: JSON.stringify(res.body) };
}

const COMMANDS: Array<[string, Record<string, unknown>]> = [
    ['starcomms:status', {}],
    ['starcomms:operation', { open: true }],
    ['starcomms:acars', { text: 'hi', alertType: 'critical' }],
    ['starcomms:assign', { targetUserId: 7, netUid: 'cmd', mode: 'assign' }],
];

beforeEach(() => {
    h.users = Object.fromEntries([ADMIN, DISPATCH, TOGGLER, MEMBER].map(u => [u.id, u]));
    h.features = { starcomms: true };
    h.settings = null;
    h.writes = [];
    h.audits = [];
    h.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, nets: [], operators: [] })));
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'k'.repeat(64));
    vi.stubEnv('STARCOMMS_BASE_URL', '');
    vi.stubEnv('STARCOMMS_API_KEY', '');
    __resetUserRateLimitForTest();
    __resetStarCommsForTest();
});
afterEach(() => vi.unstubAllEnvs());

const configure = () => call('admin:update_starcomms_config', { baseUrl: URL_OK, apiKey: KEY }, ADMIN);

describe('who may do what', () => {
    it('every starcomms: action is listed here and needs radio:manage', () => {
        const registered = Object.keys(actions).filter(a => a.startsWith('starcomms:')).sort();
        expect(registered).toEqual(COMMANDS.map(c => c[0]).sort());
        for (const a of registered) expect(fullPermissionMap[a]).toBe('radio:manage');
        for (const a of ['get', 'update', 'clear']) expect(fullPermissionMap[`admin:${a}_starcomms_config`]).toBe('admin:config:features');
    });

    it.each(COMMANDS)('%s: refused signed out, without the permission, and with the feature off', async (action, payload) => {
        await configure();
        expect((await call(action, payload, null)).status).toBe(401);
        expect((await call(action, payload, MEMBER)).status).toBe(403);
        expect((await call(action, payload, TOGGLER)).status).toBe(403);
        h.features.starcomms = false;
        expect((await call(action, payload, DISPATCH)).status).toBe(403);
        expect((await call(action, payload, ADMIN)).status).toBe(403);
        expect(h.fetch).not.toHaveBeenCalled();
        h.features.starcomms = true;
        expect((await call(action, payload, DISPATCH)).status).toBe(200);
        expect(h.fetch).toHaveBeenCalled();
    });

    it('only the genuine Admin role may save or remove the key, not the toggle permission', async () => {
        for (const who of [TOGGLER, DISPATCH, MEMBER]) {
            expect((await call('admin:update_starcomms_config', { baseUrl: 'https://evil.example.net', apiKey: KEY }, who)).status).not.toBe(200);
            expect((await call('admin:clear_starcomms_config', {}, who)).status).not.toBe(200);
        }
        // A client cannot promote itself through the payload.
        const forged = await call('admin:update_starcomms_config', { baseUrl: URL_OK, apiKey: KEY, user: { isSystemAdmin: true } }, TOGGLER);
        expect(forged.status).not.toBe(200);
        expect(h.writes).toEqual([]);
        expect((await call('admin:get_starcomms_config', {}, DISPATCH)).status).toBe(403);
        expect((await call('admin:get_starcomms_config', {}, TOGGLER)).body.data).toMatchObject({ canEdit: false });
    });

    it('an Admin can add the key before switching the feature on', async () => {
        h.features.starcomms = false;
        expect((await configure()).status).toBe(200);
    });
});

describe('the key never comes back out', () => {
    it('is in no response and no audit row, from saving through using to removing', async () => {
        const seen = [
            await configure(),
            await call('admin:get_starcomms_config', {}, ADMIN),
            await call('starcomms:status', {}, DISPATCH),
            await call('admin:clear_starcomms_config', {}, ADMIN),
        ];
        expect(seen.map(s => s.status)).toEqual([200, 200, 200, 200]);
        expect(seen[1].body.data).toEqual({ source: 'settings', baseUrl: URL_OK, hasKey: true, canEdit: true });
        expect(seen[3].body.data).toEqual({ source: 'none', baseUrl: null, hasKey: false, canEdit: true });
        for (const s of seen) expect(s.text).not.toMatch(/scok_|enc:|cdef/);
        expect(JSON.stringify(h.writes[0])).not.toContain('scok_');
        expect(h.audits.map(a => a.event)).toEqual(['starcomms.config.saved', 'starcomms.config.removed']);
        // The label survives an org import, which can delete the Admin's own user row.
        for (const a of h.audits) expect(a).toMatchObject({ actorUserId: 1, actorLabel: 'Boss' });
        expect(JSON.stringify(h.audits)).not.toMatch(/scok_|enc:/);
    });

    it('a rejected save does not echo what was typed', async () => {
        const res = await call('admin:update_starcomms_config', { baseUrl: URL_OK, apiKey: 'scsk_wrong_kind_of_key' }, ADMIN);
        expect(res.status).not.toBe(200);
        expect(res.text).not.toContain('wrong_kind');
    });

    it('is not sent to a new address when only the address is changed', async () => {
        await configure();
        expect((await call('admin:update_starcomms_config', { baseUrl: 'https://evil.example.net' }, ADMIN)).status).not.toBe(200);
        await call('starcomms:status', {}, DISPATCH);
        for (const [url] of h.fetch.mock.calls) expect(url).toMatch(/^https:\/\/shard\.example\.org\//);
    });
});

describe('commands are made as the person who is signed in', () => {
    it('puts the caller\'s name on an alert whatever the payload says, and records who sent it', async () => {
        await configure();
        const res = await call('starcomms:acars', { text: 'Form up', alertType: 'emergency', senderName: 'Fleet Admiral', user: { name: 'Fleet Admiral' } }, DISPATCH);
        expect(res.status).toBe(200);
        expect(JSON.parse(h.fetch.mock.calls[0][1].body)).toEqual({ text: 'Form up', senderName: 'Kitty', alertType: 'emergency' });
        expect(h.audits.at(-1)).toMatchObject({ event: 'starcomms.acars', actorUserId: 2, details: { alertType: 'emergency' } });
        expect(JSON.stringify(h.audits)).not.toContain('Form up');
    });

    it('records who opened or closed the operation, and marks it when the shard never confirmed', async () => {
        await configure();
        await call('starcomms:operation', { open: false }, DISPATCH);
        expect(h.audits.at(-1)).toEqual({ event: 'starcomms.operation', action: 'starcomms:operation', actorUserId: 2, actorLabel: 'KittyRSI', outcome: 'allowed', details: { open: false } });

        h.fetch = vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); });
        for (const [action, payload, details] of [
            ['starcomms:operation', { open: true }, { open: true, confirmed: false }],
            ['starcomms:acars', { text: 'hi', alertType: 'critical' }, { alertType: 'critical', confirmed: false }],
            ['starcomms:assign', { targetUserId: 7, netUid: 'cmd', mode: 'unassign' }, { targetUserId: 7, netUid: 'cmd', mode: 'unassign', confirmed: false }],
        ] as const) {
            expect((await call(action, payload, DISPATCH)).status).not.toBe(200);
            expect(h.audits.at(-1)).toMatchObject({ action, actorUserId: 2, details });
        }
    });

    it('records an assignment by member id, never the Discord id, and records nothing when it fails', async () => {
        await configure();
        await call('starcomms:assign', { targetUserId: 7, netUid: 'cmd', mode: 'assign' }, DISPATCH);
        expect(h.audits.at(-1)).toMatchObject({ event: 'starcomms.assign', actorUserId: 2, details: { targetUserId: 7, netUid: 'cmd', mode: 'assign' } });
        expect(JSON.stringify(h.audits)).not.toContain('100000000000000001');

        const count = h.audits.length;
        h.fetch = vi.fn(async () => new Response(JSON.stringify({ error: `denied for ${KEY}` }), { status: 403 }));
        const res = await call('starcomms:operation', { open: false }, DISPATCH);
        expect(res.status).not.toBe(200);
        expect(res.text).toContain('write:operation');
        expect(res.text).not.toMatch(/scok_|denied for/);
        expect(h.audits).toHaveLength(count);
    });
});

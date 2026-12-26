// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// GET /api/live over real HTTP: boots the REAL server.ts (as tests/discordInteractionRoute.test.ts does), so the wiring
// is under test: the mount after the security headers and the request log and ahead of the global limiter, its own
// limiter, the header, the window, admission, the stream's headers with no compression, the per-member and per-address
// caps, and SIGTERM's order (draining, server.close(), then every stream told to reconnect and ended, then a clean exit
// before the 30 s force). The member reads behind admission are stand-ins; tests/liveAdmissionParity.test.ts holds
// admission itself.
//
// Mutation-proved: the header check removed (the no-header case answers 401, not 400); the mount moved below the global
// limiter (the limiter case goes red); `no-transform` dropped (Content-Encoding: gzip comes back); the window check removed
// (the held caller gets 200); the per-member eviction removed; the per-address cap removed; beginDrain moved after
// server.close() in gracefulShutdown (the order case goes red); reconnectAll removed (the stream is not told).
// =============================================================================

const ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OWNER_DISCORD = '400000000000000004';
const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    users: new Map<number, any>(),
    logged: [] as Array<Record<string, unknown>>,
    /** Set: the next member read waits on it (an admission still running when its caller leaves). */
    memberGate: null as null | Promise<void>,
    memberReads: 0,
}));

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const recorder = (ctx: Record<string, unknown>): import('../lib/log').Logger => ({
        debug: () => undefined,
        info: (msg, fields) => { h.logged.push({ msg, ...ctx, ...fields }); },
        warn: () => undefined,
        error: () => undefined,
        child: (c) => recorder({ ...ctx, ...c }),
    });
    return { ...actual, log: recorder({}) };
});
vi.mock('../lib/platformHealth', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    probeDatabase: async () => undefined,
    platformHealth: () => ({ down: false, since: null, checkedAt: null }),
}));
vi.mock('../lib/discordGateway/supervisor', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    gatewaySupervisor: async () => ({ shutdown: async () => undefined }),
}));
vi.mock('../lib/context', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, slug: 'live' }),
}));
// A token `m<member>s<session>` is that member, issued at a time the session number sets.
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: (t: string | undefined) => {
            const m = /^m(\d+)s(\d+)$/.exec(t ?? '');
            return m ? { userId: Number(m[1]), exp: Date.now() + 3_600_000 + Number(m[2]) * 1_000 } : null;
        },
    };
});
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    const user = (id: number) => h.users.get(id) ?? { id, organizationId: ORG, roleId: 2, permissions: [], role: 'Member', tokensValidFrom: null, discordId: `5000000000000000${id}`, auth_user_id: null };
    return {
        ...actual,
        getPlatformSettings: async () => h.settings,
        getPlatformSettingsWithOrigin: async () => ({ settings: h.settings, origin: 'fresh' }),
        lastKnownMaintenanceSettings: () => h.settings,
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async (id: number) => {
            h.memberReads++;
            const gate = h.memberGate;
            h.memberGate = null;
            if (gate) await gate;
            return user(id);
        },
        liveMemberRoleId: async (id: number) => user(id).roleId,
        resolveActingUser: async (u: unknown) => u,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
        getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
    };
});

let port = 0;
let server: http.Server | undefined;
let sigterm: (() => void) | undefined;
vi.mock('../lib/db/clearanceGrant', async (importOriginal) => ({ ...(await importOriginal<object>()), holdsSystemAdminRole: async (_org: string, role: unknown) => role === 4 }));

const priorEnv: Record<string, string | undefined> = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED, TRUST_CF_PROXY: process.env.TRUST_CF_PROXY, ADMIN_DISCORD_ID: process.env.ADMIN_DISCORD_ID };
const exitCodes: number[] = [];

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const p = (probe.address() as net.AddressInfo).port;
            probe.close(() => resolve(p));
        });
    });
}

interface Opened {
    status: number;
    headers: http.IncomingHttpHeaders;
    text: () => string;
    /** Resolves once the body holds `needle`. */
    until: (needle: string) => Promise<string>;
    ended: Promise<void>;
    close: () => void;
}

/** One request on its own connection; the body streams into text(). */
function open(path: string, headers: Record<string, string>): Promise<Opened> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method: 'GET', path, headers: { host: 'live.myrsi.org', ...headers }, agent: false }, (res) => {
            let body = '';
            const waiters: Array<{ needle: string; done: (s: string) => void }> = [];
            let endResolve: () => void = () => undefined;
            const ended = new Promise<void>((r) => { endResolve = r; });
            res.setEncoding('utf8');
            res.on('data', (c: string) => {
                body += c;
                for (const w of [...waiters]) if (body.includes(w.needle)) { waiters.splice(waiters.indexOf(w), 1); w.done(body); }
            });
            res.on('end', () => endResolve());
            res.on('close', () => endResolve());
            resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                text: () => body,
                until: (needle) => (body.includes(needle) ? Promise.resolve(body) : new Promise((done) => waiters.push({ needle, done }))),
                ended,
                close: () => { req.destroy(); },
            });
        });
        req.on('error', reject);
        req.end();
    });
}

const LIVE = { 'x-myrsi-live': '1' };
const asMember = (member: number, session: number, ip: string, extra: Record<string, string> = {}) =>
    ({ ...LIVE, cookie: `myrsi_session=m${member}s${session}`, 'cf-connecting-ip': ip, ...extra });

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { exitCodes.push(code ?? 0); }) as typeof process.exit);
    const realOn = process.on.bind(process);
    const onSpy = vi.spyOn(process, 'on').mockImplementation(((event: string, fn: (...a: unknown[]) => void) => {
        if (event === 'SIGTERM') { sigterm = fn as () => void; return process; }
        if (event === 'SIGINT') return process;
        return realOn(event, fn);
    }) as typeof process.on);
    const realCreate = http.createServer;
    const spy = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => {
        const s = realCreate(...args);
        server = s;
        return s;
    }) as typeof http.createServer);
    try {
        await import('../server');
    } finally {
        spy.mockRestore();
        onSpy.mockRestore();
    }
    for (let i = 0; i < 100; i++) {
        try {
            await new Promise<void>((resolve, reject) => {
                http.get({ host: '127.0.0.1', port, path: '/api/version', agent: false }, (r) => { r.resume(); r.on('end', () => resolve()); }).on('error', reject);
            });
            break;
        } catch {
            await new Promise((r) => setTimeout(r, 50));
        }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

beforeEach(() => {
    h.settings = {};
    h.logged = [];
    h.users.clear();
});

describe('the door', () => {
    it('without X-MyRSI-Live: 400, the security headers set and the request logged', async () => {
        const r = await open('/api/live', { cookie: 'myrsi_session=m1s1', 'cf-connecting-ip': '203.0.113.1' });
        await r.ended;
        expect(r.status).toBe(400);
        expect(r.headers['x-content-type-options']).toBe('nosniff');
        expect(r.headers['content-security-policy']).toMatch(/default-src 'self'/);
        // The report's picture is drawn from memory before it is sent: an <img> may show a blob of ours, and nothing that runs may.
        const directive = (name: string) => String(r.headers['content-security-policy']).split(';').map(d => d.trim().split(' ')).find(d => d[0] === name) ?? [];
        expect(directive('img-src')).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:']));
        for (const runs of ['default-src', 'script-src', 'object-src', 'frame-src', 'connect-src']) expect(directive(runs)).not.toContain('blob:');
        expect(r.headers['access-control-allow-origin']).toBeUndefined();
        expect(h.logged.some(l => l.msg === 'request' && l.status === 400 && String(l.url).startsWith('/api/live'))).toBe(true);
    });

    it('the board stream is mounted in the same place: its own 400 without the header, its opens off the global limiter', async () => {
        const ip = '203.0.113.11';
        const r = await open('/api/live/board/40000000-0000-4000-8000-000000000004', { cookie: 'myrsi_session=m1s1', 'cf-connecting-ip': ip });
        await r.ended;
        expect(r.status).toBe(400);
        expect(r.headers['x-content-type-options']).toBe('nosniff');
        expect(r.headers['ratelimit-limit']).toBe('30');
    });

    it('a HEAD holds no slot: 405', async () => {
        const r = await new Promise<number>((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, method: 'HEAD', path: '/api/live', agent: false, headers: { host: 'live.myrsi.org', ...asMember(1, 9, '203.0.113.9') } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
            req.on('error', reject);
            req.end();
        });
        expect(r).toBe(405);
    });

    it('without a session: 401', async () => {
        const r = await open('/api/live', { ...LIVE, 'cf-connecting-ip': '203.0.113.2' });
        await r.ended;
        expect(r.status).toBe(401);
    });

    it('admitted: 200, the event-stream headers, no compression, no CORS, then `ready`', async () => {
        const r = await open('/api/live', asMember(1, 1, '203.0.113.3', { 'accept-encoding': 'gzip, deflate, br' }));
        expect(r.status).toBe(200);
        expect(r.headers['content-type']).toBe('text/event-stream; charset=utf-8');
        expect(r.headers['cache-control']).toBe('no-store, no-transform');
        expect(r.headers['x-accel-buffering']).toBe('no');
        expect(r.headers['content-encoding']).toBeUndefined();
        expect(r.headers['access-control-allow-origin']).toBeUndefined();
        expect(r.headers['x-frame-options']).toBe('DENY');
        const body = await r.until('\n\n');
        expect(body.split('\n\n')[0]).toBe('data: {"control":"ready","data":{"heartbeatMs":25000}}');
        r.close();
        await r.ended;
    });

    it('an open stream does not spend the global /api limiter', async () => {
        const ip = '203.0.113.4';
        const remaining = async () => {
            const v = await open('/api/version', { 'cf-connecting-ip': ip });
            await v.ended;
            return Number(v.headers['ratelimit-remaining']);
        };
        const before = await remaining();
        const streams = await Promise.all([1, 2, 3].map(s => open('/api/live', asMember(2, s, ip))));
        for (const s of streams) { expect(s.status).toBe(200); await s.until('ready'); s.close(); await s.ended; }
        const after = await remaining();
        expect(after).toBe(before - 1);
    });

    it('in a close: a held caller gets the closed answer; an Admin streams', async () => {
        h.settings = { maintenance_window: storedWindow('closed') };
        h.users.set(3, { id: 3, organizationId: ORG, roleId: 4, permissions: [], role: 'Admin', tokensValidFrom: null, discordId: OWNER_DISCORD, auth_user_id: null });
        {
            const held = await open('/api/live', asMember(4, 1, '203.0.113.5'));
            await held.ended;
            expect(held.status).toBe(503);
            expect(JSON.parse(held.text())).toMatchObject({ success: false, code: 'PLATFORM_CLOSED' });
            const admin = await open('/api/live', asMember(3, 1, '203.0.113.5'));
            expect(admin.status).toBe(200);
            await admin.until('ready');
            admin.close();
            await admin.ended;
        }
    });
});

describe('the caps over HTTP', () => {
    it('a member\'s thirteenth stream across sessions ends their oldest with `replaced`', async () => {
        const streams: Opened[] = [];
        for (let i = 0; i < 12; i++) {
            const s = await open('/api/live', asMember(20, 1 + Math.floor(i / 5), `198.18.0.${i + 1}`));
            expect(s.status).toBe(200);
            await s.until('ready');
            streams.push(s);
        }
        const thirteenth = await open('/api/live', asMember(20, 4, '198.18.0.99'));
        expect(thirteenth.status).toBe(200);
        await streams[0].until('"reason":"replaced"');
        await streams[0].ended;
        expect(streams[0].text()).toContain('data: {"control":"end","data":{"reason":"replaced"}}');
        for (const s of streams.slice(1)) expect(s.text()).not.toContain('replaced');
        for (const s of [...streams, thirteenth]) { s.close(); await s.ended; }
    });

    it('a caller who hangs up while the door admits them evicts nobody at the session cap and holds no slot', async () => {
        const { liveHub } = await import('../lib/live/hub');
        const before = liveHub.size;
        const streams: Opened[] = [];
        for (let i = 0; i < 6; i++) {
            const s = await open('/api/live', asMember(21, 1, `198.18.1.${i + 1}`));
            await s.until('ready');
            streams.push(s);
        }
        expect(liveHub.size).toBe(before + 6);
        let release: () => void = () => undefined;
        h.memberGate = new Promise<void>((r) => { release = r; });
        const reads = h.memberReads;
        const leaving = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/live', agent: false, headers: { host: 'live.myrsi.org', ...asMember(21, 1, '198.18.1.9') } });
        leaving.on('error', () => undefined);
        leaving.end();
        await vi.waitFor(() => expect(h.memberReads).toBe(reads + 1), { timeout: timeBudget(5_000) });
        const gone = new Promise<void>((r) => { leaving.on('close', () => r()); });
        leaving.destroy();
        await gone;
        // The server sees the socket go, then the admission answers.
        await new Promise((r) => setTimeout(r, 100));
        release();
        await new Promise((r) => setTimeout(r, 100));
        expect(liveHub.size).toBe(before + 6);
        for (const s of streams) expect(s.text()).not.toContain('replaced');
        for (const s of streams) { s.close(); await s.ended; }
    });

    it('a twenty-fifth stream from one address is refused with Retry-After, evicting nobody', async () => {
        const ip = '198.19.0.1';
        const streams: Opened[] = [];
        for (let i = 0; i < 24; i++) {
            const s = await open('/api/live', asMember(100 + i, 1, ip));
            expect(s.status).toBe(200);
            await s.until('ready');
            streams.push(s);
        }
        const refused = await open('/api/live', asMember(200, 1, ip));
        await refused.ended;
        expect(refused.status).toBe(503);
        expect(refused.headers['retry-after']).toBe('5');
        expect(JSON.parse(refused.text())).toMatchObject({ code: 'LIVE_CAPPED' });
        for (const s of streams) expect(s.text()).not.toContain('"control":"end"');
        for (const s of streams) { s.close(); await s.ended; }
    });

    it('the per-address cap counts an IPv6 holder by its /56; another /56 and an IPv4 address count apart', async () => {
        const streams: Opened[] = [];
        for (let i = 0; i < 24; i++) {
            const ip = i % 2 ? `2001:db8:77:1${(i % 16).toString(16)}0::${i + 1}` : `2001:db8:77:1ff::${i + 1}`;
            const s = await open('/api/live', asMember(400 + i, 1, ip));
            expect(s.status).toBe(200);
            await s.until('ready');
            streams.push(s);
        }
        const refused = await open('/api/live', asMember(450, 1, '2001:db8:77:1aa::99'));
        await refused.ended;
        expect(refused.status).toBe(503);
        expect(JSON.parse(refused.text())).toMatchObject({ code: 'LIVE_CAPPED' });
        const apart = await open('/api/live', asMember(451, 1, '2001:db8:77:200::1'));
        expect(apart.status).toBe(200);
        await apart.until('ready');
        const v4 = await open('/api/live', asMember(452, 1, '198.21.0.1'));
        expect(v4.status).toBe(200);
        await v4.until('ready');
        for (const s of [...streams, apart, v4]) { s.close(); await s.ended; }
    });
});

describe('SIGTERM (last: it closes the server)', () => {
    it('draining first, then server.close(), then every stream told to reconnect and ended, then a clean exit', async () => {
        const { liveHub } = await import('../lib/live/hub');
        const stream = await open('/api/live', asMember(30, 1, '198.20.0.1'));
        await stream.until('ready');

        const s = server as http.Server;
        const realClose = s.close.bind(s);
        let atClose: { draining: boolean; open: number } | undefined;
        let closeCb: ((err?: Error) => void) | undefined;
        s.close = ((cb?: (err?: Error) => void) => {
            atClose = { draining: liveHub.isDraining, open: liveHub.size };
            closeCb = cb;
            return s;
        }) as typeof s.close;

        expect(sigterm).toBeTypeOf('function');
        sigterm?.();

        expect(atClose).toEqual({ draining: true, open: 1 });
        await stream.ended;
        expect(stream.text()).toContain('data: {"control":"reconnect"}');
        expect(liveHub.size).toBe(0);

        const late = await open('/api/live', asMember(31, 1, '198.20.0.2'));
        await late.ended;
        expect(late.status).toBe(503);
        expect(late.headers['retry-after']).toBe('5');
        expect(JSON.parse(late.text())).toMatchObject({ code: 'LIVE_DRAINING' });

        s.close = realClose as typeof s.close;
        realClose(closeCb);
        for (let i = 0; i < 100 && exitCodes.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
        expect(exitCodes).toEqual([0]);
    }, timeBudget(20_000));
});

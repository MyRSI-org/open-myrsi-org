// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { OPERATOR_UID, storedWindow  } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The maintenance window on the routes outside the dispatcher
// =============================================================================
// Boots the REAL server.ts (as tests/authLimiterExempt.test.ts does) and talks to it over real HTTP, so the wiring in
// server.ts is what is under test: the handlers behind each route are flat 200s that record the call, and the settings read
// is the only stand-in below the gates.
//
// Mutation-proved: each gate removed from its route in server.ts reddens that route's refusal; holdInPlatformClose's scope
// check removed reddens "a tenants-only close leaves the webhooks".

const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    reached: [] as string[],
    /** The role on the live member row of a verified token. */
    memberRoleId: null as null | number,
    decoded: null as null | { userId: number; exp: number },
}));

const flat = (name: string) => ({
    default: async (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
        h.reached.push(name);
        res.status(200).json({ ok: true });
    },
});
vi.mock('../api/orgUpload', async (importOriginal) => ({ ...(await importOriginal<object>()), ...flat('org-upload') }));
vi.mock('../api/public', async (importOriginal) => ({ ...(await importOriginal<object>()), ...flat('public') }));
vi.mock('../lib/platformHealth', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    probeDatabase: async () => undefined,
    platformHealth: () => ({ down: false, since: null, checkedAt: null }),
}));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded };
});
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    return {
        ...actual,
        getPlatformSettings: async () => h.settings,
        getPlatformSettingsWithOrigin: async () => ({ settings: h.settings, origin: 'fresh' }),
        liveMemberRoleId: async () => h.memberRoleId,
        // The portal session's reader, which the upload's hold now runs: no watermark, no suspension.
        getSessionRevocationWatermark: async () => ({ timestamp: null, keepSession: null, degraded: false }),
        getPlatformUserSessionFacts: async () => ({ tokensValidFrom: null, suspended: false }),
        getPlatformUserTokensValidFrom: async () => null,
        isPlatformUserSuspended: async () => false,
        supabase: { ...actual.supabase, auth: { getUser: async () => ({ data: { user: { id: OPERATOR_UID } }, error: null }) } },
    };
});

vi.mock('../lib/db/clearanceGrant', async (importOriginal) => ({ ...(await importOriginal<object>()), holdsSystemAdminRole: async (_org: string, role: unknown) => role === 4 }));

let port = 0;
let server: http.Server | undefined;
const priorEnv = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED, ADMIN_UID: process.env.ADMIN_UID };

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

type Reply = { status: number; body: any };
function call(method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}, body?: Buffer): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
            let out = '';
            res.on('data', (c: Buffer) => { out += c; });
            res.on('end', () => {
                let parsed: unknown = out;
                try { parsed = JSON.parse(out); } catch { /* not JSON */ }
                resolve({ status: res.statusCode ?? 0, body: parsed });
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}
const IMAGE = { 'content-type': 'image/png' };
const orgUpload = (headers: Record<string, string> = {}) => call('POST', '/api/org/upload', { ...IMAGE, ...headers }, Buffer.from([1, 2, 3]));
const publicRead = () => call('GET', '/api/public?resource=news');

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.ADMIN_UID = OPERATOR_UID;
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
    }
    for (let i = 0; i < 100; i++) {
        try { await call('GET', '/api/version'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

beforeEach(() => {
    h.settings = {};
    h.reached = [];
    h.memberRoleId = null;
    h.decoded = null;
});

describe('/api/org/upload', () => {
    it('open: it reaches the handler', async () => {
        expect((await orgUpload()).status).toBe(200);
        expect(h.reached).toEqual(['org-upload']);
    });

    it('announced: still open', async () => {
        h.settings = { maintenance_window: storedWindow('announced') };
        expect((await orgUpload()).status).toBe(200);
    });

    it('paused: 403 PLATFORM_PAUSED in words, the handler never runs', async () => {
        h.settings = { maintenance_window: storedWindow('paused') };
        const res = await orgUpload();
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('PLATFORM_PAUSED');
        expect(res.body.message).toMatch(/^Saving is paused for maintenance/);
        expect(h.reached).toEqual([]);
    });

    it('closed, under either scope: 503 PLATFORM_CLOSED', async () => {
        for (const scope of ['tenants_only', 'platform_wide']) {
            h.settings = { maintenance_window: storedWindow('closed', { scope }) };
            const res = await orgUpload();
            expect(res.status, scope).toBe(503);
            expect(res.body.code, scope).toBe('PLATFORM_CLOSED');
        }
        expect(h.reached).toEqual([]);
    });

    it('the Admin role passes the pause and the close; another role does not', async () => {
        h.decoded = { userId: 5, exp: 9_999_999_999 };
        h.memberRoleId = 4;
        for (const phase of ['paused', 'closed'] as const) {
            h.settings = { maintenance_window: storedWindow(phase) };
            expect((await orgUpload({ cookie: 'myrsi_session=tok' })).status, phase).toBe(200);
        }
        h.memberRoleId = 2;
        expect((await orgUpload({ cookie: 'myrsi_session=tok' })).status).toBe(503);
    });
});

describe('/api/status', () => {
    it('public, in every phase, and a close never answers it 503: it is what the closed page polls', async () => {
        for (const [phase, state] of [['announced', 'up'], ['paused', 'paused'], ['closed', 'closed']] as const) {
            h.settings = { maintenance_window: storedWindow(phase) };
            const res = await call('GET', '/api/status');
            expect(res.status, phase).toBe(200);
            expect(res.body.state, phase).toBe(state);
            expect('tellMe' in res.body, phase).toBe(false);
        }
    });

    it('it is a GET: a write is not a route here', async () => {
        const res = await call('POST', '/api/status');
        expect(res.body?.state).toBeUndefined();
    });

    it('its own limiter: 60 a minute per address, and the rest of the API is not charged for them', async () => {
        // The route's own bucket is ahead of the global limiter, so 100 polls do not use up /api/version's budget.
        const seen: number[] = [];
        for (let i = 0; i < 65; i++) seen.push((await call('GET', '/api/status')).status);
        expect(seen.at(-1)).toBe(429);
        expect(seen.filter((c) => c === 200).length).toBeLessThanOrEqual(60);
        expect((await call('GET', '/api/version')).status).toBe(200);
    });
});

describe('/api/public', () => {
    it('a platform-wide close: 503 before the handler', async () => {
        h.settings = { maintenance_window: storedWindow('closed') };
        for (const send of [publicRead]) {
            const res = await send();
            expect(res.status).toBe(503);
            expect(res.body.code).toBe('PLATFORM_CLOSED');
        }
        expect(h.reached).toEqual([]);
    });

    it('a bare platform-wide close holds them too', async () => {
        h.settings = { maintenance_mode: true, maintenance_scope: 'platform_wide' };
        expect((await publicRead()).status).toBe(503);
    });

    it('a tenants-only close leaves the public pages', async () => {
        h.settings = { maintenance_window: storedWindow('closed', { scope: 'tenants_only' }) };
        expect((await publicRead()).status).toBe(200);
        expect(h.reached).toEqual(['public']);
    });

    it('the pause leaves them: a read is not a save', async () => {
        h.settings = { maintenance_window: storedWindow('paused') };
        expect((await publicRead()).status).toBe(200);
    });
});

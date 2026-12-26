// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The Express-level auth:* limiter honours AUTH_RATE_LIMIT_EXEMPT
// =============================================================================
// Two 10/min/IP buckets sit in front of an `auth:*` action: server.ts's
// `authActionLimiter` (express-rate-limit, mounted on /api/services BEFORE the
// dispatcher) and api/services.ts's own `checkAuthRateLimit`. The exemption list
// was written for the SECOND one only, so a request the first had already refused
// never reached it: `auth:begin_oauth`'s documented "rides the global limiter" was
// never true on the wire, and the VERIFY step's `auth:check_rsi` poll (one look every
// 8 s, more on CHECK NOW / a tab return) spent the login budget — two members
// verifying behind one venue IP saw "Too many authentication attempts" on a third of
// their looks while doing nothing but waiting.
//
// This file boots the REAL server.ts — the actual middleware chain, over real HTTP,
// from one IP — with the dispatcher replaced by a flat 200. That isolates the Express
// layer: the only thing in this process that can answer 429 is server.ts's limiter,
// and its wording ('Please wait a minute and try again.') differs from the
// dispatcher's ('Please try again shortly.' + AUTH_RATE_LIMITED), which pins the
// refusing layer. tests/rsiProbeActions.test.ts covers the dispatcher's bucket.
//
// Kill: drop `&& !AUTH_RATE_LIMIT_EXEMPT.includes(action)` from server.ts's predicate
// (or remove 'auth:check_rsi' from the list) → the 11th probe is 429 → red.

const h = vi.hoisted(() => ({ dispatched: [] as string[] }));

// The real module for everything server.ts imports from it (AUTH_RATE_LIMIT_EXEMPT is
// the list under test, so it must be the real one); only the dispatcher itself is
// replaced, and it records every action that reached it.
vi.mock('../api/services', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/services')>();
    return {
        ...actual,
        default: async (req: { body?: { action?: string } }, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
            h.dispatched.push(String(req.body?.action));
            res.status(200).json({ success: true, data: { status: 'code_absent' } });
        },
    };
});

const EXPRESS_MESSAGE = 'Too many authentication attempts. Please wait a minute and try again.';

let port = 0;
let server: http.Server | undefined;
const priorEnv = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED };

/** A free TCP port, so a parallel worker can never collide with this boot. */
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

type Reply = { status: number; body: string; headers: http.IncomingHttpHeaders };

/** EXACTLY what services/apiService.ts publicAction() puts on the wire: action in the query AND the JSON body. */
function post(action: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify({ action, payload: { rsiHandle: 'Mira_Vaunt', discordId: '123456789012345678', rsiCodeToken: 't' } });
        const req = http.request({
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: `/api/services?target=auth&action=${encodeURIComponent(action)}`,
            headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
        }, (res) => {
            let out = '';
            res.on('data', (c: Buffer) => { out += c; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: out, headers: res.headers }));
        });
        req.on('error', reject);
        req.end(data);
    });
}

async function waitForServer(): Promise<void> {
    for (let i = 0; i < 100; i++) {
        try {
            await new Promise<void>((resolve, reject) => {
                const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/version' }, (res) => { res.resume(); res.on('end', resolve); });
                r.on('error', reject);
                r.end();
            });
            return;
        } catch {
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    throw new Error('server.ts never came up');
}

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    // server.ts does not export its listener; capture it from the createServer express
    // calls so the boot can be closed cleanly after the file.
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
    await waitForServer();
}, timeBudget(60_000));

afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    // Leave the worker's env as this file found it (a fork is reused for later files).
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

describe('server.ts authActionLimiter — the exempt actions are not counted at the wire', () => {
    it('11 probes, 11 begin_oauths and 11 non-auth calls pass; claim_org still has its full 10, and the 11th claim is the Express 429', async () => {
        // (1) The VERIFY step's poll — 11 looks inside one window, all admitted.
        for (let i = 0; i < 11; i++) {
            const r = await post('auth:check_rsi');
            expect(r.status, `auth:check_rsi #${i + 1}`).toBe(200);
        }
        // (2) begin_oauth — the exemption the dispatcher comment always claimed.
        for (let i = 0; i < 11; i++) {
            const r = await post('auth:begin_oauth');
            expect(r.status, `auth:begin_oauth #${i + 1}`).toBe(200);
        }
        // (3) A non-auth action from the same IP is never in this bucket.
        for (let i = 0; i < 11; i++) {
            const r = await post('user:check_rsi_update');
            expect(r.status, `user:check_rsi_update #${i + 1}`).toBe(200);
        }
        expect(h.dispatched).toHaveLength(33);

        // (4) After 33 exempt/non-auth hits the claim still has all ten: the FIRST
        // claim_org sees 9 remaining, i.e. nothing above was counted.
        const first = await post('auth:claim_org');
        expect(first.status).toBe(200);
        expect(first.headers['ratelimit-remaining']).toBe('9');
        for (let i = 1; i < 10; i++) {
            const r = await post('auth:claim_org');
            expect(r.status, `auth:claim_org #${i + 1}`).toBe(200);
        }
        const eleventh = await post('auth:claim_org');
        expect(eleventh.status).toBe(429);
        expect(JSON.parse(eleventh.body)).toEqual({ message: EXPRESS_MESSAGE });
        expect(eleventh.headers['retry-after']).toBeDefined();
        // The refused claim never reached the dispatcher.
        expect(h.dispatched).toHaveLength(43);
        expect(h.dispatched.filter((a) => a === 'auth:claim_org')).toHaveLength(10);

        // (5) With the bucket SPENT, the probe and begin_oauth are still admitted: the
        // predicate skips them, it does not merely count them last.
        const probeAfter = await post('auth:check_rsi');
        expect(probeAfter.status).toBe(200);
        const oauthAfter = await post('auth:begin_oauth');
        expect(oauthAfter.status).toBe(200);
        // …while a further claim from the same IP is still refused inside the window.
        const claimAfter = await post('auth:claim_org');
        expect(claimAfter.status).toBe(429);
    }, timeBudget(30_000));
});
